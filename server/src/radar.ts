/**
 * Acquisition Radar & Theatrical Tracking + Autonomous Background Auto-Downloader,
 * mirroring server/src/iwanttowatch/radar.py 1:1.
 */

import { RadarrError, type RadarrClient, type TmdbClient } from '@iwanttowatch/core'
import {
  ensureTitles,
  getAvailability,
  getSetting,
  hiddenIds,
  imdbScoreOf,
  isNonMovie,
  libraryItems,
  libraryOwners,
  recommendations,
  scoreCandidateFilms,
  seenIds,
  setSetting,
  shortlistedIds,
  titles,
  utcnowIso,
  watchableOffers,
  type EngineDb,
  type EngineRuntime,
  type TitleRow,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import {
  DEFAULT_RADARR_MIN_AVAILABILITY,
  RADARR_MIN_AVAILABILITY_SETTING,
  RADARR_QUALITY_PROFILE_SETTING,
  RADARR_ROOT_FOLDER_SETTING,
  queueRadarrMovie,
  radarrClientFromSettings,
  resolveRootFolder,
} from './radarrService'

const NOW_PLAYING_CACHE_MS = 12 * 3600 * 1000
const THEATRICAL_DISCOVER_CACHE_MS = 12 * 3600 * 1000
const DOCUMENTARY_GENRE_ID = 99

export const AUTO_DOWNLOAD_ENABLED_SETTING = 'radar_auto_download_enabled'
export const AUTO_DOWNLOAD_MIN_MATCH_SETTING = 'radar_auto_download_min_match'
export const AUTO_DOWNLOAD_MIN_FREE_GB_SETTING = 'radar_auto_download_min_free_gb'
export const AUTO_DOWNLOAD_WEEKLY_LIMIT_SETTING = 'radar_auto_download_weekly_limit'
export const AUTO_DOWNLOAD_MIN_VOTES_SETTING = 'radar_auto_download_min_votes'
export const AUTO_DOWNLOAD_RELEASED_ONLY_SETTING = 'radar_auto_download_released_only'
export const AUTO_DOWNLOAD_HISTORY_SETTING = 'radar_auto_download_history'
export const AUTO_DOWNLOAD_LAST_RUN_SETTING = 'radar_auto_download_last_run'

export const DEFAULT_AUTO_MIN_MATCH = 85
export const DEFAULT_AUTO_MIN_FREE_GB = 20
export const DEFAULT_AUTO_WEEKLY_LIMIT = 3
export const DEFAULT_AUTO_MIN_VOTES = 500
export const DEFAULT_AUTO_RELEASED_ONLY = true

const BYTES_PER_GB = 1024 ** 3
const ESTIMATED_MOVIE_BYTES = 5 * BYTES_PER_GB
const MAX_AUTO_DOWNLOAD_HISTORY = 100

export function formatBytes(bytesCount: number): string {
  if (bytesCount < 1024) return `${bytesCount} B`
  const kb = bytesCount / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  const gb = mb / 1024
  return `${gb.toFixed(1)} GB`
}

export interface AutoDownloadConfigData {
  enabled: boolean
  min_match: number
  min_free_space_gb: number
  weekly_limit: number
  min_votes: number
  released_only: boolean
}

export interface AutoDownloadHistoryEntry {
  tmdb_id: number
  title: string
  year: number | null
  match_pct: number
  root_folder: string | null
  queued_at: string
}

export interface AutoDownloadLastRunData {
  ran_at: string
  queued_count: number
  skipped_low_space: number
  skipped_weekly_cap: number
  skipped_votes: number
  skipped_unreleased: number
  detail: string
}

export interface RadarRootFolderData {
  path: string
  free_space_bytes: number | null
  free_space_gb: number | null
  free_space_formatted: string | null
  below_threshold: boolean
}

export function isAutoDownloadEnabled(db: EngineDb): boolean {
  return getSetting(db, AUTO_DOWNLOAD_ENABLED_SETTING) === 'true'
}

function parseClampedInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw && /^\d+$/.test(raw)) {
    return Math.max(min, Math.min(max, Number.parseInt(raw, 10)))
  }
  return fallback
}

