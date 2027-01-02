/**
 * Jellyfin library & play history synchronization and background worker,
 * mirroring server/src/iwanttowatch/jellyfin.py.
 */

import {
  JellyfinAuthError,
  JellyfinClient,
  JellyfinError,
  TmdbError,
  TmdbNotFound,
  cleanMediaTitleAndYear,
  normaliseJellyfinId,
  parseTitleKey,
  titleKey,
  type MediaType,
  type TmdbClient,
} from '@iwanttowatch/core'
import {
  LOOKUP_CACHE_MS,
  connectorStatus,
  ensureTitle,
  ensureTitles,
  findByTitle,
  getTmdbClient,
  libraryItems,
  ratingPrompts,
  searchTv,
  userTitles,
  users,
  utcnowIso,
  type EngineDb,
  type EngineRuntime,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm'
import { jellyfinClientFromSettings } from './routes/auth'

export const JELLYFIN_WEBHOOK_TOKEN_SETTING = 'jellyfin_webhook_token'
export const JELLYFIN_STATUS_KEY = 'jellyfin'
export const JELLYFIN_SOURCE = 'jellyfin'
export const JELLYFIN_RECONCILE_EVERY_MS = 30 * 60 * 1000

type LibraryItemRow = typeof libraryItems.$inferSelect

function setConnectorStatus(
  db: EngineDb,
  fields: Partial<{ synced_at: string | null; error: string | null; webhook_at: string | null }>,
): void {
  const existing = db
    .select()
    .from(connectorStatus)
    .where(eq(connectorStatus.connector, JELLYFIN_STATUS_KEY))
    .get()
  if (existing) {
    db.update(connectorStatus)
      .set(fields)
      .where(eq(connectorStatus.connector, JELLYFIN_STATUS_KEY))
      .run()
  } else {
    db.insert(connectorStatus)
      .values({
        connector: JELLYFIN_STATUS_KEY,
        synced_at: fields.synced_at ?? null,
        error: fields.error ?? null,
        webhook_at: fields.webhook_at ?? null,
      })
      .run()
  }
}

export function recordJellyfinWebhook(db: EngineDb): void {
  setConnectorStatus(db, { webhook_at: utcnowIso() })
}

async function matchJellyfinItem(
  tmdb: TmdbClient,
  data: Record<string, unknown>,
  previous: number | null | -1,
  mediaType: MediaType = 'movie',
): Promise<number | null> {
  const rawProviders = (data.ProviderIds ?? {}) as Record<string, unknown>
  const ids: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawProviders)) {
    if (v != null && String(v).trim()) ids[k.toLowerCase()] = String(v).trim()
  }
  const tmdbVal = ids.tmdb ?? ids.themoviedb
  if (tmdbVal && /^\d+$/.test(tmdbVal)) {
    return Number.parseInt(tmdbVal, 10)
  }
  if (previous !== null && previous !== -1) {
    return previous
  }
  if (mediaType === 'tv' && ids.tvdb && /^\d+$/.test(ids.tvdb)) {
    const found = await tmdb.get<{ tv_results?: { id?: number }[] }>(
      `/find/${ids.tvdb}`,
      { external_source: 'tvdb_id' },
      LOOKUP_CACHE_MS,
    )
    const first = found.tv_results?.[0]
    if (first && typeof first.id === 'number') {
      return first.id
    }
  }
  if (ids.imdb) {
    const found = await tmdb.get<{ movie_results?: { id?: number }[]; tv_results?: { id?: number }[] }>(
      `/find/${ids.imdb}`,
      { external_source: 'imdb_id' },
      LOOKUP_CACHE_MS,
    )
    const first = mediaType === 'tv' ? found.tv_results?.[0] : found.movie_results?.[0]
    if (first && typeof first.id === 'number') {
      return first.id
    }
  }
  const rawName = String(data.Name ?? '')
  const [cleanName, extractedYear] = cleanMediaTitleAndYear(rawName)
  const year =
    typeof data.ProductionYear === 'number' ? data.ProductionYear : (extractedYear ?? null)
  if (!cleanName) return null
  if (mediaType === 'tv') {
    const candidates = await searchTv(tmdb, cleanName)
    const exact = candidates.find(
      (c) =>
        c.title.toLowerCase() === cleanName.toLowerCase() &&
        (year === null || c.year === null || Math.abs(c.year - year) <= 1),
    )
    return exact?.tmdb_id ?? candidates[0]?.tmdb_id ?? null
  }
  const { tmdbId } = await findByTitle(tmdb, cleanName, year)
  return tmdbId
}

