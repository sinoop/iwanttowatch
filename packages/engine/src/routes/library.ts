import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  MIN_RATINGS_FOR_PERSONA,
  REACTION_FALLBACK,
  REACTION_PERCENTILES,
  TAGS,
  ratingToReaction,
  scoreRated,
  type ReactionKind,
} from '@iwanttowatch/core'
import { eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import {
  declutterMarks,
  favoritePeople,
  outlierReviews,
  personas,
  titles,
  utcnowIso,
} from '../db'
import {
  CandidateSchema,
  ClashHypothesisSchema,
  ErrorSchema,
  LanguageCountSchema,
  requireTmdb,
  requireUser,
} from '../schemas'
import {
  rowToTitleRecord,
  searchCatalogAi,
  searchCatalogAll,
  searchMovies,
} from '../services/catalog'
import { invalidateUserScoreCache, userLabels } from '../services/feed'
import { llmOrder, providerFromSettings } from '../services/llm'
import {
  againstTheGrainProfile,
  findDivergentRatings,
  generatePersona,
  getEffectiveRatingsWithTitles,
  ratingCount,
} from '../services/taste'

const TagOptionSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    positive: z.boolean(),
  })
  .openapi('TagOption')

const RatedTitleSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    rating: z.number().nullable(),
    rated_at: z.string().nullable(),
    source: z.string(),
    favorite: z.boolean(),
    reaction: z.string().nullable(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
    match: z.number().nullable(),
  })
  .openapi('RatedTitle')

const RatingsPageSchema = z
  .object({
    total: z.number().int(),
    total_unfiltered: z.number().int(),
    items: z.array(RatedTitleSchema),
    languages: z.array(LanguageCountSchema),
    genres: z.array(z.string()),
    decades: z.array(z.number().int()),
    tags: z.array(z.string()),
    reactions: z.record(z.string(), z.number().int()),
    top_people: z.array(z.string()),
    has_notes_count: z.number().int(),
    marked_count: z.number().int(),
  })
  .openapi('RatingsPage')

const DivergentTitleSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    user_rating: z.number(),
    consensus_rating: z.number(),
    vote_count: z.number().int(),
    divergence: z.number(),
    reaction: z.string().nullable(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
    clash: z.string().nullable(),
    clash_hypotheses: z.array(ClashHypothesisSchema),
  })
  .openapi('DivergentTitle')

const AgainstTheGrainResponseSchema = z.object({
  score: z.number().int(),
  archetype: z.string(),
  summary: z.string(),
  total_compared: z.number().int(),
  divergent_count: z.number().int(),
  items: z.array(DivergentTitleSchema),
})

const OutlierTitleSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    genres: z.array(z.string()),
    user_rating: z.number(),
    reaction: z.string(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
    predicted_match: z.number().int(),
    divergence: z.number().int(),
    outlier_type: z.string(),
    liked_tags: z.array(TagOptionSchema),
    disliked_tags: z.array(TagOptionSchema),
  })
  .openapi('OutlierTitle')

const OutliersOutSchema = z.object({
  total: z.number().int(),
  items: z.array(OutlierTitleSchema),
})

const SearchPersonSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  profile_path: z.string().nullable(),
  known_for_department: z.string().nullable(),
  known_for: z.array(CandidateSchema),
  why: z.string().optional(),
})

const SearchCatalogOutSchema = z.object({
  movies: z.array(CandidateSchema),
  people: z.array(SearchPersonSchema),
})

const PersonaOutSchema = z
  .object({
    text: z.string().nullable(),
    generated_at: z.string().nullable(),
    based_on_ratings: z.number().int(),
    current_ratings: z.number().int(),
    min_ratings: z.number().int(),
    llm_configured: z.boolean(),
    refreshing: z.boolean(),
  })
  .openapi('PersonaOut')