export function getAutoDownloadConfig(db: EngineDb): AutoDownloadConfigData {
  const rawReleased = getSetting(db, AUTO_DOWNLOAD_RELEASED_ONLY_SETTING)
  return {
    enabled: isAutoDownloadEnabled(db),
    min_match: parseClampedInt(
      getSetting(db, AUTO_DOWNLOAD_MIN_MATCH_SETTING),
      DEFAULT_AUTO_MIN_MATCH,
      50,
      100,
    ),
    min_free_space_gb: parseClampedInt(
      getSetting(db, AUTO_DOWNLOAD_MIN_FREE_GB_SETTING),
      DEFAULT_AUTO_MIN_FREE_GB,
      0,
      100_000,
    ),
    weekly_limit: parseClampedInt(
      getSetting(db, AUTO_DOWNLOAD_WEEKLY_LIMIT_SETTING),
      DEFAULT_AUTO_WEEKLY_LIMIT,
      1,
      100,
    ),
    min_votes: parseClampedInt(
      getSetting(db, AUTO_DOWNLOAD_MIN_VOTES_SETTING),
      DEFAULT_AUTO_MIN_VOTES,
      0,
      1_000_000,
    ),
    released_only: rawReleased === null ? DEFAULT_AUTO_RELEASED_ONLY : rawReleased === 'true',
  }
}

export function saveAutoDownloadConfig(
  db: EngineDb,
  config: Partial<AutoDownloadConfigData> & { enabled: boolean },
): AutoDownloadConfigData {
  setSetting(db, AUTO_DOWNLOAD_ENABLED_SETTING, config.enabled ? 'true' : 'false')
  setSetting(
    db,
    AUTO_DOWNLOAD_MIN_MATCH_SETTING,
    String(Math.max(50, Math.min(100, config.min_match ?? DEFAULT_AUTO_MIN_MATCH))),
  )
  setSetting(
    db,
    AUTO_DOWNLOAD_MIN_FREE_GB_SETTING,
    String(Math.max(0, Math.min(100_000, config.min_free_space_gb ?? DEFAULT_AUTO_MIN_FREE_GB))),
  )
  setSetting(
    db,
    AUTO_DOWNLOAD_WEEKLY_LIMIT_SETTING,
    String(Math.max(1, Math.min(100, config.weekly_limit ?? DEFAULT_AUTO_WEEKLY_LIMIT))),
  )
  setSetting(
    db,
    AUTO_DOWNLOAD_MIN_VOTES_SETTING,
    String(Math.max(0, Math.min(1_000_000, config.min_votes ?? DEFAULT_AUTO_MIN_VOTES))),
  )
  setSetting(
    db,
    AUTO_DOWNLOAD_RELEASED_ONLY_SETTING,
    (config.released_only ?? DEFAULT_AUTO_RELEASED_ONLY) ? 'true' : 'false',
  )
  return getAutoDownloadConfig(db)
}

export async function inspectRadarrDiskSpace(
  runtime: EngineRuntime,
  client?: RadarrClient | null,
  minFreeSpaceGb?: number,
) {
  const radarr = client !== undefined ? client : radarrClientFromSettings(runtime, 3_000)
  const minGb = minFreeSpaceGb ?? getAutoDownloadConfig(runtime.db).min_free_space_gb
  const thresholdBytes = Math.max(0, minGb) * BYTES_PER_GB
  let defaultRoot = getSetting(runtime.db, RADARR_ROOT_FOLDER_SETTING)

  const folders: RadarRootFolderData[] = []
  const freeValues: number[] = []

  if (radarr) {
    try {
      for (const rf of await radarr.rootFolders()) {
        if (typeof rf.path !== 'string') continue
        const freeBytes = typeof rf.freeSpace === 'number' ? Math.trunc(rf.freeSpace) : null
        const freeGb = freeBytes != null ? Math.round((freeBytes / BYTES_PER_GB) * 100) / 100 : null
        const freeFmt = freeBytes != null ? formatBytes(freeBytes) : null
        const below = Boolean(thresholdBytes > 0 && freeBytes != null && freeBytes < thresholdBytes)
        if (freeBytes != null) freeValues.push(freeBytes)
        folders.push({
          path: rf.path,
          free_space_bytes: freeBytes,
          free_space_gb: freeGb,
          free_space_formatted: freeFmt,
          below_threshold: below,
        })
      }
      if (!defaultRoot && folders.length > 0) defaultRoot = folders[0]!.path
    } catch {
      // non-fatal
    }
  }

  const minFreeBytes = freeValues.length > 0 ? Math.min(...freeValues) : null
  const minFreeFmt = minFreeBytes != null ? formatBytes(minFreeBytes) : null

  let hasSufficientSpace = true
  if (thresholdBytes > 0 && folders.length > 0) {
    const known = folders.filter((f) => f.free_space_bytes != null)
    if (known.length > 0 && known.every((f) => f.below_threshold)) {
      hasSufficientSpace = false
    }
  }

  return {
    folders,
    default_root_folder: defaultRoot,
    min_free_space_bytes: minFreeBytes,
    min_free_space_formatted: minFreeFmt,
    has_sufficient_space: hasSufficientSpace,
  }
}

