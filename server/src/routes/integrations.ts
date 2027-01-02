/**
 * Home Assistant integration endpoints (/api/v1/integrations/home-assistant/*),
 * mirroring server/src/iwanttowatch/api/integrations.py 1:1 for full compatibility
 * with sinoop/ha-iwanttowatch.
 */

import crypto from 'node:crypto'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { classifyItemType } from '@iwanttowatch/core'
import { LlmError, RadarrError } from '@iwanttowatch/core'
import {
  ErrorSchema,
  ItemBadgeTypeSchema,
  askFeed,
  availability as availabilityTable,
  createEngineApp,
  ensureTitle,
  getAvailability,
  getSetting,
  getTmdbClient,
  libraryItems,
  providerFromSettings,
  recommendations,
  requireTmdb,
  requireUser,
  searchMovies,
  setSetting,
  shortlist,
  titles,
  users,
  utcnowIso,
  type EngineDb,
  type EngineRuntime,
  type TitleRow,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import {
  RADARR_API_KEY_SETTING,
  RADARR_URL_SETTING,
  autoSyncIfUnstreamable,
  queueRadarrMovie,
  radarrMovieStatus,
} from '../radarrService'
import { createDeclutterRouter } from './declutter'
import { createRadarRouter } from './radar'

/** Setting storing SHA-256 hex digest of the Home Assistant bearer API key. */
export const HOME_ASSISTANT_KEY_SETTING = 'home_assistant_key_sha256'
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/w500'

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

function timingSafeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/** Creates and stores a fresh Home Assistant API key (only its SHA-256 hash is persisted). */
export function createHomeAssistantKey(db: EngineDb): string {
  const key = `iwtw_ha_${crypto.randomBytes(32).toString('base64url')}`
  setSetting(db, HOME_ASSISTANT_KEY_SETTING, sha256Hex(key))
  return key
}

const HomeAssistantMovieSchema = z.object({
  media_type: z.enum(['movie', 'tv']).default('movie'),
  item_type: ItemBadgeTypeSchema.default('movie'),
  tmdb_id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable().default(null),
  match: z.number().int().nullable().default(null),
  imdb_rating: z.number().nullable().default(null),
  poster_url: z.string().nullable().default(null),
  overview: z.string().nullable().default(null),
  in_jellyfin: z.boolean().default(false),
  in_shortlist: z.boolean().default(false),
  streaming_services: z.array(z.string()).default([]),
})

const HomeAssistantAskMovieSchema = HomeAssistantMovieSchema.extend({
  why: z.string(),
})

const HomeAssistantAskResponseSchema = z.object({
  picks: z.array(HomeAssistantAskMovieSchema),
  considered: z.number().int(),
})

const HomeAssistantPayloadSchema = z.object({
  user: z.string(),
  generated_at: z.string(),
  server_version: z.string(),
  radarr_configured: z.boolean(),
  llm_configured: z.boolean(),
  high_rated_recommendations: z.array(HomeAssistantMovieSchema),
  shortlisted: z.array(HomeAssistantMovieSchema),
})

const UsernameQuerySchema = z.object({
  username: z.string().optional(),
})

/**
 * Resolves the household member Home Assistant acts for:
 * - With a Bearer token: validates against home_assistant_key_sha256, then selects the
 *   named user (or the first admin, or first user).
 * - Without a Bearer token: falls back to the signed-in session user (respecting child view).
 */
export function resolveHomeAssistantUser(
  runtime: EngineRuntime,
  c: Context,
  username?: string | null,
): UserRow {
  const authHeader = c.req.header('authorization') ?? ''
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return requireUser(runtime, c)
  }
  const expectedHash = getSetting(runtime.db, HOME_ASSISTANT_KEY_SETTING)
  const token = authHeader.slice(7).trim()
  if (!expectedHash || !timingSafeHexEquals(sha256Hex(token), expectedHash)) {
    throw new HTTPException(401, {
      message: 'Invalid API key; create a Home Assistant key in Settings → Integrations',
    })
  }
  if (username) {
    const found = runtime.db
      .select()
      .from(users)
      .where(eq(users.username, username))
      .get()
    if (!found) {
      throw new HTTPException(404, { message: `Unknown user: ${username}` })
    }
    return found
  }
  const admin = runtime.db
    .select()
    .from(users)
    .where(eq(users.is_admin, true))
    .orderBy(asc(users.id))
    .get()
  if (admin) return admin
  const first = runtime.db.select().from(users).orderBy(asc(users.id)).get()
  if (!first) throw new HTTPException(404, { message: 'No users configured' })
  return first
}

