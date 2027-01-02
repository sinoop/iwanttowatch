/**
 * Feed service: user labels, seen/hidden/shortlisted sets, non-movie classification,
 * per-user cached FittedModel (no per-request refit), candidate gathering, full feed
 * builds, fast rescores, single-candidate scoring, and Ask AI.
 */

import {
  LlmError,
  REACTION_PERCENTILES,
  TmdbError,
  allowedFor,
  fitModel,
  isScriptedWebSeries,
  ratingLabel,
  ratingToReaction,
  score,
  scoreWithModel,
  tagMoods,
  type FittedModel,
  type Label,
  type MediaType,
  type ReactionKind,
  type Scored,
  type TitleRecord,
  type TmdbClient,
} from '@iwanttowatch/core'
import { and, asc, eq, gt, inArray, isNotNull, or } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import {
  aiPicks,
  favoritePeople,
  feedBuilds,
  feedback,
  libraryItems,
  outlierReviews,
  recommendations,
  scopedFeedBuilds,
  scopedFeedItems,
  shortlist,
  titles,
  userTitles,
  users,
  utcnowIso,
  type EngineDb,
  type TitleRow,
  type UserRow,
} from '../db'
import { getAvailability, watchableOffers } from './availability'
import { ensureTitles, findByTitle, rowToTitleRecord, tmdbClientFromSettings } from './catalog'
import { familyTaggedFilms, libraryOwners, refreshChildLimit } from './children'
import { providerFromSettings } from './llm'
import { discoverRecentlyAddedCandidates } from './recentlyAdded'
import { clashModelSignals, getEffectiveRatingEntries, reviewFilms, tasteSummary } from './taste'

export const MAX_CANDIDATES = 800
export const REVIEW_FILMS = 40
export const MOOD_BATCH = 60
export const RECOMMENDATION_SEEDS = 30
export const UNSEEN_PER_DISCOVER = 40
export const MAX_DISCOVER_PAGES = 10
export const MIN_VOTES_ANY_LANGUAGE = 200
export const MIN_VOTES_ONE_LANGUAGE = 20
export const DISCOVER_CACHE_MS = 24 * 3600 * 1000
export const RECOMMENDATIONS_CACHE_MS = 7 * 24 * 3600 * 1000
export const WATCHED_LABEL = 0.6
export const WATCHED_WEIGHT = 0.2
export const FAVOURITE_LABEL = 0.85
export const FAVOURITE_WEIGHT = 0.5
export const THUMB_LABELS: Readonly<Record<string, number>> = { up: 0.8, down: 0.2 }
export const THUMB_WEIGHT = 0.5
export const CONFIRMED_DISLIKE_WEIGHT = 1.5
export const SNOOZE_MS = 30 * 24 * 3600 * 1000
export const MIN_MOVIE_RUNTIME = 40
export const NON_MOVIE_KEYWORD_IDS = '9716|6078|6029|10683|1595|6075'

const STANDUP_KEYWORDS = new Set([
  'stand-up comedy',
  'stand-up special',
  'stand-up',
  'stand up comedy',
  'comedy special',
  'stand up special',
])
const CONCERT_KEYWORDS = new Set([
  'concert film',
  'concert',
  'live concert',
  'music tour',
  'stage performance',
  'live performance',
  'theatre recording',
  'stage production',
  'opera',
  'broadway',
])
const BEHIND_THE_SCENES_KEYWORDS = new Set([
  'making of',
  'behind the scenes',
  'featurette',
  'outtakes',
  'bloopers',
  'interview',
])
const SPORTS_KEYWORDS = new Set([
  'professional wrestling',
  'wrestling',
  'wwe',
  'mma',
  'ufc',
  'sports event',
])
const SHORT_KEYWORDS = new Set(['short film', 'animated short', 'short'])

export function isDocumentary(t: Pick<TitleRow, 'genres'>): boolean {
  return t.genres.some((g) => g.trim().toLowerCase() === 'documentary')
}

export function isStandup(t: Pick<TitleRow, 'keywords'>): boolean {
  return t.keywords.some((k) => STANDUP_KEYWORDS.has(k.trim().toLowerCase()))
}

export function isConcert(t: Pick<TitleRow, 'keywords'>): boolean {
  return t.keywords.some((k) => CONCERT_KEYWORDS.has(k.trim().toLowerCase()))
}

export function isBehindTheScenes(t: Pick<TitleRow, 'keywords'>): boolean {
  return t.keywords.some((k) => BEHIND_THE_SCENES_KEYWORDS.has(k.trim().toLowerCase()))
}

export function isSports(t: Pick<TitleRow, 'keywords'>): boolean {
  return t.keywords.some((k) => SPORTS_KEYWORDS.has(k.trim().toLowerCase()))
}

export function isShort(t: Pick<TitleRow, 'runtime' | 'keywords'>): boolean {
  if (t.runtime !== null && t.runtime < MIN_MOVIE_RUNTIME) return true
  return t.keywords.some((k) => SHORT_KEYWORDS.has(k.trim().toLowerCase()))
}

export function isNonMovie(t: Pick<TitleRow, 'genres' | 'keywords' | 'runtime'>): boolean {
  return (
    isDocumentary(t) ||
    isStandup(t) ||
    isConcert(t) ||
    isBehindTheScenes(t) ||
    isSports(t) ||
    isShort(t)
  )
}