export async function inspectMissingCandidates(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  minMatch = 70,
  scope = 'user',
) {
  const client = radarrClientFromSettings(runtime, 3_000)
  const radarrConfigured = client !== null
  const diskInfo = await inspectRadarrDiskSpace(runtime, client)

  const owners = libraryOwners(runtime.db, user)
  const inLibrary = new Set(
    owners.length > 0
      ? runtime.db
          .select({ tmdb_id: libraryItems.tmdb_id })
          .from(libraryItems)
          .where(inArray(libraryItems.user_id, owners))
          .all()
          .map((r) => r.tmdb_id)
          .filter((id): id is number => id != null)
      : [],
  )
  const userSeen = seenIds(runtime.db, user.id)
  const userHidden = hiddenIds(runtime.db, user.id)

  const minScore = minMatch / 100
  const recRows = runtime.db
    .select()
    .from(recommendations)
    .where(and(eq(recommendations.user_id, user.id), gte(recommendations.score, minScore)))
    .orderBy(desc(recommendations.score))
    .all()

  const scoresById = new Map<number, number>(recRows.map((r) => [r.tmdb_id, r.score]))
  const reasonsById = new Map<number, string[]>(recRows.map((r) => [r.tmdb_id, r.reasons ?? []]))

  const shortlist = shortlistedIds(runtime.db, user.id)
  const unscoredShortlist = shortlist.filter(
    (sid) => !scoresById.has(sid) && !userSeen.has(sid) && !inLibrary.has(sid),
  )
  if (unscoredShortlist.length > 0) {
    try {
      for (const [id, s] of scoreCandidateFilms(runtime.db, user, unscoredShortlist).entries()) {
        if (s.score >= minScore) {
          scoresById.set(id, s.score)
          reasonsById.set(id, s.reasons)
        }
      }
    } catch {
      // non-fatal
    }
  }

  const candidateIds = [...scoresById.keys()].filter(
    (cid) => !userSeen.has(cid) && !inLibrary.has(cid) && !userHidden.has(cid),
  )

  const emptyResp = () => ({
    radarr_configured: radarrConfigured,
    scope,
    min_match: minMatch,
    total_missing: 0,
    to_request_count: 0,
    downloading_count: 0,
    downloaded_count: 0,
    root_folders: diskInfo.folders,
    min_free_space_bytes: diskInfo.min_free_space_bytes,
    min_free_space_formatted: diskInfo.min_free_space_formatted,
    items: [] as ReturnType<typeof buildRadarItem>[],
  })

  if (candidateIds.length === 0) return emptyResp()

  const availRows = await getAvailability(runtime.db, tmdb, candidateIds, user.region)
  const unstreamableIds = candidateIds.filter((cid) => {
    const row = availRows.get(cid)
    return (row ? watchableOffers(row.offers, user.subscriptions ?? []) : []).length === 0
  })
  if (unstreamableIds.length === 0) return emptyResp()

  const titleMap = new Map<number, TitleRow>(
    runtime.db
      .select()
      .from(titles)
      .where(inArray(titles.tmdb_id, unstreamableIds))
      .all()
      .map((t) => [t.tmdb_id, t]),
  )
  const missingTitleIds = unstreamableIds.filter((cid) => !titleMap.has(cid))
  if (missingTitleIds.length > 0) {
    const fetched = await ensureTitles(runtime.db, tmdb, missingTitleIds)
    for (const [k, v] of fetched.entries()) titleMap.set(k, v)
  }

  const radarrMovies = new Map<number, Record<string, unknown>>()
  if (client) {
    try {
      for (const m of await client.getAllMovies()) {
        if (typeof m.tmdbId === 'number') radarrMovies.set(m.tmdbId, m)
      }
    } catch {
      // non-fatal
    }
  }

  const sortedIds = [...unstreamableIds].sort(
    (a, b) => (scoresById.get(b) ?? 0) - (scoresById.get(a) ?? 0),
  )

  let toRequestCount = 0
  let downloadingCount = 0
  let downloadedCount = 0
  const items: ReturnType<typeof buildRadarItem>[] = []

  for (const tmdbId of sortedIds) {
    const t = titleMap.get(tmdbId)
    if (!t || isNonMovie(t)) continue

    const rm = radarrMovies.get(tmdbId)
    let radarrStatus: string
    if (rm?.hasFile) {
      radarrStatus = 'downloaded'
      downloadedCount += 1
    } else if (rm?.monitored) {
      radarrStatus = 'downloading'
      downloadingCount += 1
    } else {
      radarrStatus = 'to_request'
      toRequestCount += 1
    }

    items.push(
      buildRadarItem(
        t,
        Math.round((scoresById.get(tmdbId) ?? 0) * 100),
        reasonsById.get(tmdbId) ?? [],
        radarrStatus,
        rm,
        client,
        false,
      ),
    )
  }

  return {
    radarr_configured: radarrConfigured,
    scope,
    min_match: minMatch,
    total_missing: items.length,
    to_request_count: toRequestCount,
    downloading_count: downloadingCount,
    downloaded_count: downloadedCount,
    root_folders: diskInfo.folders,
    min_free_space_bytes: diskInfo.min_free_space_bytes,
    min_free_space_formatted: diskInfo.min_free_space_formatted,
    items,
  }
}

