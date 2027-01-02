/**
 * Acquisition Radar & Radarr title/shortlist routes,
 * mirroring server/src/iwanttowatch/api/radar.py and Radarr endpoints in api/feed.py.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { RadarrError, SonarrError } from '@iwanttowatch/core'
import {
  ErrorSchema,
  ImdbScoreSchema,
  SonarrSeriesStatusSchema,
  getSetting,
  requireAdmin,
  requireAdult,
  requireTmdb,
  requireUser,
  titles,
  type EngineRuntime,
} from '@iwanttowatch/engine'
import { queueSonarrSeries, sonarrSeriesStatus } from '../sonarrService'
import { eq, inArray } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import {
  DEFAULT_AUTO_MIN_FREE_GB,
  DEFAULT_AUTO_MIN_MATCH,
  DEFAULT_AUTO_MIN_VOTES,
  DEFAULT_AUTO_RELEASED_ONLY,
  DEFAULT_AUTO_WEEKLY_LIMIT,
  getAutoDownloadStatus,
  inspectMissingCandidates,
  inspectTheatricalCandidates,
  queueRadarCandidates,
  runAutoDownloader,
  saveAutoDownloadConfig,
} from '../radar'
import {
  DEFAULT_RADARR_MIN_AVAILABILITY,
  RADARR_MIN_AVAILABILITY_SETTING,
  RADARR_QUALITY_PROFILE_SETTING,
  RADARR_ROOT_FOLDER_SETTING,
  batchSyncShortlist,
  inspectShortlistSync,
  queueRadarrMovie,
  radarrClientFromSettings,
  radarrMovieStatus,
} from '../radarrService'

const RadarRootFolderSchema = z
  .object({
    path: z.string(),
    free_space_bytes: z.number().int().nullable(),
    free_space_gb: z.number().nullable(),
    free_space_formatted: z.string().nullable(),
    below_threshold: z.boolean(),
  })
  .openapi('RadarRootFolder')

const RadarItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    status: z.string().nullable(),
    runtime: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    genres: z.array(z.string()),
    match_pct: z.number().int(),
    reasons: z.array(z.string()),
    imdb: ImdbScoreSchema.nullable(),
    radarr_status: z.string(),
    radarr_movie_id: z.number().int().nullable(),
    radarr_url: z.string().nullable(),
    is_theatrical: z.boolean(),
    theatrical_release_date: z.string().nullable(),
  })
  .openapi('RadarItem')

const MissingCandidatesResponseSchema = z
  .object({
    radarr_configured: z.boolean(),
    scope: z.string(),
    min_match: z.number().int(),
    total_missing: z.number().int(),
    to_request_count: z.number().int(),
    downloading_count: z.number().int(),
    downloaded_count: z.number().int(),
    root_folders: z.array(RadarRootFolderSchema),
    min_free_space_bytes: z.number().int().nullable(),
    min_free_space_formatted: z.string().nullable(),
    items: z.array(RadarItemSchema),
  })
  .openapi('MissingCandidatesResponse')

const TheatricalRadarResponseSchema = z
  .object({
    radarr_configured: z.boolean(),
    region: z.string(),
    total_theatrical: z.number().int(),
    to_track_count: z.number().int(),
    tracking_count: z.number().int(),
    downloaded_count: z.number().int(),
    items: z.array(RadarItemSchema),
  })
  .openapi('TheatricalRadarResponse')

const RadarQueueResponseSchema = z
  .object({
    success: z.boolean(),
    requested_count: z.number().int(),
    failed_count: z.number().int(),
    items: z.array(
      z.object({
        tmdb_id: z.number().int(),
        title: z.string(),
        status: z.string(),
        detail: z.string(),
      }),
    ),
  })
  .openapi('RadarQueueResponse')

const AutoDownloadConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    min_match: z.number().int().min(50).max(100).default(DEFAULT_AUTO_MIN_MATCH),
    min_free_space_gb: z.number().int().min(0).max(100_000).default(DEFAULT_AUTO_MIN_FREE_GB),
    weekly_limit: z.number().int().min(1).max(100).default(DEFAULT_AUTO_WEEKLY_LIMIT),
    min_votes: z.number().int().min(0).max(1_000_000).default(DEFAULT_AUTO_MIN_VOTES),
    released_only: z.boolean().default(DEFAULT_AUTO_RELEASED_ONLY),
  })
  .openapi('AutoDownloadConfig')

const AutoDownloadHistoryItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    year: z.number().int().nullable(),
    match_pct: z.number().int(),
    root_folder: z.string().nullable(),
    queued_at: z.string(),
  })
  .openapi('AutoDownloadHistoryItem')

const AutoDownloadLastRunSchema = z
  .object({
    ran_at: z.string(),
    queued_count: z.number().int(),
    skipped_low_space: z.number().int(),
    skipped_weekly_cap: z.number().int(),
    skipped_votes: z.number().int(),
    skipped_unreleased: z.number().int(),
    detail: z.string(),
  })
  .openapi('AutoDownloadLastRun')

const AutoDownloadStatusResponseSchema = z
  .object({
    radarr_configured: z.boolean(),
    config: AutoDownloadConfigSchema,
    downloads_this_week: z.number().int(),
    remaining_weekly_quota: z.number().int(),
    root_folders: z.array(RadarRootFolderSchema),
    has_sufficient_space: z.boolean(),
    min_free_space_bytes: z.number().int().nullable(),
    min_free_space_formatted: z.string().nullable(),
    last_run: z.union([AutoDownloadLastRunSchema, z.null()]),
    history: z.array(AutoDownloadHistoryItemSchema),
  })
  .openapi('AutoDownloadStatusResponse')

const AutoDownloadRunResponseSchema = z
  .object({
    queued_count: z.number().int(),
    queued_items: z.array(AutoDownloadHistoryItemSchema),
    skipped_low_space: z.number().int(),
    skipped_weekly_cap: z.number().int(),
    skipped_votes: z.number().int(),
    skipped_unreleased: z.number().int(),
    detail: z.string(),
    status: AutoDownloadStatusResponseSchema,
  })
  .openapi('AutoDownloadRunResponse')

const RadarrMovieStatusSchema = z
  .object({
    configured: z.boolean(),
    movie_id: z.number().int().nullable().optional(),
    title: z.string().nullable().optional(),
    has_file: z.boolean().optional(),
    monitored: z.boolean().optional(),
    is_available: z.boolean().optional(),
    status: z.string().nullable().optional(),
    radarr_url: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
  })
  .openapi('RadarrMovieStatus')

const ShortlistSyncItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    year: z.number().int().nullable(),
    status: z.string(),
    detail: z.string(),
  })
  .openapi('RadarrShortlistItemStatus')

const RadarrShortlistStatusSchema = z
  .object({
    configured: z.boolean(),
    auto_sync: z.boolean(),
    scope: z.string(),
    total_shortlisted: z.number().int(),
    unstreamable_count: z.number().int(),
    to_request_count: z.number().int(),
    downloading_count: z.number().int(),
    downloaded_count: z.number().int(),
    available_count: z.number().int(),
    failed_count: z.number().int().default(0),
    items: z.array(ShortlistSyncItemSchema),
  })
  .openapi('RadarrShortlistStatus')

const ShortlistSyncResponseSchema = z
  .object({
    configured: z.boolean(),
    auto_sync: z.boolean().optional(),
    scope: z.string(),
    total_shortlisted: z.number().int(),
    unstreamable_count: z.number().int(),
    to_request_count: z.number().int().optional(),
    requested_count: z.number().int().default(0),
    downloading_count: z.number().int(),
    downloaded_count: z.number().int(),
    available_count: z.number().int(),
    failed_count: z.number().int(),
    items: z.array(ShortlistSyncItemSchema),
  })
  .openapi('RadarrShortlistSyncResponse')

export function createRadarRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/library/radar/missing',
      request: {
        query: z.object({
          min_match: z.coerce.number().int().min(1).max(100).default(70),
          scope: z.string().default('user'),
        }),
      },
      responses: {
        200: {
          description: 'Unwatched high-match picks missing from streaming and Jellyfin',
          content: { 'application/json': { schema: MissingCandidatesResponseSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const { min_match, scope } = c.req.valid('query')
      return c.json(await inspectMissingCandidates(runtime, tmdb, user, min_match, scope), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/library/radar/theatrical',
      request: {
        query: z.object({
          min_match: z.coerce.number().int().min(1).max(100).default(50),
          region: z.string().optional(),
        }),
      },
      responses: {
        200: {
          description: 'High-taste theatrical releases and Radarr tracking status',
          content: { 'application/json': { schema: TheatricalRadarResponseSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const { min_match, region } = c.req.valid('query')
      return c.json(await inspectTheatricalCandidates(runtime, tmdb, user, region, min_match), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/radar/queue',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                tmdb_ids: z.array(z.number().int()),
                minimum_availability: z.string().nullable().optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Queued radar candidates in Radarr',
          content: { 'application/json': { schema: RadarQueueResponseSchema } },
        },
        400: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdult(runtime, c)
      const body = c.req.valid('json')
      try {
        return c.json(
          await queueRadarCandidates(runtime, body.tmdb_ids, body.minimum_availability),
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
      method: 'get',
      path: '/api/v1/library/radar/auto-download',
      responses: {
        200: {
          description: 'Auto-downloader settings, HDD free space, weekly quota, and history',
          content: { 'application/json': { schema: AutoDownloadStatusResponseSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      return c.json(await getAutoDownloadStatus(runtime), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/library/radar/auto-download',
      request: {
        body: { content: { 'application/json': { schema: AutoDownloadConfigSchema } } },
      },
      responses: {
        200: {
          description: 'Updated auto-downloader configuration',
          content: { 'application/json': { schema: AutoDownloadStatusResponseSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      saveAutoDownloadConfig(runtime.db, body)
      return c.json(await getAutoDownloadStatus(runtime), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/library/radar/auto-download/run',
      responses: {
        200: {
          description: 'Executed auto-downloader immediately',
          content: { 'application/json': { schema: AutoDownloadRunResponseSchema } },
        },
        400: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdmin(runtime, c)
      const tmdb = requireTmdb(runtime)
      try {
        return c.json(await runAutoDownloader(runtime, tmdb, user, true), 200)
      } catch (err) {
        if (err instanceof RadarrError) throw new HTTPException(400, { message: err.message })
        throw err
      }
    },
  )

  // Radarr title & shortlist endpoints (from api/feed.py)
  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/shortlist/radarr',
      request: { query: z.object({ scope: z.string().default('user') }) },
      responses: {
        200: {
          description: 'Inspect shortlist streaming and Radarr status',
          content: { 'application/json': { schema: RadarrShortlistStatusSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const tmdb = requireTmdb(runtime)
      return c.json(await inspectShortlistSync(runtime, tmdb, user, c.req.valid('query').scope), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/shortlist/radarr',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z
                .object({
                  scope: z.string().default('user'),
                  tmdb_ids: z.array(z.number().int()).nullable().optional(),
                })
                .optional(),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Queued unstreamable shortlisted films in Radarr',
          content: { 'application/json': { schema: ShortlistSyncResponseSchema } },
        },
        400: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const tmdb = requireTmdb(runtime)
      const body = c.req.valid('json') ?? { scope: 'user' }
      try {
        return c.json(
          await batchSyncShortlist(runtime, tmdb, user, body.scope ?? 'user', body.tmdb_ids ?? undefined),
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
      path: '/api/v1/titles/batch/radarr',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({ tmdb_ids: z.array(z.number().int()).min(1).max(200) }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Batch queued movies in Radarr',
          content: {
            'application/json': {
              schema: z.object({
                queued_count: z.number().int(),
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
      requireAdult(runtime, c)
      const client = radarrClientFromSettings(runtime)
      if (!client) throw new HTTPException(400, { message: 'Radarr is not configured in Settings' })

      const uniqueIds = [...new Set(c.req.valid('json').tmdb_ids)]
      let profileId: number | null = null
      let defaultRoot: string | null = null
      try {
        const rawProfile = getSetting(runtime.db, RADARR_QUALITY_PROFILE_SETTING)
        profileId = rawProfile && /^\d+$/.test(rawProfile) ? Number.parseInt(rawProfile, 10) : null
        if (profileId == null) {
          const profiles = await client.qualityProfiles()
          if (profiles.length === 0 || typeof profiles[0]?.id !== 'number') {
            throw new RadarrError('No quality profiles found in Radarr')
          }
          profileId = profiles[0].id
        }
        defaultRoot = getSetting(runtime.db, RADARR_ROOT_FOLDER_SETTING)
        if (!defaultRoot) {
          const folders = await client.rootFolders()
          if (folders.length === 0 || typeof folders[0]?.path !== 'string') {
            throw new RadarrError('No root folders found in Radarr')
          }
          defaultRoot = folders[0].path
        }
      } catch (err) {
        if (err instanceof RadarrError) throw new HTTPException(400, { message: err.message })
        throw err
      }

      const minAvail =
        getSetting(runtime.db, RADARR_MIN_AVAILABILITY_SETTING) ?? DEFAULT_RADARR_MIN_AVAILABILITY
      const titleMap = new Map(
        runtime.db
          .select()
          .from(titles)
          .where(inArray(titles.tmdb_id, uniqueIds))
          .all()
          .map((t) => [t.tmdb_id, t]),
      )

      let queuedCount = 0
      let failedCount = 0
      const errors: string[] = []
      for (const tmdbId of uniqueIds) {
        const t = titleMap.get(tmdbId)
        try {
          await queueRadarrMovie(runtime, {
            tmdbId,
            title: t?.title ?? null,
            year: t?.year ?? null,
            language: t?.original_language ?? null,
            client,
            profileId,
            defaultRootFolder: defaultRoot,
            minAvail,
            search: true,
          })
          queuedCount += 1
        } catch (err) {
          failedCount += 1
          errors.push(`${t ? t.title : `TMDb ${tmdbId}`}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      return c.json({ queued_count: queuedCount, failed_count: failedCount, errors }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}/radarr',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'Current Radarr status for a movie',
          content: { 'application/json': { schema: RadarrMovieStatusSchema } },
        },
      },
    }),
    async (c) => {
      requireUser(runtime, c)
      return c.json(await radarrMovieStatus(runtime, c.req.valid('param').tmdb_id), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/radarr',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'Queued movie in Radarr and returned updated status',
          content: { 'application/json': { schema: RadarrMovieStatusSchema } },
        },
        400: { description: 'Radarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdult(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const titleRow = runtime.db.select().from(titles).where(eq(titles.tmdb_id, tmdb_id)).get()
      try {
        await queueRadarrMovie(runtime, {
          tmdbId: tmdb_id,
          title: titleRow?.title ?? null,
          year: titleRow?.year ?? null,
          language: titleRow?.original_language ?? null,
          search: true,
        })
      } catch (err) {
        if (err instanceof RadarrError) throw new HTTPException(400, { message: err.message })
        throw err
      }
      return c.json(await radarrMovieStatus(runtime, tmdb_id), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}/sonarr',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'Current Sonarr status for a TV series',
          content: { 'application/json': { schema: SonarrSeriesStatusSchema } },
        },
      },
    }),
    async (c) => {
      requireUser(runtime, c)
      return c.json(await sonarrSeriesStatus(runtime, c.req.valid('param').tmdb_id), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/sonarr',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'Queued TV series in Sonarr and returned updated status',
          content: { 'application/json': { schema: SonarrSeriesStatusSchema } },
        },
        400: { description: 'Sonarr error', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdult(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      try {
        return c.json(await queueSonarrSeries(runtime, tmdb_id, true), 200)
      } catch (err) {
        if (err instanceof SonarrError) throw new HTTPException(400, { message: err.message })
        throw err
      }
    },
  )

  return app
}