export function userLabels(db: EngineDb, userId: number): Label[] {
  const effective = getEffectiveRatingEntries(db, userId)
  const confirmedOutliers = new Set(
    db
      .select({ tmdb_id: outlierReviews.tmdb_id })
      .from(outlierReviews)
      .where(eq(outlierReviews.user_id, userId))
      .all()
      .map((r) => r.tmdb_id),
  )

  const ratingsSet = new Set<number>()
  const labels: Label[] = []
  for (const row of effective) {
    ratingsSet.add(row.tmdb_id)
    const rx = (row.reaction ?? (row.rating !== null ? ratingToReaction(row.rating) : null)) as
      | ReactionKind
      | null
    if (rx && rx in REACTION_PERCENTILES) {
      const weight = rx === 'disliked' && confirmedOutliers.has(row.tmdb_id) ? CONFIRMED_DISLIKE_WEIGHT : 1.0
      labels.push({ tmdb_id: row.tmdb_id, value: REACTION_PERCENTILES[rx], weight, explicit: true })
    }
  }

  const watchedRows = db
    .select({ tmdb_id: userTitles.tmdb_id, favorite: userTitles.favorite })
    .from(userTitles)
    .where(and(eq(userTitles.user_id, userId), eq(userTitles.watched, true)))
    .all()
  const watchedFav = new Map<number, boolean>()
  for (const r of watchedRows) {
    watchedFav.set(r.tmdb_id, Boolean(watchedFav.get(r.tmdb_id) || r.favorite))
  }
  for (const [tmdbId, fav] of watchedFav.entries()) {
    if (!ratingsSet.has(tmdbId)) {
      labels.push(
        fav
          ? { tmdb_id: tmdbId, value: FAVOURITE_LABEL, weight: FAVOURITE_WEIGHT, explicit: false }
          : { tmdb_id: tmdbId, value: WATCHED_LABEL, weight: WATCHED_WEIGHT, explicit: false },
      )
    }
  }

  const known = new Set(labels.map((l) => l.tmdb_id))
  const thumbRows = db
    .select({ tmdb_id: feedback.tmdb_id, kind: feedback.kind })
    .from(feedback)
    .where(and(eq(feedback.user_id, userId), inArray(feedback.kind, ['up', 'down'])))
    .all()
  for (const r of thumbRows) {
    if (!known.has(r.tmdb_id)) {
      labels.push({
        tmdb_id: r.tmdb_id,
        value: THUMB_LABELS[r.kind]!,
        weight: THUMB_WEIGHT,
        explicit: false,
      })
      known.add(r.tmdb_id)
    }
  }

  const user = db.select().from(users).where(eq(users.id, userId)).get()
  if (user?.is_child) {
    for (const id of [...familyTaggedFilms(db)].sort((a, b) => a - b)) {
      if (!known.has(id)) {
        labels.push({ tmdb_id: id, value: FAVOURITE_LABEL, weight: FAVOURITE_WEIGHT, explicit: false })
        known.add(id)
      }
    }
  }
  return labels
}

export function seenIds(db: EngineDb, userId: number): Set<number> {
  const rows = db
    .select({ tmdb_id: userTitles.tmdb_id })
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, userId),
        or(eq(userTitles.watched, true), isNotNull(userTitles.rating)),
      ),
    )
    .all()
  return new Set(rows.map((r) => r.tmdb_id))
}

export function shortlistedIds(db: EngineDb, userId: number): number[] {
  return db
    .select({ tmdb_id: shortlist.tmdb_id })
    .from(shortlist)
    .where(eq(shortlist.user_id, userId))
    .orderBy(asc(shortlist.added_at))
    .all()
    .map((r) => r.tmdb_id)
}

export function hiddenIds(db: EngineDb, userId: number): Set<number> {
  const now = utcnowIso()
  const rows = db
    .select({ tmdb_id: feedback.tmdb_id })
    .from(feedback)
    .where(
      and(
        eq(feedback.user_id, userId),
        or(
          inArray(feedback.kind, ['down', 'dismissed']),
          and(eq(feedback.kind, 'snoozed'), gt(feedback.until, now)),
        ),
      ),
    )
    .all()
  return new Set(rows.map((r) => r.tmdb_id))
}

function favoritePersonIds(db: EngineDb, userId: number): number[] {
  return db
    .select({ person_id: favoritePeople.person_id })
    .from(favoritePeople)
    .where(eq(favoritePeople.user_id, userId))
    .all()
    .map((r) => r.person_id)
}

function aiLabelsMap(db: EngineDb, userId: number): Map<number, number> {
  const rows = db
    .select({ tmdb_id: aiPicks.tmdb_id, rating: aiPicks.rating })
    .from(aiPicks)
    .where(and(eq(aiPicks.user_id, userId), isNotNull(aiPicks.rating)))
    .all()
  return new Map(rows.map((r) => [r.tmdb_id, ratingLabel(r.rating!)]))
}

function loadTitlesMap(
  db: EngineDb,
  ids: readonly number[],
  mediaType: MediaType = 'movie',
): Map<number, TitleRecord> {
  const unique = [...new Set(ids)]
  const out = new Map<number, TitleRecord>()
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500)
    for (const row of db
      .select()
      .from(titles)
      .where(and(eq(titles.media_type, mediaType), inArray(titles.tmdb_id, chunk)))
      .all()) {
      out.set(row.tmdb_id, rowToTitleRecord(row))
    }
  }
  return out
}

// Per-user fitted model cache (invalidated whenever labels/ratings change)
interface CachedUserModel {
  signature: string
  titles: Map<number, TitleRecord>
  poolIds: number[]
  model: FittedModel
}

const modelCache = new Map<number, CachedUserModel>()
const singleScoreCache = new Map<string, number>()

