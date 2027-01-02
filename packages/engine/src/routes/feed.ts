import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  REACTION_FALLBACK,
  allowedFor,
  classifyItemType,
  moodsFor,
  ratingToReaction,
  titleKey,
  trailerUrlFor,
  type MediaType,
  type ReactionKind,
} from '@iwanttowatch/core'
import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import { getTmdbClient } from '../context'
import {
  addMsIso,
  aiPicks,
  availability as availabilityTable,
  explanations,
  feedBuilds,
  feedback,
  groupShortlist,
  libraryItems,
  opinionClashes,
  recommendations,
  scopedFeedItems,
  shortlist,
  titles,
  userTitles,
  users,
  utcnowIso,
} from '../db'
import {
  AudienceReceptionSchema,
  ClashHypothesisSchema,
  ErrorSchema,
  FamilyWatchabilitySchema,
  FeedbackKindSchema,
  ImdbScoreSchema,
  ItemBadgeTypeSchema,
  LanguageCountSchema,
  MediaTypeSchema,
  PersonRefSchema,
  PlatformCountSchema,
  RadarrMovieStatusSchema,
  TitleAvailabilitySchema,
  TitleCollectionSchema,
  TmdbReviewSchema,
  audienceReceptionOut,
  familyWatchabilityOut,
  imdbScoreOf,
  nullableRef,
  requireTmdb,
  requireUser,
} from '../schemas'
import {
  getAvailability,
  isAvailabilityStale,
  otherOffers,
  watchableOffers,
} from '../services/availability'
import {
  backfillTitleMetadata,
  ensureTitle,
  ensureTitles,
  fetchCollection,
  rowToTitleRecord,
} from '../services/catalog'
import {
  generateFamilyWatchability,
  generateThemesNote,
  libraryOwners,
} from '../services/children'
import {
  SNOOZE_MS,
  askFeed,
  buildFeed,
  buildScopedFeed,
  getCachedSingleScore,
  invalidateUserScoreCache,
  isScopedFeedStale,
  scoreCandidateFilms,
} from '../services/feed'
import { providerFromSettings } from '../services/llm'
import { fetchTmdbReviewsDetail, generateAudienceReception } from '../services/reception'
import { getAiRelatedIds, getWikidataRelatedIds } from '../services/remakes'
import { answerClashHypothesis, explainClash, explainTitle } from '../services/taste'

const FeedItemSchema = z
  .object({
    media_type: MediaTypeSchema.default('movie'),
    item_type: ItemBadgeTypeSchema.default('movie'),
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    last_air_date: z.string().nullable().optional(),
    status: z.string().nullable(),
    runtime: z.number().int().nullable(),
    number_of_seasons: z.number().int().nullable().optional(),
    certificate: z.string().nullable(),
    poster_path: z.string().nullable(),
    genres: z.array(z.string()),
    moods: z.array(z.string()),
    match: z.number(),
    reasons: z.array(z.string()),
    availability: TitleAvailabilitySchema,
    thumbs_up: z.boolean(),
    shortlisted: z.boolean(),
    assigned_children: z.array(z.number().int()),
    imdb: ImdbScoreSchema.nullable(),
    is_theatrical: z.boolean(),
    theatrical_release_date: z.string().nullable(),
  })
  .openapi('FeedItem')

const FeedPageSchema = z
  .object({
    status: z.string(),
    step: z.string().nullable(),
    error: z.string().nullable(),
    built_at: z.string().nullable(),
    rescoring: z.boolean(),
    total: z.number().int(),
    items: z.array(FeedItemSchema),
    languages: z.array(LanguageCountSchema),
    genres: z.array(z.string()),
    decades: z.array(z.number().int()),
    certificates: z.array(z.string()),
    platforms: z.array(PlatformCountSchema),
    shortlist_count: z.number().int(),
  })
  .openapi('FeedPage')

const AskPickSchema = z
  .object({
    tmdb_id: z.number().int(),
    why: z.string(),
  })
  .openapi('AskPick')

const AskAnswerSchema = z
  .object({
    picks: z.array(AskPickSchema),
    considered: z.number().int(),
  })
  .openapi('AskAnswer')

const FeedbackUpdateSchema = z
  .object({
    kind: FeedbackKindSchema,
  })
  .openapi('FeedbackUpdate')

const SeenStatusSchema = z.object({
  watched: z.boolean(),
  rating: z.number().nullable(),
  reaction: z.string().nullable(),
  tags: z.array(z.string()),
  note: z.string().nullable(),
  favorite: z.boolean(),
})

const TitleDetailSchema = z
  .object({
    media_type: MediaTypeSchema.default('movie'),
    item_type: ItemBadgeTypeSchema.default('movie'),
    tmdb_id: z.number().int(),
    tvdb_id: z.number().int().nullable().optional(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    last_air_date: z.string().nullable().optional(),
    in_production: z.boolean().nullable().optional(),
    status: z.string().nullable(),
    tv_type: z.string().nullable().optional(),
    runtime: z.number().int().nullable(),
    episode_run_time: z.number().int().nullable().optional(),
    number_of_seasons: z.number().int().nullable().optional(),
    number_of_episodes: z.number().int().nullable().optional(),
    networks: z.array(z.string()).optional(),
    certificate: z.string().nullable(),
    poster_path: z.string().nullable(),
    backdrop_path: z.string().nullable(),
    overview: z.string(),
    tagline: z.string(),
    genres: z.array(z.string()),
    moods: z.array(z.string()),
    directors: z.array(PersonRefSchema),
    creators: z.array(PersonRefSchema).optional(),
    cast: z.array(PersonRefSchema),
    match: z.number().nullable(),
    reasons: z.array(z.string()),
    seen: SeenStatusSchema.nullable(),
    availability: TitleAvailabilitySchema,
    jellyfin_url: z.string().nullable(),
    trailer_url: z.string().nullable(),
    collection: nullableRef(TitleCollectionSchema),
    imdb: ImdbScoreSchema.nullable(),
    themes_note: z.string().nullable(),
    family_watchability: nullableRef(FamilyWatchabilitySchema),
    audience_reception: nullableRef(AudienceReceptionSchema),
    shortlisted: z.boolean(),
    assigned_children: z.array(z.number().int()),
    explanation: z.string().nullable(),
    clash: z.string().nullable(),
    clash_hypotheses: z.array(ClashHypothesisSchema),
    radarr: nullableRef(RadarrMovieStatusSchema),
  })
  .openapi('TitleDetail')

const RelatedFilmSchema = z.object({
  tmdb_id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  original_language: z.string(),
  poster_path: z.string().nullable(),
})

const RelatedFilmsSchema = z
  .object({
    originals: z.array(RelatedFilmSchema),
    remakes: z.array(RelatedFilmSchema),
    suggested_by_ai: z.boolean(),
  })
  .openapi('RelatedFilms')

const SeriesFilmSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    poster_path: z.string().nullable(),
    overview: z.string(),
    vote_average: z.number().nullable(),
    imdb: ImdbScoreSchema.nullable(),
    match: z.number().nullable(),
    seen: SeenStatusSchema.nullable(),
    shortlisted: z.boolean(),
    on_jellyfin: z.boolean(),
    streaming_services: z.array(z.string()),
    is_current: z.boolean(),
  })
  .openapi('SeriesFilm')

