/**
 * Declutter Assistant: taste-driven library pruning, low-quality detection,
 * household protection guardrails, deletion, and Radarr quality upgrades.
 * Mirrors server/src/iwanttowatch/declutter.py 1:1.
 */

import {
  RadarrError,
  cleanMediaTitleAndYear,
  normaliseTitle,
  type TmdbClient,
} from '@iwanttowatch/core'
import {
  connectorStatus,
  declutterMarks,
  feedback,
  getAvailability,
  getSetting,
  groupShortlist,
  libraryItems,
  libraryOwners,
  recommendations,
  setSetting,
  shortlist,
  titles,
  userTitles,
  users,
  utcnowIso,
  watchableOffers,
  type EngineDb,
  type EngineRuntime,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { JELLYFIN_STATUS_KEY, mergeJellyfinHistory } from './jellyfinWorker'
import { formatBytes } from './radar'
import { RADARR_QUALITY_PROFILE_SETTING, radarrClientFromSettings } from './radarrService'
import { jellyfinClientFromSettings } from './routes/auth'

export const DECLUTTER_IGNORED_SETTING = 'declutter_ignored_tmdb_ids'
export const DECLUTTER_CATEGORIES = [
  'marked',
  'low_quality',
  'disliked',
  'abandoned',
  'redundant_streamable',
  'low_match',
  'low_interest',
  'unplayable',
] as const

const CAM_SOURCES = new Set(['cam', 'telesync', 'telecine', 'workprint', 'screener'])
const CAM_TOKENS = ['CAM', 'TELESYNC', 'TELECINE', 'WORKPRINT', 'SCREENER', 'SCR']
const CAM_PATH_RE =
  /\b(HDCAM|CAMRIP|CAM-RIP|TELESYNC|TELE-SYNC|\.TS\.|-TS\b|TELECINE|DVDSCR|DVD-SCR|SCREENER|WORKPRINT)\b/
const SD_TOKENS = ['SDTV', 'DVD', '480P', '576P', '360P']
const SD_PATH_RE = /\b(480P|576P|360P|DVDRIP|DVD-RIP|WEBDL-480P)\b/

export function isLowQualityMovie(
  radarrMovie: Record<string, unknown> | null | undefined,
): [boolean, string[]] {
  if (!radarrMovie) return [false, []]

  const movieFile =
    radarrMovie.movieFile && typeof radarrMovie.movieFile === 'object'
      ? (radarrMovie.movieFile as Record<string, unknown>)
      : null
  const qualityWrapper = (movieFile?.quality ?? radarrMovie.quality ?? {}) as Record<string, unknown>
  const qualityDict =
    qualityWrapper && typeof qualityWrapper === 'object' && qualityWrapper.quality && typeof qualityWrapper.quality === 'object'
      ? (qualityWrapper.quality as Record<string, unknown>)
      : {}
  const qualityName = String(qualityDict.name ?? '').trim()
  const qualitySource = String(qualityDict.source ?? '').toLowerCase().trim()
  const resolutionVal = qualityDict.resolution

  const mediaInfo =
    movieFile?.mediaInfo && typeof movieFile.mediaInfo === 'object'
      ? (movieFile.mediaInfo as Record<string, unknown>)
      : null
  const height = mediaInfo?.height

  let pathStr = ''
  if (movieFile) {
    pathStr += ` ${String(movieFile.relativePath ?? '')} ${String(movieFile.sceneName ?? '')}`
  }
  pathStr += ` ${String(radarrMovie.path ?? '')} ${String(radarrMovie.title ?? '')}`
  const pathUpper = pathStr.toUpperCase()
  const qNameUpper = qualityName.toUpperCase()

  const reasons: string[] = []
  const isCam =
    CAM_SOURCES.has(qualitySource) ||
    CAM_TOKENS.some((tok) => qNameUpper.includes(tok)) ||
    CAM_PATH_RE.test(pathUpper)
  if (isCam) {
    reasons.push(`Low quality CAM release: ${qualityName || 'CAM'} print`)
  }

  let isSub720 = false
  let subResStr = ''
  if (typeof resolutionVal === 'number' && resolutionVal > 0 && resolutionVal < 720) {
    isSub720 = true
    subResStr = `${Math.trunc(resolutionVal)}p`
  } else if (typeof height === 'number' && height > 0 && height < 700) {
    isSub720 = true
    subResStr = `${Math.trunc(height)}p`
  } else if (SD_TOKENS.some((sd) => qNameUpper.includes(sd))) {
    isSub720 = true
    subResStr = qualityName || 'SD'
  } else if (SD_PATH_RE.test(pathUpper)) {
    isSub720 = true
    subResStr = 'Sub-720p'
  }

  if (isSub720 && !isCam) {
    reasons.push(`Sub-HD resolution: ${subResStr} (<720p)`)
  } else if (isSub720 && isCam) {
    reasons.push(`Sub-HD resolution: ${subResStr}`)
  }

  return [isCam || isSub720, reasons]
}

function getIdSet(db: EngineDb, key: string): Set<number> {
  const raw = getSetting(db, key)
  if (!raw) return new Set()
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const out = new Set<number>()
      for (const x of parsed) {
        if (typeof x === 'number' && Number.isInteger(x)) out.add(x)
        else if (typeof x === 'string' && /^\d+$/.test(x)) out.add(Number.parseInt(x, 10))
      }
      return out
    }
  } catch {
    // ignore
  }
  return new Set()
}