export function invalidateUserScoreCache(userId: number): void {
  modelCache.delete(userId)
  const prefix = `${userId}:`
  for (const key of singleScoreCache.keys()) {
    if (key.startsWith(prefix)) singleScoreCache.delete(key)
  }
}

export function getCachedSingleScore(
  userId: number,
  tmdbId: number,
  mediaType: MediaType = 'movie',
): number | undefined {
  return singleScoreCache.get(`${userId}:${mediaType}:${tmdbId}`)
}

export function scoreCandidateFilms(
  db: EngineDb,
  user: UserRow,
  targetIds: readonly number[],
  mediaType: MediaType = 'movie',
): Map<number, Scored> {
  const uniqueTargets = [...new Set(targetIds)]
  if (uniqueTargets.length === 0) return new Map()

  const labels = userLabels(db, user.id)
  const recIds =
    mediaType === 'movie'
      ? db
          .select({ tmdb_id: recommendations.tmdb_id })
          .from(recommendations)
          .where(and(eq(recommendations.user_id, user.id), eq(recommendations.media_type, 'movie')))
          .all()
          .map((r) => r.tmdb_id)
      : []

  const poolCandidates = [...new Set([...recIds, ...uniqueTargets])]
  const { dampenedOutliers, featureAdjustments, ratedTags } = clashModelSignals(db, user.id)
  const labelSig = `${labels.length}:${labels.map((l) => `${l.tmdb_id}=${l.value}:${l.weight}`).join(',')}|d=${[...dampenedOutliers].sort().join(',')}`

  // Reuse cached fitted model for movie scoring if all targets are already in the pool
  const cached = mediaType === 'movie' ? modelCache.get(user.id) : undefined
  const allInCachedPool =
    cached !== undefined &&
    cached.signature === labelSig &&
    uniqueTargets.every((id) => cached.model.vectors.rows.has(id))

  let model: FittedModel
  let titleMap: Map<number, TitleRecord>
  let candidates: number[]

  if (allInCachedPool && cached) {
    model = cached.model
    titleMap = cached.titles
    candidates = cached.poolIds
  } else {
    const labelIds = labels.map((l) => l.tmdb_id)
    const loaded = loadTitlesMap(db, [...new Set([...labelIds, ...(mediaType === 'movie' ? poolCandidates : [])])], 'movie')
    if (mediaType === 'tv') {
      const tvRows = loadTitlesMap(db, uniqueTargets, 'tv')
      // Avoid overwriting a rated movie if a TV show shares the same numeric tmdb_id
      const labelSet = new Set(labelIds)
      for (const [id, row] of tvRows.entries()) {
        if (!labelSet.has(id)) loaded.set(id, row)
      }
    }
    const scorableTargets =
      mediaType === 'tv'
        ? uniqueTargets.filter((id) => loaded.get(id)?.media_type === 'tv')
        : poolCandidates
    const fitted = fitModel(loaded, labels, scorableTargets, dampenedOutliers)
    model = fitted.model
    titleMap = fitted.titles
    candidates = fitted.candidates
    if (mediaType === 'movie') {
      modelCache.set(user.id, { signature: labelSig, titles: titleMap, poolIds: candidates, model })
    }
  }

  const scored = scoreWithModel(titleMap, model, candidates, {
    birthYear: user.birth_year,
    ai: mediaType === 'movie' ? aiLabelsMap(db, user.id) : undefined,
    child: user.is_child,
    familyPicks: user.is_child ? familyTaggedFilms(db) : undefined,
    favoritePeople: favoritePersonIds(db, user.id),
    onlyCandidates: uniqueTargets,
    featureAdjustments,
    ratedTags,
  })
  const out = new Map<number, Scored>()
  for (const item of scored) {
    out.set(item.tmdb_id, item)
    singleScoreCache.set(`${user.id}:${mediaType}:${item.tmdb_id}`, item.score)
  }
  return out
}

async function discoverCandidates(
  tmdb: TmdbClient,
  seen: ReadonlySet<number>,
  params: Record<string, string | number>,
): Promise<number[]> {
  const collected: number[] = []
  const seenLocal = new Set<number>()
  for (let page = 1; page <= MAX_DISCOVER_PAGES; page++) {
    let data: { results?: { id?: number }[]; total_pages?: number }
    try {
      data = await tmdb.get<{ results?: { id?: number }[]; total_pages?: number }>(
        '/discover/movie',
        { ...params, page, include_adult: 'false' },
        DISCOVER_CACHE_MS,
      )
    } catch (err) {
      if (err instanceof TmdbError) break
      throw err
    }
    const results = data.results ?? []
    for (const item of results) {
      const id = Number(item.id)
      if (!Number.isFinite(id) || seen.has(id) || seenLocal.has(id)) continue
      seenLocal.add(id)
      collected.push(id)
    }
    if (collected.length >= UNSEEN_PER_DISCOVER || page >= (data.total_pages ?? 1)) break
  }
  return collected
}