const MovieSeriesSchema = z
  .object({
    collection_id: z.number().int(),
    name: z.string(),
    overview: z.string(),
    poster_path: z.string().nullable(),
    backdrop_path: z.string().nullable(),
    parts: z.array(SeriesFilmSchema),
  })
  .openapi('MovieSeries')

function seenStatusFor(runtime: EngineRuntime, userId: number, tmdbId: number) {
  const rows = runtime.db
    .select()
    .from(userTitles)
    .where(and(eq(userTitles.user_id, userId), eq(userTitles.tmdb_id, tmdbId)))
    .all()
  if (rows.length === 0) return null
  const appRow = rows.find((r) => r.source === 'app')
  const rated =
    appRow && (appRow.rating !== null || appRow.reaction !== null)
      ? appRow
      : rows.find((r) => r.rating !== null || r.reaction !== null)
  const watched = rows.some((r) => r.watched || r.rating !== null || r.reaction !== null)
  const favorite = rows.some((r) => r.favorite)
  if (!watched && !rated && !favorite) return null
  const reaction =
    rated?.reaction ?? (rated?.rating != null ? ratingToReaction(rated.rating) : null)
  return {
    watched,
    rating: rated?.rating ?? null,
    reaction,
    tags: appRow?.tags ?? rated?.tags ?? [],
    note: appRow?.note ?? rated?.note ?? null,
    favorite,
  }
}