export function createLibraryRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/ratings',
      request: {
        query: z.object({
          query: z.string().optional(),
          q: z.string().optional(),
          language: z.string().optional(),
          genre: z.string().optional(),
          person: z.string().optional(),
          decade: z.coerce.number().int().optional(),
          year_min: z.coerce.number().int().optional(),
          year_max: z.coerce.number().int().optional(),
          reaction: z.string().optional(),
          tag: z.string().optional(),
          watch_on: z.string().optional(),
          has_note: z.coerce.boolean().optional(),
          has_notes: z.coerce.boolean().optional(),
          favorite: z.coerce.boolean().optional(),
          marked: z.coerce.boolean().optional(),
          sort: z.string().default('recent'),
          limit: z.coerce.number().int().min(1).max(200).default(48),
          offset: z.coerce.number().int().min(0).default(0),
        }),
      },
      responses: {
        200: { description: 'Paginated user ratings', content: { 'application/json': { schema: RatingsPageSchema } } },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const q = c.req.valid('query')
      const all = getEffectiveRatingsWithTitles(runtime.db, user.id)
      const markedSet = new Set(
        runtime.db
          .select({ tmdb_id: declutterMarks.tmdb_id })
          .from(declutterMarks)
          .where(eq(declutterMarks.user_id, user.id))
          .all()
          .map((r) => r.tmdb_id),
      )

      const langCounts = new Map<string, number>()
      const genresSet = new Set<string>()
      const decadesSet = new Set<number>()
      const tagsSet = new Set<string>()
      const reactionsCount: Record<string, number> = { loved: 0, liked: 0, okay: 0, disliked: 0 }
      const peopleMap = new Map<number, { name: string; count: number }>()
      let hasNotesCount = 0
      let markedCount = 0

      for (const { entry, title } of all) {
        if (title.original_language) {
          langCounts.set(title.original_language, (langCounts.get(title.original_language) ?? 0) + 1)
        }
        for (const g of title.genres) genresSet.add(g)
        if (title.year) decadesSet.add(Math.floor(title.year / 10) * 10)
        for (const t of entry.tags) tagsSet.add(t)
        const rx = entry.reaction ?? (entry.rating !== null ? ratingToReaction(entry.rating) : null)
        if (rx && rx in reactionsCount) reactionsCount[rx] = (reactionsCount[rx] ?? 0) + 1
        if (entry.note && entry.note.trim()) hasNotesCount++
        if (markedSet.has(title.tmdb_id)) markedCount++
        for (const p of [...title.directors.slice(0, 2), ...title.cast.slice(0, 3)]) {
          const cur = peopleMap.get(p.id)
          if (cur) cur.count++
          else peopleMap.set(p.id, { name: p.name, count: 1 })
        }
      }

      const needle = (q.query ?? q.q)?.trim().toLowerCase() ?? ''
      const personNeedle = q.person?.trim().toLowerCase() ?? ''
      const filtered = all.filter(({ entry, title }) => {
        if (needle) {
          const hay = `${title.title} ${title.original_title} ${entry.note ?? ''}`.toLowerCase()
          if (!hay.includes(needle)) return false
        }
        if (personNeedle) {
          const names = [...title.directors, ...title.cast].map((p) => p.name.toLowerCase())
          if (!names.some((n) => n.includes(personNeedle))) return false
        }
        if (q.language && title.original_language !== q.language) return false
        if (q.genre && !title.genres.includes(q.genre)) return false
        if (q.decade != null && (!title.year || Math.floor(title.year / 10) * 10 !== q.decade)) {
          return false
        }
        if (q.year_min != null && (!title.year || title.year < q.year_min)) return false
        if (q.year_max != null && (!title.year || title.year > q.year_max)) return false
        if (q.reaction) {
          const rx = entry.reaction ?? (entry.rating !== null ? ratingToReaction(entry.rating) : null)
          if (rx !== q.reaction) return false
        }
        if (q.tag && !entry.tags.includes(q.tag)) return false
        if ((q.has_note || q.has_notes) && !(entry.note && entry.note.trim())) return false
        if (q.favorite && !entry.favorite) return false
        if (q.marked && !markedSet.has(title.tmdb_id)) return false
        return true
      })

      filtered.sort((a, b) => {
        if (q.sort === 'highest') return (b.entry.rating ?? 0) - (a.entry.rating ?? 0)
        if (q.sort === 'lowest') return (a.entry.rating ?? 0) - (b.entry.rating ?? 0)
        if (q.sort === 'title') return a.title.title.localeCompare(b.title.title)
        if (q.sort === 'year') return (b.title.year ?? 0) - (a.title.year ?? 0)
        return (b.entry.rated_at ?? b.entry.updated_at).localeCompare(
          a.entry.rated_at ?? a.entry.updated_at,
        )
      })

      const page = filtered.slice(q.offset, q.offset + q.limit)
      const labels = userLabels(runtime.db, user.id)
      const ratedTitleMap = new Map(all.map(({ title }) => [title.tmdb_id, rowToTitleRecord(title)]))
      const favIds = runtime.db
        .select({ person_id: favoritePeople.person_id })
        .from(favoritePeople)
        .where(eq(favoritePeople.user_id, user.id))
        .all()
        .map((r) => r.person_id)
      const predictedMap =
        page.length > 0 && labels.length > 0
          ? scoreRated(ratedTitleMap, labels, {
              birthYear: user.birth_year,
              favoritePeople: favIds,
            })
          : new Map<number, number>()
      return c.json(
        {
          total: filtered.length,
          total_unfiltered: all.length,
          items: page.map(({ entry, title }) => {
            const pred = predictedMap.get(title.tmdb_id)
            return {
              tmdb_id: title.tmdb_id,
              title: title.title,
              original_title: title.original_title,
              original_language: title.original_language,
              year: title.year,
              poster_path: title.poster_path,
              rating: entry.rating,
              rated_at: entry.rated_at,
              source: entry.source,
              favorite: entry.favorite,
              reaction:
                entry.reaction ?? (entry.rating !== null ? ratingToReaction(entry.rating) : null),
              tags: entry.tags,
              note: entry.note,
              match:
                pred !== undefined ? Math.min(Math.max(Math.round(pred * 100), 1), 99) : null,
            }
          }),
          languages: [...langCounts.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([language, count]) => ({ language, count })),
          genres: [...genresSet].sort(),
          decades: [...decadesSet].sort((a, b) => b - a),
          tags: [...tagsSet].sort(),
          reactions: reactionsCount,
          top_people: [...peopleMap.entries()]
            .sort((a, b) => b[1].count - a[1].count)
            .slice(0, 12)
            .map(([, info]) => info.name),
          has_notes_count: hasNotesCount,
          marked_count: markedCount,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/divergent-ratings',
      request: {
        query: z.object({
          threshold: z.coerce.number().default(1.5),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
      responses: {
        200: {
          description: 'Divergent ratings',
          content: { 'application/json': { schema: z.array(DivergentTitleSchema) } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { threshold, limit } = c.req.valid('query')
      return c.json(findDivergentRatings(runtime.db, user.id, { threshold, limit }), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/against-the-grain',
      request: {
        query: z.object({
          threshold: z.coerce.number().default(1.5),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
      responses: {
        200: {
          description: 'Against the grain profile',
          content: { 'application/json': { schema: AgainstTheGrainResponseSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { threshold, limit } = c.req.valid('query')
      return c.json(againstTheGrainProfile(runtime.db, user.id, { threshold, limit }), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/ratings/outliers',
      request: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(100).default(25),
        }),
      },
      responses: {
        200: { description: 'Outlier ratings', content: { 'application/json': { schema: OutliersOutSchema } } },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { limit } = c.req.valid('query')
      const rows = getEffectiveRatingsWithTitles(runtime.db, user.id)
      const labels = userLabels(runtime.db, user.id)
      const confirmed = new Set(
        runtime.db
          .select({ tmdb_id: outlierReviews.tmdb_id })
          .from(outlierReviews)
          .where(eq(outlierReviews.user_id, user.id))
          .all()
          .map((r) => r.tmdb_id),
      )
      const favIds = runtime.db
        .select({ person_id: favoritePeople.person_id })
        .from(favoritePeople)
        .where(eq(favoritePeople.user_id, user.id))
        .all()
        .map((r) => r.person_id)

      const allTitles = new Map(
        runtime.db
          .select()
          .from(titles)
          .all()
          .map((t) => [t.tmdb_id, rowToTitleRecord(t)]),
      )
      const predicted = scoreRated(allTitles, labels, {
        birthYear: user.birth_year,
        favoritePeople: favIds,
      })

      const outliers = rows
        .filter(({ entry }) => !confirmed.has(entry.tmdb_id) && predicted.has(entry.tmdb_id))
        .map(({ entry, title }) => {
          const rx = (entry.reaction ??
            (entry.rating !== null ? ratingToReaction(entry.rating) : 'liked')) as ReactionKind
          const actual = REACTION_PERCENTILES[rx] ?? 0.7
          const pred = predicted.get(entry.tmdb_id)!
          const diffPct = Math.round((actual - pred) * 100)
          const gap = Math.abs(diffPct)
          const userRating = entry.rating ?? REACTION_FALLBACK[rx] ?? 7.5
          const outlierType =
            diffPct > 0
              ? 'loved_low_match'
              : rx === 'disliked'
                ? 'disliked_high_match'
                : 'mixed_high_match'
          return {
            tmdb_id: title.tmdb_id,
            title: title.title,
            original_title: title.original_title,
            original_language: title.original_language,
            year: title.year,
            poster_path: title.poster_path,
            genres: title.genres,
            user_rating: userRating,
            reaction: rx,
            tags: entry.tags,
            note: entry.note,
            predicted_match: Math.round(pred * 100),
            divergence: gap,
            outlier_type: outlierType,
            liked_tags: TAGS.filter((t) => t.positive),
            disliked_tags: TAGS.filter((t) => !t.positive),
          }
        })
        .filter((o) => o.divergence >= 25)
        .sort((a, b) => b.divergence - a.divergence)

      return c.json({ total: outliers.length, items: outliers.slice(0, limit) }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/ratings/outliers/{tmdb_id}/confirm',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Confirmed outlier rating' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      runtime.db
        .insert(outlierReviews)
        .values({ user_id: user.id, tmdb_id, reviewed_at: utcnowIso() })
        .onConflictDoNothing()
        .run()
      invalidateUserScoreCache(user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/catalog/search',
      request: {
        query: z.object({
          query: z.string().min(1).optional(),
          q: z.string().min(1).optional(),
          year: z.coerce.number().int().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Movie search results',
          content: { 'application/json': { schema: z.array(CandidateSchema) } },
        },
      },
    }),
    async (c) => {
      requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const { query, q, year } = c.req.valid('query')
      const text = (query ?? q ?? '').trim()
      if (!text) return c.json([], 200)
      return c.json(await searchMovies(tmdb, text, year ?? null), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/catalog/search-all',
      request: {
        query: z.object({
          query: z.string().min(1).optional(),
          q: z.string().min(1).optional(),
          year: z.coerce.number().int().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Combined movies and people search',
          content: { 'application/json': { schema: SearchCatalogOutSchema } },
        },
      },
    }),
    async (c) => {
      requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const { query, q, year } = c.req.valid('query')
      const text = (query ?? q ?? '').trim()
      if (!text) return c.json({ movies: [], people: [] }, 200)
      return c.json(await searchCatalogAll(tmdb, text, year ?? null), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/catalog/search-ai',
      request: {
        body: { content: { 'application/json': { schema: z.object({ query: z.string().min(1) }) } } },
      },
      responses: {
        200: {
          description: 'AI-resolved movies and people search',
          content: { 'application/json': { schema: SearchCatalogOutSchema } },
        },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const llm = providerFromSettings(runtime, 'ask', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      const { query } = c.req.valid('json')
      return c.json(await searchCatalogAi(llm, tmdb, query), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/persona',
      responses: {
        200: { description: 'User taste persona', content: { 'application/json': { schema: PersonaOutSchema } } },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const current = ratingCount(runtime.db, user.id)
      const row = runtime.db.select().from(personas).where(eq(personas.user_id, user.id)).get()
      return c.json(
        {
          text: row?.text ?? null,
          generated_at: row?.generated_at ?? null,
          based_on_ratings: row?.rating_count ?? 0,
          current_ratings: current,
          min_ratings: MIN_RATINGS_FOR_PERSONA,
          llm_configured: llmOrder(runtime.db).length > 0,
          refreshing: false,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/me/persona',
      responses: {
        200: { description: 'Regenerated persona', content: { 'application/json': { schema: PersonaOutSchema } } },
        400: { description: 'Too few ratings', content: { 'application/json': { schema: ErrorSchema } } },
        503: { description: 'AI not configured', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const llm = providerFromSettings(runtime, 'persona', user.id)
      if (!llm) throw new HTTPException(503, { message: 'Configure an AI provider in Settings first' })
      try {
        const res = await generatePersona(runtime.db, user.id, llm)
        return c.json(
          {
            text: res.text,
            generated_at: res.generated_at,
            based_on_ratings: res.rating_count,
            current_ratings: res.rating_count,
            min_ratings: MIN_RATINGS_FOR_PERSONA,
            llm_configured: true,
            refreshing: false,
          },
          200,
        )
      } catch (err) {
        throw new HTTPException(400, { message: err instanceof Error ? err.message : String(err) })
      }
    },
  )

  return app
}