function setIdMembership(db: EngineDb, key: string, tmdbId: number, present: boolean): void {
  const current = getIdSet(db, key)
  if (present) current.add(tmdbId)
  else current.delete(tmdbId)
  setSetting(db, key, JSON.stringify([...current].sort((a, b) => a - b)))
}

export function getIgnoredTmdbIds(db: EngineDb): Set<number> {
  return getIdSet(db, DECLUTTER_IGNORED_SETTING)
}

export function getMarkedTmdbIds(db: EngineDb, userId: number): Set<number> {
  return new Set(
    db
      .select({ tmdb_id: declutterMarks.tmdb_id })
      .from(declutterMarks)
      .where(eq(declutterMarks.user_id, userId))
      .all()
      .map((r) => r.tmdb_id),
  )
}

export function clearDeclutterMarks(db: EngineDb, tmdbId: number): void {
  db.delete(declutterMarks).where(eq(declutterMarks.tmdb_id, tmdbId)).run()
}

export function setIgnoredTmdbId(db: EngineDb, tmdbId: number, ignored = true): void {
  setIdMembership(db, DECLUTTER_IGNORED_SETTING, tmdbId, ignored)
  if (ignored) clearDeclutterMarks(db, tmdbId)
}

export function setMarkedTmdbId(
  db: EngineDb,
  userId: number,
  tmdbId: number,
  marked = true,
): void {
  if (marked) {
    db.insert(declutterMarks)
      .values({ user_id: userId, tmdb_id: tmdbId, marked_at: utcnowIso() })
      .onConflictDoNothing()
      .run()
    setIdMembership(db, DECLUTTER_IGNORED_SETTING, tmdbId, false)
  } else {
    db.delete(declutterMarks)
      .where(and(eq(declutterMarks.user_id, userId), eq(declutterMarks.tmdb_id, tmdbId)))
      .run()
  }
}

export function setMarkedTmdbIds(
  db: EngineDb,
  userId: number,
  tmdbIds: readonly number[],
  marked = true,
): void {
  const uniqueIds = [...new Set(tmdbIds)]
  if (uniqueIds.length === 0) return
  if (marked) {
    const now = utcnowIso()
    for (const tmdbId of uniqueIds) {
      db.insert(declutterMarks)
        .values({ user_id: userId, tmdb_id: tmdbId, marked_at: now })
        .onConflictDoNothing()
        .run()
      setIdMembership(db, DECLUTTER_IGNORED_SETTING, tmdbId, false)
    }
  } else {
    db.delete(declutterMarks)
      .where(and(eq(declutterMarks.user_id, userId), inArray(declutterMarks.tmdb_id, uniqueIds)))
      .run()
  }
}

function fmtRating(r: number): string {
  return Number.isInteger(r) ? String(r) : String(Number(r.toFixed(1)))
}

export interface InspectDeclutterOptions {
  categoryFilter?: string | null
  categoriesMode?: string
  includeIgnored?: boolean
  whitelistFilter?: string | null
}