function buildRadarItem(
  t: TitleRow,
  matchPct: number,
  reasons: string[],
  radarrStatus: string,
  rm: Record<string, unknown> | undefined,
  client: RadarrClient | null,
  isTheatrical: boolean,
) {
  const slug = rm && typeof rm.titleSlug === 'string' && rm.titleSlug ? rm.titleSlug : null
  return {
    tmdb_id: t.tmdb_id,
    title: t.title,
    original_title: t.original_title,
    original_language: t.original_language,
    year: t.year,
    release_date: t.release_date,
    status: t.status,
    runtime: t.runtime,
    poster_path: t.poster_path,
    genres: t.genres ?? [],
    match_pct: matchPct,
    reasons,
    imdb: imdbScoreOf(t),
    radarr_status: radarrStatus,
    radarr_movie_id: rm && typeof rm.id === 'number' ? rm.id : null,
    radarr_url: client && slug ? `${client.baseUrl}/movie/${slug}` : null,
    is_theatrical: isTheatrical,
    theatrical_release_date: t.release_date,
  }
}

export async function inspectTheatricalCandidates(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  region?: string | null,
  minMatch = 50,
) {
  const client = radarrClientFromSettings(runtime, 3_000)
  const radarrConfigured = client !== null
  const targetRegion = (region || user.region || 'IN').toUpperCase()

  const owners = libraryOwners(runtime.db, user)
  const inLibrary = new Set(
    owners.length > 0
      ? runtime.db
          .select({ tmdb_id: libraryItems.tmdb_id })
          .from(libraryItems)
          .where(inArray(libraryItems.user_id, owners))
          .all()
          .map((r) => r.tmdb_id)
          .filter((id): id is number => id != null)
      : [],
  )
  const userSeen = seenIds(runtime.db, user.id)

  const theatricalIds: number[] = []
  try {
    const np = await tmdb.get<{ results?: { id?: number }[] }>(
      '/movie/now_playing',
      { region: targetRegion, page: 1 },
      NOW_PLAYING_CACHE_MS,
    )
    for (const item of np.results ?? []) {
      if (typeof item.id === 'number') theatricalIds.push(item.id)
    }
  } catch {
    // non-fatal
  }

  const today = new Date()
  const startDate = new Date(today.getTime() - 90 * 86_400_000).toISOString().slice(0, 10)
  const endDate = new Date(today.getTime() + 21 * 86_400_000).toISOString().slice(0, 10)
  try {
    const disc = await tmdb.get<{ results?: { id?: number }[] }>(
      '/discover/movie',
      {
        region: targetRegion,
        with_release_type: '2|3',
        'primary_release_date.gte': startDate,
        'primary_release_date.lte': endDate,
        sort_by: 'popularity.desc',
        without_genres: String(DOCUMENTARY_GENRE_ID),
        include_adult: 'false',
        page: 1,
      },
      THEATRICAL_DISCOVER_CACHE_MS,
    )
    for (const item of disc.results ?? []) {
      if (typeof item.id === 'number') theatricalIds.push(item.id)
    }
  } catch {
    // non-fatal
  }

  const uniqueIds = [...new Set(theatricalIds)]
    .filter((tid) => !userSeen.has(tid) && !inLibrary.has(tid))
    .slice(0, 60)

  if (uniqueIds.length === 0) {
    return {
      radarr_configured: radarrConfigured,
      region: targetRegion,
      total_theatrical: 0,
      to_track_count: 0,
      tracking_count: 0,
      downloaded_count: 0,
      items: [] as ReturnType<typeof buildRadarItem>[],
    }
  }

  const ensured = await ensureTitles(runtime.db, tmdb, uniqueIds)
  const validIds = uniqueIds.filter((tid) => {
    const t = ensured.get(tid)
    return Boolean(t && !isNonMovie(t))
  })

  const scoresById = new Map<number, number>()
  const reasonsById = new Map<number, string[]>()
  if (validIds.length > 0) {
    try {
      for (const [id, s] of scoreCandidateFilms(runtime.db, user, validIds).entries()) {
        scoresById.set(id, s.score)
        reasonsById.set(id, s.reasons)
      }
    } catch {
      // non-fatal
    }
  }

  const minScore = minMatch / 100
  let filteredIds = validIds.filter((tid) => (scoresById.get(tid) ?? 0) >= minScore)
  if (filteredIds.length === 0 && validIds.length > 0) {
    filteredIds = [...validIds]
      .sort((a, b) => (scoresById.get(b) ?? 0) - (scoresById.get(a) ?? 0))
      .slice(0, 10)
  }
  filteredIds.sort((a, b) => (scoresById.get(b) ?? 0) - (scoresById.get(a) ?? 0))

  const radarrMovies = new Map<number, Record<string, unknown>>()
  if (client) {
    try {
      for (const m of await client.getAllMovies()) {
        if (typeof m.tmdbId === 'number') radarrMovies.set(m.tmdbId, m)
      }
    } catch {
      // non-fatal
    }
  }

  let toTrackCount = 0
  let trackingCount = 0
  let downloadedCount = 0
  const items: ReturnType<typeof buildRadarItem>[] = []

  for (const tid of filteredIds) {
    const t = ensured.get(tid)
    if (!t) continue
    const rm = radarrMovies.get(tid)
    let radarrStatus: string
    if (rm?.hasFile) {
      radarrStatus = 'downloaded'
      downloadedCount += 1
    } else if (rm?.monitored) {
      radarrStatus = 'tracking'
      trackingCount += 1
    } else {
      radarrStatus = 'to_track'
      toTrackCount += 1
    }
    items.push(
      buildRadarItem(
        t,
        Math.round((scoresById.get(tid) ?? 0) * 100),
        reasonsById.get(tid) ?? [],
        radarrStatus,
        rm,
        client,
        true,
      ),
    )
  }

  return {
    radarr_configured: radarrConfigured,
    region: targetRegion,
    total_theatrical: items.length,
    to_track_count: toTrackCount,
    tracking_count: trackingCount,
    downloaded_count: downloadedCount,
    items,
  }
}