export async function mergeJellyfinHistory(
  db: EngineDb,
  tmdb: TmdbClient,
  userId: number,
  tmdbId: number,
  isNewlyPlayed = false,
  mediaType: MediaType = 'movie',
): Promise<void> {
  const items = db
    .select()
    .from(libraryItems)
    .where(
      and(
        eq(libraryItems.user_id, userId),
        eq(libraryItems.media_type, mediaType),
        eq(libraryItems.tmdb_id, tmdbId),
      ),
    )
    .all()
  const played = items.filter((i) => i.played)
  const favorite = items.some((i) => i.favorite)
  const inProgress = items.some(
    (i) => i.playback_position_ticks > 0 || i.playback_percentage > 0,
  )

  const entry = db
    .select()
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, userId),
        eq(userTitles.media_type, mediaType),
        eq(userTitles.tmdb_id, tmdbId),
        eq(userTitles.source, JELLYFIN_SOURCE),
      ),
    )
    .get()

  if (played.length === 0 && !favorite && !inProgress) {
    if (entry) db.delete(userTitles).where(eq(userTitles.id, entry.id)).run()
    return
  }

  try {
    await ensureTitle(db, tmdb, tmdbId, mediaType)
  } catch (err) {
    if (err instanceof TmdbNotFound) {
      for (const item of items) {
        db.update(libraryItems).set({ tmdb_id: null }).where(eq(libraryItems.id, item.id)).run()
      }
      return
    }
    throw err
  }

  if (played.length === 0 && !favorite) {
    if (entry) db.delete(userTitles).where(eq(userTitles.id, entry.id)).run()
    return
  }

  const lastPlayedDates = played
    .map((i) => i.last_played)
    .filter((d): d is string => Boolean(d))
    .sort()
  const watchedAt = lastPlayedDates.length > 0 ? lastPlayedDates[lastPlayedDates.length - 1]! : null
  const now = utcnowIso()

  if (entry) {
    db.update(userTitles)
      .set({
        watched: played.length > 0,
        watched_at: watchedAt,
        favorite,
        updated_at: now,
      })
      .where(eq(userTitles.id, entry.id))
      .run()
  } else {
    db.insert(userTitles)
      .values({
        user_id: userId,
        media_type: mediaType,
        tmdb_id: tmdbId,
        source: JELLYFIN_SOURCE,
        watched: played.length > 0,
        watched_at: watchedAt,
        favorite,
        tags: [],
        updated_at: now,
      })
      .run()
  }

  if (isNewlyPlayed && played.length > 0) {
    const rated = db
      .select({ id: userTitles.id })
      .from(userTitles)
      .where(
        and(
          eq(userTitles.user_id, userId),
          eq(userTitles.media_type, mediaType),
          eq(userTitles.tmdb_id, tmdbId),
          or(isNotNull(userTitles.rating), isNotNull(userTitles.reaction)),
        ),
      )
      .get()
    if (!rated) {
      db.insert(ratingPrompts)
        .values({
          user_id: userId,
          media_type: mediaType,
          tmdb_id: tmdbId,
          created_at: now,
          dismissed: false,
        })
        .onConflictDoNothing()
        .run()
    }
  }
}