export async function gatherCandidates(
  db: EngineDb,
  tmdb: TmdbClient,
  user: UserRow,
): Promise<number[]> {
  const seen = seenIds(db, user.id)
  const hidden = hiddenIds(db, user.id)
  const skip = new Set<number>([...seen, ...hidden])
  const pool = new Set<number>()

  // 1. Shortlisted titles always stay in the pool
  for (const id of shortlistedIds(db, user.id)) {
    if (!seen.has(id)) pool.add(id)
  }

  // 2. Unwatched Jellyfin library items
  const owners = libraryOwners(db, user)
  if (owners.length > 0) {
    const libRows = db
      .select({ tmdb_id: libraryItems.tmdb_id })
      .from(libraryItems)
      .where(and(inArray(libraryItems.user_id, owners), isNotNull(libraryItems.tmdb_id)))
      .all()
    for (const r of libRows) {
      if (r.tmdb_id !== null && !skip.has(r.tmdb_id)) pool.add(r.tmdb_id)
    }
  }

  // 3. TMDb Discover per language (on subscriptions when set, and overall)
  const langs = user.languages.length > 0 ? user.languages : ['']
  const providerPipe = user.subscriptions.join('|')
  for (const lang of langs) {
    const baseParams: Record<string, string | number> = {
      sort_by: 'vote_average.desc',
      'vote_count.gte': lang ? MIN_VOTES_ONE_LANGUAGE : MIN_VOTES_ANY_LANGUAGE,
      without_genres: '99',
      without_keywords: NON_MOVIE_KEYWORD_IDS,
    }
    if (lang) baseParams.with_original_language = lang
    if (providerPipe) {
      const streamIds = await discoverCandidates(tmdb, skip, {
        ...baseParams,
        watch_region: user.region,
        with_watch_providers: providerPipe,
      })
      for (const id of streamIds) pool.add(id)
    }
    const generalIds = await discoverCandidates(tmdb, skip, baseParams)
    for (const id of generalIds) pool.add(id)
  }

  // 4. TMDb recommendations seeded by user's top-rated films
  const topRated = getEffectiveRatingEntries(db, user.id)
    .filter((r) => (r.rating ?? 0) >= 7.0)
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
    .slice(0, RECOMMENDATION_SEEDS)
  for (const entry of topRated) {
    if (pool.size >= MAX_CANDIDATES) break
    try {
      const data = await tmdb.get<{ results?: { id?: number }[] }>(
        `/movie/${entry.tmdb_id}/recommendations`,
        undefined,
        RECOMMENDATIONS_CACHE_MS,
      )
      for (const item of data.results ?? []) {
        const id = Number(item.id)
        if (Number.isFinite(id) && !skip.has(id)) pool.add(id)
      }
    } catch (err) {
      if (!(err instanceof TmdbError)) throw err
    }
  }

  return [...pool].slice(0, MAX_CANDIDATES)
}

function setFeedStatus(
  db: EngineDb,
  userId: number,
  status: 'queued' | 'building' | 'ready' | 'failed',
  step: string | null = null,
  error: string | null = null,
  builtAt: string | null = null,
): void {
  const existing = db.select().from(feedBuilds).where(eq(feedBuilds.user_id, userId)).get()
  const finalBuiltAt = builtAt ?? existing?.built_at ?? null
  db.insert(feedBuilds)
    .values({ user_id: userId, status, step, error, built_at: finalBuiltAt })
    .onConflictDoUpdate({
      target: feedBuilds.user_id,
      set: { status, step, error, built_at: finalBuiltAt },
    })
    .run()
}

export function rescoreFeed(db: EngineDb, userId: number): Scored[] {
  const user = db.select().from(users).where(eq(users.id, userId)).get()
  if (!user) return []
  invalidateUserScoreCache(userId)

  const seen = seenIds(db, userId)
  const hidden = hiddenIds(db, userId)
  const existingRecs = db
    .select({ tmdb_id: recommendations.tmdb_id })
    .from(recommendations)
    .where(eq(recommendations.user_id, userId))
    .all()
    .map((r) => r.tmdb_id)
  const saved = shortlistedIds(db, userId)
  const candidateIds = [...new Set([...existingRecs, ...saved])].filter(
    (id) => !seen.has(id) && (!hidden.has(id) || saved.includes(id)),
  )
  if (candidateIds.length === 0) {
    db.delete(recommendations).where(eq(recommendations.user_id, userId)).run()
    return []
  }

  const labels = userLabels(db, userId)
  const allIds = [...new Set([...labels.map((l) => l.tmdb_id), ...candidateIds])]
  const titleMap = loadTitlesMap(db, allIds)
  const filtered = candidateIds.filter((id) => {
    const t = titleMap.get(id)
    if (!t) return false
    if (isNonMovie({ genres: t.genres, keywords: t.keywords, runtime: t.runtime ?? null })) return false
    return allowedFor(t, user.region, user.allowed_certificates)
  })

  const { dampenedOutliers, featureAdjustments, ratedTags } = clashModelSignals(db, userId)
  const scored = score(titleMap, labels, filtered, {
    birthYear: user.birth_year,
    ai: aiLabelsMap(db, userId),
    child: user.is_child,
    familyPicks: user.is_child ? familyTaggedFilms(db) : undefined,
    favoritePeople: favoritePersonIds(db, userId),
    dampenedOutliers,
    featureAdjustments,
    ratedTags,
  })

  db.transaction((tx) => {
    tx.delete(recommendations).where(eq(recommendations.user_id, userId)).run()
    scored.forEach((s, rank) => {
      tx.insert(recommendations)
        .values({
          user_id: userId,
          tmdb_id: s.tmdb_id,
          score: s.score,
          rank,
          reasons: s.reasons,
        })
        .run()
    })
  })
  return scored
}

