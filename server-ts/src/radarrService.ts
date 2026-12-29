/**
 * Radarr settings persistence, movie status, queueing, and shortlist sync,
 * mirroring server/src/iwanttowatch/radarr.py.
 */

import {
  DEFAULT_RADARR_MIN_AVAILABILITY,
  RadarrClient,
  RadarrError,
  type TmdbClient,
} from '@iwanttowatch/core'
import {
  getAvailability,
  getSetting,
  groupShortlist,
  libraryItems,
  libraryOwners,
  setSetting,
  shortlist,
  titles,
  watchableOffers,
  type EngineDb,
  type EngineRuntime,
  type TitleRow,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, desc, eq, inArray } from 'drizzle-orm'

export const RADARR_URL_SETTING = 'radarr_url'
export const RADARR_API_KEY_SETTING = 'radarr_api_key'
export const RADARR_QUALITY_PROFILE_SETTING = 'radarr_quality_profile_id'
export const RADARR_ROOT_FOLDER_SETTING = 'radarr_root_folder_path'
export const RADARR_LANGUAGE_ROOT_FOLDERS_SETTING = 'radarr_language_root_folders'
export const RADARR_MIN_AVAILABILITY_SETTING = 'radarr_minimum_availability'
export const RADARR_AUTO_SYNC_SHORTLIST_SETTING = 'radarr_auto_sync_shortlist'
export { DEFAULT_RADARR_MIN_AVAILABILITY }

export function radarrClientFromSettings(
  runtime: EngineRuntime,
  timeoutMs = 5_000,
): RadarrClient | null {
  const url = getSetting(runtime.db, RADARR_URL_SETTING)
  const rawKey = getSetting(runtime.db, RADARR_API_KEY_SETTING)
  if (!url || !rawKey) return null
  const apiKey = runtime.secrets.decrypt(rawKey)
  if (!apiKey) return null
  return new RadarrClient({
    baseUrl: url,
    apiKey,
    timeoutMs,
    fetchFn: runtime.fetchFn,
  })
}

export function getLanguageRootFolders(db: EngineDb): Record<string, string> {
  const raw = getSetting(db, RADARR_LANGUAGE_ROOT_FOLDERS_SETTING)
  if (!raw) return {}
  try {
    const data = JSON.parse(raw)
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const out: Record<string, string> = {}
      for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
        const key = k.toLowerCase().trim()
        const val = String(v ?? '').trim()
        if (key && val) out[key] = val
      }
      return out
    }
  } catch {
    // ignore malformed JSON
  }
  return {}
}

export function resolveRootFolder(
  db: EngineDb,
  language: string | null | undefined,
  defaultFolder: string,
): string {
  if (language) {
    const mapping = getLanguageRootFolders(db)
    const folder = mapping[language.toLowerCase().trim()]
    if (folder) return folder
  }
  return defaultFolder
}

export function saveRadarrSettings(
  runtime: EngineRuntime,
  opts: {
    url: string
    apiKey?: string | null
    qualityProfileId?: number | null
    rootFolderPath?: string | null
    minimumAvailability?: string
    languageRootFolders?: Record<string, string> | null
    autoSyncShortlist?: boolean | null
  },
): void {
  const { db } = runtime
  setSetting(db, RADARR_URL_SETTING, opts.url.trim().replace(/\/+$/, ''))
  if (opts.apiKey) {
    setSetting(db, RADARR_API_KEY_SETTING, runtime.secrets.encrypt(opts.apiKey))
  }
  if (opts.qualityProfileId != null) {
    setSetting(db, RADARR_QUALITY_PROFILE_SETTING, String(opts.qualityProfileId))
  }
  if (opts.rootFolderPath != null) {
    setSetting(db, RADARR_ROOT_FOLDER_SETTING, opts.rootFolderPath)
  }
  setSetting(
    db,
    RADARR_MIN_AVAILABILITY_SETTING,
    opts.minimumAvailability ?? DEFAULT_RADARR_MIN_AVAILABILITY,
  )
  if (opts.languageRootFolders != null) {
    const cleaned: Record<string, string> = {}
    for (const [k, v] of Object.entries(opts.languageRootFolders)) {
      const key = k.toLowerCase().trim()
      const val = v.trim()
      if (key && val) cleaned[key] = val
    }
    setSetting(db, RADARR_LANGUAGE_ROOT_FOLDERS_SETTING, JSON.stringify(cleaned))
  }
  if (opts.autoSyncShortlist != null) {
    setSetting(db, RADARR_AUTO_SYNC_SHORTLIST_SETTING, opts.autoSyncShortlist ? 'true' : 'false')
  }
}