function loadMovieContext(
  db: EngineDb,
  user: UserRow,
  tmdbIds: readonly number[],
): {
  jellyfinIds: Set<number>
  shortlistIds: Set<number>
  servicesByTmdb: Map<number, string[]>
} {
  if (tmdbIds.length === 0) {
    return { jellyfinIds: new Set(), shortlistIds: new Set(), servicesByTmdb: new Map() }
  }
  const ids = [...new Set(tmdbIds)]
  const jellyfinIds = new Set(
    db
      .select({ tmdb_id: libraryItems.tmdb_id })
      .from(libraryItems)
      .where(and(eq(libraryItems.user_id, user.id), inArray(libraryItems.tmdb_id, ids)))
      .all()
      .map((r) => r.tmdb_id)
      .filter((id): id is number => id != null),
  )
  const shortlistIds = new Set(
    db
      .select({ tmdb_id: shortlist.tmdb_id })
      .from(shortlist)
      .where(and(eq(shortlist.user_id, user.id), inArray(shortlist.tmdb_id, ids)))
      .all()
      .map((r) => r.tmdb_id),
  )
  const servicesByTmdb = new Map<number, string[]>()
  const region = user.region || getSetting(db, 'default_region') || 'US'
  const availRows = db
    .select()
    .from(availabilityTable)
    .where(and(inArray(availabilityTable.tmdb_id, ids), eq(availabilityTable.region, region)))
    .all()
  for (const row of availRows) {
    const seen = new Set<string>()
    const flatrate: string[] = []
    for (const raw of (row.offers ?? []) as unknown as Record<string, unknown>[]) {
      if (!raw || typeof raw !== 'object') continue
      const kind = raw.kind ?? raw.type
      const name = raw.name ?? raw.provider_name
      if (kind === 'flatrate' && typeof name === 'string' && name && !seen.has(name)) {
        seen.add(name)
        flatrate.push(name)
      }
    }
    servicesByTmdb.set(row.tmdb_id, flatrate)
  }
  return { jellyfinIds, shortlistIds, servicesByTmdb }
}

function buildHomeAssistantMovie(
  title: TitleRow,
  score: number | null,
  jellyfinIds: ReadonlySet<number>,
  shortlistIds: ReadonlySet<number>,
  servicesByTmdb: ReadonlyMap<number, string[]>,
) {
  return {
    media_type: title.media_type,
    item_type: classifyItemType(title),
    tmdb_id: title.tmdb_id,
    title: title.title,
    year: title.year,
    match: score !== null ? Math.round(score * 100) : null,
    imdb_rating: title.imdb_rating,
    poster_url: title.poster_path ? `${TMDB_IMAGE_BASE}${title.poster_path}` : null,
    overview: title.overview || null,
    in_jellyfin: jellyfinIds.has(title.tmdb_id),
    in_shortlist: shortlistIds.has(title.tmdb_id),
    streaming_services: servicesByTmdb.get(title.tmdb_id) ?? [],
  }
}

function createDelegatedApp(
  baseRuntime: EngineRuntime,
  usersByRequest: WeakMap<Request, UserRow>,
): OpenAPIHono {
  const haRuntime: EngineRuntime = {
    ...baseRuntime,
    resolveUser: (c) => usersByRequest.get(c.req.raw) ?? null,
    resolveParentUser: (c) => usersByRequest.get(c.req.raw) ?? null,
  }
  const delegate = new OpenAPIHono()
  delegate.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ detail: err.message }, err.status)
    }
    if (err instanceof LlmError) {
      return c.json({ detail: err.message }, 502)
    }
    if (err instanceof RadarrError) {
      return c.json({ detail: err.message }, 400)
    }
    return c.json({ detail: err instanceof Error ? err.message : 'Internal server error' }, 500)
  })
  delegate.route('/', createEngineApp(haRuntime))
  delegate.route('/', createRadarRouter(haRuntime))
  delegate.route('/', createDeclutterRouter(haRuntime))
  return delegate
}