export async function buildFeed(runtime: EngineRuntime, userId: number): Promise<Scored[]> {
  const { db } = runtime
  const user = db.select().from(users).where(eq(users.id, userId)).get()
  if (!user) return []
  const tmdb = tmdbClientFromSettings(runtime)
  if (!tmdb) {
    setFeedStatus(db, userId, 'failed', null, 'Add a TMDb API key in Settings')
    return []
  }

  setFeedStatus(db, userId, 'building', 'Finding candidates')
  try {
    if (user.is_child) {
      await refreshChildLimit(db, user, tmdb)
    }
    const refreshedUser = db.select().from(users).where(eq(users.id, userId)).get()!
    const rawIds = await gatherCandidates(db, tmdb, refreshedUser)

    setFeedStatus(db, userId, 'building', 'Fetching film details')
    const ensured = await ensureTitles(db, tmdb, rawIds)

    setFeedStatus(db, userId, 'building', 'Checking streaming availability')
    const validIds = [...ensured.keys()]
    const availMap = await getAvailability(db, tmdb, validIds, refreshedUser.region)

    // Keep candidates watchable on Jellyfin or user's streaming services, plus shortlisted items
    const owners = libraryOwners(db, refreshedUser)
    const libSet = new Set(
      owners.length > 0
        ? db
            .select({ tmdb_id: libraryItems.tmdb_id })
            .from(libraryItems)
            .where(and(inArray(libraryItems.user_id, owners), isNotNull(libraryItems.tmdb_id)))
            .all()
            .map((r) => r.tmdb_id!)
        : [],
    )
    const savedSet = new Set(shortlistedIds(db, userId))

    const watchableIds = validIds.filter((id) => {
      if (savedSet.has(id) || libSet.has(id)) return true
      const av = availMap.get(id)
      if (!av) return false
      return watchableOffers(av.offers, refreshedUser.subscriptions).length > 0
    })
    const poolIds = watchableIds.length > 0 ? watchableIds : validIds

    setFeedStatus(db, userId, 'building', 'Scoring recommendations')
    const labels = userLabels(db, userId)
    const titleMap = loadTitlesMap(db, [...labels.map((l) => l.tmdb_id), ...poolIds])
    const filtered = poolIds.filter((id) => {
      const t = titleMap.get(id)
      if (!t) return false
      if (isNonMovie({ genres: t.genres, keywords: t.keywords, runtime: t.runtime ?? null })) {
        return false
      }
      return allowedFor(t, refreshedUser.region, refreshedUser.allowed_certificates)
    })

    const { dampenedOutliers, featureAdjustments, ratedTags } = clashModelSignals(db, userId)
    let scored = score(titleMap, labels, filtered, {
      birthYear: refreshedUser.birth_year,
      ai: aiLabelsMap(db, userId),
      child: refreshedUser.is_child,
      familyPicks: refreshedUser.is_child ? familyTaggedFilms(db) : undefined,
      favoritePeople: favoritePersonIds(db, userId),
      dampenedOutliers,
      featureAdjustments,
      ratedTags,
    })

    // Optional LLM review on top candidates (skipped for children or when disabled)
    if (!refreshedUser.is_child) {
      const llm = providerFromSettings(runtime, 'suggestions', userId)
      if (llm && scored.length > 0) {
        try {
          setFeedStatus(db, userId, 'building', 'Asking AI to review top picks')
          const topRows = scored
            .slice(0, REVIEW_FILMS)
            .map((s) => ensured.get(s.tmdb_id))
            .filter((t): t is TitleRow => Boolean(t))
          const review = await reviewFilms(db, userId, llm, topRows)
          if (review) {
            db.delete(aiPicks).where(eq(aiPicks.user_id, userId)).run()
            for (const [tmdbId, rev] of review.ratings.entries()) {
              db.insert(aiPicks)
                .values({ user_id: userId, tmdb_id: tmdbId, why: rev.why, rating: rev.rating, added: false })
                .onConflictDoUpdate({
                  target: [aiPicks.user_id, aiPicks.media_type, aiPicks.tmdb_id],
                  set: { why: rev.why, rating: rev.rating, added: false },
                })
                .run()
              if (rev.moods !== null) {
                db.update(titles).set({ ai_moods: rev.moods }).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdbId))).run()
              }
            }
            for (const add of review.additions) {
              const matched = await findByTitle(tmdb, add.title, add.year)
              if (matched.tmdbId && !seenIds(db, userId).has(matched.tmdbId)) {
                await ensureTitles(db, tmdb, [matched.tmdbId])
                db.insert(aiPicks)
                  .values({
                    user_id: userId,
                    tmdb_id: matched.tmdbId,
                    why: add.why,
                    rating: add.rating,
                    added: true,
                  })
                  .onConflictDoUpdate({
                    target: [aiPicks.user_id, aiPicks.media_type, aiPicks.tmdb_id],
                    set: { why: add.why, rating: add.rating, added: true },
                  })
                  .run()
              }
            }
            // Re-score with fresh AI predictions blended in
            scored = score(titleMap, labels, filtered, {
              birthYear: refreshedUser.birth_year,
              ai: aiLabelsMap(db, userId),
              child: false,
              favoritePeople: favoritePersonIds(db, userId),
              dampenedOutliers,
              featureAdjustments,
              ratedTags,
            })
          }
        } catch {
          // keep recommender-only scores on LLM error
        }
      }

      // Optional mood tagging for untagged top films
      const moodsLlm = providerFromSettings(runtime, 'moods', userId)
      if (moodsLlm && scored.length > 0) {
        try {
          const untagged = scored
            .slice(0, MOOD_BATCH)
            .map((s) => ensured.get(s.tmdb_id))
            .filter((t): t is TitleRow => Boolean(t && t.ai_moods === null))
            .map(rowToTitleRecord)
          if (untagged.length > 0) {
            const tagged = await tagMoods(moodsLlm, untagged)
            for (const [tmdbId, m] of tagged.entries()) {
              db.update(titles).set({ ai_moods: m }).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdbId))).run()
            }
          }
        } catch {
          // non-fatal
        }
      }
    }

    invalidateUserScoreCache(userId)
    db.transaction((tx) => {
      tx.delete(recommendations).where(eq(recommendations.user_id, userId)).run()
      scored.forEach((s, rank) => {
        tx.insert(recommendations)
          .values({
            user_id: userId,
            tmdb_id: s.tmdb_id,
            score: s.score,
            rank,
            reasons: s.reasons,
          })
          .run()
      })
    })
    setFeedStatus(db, userId, 'ready', null, null, utcnowIso())
    return scored
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setFeedStatus(db, userId, 'failed', null, msg)
    throw err
  }
}