export function clearRadarrSettings(db: EngineDb): void {
  for (const key of [
    RADARR_URL_SETTING,
    RADARR_API_KEY_SETTING,
    RADARR_QUALITY_PROFILE_SETTING,
    RADARR_ROOT_FOLDER_SETTING,
    RADARR_LANGUAGE_ROOT_FOLDERS_SETTING,
    RADARR_MIN_AVAILABILITY_SETTING,
    RADARR_AUTO_SYNC_SHORTLIST_SETTING,
  ]) {
    setSetting(db, key, null)
  }
}

export function isRadarrAutoSyncEnabled(db: EngineDb): boolean {
  const raw = getSetting(db, RADARR_AUTO_SYNC_SHORTLIST_SETTING)
  return raw === 'true' || raw === 'on'
}

export interface RadarrMovieStatusOut {
  configured: boolean
  movie_id?: number | null
  title?: string | null
  has_file?: boolean
  monitored?: boolean
  is_available?: boolean
  status?: string | null
  radarr_url?: string | null
  error?: string | null
}

export async function radarrMovieStatus(
  runtime: EngineRuntime,
  tmdbId: number,
): Promise<RadarrMovieStatusOut> {
  const client = radarrClientFromSettings(runtime, 2_500)
  if (!client) return { configured: false }

  let movie: Record<string, unknown> | null
  try {
    movie = await client.getMovieByTmdb(tmdbId)
  } catch (err) {
    return {
      configured: true,
      error: err instanceof Error ? err.message : String(err),
    }
  }
  if (!movie) return { configured: true, status: 'not_added' }

  const hasFile = Boolean(movie.hasFile)
  const monitored = Boolean(movie.monitored)
  const isAvailable = Boolean(movie.isAvailable)
  const slug = typeof movie.titleSlug === 'string' && movie.titleSlug ? movie.titleSlug : null
  const radarrUrl = slug ? `${client.baseUrl}/movie/${slug}` : null
  const status = hasFile ? 'downloaded' : monitored ? 'downloading' : 'unmonitored'

  return {
    configured: true,
    movie_id: typeof movie.id === 'number' ? movie.id : null,
    title: typeof movie.title === 'string' ? movie.title : null,
    has_file: hasFile,
    monitored,
    is_available: isAvailable,
    status,
    radarr_url: radarrUrl,
  }
}

export interface QueueRadarrMovieOptions {
  tmdbId: number
  title?: string | null
  year?: number | null
  language?: string | null
  client?: RadarrClient | null
  profileId?: number | null
  defaultRootFolder?: string | null
  minAvail?: string | null
  search?: boolean
}

export async function queueRadarrMovie(
  runtime: EngineRuntime,
  opts: QueueRadarrMovieOptions,
): Promise<Record<string, unknown>> {
  const client = opts.client ?? radarrClientFromSettings(runtime)
  if (!client) throw new RadarrError('Radarr is not configured in Settings')

  let profileId = opts.profileId ?? null
  if (profileId == null) {
    const raw = getSetting(runtime.db, RADARR_QUALITY_PROFILE_SETTING)
    profileId = raw && /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : null
    if (profileId == null) {
      const profiles = await client.qualityProfiles()
      if (profiles.length === 0 || typeof profiles[0]?.id !== 'number') {
        throw new RadarrError('No quality profiles found in Radarr')
      }
      profileId = profiles[0].id
    }
  }

  let defaultRoot = opts.defaultRootFolder ?? null
  if (!defaultRoot) {
    defaultRoot = getSetting(runtime.db, RADARR_ROOT_FOLDER_SETTING)
    if (!defaultRoot) {
      const folders = await client.rootFolders()
      if (folders.length === 0 || typeof folders[0]?.path !== 'string') {
        throw new RadarrError('No root folders found in Radarr')
      }
      defaultRoot = folders[0].path
    }
  }

  const minAvail =
    opts.minAvail ??
    getSetting(runtime.db, RADARR_MIN_AVAILABILITY_SETTING) ??
    DEFAULT_RADARR_MIN_AVAILABILITY

  const targetRoot = resolveRootFolder(runtime.db, opts.language, defaultRoot)
  return client.addOrSearch({
    tmdbId: opts.tmdbId,
    qualityProfileId: profileId,
    rootFolderPath: targetRoot,
    minimumAvailability: minAvail,
    search: opts.search ?? true,
    title: opts.title,
    year: opts.year,
  })
}