export async function queueRadarCandidates(
  runtime: EngineRuntime,
  tmdbIds: readonly number[],
  minimumAvailability?: string | null,
) {
  const client = radarrClientFromSettings(runtime)
  if (!client) throw new RadarrError('Radarr is not configured in Settings')
  const uniqueIds = [...new Set(tmdbIds)]
  if (uniqueIds.length === 0) {
    return { success: true, requested_count: 0, failed_count: 0, items: [] }
  }

  const titleMap = new Map(
    runtime.db
      .select()
      .from(titles)
      .where(inArray(titles.tmdb_id, uniqueIds))
      .all()
      .map((t) => [t.tmdb_id, t]),
  )

  const rawProfile = getSetting(runtime.db, RADARR_QUALITY_PROFILE_SETTING)
  let profileId = rawProfile && /^\d+$/.test(rawProfile) ? Number.parseInt(rawProfile, 10) : null
  if (profileId == null) {
    const profiles = await client.qualityProfiles()
    if (profiles.length > 0 && typeof profiles[0]?.id === 'number') profileId = profiles[0].id
  }
  let defaultRoot = getSetting(runtime.db, RADARR_ROOT_FOLDER_SETTING)
  if (!defaultRoot) {
    const folders = await client.rootFolders()
    if (folders.length > 0 && typeof folders[0]?.path === 'string') defaultRoot = folders[0].path
  }
  const minAvail =
    minimumAvailability ??
    getSetting(runtime.db, RADARR_MIN_AVAILABILITY_SETTING) ??
    DEFAULT_RADARR_MIN_AVAILABILITY

  const items: { tmdb_id: number; title: string; status: string; detail: string }[] = []
  let requestedCount = 0
  let failedCount = 0

  for (const tmdbId of uniqueIds) {
    const t = titleMap.get(tmdbId)
    const titleStr = t ? t.title : `Movie ${tmdbId}`
    try {
      await queueRadarrMovie(runtime, {
        tmdbId,
        title: titleStr,
        year: t?.year ?? null,
        language: t?.original_language ?? null,
        client,
        profileId,
        defaultRootFolder: defaultRoot,
        minAvail,
        search: true,
      })
      requestedCount += 1
      items.push({
        tmdb_id: tmdbId,
        title: titleStr,
        status: 'queued',
        detail: `Queued in Radarr (availability: ${minAvail})`,
      })
    } catch (err) {
      failedCount += 1
      items.push({
        tmdb_id: tmdbId,
        title: titleStr,
        status: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    success: failedCount === 0,
    requested_count: requestedCount,
    failed_count: failedCount,
    items,
  }
}

function loadHistory(db: EngineDb): AutoDownloadHistoryEntry[] {
  const raw = getSetting(db, AUTO_DOWNLOAD_HISTORY_SETTING)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (e): e is AutoDownloadHistoryEntry =>
          Boolean(e && typeof e === 'object' && typeof (e as Record<string, unknown>).tmdb_id === 'number'),
      )
    }
  } catch {
    // ignore
  }
  return []
}