export type ScopedFeedScope =
  | 'theatrical'
  | 'recently_added'
  | 'series'
  | 'documentaries'
  | 'standup'
  | 'concerts'

const EXCLUDED_TV_GENRE_IDS = '10763,10764,10766,10767' // News, Reality, Soap, Talk

async function discoverTvCandidates(
  tmdb: TmdbClient,
  seenTv: ReadonlySet<number>,
  params: Record<string, string | number>,
  maxPages = 3,
): Promise<number[]> {
  const collected: number[] = []
  const seenLocal = new Set<number>()
  for (let page = 1; page <= maxPages; page++) {
    let data: { results?: { id?: number }[]; total_pages?: number }
    try {
      data = await tmdb.get<{ results?: { id?: number }[]; total_pages?: number }>(
        '/discover/tv',
        { ...params, page, include_adult: 'false' },
        DISCOVER_CACHE_MS,
      )
    } catch (err) {
      if (err instanceof TmdbError) break
      throw err
    }
    for (const item of data.results ?? []) {
      const id = Number(item.id)
      if (!Number.isFinite(id) || seenTv.has(id) || seenLocal.has(id)) continue
      seenLocal.add(id)
      collected.push(id)
    }
    if (collected.length >= UNSEEN_PER_DISCOVER || page >= (data.total_pages ?? 1)) break
  }
  return collected
}

export const SCOPED_FEED_STALE_MS = 12 * 3600 * 1000

export function isScopedFeedStale(db: EngineDb, userId: number, scope: ScopedFeedScope): boolean {
  const build = db
    .select({ built_at: scopedFeedBuilds.built_at })
    .from(scopedFeedBuilds)
    .where(and(eq(scopedFeedBuilds.user_id, userId), eq(scopedFeedBuilds.scope, scope)))
    .get()
  if (!build?.built_at) return true
  const ms = Date.parse(build.built_at)
  if (Number.isNaN(ms)) return true
  return Date.now() - ms >= SCOPED_FEED_STALE_MS
}

export function clearScopedFeed(db: EngineDb, scope: ScopedFeedScope, userId?: number): void {
  if (userId !== undefined) {
    db.delete(scopedFeedItems)
      .where(and(eq(scopedFeedItems.user_id, userId), eq(scopedFeedItems.scope, scope)))
      .run()
    db.delete(scopedFeedBuilds)
      .where(and(eq(scopedFeedBuilds.user_id, userId), eq(scopedFeedBuilds.scope, scope)))
      .run()
  } else {
    db.delete(scopedFeedItems).where(eq(scopedFeedItems.scope, scope)).run()
    db.delete(scopedFeedBuilds).where(eq(scopedFeedBuilds.scope, scope)).run()
  }
}