export function createFeedRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/feed',
      request: {
        query: z.object({
          available_only: z.coerce.boolean().optional(),
          unavailable_only: z.coerce.boolean().optional(),
          theatrical: z.coerce.boolean().optional(),
          recently_added: z.coerce.boolean().optional(),
          platforms: z.union([z.array(z.string()), z.string()]).optional(),
          platform: z.string().optional(),
          language: z.string().nullable().optional(),
          genre: z.string().nullable().optional(),
          decade: z.coerce.number().int().nullable().optional(),
          year_min: z.coerce.number().int().nullable().optional(),
          year_max: z.coerce.number().int().nullable().optional(),
          max_certificate: z.string().nullable().optional(),
          certificate: z.string().nullable().optional(),
          shortlist: z.coerce.boolean().optional(),
          shortlisted: z.coerce.boolean().optional(),
          hide_shortlisted: z.coerce.boolean().optional(),
          age_limit: z.coerce.boolean().optional(),
          sort: z
            .enum(['recommended', 'match', 'rating', 'newest', 'oldest', 'shortest'])
            .default('recommended'),
          only: z.union([z.array(z.coerce.number().int()), z.coerce.number().int()]).optional(),
          content_type: z.string().nullable().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(24),
          offset: z.coerce.number().int().min(0).default(0),
        }),
      },
      responses: {
        200: { description: 'Discovery feed page', content: { 'application/json': { schema: FeedPageSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const q = c.req.valid('query')
      const { db } = runtime

      const build = db.select().from(feedBuilds).where(eq(feedBuilds.user_id, user.id)).get()
      const loadScope = async (
        scope: 'theatrical' | 'recently_added' | 'series' | 'documentaries' | 'standup' | 'concerts',
      ) => {
        let rows = db
          .select()
          .from(scopedFeedItems)
          .where(and(eq(scopedFeedItems.user_id, user.id), eq(scopedFeedItems.scope, scope)))
          .orderBy(asc(scopedFeedItems.rank))
          .all()
        const stale =
          (scope === 'recently_added' || scope === 'theatrical') &&
          isScopedFeedStale(db, user.id, scope)
        if (rows.length === 0 || stale) {
          await buildScopedFeed(runtime, user, scope)
          rows = db
            .select()
            .from(scopedFeedItems)
            .where(and(eq(scopedFeedItems.user_id, user.id), eq(scopedFeedItems.scope, scope)))
            .orderBy(asc(scopedFeedItems.rank))
            .all()
        }
        return rows
      }

      const rawContentType = (q.content_type || user.default_content_type || 'movies').trim()
      const requestedTypes = new Set(
        rawContentType
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      )
      const isAllTypes =
        requestedTypes.has('all') ||
        (['movies', 'series', 'documentaries', 'standup', 'concerts'].every((t) =>
          requestedTypes.has(t),
        ))
      let scoredRows: {
        media_type: MediaType
        tmdb_id: number
        score: number
        rank: number
        reasons: string[]
      }[]
      if (q.theatrical) {
        scoredRows = await loadScope('theatrical')
      } else if (q.recently_added) {
        const recentRows = await loadScope('recently_added')
        const wantsMovie =
          isAllTypes ||
          requestedTypes.has('movies') ||
          requestedTypes.has('documentaries') ||
          requestedTypes.has('standup') ||
          requestedTypes.has('concerts')
        const wantsTv =
          isAllTypes || requestedTypes.has('series') || requestedTypes.has('documentaries')
        if (wantsTv && !wantsMovie) {
          scoredRows = recentRows.filter((r) => r.media_type === 'tv')
        } else if (wantsMovie && !wantsTv) {
          scoredRows = recentRows.filter((r) => r.media_type === 'movie')
        } else {
          scoredRows = recentRows
        }
      } else if (isAllTypes) {
        const movieRecs = db
          .select()
          .from(recommendations)
          .where(eq(recommendations.user_id, user.id))
          .orderBy(asc(recommendations.rank))
          .all()
        const seriesRecs = await loadScope('series')
        const docRecs = db
          .select()
          .from(scopedFeedItems)
          .where(and(eq(scopedFeedItems.user_id, user.id), eq(scopedFeedItems.scope, 'documentaries')))
          .orderBy(asc(scopedFeedItems.rank))
          .all()
        const seenMerged = new Set<string>()
        const merged = [...movieRecs, ...seriesRecs, ...docRecs].filter((r) => {
          const k = titleKey(r.media_type, r.tmdb_id)
          if (seenMerged.has(k)) return false
          seenMerged.add(k)
          return true
        })
        merged.sort((a, b) => b.score - a.score)
        scoredRows = merged.map((r, rank) => ({ ...r, rank }))
      } else if (requestedTypes.size === 1) {
        const only = [...requestedTypes][0]!
        if (
          only === 'series' ||
          only === 'documentaries' ||
          only === 'standup' ||
          only === 'concerts'
        ) {
          scoredRows = await loadScope(only)
        } else {
          scoredRows = db
            .select()
            .from(recommendations)
            .where(eq(recommendations.user_id, user.id))
            .orderBy(asc(recommendations.rank))
            .all()
        }
      } else {
        const buckets: typeof scoredRows = []
        if (requestedTypes.has('movies')) {
          buckets.push(
            ...db
              .select()
              .from(recommendations)
              .where(eq(recommendations.user_id, user.id))
              .orderBy(asc(recommendations.rank))
              .all(),
          )
        }
        for (const scope of ['series', 'documentaries', 'standup', 'concerts'] as const) {
          if (requestedTypes.has(scope)) {
            buckets.push(...(await loadScope(scope)))
          }
        }
        const seenMerged = new Set<string>()
        const merged = buckets.filter((r) => {
          const k = titleKey(r.media_type, r.tmdb_id)
          if (seenMerged.has(k)) return false
          seenMerged.add(k)
          return true
        })
        merged.sort((a, b) => b.score - a.score)
        scoredRows = merged.map((r, rank) => ({ ...r, rank }))
      }

      const ids = [...new Set(scoredRows.map((r) => r.tmdb_id))]
      const titleMap = new Map(
        ids.length > 0
          ? db
              .select()
              .from(titles)
              .where(inArray(titles.tmdb_id, ids))
              .all()
              .map((t) => [titleKey(t.media_type, t.tmdb_id), t])
          : [],
      )
      const availMap = new Map(
        ids.length > 0
          ? db
              .select()
              .from(availabilityTable)
              .where(
                and(
                  inArray(availabilityTable.tmdb_id, ids),
                  eq(availabilityTable.region, user.region),
                ),
              )
              .all()
              .map((a) => [titleKey(a.media_type, a.tmdb_id), a])
          : [],
      )
      const owners = libraryOwners(db, user)
      const onJellyfin = new Set(
        ids.length > 0 && owners.length > 0
          ? db
              .select({ media_type: libraryItems.media_type, tmdb_id: libraryItems.tmdb_id })
              .from(libraryItems)
              .where(
                and(
                  inArray(libraryItems.user_id, owners),
                  inArray(libraryItems.tmdb_id, ids),
                  isNotNull(libraryItems.tmdb_id),
                ),
              )
              .all()
              .map((r) => titleKey(r.media_type, r.tmdb_id!))
          : [],
      )
      const savedSet = new Set(
        db
          .select({ media_type: shortlist.media_type, tmdb_id: shortlist.tmdb_id })
          .from(shortlist)
          .where(eq(shortlist.user_id, user.id))
          .all()
          .map((r) => titleKey(r.media_type, r.tmdb_id)),
      )
      const thumbsUpSet = new Set(
        db
          .select({ media_type: feedback.media_type, tmdb_id: feedback.tmdb_id })
          .from(feedback)
          .where(and(eq(feedback.user_id, user.id), eq(feedback.kind, 'up')))
          .all()
          .map((r) => titleKey(r.media_type, r.tmdb_id)),
      )
      const aiWhyMap = new Map(
        db
          .select({ media_type: aiPicks.media_type, tmdb_id: aiPicks.tmdb_id, why: aiPicks.why })
          .from(aiPicks)
          .where(eq(aiPicks.user_id, user.id))
          .all()
          .map((r) => [titleKey(r.media_type, r.tmdb_id), r.why]),
      )

      const childUsers = db.select({ id: users.id }).from(users).where(eq(users.is_child, true)).all()
      const childAssignedMap = new Map<string, number[]>()
      if (childUsers.length > 0 && ids.length > 0) {
        const childIds = childUsers.map((u) => u.id)
        for (const row of db
          .select({
            user_id: shortlist.user_id,
            media_type: shortlist.media_type,
            tmdb_id: shortlist.tmdb_id,
          })
          .from(shortlist)
          .where(and(inArray(shortlist.user_id, childIds), inArray(shortlist.tmdb_id, ids)))
          .all()) {
          const k = titleKey(row.media_type, row.tmdb_id)
          const list = childAssignedMap.get(k) ?? []
          list.push(row.user_id)
          childAssignedMap.set(k, list)
        }
      }

      const langCounts = new Map<string, number>()
      const genresSet = new Set<string>()
      const decadesSet = new Set<number>()
      const certsSet = new Set<string>()
      const platformCounts = new Map<
        string,
        { name: string; logo_path: string | null; count: number; free: boolean }
      >()

      const enriched = scoredRows
        .map((rec) => {
          const k = titleKey(rec.media_type, rec.tmdb_id)
          const t = titleMap.get(k)
          if (!t) return null
          const av = availMap.get(k)
          const allOffers = av?.offers ?? []
          const playable = watchableOffers(allOffers, user.subscriptions)
          const others = user.show_rent_buy
            ? otherOffers(allOffers, user.subscriptions)
            : otherOffers(allOffers, user.subscriptions).filter(
                (o) => o.kind !== 'rent' && o.kind !== 'buy',
              )
          const jf = onJellyfin.has(k)
          const cert = t.certifications[user.region] ?? null

          if (t.original_language) {
            langCounts.set(t.original_language, (langCounts.get(t.original_language) ?? 0) + 1)
          }
          for (const g of t.genres) genresSet.add(g)
          if (t.year) decadesSet.add(Math.floor(t.year / 10) * 10)
          if (cert) certsSet.add(cert)
          if (jf) {
            const p = platformCounts.get('jellyfin') ?? {
              name: 'Jellyfin',
              logo_path: null,
              count: 0,
              free: false,
            }
            p.count++
            platformCounts.set('jellyfin', p)
          }
          for (const o of playable) {
            const key = String(o.provider_id)
            const p = platformCounts.get(key) ?? {
              name: o.name,
              logo_path: o.logo_path ?? null,
              count: 0,
              free: o.kind === 'free' || o.kind === 'ads',
            }
            p.count++
            platformCounts.set(key, p)
          }

          const aiWhy = aiWhyMap.get(k)
          const reasons = aiWhy ? [aiWhy, ...rec.reasons].slice(0, 2) : rec.reasons
          return {
            rank: rec.rank,
            item: {
              media_type: t.media_type,
              item_type: classifyItemType(t),
              tmdb_id: t.tmdb_id,
              title: t.title,
              original_title: t.original_title,
              original_language: t.original_language,
              year: t.year,
              release_date: t.release_date,
              last_air_date: t.last_air_date,
              status: t.status,
              runtime: t.runtime,
              number_of_seasons: t.number_of_seasons,
              certificate: cert,
              poster_path: t.poster_path,
              genres: t.genres,
              moods: moodsFor(rowToTitleRecord(t)),
              match: Math.round(rec.score * 100),
              reasons,
              availability: {
                tmdb_id: t.tmdb_id,
                on_jellyfin: jf,
                offers: playable,
                other_offers: others,
                link: av?.link ?? null,
                checked_at: av?.checked_at ?? null,
                stale: av ? isAvailabilityStale(av.checked_at) : false,
                in_theaters: Boolean(q.theatrical),
              },
              thumbs_up: thumbsUpSet.has(k),
              shortlisted: savedSet.has(k),
              assigned_children: childAssignedMap.get(k) ?? [],
              imdb: imdbScoreOf(t),
              is_theatrical: Boolean(q.theatrical),
              theatrical_release_date: q.theatrical ? t.release_date : null,
            },
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)

      const filtered = enriched.filter(({ item }) => {
        if (q.language && item.original_language !== q.language) return false
        if (q.genre && !item.genres.includes(q.genre)) return false
        if (q.decade != null && (!item.year || Math.floor(item.year / 10) * 10 !== q.decade)) {
          return false
        }
        if (q.year_min != null && (!item.year || item.year < q.year_min)) return false
        if (q.year_max != null && (!item.year || item.year > q.year_max)) return false
        if (q.certificate && item.certificate !== q.certificate) return false
        if ((q.shortlist || q.shortlisted) && !item.shortlisted) return false
        if (q.hide_shortlisted && item.shortlisted) return false
        const selectedPlatforms = [
          ...(Array.isArray(q.platforms) ? q.platforms : q.platforms ? [q.platforms] : []),
          ...(q.platform ? [q.platform] : []),
        ]
        if (selectedPlatforms.length > 0) {
          const matchesAny = selectedPlatforms.some((p) =>
            p === 'jellyfin'
              ? item.availability.on_jellyfin
              : item.availability.offers.some((o) => String(o.provider_id) === p),
          )
          if (!matchesAny) return false
        }
        return true
      })

      if (q.sort === 'rating') {
        filtered.sort((a, b) => (b.item.imdb?.rating ?? 0) - (a.item.imdb?.rating ?? 0))
      } else if (q.sort === 'newest') {
        filtered.sort((a, b) => (b.item.year ?? 0) - (a.item.year ?? 0))
      } else if (q.sort === 'oldest') {
        filtered.sort((a, b) => (a.item.year ?? 9999) - (b.item.year ?? 9999))
      } else if (q.sort === 'shortest') {
        filtered.sort((a, b) => (a.item.runtime ?? 9999) - (b.item.runtime ?? 9999))
      }

      const page = filtered.slice(q.offset, q.offset + q.limit).map((x) => x.item)

      return c.json(
        {
          status: build?.status ?? (scoredRows.length > 0 ? 'ready' : 'empty'),
          step: build?.step ?? null,
          error: build?.error ?? null,
          built_at: build?.built_at ?? null,
          rescoring: false,
          total: filtered.length,
          items: page,
          languages: [...langCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([language, count]) => ({ language, count })),
          genres: [...genresSet].sort(),
          decades: [...decadesSet].sort((a, b) => b - a),
          certificates: [...certsSet].sort(),
          platforms: [...platformCounts.entries()]
            .sort((a, b) => b[1].count - a[1].count)
            .map(([key, info]) => ({
              key,
              name: info.name,
              logo_path: info.logo_path,
              count: info.count,
              free: info.free,
            })),
          shortlist_count: savedSet.size,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/feed/ask',
      request: {
        query: z.object({
          available_only: z.coerce.boolean().optional(),
          unavailable_only: z.coerce.boolean().optional(),
          platforms: z.union([z.array(z.string()), z.string()]).optional(),
          language: z.string().nullable().optional(),
          genre: z.string().nullable().optional(),
          decade: z.coerce.number().int().nullable().optional(),
          year_min: z.coerce.number().int().nullable().optional(),
          year_max: z.coerce.number().int().nullable().optional(),
          max_certificate: z.string().nullable().optional(),
          shortlist: z.coerce.boolean().optional(),
          hide_shortlisted: z.coerce.boolean().optional(),
          age_limit: z.coerce.boolean().optional(),
          content_type: z.string().nullable().optional(),
        }),
        body: {
          content: {
            'application/json': {
              schema: z.object({
                text: z.string().min(1).optional(),
                prompt: z.string().min(1).optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Ask AI picks from feed',
          content: { 'application/json': { schema: AskAnswerSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const body = c.req.valid('json')
      const queryText = (body.text ?? body.prompt ?? '').trim()
      if (!queryText) throw new HTTPException(400, { message: 'Ask text is required' })
      const considered = runtime.db
        .select({ tmdb_id: recommendations.tmdb_id })
        .from(recommendations)
        .where(eq(recommendations.user_id, user.id))
        .limit(60)
        .all().length
      const picks = await askFeed(runtime, user, queryText)
      return c.json({ picks, considered }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/feed/refresh',
      request: {
        query: z.object({
          language: z.string().nullable().optional(),
          genre: z.string().nullable().optional(),
          content_type: z.string().nullable().optional(),
          theatrical: z.coerce.boolean().optional(),
          recently_added: z.coerce.boolean().optional(),
        }),
      },
      responses: {
        202: {
          description: 'Feed rebuild requested',
          content: { 'application/json': { schema: z.object({ status: z.string() }) } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const q = c.req.valid('query')
      const contentTypeScope =
        q.content_type === 'series' ||
        q.content_type === 'documentaries' ||
        q.content_type === 'standup' ||
        q.content_type === 'concerts'
          ? q.content_type
          : undefined
      const scope = q.recently_added
        ? ('recently_added' as const)
        : q.theatrical
          ? ('theatrical' as const)
          : contentTypeScope
      if (runtime.onFeedRefreshRequested) {
        runtime.onFeedRefreshRequested(user.id, 'build', scope)
        return c.json({ status: 'queued' }, 202)
      }
      if (scope) {
        await buildScopedFeed(runtime, user, scope)
      } else {
        await buildFeed(runtime, user.id)
      }
      return c.json({ status: 'ready' }, 202)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/titles/{tmdb_id}/feedback',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
        body: { content: { 'application/json': { schema: FeedbackUpdateSchema } } },
      },
      responses: {
        200: {
          description: 'Saved feedback',
          content: {
            'application/json': {
              schema: z.object({ kind: FeedbackKindSchema, until: z.string().nullable() }),
            },
          },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      const { kind } = c.req.valid('json')
      const exists = runtime.db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id)))
        .get()
      if (!exists) {
        const tmdb = requireTmdb(runtime)
        await ensureTitle(runtime.db, tmdb, tmdb_id, media_type)
      }
      const until = kind === 'snoozed' ? addMsIso(SNOOZE_MS) : null
      const now = utcnowIso()
      runtime.db
        .insert(feedback)
        .values({ user_id: user.id, media_type, tmdb_id, kind, until, created_at: now })
        .onConflictDoUpdate({
          target: [feedback.user_id, feedback.media_type, feedback.tmdb_id],
          set: { kind, until, created_at: now },
        })
        .run()
      if (kind === 'down' || kind === 'dismissed' || kind === 'snoozed') {
        runtime.db
          .delete(recommendations)
          .where(
            and(
              eq(recommendations.user_id, user.id),
              eq(recommendations.media_type, media_type),
              eq(recommendations.tmdb_id, tmdb_id),
            ),
          )
          .run()
      }
      invalidateUserScoreCache(user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      return c.json({ kind, until }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/titles/{tmdb_id}/feedback',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
      },
      responses: { 204: { description: 'Deleted feedback' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      runtime.db
        .delete(feedback)
        .where(
          and(
            eq(feedback.user_id, user.id),
            eq(feedback.media_type, media_type),
            eq(feedback.tmdb_id, tmdb_id),
          ),
        )
        .run()
      invalidateUserScoreCache(user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/titles/{tmdb_id}/shortlist',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
      },
      responses: { 204: { description: 'Shortlisted title' } },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      const exists = runtime.db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id)))
        .get()
      if (!exists) {
        const tmdb = requireTmdb(runtime)
        await ensureTitle(runtime.db, tmdb, tmdb_id, media_type)
      }
      const already = runtime.db
        .select({ tmdb_id: shortlist.tmdb_id })
        .from(shortlist)
        .where(
          and(
            eq(shortlist.user_id, user.id),
            eq(shortlist.media_type, media_type),
            eq(shortlist.tmdb_id, tmdb_id),
          ),
        )
        .get()
      if (!already) {
        runtime.db
          .insert(shortlist)
          .values({ user_id: user.id, media_type, tmdb_id, added_at: utcnowIso() })
          .onConflictDoNothing()
          .run()
        await runtime.onShortlistAdded?.(user, tmdb_id, media_type)
      }
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/titles/{tmdb_id}/shortlist',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
      },
      responses: { 204: { description: 'Removed from shortlist' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      runtime.db
        .delete(shortlist)
        .where(
          and(
            eq(shortlist.user_id, user.id),
            eq(shortlist.media_type, media_type),
            eq(shortlist.tmdb_id, tmdb_id),
          ),
        )
        .run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/batch/shortlist',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({
                tmdb_ids: z.array(z.number().int()).min(1).max(200),
                save: z.boolean().default(true),
                scope: z.enum(['user', 'group']).default('user'),
              }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Batch shortlist result',
          content: {
            'application/json': {
              schema: z.object({
                updated_count: z.number().int(),
                failed_count: z.number().int(),
                errors: z.array(z.string()),
              }),
            },
          },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_ids, save, scope } = c.req.valid('json')
      const uniqueIds = [...new Set(tmdb_ids)]
      if (!save) {
        if (scope === 'group') {
          runtime.db
            .delete(groupShortlist)
            .where(inArray(groupShortlist.tmdb_id, uniqueIds))
            .run()
        } else {
          runtime.db
            .delete(shortlist)
            .where(and(eq(shortlist.user_id, user.id), inArray(shortlist.tmdb_id, uniqueIds)))
            .run()
        }
        return c.json({ updated_count: uniqueIds.length, failed_count: 0, errors: [] }, 200)
      }
      const tmdb = getTmdbClient(runtime)
      const existing = new Set(
        runtime.db
          .select({ tmdb_id: titles.tmdb_id })
          .from(titles)
          .where(inArray(titles.tmdb_id, uniqueIds))
          .all()
          .map((r) => r.tmdb_id),
      )
      const missing = uniqueIds.filter((id) => !existing.has(id))
      if (missing.length > 0 && tmdb) {
        const ensured = await ensureTitles(runtime.db, tmdb, missing)
        for (const id of ensured.keys()) existing.add(id)
      }
      let updatedCount = 0
      let failedCount = 0
      const errors: string[] = []
      const now = utcnowIso()
      for (const id of uniqueIds) {
        if (!existing.has(id)) {
          failedCount++
          errors.push(`TMDb ${id}: not found`)
          continue
        }
        if (scope === 'group') {
          runtime.db
            .insert(groupShortlist)
            .values({ tmdb_id: id, added_by: user.id, added_at: now })
            .onConflictDoNothing()
            .run()
        } else {
          const had = runtime.db
            .select({ tmdb_id: shortlist.tmdb_id })
            .from(shortlist)
            .where(and(eq(shortlist.user_id, user.id), eq(shortlist.tmdb_id, id)))
            .get()
          if (!had) {
            runtime.db
              .insert(shortlist)
              .values({ user_id: user.id, tmdb_id: id, added_at: now })
              .onConflictDoNothing()
              .run()
            await runtime.onShortlistAdded?.(user, id)
          }
        }
        updatedCount++
      }
      return c.json({ updated_count: updatedCount, failed_count: failedCount, errors }, 200)
    },
  )

  async function buildTitleDetail(
    user: typeof users.$inferSelect,
    title: typeof titles.$inferSelect,
  ) {
    const { db } = runtime
    const tmdb = getTmdbClient(runtime)
    const tmdb_id = title.tmdb_id
    const media_type = title.media_type

    const rec = db
      .select()
      .from(recommendations)
      .where(
        and(
          eq(recommendations.user_id, user.id),
          eq(recommendations.media_type, media_type),
          eq(recommendations.tmdb_id, tmdb_id),
        ),
      )
      .get()

    let match: number | null = rec ? Math.round(rec.score * 100) : null
    let reasons: string[] = rec ? rec.reasons : []
    if (match === null) {
      const cachedScore = getCachedSingleScore(user.id, tmdb_id, media_type)
      if (cachedScore !== undefined) {
        match = Math.round(cachedScore * 100)
      } else {
        const scored = scoreCandidateFilms(db, user, [tmdb_id], media_type).get(tmdb_id)
        if (scored) {
          match = Math.round(scored.score * 100)
          reasons = scored.reasons
        }
      }
    }

    const av = tmdb
      ? (await getAvailability(db, tmdb, [tmdb_id], user.region, media_type)).get(tmdb_id)
      : db
          .select()
          .from(availabilityTable)
          .where(
            and(
              eq(availabilityTable.media_type, media_type),
              eq(availabilityTable.tmdb_id, tmdb_id),
              eq(availabilityTable.region, user.region),
            ),
          )
          .get()
    const allOffers = av?.offers ?? []
    const owners = libraryOwners(db, user)
    const libItem =
      owners.length > 0
        ? db
            .select()
            .from(libraryItems)
            .where(
              and(
                inArray(libraryItems.user_id, owners),
                eq(libraryItems.media_type, media_type),
                eq(libraryItems.tmdb_id, tmdb_id),
              ),
            )
            .get()
        : undefined

    const saved = Boolean(
      db
        .select({ tmdb_id: shortlist.tmdb_id })
        .from(shortlist)
        .where(
          and(
            eq(shortlist.user_id, user.id),
            eq(shortlist.media_type, media_type),
            eq(shortlist.tmdb_id, tmdb_id),
          ),
        )
        .get(),
    )
    const expl = db
      .select()
      .from(explanations)
      .where(
        and(
          eq(explanations.user_id, user.id),
          eq(explanations.media_type, media_type),
          eq(explanations.tmdb_id, tmdb_id),
        ),
      )
      .get()
    const clash = db
      .select()
      .from(opinionClashes)
      .where(
        and(
          eq(opinionClashes.user_id, user.id),
          eq(opinionClashes.media_type, media_type),
          eq(opinionClashes.tmdb_id, tmdb_id),
        ),
      )
      .get()

    return {
      media_type: title.media_type,
      item_type: classifyItemType(title),
      tmdb_id: title.tmdb_id,
      tvdb_id: title.tvdb_id,
      title: title.title,
      original_title: title.original_title,
      original_language: title.original_language,
      year: title.year,
      release_date: title.release_date,
      last_air_date: title.last_air_date,
      in_production: title.in_production,
      status: title.status,
      tv_type: title.tv_type,
      runtime: title.runtime,
      episode_run_time: title.episode_run_time,
      number_of_seasons: title.number_of_seasons,
      number_of_episodes: title.number_of_episodes,
      networks: title.networks ?? [],
      certificate: title.certifications[user.region] ?? null,
      poster_path: title.poster_path,
      backdrop_path: title.backdrop_path || null,
      overview: title.overview,
      tagline: title.tagline,
      genres: title.genres,
      moods: moodsFor(rowToTitleRecord(title)),
      directors: title.directors,
      creators: title.creators ?? [],
      cast: title.cast,
      match,
      reasons,
      seen: seenStatusFor(runtime, user.id, tmdb_id),
      availability: {
        tmdb_id: title.tmdb_id,
        on_jellyfin: Boolean(libItem),
        offers: watchableOffers(allOffers, user.subscriptions),
        other_offers: user.show_rent_buy
          ? otherOffers(allOffers, user.subscriptions)
          : otherOffers(allOffers, user.subscriptions).filter(
              (o) => o.kind !== 'rent' && o.kind !== 'buy',
            ),
        link: av?.link ?? null,
        checked_at: av?.checked_at ?? null,
        stale: av ? isAvailabilityStale(av.checked_at) : false,
        in_theaters: false,
      },
      jellyfin_url: null,
      trailer_url: trailerUrlFor(title.trailer_key),
      collection:
        title.collection_id && title.collection_id > 0 && title.collection_name
          ? { id: title.collection_id, name: title.collection_name }
          : null,
      imdb: imdbScoreOf(title),
      themes_note: title.themes_note,
      family_watchability: familyWatchabilityOut(title.family_watchability),
      audience_reception: audienceReceptionOut(title.audience_reception),
      shortlisted: saved,
      assigned_children: [],
      explanation: expl?.text ?? null,
      clash: clash?.text ?? null,
      clash_hypotheses: clash?.hypotheses ?? [],
      radarr: null,
    }
  }

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({
          media_type: MediaTypeSchema.default('movie'),
          include_radarr: z.coerce.boolean().optional(),
        }),
      },
      responses: {
        200: { description: 'Full title details', content: { 'application/json': { schema: TitleDetailSchema } } },
        404: { description: 'Not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      const { db } = runtime
      const tmdb = getTmdbClient(runtime)

      let title = db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id)))
        .get()
      if (!title) {
        if (!tmdb) throw new HTTPException(404, { message: 'Title not found' })
        title = await ensureTitle(db, tmdb, tmdb_id, media_type)
      } else if (tmdb) {
        title = await backfillTitleMetadata(db, tmdb, title)
      }

      return c.json(await buildTitleDetail(user, title), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}/remakes',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: { description: 'Cross-language remakes & originals', content: { 'application/json': { schema: RelatedFilmsSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const tmdb = getTmdbClient(runtime)
      let related = await getWikidataRelatedIds(runtime, tmdb_id)
      let suggestedByAi = false

      if (related.originals.length === 0 && related.remakes.length === 0 && tmdb) {
        const llm = providerFromSettings(runtime, 'remakes', user.id)
        const film =
          runtime.db.select().from(titles).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdb_id))).get() ??
          (await ensureTitle(runtime.db, tmdb, tmdb_id))
        if (llm && film) {
          related = await getAiRelatedIds(runtime, tmdb, llm, film)
          if (related.originals.length > 0 || related.remakes.length > 0) suggestedByAi = true
        }
      }

      const allIds = [...related.originals, ...related.remakes]
      const titleMap = tmdb && allIds.length > 0
        ? await ensureTitles(runtime.db, tmdb, allIds)
        : new Map(
            allIds.length > 0
              ? runtime.db
                  .select()
                  .from(titles)
                  .where(inArray(titles.tmdb_id, allIds))
                  .all()
                  .map((t) => [t.tmdb_id, t])
              : [],
          )

      const format = (ids: number[]) =>
        ids
          .map((id) => titleMap.get(id))
          .filter(
            (t): t is NonNullable<typeof t> =>
              Boolean(t) && allowedFor(rowToTitleRecord(t!), user.region, user.allowed_certificates),
          )
          .map((t) => ({
            tmdb_id: t.tmdb_id,
            title: t.title,
            year: t.year,
            original_language: t.original_language,
            poster_path: t.poster_path,
          }))

      return c.json(
        {
          originals: format(related.originals),
          remakes: format(related.remakes),
          suggested_by_ai: suggestedByAi,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}/series',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'Movie series collection',
          content: { 'application/json': { schema: MovieSeriesSchema } },
        },
        404: {
          description: 'Not part of a collection',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const tmdb = requireTmdb(runtime)
      let title = runtime.db.select().from(titles).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) title = await ensureTitle(runtime.db, tmdb, tmdb_id)
      else title = await backfillTitleMetadata(runtime.db, tmdb, title)

      if (!title.collection_id || title.collection_id <= 0) {
        throw new HTTPException(404, { message: 'This film is not part of a series' })
      }
      const coll = await fetchCollection(tmdb, title.collection_id)
      const rawParts = Array.isArray(coll.parts) ? (coll.parts as Record<string, unknown>[]) : []
      const partIds = rawParts
        .map((p) => Number(p.id))
        .filter((id) => Number.isInteger(id) && id > 0)
      const ensured = await ensureTitles(runtime.db, tmdb, partIds)
      const availMap = await getAvailability(runtime.db, tmdb, partIds, user.region)
      const scoredMap = scoreCandidateFilms(runtime.db, user, partIds)
      const savedSet = new Set(
        runtime.db
          .select({ tmdb_id: shortlist.tmdb_id })
          .from(shortlist)
          .where(eq(shortlist.user_id, user.id))
          .all()
          .map((r) => r.tmdb_id),
      )
      const owners = libraryOwners(runtime.db, user)
      const onJellyfin = new Set(
        owners.length > 0 && partIds.length > 0
          ? runtime.db
              .select({ tmdb_id: libraryItems.tmdb_id })
              .from(libraryItems)
              .where(and(inArray(libraryItems.user_id, owners), inArray(libraryItems.tmdb_id, partIds)))
              .all()
              .map((r) => r.tmdb_id!)
          : [],
      )

      const parts = partIds
        .map((id) => ensured.get(id))
        .filter(
          (t): t is NonNullable<typeof t> =>
            Boolean(t) && allowedFor(rowToTitleRecord(t!), user.region, user.allowed_certificates),
        )
        .sort((a, b) => (a.release_date ?? '9999').localeCompare(b.release_date ?? '9999'))
        .map((t) => {
          const av = availMap.get(t.tmdb_id)
          const playable = watchableOffers(av?.offers ?? [], user.subscriptions)
          const scored = scoredMap.get(t.tmdb_id)
          return {
            tmdb_id: t.tmdb_id,
            title: t.title,
            original_title: t.original_title,
            original_language: t.original_language,
            year: t.year,
            release_date: t.release_date,
            poster_path: t.poster_path,
            overview: t.overview,
            vote_average: t.vote_average,
            imdb: imdbScoreOf(t),
            match: scored ? Math.round(scored.score * 100) : null,
            seen: seenStatusFor(runtime, user.id, t.tmdb_id),
            shortlisted: savedSet.has(t.tmdb_id),
            on_jellyfin: onJellyfin.has(t.tmdb_id),
            streaming_services: playable.map((o) => o.name),
            is_current: t.tmdb_id === tmdb_id,
          }
        })

      return c.json(
        {
          collection_id: title.collection_id,
          name: String(coll.name ?? title.collection_name ?? ''),
          overview: String(coll.overview ?? ''),
          poster_path: typeof coll.poster_path === 'string' ? coll.poster_path : null,
          backdrop_path: typeof coll.backdrop_path === 'string' ? coll.backdrop_path : null,
          parts,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/themes',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({
          force: z.coerce.boolean().optional(),
          refresh: z.coerce.boolean().optional(),
          media_type: MediaTypeSchema.default('movie'),
        }),
      },
      responses: {
        200: { description: 'Updated TitleDetail with themes note', content: { 'application/json': { schema: TitleDetailSchema } } },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { force, refresh, media_type } = c.req.valid('query')
      const llm = providerFromSettings(runtime, 'themes', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      let title = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) title = await ensureTitle(runtime.db, requireTmdb(runtime), tmdb_id, media_type)
      await generateThemesNote(runtime.db, title, llm, {
        userId: user.id,
        force: Boolean(force || refresh),
      })
      const refreshed = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()!
      return c.json(await buildTitleDetail(user, refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/watchability',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({
          force: z.coerce.boolean().optional(),
          refresh: z.coerce.boolean().optional(),
          media_type: MediaTypeSchema.default('movie'),
        }),
      },
      responses: {
        200: { description: 'Updated TitleDetail with family watchability', content: { 'application/json': { schema: TitleDetailSchema } } },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { force, refresh, media_type } = c.req.valid('query')
      const llm = providerFromSettings(runtime, 'watchability', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      let title = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) title = await ensureTitle(runtime.db, requireTmdb(runtime), tmdb_id, media_type)
      await generateFamilyWatchability(runtime.db, title, llm, {
        force: Boolean(force || refresh),
      })
      const refreshed = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()!
      return c.json(await buildTitleDetail(user, refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}/reviews',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: {
        200: {
          description: 'TMDb audience reviews',
          content: { 'application/json': { schema: z.object({ reviews: z.array(TmdbReviewSchema) }) } },
        },
      },
    }),
    async (c) => {
      requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const reviews = await fetchTmdbReviewsDetail(getTmdbClient(runtime), tmdb_id)
      return c.json({ reviews }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/reception',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({
          force: z.coerce.boolean().optional(),
          refresh: z.coerce.boolean().optional(),
          media_type: MediaTypeSchema.default('movie'),
        }),
      },
      responses: {
        200: { description: 'Updated TitleDetail with audience reception summary', content: { 'application/json': { schema: TitleDetailSchema } } },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { force, refresh, media_type } = c.req.valid('query')
      const llm = providerFromSettings(runtime, 'reception', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      let title = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) title = await ensureTitle(runtime.db, requireTmdb(runtime), tmdb_id, media_type)
      await generateAudienceReception(runtime, title, llm, {
        tmdb: getTmdbClient(runtime),
        force: Boolean(force || refresh),
      })
      const refreshed = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()!
      return c.json(await buildTitleDetail(user, refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/why',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({
          force: z.coerce.boolean().optional(),
          refresh: z.coerce.boolean().optional(),
          media_type: MediaTypeSchema.default('movie'),
        }),
      },
      responses: {
        200: {
          description: 'Updated TitleDetail with personalized explanation, themes, and family watchability',
          content: { 'application/json': { schema: TitleDetailSchema } },
        },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { force, refresh, media_type } = c.req.valid('query')
      const llm = providerFromSettings(runtime, 'why', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      let title = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) title = await ensureTitle(runtime.db, requireTmdb(runtime), tmdb_id, media_type)
      const rec = runtime.db
        .select()
        .from(recommendations)
        .where(
          and(
            eq(recommendations.user_id, user.id),
            eq(recommendations.media_type, media_type),
            eq(recommendations.tmdb_id, tmdb_id),
          ),
        )
        .get()
      await explainTitle(runtime.db, user.id, title, llm, {
        match: rec?.score ?? null,
        reasons: rec?.reasons ?? [],
        refresh: Boolean(force || refresh),
      })
      const updated = runtime.db.select().from(titles).where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id))).get()!
      return c.json(await buildTitleDetail(user, updated), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/clash',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ refresh: z.coerce.boolean().optional() }),
      },
      responses: {
        200: {
          description: 'Updated TitleDetail with opinion clash analysis and hypotheses',
          content: { 'application/json': { schema: TitleDetailSchema } },
        },
        400: { description: 'Not rated', content: { 'application/json': { schema: ErrorSchema } } },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { refresh } = c.req.valid('query')
      const llm = providerFromSettings(runtime, 'clash', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      let title = runtime.db.select().from(titles).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) title = await ensureTitle(runtime.db, requireTmdb(runtime), tmdb_id)
      const seen = seenStatusFor(runtime, user.id, tmdb_id)
      if (!seen || (seen.rating === null && seen.reaction === null)) {
        throw new HTTPException(400, { message: 'Rate this film first' })
      }
      const rating =
        seen.rating ?? (seen.reaction ? (REACTION_FALLBACK[seen.reaction as ReactionKind] ?? 7.5) : 7.5)
      await explainClash(
        runtime.db,
        user.id,
        title,
        rating,
        seen.reaction,
        seen.tags,
        seen.note,
        llm,
        { refresh: Boolean(refresh) },
      )
      const updated = runtime.db.select().from(titles).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdb_id))).get()!
      return c.json(await buildTitleDetail(user, updated), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/clash/{hypothesis_id}',
      request: {
        params: z.object({
          tmdb_id: z.coerce.number().int(),
          hypothesis_id: z.string(),
        }),
        body: {
          content: {
            'application/json': { schema: z.object({ answer: z.boolean().nullable() }) },
          },
        },
      },
      responses: {
        200: {
          description: 'Updated hypotheses, model effect, and rating tags',
          content: {
            'application/json': {
              schema: z
                .object({
                  clash_hypotheses: z.array(ClashHypothesisSchema),
                  effect: z.string().nullable(),
                  tags: z.array(z.string()),
                })
                .openapi('ClashHypothesisAnswerResponse'),
            },
          },
        },
        404: { description: 'Not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id, hypothesis_id } = c.req.valid('param')
      const { answer } = c.req.valid('json')
      const title = runtime.db.select().from(titles).where(and(eq(titles.media_type, 'movie'), eq(titles.tmdb_id, tmdb_id))).get()
      if (!title) throw new HTTPException(404, { message: 'Film not found' })
      try {
        const res = answerClashHypothesis(runtime.db, user.id, title, hypothesis_id, answer)
        invalidateUserScoreCache(user.id)
        runtime.onFeedRefreshRequested?.(user.id, 'rescore')
        return c.json(res, 200)
      } catch (err) {
        throw new HTTPException(404, { message: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  const OnboardingPickSchema = z
    .object({
      tmdb_id: z.number().int(),
      title: z.string(),
      original_title: z.string(),
      original_language: z.string(),
      year: z.number().int().nullable(),
      poster_path: z.string().nullable(),
      vote_average: z.number().nullable(),
      overview: z.string(),
    })
    .openapi('OnboardingPick')

  const OnboardingPicksResponseSchema = z
    .object({
      items: z.array(OnboardingPickSchema),
      rated_count: z.number().int(),
    })
    .openapi('OnboardingPicksResponse')

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/onboarding/picks',
      request: {
        query: z.object({
          languages: z.string().optional(),
          limit: z.coerce.number().int().min(6).max(48).default(24),
          page: z.coerce.number().int().min(1).max(5).default(1),
        }),
      },
      responses: {
        200: {
          description: 'Well-known starter films balanced across chosen languages for quick cold-start rating',
          content: { 'application/json': { schema: OnboardingPicksResponseSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const { languages: rawLangs, limit, page } = c.req.valid('query')

      const existingRows = runtime.db
        .select({ tmdb_id: userTitles.tmdb_id, rating: userTitles.rating, reaction: userTitles.reaction })
        .from(userTitles)
        .where(eq(userTitles.user_id, user.id))
        .all()
      const seen = new Set<number>(existingRows.map((r) => r.tmdb_id))
      const ratedCount = existingRows.filter((r) => r.rating !== null || r.reaction !== null).length

      const parsedLangs = (rawLangs ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => /^[a-z]{2,3}$/.test(s))
      const langs = (parsedLangs.length > 0 ? parsedLangs : user.languages.length > 0 ? user.languages : ['en']).slice(0, 6)

      interface TmdbDiscoverMovie {
        id?: number
        title?: string
        original_title?: string
        original_language?: string
        release_date?: string
        poster_path?: string | null
        vote_average?: number
        overview?: string
      }

      const perLangBuckets: Array<Array<z.infer<typeof OnboardingPickSchema>>> = []
      const DISCOVER_CACHE_MS = 24 * 60 * 60 * 1000
      for (const lang of langs) {
        const minVotes = lang === 'en' ? 500 : 40
        const data = await tmdb.get<{ results?: TmdbDiscoverMovie[] }>(
          '/discover/movie',
          {
            with_original_language: lang,
            sort_by: 'vote_count.desc',
            'vote_count.gte': minVotes,
            'vote_average.gte': 6.0,
            without_genres: '99',
            include_adult: false,
            page,
          },
          DISCOVER_CACHE_MS,
        )
        const bucket: Array<z.infer<typeof OnboardingPickSchema>> = []
        for (const raw of data.results ?? []) {
          const id = Number(raw.id ?? 0)
          if (!id || seen.has(id)) continue
          const yearStr = (raw.release_date ?? '').slice(0, 4)
          const year = /^\d{4}$/.test(yearStr) ? Number.parseInt(yearStr, 10) : null
          bucket.push({
            tmdb_id: id,
            title: raw.title || raw.original_title || 'Untitled',
            original_title: raw.original_title || raw.title || 'Untitled',
            original_language: raw.original_language || lang,
            year,
            poster_path: raw.poster_path ?? null,
            vote_average: typeof raw.vote_average === 'number' ? raw.vote_average : null,
            overview: raw.overview ?? '',
          })
        }
        perLangBuckets.push(bucket)
      }

      // Round-robin interleave across languages so regional cinema isn't crowded out.
      const items: Array<z.infer<typeof OnboardingPickSchema>> = []
      const picked = new Set<number>()
      let cursor = 0
      while (items.length < limit) {
        let addedAny = false
        for (const bucket of perLangBuckets) {
          if (cursor < bucket.length && items.length < limit) {
            const candidate = bucket[cursor]
            if (candidate && !picked.has(candidate.tmdb_id)) {
              picked.add(candidate.tmdb_id)
              items.push(candidate)
            }
            addedAny = true
          }
        }
        if (!addedAny) break
        cursor++
      }

      return c.json({ items, rated_count: ratedCount }, 200)
    },
  )

  return app
}
