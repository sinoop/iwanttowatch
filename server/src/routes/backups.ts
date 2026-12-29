/**
 * Admin database backup routes, mirroring server/src/iwanttowatch/api/backups.py.
 */

import fs from 'node:fs'
import path from 'node:path'
import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { ErrorSchema, requireAdmin, type EngineRuntime } from '@iwanttowatch/engine'
import type Database from 'better-sqlite3'
import { HTTPException } from 'hono/http-exception'
import {
  BACKUP_EVERY_MS,
  BACKUP_KEEP,
  BACKUP_NAME_RE,
  backUpDatabase,
  listBackups,
} from '../backups'

const BackupOutSchema = z.object({
  name: z.string(),
  created_at: z.string(),
  size: z.number().int(),
})

const BackupsSchema = z
  .object({
    folder: z.string(),
    keep: z.number().int(),
    every_hours: z.number().int(),
    backups: z.array(BackupOutSchema),
  })
  .openapi('Backups')

export function createBackupsRouter(
  runtime: EngineRuntime,
  sqlite: Database.Database,
  backupDir: string,
): OpenAPIHono {
  const app = new OpenAPIHono()
  const resolvedFolder = path.resolve(backupDir)

  const snapshot = () => ({
    folder: resolvedFolder,
    keep: BACKUP_KEEP,
    every_hours: Math.floor(BACKUP_EVERY_MS / 3_600_000),
    backups: listBackups(resolvedFolder),
  })

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/backups',
      responses: {
        200: {
          description: 'List available database backups, newest first',
          content: { 'application/json': { schema: BackupsSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      return c.json(snapshot(), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/backups',
      responses: {
        200: {
          description: 'Created a fresh online database backup',
          content: { 'application/json': { schema: BackupsSchema } },
        },
        500: {
          description: 'Could not write backup',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      requireAdmin(runtime, c)
      try {
        await backUpDatabase(sqlite, resolvedFolder)
      } catch (err) {
        throw new HTTPException(500, { message: `Couldn't write the backup: ${String(err)}` })
      }
      return c.json(snapshot(), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/backups/{name}',
      request: { params: z.object({ name: z.string() }) },
      responses: {
        200: {
          description: 'Download SQLite database backup file',
          content: { 'application/vnd.sqlite3': { schema: z.string() } },
        },
        404: {
          description: 'Backup not found',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    (c) => {
      requireAdmin(runtime, c)
      const { name } = c.req.valid('param')
      const filePath = path.join(resolvedFolder, name)
      if (!BACKUP_NAME_RE.test(name) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new HTTPException(404, { message: 'No such backup' })
      }
      const data = fs.readFileSync(filePath)
      return c.body(data, 200, {
        'Content-Type': 'application/vnd.sqlite3',
        'Content-Disposition': `attachment; filename="${name}"`,
      })
    },
  )

  return app
}