export async function buildScopedFeed(
  runtime: EngineRuntime,
  user: UserRow,
  scope: ScopedFeedScope,
): Promise<Scored[]> {
  const { db } = runtime
  const tmdb = tmdbClientFromSettings(runtime)
  if (!tmdb) return []

  db.insert(scopedFeedBuilds)
    .values({ user_id: user.id, scope, status: 'building', step: 'Discovering titles', error: null, built_at: null })
    .onConflictDoUpdate({
      target: [scopedFeedBuilds.user_id, scopedFeedBuilds.scope],
      set: { status: 'building', step: 'Discovering titles', error: null },
    })
    .run()

  try {
    const seenMovie = new Set(
      db
        .select({ tmdb_id: userTitles.tmdb_id })
        .from(userTitles)
        .where(
          and(
            eq(userTitles.user_id, user.id),
            eq(userTitles.media_type, 'movie'),
            or(eq(userTitles.watched, true), isNotNull(userTitles.rating)),
          ),
        )
        .all()
        .map((r) => r.tmdb_id),
    )
    const seenTv = new Set(
      db
        .select({ tmdb_id: userTitles.tmdb_id })
        .from(userTitles)
        .where(
          and(
            eq(userTitles.user_id, user.id),
            eq(userTitles.media_type, 'tv'),
            or(eq(userTitles.watched, true), isNotNull(userTitles.rating)),
          ),
        )
        .all()
        .map((r) => r.tmdb_id),
    )
    const movieIds = new Set<number>()
    const tvIds = new Set<number>()

    if (scope === 'theatrical') {
      const data = await tmdb.get<{ results?: { id?: number }[] }>(
        '/movie/now_playing',
        { region: user.region, page: 1 },
        DISCOVER_CACHE_MS,
      )
      for (const item of data.results ?? []) {
        const id = Number(item.id)
        if (Number.isFinite(id) && !seenMovie.has(id)) movieIds.add(id)
      }
    } else if (scope === 'recently_added') {
      const discovered = await discoverRecentlyAddedCandidates(
        runtime,
        tmdb,
        user,
        seenMovie,
        seenTv,
      )
      for (const id of discovered.movieIds) movieIds.add(id)
      for (const id of discovered.tvIds) tvIds.add(id)
    } else if (scope === 'series') {
      // 1. Shortlisted TV series stay in the series pool
      for (const row of db
        .select({ tmdb_id: shortlist.tmdb_id })
        .from(shortlist)
        .where(and(eq(shortlist.user_id, user.id), eq(shortlist.media_type, 'tv')))
        .all()) {
        if (!seenTv.has(row.tmdb_id)) tvIds.add(row.tmdb_id)
      }

      // 2. Unwatched Jellyfin library TV series
      const owners = libraryOwners(db, user)
      if (owners.length > 0) {
        const libRows = db
          .select({ tmdb_id: libraryItems.tmdb_id })
          .from(libraryItems)
          .where(
            and(
              inArray(libraryItems.user_id, owners),
              eq(libraryItems.media_type, 'tv'),
              isNotNull(libraryItems.tmdb_id),
            ),
          )
          .all()
        for (const r of libRows) {
          if (r.tmdb_id !== null && !seenTv.has(r.tmdb_id)) tvIds.add(r.tmdb_id)
        }
      }

      // 3. Per-language TMDb TV discovery with low-vote & provider fallbacks for regional series
      const MIN_SERIES_PER_LANGUAGE = 10
      const langs = user.languages.length > 0 ? user.languages : ['en']
      const providersParam =
        user.subscriptions.length > 0 ? user.subscriptions.join('|') : undefined
      for (const lang of langs) {
        const langIds = new Set<number>()
        const baseParams: Record<string, string | number> = {
          with_original_language: lang,
          without_genres: `${EXCLUDED_TV_GENRE_IDS},99`,
          'vote_count.gte': MIN_VOTES_ONE_LANGUAGE,
          sort_by: 'vote_average.desc',
        }
        const providerParams: Record<string, string | number> = providersParam
          ? {
              ...baseParams,
              watch_region: user.region,
              with_watch_providers: providersParam,
              with_watch_monetization_types: 'flatrate|free|ads',
            }
          : { ...baseParams, watch_region: user.region }

        for (const id of await discoverTvCandidates(tmdb, seenTv, providerParams, 2)) {
          langIds.add(id)
        }

        // Regional web series (e.g. Malayalam) rarely reach 20 votes on TMDb; relax threshold
        // and sort by popularity when the high-vote query yields too few series.
        if (langIds.size < MIN_SERIES_PER_LANGUAGE) {
          const relaxedParams: Record<string, string | number> = {
            ...providerParams,
            'vote_count.gte': 1,
            sort_by: 'popularity.desc',
          }
          for (const id of await discoverTvCandidates(tmdb, seenTv, relaxedParams, 2)) {
            langIds.add(id)
          }
        }

        // Also include general popular scripted series in this language when regional
        // US/local provider metadata on TMDb is sparse (mirrors movie gatherCandidates).
        if (providersParam && langIds.size < MIN_SERIES_PER_LANGUAGE) {
          const generalParams: Record<string, string | number> = {
            with_original_language: lang,
            without_genres: `${EXCLUDED_TV_GENRE_IDS},99`,
            'vote_count.gte': 1,
            sort_by: 'popularity.desc',
          }
          for (const id of await discoverTvCandidates(tmdb, seenTv, generalParams, 1)) {
            langIds.add(id)
          }
        }

        for (const id of langIds) tvIds.add(id)
      }
      // Also pull popular scripted series across subscriptions in region
      const popParams: Record<string, string | number> = {
        watch_region: user.region,
        without_genres: `${EXCLUDED_TV_GENRE_IDS},99`,
        'vote_count.gte': 50,
        sort_by: 'popularity.desc',
      }
      if (providersParam) {
        popParams.with_watch_providers = providersParam
        popParams.with_watch_monetization_types = 'flatrate|free|ads'
      }
      for (const id of await discoverTvCandidates(tmdb, seenTv, popParams, 2)) {
        tvIds.add(id)
      }
    } else if (scope === 'documentaries') {
      const providersParam =
        user.subscriptions.length > 0 ? user.subscriptions.join('|') : undefined
      const movieParams: Record<string, string | number> = {
        watch_region: user.region,
        with_genres: '99',
        'vote_count.gte': MIN_VOTES_ONE_LANGUAGE,
        sort_by: 'vote_average.desc',
      }
      if (providersParam) {
        movieParams.with_watch_providers = providersParam
        movieParams.with_watch_monetization_types = 'flatrate|free|ads'
      }
      for (const id of await discoverCandidates(tmdb, seenMovie, movieParams)) {
        movieIds.add(id)
        if (movieIds.size >= 40) break
      }
      const tvParams: Record<string, string | number> = {
        watch_region: user.region,
        with_genres: '99',
        without_genres: EXCLUDED_TV_GENRE_IDS,
        'vote_count.gte': MIN_VOTES_ONE_LANGUAGE,
        sort_by: 'vote_average.desc',
      }
      if (providersParam) {
        tvParams.with_watch_providers = providersParam
        tvParams.with_watch_monetization_types = 'flatrate|free|ads'
      }
      for (const id of await discoverTvCandidates(tmdb, seenTv, tvParams, 2)) {
        tvIds.add(id)
      }
    } else if (scope === 'standup' || scope === 'concerts') {
      const providersParam =
        user.subscriptions.length > 0 ? user.subscriptions.join('|') : undefined
      const params: Record<string, string | number> = {
        watch_region: user.region,
        with_keywords: scope === 'standup' ? '9716' : '6029|1595',
        'vote_count.gte': 10,
        sort_by: 'vote_average.desc',
      }
      if (providersParam) {
        params.with_watch_providers = providersParam
        params.with_watch_monetization_types = 'flatrate|free|ads'
      }
      for (const id of await discoverCandidates(tmdb, seenMovie, params)) {
        movieIds.add(id)
        if (movieIds.size >= 40) break
      }
    }

    const ensuredMovies =
      movieIds.size > 0 ? await ensureTitles(db, tmdb, [...movieIds], 'movie') : new Map<number, TitleRow>()
    const ensuredTv =
      tvIds.size > 0 ? await ensureTitles(db, tmdb, [...tvIds], 'tv') : new Map<number, TitleRow>()

    // Filter TV titles to scripted web series / docuseries and apply child certificate limits
    const validMovieIds = [...ensuredMovies.values()]
      .filter((t) => allowedFor(rowToTitleRecord(t), user.region, user.allowed_certificates))
      .map((t) => t.tmdb_id)
    const validTvIds = [...ensuredTv.values()]
      .filter((t) => {
        if (!isScriptedWebSeries(t)) return false
        if (scope === 'series' && isDocumentary(t)) return false
        return allowedFor(rowToTitleRecord(t), user.region, user.allowed_certificates)
      })
      .map((t) => t.tmdb_id)

    if (validMovieIds.length > 0) {
      await getAvailability(db, tmdb, validMovieIds, user.region, 'movie')
    }
    if (validTvIds.length > 0) {
      await getAvailability(db, tmdb, validTvIds, user.region, 'tv')
    }

    const scoredMovies =
      validMovieIds.length > 0 ? scoreCandidateFilms(db, user, validMovieIds, 'movie') : new Map<number, Scored>()
    const scoredTv =
      validTvIds.length > 0 ? scoreCandidateFilms(db, user, validTvIds, 'tv') : new Map<number, Scored>()

    const combined: Array<{ media_type: MediaType; item: Scored }> = [
      ...[...scoredMovies.values()].map((item) => ({ media_type: 'movie' as const, item })),
      ...[...scoredTv.values()].map((item) => ({ media_type: 'tv' as const, item })),
    ].sort((a, b) => b.item.score - a.item.score)

    db.transaction((tx) => {
      tx.delete(scopedFeedItems)
        .where(and(eq(scopedFeedItems.user_id, user.id), eq(scopedFeedItems.scope, scope)))
        .run()
      combined.forEach(({ media_type, item }, rank) => {
        tx.insert(scopedFeedItems)
          .values({
            user_id: user.id,
            scope,
            media_type,
            tmdb_id: item.tmdb_id,
            score: item.score,
            rank,
            reasons: item.reasons,
          })
          .run()
      })
    })
    db.insert(scopedFeedBuilds)
      .values({ user_id: user.id, scope, status: 'ready', step: null, error: null, built_at: utcnowIso() })
      .onConflictDoUpdate({
        target: [scopedFeedBuilds.user_id, scopedFeedBuilds.scope],
        set: { status: 'ready', step: null, error: null, built_at: utcnowIso() },
      })
      .run()
    return combined.map((c) => c.item)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    db.insert(scopedFeedBuilds)
      .values({ user_id: user.id, scope, status: 'failed', step: null, error: msg, built_at: null })
      .onConflictDoUpdate({
        target: [scopedFeedBuilds.user_id, scopedFeedBuilds.scope],
        set: { status: 'failed', step: null, error: msg },
      })
      .run()
    return []
  }
}

