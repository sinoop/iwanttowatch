/**
 * Main Hono server factory composing @iwanttowatch/engine with Node-only
 * auth, invites, guest voting rooms, admin settings, backups, Jellyfin,
 * IMDb dataset, Radarr/Acquisition Radar, Declutter Assistant, GitHub update
 * checker, background workers, signed cookies, GZip, ring-buffer logs, /healthz,
 * and static SPA serving.
 */

import fs from 'node:fs'
import { OpenAPIHono } from '@hono/zod-openapi'
import { LlmError, TmdbAuthError, TmdbError, TmdbNotFound } from '@iwanttowatch/core'
import {
  SERVER_CAPABILITIES,
  connectorStatus,
  createEngineApp,
  createEngineRuntime,
  getEngineOpenApiDocument,
  getSetting,
  getTmdbClient,
  libraryItems,
  titles,
  users,
  type EngineDb,
  type EngineRuntime,
  type ServerSettingsExtras,
  type UserRow,
} from '@iwanttowatch/engine'
import { openNodeDatabase } from './db'
import type Database from 'better-sqlite3'
import { eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import {
  BackupWorker,
  DB_COMPACT_DAYS_SETTING,
  DB_COMPACT_ENABLED_SETTING,
  DB_COMPACT_LAST_AT_SETTING,
  DEFAULT_COMPACT_DAYS,
  dbSizeBytes,
  type BackupWorkerOptions,
} from './backups'
import { ServerConfig, type ServerConfigOptions } from './config'
import { createNodeSecretCodec } from './crypto'
import { FeedWorker, type FeedWorkerOptions } from './feedWorker'
import { IMDB_STATUS_KEY, isImdbEnabled, lookupImdbRatings } from './imdb'
import { ImportWorker } from './importWorker'
import {
  JELLYFIN_STATUS_KEY,
  JELLYFIN_WEBHOOK_TOKEN_SETTING,
  JellyfinWorker,
  type JellyfinWorkerOptions,
} from './jellyfinWorker'
import { RingBufferLogHandler, accessLogMiddleware } from './logs'
import { isAutoDownloadEnabled, runAutoDownloader } from './radar'
import {
  DEFAULT_RADARR_MIN_AVAILABILITY,
  RADARR_MIN_AVAILABILITY_SETTING,
  RADARR_QUALITY_PROFILE_SETTING,
  RADARR_ROOT_FOLDER_SETTING,
  RADARR_URL_SETTING,
  autoSyncIfUnstreamable,
  getLanguageRootFolders,
  isRadarrAutoSyncEnabled,
} from './radarrService'
import {
  SONARR_AUTO_SYNC_SHORTLIST_SETTING,
  SONARR_QUALITY_PROFILE_SETTING,
  SONARR_ROOT_FOLDER_SETTING,
  SONARR_URL_SETTING,
  getSonarrLanguageRootFolders,
  maybeAutoSyncShortlistedSeries,
} from './sonarrService'
import { DEBUG_PROFILING_SETTING, createAdminSettingsRouter } from './routes/adminSettings'
import {
  JELLYFIN_URL_SETTING,
  createAuthRouter,
  type AuthRouterHooks,
} from './routes/auth'
import { createBackupsRouter } from './routes/backups'
import { createDeclutterRouter } from './routes/declutter'
import { HOME_ASSISTANT_KEY_SETTING, createIntegrationsRouter } from './routes/integrations'
import { createInvitesRouter, type InvitesRouterOptions } from './routes/invites'
import { createJellyfinRouter } from './routes/jellyfin'
import { MCP_KEY_SETTING, createMcpRouter } from './routes/mcp'
import { createRadarRouter } from './routes/radar'
import { createVoteRouter, type VoteRouterOptions } from './routes/vote'
import { getSession, sessionMiddleware } from './session'
import { gzipMiddleware, mountStaticSpa } from './static'
import { UpdateChecker, isUpdateCheckEnabled, type UpdateCheckerOptions } from './updates'

export interface CreateServerAppOptions {
  config?: ServerConfig | ServerConfigOptions
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  /** Start background workers automatically. Defaults to true; set false for openapi/one-shot tools. */
  startWorkers?: boolean
  authHooks?: AuthRouterHooks
  inviteOptions?: InvitesRouterOptions
  voteOptions?: VoteRouterOptions
  feedWorkerOptions?: Omit<FeedWorkerOptions, 'dataDir'>
  jellyfinWorkerOptions?: JellyfinWorkerOptions
  backupWorkerOptions?: BackupWorkerOptions
  updateCheckerOptions?: UpdateCheckerOptions
  onFeedRefreshRequested?: (userId: number, mode: 'build' | 'rescore') => void
  onImportCreated?: (jobId: number) => void
  lookupImdbRatings?: (imdbIds: readonly string[]) => Map<string, [number, number]>
}

export interface ServerAppHandle {
  app: OpenAPIHono
  db: EngineDb
  sqlite: Database.Database
  runtime: EngineRuntime
  config: ServerConfig
  logBuffer: RingBufferLogHandler
  updateChecker: UpdateChecker
  feedWorker: FeedWorker
  importWorker: ImportWorker
  jellyfinWorker: JellyfinWorker
  backupWorker: BackupWorker
  openApiDocument: () => ReturnType<typeof getEngineOpenApiDocument>
  close: () => void
}

function buildServerExtras(
  db: EngineDb,
  sqlite: Database.Database,
  updateChecker: UpdateChecker,
  version: string,
  isAdmin: boolean,
): ServerSettingsExtras {
  const rawDays = getSetting(db, DB_COMPACT_DAYS_SETTING)
  const compactDays =
    rawDays && /^\d+$/.test(rawDays) ? Number.parseInt(rawDays, 10) : DEFAULT_COMPACT_DAYS
  const jfUrl = getSetting(db, JELLYFIN_URL_SETTING)
  const jfSync = db
    .select()
    .from(connectorStatus)
    .where(eq(connectorStatus.connector, JELLYFIN_STATUS_KEY))
    .get()
  const jfWebhookToken = getSetting(db, JELLYFIN_WEBHOOK_TOKEN_SETTING)
  const linkedUsersRow = db
    .select({ c: sql<number>`count(*)` })
    .from(users)
    .where(isNotNull(users.jellyfin_user_id))
    .get()
  const libraryMoviesRow = db
    .select({ c: sql<number>`count(distinct ${libraryItems.item_id})` })
    .from(libraryItems)
    .get()
  const unmatchedRows = db
    .selectDistinct({ name: libraryItems.name, year: libraryItems.year })
    .from(libraryItems)
    .where(isNull(libraryItems.tmdb_id))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name))

  const imdbSync = db
    .select()
    .from(connectorStatus)
    .where(eq(connectorStatus.connector, IMDB_STATUS_KEY))
    .get()
  const ratedFilmsRow = db
    .select({ c: sql<number>`count(*)` })
    .from(titles)
    .where(isNotNull(titles.imdb_votes))
    .get()

  const radarrUrl = getSetting(db, RADARR_URL_SETTING)
  const radarrProfileRaw = getSetting(db, RADARR_QUALITY_PROFILE_SETTING)
  const updateEnabled = isUpdateCheckEnabled(db)
  const updateStatus = updateChecker.getStatus(updateEnabled, version)

  const sonarrUrl = getSetting(db, SONARR_URL_SETTING)
  const sonarrProfileRaw = getSetting(db, SONARR_QUALITY_PROFILE_SETTING)
  return {
    update_check_enabled: updateEnabled,
    latest_version: updateStatus.latest_version,
    latest_release_url: updateStatus.latest_release_url,
    update_available: updateStatus.update_available,
    update_checked_at: updateStatus.checked_at,
    mcp_enabled: getSetting(db, MCP_KEY_SETTING) !== null,
    home_assistant_enabled: getSetting(db, HOME_ASSISTANT_KEY_SETTING) !== null,
    profiling_enabled: getSetting(db, DEBUG_PROFILING_SETTING) === 'on',
    db_compact_enabled: getSetting(db, DB_COMPACT_ENABLED_SETTING) === 'on',
    db_compact_days: compactDays,
    db_compact_last_at: getSetting(db, DB_COMPACT_LAST_AT_SETTING),
    db_size_bytes: dbSizeBytes(sqlite),
    jellyfin: {
      url: jfUrl,
      linked_users: Number(linkedUsersRow?.c ?? 0),
      library_movies: Number(libraryMoviesRow?.c ?? 0),
      unmatched: unmatchedRows
        .slice(0, 20)
        .map((r) => (r.year && !r.name.includes(String(r.year)) ? `${r.name} (${r.year})` : r.name)),
      unmatched_count: unmatchedRows.length,
      synced_at: jfSync?.synced_at ?? null,
      error: jfSync?.error ?? null,
      webhook_at: jfSync?.webhook_at ?? null,
      webhook_path:
        isAdmin && jfWebhookToken ? `/api/v1/webhooks/jellyfin?token=${jfWebhookToken}` : null,
    },
    imdb: {
      enabled: isImdbEnabled(db),
      updated_at: imdbSync?.synced_at ?? null,
      error: imdbSync?.error ?? null,
      rated_films: Number(ratedFilmsRow?.c ?? 0),
    },
    radarr: radarrUrl
      ? {
          configured: true,
          url: radarrUrl,
          quality_profile_id:
            radarrProfileRaw && /^\d+$/.test(radarrProfileRaw)
              ? Number.parseInt(radarrProfileRaw, 10)
              : null,
          root_folder_path: getSetting(db, RADARR_ROOT_FOLDER_SETTING),
          minimum_availability:
            getSetting(db, RADARR_MIN_AVAILABILITY_SETTING) ?? DEFAULT_RADARR_MIN_AVAILABILITY,
          auto_sync_shortlist: isRadarrAutoSyncEnabled(db),
          profiles: [],
          root_folders: [],
          language_root_folders: getLanguageRootFolders(db),
          error: null,
        }
      : {
          configured: false,
          url: null,
          quality_profile_id: null,
          root_folder_path: null,
          minimum_availability: DEFAULT_RADARR_MIN_AVAILABILITY,
          auto_sync_shortlist: false,
          profiles: [],
          root_folders: [],
          language_root_folders: {},
          error: null,
        },
    sonarr: sonarrUrl
      ? {
          configured: true,
          url: sonarrUrl,
          quality_profile_id:
            sonarrProfileRaw && /^\d+$/.test(sonarrProfileRaw)
              ? Number.parseInt(sonarrProfileRaw, 10)
              : null,
          root_folder_path: getSetting(db, SONARR_ROOT_FOLDER_SETTING),
          auto_sync_shortlist: getSetting(db, SONARR_AUTO_SYNC_SHORTLIST_SETTING) === 'true',
          profiles: [],
          root_folders: [],
          language_root_folders: getSonarrLanguageRootFolders(db),
          error: null,
        }
      : {
          configured: false,
          url: null,
          quality_profile_id: null,
          root_folder_path: null,
          auto_sync_shortlist: false,
          profiles: [],
          root_folders: [],
          language_root_folders: {},
          error: null,
        },
  }
}

