/**
 * Jellyfin account linking, Continue Watching shelf, rating prompts, shortlist playlist sync,
 * and Jellyfin Webhook receiver. Mirrors server/src/iwanttowatch/api/jellyfin.py.
 */

import crypto from 'node:crypto'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { JellyfinError, normaliseJellyfinId, scoreRated } from '@iwanttowatch/core'
import {
  ErrorSchema,
  getSetting,
  libraryItems,
  ratingPrompts,
  recommendations,
  requireAdult,
  requireUser,
  rowToTitleRecord,
  scoreCandidateFilms,
  shortlist,
  titles,
  userLabels,
  userTitles,
  users,
  type EngineDb,
  type EngineRuntime,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, desc, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import {
  JELLYFIN_SOURCE,
  JELLYFIN_WEBHOOK_TOKEN_SETTING,
  recordJellyfinWebhook,
  type JellyfinWorker,
} from '../jellyfinWorker'
import { JELLYFIN_URL_SETTING, jellyfinClientFromSettings } from './auth'

const IGNORED_EVENTS = new Set(['PlaybackProgress'])

const JellyfinAccountSchema = z.object({
  server_configured: z.boolean(),
  linked: z.boolean(),
  can_unlink: z.boolean(),
  library_movies: z.number().int(),
  watched: z.number().int(),
  favorites: z.number().int(),
})

const JellyfinLoginSchema = z.object({
  username: z.string(),
  password: z.string(),
})

const InProgressItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    runtime: z.number().int().nullable(),
    playback_position_ticks: z.number().int(),
    playback_percentage: z.number(),
    playback_updated_at: z.string().nullable(),
    jellyfin_item_id: z.string(),
    jellyfin_url: z.string().nullable(),
    match: z.number().int().nullable(),
    is_rewatch: z.boolean(),
  })
  .openapi('InProgressItem')

const RatingPromptItemSchema = z
  .object({
    id: z.number().int(),
    tmdb_id: z.number().int(),
    title: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    created_at: z.string(),
  })
  .openapi('RatingPromptItem')

const ShortlistSyncResponseSchema = z.object({
  synced_count: z.number().int(),
  skipped_count: z.number().int(),
  playlist_name: z.string(),
})

function accountOut(runtime: EngineRuntime, user: UserRow) {
  const { db } = runtime
  const libRow = db
    .select({ c: sql<number>`count(*)` })
    .from(libraryItems)
    .where(eq(libraryItems.user_id, user.id))
    .get()
  const watchedRow = db
    .select({ c: sql<number>`count(*)` })
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, user.id),
        eq(userTitles.source, JELLYFIN_SOURCE),
        eq(userTitles.watched, true),
      ),
    )
    .get()
  const favRow = db
    .select({ c: sql<number>`count(*)` })
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, user.id),
        eq(userTitles.source, JELLYFIN_SOURCE),
        eq(userTitles.favorite, true),
      ),
    )
    .get()
  return {
    server_configured: jellyfinClientFromSettings(runtime) !== null,
    linked: user.jellyfin_user_id !== null,
    can_unlink: user.password_hash !== null,
    library_movies: Number(libRow?.c ?? 0),
    watched: Number(watchedRow?.c ?? 0),
    favorites: Number(favRow?.c ?? 0),
  }
}

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function computeRatedMatchMap(db: EngineDb, user: UserRow): Map<number, number> {
  const labels = userLabels(db, user.id)
  if (labels.length === 0) return new Map()
  const ids = [...new Set(labels.map((l) => l.tmdb_id))]
  const titleRows = db.select().from(titles).where(inArray(titles.tmdb_id, ids)).all()
  const titleMap = new Map(titleRows.map((t) => [t.tmdb_id, rowToTitleRecord(t)]))
  const raw = scoreRated(titleMap, labels, { birthYear: user.birth_year })
  const out = new Map<number, number>()
  for (const [id, s] of raw.entries()) {
    out.set(id, Math.round(s * 100))
  }
  return out
}