const ASK_SYSTEM = `You are a helpful movie curator picking films from the user's available discovery feed that best match their request.
Answer with ONLY JSON, no markdown:
{"picks": [{"n": 1, "why": "One short sentence on how it fits their request."}]}`

export async function askFeed(
  runtime: EngineRuntime,
  user: UserRow,
  requestText: string,
): Promise<{ tmdb_id: number; why: string }[]> {
  const llm = providerFromSettings(runtime, 'ask', user.id)
  if (!llm) throw new LlmError('Configure an AI provider in Settings first')
  const recs = runtime.db
    .select()
    .from(recommendations)
    .where(eq(recommendations.user_id, user.id))
    .orderBy(asc(recommendations.rank))
    .limit(60)
    .all()
  if (recs.length === 0) return []
  const tMap = loadTitlesMap(
    runtime.db,
    recs.map((r) => r.tmdb_id),
  )
  const films = recs
    .map((r) => tMap.get(r.tmdb_id))
    .filter((t): t is TitleRecord => Boolean(t))

  const lines = [
    tasteSummary(runtime.db, user.id),
    '',
    `Request: ${requestText.trim()}`,
    '',
    'Available films:',
    ...films.map(
      (t, i) =>
        `${i + 1}. ${t.title} (${t.year ?? '?'}, ${t.original_language}, ${t.genres.join('/')}) — ${t.overview.slice(0, 140)}`,
    ),
  ]
  const reply = await llm.generate(ASK_SYSTEM, lines.join('\n'), { jsonReply: true })
  const start = reply.indexOf('{')
  const end = reply.lastIndexOf('}')
  if (start < 0 || end < start) throw new LlmError("The LLM's answer wasn't JSON")
  const parsed = JSON.parse(reply.slice(start, end + 1)) as { picks?: unknown[] }
  const out: { tmdb_id: number; why: string }[] = []
  const seen = new Set<number>()
  for (const item of Array.isArray(parsed.picks) ? parsed.picks : []) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const n = rec.n
    if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= films.length) {
      const id = films[n - 1]!.tmdb_id
      if (!seen.has(id)) {
        seen.add(id)
        out.push({ tmdb_id: id, why: String(rec.why ?? '').trim().slice(0, 200) })
      }
    }
  }
  return out
}