function saveHistory(db: EngineDb, history: AutoDownloadHistoryEntry[]): void {
  setSetting(db, AUTO_DOWNLOAD_HISTORY_SETTING, JSON.stringify(history.slice(0, MAX_AUTO_DOWNLOAD_HISTORY)))
}

function loadLastRun(db: EngineDb): AutoDownloadLastRunData | null {
  const raw = getSetting(db, AUTO_DOWNLOAD_LAST_RUN_SETTING)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as AutoDownloadLastRunData
    if (parsed && typeof parsed === 'object' && typeof parsed.ran_at === 'string') return parsed
  } catch {
    // ignore
  }
  return null
}

function downloadsInPastWeek(history: readonly AutoDownloadHistoryEntry[], nowMs: number): number {
  const cutoff = nowMs - 7 * 86_400_000
  let count = 0
  for (const e of history) {
    const ms = Date.parse(e.queued_at)
    if (!Number.isNaN(ms) && ms >= cutoff) count += 1
  }
  return count
}

function isReleasedTitle(t: TitleRow, todayStr: string, todayYear: number): boolean {
  if (t.status && t.status.trim().toLowerCase() !== 'released') return false
  if (t.release_date && t.release_date > todayStr) return false
  if (t.status == null && t.release_date == null && (t.year == null || t.year > todayYear)) {
    return false
  }
  return true
}