export function createJellyfinRouter(
  runtime: EngineRuntime,
  worker: JellyfinWorker,
): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/jellyfin',
      responses: {
        200: {
          description: 'Current user Jellyfin link status and counts',
          content: { 'application/json': { schema: JellyfinAccountSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      return c.json(accountOut(runtime, user), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/me/jellyfin',
      request: { body: { content: { 'application/json': { schema: JellyfinLoginSchema } } } },
      responses: {
        200: {
          description: 'Linked Jellyfin account',
          content: { 'application/json': { schema: JellyfinAccountSchema } },
        },
        400: { description: 'Wrong Jellyfin credentials', content: { 'application/json': { schema: ErrorSchema } } },
        409: { description: 'Jellyfin not configured or already linked', content: { 'application/json': { schema: ErrorSchema } } },
        502: { description: 'Jellyfin unreachable', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const body = c.req.valid('json')
      const jellyfin = jellyfinClientFromSettings(runtime)
      if (!jellyfin) {
        throw new HTTPException(409, { message: 'An admin needs to connect Jellyfin first' })
      }
      let identity: { id: string; name: string } | null
      try {
        identity = await jellyfin.authenticate(body.username, body.password)
      } catch (err) {
        throw new HTTPException(502, {
          message: err instanceof JellyfinError ? err.message : String(err),
        })
      }
      if (!identity) {
        throw new HTTPException(400, { message: 'Wrong Jellyfin username or password' })
      }
      const owner = runtime.db
        .select()
        .from(users)
        .where(eq(users.jellyfin_user_id, identity.id))
        .get()
      if (owner && owner.id !== user.id) {
        throw new HTTPException(409, {
          message: `That Jellyfin user is already linked to ${owner.display_name}`,
        })
      }
      runtime.db
        .update(users)
        .set({ jellyfin_user_id: identity.id })
        .where(eq(users.id, user.id))
        .run()
      worker.requestFullSync()
      const refreshed = runtime.db.select().from(users).where(eq(users.id, user.id)).get()!
      return c.json(accountOut(runtime, refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/me/jellyfin',
      responses: {
        200: {
          description: 'Unlinked Jellyfin account',
          content: { 'application/json': { schema: JellyfinAccountSchema } },
        },
        400: { description: 'Jellyfin-only account cannot unlink', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      if (!user.password_hash) {
        throw new HTTPException(400, {
          message: 'This account signs in with Jellyfin, so it stays linked',
        })
      }
      runtime.db
        .update(users)
        .set({ jellyfin_user_id: null })
        .where(eq(users.id, user.id))
        .run()
      runtime.db.delete(libraryItems).where(eq(libraryItems.user_id, user.id)).run()
      runtime.db
        .delete(userTitles)
        .where(and(eq(userTitles.user_id, user.id), eq(userTitles.source, JELLYFIN_SOURCE)))
        .run()
      const refreshed = runtime.db.select().from(users).where(eq(users.id, user.id)).get()!
      return c.json(accountOut(runtime, refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/in-progress',
      responses: {
        200: {
          description: 'In-progress Jellyfin movies (Continue Watching)',
          content: { 'application/json': { schema: z.array(InProgressItemSchema) } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const jellyfinUrl = getSetting(runtime.db, JELLYFIN_URL_SETTING)
      const rows = runtime.db
        .select({ item: libraryItems, title: titles })
        .from(libraryItems)
        .leftJoin(
          titles,
          and(eq(titles.media_type, libraryItems.media_type), eq(titles.tmdb_id, libraryItems.tmdb_id)),
        )
        .where(
          and(
            eq(libraryItems.user_id, user.id),
            isNotNull(libraryItems.tmdb_id),
            or(gt(libraryItems.playback_percentage, 0), gt(libraryItems.playback_position_ticks, 0)),
          ),
        )
        .orderBy(desc(libraryItems.playback_updated_at), desc(libraryItems.last_played))
        .all()
      if (rows.length === 0) return c.json([], 200)

      const tmdbIds = [
        ...new Set(rows.map((r) => r.item.tmdb_id).filter((id): id is number => id != null)),
      ]

      const watchedIds = new Set(
        runtime.db
          .select({ tmdb_id: userTitles.tmdb_id })
          .from(userTitles)
          .where(
            and(
              eq(userTitles.user_id, user.id),
              inArray(userTitles.tmdb_id, tmdbIds),
              or(eq(userTitles.watched, true), isNotNull(userTitles.rating)),
            ),
          )
          .all()
          .map((r) => r.tmdb_id),
      )

      const recScores = new Map<number, number>()
      for (const r of runtime.db
        .select()
        .from(recommendations)
        .where(and(eq(recommendations.user_id, user.id), inArray(recommendations.tmdb_id, tmdbIds)))
        .all()) {
        recScores.set(r.tmdb_id, Math.round(r.score * 100))
      }

      const ratedMatches = computeRatedMatchMap(runtime.db, user)
      const missingScoreIds = tmdbIds.filter(
        (id) => !recScores.has(id) && !ratedMatches.has(id),
      )
      if (missingScoreIds.length > 0) {
        try {
          const scored = scoreCandidateFilms(runtime.db, user, missingScoreIds)
          for (const [id, s] of scored.entries()) {
            if (missingScoreIds.includes(id)) {
              recScores.set(id, Math.round(s.score * 100))
            }
          }
        } catch {
          // non-fatal
        }
      }

      const seenTmdb = new Set<number>()
      const results = []
      for (const { item, title } of rows) {
        const tid = item.tmdb_id
        if (tid == null || seenTmdb.has(tid)) continue
        seenTmdb.add(tid)
        const isRewatch = Boolean(item.played || watchedIds.has(tid))
        const matchPct = recScores.get(tid) ?? ratedMatches.get(tid) ?? null
        results.push({
          tmdb_id: tid,
          title: title ? title.title : item.name,
          year: title ? title.year : item.year,
          poster_path: title ? title.poster_path : null,
          runtime: title ? title.runtime : null,
          playback_position_ticks: item.playback_position_ticks,
          playback_percentage: Math.round(item.playback_percentage * 10) / 10,
          playback_updated_at: item.playback_updated_at,
          jellyfin_item_id: item.item_id,
          jellyfin_url: jellyfinUrl ? `${jellyfinUrl}/web/#/details?id=${item.item_id}` : null,
          match: matchPct,
          is_rewatch: isRewatch,
        })
      }

      results.sort((a, b) => {
        if (a.is_rewatch !== b.is_rewatch) return a.is_rewatch ? 1 : -1
        const ma = a.match ?? -1
        const mb = b.match ?? -1
        if (ma !== mb) return mb - ma
        if (a.playback_percentage !== b.playback_percentage) {
          return b.playback_percentage - a.playback_percentage
        }
        const ta = a.playback_updated_at ? Date.parse(a.playback_updated_at) : 0
        const tb = b.playback_updated_at ? Date.parse(b.playback_updated_at) : 0
        return tb - ta
      })

      return c.json(results, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/rating-prompts',
      responses: {
        200: {
          description: 'Active rating prompts for recently finished Jellyfin films',
          content: { 'application/json': { schema: z.array(RatingPromptItemSchema) } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const rows = runtime.db
        .select({ prompt: ratingPrompts, title: titles })
        .from(ratingPrompts)
        .innerJoin(
          titles,
          and(eq(titles.media_type, ratingPrompts.media_type), eq(titles.tmdb_id, ratingPrompts.tmdb_id)),
        )
        .where(and(eq(ratingPrompts.user_id, user.id), eq(ratingPrompts.dismissed, false)))
        .orderBy(desc(ratingPrompts.created_at))
        .all()
      return c.json(
        rows.map(({ prompt, title }) => ({
          id: prompt.id,
          tmdb_id: prompt.tmdb_id,
          title: title.title,
          year: title.year,
          poster_path: title.poster_path,
          created_at: prompt.created_at,
        })),
        200,
      )
    },
  )

  const dismissPrompt = (userId: number, tmdbId: number) => {
    runtime.db
      .update(ratingPrompts)
      .set({ dismissed: true })
      .where(and(eq(ratingPrompts.user_id, userId), eq(ratingPrompts.tmdb_id, tmdbId)))
      .run()
  }

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/me/rating-prompts/{tmdb_id}/dismiss',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Dismissed rating prompt' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      dismissPrompt(user.id, c.req.valid('param').tmdb_id)
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/me/rating-prompts/{tmdb_id}',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Dismissed rating prompt' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      dismissPrompt(user.id, c.req.valid('param').tmdb_id)
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/jellyfin/sync-shortlist',
      responses: {
        200: {
          description: 'Synced shortlisted library movies to Jellyfin playlist',
          content: { 'application/json': { schema: ShortlistSyncResponseSchema } },
        },
        409: { description: 'Jellyfin not configured or unlinked', content: { 'application/json': { schema: ErrorSchema } } },
        502: { description: 'Jellyfin error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const jellyfin = jellyfinClientFromSettings(runtime)
      if (!jellyfin) {
        throw new HTTPException(409, { message: 'An admin needs to connect Jellyfin first' })
      }
      if (!user.jellyfin_user_id) {
        throw new HTTPException(409, { message: 'Link your Jellyfin account first in Settings' })
      }
      const playlistName = 'iWantToWatch Shortlist'
      const shortlistedIds = runtime.db
        .select({ tmdb_id: shortlist.tmdb_id })
        .from(shortlist)
        .where(eq(shortlist.user_id, user.id))
        .all()
        .map((r) => r.tmdb_id)
      if (shortlistedIds.length === 0) {
        return c.json({ synced_count: 0, skipped_count: 0, playlist_name: playlistName }, 200)
      }
      const libRows = runtime.db
        .select({ tmdb_id: libraryItems.tmdb_id, item_id: libraryItems.item_id })
        .from(libraryItems)
        .where(
          and(eq(libraryItems.user_id, user.id), inArray(libraryItems.tmdb_id, shortlistedIds)),
        )
        .all()
      const tmdbToItem = new Map<number, string>()
      for (const r of libRows) {
        if (r.tmdb_id != null && !tmdbToItem.has(r.tmdb_id)) {
          tmdbToItem.set(r.tmdb_id, r.item_id)
        }
      }
      const itemIds = shortlistedIds
        .filter((tid) => tmdbToItem.has(tid))
        .map((tid) => tmdbToItem.get(tid)!)
      const skippedCount = shortlistedIds.length - itemIds.length
      try {
        const syncedCount = await jellyfin.syncShortlistPlaylist(
          user.jellyfin_user_id,
          itemIds,
          playlistName,
        )
        return c.json(
          { synced_count: syncedCount, skipped_count: skippedCount, playlist_name: playlistName },
          200,
        )
      } catch (err) {
        throw new HTTPException(502, {
          message: err instanceof JellyfinError ? err.message : String(err),
        })
      }
    },
  )

  // Webhook endpoint accepts JSON even when Jellyfin's Webhook plugin sends text/plain.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/webhooks/jellyfin',
      request: {
        query: z.object({ token: z.string().default('') }),
      },
      responses: {
        204: { description: 'Accepted Jellyfin webhook notification' },
        400: { description: 'Invalid JSON body', content: { 'application/json': { schema: ErrorSchema } } },
        401: { description: 'Invalid webhook token', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const { token } = c.req.valid('query')
      const expected = getSetting(runtime.db, JELLYFIN_WEBHOOK_TOKEN_SETTING)
      if (!expected || !timingSafeEquals(token, expected)) {
        throw new HTTPException(401, { message: 'Wrong webhook token' })
      }
      const rawText = await c.req.text()
      let body: unknown
      try {
        body = JSON.parse(rawText)
      } catch {
        throw new HTTPException(400, { message: 'Expected a JSON object' })
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new HTTPException(400, { message: 'Expected a JSON object' })
      }

      recordJellyfinWebhook(runtime.db)
      const fields: Record<string, string> = {}
      for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
        if (v != null) fields[k.toLowerCase()] = String(v)
      }
      const itemType = fields.itemtype
      if (
        (itemType !== 'Movie' && itemType !== 'Series' && itemType !== 'Episode') ||
        (fields.notificationtype && IGNORED_EVENTS.has(fields.notificationtype)) ||
        (fields.savereason && IGNORED_EVENTS.has(fields.savereason))
      ) {
        return c.body(null, 204)
      }
      const targetItemId = itemType === 'Episode' ? fields.seriesid : fields.itemid
      if (fields.userid && targetItemId) {
        const jfUserId = normaliseJellyfinId(fields.userid)
        const user = runtime.db
          .select()
          .from(users)
          .where(eq(users.jellyfin_user_id, jfUserId))
          .get()
        if (user) {
          worker.requestItemSync(user.id, normaliseJellyfinId(targetItemId))
        }
      } else {
        worker.requestFullSync()
      }
      return c.body(null, 204)
    },
  )

  return app
}
