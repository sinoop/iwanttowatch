import { DEFAULT_TMDB_BASE_URL, type TmdbClient } from '@iwanttowatch/core'
import type { Context } from 'hono'
import { noopSecretCodec, type EngineDb, type SecretCodec, type UserRow } from './db'
import { tmdbClientFromSettings } from './services/catalog'

export interface EngineCapabilities {
  multi_user: boolean
  jellyfin: boolean
  radarr: boolean
  declutter: boolean
  guest_vote_links: boolean
  server_backups: boolean
  home_assistant: boolean
  mcp: boolean
  imdb_dataset: boolean
}

export const SERVER_CAPABILITIES: EngineCapabilities = {
  multi_user: true,
  jellyfin: true,
  radarr: true,
  declutter: true,
  guest_vote_links: true,
  server_backups: true,
  home_assistant: true,
  mcp: true,
  imdb_dataset: true,
}

export const LOCAL_CAPABILITIES: EngineCapabilities = {
  multi_user: false,
  jellyfin: false,
  radarr: false,
  declutter: false,
  guest_vote_links: false,
  server_backups: false,
  home_assistant: false,
  mcp: false,
  imdb_dataset: false,
}

export interface EngineRuntime {
  db: EngineDb
  tmdbBaseUrl: string
  version: string
  fetchFn: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  secrets: SecretCodec
  capabilities: EngineCapabilities
  resolveUser: (c: Context) => UserRow | null
  onFeedRefreshRequested?: (userId: number, mode: 'build' | 'rescore') => void
  onImportCreated?: (jobId: number) => void
  /** Optional IMDb lookup hook (provided by Node server when IMDb dataset is enabled). */
  lookupImdbRatings?: (imdbIds: readonly string[]) => Map<string, [number, number]>
}

export interface CreateRuntimeOptions {
  db: EngineDb
  resolveUser: (c: Context) => UserRow | null
  tmdbBaseUrl?: string
  version?: string
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  secrets?: SecretCodec
  capabilities?: Partial<EngineCapabilities>
  onFeedRefreshRequested?: (userId: number, mode: 'build' | 'rescore') => void
  onImportCreated?: (jobId: number) => void
  lookupImdbRatings?: (imdbIds: readonly string[]) => Map<string, [number, number]>
}

export function createEngineRuntime(options: CreateRuntimeOptions): EngineRuntime {
  return {
    db: options.db,
    tmdbBaseUrl: options.tmdbBaseUrl ?? DEFAULT_TMDB_BASE_URL,
    version: options.version ?? '0.1.1',
    fetchFn: options.fetchFn ?? fetch,
    sleepFn: options.sleepFn,
    rateLimitPerSecond: options.rateLimitPerSecond,
    secrets: options.secrets ?? noopSecretCodec,
    capabilities: { ...SERVER_CAPABILITIES, ...options.capabilities },
    resolveUser: options.resolveUser,
    onFeedRefreshRequested: options.onFeedRefreshRequested,
    onImportCreated: options.onImportCreated,
    lookupImdbRatings: options.lookupImdbRatings,
  }
}

export function getTmdbClient(runtime: EngineRuntime): TmdbClient | null {
  return tmdbClientFromSettings(runtime)
}
