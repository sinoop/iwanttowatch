/**
 * Server-only admin settings routes: Jellyfin, Radarr, IMDb, compaction,
 * profiling toggle, server logs, and GitHub release update check.
 * Mirrors server/src/iwanttowatch/api/settings.py.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  JellyfinAuthError,
  JellyfinClient,
  JellyfinError,
  RadarrAuthError,
  RadarrClient,
  RadarrError,
  SonarrAuthError,
  SonarrClient,
  SonarrError,
} from '@iwanttowatch/core'
import {
  SONARR_API_KEY_SETTING,
  clearSonarrSettings,
  saveSonarrSettings,
  sonarrClientFromSettings,
} from '../sonarrService'
import {
  ErrorSchema,
  ServerSettingsSchema,
  buildServerSettings,
  connectorStatus,
  getSetting,
  libraryItems,
  requireAdmin,
  setSetting,
  users,
  type EngineRuntime,
} from '@iwanttowatch/engine'
import type Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import {
  DB_COMPACT_DAYS_SETTING,
  DB_COMPACT_ENABLED_SETTING,
  DEFAULT_COMPACT_DAYS,
  compactDatabase,
} from '../backups'
import { randomToken } from '../crypto'
import type { FeedWorker } from '../feedWorker'
import { IMDB_SETTING, forgetImdbRatings } from '../imdb'
import {
  JELLYFIN_STATUS_KEY,
  JELLYFIN_WEBHOOK_TOKEN_SETTING,
  type JellyfinWorker,
} from '../jellyfinWorker'
import type { RingBufferLogHandler } from '../logs'
import {
  DEFAULT_RADARR_MIN_AVAILABILITY,
  RADARR_API_KEY_SETTING,
  clearRadarrSettings,
  saveRadarrSettings,
} from '../radarrService'
import {
  UPDATE_CHECK_SETTING,
  isUpdateCheckEnabled,
  setUpdateCheckEnabled,
  type UpdateChecker,
} from '../updates'
import { JELLYFIN_API_KEY_SETTING, JELLYFIN_URL_SETTING } from './auth'
import { HOME_ASSISTANT_KEY_SETTING, createHomeAssistantKey } from './integrations'
import { MCP_KEY_SETTING, createMcpKey } from './mcp'

export const DEBUG_PROFILING_SETTING = 'debug_profiling'
export {
  DB_COMPACT_DAYS_SETTING,
  DB_COMPACT_ENABLED_SETTING,
  DEFAULT_COMPACT_DAYS,
  UPDATE_CHECK_SETTING,
}

const ServerLogEntryOutSchema = z.object({
  id: z.number().int(),
  timestamp: z.string(),
  level: z.string(),
  logger: z.string(),
  message: z.string(),
})

const ServerLogsOutSchema = z.object({
  total: z.number().int(),
  entries: z.array(ServerLogEntryOutSchema),
})

const CompactionResultOutSchema = z
  .object({
    titles_removed: z.number().int(),
    availability_removed: z.number().int(),
    cache_removed: z.number().int(),
    size_before: z.number().int(),
    size_after: z.number().int(),
  })
  .openapi('CompactionResultOut')

export interface AdminSettingsDeps {
  sqlite: Database.Database
  dataDir: string
  logBuffer: RingBufferLogHandler
  updateChecker: UpdateChecker
  feedWorker: FeedWorker
  jellyfinWorker: JellyfinWorker
}

export function createAdminSettingsRouter(
  runtime: EngineRuntime,
  deps: AdminSettingsDeps,
): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/jellyfin',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                url: z.string().min(1).max(500),
                api_key: z.string().max(200).nullable().optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Connected Jellyfin server and started full sync',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: { description: 'Invalid Jellyfin credentials', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const url = body.url.trim().replace(/\/+$/, '')
      const storedKey = getSetting(runtime.db, JELLYFIN_API_KEY_SETTING)
      const apiKey =
        (body.api_key ?? '').trim() || (storedKey ? runtime.secrets.decrypt(storedKey) : '')
      if (!apiKey) {
        throw new HTTPException(400, { message: 'Enter a Jellyfin API key' })
      }
      const client = new JellyfinClient({
        baseUrl: url,
        apiKey,
        version: runtime.version,
        fetchFn: runtime.fetchFn,
      })
      try {
        await client.serverName()
      } catch (err) {
        if (err instanceof JellyfinAuthError) {
          throw new HTTPException(400, { message: 'Jellyfin rejected this API key' })
        }
        throw new HTTPException(400, {
          message: err instanceof JellyfinError ? err.message : String(err),
        })
      }
      setSetting(runtime.db, JELLYFIN_URL_SETTING, url)
      setSetting(runtime.db, JELLYFIN_API_KEY_SETTING, runtime.secrets.encrypt(apiKey))
      if (getSetting(runtime.db, JELLYFIN_WEBHOOK_TOKEN_SETTING) === null) {
        setSetting(runtime.db, JELLYFIN_WEBHOOK_TOKEN_SETTING, randomToken(24))
      }
      deps.jellyfinWorker.requestFullSync()
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/jellyfin',
      responses: {
        200: {
          description: 'Disconnected Jellyfin server',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      for (const key of [
        JELLYFIN_URL_SETTING,
        JELLYFIN_API_KEY_SETTING,
        JELLYFIN_WEBHOOK_TOKEN_SETTING,
      ]) {
        setSetting(runtime.db, key, null)
      }
      runtime.db.delete(libraryItems).run()
      runtime.db
        .delete(connectorStatus)
        .where(eq(connectorStatus.connector, JELLYFIN_STATUS_KEY))
        .run()
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/settings/jellyfin/sync',
      responses: { 202: { description: 'Queued Jellyfin full sync' } },
    }),
    (c) => {
      requireAdmin(runtime, c)
      deps.jellyfinWorker.requestFullSync()
      return c.body(null, 202)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/radarr',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                url: z.string().min(1).max(500),
                api_key: z.string().max(200).nullable().optional(),
                quality_profile_id: z.number().int().nullable().optional(),
                root_folder_path: z.string().nullable().optional(),
                minimum_availability: z.string().default(DEFAULT_RADARR_MIN_AVAILABILITY),
                language_root_folders: z.record(z.string(), z.string()).default({}),
                auto_sync_shortlist: z.boolean().default(false),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Connected Radarr server',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: { description: 'Invalid Radarr credentials', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const url = body.url.trim().replace(/\/+$/, '')
      const storedKey = getSetting(runtime.db, RADARR_API_KEY_SETTING)
      const apiKey =
        (body.api_key ?? '').trim() || (storedKey ? runtime.secrets.decrypt(storedKey) : '')
      if (!apiKey) {
        throw new HTTPException(400, { message: 'An API key is required to connect to Radarr' })
      }
      const client = new RadarrClient({ baseUrl: url, apiKey, fetchFn: runtime.fetchFn })
      let profiles: Record<string, unknown>[]
      let folders: Record<string, unknown>[]
      try {
        await client.systemStatus()
        profiles = await client.qualityProfiles()
        folders = await client.rootFolders()
      } catch (err) {
        if (err instanceof RadarrAuthError) {
          throw new HTTPException(400, { message: 'Radarr rejected this API key' })
        }
        throw new HTTPException(400, {
          message: err instanceof RadarrError ? err.message : String(err),
        })
      }

      const profileId =
        body.quality_profile_id ??
        (typeof profiles[0]?.id === 'number' ? profiles[0].id : null)
      const rootFolder =
        body.root_folder_path ??
        (typeof folders[0]?.path === 'string' ? folders[0].path : null)

      saveRadarrSettings(runtime, {
        url,
        apiKey,
        qualityProfileId: profileId,
        rootFolderPath: rootFolder,
        minimumAvailability: body.minimum_availability,
        languageRootFolders: body.language_root_folders,
        autoSyncShortlist: body.auto_sync_shortlist,
      })
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/radarr',
      responses: {
        200: {
          description: 'Disconnected Radarr server',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      clearRadarrSettings(runtime.db)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/sonarr',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                url: z.string().min(1).max(500),
                api_key: z.string().max(200).nullable().optional(),
                quality_profile_id: z.number().int().nullable().optional(),
                root_folder_path: z.string().nullable().optional(),
                language_root_folders: z.record(z.string(), z.string()).default({}),
                auto_sync_shortlist: z.boolean().default(false),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Connected Sonarr server',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
        400: { description: 'Invalid Sonarr credentials', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      const url = body.url.trim().replace(/\/+$/, '')
      const storedKey = getSetting(runtime.db, SONARR_API_KEY_SETTING)
      const apiKey =
        (body.api_key ?? '').trim() || (storedKey ? runtime.secrets.decrypt(storedKey) : '')
      if (!apiKey) {
        throw new HTTPException(400, { message: 'An API key is required to connect to Sonarr' })
      }
      const client = new SonarrClient({ baseUrl: url, apiKey, fetchFn: runtime.fetchFn })
      let profiles: Record<string, unknown>[]
      let folders: Record<string, unknown>[]
      try {
        await client.systemStatus()
        profiles = await client.qualityProfiles()
        folders = await client.rootFolders()
      } catch (err) {
        if (err instanceof SonarrAuthError) {
          throw new HTTPException(400, { message: 'Sonarr rejected this API key' })
        }
        throw new HTTPException(400, {
          message: err instanceof SonarrError ? err.message : String(err),
        })
      }

      const profileId =
        body.quality_profile_id ??
        (typeof profiles[0]?.id === 'number' ? profiles[0].id : null)
      const rootFolder =
        body.root_folder_path ??
        (typeof folders[0]?.path === 'string' ? folders[0].path : null)

      saveSonarrSettings(runtime, {
        url,
        apiKey,
        qualityProfileId: profileId,
        rootFolderPath: rootFolder,
        languageRootFolders: body.language_root_folders,
        autoSyncShortlist: body.auto_sync_shortlist,
      })
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/settings/sonarr/options',
      responses: {
        200: {
          description: 'Sonarr quality profiles and root folders',
          content: {
            'application/json': {
              schema: z.object({
                profiles: z.array(z.object({ id: z.number().int(), name: z.string() })),
                root_folders: z.array(
                  z.object({
                    id: z.number().int(),
                    path: z.string(),
                    free_space: z.number().nullable(),
                  }),
                ),
              }),
            },
          },
        },
        400: { description: 'Sonarr not configured or unreachable', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const client = sonarrClientFromSettings(runtime)
      if (!client) throw new HTTPException(400, { message: 'Sonarr is not configured' })
      try {
        const [profiles, folders] = await Promise.all([
          client.qualityProfiles(),
          client.rootFolders(),
        ])
        return c.json(
          {
            profiles: profiles
              .filter((p) => typeof p.id === 'number' && typeof p.name === 'string')
              .map((p) => ({ id: Number(p.id), name: String(p.name) })),
            root_folders: folders
              .filter((f) => typeof f.id === 'number' && typeof f.path === 'string')
              .map((f) => ({
                id: Number(f.id),
                path: String(f.path),
                free_space: typeof f.freeSpace === 'number' ? f.freeSpace : null,
              })),
          },
          200,
        )
      } catch (err) {
        throw new HTTPException(400, {
          message: err instanceof SonarrError ? err.message : String(err),
        })
      }
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/sonarr',
      responses: {
        200: {
          description: 'Disconnected Sonarr server',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      clearSonarrSettings(runtime.db)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/imdb',
      request: { body: { content: { 'application/json': { schema: z.object({ enabled: z.boolean() }) } } } },
      responses: {
        200: {
          description: 'Toggled IMDb non-commercial ratings dataset',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { enabled } = c.req.valid('json')
      const userIds = runtime.db
        .select({ id: users.id })
        .from(users)
        .all()
        .map((u) => u.id)
      if (enabled) {
        setSetting(runtime.db, IMDB_SETTING, 'on')
        for (const uid of userIds) deps.feedWorker.request(uid)
      } else {
        setSetting(runtime.db, IMDB_SETTING, null)
        forgetImdbRatings(runtime.db, deps.dataDir)
        for (const uid of userIds) deps.feedWorker.rescoreSoon(uid)
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/profiling',
      request: { body: { content: { 'application/json': { schema: z.object({ enabled: z.boolean() }) } } } },
      responses: {
        200: {
          description: 'Updated profiling log toggle',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { enabled } = c.req.valid('json')
      setSetting(runtime.db, DEBUG_PROFILING_SETTING, enabled ? 'on' : null)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/compaction',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                enabled: z.boolean().nullable().optional(),
                retention_days: z.number().int().min(1).max(365).nullable().optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated database compaction settings',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const body = c.req.valid('json')
      if (body.enabled != null) {
        setSetting(runtime.db, DB_COMPACT_ENABLED_SETTING, body.enabled ? 'on' : null)
      }
      if (body.retention_days != null) {
        setSetting(runtime.db, DB_COMPACT_DAYS_SETTING, String(body.retention_days))
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/settings/compaction/run',
      responses: {
        200: {
          description: 'Pruned unreferenced cached titles/availability/expired cache rows and ran VACUUM',
          content: { 'application/json': { schema: CompactionResultOutSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const rawDays = getSetting(runtime.db, DB_COMPACT_DAYS_SETTING)
      const days =
        rawDays && /^\d+$/.test(rawDays) ? Number.parseInt(rawDays, 10) : DEFAULT_COMPACT_DAYS
      return c.json(compactDatabase(runtime.db, deps.sqlite, days), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/settings/updates',
      request: { body: { content: { 'application/json': { schema: z.object({ enabled: z.boolean() }) } } } },
      responses: {
        200: {
          description: 'Updated GitHub release update-check toggle',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      const { enabled } = c.req.valid('json')
      setUpdateCheckEnabled(runtime.db, enabled)
      if (enabled) {
        await deps.updateChecker.checkNow(runtime.version)
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/settings/updates/check',
      responses: {
        200: {
          description: 'Triggered GitHub release update check',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      if (isUpdateCheckEnabled(runtime.db)) {
        await deps.updateChecker.checkNow(runtime.version)
      }
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/settings/logs',
      request: {
        query: z.object({
          level: z.enum(['ALL', 'INFO', 'WARNING', 'ERROR']).default('ALL'),
          search: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(200),
        }),
      },
      responses: {
        200: {
          description: 'Recent in-memory application and server logs',
          content: { 'application/json': { schema: ServerLogsOutSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { level, search, limit } = c.req.valid('query')
      return c.json(deps.logBuffer.entries({ level, search, limit }), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/logs',
      responses: {
        200: {
          description: 'Cleared in-memory server log buffer',
          content: { 'application/json': { schema: ServerLogsOutSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      deps.logBuffer.clear()
      return c.json({ total: 0, entries: [] }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/settings/mcp',
      responses: {
        200: {
          description: 'Generated MCP bearer API key (shown once)',
          content: { 'application/json': { schema: z.object({ key: z.string() }) } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      return c.json({ key: createMcpKey(runtime.db) }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/mcp',
      responses: {
        200: {
          description: 'Disabled MCP server by clearing its key',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      setSetting(runtime.db, MCP_KEY_SETTING, null)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/settings/home-assistant',
      responses: {
        200: {
          description: 'Generated Home Assistant bearer API key (shown once)',
          content: { 'application/json': { schema: z.object({ key: z.string() }) } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      return c.json({ key: createHomeAssistantKey(runtime.db) }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/settings/home-assistant',
      responses: {
        200: {
          description: 'Disconnected Home Assistant by clearing its key',
          content: { 'application/json': { schema: ServerSettingsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      setSetting(runtime.db, HOME_ASSISTANT_KEY_SETTING, null)
      return c.json(buildServerSettings(runtime, true), 200)
    },
  )

  return app
}
