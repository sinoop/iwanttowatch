/**
 * In-memory ring-buffer server log store and access-log middleware,
 * mirroring RingBufferLogHandler in server/src/iwanttowatch/main.py.
 */

import type { MiddlewareHandler } from 'hono'

export type LogLevel = 'DEBUG' | 'INFO' | 'WARNING' | 'ERROR'
export type LogLevelFilter = 'ALL' | 'INFO' | 'WARNING' | 'ERROR'

const LEVEL_RANK: Record<LogLevel, number> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
}

const FILTER_MIN_RANK: Record<LogLevelFilter, number> = {
  ALL: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
}

export const MAX_LOG_ENTRIES = 500
const IGNORED_ACCESS_PATHS = ['/healthz', '/api/v1/settings/logs']

export interface LogEntry {
  id: number
  timestamp: string
  level: LogLevel
  logger: string
  message: string
}

export class RingBufferLogHandler {
  private readonly buffer: LogEntry[] = []
  private nextId = 1
  private readonly maxEntries: number

  constructor(maxEntries = MAX_LOG_ENTRIES) {
    this.maxEntries = maxEntries
  }

  record(level: LogLevel, logger: string, message: string, timestamp = new Date().toISOString()): void {
    const entry: LogEntry = {
      id: this.nextId++,
      timestamp,
      level,
      logger,
      message,
    }
    this.buffer.push(entry)
    if (this.buffer.length > this.maxEntries) {
      this.buffer.splice(0, this.buffer.length - this.maxEntries)
    }
  }

  info(logger: string, message: string): void {
    this.record('INFO', logger, message)
  }

  warn(logger: string, message: string): void {
    this.record('WARNING', logger, message)
  }

  error(logger: string, message: string): void {
    this.record('ERROR', logger, message)
  }

  debug(logger: string, message: string): void {
    this.record('DEBUG', logger, message)
  }

  entries(options?: {
    level?: LogLevelFilter
    search?: string | null
    limit?: number
  }): { total: number; entries: LogEntry[] } {
    const minRank = FILTER_MIN_RANK[options?.level ?? 'ALL']
    const needle = (options?.search ?? '').trim().toLowerCase()
    const limit = options?.limit ?? 200

    const matched: LogEntry[] = []
    for (let i = this.buffer.length - 1; i >= 0; i--) {
      const e = this.buffer[i]!
      if (LEVEL_RANK[e.level] < minRank) continue
      if (
        needle &&
        !e.message.toLowerCase().includes(needle) &&
        !e.logger.toLowerCase().includes(needle)
      ) {
        continue
      }
      matched.push(e)
    }
    return { total: matched.length, entries: matched.slice(0, limit) }
  }

  clear(): void {
    this.buffer.length = 0
  }
}

export function accessLogMiddleware(logBuffer: RingBufferLogHandler): MiddlewareHandler {
  return async (c, next) => {
    const start = Date.now()
    await next()
    const path = c.req.path
    if (IGNORED_ACCESS_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) {
      return
    }
    const status = c.res.status
    const ms = Date.now() - start
    const level: LogLevel = status >= 500 ? 'ERROR' : status >= 400 ? 'WARNING' : 'INFO'
    logBuffer.record(level, 'iwanttowatch.access', `${c.req.method} ${path} ${status} (${ms}ms)`)
  }
}
