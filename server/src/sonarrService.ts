/**
 * Sonarr settings persistence, series status, queueing, and shortlist auto-sync.
 */

import { SonarrClient, SonarrError } from '@iwanttowatch/core'
import {
  ensureTitle,
  getSetting,
  getTmdbClient,
  setSetting,
  titles,
  type EngineDb,
  type EngineRuntime,
  type TitleRow,
} from '@iwanttowatch/engine'
import { and, eq } from 'drizzle-orm'

export const SONARR_URL_SETTING = 'sonarr_url'
export const SONARR_API_KEY_SETTING = 'sonarr_api_key'
export const SONARR_QUALITY_PROFILE_SETTING = 'sonarr_quality_profile_id'
export const SONARR_ROOT_FOLDER_SETTING = 'sonarr_root_folder_path'
export const SONARR_LANGUAGE_ROOT_FOLDERS_SETTING = 'sonarr_language_root_folders'
export const SONARR_AUTO_SYNC_SHORTLIST_SETTING = 'sonarr_auto_sync_shortlist'

export function sonarrClientFromSettings(
  runtime: EngineRuntime,
  timeoutMs = 5_000,
): SonarrClient | null {
  const url = getSetting(runtime.db, SONARR_URL_SETTING)
  const rawKey = getSetting(runtime.db, SONARR_API_KEY_SETTING)
  if (!url || !rawKey) return null
  const apiKey = runtime.secrets.decrypt(rawKey)
  if (!apiKey) return null
  return new SonarrClient({
    baseUrl: url,
    apiKey,
    timeoutMs,
    fetchFn: runtime.fetchFn,
  })
}

export function getSonarrLanguageRootFolders(db: EngineDb): Record<string, string> {
  const raw = getSetting(db, SONARR_LANGUAGE_ROOT_FOLDERS_SETTING)
  if (!raw) return {}
  try {
    const data = JSON.parse(raw)
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(data)) {
        if (typeof v === 'string' && v.trim()) out[k.toLowerCase()] = v.trim()
      }
      return out
    }
  } catch {
    // ignore
  }
  return {}
}

export function resolveSonarrRootFolder(db: EngineDb, language?: string | null): string | null {
  if (language) {
    const mapped = getSonarrLanguageRootFolders(db)[language.toLowerCase()]
    if (mapped) return mapped
  }
  return getSetting(db, SONARR_ROOT_FOLDER_SETTING)
}

export function saveSonarrSettings(
  runtime: EngineRuntime,
  opts: {
    url: string
    apiKey: string
    qualityProfileId: number | null
    rootFolderPath: string | null
    languageRootFolders: Record<string, string>
    autoSyncShortlist: boolean
  },
): void {
  setSetting(runtime.db, SONARR_URL_SETTING, opts.url)
  setSetting(runtime.db, SONARR_API_KEY_SETTING, runtime.secrets.encrypt(opts.apiKey))
  setSetting(
    runtime.db,
    SONARR_QUALITY_PROFILE_SETTING,
    opts.qualityProfileId != null ? String(opts.qualityProfileId) : null,
  )
  setSetting(runtime.db, SONARR_ROOT_FOLDER_SETTING, opts.rootFolderPath ?? null)
  setSetting(
    runtime.db,
    SONARR_LANGUAGE_ROOT_FOLDERS_SETTING,
    JSON.stringify(opts.languageRootFolders ?? {}),
  )
  setSetting(
    runtime.db,
    SONARR_AUTO_SYNC_SHORTLIST_SETTING,
    opts.autoSyncShortlist ? 'true' : 'false',
  )
}

export function clearSonarrSettings(db: EngineDb): void {
  for (const key of [
    SONARR_URL_SETTING,
    SONARR_API_KEY_SETTING,
    SONARR_QUALITY_PROFILE_SETTING,
    SONARR_ROOT_FOLDER_SETTING,
    SONARR_LANGUAGE_ROOT_FOLDERS_SETTING,
    SONARR_AUTO_SYNC_SHORTLIST_SETTING,
  ]) {
    setSetting(db, key, null)
  }
}

export interface SonarrSeriesStatus {
  configured: boolean
  in_sonarr: boolean
  monitored: boolean
  has_file: boolean
  sonarr_id: number | null
  tvdb_id: number | null
  episode_file_count: number
  episode_count: number
  sonarr_url: string | null
  error: string | null
}

