/**
 * Main Hono server factory composing @iwanttowatch/engine with Node-only
 * auth, invites, guest voting rooms, admin settings, signed cookies, GZip,
 * ring-buffer logs, /healthz, and static SPA serving.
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
  libraryItems,
  titles,
  users,
  type EngineDb,
  type EngineRuntime,
  type ServerSettingsExtras,
  type UserRow,
} from '@iwanttowatch/engine'
import { openNodeDatabase } from '@iwanttowatch/engine/node'
import type Database from 'better-sqlite3'
import { eq, isNotNull, isNull, sql } from 'drizzle-orm'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ServerConfig, type ServerConfigOptions } from './config'
import { createNodeSecretCodec } from './crypto'
import { RingBufferLogHandler, accessLogMiddleware } from './logs'
import {
  DB_COMPACT_DAYS_SETTING,
  DB_COMPACT_ENABLED_SETTING,
  DB_COMPACT_LAST_AT_SETTING,
  DEBUG_PROFILING_SETTING,
  DEFAULT_COMPACT_DAYS,
  UPDATE_CHECK_ENABLED_SETTING,
  createAdminSettingsRouter,
  type AdminSettingsHooks,
} from './routes/adminSettings'
import {
  JELLYFIN_URL_SETTING,
  createAuthRouter,
  type AuthRouterHooks,
} from './routes/auth'
import { createInvitesRouter, type InvitesRouterOptions } from './routes/invites'
import { createVoteRouter, type VoteRouterOptions } from './routes/vote'
import { getSession, sessionMiddleware } from './session'
import { gzipMiddleware, mountStaticSpa } from './static'

export interface CreateServerAppOptions {
  config?: ServerConfig | ServerConfigOptions
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  authHooks?: AuthRouterHooks
  inviteOptions?: InvitesRouterOptions
  voteOptions?: VoteRouterOptions
  adminSettingsHooks?: AdminSettingsHooks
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
  openApiDocument: () => ReturnType<typeof getEngineOpenApiDocument>
  close: () => void
}

function dbSizeBytes(dbPath: string): number {
  let total = 0
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      const stat = fs.statSync(`${dbPath}${suffix}`)
      total += stat.size
    } catch {
      // ignore missing sidecar files
    }
  }
  return total
}

function buildServerExtras(
  db: EngineDb,
  dbPath: string,
  isAdmin: boolean,
): ServerSettingsExtras {
  const rawDays = getSetting(db, DB_COMPACT_DAYS_SETTING)
  const compactDays =
    rawDays && /^\d+$/.test(rawDays) ? Number.parseInt(rawDays, 10) : DEFAULT_COMPACT_DAYS
  const jfUrl = getSetting(db, JELLYFIN_URL_SETTING)
  const jfSync = db
    .select()
    .from(connectorStatus)
    .where(eq(connectorStatus.connector, 'jellyfin'))
    .get()
  const jfWebhookToken = getSetting(db, 'jellyfin_webhook_token')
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
    .where(eq(connectorStatus.connector, 'imdb'))
    .get()
  const ratedFilmsRow = db
    .select({ c: sql<number>`count(*)` })
    .from(titles)
    .where(isNotNull(titles.imdb_votes))
    .get()

  const radarrUrl = getSetting(db, 'radarr_url')
  const radarrProfileRaw = getSetting(db, 'radarr_quality_profile_id')
  let langFolders: Record<string, string> = {}
  const rawLangFolders = getSetting(db, 'radarr_language_root_folders')
  if (rawLangFolders) {
    try {
      const parsed = JSON.parse(rawLangFolders)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        langFolders = parsed as Record<string, string>
      }
    } catch {
      // ignore malformed JSON
    }
  }

  return {
    update_check_enabled: getSetting(db, UPDATE_CHECK_ENABLED_SETTING) !== 'off',
    latest_version: null,
    latest_release_url: null,
    update_available: false,
    update_checked_at: null,
    mcp_enabled: getSetting(db, 'mcp_key_hash') !== null,
    home_assistant_enabled: getSetting(db, 'home_assistant_key_hash') !== null,
    profiling_enabled: getSetting(db, DEBUG_PROFILING_SETTING) === 'on',
    db_compact_enabled: getSetting(db, DB_COMPACT_ENABLED_SETTING) === 'on',
    db_compact_days: compactDays,
    db_compact_last_at: getSetting(db, DB_COMPACT_LAST_AT_SETTING),
    db_size_bytes: dbSizeBytes(dbPath),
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
      enabled: getSetting(db, 'imdb_ratings') === 'on',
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
          root_folder_path: getSetting(db, 'radarr_root_folder_path'),
          minimum_availability: getSetting(db, 'radarr_min_availability') ?? 'released',
          auto_sync_shortlist: getSetting(db, 'radarr_auto_sync_shortlist') === 'on',
          profiles: [],
          root_folders: [],
          language_root_folders: langFolders,
          error: null,
        }
      : {
          configured: false,
          url: null,
          quality_profile_id: null,
          root_folder_path: null,
          minimum_availability: 'released',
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
  const { db, sqlite, close } = openNodeDatabase(config.databasePath)
  const logBuffer = new RingBufferLogHandler()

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

  const runtime = createEngineRuntime({
    db,
    tmdbBaseUrl: config.tmdbBaseUrl,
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
    getServerSettingsExtras: (isAdmin) => buildServerExtras(db, config.databasePath, isAdmin),
    onFeedRefreshRequested: options.onFeedRefreshRequested,
    onImportCreated: options.onImportCreated,
    lookupImdbRatings: options.lookupImdbRatings,
  })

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

  // Server-only household routes
  app.route('/', createAuthRouter(runtime, options.authHooks))
  app.route('/', createInvitesRouter(runtime, options.inviteOptions))
  app.route('/', createVoteRouter(runtime, options.voteOptions))
  app.route('/', createAdminSettingsRouter(runtime, logBuffer, options.adminSettingsHooks))

  // Shared cross-platform engine routes
  app.route('/', createEngineApp(runtime))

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
    openApiDocument: () => getEngineOpenApiDocument(app, config.version),
    close,
  }
}
