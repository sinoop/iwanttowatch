/**
 * One-time household invite links, mirroring server/src/iwanttowatch/api/invites.py.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  ErrorSchema,
  MeSchema,
  invites,
  requireAdmin,
  userToMe,
  users,
  utcnowIso,
  type EngineDb,
  type EngineRuntime,
} from '@iwanttowatch/engine'
import { desc, eq, lt } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { hashPassword, randomToken } from '../crypto'
import { getSession } from '../session'
import { NewAccountSchema, jellyfinClientFromSettings } from './auth'

type InviteRow = typeof invites.$inferSelect

export const DEFAULT_INVITE_LENGTH_MS = 7 * 24 * 3600 * 1000

const InviteCreateSchema = z.object({
  name: z.string().max(128).nullable().optional(),
})

const InviteOutSchema = z
  .object({
    id: z.number().int(),
    token: z.string(),
    name: z.string().nullable(),
    created_by: z.string(),
    expires_at: z.string(),
  })
  .openapi('InviteOut')

const InvitePreviewSchema = z.object({
  name: z.string().nullable(),
  invited_by: z.string(),
  jellyfin_login: z.boolean(),
})

function purgeExpired(db: EngineDb): void {
  db.delete(invites).where(lt(invites.expires_at, utcnowIso())).run()
}

function inviteOut(db: EngineDb, invite: InviteRow) {
  const admin = db.select().from(users).where(eq(users.id, invite.created_by)).get()!
  return {
    id: invite.id,
    token: invite.token,
    name: invite.name,
    created_by: admin.display_name,
    expires_at: invite.expires_at,
  }
}

function openInvite(db: EngineDb, token: string): InviteRow {
  purgeExpired(db)
  const invite = db.select().from(invites).where(eq(invites.token, token)).get()
  if (!invite) {
    throw new HTTPException(404, { message: 'This invite has expired or was already used' })
  }
  return invite
}

export interface InvitesRouterOptions {
  inviteLengthMs?: number
}

export function createInvitesRouter(
  runtime: EngineRuntime,
  options: InvitesRouterOptions = {},
): OpenAPIHono {
  const app = new OpenAPIHono()
  const inviteLengthMs = options.inviteLengthMs ?? DEFAULT_INVITE_LENGTH_MS

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/invites',
      request: { body: { content: { 'application/json': { schema: InviteCreateSchema } } } },
      responses: {
        201: {
          description: 'Created one-time household invite link',
          content: { 'application/json': { schema: InviteOutSchema } },
        },
      },
    }),
    (c) => {
      const admin = requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const now = Date.now()
      const created = runtime.db
        .insert(invites)
        .values({
          token: randomToken(24),
          created_by: admin.id,
          name: (body.name ?? '').trim() || null,
          created_at: new Date(now).toISOString(),
          expires_at: new Date(now + inviteLengthMs).toISOString(),
        })
        .returning()
        .get()!
      return c.json(inviteOut(runtime.db, created), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/invites',
      responses: {
        200: {
          description: 'Active unused invites, newest first',
          content: { 'application/json': { schema: z.array(InviteOutSchema) } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      purgeExpired(runtime.db)
      const rows = runtime.db.select().from(invites).orderBy(desc(invites.id)).all()
      return c.json(rows.map((r) => inviteOut(runtime.db, r)), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/invites/{invite_id}',
      request: { params: z.object({ invite_id: z.coerce.number().int() }) },
      responses: {
        204: { description: 'Revoked invite' },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { invite_id } = c.req.valid('param')
      runtime.db.delete(invites).where(eq(invites.id, invite_id)).run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/invites/{token}',
      request: { params: z.object({ token: z.string() }) },
      responses: {
        200: {
          description: 'Public invite preview before sign-in',
          content: { 'application/json': { schema: InvitePreviewSchema } },
        },
        404: {
          description: 'Expired or used invite',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      const { token } = c.req.valid('param')
      const invite = openInvite(runtime.db, token)
      const admin = runtime.db.select().from(users).where(eq(users.id, invite.created_by)).get()!
      return c.json(
        {
          name: invite.name,
          invited_by: admin.display_name,
          jellyfin_login: jellyfinClientFromSettings(runtime) !== null,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/invites/{token}/accept',
      request: {
        params: z.object({ token: z.string() }),
        body: { content: { 'application/json': { schema: NewAccountSchema } } },
      },
      responses: {
        201: {
          description: 'Accepted invite and signed in new member',
          content: { 'application/json': { schema: MeSchema } },
        },
        404: {
          description: 'Expired or already used invite',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        409: {
          description: 'Username already taken',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const { token } = c.req.valid('param')
      const body = c.req.valid('json')
      const invite = openInvite(runtime.db, token)

      const existing = runtime.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, body.username))
        .get()
      if (existing) {
        throw new HTTPException(409, { message: 'That username is taken' })
      }

      const admin = runtime.db.select().from(users).where(eq(users.id, invite.created_by)).get()!
      const passwordHash = await hashPassword(body.password)

      // Delete the invite first so concurrent attempts cannot both consume it.
      const deleted = runtime.db
        .delete(invites)
        .where(eq(invites.id, invite.id))
        .returning({ id: invites.id })
        .all()
      if (deleted.length === 0) {
        throw new HTTPException(404, { message: 'This invite was already used' })
      }

      const created = runtime.db
        .insert(users)
        .values({
          username: body.username,
          display_name: body.display_name,
          password_hash: passwordHash,
          is_admin: false,
          region: admin.region,
          languages: [...(admin.languages ?? [])],
          subscriptions: [],
          created_at: utcnowIso(),
        })
        .returning()
        .get()!

      const session = getSession(c)
      session.clear()
      session.setUserId(created.id)
      return c.json(userToMe(created), 201)
    },
  )

  return app
}
