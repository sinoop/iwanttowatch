/**
 * Process configuration loaded from IWANTTOWATCH_* environment variables,
 * mirroring server/src/iwanttowatch/config.py.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

function readPackageVersion(): string {
  try {
    const pkgPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../package.json')
    const raw = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string }
    return raw.version || '0.1.1'
  } catch {
    return '0.1.1'
  }
}

const DEFAULT_VERSION = readPackageVersion()

export interface ServerConfigOptions {
  dataDir?: string
  secretKey?: string | null
  host?: string
  port?: number
  staticDir?: string | null
  backupDir?: string | null
  tmdbBaseUrl?: string
  watchmodeBaseUrl?: string
  updateCheckUrl?: string
  debug?: boolean
  version?: string
}

function parseBoolEnv(val: string | undefined, fallback = false): boolean {
  if (!val) return fallback
  return ['1', 'true', 'yes', 'on'].includes(val.trim().toLowerCase())
}

function parseIntEnv(val: string | undefined, fallback: number): number {
  if (!val) return fallback
  const n = Number.parseInt(val, 10)
  return Number.isFinite(n) ? n : fallback
}

export class ServerConfig {
  readonly dataDir: string
  readonly secretKey: string | null
  readonly host: string
  readonly port: number
  readonly staticDir: string | null
  readonly backupDir: string
  readonly tmdbBaseUrl: string
  readonly watchmodeBaseUrl: string
  readonly updateCheckUrl: string
  readonly debug: boolean
  readonly version: string

  constructor(options: ServerConfigOptions = {}, env: NodeJS.ProcessEnv = process.env) {
    this.dataDir = path.resolve(options.dataDir ?? env.IWANTTOWATCH_DATA_DIR ?? 'data')
    this.secretKey =
      options.secretKey !== undefined
        ? options.secretKey
        : env.IWANTTOWATCH_SECRET_KEY?.trim() || null
    this.host = options.host ?? env.IWANTTOWATCH_HOST ?? '0.0.0.0'
    this.port = options.port ?? parseIntEnv(env.IWANTTOWATCH_PORT, 8080)
    const rawStatic =
      options.staticDir !== undefined
        ? options.staticDir
        : env.IWANTTOWATCH_STATIC_DIR?.trim() || null
    this.staticDir = rawStatic ? path.resolve(rawStatic) : null
    const rawBackup =
      options.backupDir !== undefined
        ? options.backupDir
        : env.IWANTTOWATCH_BACKUP_DIR?.trim() || null
    this.backupDir = rawBackup ? path.resolve(rawBackup) : path.join(this.dataDir, 'backups')
    this.tmdbBaseUrl =
      options.tmdbBaseUrl ??
      env.IWANTTOWATCH_TMDB_BASE_URL ??
      'https://api.themoviedb.org/3'
    this.watchmodeBaseUrl =
      options.watchmodeBaseUrl ??
      env.IWANTTOWATCH_WATCHMODE_BASE_URL ??
      'https://api.watchmode.com/v1'
    this.updateCheckUrl =
      options.updateCheckUrl ??
      env.IWANTTOWATCH_UPDATE_CHECK_URL ??
      'https://api.github.com/repos/sinoop/iwanttowatch/releases/latest'
    this.debug =
      options.debug !== undefined ? options.debug : parseBoolEnv(env.IWANTTOWATCH_DEBUG, false)
    this.version = options.version ?? DEFAULT_VERSION
  }

  get databasePath(): string {
    return path.join(this.dataDir, 'iwanttowatch.db')
  }

  resolveSecretKey(): string {
    if (this.secretKey) return this.secretKey
    fs.mkdirSync(this.dataDir, { recursive: true })
    const keyPath = path.join(this.dataDir, 'secret_key')
    if (!fs.existsSync(keyPath)) {
      const generated = crypto.randomBytes(48).toString('base64url')
      fs.writeFileSync(keyPath, generated, { mode: 0o600 })
      try {
        fs.chmodSync(keyPath, 0o600)
      } catch {
        // ignore chmod failures on filesystems that don't support POSIX modes
      }
      return generated
    }
    return fs.readFileSync(keyPath, 'utf8').trim()
  }
}