export async function syncJellyfinUser(
  db: EngineDb,
  jellyfin: JellyfinClient,
  tmdb: TmdbClient,
  user: UserRow,
  itemIds?: readonly string[],
): Promise<void> {
  if (!user.jellyfin_user_id) return

  const knownRows =
    itemIds && itemIds.length > 0
      ? db
          .select()
          .from(libraryItems)
          .where(
            and(eq(libraryItems.user_id, user.id), inArray(libraryItems.item_id, [...itemIds])),
          )
          .all()
      : db.select().from(libraryItems).where(eq(libraryItems.user_id, user.id)).all()

  const known = new Map<string, LibraryItemRow>(knownRows.map((i) => [i.item_id, i]))

  const matches = new Map<string, number | null>()
  for (const row of db
    .select({ item_id: libraryItems.item_id, tmdb_id: libraryItems.tmdb_id })
    .from(libraryItems)
    .where(isNotNull(libraryItems.tmdb_id))
    .all()) {
    matches.set(row.item_id, row.tmdb_id)
  }

  const touched = new Set<string>()
  const newlyPlayed = new Set<string>()
  const seen = new Set<string>()
  const pendingWrites: {
    existingId: number | null
    item_id: string
    media_type: MediaType
    tmdb_id: number | null
    name: string
    year: number | null
    played: boolean
    last_played: string | null
    favorite: boolean
    playback_position_ticks: number
    playback_percentage: number
    playback_updated_at: string | null
  }[] = []

  const todayMs = Date.UTC(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth(),
    new Date().getUTCDate(),
  )

  const collectStream = async (
    stream: AsyncGenerator<Record<string, unknown>>,
    mediaType: MediaType,
  ) => {
    const expectedType = mediaType === 'tv' ? 'Series' : 'Movie'
    for await (const data of stream) {
      if (typeof data.Type === 'string' && data.Type && data.Type !== expectedType) continue
      const rawId = String(data.Id ?? '')
      if (!rawId) continue
      const itemId = normaliseJellyfinId(rawId)
      if (seen.has(itemId)) continue
      seen.add(itemId)

      const existing = known.get(itemId) ?? null
      const isNew = existing === null
      const wasPlayed = existing ? existing.played : false
      if (existing?.tmdb_id != null) touched.add(titleKey(existing.media_type, existing.tmdb_id))

      const prevMatch = matches.has(itemId) ? matches.get(itemId)! : -1
      const tmdbId = await matchJellyfinItem(tmdb, data, prevMatch, mediaType)
      matches.set(itemId, tmdbId)

      const userData = (data.UserData ?? {}) as Record<string, unknown>
      const played = Boolean(userData.Played)
      const favorite = Boolean(userData.IsFavorite)
      const rawLastPlayed =
        typeof userData.LastPlayedDate === 'string' && userData.LastPlayedDate.length >= 10
          ? userData.LastPlayedDate.slice(0, 10)
          : null

      let ticks =
        typeof userData.PlaybackPositionTicks === 'number'
          ? Math.trunc(userData.PlaybackPositionTicks)
          : 0
      let pct =
        typeof userData.PlayedPercentage === 'number' ? Number(userData.PlayedPercentage) : 0
      let playbackUpdatedAt = existing?.playback_updated_at ?? null
      if (ticks > 0 || pct > 0) {
        playbackUpdatedAt = utcnowIso()
      } else if (played) {
        ticks = 0
        pct = 0
      }

      if (tmdbId != null) {
        const k = titleKey(mediaType, tmdbId)
        touched.add(k)
        const recentlyPlayed =
          rawLastPlayed != null && todayMs - Date.parse(`${rawLastPlayed}T00:00:00Z`) <= 86_400_000
        if (!wasPlayed && played && (!isNew || recentlyPlayed)) {
          newlyPlayed.add(k)
        }
      }

      pendingWrites.push({
        existingId: existing?.id ?? null,
        item_id: itemId,
        media_type: mediaType,
        tmdb_id: tmdbId,
        name: String(data.Name ?? ''),
        year: typeof data.ProductionYear === 'number' ? data.ProductionYear : null,
        played,
        last_played: rawLastPlayed,
        favorite,
        playback_position_ticks: ticks,
        playback_percentage: pct,
        playback_updated_at: playbackUpdatedAt,
      })
    }
  }

  await collectStream(jellyfin.movies(user.jellyfin_user_id, itemIds), 'movie')
  await collectStream(jellyfin.series(user.jellyfin_user_id, itemIds), 'tv')

  const withHistoryMovie = new Set<number>()
  const withHistoryTv = new Set<number>()
  for (const w of pendingWrites) {
    if (
      w.tmdb_id != null &&
      (w.played || w.favorite || w.playback_position_ticks > 0 || w.playback_percentage > 0)
    ) {
      if (w.media_type === 'tv') withHistoryTv.add(w.tmdb_id)
      else withHistoryMovie.add(w.tmdb_id)
    }
  }

  const ensuredMovies =
    withHistoryMovie.size > 0
      ? await ensureTitles(db, tmdb, [...withHistoryMovie].sort((a, b) => a - b), 'movie')
      : new Map()
  const ensuredTv =
    withHistoryTv.size > 0
      ? await ensureTitles(db, tmdb, [...withHistoryTv].sort((a, b) => a - b), 'tv')
      : new Map()
  for (const w of pendingWrites) {
    if (w.tmdb_id == null) continue
    const set = w.media_type === 'tv' ? withHistoryTv : withHistoryMovie
    const ensured = w.media_type === 'tv' ? ensuredTv : ensuredMovies
    if (set.has(w.tmdb_id) && !ensured.has(w.tmdb_id)) {
      touched.delete(titleKey(w.media_type, w.tmdb_id))
      w.tmdb_id = null
    }
  }

  for (const w of pendingWrites) {
    if (w.existingId != null) {
      db.update(libraryItems)
        .set({
          media_type: w.media_type,
          tmdb_id: w.tmdb_id,
          name: w.name,
          year: w.year,
          played: w.played,
          last_played: w.last_played,
          favorite: w.favorite,
          playback_position_ticks: w.playback_position_ticks,
          playback_percentage: w.playback_percentage,
          playback_updated_at: w.playback_updated_at,
        })
        .where(eq(libraryItems.id, w.existingId))
        .run()
    } else {
      db.insert(libraryItems)
        .values({
          user_id: user.id,
          item_id: w.item_id,
          media_type: w.media_type,
          tmdb_id: w.tmdb_id,
          name: w.name,
          year: w.year,
          played: w.played,
          last_played: w.last_played,
          favorite: w.favorite,
          playback_position_ticks: w.playback_position_ticks,
          playback_percentage: w.playback_percentage,
          playback_updated_at: w.playback_updated_at,
        })
        .onConflictDoUpdate({
          target: [libraryItems.user_id, libraryItems.item_id],
          set: {
            media_type: w.media_type,
            tmdb_id: w.tmdb_id,
            name: w.name,
            year: w.year,
            played: w.played,
            last_played: w.last_played,
            favorite: w.favorite,
            playback_position_ticks: w.playback_position_ticks,
            playback_percentage: w.playback_percentage,
            playback_updated_at: w.playback_updated_at,
          },
        })
        .run()
    }
  }

  if (!itemIds) {
    for (const [itemId, row] of known.entries()) {
      if (!seen.has(itemId)) {
        db.delete(libraryItems).where(eq(libraryItems.id, row.id)).run()
      }
    }
  }

  for (const k of touched) {
    const [mediaType, tmdbId] = parseTitleKey(k)
    await mergeJellyfinHistory(db, tmdb, user.id, tmdbId, newlyPlayed.has(k), mediaType)
  }
}