export function createServerApp(options: CreateServerAppOptions = {}): ServerAppHandle {
  const config =
    options.config instanceof ServerConfig ? options.config : new ServerConfig(options.config)
  fs.mkdirSync(config.dataDir, { recursive: true })
  const secretKey = config.resolveSecretKey()
  const secretCodec = createNodeSecretCodec(secretKey)
  const { db, sqlite, close: closeDb } = openNodeDatabase(config.databasePath)
  const logBuffer = new RingBufferLogHandler()

  const updateChecker = new UpdateChecker({
    apiUrl: config.updateCheckUrl,
    currentVersion: config.version,
    fetchFn: options.fetchFn,
    ...options.updateCheckerOptions,
  })

  const resolveParentUser = (c: Context): UserRow | null => {
    const userId = getSession(c).data.user_id
    if (userId == null) return null
    return db.select().from(users).where(eq(users.id, userId)).get() ?? null
  }

  const resolveUser = (c: Context): UserRow | null => {
    const parent = resolveParentUser(c)
    if (!parent) return null
    const session = getSession(c)
    const childId = session.data.child_id
    if (childId != null) {
      const child = db.select().from(users).where(eq(users.id, childId)).get()
      if (!child || !child.is_child) {
        session.setChildId(undefined)
        return parent
      }
      return child
    }
    return parent
  }

  // Forward-declared workers wired into runtime hooks.
  let feedWorker!: FeedWorker
  let importWorker!: ImportWorker

  const runtime = createEngineRuntime({
    db,
    tmdbBaseUrl: config.tmdbBaseUrl,
    watchmodeBaseUrl: config.watchmodeBaseUrl,
    version: config.version,
    fetchFn: options.fetchFn,
    sleepFn: options.sleepFn,
    rateLimitPerSecond: options.rateLimitPerSecond,
    secrets: secretCodec,
    capabilities: SERVER_CAPABILITIES,
    resolveUser,
    resolveParentUser,
    onChildDeleted: (childId, c) => {
      const session = getSession(c)
      if (session.data.child_id === childId) {
        session.setChildId(undefined)
      }
    },
    getServerSettingsExtras: (isAdmin) =>
      buildServerExtras(db, sqlite, updateChecker, config.version, isAdmin),
    onFeedRefreshRequested: (userId, mode, scope) => {
      options.onFeedRefreshRequested?.(userId, mode)
      if (mode === 'build') feedWorker.request(userId, scope ?? 'main')
      else feedWorker.rescoreSoon(userId)
    },
    onImportCreated: (jobId) => {
      options.onImportCreated?.(jobId)
      importWorker.submit(jobId)
    },
    lookupImdbRatings:
      options.lookupImdbRatings ??
      ((imdbIds) => lookupImdbRatings(config.dataDir, imdbIds) ?? new Map()),
    onShortlistAdded: async (user, tmdbId, mediaType = 'movie') => {
      if (mediaType === 'tv') {
        await maybeAutoSyncShortlistedSeries(runtime, tmdbId)
        return
      }
      const tmdb = getTmdbClient(runtime)
      if (tmdb) await autoSyncIfUnstreamable(runtime, tmdb, user, tmdbId)
    },
  })

  feedWorker = new FeedWorker(runtime, {
    dataDir: config.dataDir,
    onError: (msg) => logBuffer.warn('iwanttowatch.feed', msg),
    onFeedBuilt: async (userId) => {
      if (!isAutoDownloadEnabled(db)) return
      const user = db.select().from(users).where(eq(users.id, userId)).get()
      const tmdb = getTmdbClient(runtime)
      if (user?.is_admin && tmdb) {
        try {
          await runAutoDownloader(runtime, tmdb, user, false)
        } catch (err) {
          logBuffer.warn('iwanttowatch.radar', `Auto-downloader failed: ${String(err)}`)
        }
      }
    },
    ...options.feedWorkerOptions,
  })

  importWorker = new ImportWorker(runtime, {
    onDone: (userId) => feedWorker.request(userId),
    onError: (msg) => logBuffer.error('iwanttowatch.imports', msg),
  })

  const jellyfinWorker = new JellyfinWorker(runtime, {
    onError: (msg) => logBuffer.error('iwanttowatch.jellyfin', msg),
    ...options.jellyfinWorkerOptions,
  })

  const backupWorker = new BackupWorker(db, sqlite, config.backupDir, {
    onError: (msg) => logBuffer.error('iwanttowatch.backups', msg),
    ...options.backupWorkerOptions,
  })

  if (options.startWorkers !== false) {
    feedWorker.start()
    importWorker.start()
    jellyfinWorker.start()
    backupWorker.start()
  }

  const app = new OpenAPIHono()

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ detail: err.message }, err.status)
    }
    if (err instanceof TmdbAuthError) {
      return c.json({ detail: err.message }, 401)
    }
    if (err instanceof TmdbNotFound) {
      return c.json({ detail: `Not found on TMDb: ${err.message}` }, 404)
    }
    if (err instanceof TmdbError || err instanceof LlmError) {
      return c.json({ detail: err.message }, 502)
    }
    const msg = err instanceof Error ? err.message : 'Internal server error'
    logBuffer.error('iwanttowatch.server', msg)
    return c.json({ detail: msg }, 500)
  })

  app.use('*', gzipMiddleware(1000))
  app.use('*', accessLogMiddleware(logBuffer))
  app.use('*', sessionMiddleware(secretKey))

  // Server-only household, connector, integration & worker routes
  app.route(
    '/',
    createAuthRouter(runtime, {
      onJellyfinSyncRequested: () => {
        options.authHooks?.onJellyfinSyncRequested?.()
        jellyfinWorker.requestFullSync()
      },
    }),
  )
  app.route('/', createInvitesRouter(runtime, options.inviteOptions))
  app.route('/', createVoteRouter(runtime, options.voteOptions))
  app.route('/', createBackupsRouter(runtime, sqlite, config.backupDir))
  app.route('/', createJellyfinRouter(runtime, jellyfinWorker))
  app.route('/', createRadarRouter(runtime))
  app.route('/', createDeclutterRouter(runtime))
  app.route('/', createIntegrationsRouter(runtime))
  app.route(
    '/',
    createAdminSettingsRouter(runtime, {
      sqlite,
      dataDir: config.dataDir,
      logBuffer,
      updateChecker,
      feedWorker,
      jellyfinWorker,
    }),
  )

  // Shared cross-platform engine routes
  app.route('/', createEngineApp(runtime))

  // Read-only MCP endpoint (excluded from OpenAPI schema)
  app.route('/', createMcpRouter(runtime))

  // Healthcheck (excluded from OpenAPI schema)
  app.get('/healthz', (c) => {
    sqlite.prepare('SELECT 1').get()
    return c.json({ status: 'ok' }, 200)
  })

  if (config.staticDir) {
    mountStaticSpa(app, config.staticDir)
  }

  return {
    app,
    db,
    sqlite,
    runtime,
    config,
    logBuffer,
    updateChecker,
    feedWorker,
    importWorker,
    jellyfinWorker,
    backupWorker,
    openApiDocument: () => getEngineOpenApiDocument(app, config.version),
    close: () => {
      feedWorker.stop()
      importWorker.stop()
      jellyfinWorker.stop()
      backupWorker.stop()
      closeDb()
    },
  }
}