export async function inspectDeclutterCandidates(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  user: UserRow,
  options: InspectDeclutterOptions = {},
) {
  const { db } = runtime
  const client = radarrClientFromSettings(runtime, 3_000)
  const radarrConfigured = client !== null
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

  const owners =
    user.is_admin || user.is_child
      ? db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.is_child, false))
          .all()
          .map((u) => u.id)
      : libraryOwners(db, user)

  const libItems =
    owners.length > 0
      ? db.select().from(libraryItems).where(inArray(libraryItems.user_id, owners)).all()
      : []

  const libByTmdb = new Map<number, (typeof libraryItems.$inferSelect)[]>()
  let unmatchedLibItems: (typeof libraryItems.$inferSelect)[] = []
  for (const li of libItems) {
    if (li.tmdb_id != null) {
      const list = libByTmdb.get(li.tmdb_id) ?? []
      list.push(li)
      libByTmdb.set(li.tmdb_id, list)
    } else {
      unmatchedLibItems.push(li)
    }
  }

  // Reconcile unmatched Jellyfin items against Radarr movies
  if (unmatchedLibItems.length > 0 && radarrMovies.size > 0) {
    const radarrByTitleYear = new Map<string, number>()
    const radarrByTitle = new Map<string, [number, number | null][]>()
    for (const [tid, rm] of radarrMovies.entries()) {
      const rmYear = typeof rm.year === 'number' ? rm.year : null
      for (const raw of [rm.title, rm.cleanTitle, rm.originalTitle]) {
        if (!raw) continue
        const [cTitle] = cleanMediaTitleAndYear(String(raw))
        const normT = normaliseTitle(cTitle)
        if (!normT) continue
        if (rmYear != null) radarrByTitleYear.set(`${normT}|${rmYear}`, tid)
        const arr = radarrByTitle.get(normT) ?? []
        arr.push([tid, rmYear])
        radarrByTitle.set(normT, arr)
      }
    }

    const stillUnmatched: (typeof libraryItems.$inferSelect)[] = []
    for (const li of unmatchedLibItems) {
      const [cleanName, extractedYear] = cleanMediaTitleAndYear(li.name)
      const normName = normaliseTitle(cleanName)
      const liYear = li.year ?? extractedYear
      let matchedTid: number | null = null
      if (normName) {
        if (liYear != null) {
          for (const y of [liYear, liYear - 1, liYear + 1]) {
            const hit = radarrByTitleYear.get(`${normName}|${y}`)
            if (hit != null) {
              matchedTid = hit
              break
            }
          }
        }
        if (matchedTid == null) {
          const cands = radarrByTitle.get(normName) ?? []
          if (liYear != null) {
            const ym = cands.filter(([, cy]) => cy != null && Math.abs(cy - liYear) <= 1)
            if (ym.length === 1) matchedTid = ym[0]![0]
          } else if (cands.length === 1) {
            matchedTid = cands[0]![0]
          }
        }
      }
      if (matchedTid != null) {
        db.update(libraryItems).set({ tmdb_id: matchedTid }).where(eq(libraryItems.id, li.id)).run()
        li.tmdb_id = matchedTid
        const list = libByTmdb.get(matchedTid) ?? []
        list.push(li)
        libByTmdb.set(matchedTid, list)
        if (li.played || li.favorite) {
          await mergeJellyfinHistory(db, tmdb, li.user_id, matchedTid)
        }
      } else {
        stillUnmatched.push(li)
      }
    }
    unmatchedLibItems = stillUnmatched
  }

  const jellyfinConfigured = jellyfinClientFromSettings(runtime) !== null
  const jfStatus = db
    .select()
    .from(connectorStatus)
    .where(eq(connectorStatus.connector, JELLYFIN_STATUS_KEY))
    .get()
  const hasJellyfinData = jellyfinConfigured && (libItems.length > 0 || jfStatus?.synced_at != null)

  const allCandidateIds = new Set<number>(libByTmdb.keys())
  for (const [tid, rm] of radarrMovies.entries()) {
    if (rm.hasFile || rm.monitored) allCandidateIds.add(tid)
  }

  const ignoredIds = getIgnoredTmdbIds(db)
  const markedBy = new Map<number, number[]>()
  for (const m of db.select().from(declutterMarks).orderBy(asc(declutterMarks.marked_at)).all()) {
    const arr = markedBy.get(m.tmdb_id) ?? []
    arr.push(m.user_id)
    markedBy.set(m.tmdb_id, arr)
  }

  const ignoredCandidates = [...allCandidateIds].filter((id) => ignoredIds.has(id))
  const sizeOf = (tid: number) => {
    const rm = radarrMovies.get(tid)
    if (rm && typeof rm.sizeOnDisk === 'number') return Math.trunc(rm.sizeOnDisk)
    return 0
  }
  const ignoredBytes = ignoredCandidates.reduce((acc, tid) => acc + sizeOf(tid), 0)

  let categoryFilter = options.categoryFilter ?? null
  let effectiveWhitelist = options.whitelistFilter ?? null
  if (categoryFilter === 'whitelisted') {
    effectiveWhitelist = 'only'
    categoryFilter = 'all'
  } else if (effectiveWhitelist == null) {
    effectiveWhitelist = options.includeIgnored ? 'all' : 'hide'
  }

  const targetCategories = new Set<string>()
  if (categoryFilter && categoryFilter !== 'all' && categoryFilter !== 'whitelisted') {
    for (const part of categoryFilter.split(',')) {
      const trimmed = part.trim()
      if (trimmed) targetCategories.add(trimmed)
    }
  }
  const categoriesMode = options.categoriesMode ?? 'any'

  const candidateIds =
    effectiveWhitelist === 'only'
      ? ignoredCandidates
      : effectiveWhitelist === 'all'
        ? [...allCandidateIds]
        : [...allCandidateIds].filter((id) => !ignoredIds.has(id))

  const emptySummary = () => {
    const summary: Record<string, { count: number; bytes: number; formatted: string }> = {}
    for (const cat of DECLUTTER_CATEGORIES) {
      summary[cat] = { count: 0, bytes: 0, formatted: '0 B' }
    }
    summary.whitelisted = {
      count: ignoredCandidates.length,
      bytes: ignoredBytes,
      formatted: formatBytes(ignoredBytes),
    }
    return summary
  }

  if (candidateIds.length === 0) {
    return {
      radarr_configured: radarrConfigured,
      jellyfin_configured: jellyfinConfigured,
      total_candidates: 0,
      reclaimable_bytes: 0,
      reclaimable_formatted: '0 B',
      protected_count: 0,
      categories_summary: emptySummary(),
      items: [],
    }
  }

  const titleMap = new Map(
    db
      .select()
      .from(titles)
      .where(inArray(titles.tmdb_id, candidateIds))
      .all()
      .map((t) => [t.tmdb_id, t]),
  )
  const allUsers = db.select().from(users).all()
  const userMap = new Map(allUsers.map((u) => [u.id, u]))

  const utByKey = new Map<string, (typeof userTitles.$inferSelect)[]>()
  for (const ut of db
    .select()
    .from(userTitles)
    .where(inArray(userTitles.tmdb_id, candidateIds))
    .all()) {
    const k = `${ut.tmdb_id}|${ut.user_id}`
    const arr = utByKey.get(k) ?? []
    arr.push(ut)
    utByKey.set(k, arr)
  }

  const fbByKey = new Map<string, typeof feedback.$inferSelect>()
  for (const f of db
    .select()
    .from(feedback)
    .where(inArray(feedback.tmdb_id, candidateIds))
    .all()) {
    fbByKey.set(`${f.tmdb_id}|${f.user_id}`, f)
  }

  const slByKey = new Set<string>(
    db
      .select({ tmdb_id: shortlist.tmdb_id, user_id: shortlist.user_id })
      .from(shortlist)
      .where(inArray(shortlist.tmdb_id, candidateIds))
      .all()
      .map((s) => `${s.tmdb_id}|${s.user_id}`),
  )

  const groupSlByTmdb = new Map(
    db
      .select()
      .from(groupShortlist)
      .where(inArray(groupShortlist.tmdb_id, candidateIds))
      .all()
      .map((g) => [g.tmdb_id, g]),
  )

  const recByKey = new Map<string, typeof recommendations.$inferSelect>()
  for (const r of db
    .select()
    .from(recommendations)
    .where(inArray(recommendations.tmdb_id, candidateIds))
    .all()) {
    recByKey.set(`${r.tmdb_id}|${r.user_id}`, r)
  }

  const availRows = await getAvailability(db, tmdb, candidateIds, user.region)

  const categoryCounts = new Map<string, number>()
  const categoryBytes = new Map<string, number>()
  let totalReclaimableBytes = 0
  let protectedCount = 0
  const todayMs = Date.UTC(
    new Date().getUTCFullYear(),
    new Date().getUTCMonth(),
    new Date().getUTCDate(),
  )

  const candidateResults: {
    tmdb_id: number
    radarr_movie_id: number | null
    title: string
    year: number | null
    poster_path: string | null
    original_language: string | null
    imdb_rating: number | null
    category: string
    categories: string[]
    reasons: string[]
    size_bytes: number
    size_formatted: string
    has_file: boolean
    monitored: boolean
    match_pct: number | null
    is_protected: boolean
    protection_reasons: string[]
    streaming_offers: string[]
    is_ignored: boolean
    is_marked: boolean
    marked_by: string[]
  }[] = []

  for (const tmdbId of candidateIds) {
    const rm = radarrMovies.get(tmdbId)
    const sizeBytes = rm && typeof rm.sizeOnDisk === 'number' ? Math.trunc(rm.sizeOnDisk) : 0
    const radarrMovieId = rm && typeof rm.id === 'number' ? rm.id : null
    const hasFile = Boolean(rm?.hasFile)
    const monitored = Boolean(rm?.monitored)

    if (radarrConfigured && (sizeBytes <= 0 || !hasFile)) continue

    const titleObj = titleMap.get(tmdbId)
    const titleName =
      titleObj?.title ??
      (rm && typeof rm.title === 'string' && rm.title ? rm.title : `Movie ${tmdbId}`)
    const year = titleObj?.year ?? (rm && typeof rm.year === 'number' ? rm.year : null)
    const posterPath = titleObj?.poster_path ?? null
    const originalLanguage = titleObj?.original_language ?? null
    const imdbRating = titleObj?.imdb_rating ?? null

    // 0. Low Quality
    const [lowQuality, lowQualityReasons] = isLowQualityMovie(rm)

    // 1. Disliked
    let disliked = false
    const dislikeReasons: string[] = []
    for (const u of allUsers) {
      const uts = utByKey.get(`${tmdbId}|${u.id}`) ?? []
      const fb = fbByKey.get(`${tmdbId}|${u.id}`)
      for (const ut of uts) {
        if (ut.rating != null && ut.rating <= 4.0) {
          disliked = true
          dislikeReasons.push(`Rated ${fmtRating(ut.rating)}/10 by ${u.display_name}`)
        }
        if (ut.reaction === 'disliked') {
          disliked = true
          dislikeReasons.push(`Marked disliked by ${u.display_name}`)
        }
      }
      if (fb?.kind === 'down') {
        disliked = true
        dislikeReasons.push(`Thumbs down by ${u.display_name}`)
      }
    }

    // 2. Abandoned
    let abandoned = false
    const abandonReasons: string[] = []
    const lis = libByTmdb.get(tmdbId) ?? []
    for (const li of lis) {
      if (!li.played && li.last_played) {
        const daysAgo = Math.floor((todayMs - Date.parse(`${li.last_played}T00:00:00Z`)) / 86_400_000)
        if (daysAgo >= 30) {
          abandoned = true
          abandonReasons.push(`Started playback ${daysAgo}d ago but abandoned`)
        }
      }
    }
    const userFb = fbByKey.get(`${tmdbId}|${user.id}`)
    if (userFb && (userFb.kind === 'dismiss' || userFb.kind === 'dismissed' || userFb.kind === 'snooze' || userFb.kind === 'snoozed')) {
      abandoned = true
      abandonReasons.push('Dismissed from recommendations')
    }

    // 3. Redundant Streamable
    let redundantStreamable = false
    const streamReasons: string[] = []
    const anyWatched =
      lis.some((li) => li.played) ||
      allUsers.some((u) => (utByKey.get(`${tmdbId}|${u.id}`) ?? []).some((ut) => ut.watched))
    const anyFavorited =
      lis.some((li) => li.favorite) ||
      allUsers.some((u) => (utByKey.get(`${tmdbId}|${u.id}`) ?? []).some((ut) => ut.favorite))
    let streamingOffers: string[] = []
    if (anyWatched && !anyFavorited) {
      const row = availRows.get(tmdbId)
      const offers = row ? watchableOffers(row.offers, user.subscriptions ?? []) : []
      if (offers.length > 0) {
        streamingOffers = [...new Set(offers.map((o) => o.name).filter(Boolean))].sort()
        redundantStreamable = true
        streamReasons.push(`Watched · Available on ${streamingOffers.slice(0, 2).join(', ')}`)
      }
    }

    // 4. Low Match
    let lowMatch = false
    const lowMatchReasons: string[] = []
    const userRec = recByKey.get(`${tmdbId}|${user.id}`)
    const userMatchPct = userRec ? Math.round(userRec.score * 100) : null
    if (!anyWatched && !anyFavorited && userRec && userRec.score < 0.35) {
      lowMatch = true
      lowMatchReasons.push(`Predicted match only ${userMatchPct}% · Unwatched on disk`)
    }

    // 4b. Low Interest
    let lowInterest = false
    const lowInterestReasons: string[] = []
    if (!anyWatched && !anyFavorited && !lowMatch && userRec && userRec.score < 0.5) {
      lowInterest = true
      lowInterestReasons.push(`Low predicted interest (${userMatchPct}%) · Unwatched`)
    }
    if (!disliked && !anyFavorited) {
      for (const u of allUsers) {
        for (const ut of utByKey.get(`${tmdbId}|${u.id}`) ?? []) {
          if (ut.rating != null && ut.rating > 4.0 && ut.rating <= 6.0) {
            lowInterest = true
            lowInterestReasons.push(
              `Mediocre rating (${fmtRating(ut.rating)}/10 by ${u.display_name})`,
            )
          }
        }
      }
      if (userFb && (userFb.kind === 'snooze' || userFb.kind === 'snoozed')) {
        lowInterest = true
        lowInterestReasons.push('Snoozed from recommendations')
      }
    }

    // 5. Unplayable in Jellyfin
    let onJellyfin = libByTmdb.has(tmdbId)
    if (!onJellyfin && unmatchedLibItems.length > 0) {
      const candTitles = new Set<string>()
      if (titleObj) {
        if (titleObj.title) candTitles.add(titleObj.title)
        if (titleObj.original_title) candTitles.add(titleObj.original_title)
        for (const alt of titleObj.alternative_titles ?? []) {
          if (alt) candTitles.add(alt)
        }
      }
      if (rm) {
        if (typeof rm.title === 'string' && rm.title) candTitles.add(rm.title)
        if (typeof rm.originalTitle === 'string' && rm.originalTitle) candTitles.add(rm.originalTitle)
      }
      const matchedLis: (typeof libraryItems.$inferSelect)[] = []
      for (const li of unmatchedLibItems) {
        const [cName, extY] = cleanMediaTitleAndYear(li.name)
        const normLi = normaliseTitle(cName)
        const effYear = li.year ?? extY
        if (!normLi) continue
        for (const ct of candTitles) {
          const [cleanCt] = cleanMediaTitleAndYear(ct)
          if (
            normLi === normaliseTitle(cleanCt) &&
            (year == null || effYear == null || Math.abs(effYear - year) <= 1)
          ) {
            matchedLis.push(li)
            break
          }
        }
      }
      if (matchedLis.length > 0) {
        for (const li of matchedLis) {
          db.update(libraryItems).set({ tmdb_id: tmdbId }).where(eq(libraryItems.id, li.id)).run()
          li.tmdb_id = tmdbId
          const list = libByTmdb.get(tmdbId) ?? []
          list.push(li)
          libByTmdb.set(tmdbId, list)
          unmatchedLibItems = unmatchedLibItems.filter((x) => x.id !== li.id)
          if (li.played || li.favorite) {
            await mergeJellyfinHistory(db, tmdb, li.user_id, tmdbId)
          }
        }
        onJellyfin = true
      }
    }

    let unplayable = false
    const unplayableReasons: string[] = []
    if (hasJellyfinData && rm != null && sizeBytes > 0 && !onJellyfin) {
      unplayable = true
      unplayableReasons.push(
        `Present in Radarr (${formatBytes(sizeBytes)}) but not found in Jellyfin (unindexed or non-playable)`,
      )
    }

    const matchingCategories: string[] = []
    const allReasons: string[] = []
    const markers = markedBy.get(tmdbId) ?? []
    const markedNames = markers
      .map((uid) => userMap.get(uid)?.display_name)
      .filter((n): n is string => Boolean(n))
    const isMarked = markedNames.length > 0

    if (isMarked) {
      matchingCategories.push('marked')
      allReasons.push(`Marked for deletion by ${markedNames.join(', ')}`)
    }
    if (unplayable) {
      matchingCategories.push('unplayable')
      allReasons.push(...unplayableReasons)
    }
    if (lowQuality) {
      matchingCategories.push('low_quality')
      allReasons.push(...lowQualityReasons)
    }
    if (disliked) {
      matchingCategories.push('disliked')
      allReasons.push(...dislikeReasons)
    }
    if (abandoned) {
      matchingCategories.push('abandoned')
      allReasons.push(...abandonReasons)
    }
    if (redundantStreamable) {
      matchingCategories.push('redundant_streamable')
      allReasons.push(...streamReasons)
    }
    if (lowMatch) {
      matchingCategories.push('low_match')
      allReasons.push(...lowMatchReasons)
    }
    if (lowInterest) {
      matchingCategories.push('low_interest')
      allReasons.push(...lowInterestReasons)
    }

    if (matchingCategories.length === 0) continue

    // Household Protection Check
    let isProtected = false
    const protectionReasons: string[] = []
    const gsl = groupSlByTmdb.get(tmdbId)
    if (gsl) {
      isProtected = true
      const adder = userMap.get(gsl.added_by)?.display_name ?? 'Household'
      protectionReasons.push(`On Group shortlist (added by ${adder})`)
    }

    const markerSet = new Set(markers)
    for (const u of allUsers) {
      if (markerSet.has(u.id)) continue
      const uUts = utByKey.get(`${tmdbId}|${u.id}`) ?? []
      const uFav = uUts.some((ut) => ut.favorite) || lis.some((li) => li.favorite)
      if (u.id === user.id) {
        if (slByKey.has(`${tmdbId}|${u.id}`)) {
          isProtected = true
          protectionReasons.push('On your shortlist')
        }
        if (uFav) {
          isProtected = true
          protectionReasons.push('Marked as your favorite')
        }
        continue
      }
      if (slByKey.has(`${tmdbId}|${u.id}`)) {
        isProtected = true
        protectionReasons.push(`Shortlisted by ${u.display_name}`)
      }
      if (uFav) {
        isProtected = true
        protectionReasons.push(`Favorited by ${u.display_name}`)
      }
      for (const ut of uUts) {
        if (ut.rating != null && ut.rating >= 7.0) {
          isProtected = true
          protectionReasons.push(`Rated ${fmtRating(ut.rating)}/10 by ${u.display_name}`)
        } else if (ut.reaction === 'liked' || ut.reaction === 'loved') {
          isProtected = true
          protectionReasons.push(`Loved by ${u.display_name}`)
        }
      }
      const otherWatched = uUts.some((ut) => ut.watched)
      if (!otherWatched) {
        const otherRec = recByKey.get(`${tmdbId}|${u.id}`)
        if (otherRec && otherRec.score >= 0.7) {
          isProtected = true
          protectionReasons.push(`${Math.round(otherRec.score * 100)}% match for ${u.display_name}`)
        }
      }
    }

    const isIgnored = ignoredIds.has(tmdbId)
    if (effectiveWhitelist === 'only' && !isIgnored) continue
    if (effectiveWhitelist === 'hide' && isIgnored) continue

    for (const cat of matchingCategories) {
      categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1)
      categoryBytes.set(cat, (categoryBytes.get(cat) ?? 0) + sizeBytes)
    }

    if (targetCategories.size > 0) {
      const matched =
        categoriesMode === 'all'
          ? [...targetCategories].every((tc) => matchingCategories.includes(tc))
          : matchingCategories.some((cat) => targetCategories.has(cat))
      if (!matched) continue
    }

    if (isProtected) protectedCount += 1
    totalReclaimableBytes += sizeBytes

    candidateResults.push({
      tmdb_id: tmdbId,
      radarr_movie_id: radarrMovieId,
      title: titleName,
      year,
      poster_path: posterPath,
      original_language: originalLanguage,
      imdb_rating: imdbRating,
      category: matchingCategories[0]!,
      categories: matchingCategories,
      reasons: allReasons,
      size_bytes: sizeBytes,
      size_formatted: formatBytes(sizeBytes),
      has_file: hasFile,
      monitored,
      match_pct: userMatchPct,
      is_protected: isProtected,
      protection_reasons: protectionReasons,
      streaming_offers: streamingOffers,
      is_ignored: isIgnored,
      is_marked: isMarked,
      marked_by: markedNames,
    })
  }

  candidateResults.sort((a, b) => {
    if (a.is_protected !== b.is_protected) return a.is_protected ? 1 : -1
    return b.size_bytes - a.size_bytes
  })

  const summary: Record<string, { count: number; bytes: number; formatted: string }> = {}
  for (const cat of DECLUTTER_CATEGORIES) {
    const bytes = categoryBytes.get(cat) ?? 0
    summary[cat] = {
      count: categoryCounts.get(cat) ?? 0,
      bytes,
      formatted: formatBytes(bytes),
    }
  }
  summary.whitelisted = {
    count: ignoredCandidates.length,
    bytes: ignoredBytes,
    formatted: formatBytes(ignoredBytes),
  }

  return {
    radarr_configured: radarrConfigured,
    jellyfin_configured: jellyfinConfigured,
    total_candidates: candidateResults.length,
    reclaimable_bytes: totalReclaimableBytes,
    reclaimable_formatted: formatBytes(totalReclaimableBytes),
    protected_count: protectedCount,
    categories_summary: summary,
    items: candidateResults,
  }
}