export async function syncJellyfin(
  runtime: EngineRuntime,
  items?: Map<number, Set<string>>,
): Promise<void> {
  const jellyfin = jellyfinClientFromSettings(runtime)
  if (!jellyfin) return
  const tmdb = getTmdbClient(runtime)
  if (!tmdb) {
    setConnectorStatus(runtime.db, {
      error: 'Add a TMDb API key so Jellyfin movies can be matched',
    })
    return
  }

  const targetUserIds = items ? [...items.keys()] : null
  const linkedUsers =
    targetUserIds && targetUserIds.length > 0
      ? runtime.db
          .select()
          .from(users)
          .where(and(isNotNull(users.jellyfin_user_id), inArray(users.id, targetUserIds)))
          .all()
      : runtime.db.select().from(users).where(isNotNull(users.jellyfin_user_id)).all()

  const errors: string[] = []
  for (const user of linkedUsers) {
    try {
      const ids = items ? [...(items.get(user.id) ?? [])].sort() : undefined
      await syncJellyfinUser(runtime.db, jellyfin, tmdb, user, ids)
    } catch (err) {
      if (err instanceof JellyfinAuthError) {
        setConnectorStatus(runtime.db, {
          error: 'Jellyfin rejected the API key; update it in Settings',
        })
        return
      }
      if (err instanceof JellyfinError || err instanceof TmdbError) {
        errors.push(`${user.display_name}: ${err.message}`)
      } else {
        throw err
      }
    }
  }

  if (errors.length > 0) {
    setConnectorStatus(runtime.db, { error: errors.join('; ') })
  } else if (!items) {
    setConnectorStatus(runtime.db, { error: null, synced_at: utcnowIso() })
  }
}

