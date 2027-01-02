import {
  DEFAULT_TMDB_BASE_URL,
  DEFAULT_WATCHMODE_BASE_URL,
  type OnDeviceLlmBridge,
  type TmdbClient,
} from '@iwanttowatch/core'
import type { Context } from 'hono'
import { noopSecretCodec, type EngineDb, type SecretCodec, type UserRow } from './db'
import { tmdbClientFromSettings } from './services/catalog'
import type { ScopedFeedScope } from './services/feed'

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

export interface JellyfinSettingsData {
  url: string | null
  linked_users: number
  library_movies: number
  unmatched: string[]
  unmatched_count: number
  synced_at: string | null
  error: string | null
  webhook_at: string | null
  webhook_path: string | null
}

export interface ImdbSettingsData {
  enabled: boolean
  updated_at: string | null
  error: string | null
  rated_films: number
}

export interface RadarrProfileData {
  id: number
  name: string
}

export interface RadarrRootFolderData {
  id: number
  path: string
  free_space: number | null
}

export interface RadarrSettingsData {
  configured: boolean
  url: string | null
  quality_profile_id: number | null
  root_folder_path: string | null
  minimum_availability: string
  auto_sync_shortlist: boolean
  profiles: RadarrProfileData[]
  root_folders: RadarrRootFolderData[]
  language_root_folders: Record<string, string>
  error: string | null
}

export interface ServerSettingsExtras {
  update_check_enabled?: boolean
  latest_version?: string | null
  latest_release_url?: string | null
  update_available?: boolean
  update_checked_at?: string | null
  mcp_enabled?: boolean
  home_assistant_enabled?: boolean
  profiling_enabled?: boolean
  db_compact_enabled?: boolean
  db_compact_days?: number
  db_compact_last_at?: string | null
  db_size_bytes?: number
  jellyfin?: JellyfinSettingsData
  imdb?: ImdbSettingsData
  radarr?: RadarrSettingsData
  sonarr?: Omit<RadarrSettingsData, 'minimum_availability'>
}

export interface EngineRuntime {
  db: EngineDb
  tmdbBaseUrl: string
  watchmodeBaseUrl: string
  version: string
  fetchFn: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  secrets: SecretCodec
  capabilities: EngineCapabilities
  resolveUser: (c: Context) => UserRow | null
  /** Resolves the signed-in adult account even when viewing a child profile. Defaults to resolveUser. */
  resolveParentUser?: (c: Context) => UserRow | null
  onFeedRefreshRequested?: (
    userId: number,
    mode: 'build' | 'rescore',
    scope?: ScopedFeedScope,
  ) => void
  onImportCreated?: (jobId: number) => void
  onChildDeleted?: (childId: number, c: Context) => void
  /** Optional hook providing server-only fields for GET/PUT /api/v1/settings responses. */
  getServerSettingsExtras?: (isAdmin: boolean) => ServerSettingsExtras
  /** Optional IMDb lookup hook (provided by Node server when IMDb dataset is enabled). */
  lookupImdbRatings?: (imdbIds: readonly string[]) => Map<string, [number, number]>
  /** Optional hook fired when a movie is added to a user's shortlist (e.g. Radarr auto-sync). */
  onShortlistAdded?: (user: UserRow, tmdbId: number, mediaType?: 'movie' | 'tv') => Promise<void> | void
  /** Optional platform bridge for on-device LLM (Gemini Nano / Apple Foundation Models). */
  onDeviceLlm?: OnDeviceLlmBridge
}

export interface CreateRuntimeOptions {
  db: EngineDb
  resolveUser: (c: Context) => UserRow | null
  resolveParentUser?: (c: Context) => UserRow | null
  tmdbBaseUrl?: string
  watchmodeBaseUrl?: string
  version?: string
  fetchFn?: typeof fetch
  sleepFn?: (ms: number) => Promise<void>
  rateLimitPerSecond?: number
  secrets?: SecretCodec
  capabilities?: Partial<EngineCapabilities>
  onFeedRefreshRequested?: (
    userId: number,
    mode: 'build' | 'rescore',
    scope?: ScopedFeedScope,
  ) => void
  onImportCreated?: (jobId: number) => void
  onChildDeleted?: (childId: number, c: Context) => void
  getServerSettingsExtras?: (isAdmin: boolean) => ServerSettingsExtras
  lookupImdbRatings?: (imdbIds: readonly string[]) => Map<string, [number, number]>
  onShortlistAdded?: (user: UserRow, tmdbId: number, mediaType?: 'movie' | 'tv') => Promise<void> | void
  onDeviceLlm?: OnDeviceLlmBridge
}

export function createEngineRuntime(options: CreateRuntimeOptions): EngineRuntime {
  return {
    db: options.db,
    tmdbBaseUrl: options.tmdbBaseUrl ?? DEFAULT_TMDB_BASE_URL,
    watchmodeBaseUrl: options.watchmodeBaseUrl ?? DEFAULT_WATCHMODE_BASE_URL,
    version: options.version ?? '0.1.1',
    fetchFn: options.fetchFn ?? fetch,
    sleepFn: options.sleepFn,
    rateLimitPerSecond: options.rateLimitPerSecond,
    secrets: options.secrets ?? noopSecretCodec,
    capabilities: { ...SERVER_CAPABILITIES, ...options.capabilities },
    resolveUser: options.resolveUser,
    resolveParentUser: options.resolveParentUser,
    onFeedRefreshRequested: options.onFeedRefreshRequested,
    onImportCreated: options.onImportCreated,
    onChildDeleted: options.onChildDeleted,
    getServerSettingsExtras: options.getServerSettingsExtras,
    lookupImdbRatings: options.lookupImdbRatings,
    onShortlistAdded: options.onShortlistAdded,
    onDeviceLlm: options.onDeviceLlm,
  }
}

export function getTmdbClient(runtime: EngineRuntime): TmdbClient | null {
  return tmdbClientFromSettings(runtime)
}