async function forwardToDelegate(
  delegate: OpenAPIHono,
  usersByRequest: WeakMap<Request, UserRow>,
  user: UserRow,
  method: string,
  targetPath: string,
  body?: unknown,
): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const req = new Request(`http://ha.internal${targetPath}`, init)
  usersByRequest.set(req, user)
  return delegate.fetch(req)
}

export function createIntegrationsRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()
  const usersByRequest = new WeakMap<Request, UserRow>()
  const delegate = createDelegatedApp(runtime, usersByRequest)

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant',
      request: {
        query: z.object({
          username: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(50).default(10),
          min_match: z.coerce.number().int().min(0).max(100).default(75),
        }),
      },
      responses: {
        200: {
          description: 'High-match recommendations and shortlisted movies for Home Assistant',
          content: { 'application/json': { schema: HomeAssistantPayloadSchema } },
        },
        401: { description: 'Unauthorized', content: { 'application/json': { schema: ErrorSchema } } },
        404: { description: 'Unknown user', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      const { username, limit, min_match } = c.req.valid('query')
      const user = resolveHomeAssistantUser(runtime, c, username)
      const minScore = min_match / 100

      const recRows = runtime.db
        .select({ title: titles, score: recommendations.score })
        .from(recommendations)
        .innerJoin(titles, eq(titles.tmdb_id, recommendations.tmdb_id))
        .where(and(eq(recommendations.user_id, user.id), gte(recommendations.score, minScore)))
        .orderBy(desc(recommendations.score))
        .limit(limit)
        .all()

      const shortlistRows = runtime.db
        .select({ title: titles, score: recommendations.score })
        .from(shortlist)
        .innerJoin(titles, eq(titles.tmdb_id, shortlist.tmdb_id))
        .leftJoin(
          recommendations,
          and(eq(recommendations.tmdb_id, titles.tmdb_id), eq(recommendations.user_id, user.id)),
        )
        .where(eq(shortlist.user_id, user.id))
        .orderBy(desc(shortlist.added_at))
        .limit(limit)
        .all()

      const allIds = [
        ...new Set([
          ...recRows.map((r) => r.title.tmdb_id),
          ...shortlistRows.map((r) => r.title.tmdb_id),
        ]),
      ]
      const { jellyfinIds, shortlistIds, servicesByTmdb } = loadMovieContext(
        runtime.db,
        user,
        allIds,
      )
      const radarrUrl = getSetting(runtime.db, RADARR_URL_SETTING)
      const radarrKey = getSetting(runtime.db, RADARR_API_KEY_SETTING)

      return c.json(
        {
          user: user.display_name,
          generated_at: utcnowIso(),
          server_version: runtime.version,
          radarr_configured: Boolean(radarrUrl && radarrKey),
          llm_configured: providerFromSettings(runtime, 'ask', user.id) !== null,
          high_rated_recommendations: recRows.map(({ title, score }) =>
            buildHomeAssistantMovie(title, score, jellyfinIds, shortlistIds, servicesByTmdb),
          ),
          shortlisted: shortlistRows.map(({ title, score }) =>
            buildHomeAssistantMovie(title, score ?? null, jellyfinIds, shortlistIds, servicesByTmdb),
          ),
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/search',
      request: {
        query: z.object({
          query: z.string().min(1),
          year: z.coerce.number().int().optional(),
          username: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
      },
      responses: {
        200: {
          description: 'Search TMDb movies enriched with match, shortlist, and availability',
          content: { 'application/json': { schema: z.array(HomeAssistantMovieSchema) } },
        },
      },
    }),
    async (c) => {
      const { query, year, username, limit } = c.req.valid('query')
      const user = resolveHomeAssistantUser(runtime, c, username)
      const tmdb = requireTmdb(runtime)
      const candidates = (await searchMovies(tmdb, query, year ?? null)).slice(0, limit)
      const tmdbIds = candidates.map((cand) => cand.tmdb_id)
      if (tmdbIds.length === 0) return c.json([], 200)

      const titlesById = new Map(
        runtime.db
          .select()
          .from(titles)
          .where(inArray(titles.tmdb_id, tmdbIds))
          .all()
          .map((t) => [t.tmdb_id, t]),
      )
      const scoresById = new Map(
        runtime.db
          .select({ tmdb_id: recommendations.tmdb_id, score: recommendations.score })
          .from(recommendations)
          .where(and(eq(recommendations.user_id, user.id), inArray(recommendations.tmdb_id, tmdbIds)))
          .all()
          .map((r) => [r.tmdb_id, r.score]),
      )
      const { jellyfinIds, shortlistIds, servicesByTmdb } = loadMovieContext(
        runtime.db,
        user,
        tmdbIds,
      )

      const results = candidates.map((cand) => {
        const cached = titlesById.get(cand.tmdb_id)
        const score = scoresById.get(cand.tmdb_id)
        const posterPath = cached ? cached.poster_path : cand.poster_path
        const candOverview =
          'overview' in cand && typeof (cand as { overview?: unknown }).overview === 'string'
            ? ((cand as { overview?: string }).overview || null)
            : null
        const mt = cached ? cached.media_type : (cand.media_type ?? ('movie' as const))
        return {
          media_type: mt,
          item_type: cached ? classifyItemType(cached) : mt === 'tv' ? ('web_series' as const) : ('movie' as const),
          tmdb_id: cand.tmdb_id,
          title: cached ? cached.title : cand.title,
          year: cached ? cached.year : cand.year,
          match: score !== undefined ? Math.round(score * 100) : null,
          imdb_rating: cached ? cached.imdb_rating : null,
          poster_url: posterPath ? `${TMDB_IMAGE_BASE}${posterPath}` : null,
          overview: cached ? cached.overview || null : candOverview,
          in_jellyfin: jellyfinIds.has(cand.tmdb_id),
          in_shortlist: shortlistIds.has(cand.tmdb_id),
          streaming_services: servicesByTmdb.get(cand.tmdb_id) ?? [],
        }
      })
      return c.json(results, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/titles/batch/reaction',
      request: { query: UsernameQuerySchema },
      responses: { 200: { description: 'Batch reaction result' } },
    }),
    async (c) => {
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      const body = await c.req.json()
      return forwardToDelegate(delegate, usersByRequest, user, 'POST', '/api/v1/titles/batch/reaction', body)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/titles/batch/shortlist',
      request: { query: UsernameQuerySchema },
      responses: { 200: { description: 'Batch shortlist result' } },
    }),
    async (c) => {
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      const body = await c.req.json()
      return forwardToDelegate(delegate, usersByRequest, user, 'POST', '/api/v1/titles/batch/shortlist', body)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/titles/batch/radarr',
      request: { query: UsernameQuerySchema },
      responses: {
        200: { description: 'Batch Radarr queue result' },
        403: { description: 'Forbidden for child profiles', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      if (user.is_child) {
        throw new HTTPException(403, { message: 'Only adult profiles can request downloads' })
      }
      const body = await c.req.json()
      return forwardToDelegate(delegate, usersByRequest, user, 'POST', '/api/v1/titles/batch/radarr', body)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/declutter/marked',
      request: { query: UsernameQuerySchema },
      responses: {
        200: {
          description: 'TMDb IDs marked for deletion',
          content: { 'application/json': { schema: z.object({ tmdb_ids: z.array(z.number().int()) }) } },
        },
      },
    }),
    async (c) => {
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      if (user.is_child) return c.json({ tmdb_ids: [] }, 200)
      const res = await forwardToDelegate(
        delegate,
        usersByRequest,
        user,
        'GET',
        '/api/v1/library/declutter/marked',
      )
      return c.json((await res.json()) as { tmdb_ids: number[] }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/declutter/mark-batch',
      request: { query: UsernameQuerySchema },
      responses: {
        200: {
          description: 'Updated marked TMDb IDs',
          content: { 'application/json': { schema: z.object({ tmdb_ids: z.array(z.number().int()) }) } },
        },
        403: { description: 'Forbidden for child profiles', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      if (user.is_child) {
        throw new HTTPException(403, { message: 'Only adult profiles can mark for deletion' })
      }
      const body = await c.req.json()
      const res = await forwardToDelegate(
        delegate,
        usersByRequest,
        user,
        'POST',
        '/api/v1/library/declutter/mark-batch',
        body,
      )
      return c.json((await res.json()) as { tmdb_ids: number[] }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/shortlist',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 204: { description: 'Added to shortlist' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      const tmdb = getTmdbClient(runtime)
      let title = runtime.db.select().from(titles).where(eq(titles.tmdb_id, tmdb_id)).get() ?? null
      if (!title && tmdb) {
        title = await ensureTitle(runtime.db, tmdb, tmdb_id)
      }
      if (!title) throw new HTTPException(404, { message: 'Film not found' })
      if (tmdb) {
        await getAvailability(runtime.db, tmdb, [tmdb_id], user.region)
      }
      const existing = runtime.db
        .select({ tmdb_id: shortlist.tmdb_id })
        .from(shortlist)
        .where(and(eq(shortlist.user_id, user.id), eq(shortlist.tmdb_id, tmdb_id)))
        .get()
      if (!existing) {
        runtime.db
          .insert(shortlist)
          .values({ user_id: user.id, tmdb_id, added_at: utcnowIso() })
          .onConflictDoNothing()
          .run()
        const rec = runtime.db
          .select({ tmdb_id: recommendations.tmdb_id })
          .from(recommendations)
          .where(and(eq(recommendations.user_id, user.id), eq(recommendations.tmdb_id, tmdb_id)))
          .get()
        if (!rec) runtime.onFeedRefreshRequested?.(user.id, 'rescore')
        if (tmdb) {
          await autoSyncIfUnstreamable(runtime, tmdb, user, tmdb_id, title)
        }
      }
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/shortlist',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 204: { description: 'Removed from shortlist' } },
    }),
    (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      runtime.db
        .delete(shortlist)
        .where(and(eq(shortlist.user_id, user.id), eq(shortlist.tmdb_id, tmdb_id)))
        .run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/radarr',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 200: { description: 'Radarr movie status' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      return c.json(await radarrMovieStatus(runtime, tmdb_id), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/radarr',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: {
        200: { description: 'Queued in Radarr' },
        403: { description: 'Forbidden for child profiles', content: { 'application/json': { schema: ErrorSchema } } },
        502: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      if (user.is_child) {
        throw new HTTPException(403, { message: 'Child profiles cannot request downloads' })
      }
      let title = runtime.db.select().from(titles).where(eq(titles.tmdb_id, tmdb_id)).get() ?? null
      if (!title) {
        const tmdb = getTmdbClient(runtime)
        if (tmdb) title = await ensureTitle(runtime.db, tmdb, tmdb_id)
      }
      if (!title) throw new HTTPException(404, { message: 'Film not found' })
      try {
        await queueRadarrMovie(runtime, {
          tmdbId: tmdb_id,
          title: title.title,
          year: title.year,
          language: title.original_language,
          search: true,
        })
      } catch (err) {
        if (err instanceof RadarrError) {
          throw new HTTPException(502, { message: `Radarr error: ${err.message}` })
        }
        throw err
      }
      return c.json(await radarrMovieStatus(runtime, tmdb_id), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 200: { description: 'Full movie details' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      return forwardToDelegate(delegate, usersByRequest, user, 'GET', `/api/v1/titles/${tmdb_id}`)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/remakes',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 200: { description: 'Remakes and originals' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      return forwardToDelegate(delegate, usersByRequest, user, 'GET', `/api/v1/titles/${tmdb_id}/remakes`)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/series',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 200: { description: 'Movies in the same collection / series' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      return forwardToDelegate(delegate, usersByRequest, user, 'GET', `/api/v1/titles/${tmdb_id}/series`)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/reception',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({
          username: z.string().optional(),
          force: z.coerce.boolean().default(false),
        }),
      },
      responses: { 200: { description: 'Updated TitleDetail with audience reception' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const { username, force } = c.req.valid('query')
      const user = resolveHomeAssistantUser(runtime, c, username)
      const qs = force ? '?force=true' : ''
      return forwardToDelegate(
        delegate,
        usersByRequest,
        user,
        'POST',
        `/api/v1/titles/${tmdb_id}/reception${qs}`,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/integrations/home-assistant/people/{person_id}',
      request: {
        params: z.object({ person_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 200: { description: 'Person biography, affinity, and filmography' } },
    }),
    async (c) => {
      const { person_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      return forwardToDelegate(delegate, usersByRequest, user, 'GET', `/api/v1/people/${person_id}`)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/reaction',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 200: { description: 'Updated movie reaction' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      const body = await c.req.json()
      return forwardToDelegate(
        delegate,
        usersByRequest,
        user,
        'PUT',
        `/api/v1/titles/${tmdb_id}/reaction`,
        body,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/integrations/home-assistant/titles/{tmdb_id}/reaction',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: UsernameQuerySchema,
      },
      responses: { 204: { description: 'Cleared movie reaction' } },
    }),
    async (c) => {
      const { tmdb_id } = c.req.valid('param')
      const user = resolveHomeAssistantUser(runtime, c, c.req.valid('query').username)
      return forwardToDelegate(
        delegate,
        usersByRequest,
        user,
        'DELETE',
        `/api/v1/titles/${tmdb_id}/reaction`,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/integrations/home-assistant/ask',
      request: {
        query: z.object({
          username: z.string().optional(),
          available_only: z.coerce.boolean().default(false),
        }),
        body: {
          content: {
            'application/json': {
              schema: z.object({
                text: z.string().min(1).optional(),
                prompt: z.string().min(1).optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Natural-language Ask AI movie picks enriched for Home Assistant',
          content: { 'application/json': { schema: HomeAssistantAskResponseSchema } },
        },
        400: { description: 'Missing prompt', content: { 'application/json': { schema: ErrorSchema } } },
        502: { description: 'LLM error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const { username } = c.req.valid('query')
      const body = c.req.valid('json')
      const queryText = (body.text ?? body.prompt ?? '').trim()
      if (!queryText) throw new HTTPException(400, { message: 'Ask text is required' })
      const user = resolveHomeAssistantUser(runtime, c, username)

      const consideredRows = runtime.db
        .select({ tmdb_id: recommendations.tmdb_id, score: recommendations.score })
        .from(recommendations)
        .where(eq(recommendations.user_id, user.id))
        .orderBy(asc(recommendations.rank))
        .limit(60)
        .all()
      const considered = consideredRows.length

      let picks: { tmdb_id: number; why: string }[]
      try {
        picks = await askFeed(runtime, user, queryText)
      } catch (err) {
        if (err instanceof LlmError) throw new HTTPException(502, { message: err.message })
        throw err
      }
      if (picks.length === 0) {
        return c.json({ picks: [], considered }, 200)
      }

      const tmdbIds = picks.map((p) => p.tmdb_id)
      const titlesById = new Map(
        runtime.db
          .select()
          .from(titles)
          .where(inArray(titles.tmdb_id, tmdbIds))
          .all()
          .map((t) => [t.tmdb_id, t]),
      )
      const scoresById = new Map(consideredRows.map((r) => [r.tmdb_id, r.score]))
      const { jellyfinIds, shortlistIds, servicesByTmdb } = loadMovieContext(
        runtime.db,
        user,
        tmdbIds,
      )

      const enriched = []
      for (const pick of picks) {
        const title = titlesById.get(pick.tmdb_id)
        if (!title) continue
        const movie = buildHomeAssistantMovie(
          title,
          scoresById.get(pick.tmdb_id) ?? null,
          jellyfinIds,
          shortlistIds,
          servicesByTmdb,
        )
        enriched.push({ ...movie, why: pick.why })
      }
      return c.json({ picks: enriched, considered }, 200)
    },
  )

  return app
}