async function resolveTitleForSonarr(runtime: EngineRuntime, tmdbId: number): Promise<TitleRow | null> {
  let row = runtime.db
    .select()
    .from(titles)
    .where(and(eq(titles.media_type, 'tv'), eq(titles.tmdb_id, tmdbId)))
    .get()
  if (!row || row.tvdb_id == null) {
    const tmdb = getTmdbClient(runtime)
    if (tmdb) {
      try {
        row = await ensureTitle(runtime.db, tmdb, tmdbId, 'tv')
      } catch {
        // fall through with existing row
      }
    }
  }
  return row ?? null
}

export async function sonarrSeriesStatus(
  runtime: EngineRuntime,
  tmdbId: number,
): Promise<SonarrSeriesStatus> {
  const client = sonarrClientFromSettings(runtime)
  if (!client) {
    return {
      configured: false,
      in_sonarr: false,
      monitored: false,
      has_file: false,
      sonarr_id: null,
      tvdb_id: null,
      episode_file_count: 0,
      episode_count: 0,
      sonarr_url: null,
      error: null,
    }
  }

  const row = await resolveTitleForSonarr(runtime, tmdbId)
  const tvdbId = row?.tvdb_id ?? null
  if (!tvdbId) {
    return {
      configured: true,
      in_sonarr: false,
      monitored: false,
      has_file: false,
      sonarr_id: null,
      tvdb_id: null,
      episode_file_count: 0,
      episode_count: 0,
      sonarr_url: client.baseUrl,
      error: 'Series is missing a TVDB ID on TMDb',
    }
  }

  try {
    const existing = await client.getSeriesByTvdb(tvdbId)
    if (!existing) {
      return {
        configured: true,
        in_sonarr: false,
        monitored: false,
        has_file: false,
        sonarr_id: null,
        tvdb_id: tvdbId,
        episode_file_count: 0,
        episode_count: 0,
        sonarr_url: client.baseUrl,
        error: null,
      }
    }
    const stats = (existing.statistics ?? {}) as Record<string, unknown>
    const epFiles = Number(stats.episodeFileCount ?? 0)
    const epTotal = Number(stats.episodeCount ?? stats.totalEpisodeCount ?? 0)
    const slug = typeof existing.titleSlug === 'string' ? existing.titleSlug : null
    return {
      configured: true,
      in_sonarr: true,
      monitored: Boolean(existing.monitored),
      has_file: epFiles > 0,
      sonarr_id: typeof existing.id === 'number' ? existing.id : null,
      tvdb_id: tvdbId,
      episode_file_count: epFiles,
      episode_count: epTotal,
      sonarr_url: slug ? `${client.baseUrl}/series/${slug}` : client.baseUrl,
      error: null,
    }
  } catch (err) {
    return {
      configured: true,
      in_sonarr: false,
      monitored: false,
      has_file: false,
      sonarr_id: null,
      tvdb_id: tvdbId,
      episode_file_count: 0,
      episode_count: 0,
      sonarr_url: client.baseUrl,
      error: err instanceof SonarrError ? err.message : String(err),
    }
  }
}

export async function queueSonarrSeries(
  runtime: EngineRuntime,
  tmdbId: number,
  search = true,
): Promise<SonarrSeriesStatus> {
  const client = sonarrClientFromSettings(runtime)
  if (!client) throw new SonarrError('Sonarr is not configured')

  const row = await resolveTitleForSonarr(runtime, tmdbId)
  const tvdbId = row?.tvdb_id ?? null
  if (!tvdbId) {
    throw new SonarrError('Series is missing a TVDB ID on TMDb, so it cannot be added to Sonarr')
  }

  const profileRaw = getSetting(runtime.db, SONARR_QUALITY_PROFILE_SETTING)
  const qualityProfileId =
    profileRaw && /^\d+$/.test(profileRaw) ? Number.parseInt(profileRaw, 10) : null
  const rootFolderPath = resolveSonarrRootFolder(runtime.db, row?.original_language ?? null)
  if (!qualityProfileId || !rootFolderPath) {
    throw new SonarrError('Configure a default quality profile and root folder in Sonarr settings')
  }

  await client.addOrSearch({
    tvdbId,
    qualityProfileId,
    rootFolderPath,
    search,
    title: row?.title ?? null,
    year: row?.year ?? null,
  })
  return sonarrSeriesStatus(runtime, tmdbId)
}

export async function maybeAutoSyncShortlistedSeries(
  runtime: EngineRuntime,
  tmdbId: number,
): Promise<void> {
  if (getSetting(runtime.db, SONARR_AUTO_SYNC_SHORTLIST_SETTING) !== 'true') return
  const client = sonarrClientFromSettings(runtime)
  if (!client) return
  try {
    await queueSonarrSeries(runtime, tmdbId, true)
  } catch {
    // non-fatal best-effort auto-sync
  }
}
