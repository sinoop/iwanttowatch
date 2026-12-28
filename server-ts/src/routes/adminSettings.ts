/**
 * Server-only admin settings routes: profiling toggle, server logs, compaction config,
 * and update-check toggle. Mirrors server/src/iwanttowatch/api/settings.py.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  ServerSettingsSchema,
  buildServerSettings,
  getSetting,
  requireAdmin,
  setSetting,
  type EngineRuntime,
} from '@iwanttowatch/engine'
import type { RingBufferLogHandler } from '../logs'

export const DEBUG_PROFILING_SETTING = 'debug_profiling'
export const DB_COMPACT_ENABLED_SETTING = 'db_compact_enabled'
export const DB_COMPACT_DAYS_SETTING = 'db_compact_days'
export const DB_COMPACT_LAST_AT_SETTING = 'db_compact_last_at'
export const DEFAULT_COMPACT_DAYS = 90
export const UPDATE_CHECK_ENABLED_SETTING = 'update_check_enabled'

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

export interface AdminSettingsHooks {
  onCheckUpdates?: () => Promise<void> | void
}

export function createAdminSettingsRouter(
  runtime: EngineRuntime,
  logBuffer: RingBufferLogHandler,
  hooks: AdminSettingsHooks = {},
): OpenAPIHono {
  const app = new OpenAPIHono()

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
      setSetting(runtime.db, UPDATE_CHECK_ENABLED_SETTING, enabled ? 'on' : 'off')
      if (enabled) {
        await hooks.onCheckUpdates?.()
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
      if (getSetting(runtime.db, UPDATE_CHECK_ENABLED_SETTING) !== 'off') {
        await hooks.onCheckUpdates?.()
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
      const res = logBuffer.entries({ level, search, limit })
      return c.json(res, 200)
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
      logBuffer.clear()
      return c.json({ total: 0, entries: [] }, 200)
    },
  )

  return app
}