export async function autoSyncIfUnstreamable(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  tmdbId: number,
  titleRow?: TitleRow | null,
): Promise<boolean> {
  if (user.is_child || !isRadarrAutoSyncEnabled(runtime.db)) return false
  const client = radarrClientFromSettings(runtime)
  if (!client) return false

  const owners = libraryOwners(runtime.db, user)
  if (owners.length > 0) {
    const inLib = runtime.db
      .select({ tmdb_id: libraryItems.tmdb_id })
      .from(libraryItems)
      .where(and(inArray(libraryItems.user_id, owners), eq(libraryItems.tmdb_id, tmdbId)))
      .get()
    if (inLib) return false
  }

  const availRows = await getAvailability(runtime.db, tmdb, [tmdbId], user.region)
  const row = availRows.get(tmdbId)
  const offers = row ? watchableOffers(row.offers, user.subscriptions ?? []) : []
  if (offers.length > 0) return false

  const title =
    titleRow ?? runtime.db.select().from(titles).where(eq(titles.tmdb_id, tmdbId)).get()
  try {
    await queueRadarrMovie(runtime, {
      tmdbId,
      title: title ? title.title : `Movie ${tmdbId}`,
      year: title?.year ?? null,
      language: title?.original_language ?? null,
      client,
      search: true,
    })
    return true
  } catch {
    return false
  }
}

export async function inspectShortlistSync(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  scope = 'user',
  tmdbIds?: readonly number[],
) {
  let ids: number[]
  if (tmdbIds != null) {
    ids = [...new Set(tmdbIds)]
  } else if (scope === 'group') {
    ids = runtime.db
      .select({ tmdb_id: groupShortlist.tmdb_id })
      .from(groupShortlist)
      .orderBy(desc(groupShortlist.added_at))
      .all()
      .map((r) => r.tmdb_id)
  } else if (scope === 'all') {
    const uIds = runtime.db
      .select({ tmdb_id: shortlist.tmdb_id })
      .from(shortlist)
      .where(eq(shortlist.user_id, user.id))
      .all()
      .map((r) => r.tmdb_id)
    const gIds = runtime.db
      .select({ tmdb_id: groupShortlist.tmdb_id })
      .from(groupShortlist)
      .all()
      .map((r) => r.tmdb_id)
    ids = [...new Set([...uIds, ...gIds])]
  } else {
    ids = runtime.db
      .select({ tmdb_id: shortlist.tmdb_id })
      .from(shortlist)
      .where(eq(shortlist.user_id, user.id))
      .orderBy(desc(shortlist.added_at))
      .all()
      .map((r) => r.tmdb_id)
  }

  const client = radarrClientFromSettings(runtime, 3_000)
  const configured = client !== null
  const autoSync = isRadarrAutoSyncEnabled(runtime.db)

  if (ids.length === 0) {
    return {
      configured,
      auto_sync: autoSync,
      scope,
      total_shortlisted: 0,
      unstreamable_count: 0,
      to_request_count: 0,
      downloading_count: 0,
      downloaded_count: 0,
      available_count: 0,
      failed_count: 0,
      items: [] as {
        tmdb_id: number
        title: string
        year: number | null
        status: string
        detail: string
      }[],
    }
  }

  const owners = libraryOwners(runtime.db, user)
  const inLibrary = new Set(
    owners.length > 0
      ? runtime.db
          .select({ tmdb_id: libraryItems.tmdb_id })
          .from(libraryItems)
          .where(and(inArray(libraryItems.user_id, owners), inArray(libraryItems.tmdb_id, ids)))
          .all()
          .map((r) => r.tmdb_id)
          .filter((id): id is number => id != null)
      : [],
  )

  const availRows = await getAvailability(runtime.db, tmdb, ids, user.region)
  const titleRows = runtime.db.select().from(titles).where(inArray(titles.tmdb_id, ids)).all()
  const titleMap = new Map(titleRows.map((t) => [t.tmdb_id, t]))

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

  const items: {
    tmdb_id: number
    title: string
    year: number | null
    status: string
    detail: string
  }[] = []
  let unstreamableCount = 0
  let toRequestCount = 0
  let downloadingCount = 0
  let downloadedCount = 0
  let availableCount = 0

  for (const tmdbId of ids) {
    const t = titleMap.get(tmdbId)
    const titleName = t ? t.title : `Movie ${tmdbId}`
    const year = t?.year ?? null
    const onJellyfin = inLibrary.has(tmdbId)
    const row = availRows.get(tmdbId)
    const offers = row ? watchableOffers(row.offers, user.subscriptions ?? []) : []
    if (onJellyfin || offers.length > 0) {
      availableCount += 1
      items.push({
        tmdb_id: tmdbId,
        title: titleName,
        year,
        status: 'available',
        detail: onJellyfin ? 'Available on Jellyfin' : 'Available on streaming',
      })
      continue
    }

    unstreamableCount += 1
    const rm = radarrMovies.get(tmdbId)
    if (rm?.hasFile) {
      downloadedCount += 1
      items.push({
        tmdb_id: tmdbId,
        title: titleName,
        year,
        status: 'downloaded',
        detail: 'Downloaded in Radarr',
      })
    } else if (rm?.monitored) {
      downloadingCount += 1
      items.push({
        tmdb_id: tmdbId,
        title: titleName,
        year,
        status: 'downloading',
        detail: 'Downloading in Radarr',
      })
    } else {
      toRequestCount += 1
      items.push({
        tmdb_id: tmdbId,
        title: titleName,
        year,
        status: 'to_request',
        detail: rm ? 'In Radarr but unmonitored' : 'Not in Radarr',
      })
    }
  }

  return {
    configured,
    auto_sync: autoSync,
    scope,
    total_shortlisted: ids.length,
    unstreamable_count: unstreamableCount,
    to_request_count: toRequestCount,
    downloading_count: downloadingCount,
    downloaded_count: downloadedCount,
    available_count: availableCount,
    failed_count: 0,
    items,
  }
}