type JellyfinJob = null | { userId: number; itemId: string }

export interface JellyfinWorkerOptions {
  reconcileEveryMs?: number
  onError?: (msg: string) => void
}

export class JellyfinWorker {
  private readonly queue: JellyfinJob[] = []
  private processing = false
  private stopped = false
  private timer: ReturnType<typeof setInterval> | null = null
  private idleResolvers: (() => void)[] = []
  private readonly reconcileEveryMs: number
  private readonly onError?: (msg: string) => void

  constructor(
    private readonly runtime: EngineRuntime,
    options: JellyfinWorkerOptions = {},
  ) {
    this.reconcileEveryMs = options.reconcileEveryMs ?? JELLYFIN_RECONCILE_EVERY_MS
    this.onError = options.onError
  }

  start(): void {
    this.stopped = false
    this.requestFullSync()
    if (!this.timer) {
      this.timer = setInterval(() => {
        this.requestFullSync()
      }, this.reconcileEveryMs)
      this.timer.unref?.()
    }
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  requestFullSync(): void {
    if (this.stopped) return
    this.queue.push(null)
    if (!this.processing) void this.drain()
  }

  requestItemSync(userId: number, itemId: string): void {
    if (this.stopped) return
    this.queue.push({ userId, itemId })
    if (!this.processing) void this.drain()
  }

  async waitUntilIdle(): Promise<void> {
    if (!this.processing && this.queue.length === 0) return
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve)
    })
  }

  private async drain(): Promise<void> {
    this.processing = true
    try {
      while (this.queue.length > 0 && !this.stopped) {
        // Coalesce burst webhooks into one sync batch.
        const batch = this.queue.splice(0, this.queue.length)
        const wantsFull = batch.some((j) => j === null)
        try {
          if (wantsFull) {
            await syncJellyfin(this.runtime)
          } else {
            const grouped = new Map<number, Set<string>>()
            for (const job of batch) {
              if (!job) continue
              let set = grouped.get(job.userId)
              if (!set) {
                set = new Set()
                grouped.set(job.userId, set)
              }
              set.add(job.itemId)
            }
            await syncJellyfin(this.runtime, grouped)
          }
        } catch (err) {
          this.onError?.(`Jellyfin sync crashed: ${String(err)}`)
          setConnectorStatus(this.runtime.db, {
            error: 'Unexpected error; see the server log',
          })
        }
      }
    } finally {
      this.processing = false
      const resolvers = this.idleResolvers.splice(0)
      for (const resolve of resolvers) resolve()
    }
  }
}
