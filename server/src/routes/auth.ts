/**
 * Household authentication, first-run setup, Jellyfin sign-in fallback,
 * current user (/me), and child profile switching routes.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { JellyfinClient, JellyfinError } from '@iwanttowatch/core'
import {
  ErrorSchema,
  LanguageCodeSchema,
  MeSchema,
  RegionCodeSchema,
  getSetting,
  requireParentUser,
  requireUser,
  userToMe,
  users,
  utcnowIso,
  type EngineRuntime,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, asc, eq, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { hashPassword, verifyPassword } from '../crypto'
import { getSession } from '../session'

export const JELLYFIN_URL_SETTING = 'jellyfin_url'
export const JELLYFIN_API_KEY_SETTING = 'jellyfin_api_key'

export const NewAccountSchema = z.object({
  username: z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/),
  display_name: z.string().min(1).max(128),
  password: z.string().min(8).max(256),
})

const SetupRequestSchema = NewAccountSchema.extend({
  region: RegionCodeSchema,
  languages: z.array(LanguageCodeSchema).max(20).default([]),
})

const SetupStatusSchema = z.object({
  complete: z.boolean(),
  jellyfin_login: z.boolean(),
})

const LoginRequestSchema = z.object({
  username: z.string(),
  password: z.string(),
})

export function jellyfinClientFromSettings(runtime: EngineRuntime): JellyfinClient | null {
  const url = getSetting(runtime.db, JELLYFIN_URL_SETTING)
  const rawKey = getSetting(runtime.db, JELLYFIN_API_KEY_SETTING)
  if (!url || !rawKey) return null
  const apiKey = runtime.secrets.decrypt(rawKey)
  if (!apiKey) return null
  return new JellyfinClient({
    baseUrl: url,
    apiKey,
    version: runtime.version,
    fetchFn: runtime.fetchFn,
  })
}

export interface AuthRouterHooks {
  onJellyfinSyncRequested?: () => void
}

export function createAuthRouter(runtime: EngineRuntime, hooks: AuthRouterHooks = {}): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/setup',
      responses: {
        200: {
          description: 'Whether initial admin setup is complete and Jellyfin sign-in is enabled',
          content: { 'application/json': { schema: SetupStatusSchema } },
        },
      },
    }),
    (c) => {
      const countRow = runtime.db.select({ c: sql<number>`count(*)` }).from(users).get()
      return c.json(
        {
          complete: Number(countRow?.c ?? 0) > 0,
          jellyfin_login: jellyfinClientFromSettings(runtime) !== null,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/setup',
      request: { body: { content: { 'application/json': { schema: SetupRequestSchema } } } },
      responses: {
        201: {
          description: 'Created initial admin account',
          content: { 'application/json': { schema: MeSchema } },
        },
        409: {
          description: 'Setup already completed',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const countRow = runtime.db.select({ c: sql<number>`count(*)` }).from(users).get()
      if (Number(countRow?.c ?? 0) > 0) {
        throw new HTTPException(409, { message: 'Setup is already complete' })
      }
      const body = c.req.valid('json')
      const passwordHash = await hashPassword(body.password)
      const created = runtime.db
        .insert(users)
        .values({
          username: body.username,
          display_name: body.display_name,
          password_hash: passwordHash,
          is_admin: true,
          region: body.region,
          languages: body.languages,
          subscriptions: [],
          created_at: utcnowIso(),
        })
        .returning()
        .get()!
      getSession(c).setUserId(created.id)
      return c.json(userToMe(created), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/auth/login',
      request: { body: { content: { 'application/json': { schema: LoginRequestSchema } } } },
      responses: {
        200: {
          description: 'Signed in user',
          content: { 'application/json': { schema: MeSchema } },
        },
        401: {
          description: 'Wrong username or password',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        503: {
          description: 'Could not reach Jellyfin to verify password',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const body = c.req.valid('json')
      let user: UserRow | null =
        runtime.db.select().from(users).where(eq(users.username, body.username)).get() ?? null
      const verified = await verifyPassword(user?.password_hash ?? null, body.password)
      if (!verified) {
        user = null
      }
      if (!user || !user.password_hash) {
        user = await authenticateViaJellyfin(runtime, hooks, body.username, body.password)
      }
      if (!user) {
        throw new HTTPException(401, { message: 'Wrong username or password' })
      }
      getSession(c).setUserId(user.id)
      return c.json(userToMe(user), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/auth/logout',
      responses: {
        204: { description: 'Signed out' },
      },
    }),
    (c) => {
      getSession(c).clear()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me',
      responses: {
        200: {
          description: 'Current active user profile',
          content: { 'application/json': { schema: MeSchema } },
        },
        401: {
          description: 'Not signed in',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      return c.json(userToMe(user), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/children/{child_id}/switch',
      request: { params: z.object({ child_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'Switched active session to child profile',
          content: { 'application/json': { schema: MeSchema } },
        },
        404: {
          description: 'Child profile not found',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireParentUser(runtime, c)
      const { child_id } = c.req.valid('param')
      const child = runtime.db
        .select()
        .from(users)
        .where(and(eq(users.id, child_id), eq(users.is_child, true)))
        .get()
      if (!child) {
        throw new HTTPException(404, { message: 'Child profile not found' })
      }
      getSession(c).setChildId(child.id)
      return c.json(userToMe(child), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/children/exit',
      responses: {
        200: {
          description: 'Returned from child profile to adult account',
          content: { 'application/json': { schema: MeSchema } },
        },
      },
    }),
    (c) => {
      const parent = requireParentUser(runtime, c)
      getSession(c).setChildId(undefined)
      return c.json(userToMe(parent), 200)
    },
  )

  return app
}

async function authenticateViaJellyfin(
  runtime: EngineRuntime,
  hooks: AuthRouterHooks,
  username: string,
  password: string,
): Promise<UserRow | null> {
  const jellyfin = jellyfinClientFromSettings(runtime)
  if (!jellyfin) return null

  let identity: { id: string; name: string } | null
  try {
    identity = await jellyfin.authenticate(username, password)
  } catch (err) {
    if (err instanceof JellyfinError) {
      throw new HTTPException(503, {
        message: "Couldn't reach Jellyfin to check your password",
      })
    }
    throw err
  }
  if (!identity) return null

  const existing = runtime.db
    .select()
    .from(users)
    .where(eq(users.jellyfin_user_id, identity.id))
    .get()
  if (existing) return existing

  const admin = runtime.db
    .select()
    .from(users)
    .where(eq(users.is_admin, true))
    .orderBy(asc(users.id))
    .get()
  if (!admin) return null

  const taken = new Set(
    runtime.db
      .select({ username: users.username })
      .from(users)
      .all()
      .map((r) => r.username),
  )
  const candidates = [
    identity.name,
    `${identity.name} (Jellyfin)`,
    ...Array.from({ length: 98 }, (_, i) => `${identity.name} (${i + 2})`),
  ]
  const chosenUsername = candidates.find((cand) => !taken.has(cand)) ?? `jf-${identity.id.slice(0, 12)}`

  const created = runtime.db
    .insert(users)
    .values({
      username: chosenUsername,
      display_name: identity.name,
      password_hash: null,
      jellyfin_user_id: identity.id,
      is_admin: false,
      region: admin.region,
      languages: [...(admin.languages ?? [])],
      subscriptions: [],
      created_at: utcnowIso(),
    })
    .returning()
    .get()!
  hooks.onJellyfinSyncRequested?.()
  return created
}