export async function deleteDeclutterCandidates(
  runtime: EngineRuntime,
  tmdbIds: readonly number[],
  deleteFiles = true,
  addImportExclusion = false,
) {
  const client = radarrClientFromSettings(runtime)
  if (!client) throw new RadarrError('Radarr is not configured in Settings')

  const radarrByTmdb = new Map<number, Record<string, unknown>>()
  for (const m of await client.getAllMovies()) {
    if (typeof m.tmdbId === 'number') radarrByTmdb.set(m.tmdbId, m)
  }

  let deletedCount = 0
  let freedBytes = 0
  let failedCount = 0
  const errors: string[] = []

  for (const tmdbId of tmdbIds) {
    const rm = radarrByTmdb.get(tmdbId)
    if (!rm || typeof rm.id !== 'number') continue
    const size = typeof rm.sizeOnDisk === 'number' ? Math.trunc(rm.sizeOnDisk) : 0
    try {
      await client.deleteMovie(rm.id, { deleteFiles, addImportExclusion })
      deletedCount += 1
      freedBytes += size
      clearDeclutterMarks(runtime.db, tmdbId)
    } catch (err) {
      failedCount += 1
      errors.push(`Failed deleting TMDb ${tmdbId}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    success: true,
    deleted_count: deletedCount,
    freed_bytes: freedBytes,
    freed_formatted: formatBytes(freedBytes),
    failed_count: failedCount,
    errors,
  }
}

export async function upgradeDeclutterCandidates(
  runtime: EngineRuntime,
  tmdbIds: readonly number[],
  useConfiguredProfile = true,
) {
  const client = radarrClientFromSettings(runtime)
  if (!client) throw new RadarrError('Radarr is not configured in Settings')

  let configuredProfileId: number | null = null
  if (useConfiguredProfile) {
    const raw = getSetting(runtime.db, RADARR_QUALITY_PROFILE_SETTING)
    if (raw && /^\d+$/.test(raw)) configuredProfileId = Number.parseInt(raw, 10)
  }

  const radarrByTmdb = new Map<number, Record<string, unknown>>()
  for (const m of await client.getAllMovies()) {
    if (typeof m.tmdbId === 'number') radarrByTmdb.set(m.tmdbId, m)
  }

  const movieIdsToSearch: number[] = []
  let updatedProfileCount = 0
  let failedCount = 0
  const errors: string[] = []

  for (const tmdbId of new Set(tmdbIds)) {
    const rm = radarrByTmdb.get(tmdbId)
    if (!rm || typeof rm.id !== 'number') {
      failedCount += 1
      errors.push(`Movie TMDb ${tmdbId} not found in Radarr`)
      continue
    }
    const movieId = rm.id
    let updated = false
    let profileChanged = false
    if (!rm.monitored) {
      rm.monitored = true
      updated = true
    }
    if (configuredProfileId != null && rm.qualityProfileId !== configuredProfileId) {
      rm.qualityProfileId = configuredProfileId
      updated = true
      profileChanged = true
    }
    if (updated) {
      try {
        await client.updateMovie(movieId, rm)
        if (profileChanged) updatedProfileCount += 1
      } catch (err) {
        failedCount += 1
        errors.push(`Failed updating TMDb ${tmdbId}: ${err instanceof Error ? err.message : String(err)}`)
        continue
      }
    }
    movieIdsToSearch.push(movieId)
  }

  let upgradedCount = 0
  if (movieIdsToSearch.length > 0) {
    try {
      await client.searchMovies(movieIdsToSearch)
      upgradedCount = movieIdsToSearch.length
    } catch (err) {
      failedCount += movieIdsToSearch.length
      errors.push(`Radarr search failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return {
    success: failedCount === 0,
    upgraded_count: upgradedCount,
    updated_profile_count: updatedProfileCount,
    failed_count: failedCount,
    errors,
  }
}
