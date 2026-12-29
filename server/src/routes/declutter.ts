/**
 * Declutter Assistant API routes, mirroring server/src/iwanttowatch/api/declutter.py.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { RadarrError } from '@iwanttowatch/core'
import {
  ErrorSchema,
  requireAdmin,
  requireAdult,
  requireTmdb,
  type EngineRuntime,
} from '@iwanttowatch/engine'
import { HTTPException } from 'hono/http-exception'
import {
  clearDeclutterMarks,
  deleteDeclutterCandidates,
  getMarkedTmdbIds,
  inspectDeclutterCandidates,
  setIgnoredTmdbId,
  setMarkedTmdbId,
  setMarkedTmdbIds,
  upgradeDeclutterCandidates,
} from '../declutter'

const CategoryStatSchema = z.object({
  count: z.number().int(),
  bytes: z.number().int(),
  formatted: z.string(),
})

const DeclutterCandidateItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    radarr_movie_id: z.number().int().nullable(),
    title: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    original_language: z.string().nullable(),
    imdb_rating: z.number().nullable(),
    category: z.string(),
    categories: z.array(z.string()),
    reasons: z.array(z.string()),
    size_bytes: z.number().int(),
    size_formatted: z.string(),
    has_file: z.boolean(),
    monitored: z.boolean(),
    match_pct: z.number().int().nullable(),
    is_protected: z.boolean(),
    protection_reasons: z.array(z.string()),
    streaming_offers: z.array(z.string()),
    is_ignored: z.boolean(),
    is_marked: z.boolean(),
    marked_by: z.array(z.string()),
  })
  .openapi('DeclutterCandidateItem')

const DeclutterInspectionSchema = z
  .object({
    radarr_configured: z.boolean(),
    jellyfin_configured: z.boolean(),
    total_candidates: z.number().int(),
    reclaimable_bytes: z.number().int(),
    reclaimable_formatted: z.string(),
    protected_count: z.number().int(),
    categories_summary: z.record(z.string(), CategoryStatSchema),
    items: z.array(DeclutterCandidateItemSchema),
  })
  .openapi('DeclutterInspection')

const DeclutterMarkedSchema = z.object({
  tmdb_ids: z.array(z.number().int()),
})

const DeclutterDeleteResponseSchema = z
  .object({
    success: z.boolean(),
    deleted_count: z.number().int(),
    freed_bytes: z.number().int(),
    freed_formatted: z.string(),
    failed_count: z.number().int(),
    errors: z.array(z.string()),
  })
  .openapi('DeclutterDeleteResponse')

export function createDeclutterRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/library/declutter',
      request: {
        query: z.object({
          category: z.string().optional(),
          categories_mode: z.string().default('any'),
          include_ignored: z.coerce.boolean().optional(),
          whitelist: z.string().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Library declutter prune candidates with household guardrails',
          content: { 'application/json': { schema: DeclutterInspectionSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireAdmin(runtime, c)
      const tmdb = requireTmdb(runtime)
      const q = c.req.valid('query')
      return c.json(
        await inspectDeclutterCandidates(runtime, tmdb, user, {
          categoryFilter: q.category ?? null,
          categoriesMode: q.categories_mode,
          includeIgnored: q.include_ignored ?? false,
          whitelistFilter: q.whitelist ?? null,
        }),
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/declutter/delete',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                tmdb_ids: z.array(z.number().int()),
                delete_files: z.boolean().default(true),
                add_import_exclusion: z.boolean().default(false),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Deleted selected movies from Radarr',
          content: { 'application/json': { schema: DeclutterDeleteResponseSchema } },
        },
        400: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      try {
        return c.json(
          await deleteDeclutterCandidates(
            runtime,
            body.tmdb_ids,
            body.delete_files,
            body.add_import_exclusion,
          ),
          200,
        )
      } catch (err) {
        if (err instanceof RadarrError) throw new HTTPException(400, { message: err.message })
        throw err
      }
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/declutter/upgrade',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                tmdb_ids: z.array(z.number().int()).min(1).max(200),
                use_configured_profile: z.boolean().default(true),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Triggered Radarr upgrade searches',
          content: {
            'application/json': {
              schema: z.object({
                success: z.boolean(),
                upgraded_count: z.number().int(),
                updated_profile_count: z.number().int(),
                failed_count: z.number().int(),
                errors: z.array(z.string()),
              }),
            },
          },
        },
        400: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      try {
        return c.json(
          await upgradeDeclutterCandidates(runtime, body.tmdb_ids, body.use_configured_profile),
          200,
        )
      } catch (err) {
        if (err instanceof RadarrError) throw new HTTPException(400, { message: err.message })
        throw err
      }
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/declutter/ignore',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({ tmdb_id: z.number().int(), ignored: z.boolean().default(true) }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated declutter whitelist status',
          content: {
            'application/json': {
              schema: z.object({ tmdb_id: z.number().int(), ignored: z.boolean() }),
            },
          },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      setIgnoredTmdbId(runtime.db, body.tmdb_id, body.ignored)
      return c.json({ tmdb_id: body.tmdb_id, ignored: body.ignored }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/library/declutter/marked',
      responses: {
        200: {
          description: 'Films marked for deletion by the signed-in adult',
          content: { 'application/json': { schema: DeclutterMarkedSchema } },
        },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      return c.json(
        { tmdb_ids: [...getMarkedTmdbIds(runtime.db, user.id)].sort((a, b) => a - b) },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/declutter/mark',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                tmdb_id: z.number().int(),
                marked: z.boolean().default(true),
                for_everyone: z.boolean().default(false),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated deletion mark',
          content: { 'application/json': { schema: DeclutterMarkedSchema } },
        },
        400: { description: 'Invalid request', content: { 'application/json': { schema: ErrorSchema } } },
        403: { description: 'Admin required for for_everyone', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const body = c.req.valid('json')
      if (body.for_everyone) {
        if (!user.is_admin) {
          throw new HTTPException(403, { message: "Only admins can clear others' marks" })
        }
        if (body.marked) {
          throw new HTTPException(400, { message: 'for_everyone only unmarks' })
        }
        clearDeclutterMarks(runtime.db, body.tmdb_id)
      } else {
        setMarkedTmdbId(runtime.db, user.id, body.tmdb_id, body.marked)
      }
      return c.json(
        { tmdb_ids: [...getMarkedTmdbIds(runtime.db, user.id)].sort((a, b) => a - b) },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/declutter/mark-batch',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                tmdb_ids: z.array(z.number().int()).min(1).max(200),
                marked: z.boolean().default(true),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Batch updated deletion marks',
          content: { 'application/json': { schema: DeclutterMarkedSchema } },
        },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const body = c.req.valid('json')
      setMarkedTmdbIds(runtime.db, user.id, body.tmdb_ids, body.marked)
      return c.json(
        { tmdb_ids: [...getMarkedTmdbIds(runtime.db, user.id)].sort((a, b) => a - b) },
        200,
      )
    },
  )

  return app
}