export async function batchSyncShortlist(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  scope = 'user',
  tmdbIds?: readonly number[],
) {
  const inspection = await inspectShortlistSync(runtime, tmdb, user, scope, tmdbIds)
  const client = radarrClientFromSettings(runtime)
  if (!client) throw new RadarrError('Radarr is not configured in Settings')

  const allIds = inspection.items.map((i) => i.tmdb_id)
  const titleRows =
    allIds.length > 0
      ? runtime.db.select().from(titles).where(inArray(titles.tmdb_id, allIds)).all()
      : []
  const titleMap = new Map(titleRows.map((t) => [t.tmdb_id, t]))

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
    getSetting(runtime.db, RADARR_MIN_AVAILABILITY_SETTING) ?? DEFAULT_RADARR_MIN_AVAILABILITY

  let requestedCount = 0
  let failedCount = 0
  const updatedItems = []

  for (const item of inspection.items) {
    if (item.status !== 'to_request') {
      updatedItems.push(item)
      continue
    }
    const t = titleMap.get(item.tmdb_id)
    const titleName = t ? t.title : item.title
    const year = t?.year ?? item.year
    try {
      await queueRadarrMovie(runtime, {
        tmdbId: item.tmdb_id,
        title: titleName,
        year,
        language: t?.original_language ?? null,
        client,
        profileId,
        defaultRootFolder: defaultRoot,
        minAvail,
        search: true,
      })
      requestedCount += 1
      updatedItems.push({
        tmdb_id: item.tmdb_id,
        title: titleName,
        year,
        status: 'requested',
        detail: 'Queued in Radarr',
      })
    } catch (err) {
      failedCount += 1
      updatedItems.push({
        tmdb_id: item.tmdb_id,
        title: titleName,
        year,
        status: 'failed',
        detail: err instanceof Error ? err.message : String(err),
      })
    }
  }

  return {
    ...inspection,
    to_request_count: Math.max(0, inspection.to_request_count - requestedCount - failedCount),
    downloading_count: inspection.downloading_count + requestedCount,
    requested_count: requestedCount,
    failed_count: failedCount,
    items: updatedItems,
  }
}