export async function getAutoDownloadStatus(
  runtime: EngineRuntime,
  client?: RadarrClient | null,
) {
  const radarr = client !== undefined ? client : radarrClientFromSettings(runtime, 3_000)
  const config = getAutoDownloadConfig(runtime.db)
  const diskInfo = await inspectRadarrDiskSpace(runtime, radarr, config.min_free_space_gb)
  const history = loadHistory(runtime.db)
  const downloadsThisWeek = downloadsInPastWeek(history, Date.now())
  const remainingQuota = Math.max(0, config.weekly_limit - downloadsThisWeek)
  return {
    radarr_configured: radarr !== null,
    config,
    downloads_this_week: downloadsThisWeek,
    remaining_weekly_quota: remainingQuota,
    root_folders: diskInfo.folders,
    has_sufficient_space: diskInfo.has_sufficient_space,
    min_free_space_bytes: diskInfo.min_free_space_bytes,
    min_free_space_formatted: diskInfo.min_free_space_formatted,
    last_run: loadLastRun(runtime.db),
    history: history.slice(0, 20),
  }
}

export async function runAutoDownloader(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  force = false,
) {
  const config = getAutoDownloadConfig(runtime.db)
  if (!force && !config.enabled) {
    return {
      queued_count: 0,
      queued_items: [] as AutoDownloadHistoryEntry[],
      skipped_low_space: 0,
      skipped_weekly_cap: 0,
      skipped_votes: 0,
      skipped_unreleased: 0,
      detail: 'Auto-downloader is disabled',
      status: await getAutoDownloadStatus(runtime),
    }
  }

  const client = radarrClientFromSettings(runtime)
  if (!client) {
    if (force) throw new RadarrError('Radarr is not configured in Settings')
    return {
      queued_count: 0,
      queued_items: [] as AutoDownloadHistoryEntry[],
      skipped_low_space: 0,
      skipped_weekly_cap: 0,
      skipped_votes: 0,
      skipped_unreleased: 0,
      detail: 'Radarr is not configured',
      status: await getAutoDownloadStatus(runtime, null),
    }
  }

  const diskInfo = await inspectRadarrDiskSpace(runtime, client, config.min_free_space_gb)
  const folderFreeMap = new Map<string, number>()
  for (const f of diskInfo.folders) {
    if (f.free_space_bytes != null) {
      folderFreeMap.set(f.path.replace(/\/+$/, ''), f.free_space_bytes)
    }
  }
  const defaultRoot = diskInfo.default_root_folder ?? ''

  const rawProfile = getSetting(runtime.db, RADARR_QUALITY_PROFILE_SETTING)
  let profileId = rawProfile && /^\d+$/.test(rawProfile) ? Number.parseInt(rawProfile, 10) : null
  if (profileId == null) {
    try {
      const profiles = await client.qualityProfiles()
      if (profiles.length > 0 && typeof profiles[0]?.id === 'number') profileId = profiles[0].id
    } catch {
      // non-fatal
    }
  }

  const minAvail = config.released_only
    ? 'released'
    : (getSetting(runtime.db, RADARR_MIN_AVAILABILITY_SETTING) ?? DEFAULT_RADARR_MIN_AVAILABILITY)

  let history = loadHistory(runtime.db)
  const previouslyQueued = new Set(history.map((h) => h.tmdb_id))
  const nowIso = utcnowIso()
  const nowMs = Date.parse(nowIso)
  const remainingQuota = Math.max(0, config.weekly_limit - downloadsInPastWeek(history, nowMs))

  const missing = await inspectMissingCandidates(runtime, tmdb, user, config.min_match)
  const candidates = missing.items.filter(
    (item) =>
      item.radarr_status === 'to_request' &&
      item.radarr_movie_id === null &&
      !previouslyQueued.has(item.tmdb_id),
  )

  const candidateIds = candidates.map((c) => c.tmdb_id)
  const titleMap = new Map<number, TitleRow>(
    candidateIds.length > 0
      ? runtime.db
          .select()
          .from(titles)
          .where(inArray(titles.tmdb_id, candidateIds))
          .all()
          .map((t) => [t.tmdb_id, t])
      : [],
  )

  const todayStr = nowIso.slice(0, 10)
  const todayYear = new Date(nowMs).getUTCFullYear()
  const minFreeBytes = Math.max(0, config.min_free_space_gb) * BYTES_PER_GB
  const minVotes = Math.max(0, config.min_votes)

  const queuedItems: AutoDownloadHistoryEntry[] = []
  let skippedLowSpace = 0
  let skippedWeeklyCap = 0
  let skippedVotes = 0
  let skippedUnreleased = 0

  for (const item of candidates) {
    const t = titleMap.get(item.tmdb_id)
    if (!t) continue

    if (config.released_only && !isReleasedTitle(t, todayStr, todayYear)) {
      skippedUnreleased += 1
      continue
    }

    const effectiveVotes = Math.max(t.imdb_votes ?? 0, t.vote_count ?? 0)
    if (minVotes > 0 && effectiveVotes < minVotes) {
      skippedVotes += 1
      continue
    }

    if (queuedItems.length >= remainingQuota) {
      skippedWeeklyCap += 1
      continue
    }

    const targetFolder = defaultRoot
      ? resolveRootFolder(runtime.db, t.original_language, defaultRoot)
      : ''
    const normTarget = targetFolder.replace(/\/+$/, '')
    let matchedKey: string | null = null
    let availBytes: number | null = null
    if (normTarget && folderFreeMap.has(normTarget)) {
      matchedKey = normTarget
      availBytes = folderFreeMap.get(normTarget)!
    } else if (folderFreeMap.size > 0) {
      let minKey: string | null = null
      let minVal = Infinity
      for (const [k, v] of folderFreeMap.entries()) {
        if (v < minVal) {
          minVal = v
          minKey = k
        }
      }
      matchedKey = minKey
      availBytes = minVal
    }

    if (minFreeBytes > 0 && (availBytes === null || availBytes < minFreeBytes)) {
      skippedLowSpace += 1
      continue
    }

    try {
      await queueRadarrMovie(runtime, {
        tmdbId: item.tmdb_id,
        title: t.title,
        year: t.year,
        language: t.original_language,
        client,
        profileId,
        defaultRootFolder: defaultRoot || null,
        minAvail,
        search: true,
      })
      const entry: AutoDownloadHistoryEntry = {
        tmdb_id: item.tmdb_id,
        title: t.title,
        year: t.year,
        match_pct: item.match_pct,
        root_folder: targetFolder || null,
        queued_at: nowIso,
      }
      queuedItems.push(entry)
      previouslyQueued.add(item.tmdb_id)
      if (matchedKey !== null) {
        folderFreeMap.set(
          matchedKey,
          Math.max(0, (folderFreeMap.get(matchedKey) ?? 0) - ESTIMATED_MOVIE_BYTES),
        )
      }
    } catch {
      // non-fatal
    }
  }

  if (queuedItems.length > 0) {
    history = [...queuedItems, ...history]
    saveHistory(runtime.db, history)
  }

  const parts: string[] = [
    queuedItems.length > 0 ? `Queued ${queuedItems.length} movie(s)` : 'No new movies queued',
  ]
  if (skippedLowSpace > 0) parts.push(`${skippedLowSpace} skipped (low or unknown disk space)`)
  if (skippedWeeklyCap > 0) parts.push(`${skippedWeeklyCap} skipped (weekly cap)`)
  if (skippedVotes > 0) parts.push(`${skippedVotes} skipped (below vote floor)`)
  if (skippedUnreleased > 0) parts.push(`${skippedUnreleased} skipped (unreleased)`)
  const detail = parts.join(' · ')

  const lastRun: AutoDownloadLastRunData = {
    ran_at: nowIso,
    queued_count: queuedItems.length,
    skipped_low_space: skippedLowSpace,
    skipped_weekly_cap: skippedWeeklyCap,
    skipped_votes: skippedVotes,
    skipped_unreleased: skippedUnreleased,
    detail,
  }
  setSetting(runtime.db, AUTO_DOWNLOAD_LAST_RUN_SETTING, JSON.stringify(lastRun))

  return {
    queued_count: queuedItems.length,
    queued_items: queuedItems,
    skipped_low_space: skippedLowSpace,
    skipped_weekly_cap: skippedWeeklyCap,
    skipped_votes: skippedVotes,
    skipped_unreleased: skippedUnreleased,
    detail,
    status: await getAutoDownloadStatus(runtime, client),
  }
}
