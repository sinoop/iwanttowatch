import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { and, asc, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import { getTmdbClient } from '../context'
import { shortlist, titles, users, utcnowIso } from '../db'
import {
  BirthYearSchema,
  ErrorSchema,
  requireAdult,
  requireParentUser,
  requireTmdb,
} from '../schemas'
import { ensureTitle } from '../services/catalog'
import { refreshChildLimit } from '../services/children'

export const ChildOutSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    birth_year: z.number().int(),
    max_certificate: z.string(),
  })
  .openapi('ChildOut')

const ChildCreateSchema = z.object({
  name: z.string().trim().min(1).max(128),
  birth_year: BirthYearSchema,
})

const ChildUpdateSchema = z.object({
  name: z.string().trim().min(1).max(128).optional(),
  birth_year: BirthYearSchema.optional(),
})

function childUsername(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  const suffix = Math.random().toString(36).slice(2, 8)
  return `child-${slug || 'kid'}-${suffix}`
}

function childOut(r: typeof users.$inferSelect) {
  return {
    id: r.id,
    name: r.display_name,
    birth_year: r.birth_year ?? new Date().getUTCFullYear(),
    max_certificate: r.max_certificate ?? '',
  }
}

export function createChildrenRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/children',
      responses: {
        200: {
          description: 'List household child profiles',
          content: { 'application/json': { schema: z.array(ChildOutSchema) } },
        },
      },
    }),
    (c) => {
      requireParentUser(runtime, c)
      const rows = runtime.db
        .select()
        .from(users)
        .where(eq(users.is_child, true))
        .orderBy(asc(users.display_name))
        .all()
      return c.json(rows.map(childOut), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/children',
      request: { body: { content: { 'application/json': { schema: ChildCreateSchema } } } },
      responses: {
        201: { description: 'Created child profile', content: { 'application/json': { schema: ChildOutSchema } } },
        422: { description: 'Invalid birth year', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const adult = requireAdult(runtime, c)
      const body = c.req.valid('json')
      if (body.birth_year > new Date().getUTCFullYear()) {
        throw new HTTPException(422, { message: "That year hasn't happened yet" })
      }
      const created = runtime.db
        .insert(users)
        .values({
          username: childUsername(body.name),
          display_name: body.name,
          password_hash: null,
          jellyfin_user_id: null,
          is_admin: false,
          region: adult.region,
          languages: adult.languages,
          subscriptions: adult.subscriptions,
          show_rent_buy: adult.show_rent_buy,
          show_continue_watching: adult.show_continue_watching,
          birth_year: body.birth_year,
          is_child: true,
          created_at: utcnowIso(),
        })
        .returning()
        .get()!
      await refreshChildLimit(runtime.db, created, getTmdbClient(runtime))
      const refreshed = runtime.db.select().from(users).where(eq(users.id, created.id)).get()!
      runtime.onFeedRefreshRequested?.(refreshed.id, 'build')
      return c.json(childOut(refreshed), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/children/{child_id}',
      request: {
        params: z.object({ child_id: z.coerce.number().int() }),
        body: { content: { 'application/json': { schema: ChildUpdateSchema } } },
      },
      responses: {
        200: { description: 'Updated child profile', content: { 'application/json': { schema: ChildOutSchema } } },
        404: { description: 'Child not found', content: { 'application/json': { schema: ErrorSchema } } },
        422: { description: 'Invalid birth year', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdult(runtime, c)
      const { child_id } = c.req.valid('param')
      const body = c.req.valid('json')
      if (body.birth_year !== undefined && body.birth_year > new Date().getUTCFullYear()) {
        throw new HTTPException(422, { message: "That year hasn't happened yet" })
      }
      const child = runtime.db
        .select()
        .from(users)
        .where(and(eq(users.id, child_id), eq(users.is_child, true)))
        .get()
      if (!child) throw new HTTPException(404, { message: 'Child profile not found' })

      const patch: Partial<typeof users.$inferInsert> = {}
      if (body.name !== undefined) patch.display_name = body.name
      if (body.birth_year !== undefined) patch.birth_year = body.birth_year
      if (Object.keys(patch).length > 0) {
        runtime.db.update(users).set(patch).where(eq(users.id, child_id)).run()
      }
      const updated = runtime.db.select().from(users).where(eq(users.id, child_id)).get()!
      if (body.birth_year !== undefined) {
        await refreshChildLimit(runtime.db, updated, getTmdbClient(runtime))
        runtime.onFeedRefreshRequested?.(child_id, 'rescore')
      }
      const finalRow = runtime.db.select().from(users).where(eq(users.id, child_id)).get()!
      return c.json(childOut(finalRow), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/children/{child_id}',
      request: { params: z.object({ child_id: z.coerce.number().int() }) },
      responses: {
        204: { description: 'Deleted child profile' },
      },
    }),
    (c) => {
      requireAdult(runtime, c)
      const { child_id } = c.req.valid('param')
      const child = runtime.db
        .select()
        .from(users)
        .where(and(eq(users.id, child_id), eq(users.is_child, true)))
        .get()
      if (child) {
        runtime.onChildDeleted?.(child.id, c)
        runtime.db.delete(users).where(eq(users.id, child.id)).run()
      }
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/children/{child_id}/shortlist/{tmdb_id}',
      request: {
        params: z.object({
          child_id: z.coerce.number().int(),
          tmdb_id: z.coerce.number().int(),
        }),
      },
      responses: {
        204: { description: 'Added film to child shortlist' },
        404: { description: 'Child not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdult(runtime, c)
      const { child_id, tmdb_id } = c.req.valid('param')
      const child = runtime.db
        .select()
        .from(users)
        .where(and(eq(users.id, child_id), eq(users.is_child, true)))
        .get()
      if (!child) throw new HTTPException(404, { message: 'Child profile not found' })
      const exists = runtime.db.select().from(titles).where(eq(titles.tmdb_id, tmdb_id)).get()
      if (!exists) {
        const tmdb = requireTmdb(runtime)
        await ensureTitle(runtime.db, tmdb, tmdb_id)
      }
      runtime.db
        .insert(shortlist)
        .values({ user_id: child_id, tmdb_id, added_at: utcnowIso() })
        .onConflictDoNothing()
        .run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/children/{child_id}/shortlist/{tmdb_id}',
      request: {
        params: z.object({
          child_id: z.coerce.number().int(),
          tmdb_id: z.coerce.number().int(),
        }),
      },
      responses: { 204: { description: 'Removed film from child shortlist' } },
    }),
    (c) => {
      requireAdult(runtime, c)
      const { child_id, tmdb_id } = c.req.valid('param')
      runtime.db
        .delete(shortlist)
        .where(and(eq(shortlist.user_id, child_id), eq(shortlist.tmdb_id, tmdb_id)))
        .run()
      return c.body(null, 204)
    },
  )

  return app
}
