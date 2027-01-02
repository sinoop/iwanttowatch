import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { classifyItemType, titleKey, type MediaType } from '@iwanttowatch/core'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import {
  availability as availabilityTable,
  favoritePeople,
  libraryItems,
  recommendations,
  titles,
  userTitles,
  utcnowIso,
} from '../db'
import {
  ItemBadgeTypeSchema,
  MediaTypeSchema,
  OfferSchema,
  requireTmdb,
  requireUser,
} from '../schemas'
import { watchableOffers } from '../services/availability'
import { LOOKUP_CACHE_MS, ensureTitles } from '../services/catalog'
import { libraryOwners } from '../services/children'
import {
  getCachedSingleScore,
  invalidateUserScoreCache,
  scoreCandidateFilms,
} from '../services/feed'
import { getEffectiveRatingsWithTitles } from '../services/taste'

const FavoritePersonItemSchema = z.object({
  person_id: z.number().int(),
  name: z.string(),
  role: z.string().nullable(),
  profile_path: z.string().nullable(),
  created_at: z.string(),
})

const LearnedPersonSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    role: z.string(),
    rated_count: z.number().int(),
    average_rating: z.number(),
    loved_count: z.number().int().default(0),
    liked_count: z.number().int().default(0),
    okay_count: z.number().int().default(0),
    disliked_count: z.number().int().default(0),
    is_favorite: z.boolean().default(false),
    profile_path: z.string().nullable(),
  })
  .openapi('LearnedPerson')

const PeopleTasteOverviewSchema = z.object({
  favorites: z.array(FavoritePersonItemSchema),
  top_directors: z.array(LearnedPersonSchema),
  top_actors: z.array(LearnedPersonSchema),
})

const PersonCreditSchema = z
  .object({
    media_type: MediaTypeSchema.default('movie'),
    item_type: ItemBadgeTypeSchema.default('movie'),
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    character: z.string().nullable(),
    job: z.string().nullable(),
    department: z.string(),
    roles: z.array(z.string()),
    vote_average: z.number().nullable(),
    vote_count: z.number().int().nullable(),
    imdb_rating: z.number().nullable(),
    imdb_votes: z.number().int().nullable(),
    match: z.number().nullable(),
    popularity: z.number(),
    popularity_score: z.number(),
    user_rating: z.number().nullable(),
    user_reaction: z.string().nullable(),
    watched: z.boolean(),
    in_library: z.boolean(),
    streaming_services: z.array(z.string()),
    streaming_offers: z.array(OfferSchema),
  })
  .openapi('PersonCredit')

const PersonAffinitySchema = z
  .object({
    rated_count: z.number().int(),
    average_rating: z.number().nullable(),
    loved_count: z.number().int(),
    liked_count: z.number().int(),
    okay_count: z.number().int(),
    disliked_count: z.number().int(),
    rated_films: z.array(PersonCreditSchema),
  })
  .openapi('PersonAffinity')

const PersonDetailSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    biography: z.string(),
    profile_path: z.string().nullable(),
    birthday: z.string().nullable(),
    deathday: z.string().nullable(),
    place_of_birth: z.string().nullable(),
    known_for_department: z.string().nullable(),
    is_favorite: z.boolean(),
    affinity: PersonAffinitySchema,
    filmography: z.array(PersonCreditSchema),
  })
  .openapi('PersonDetail')

export function createPeopleRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/people/favorites',
      responses: {
        200: {
          description: 'Favorited people',
          content: { 'application/json': { schema: z.array(FavoritePersonItemSchema) } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const rows = runtime.db
        .select()
        .from(favoritePeople)
        .where(eq(favoritePeople.user_id, user.id))
        .orderBy(desc(favoritePeople.created_at))
        .all()
      return c.json(
        rows.map((r) => ({
          person_id: r.person_id,
          name: r.name,
          role: r.role,
          profile_path: r.profile_path,
          created_at: r.created_at,
        })),
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/people/taste',
      responses: {
        200: {
          description: 'Favorite and top-rated directors & actors',
          content: { 'application/json': { schema: PeopleTasteOverviewSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const favRows = runtime.db
        .select()
        .from(favoritePeople)
        .where(eq(favoritePeople.user_id, user.id))
        .orderBy(desc(favoritePeople.created_at))
        .all()
      const favIds = new Set(favRows.map((f) => f.person_id))

      const rated = getEffectiveRatingsWithTitles(runtime.db, user.id)
      type Stat = {
        name: string
        profile_path: string | null
        ratings: number[]
        loved: number
        liked: number
        okay: number
        disliked: number
      }
      const dirStats = new Map<number, Stat>()
      const actStats = new Map<number, Stat>()
      const recordStat = (
        map: Map<number, Stat>,
        person: { id: number; name: string; profile_path?: string | null },
        rating: number,
        reaction: string | null,
      ) => {
        const cur = map.get(person.id) ?? {
          name: person.name,
          profile_path: person.profile_path ?? null,
          ratings: [],
          loved: 0,
          liked: 0,
          okay: 0,
          disliked: 0,
        }
        cur.ratings.push(rating)
        if (reaction === 'loved' || (!reaction && rating >= 8.5)) cur.loved++
        else if (reaction === 'liked' || (!reaction && rating >= 7)) cur.liked++
        else if (reaction === 'okay' || (!reaction && rating >= 5)) cur.okay++
        else cur.disliked++
        map.set(person.id, cur)
      }

      for (const { entry, title } of rated) {
        if (entry.rating === null) continue
        for (const d of title.directors) recordStat(dirStats, d, entry.rating, entry.reaction)
        for (const a of title.cast.slice(0, 5)) recordStat(actStats, a, entry.rating, entry.reaction)
      }

      const rank = (map: Map<number, Stat>, role: string) =>
        [...map.entries()]
          .filter(([, s]) => s.ratings.length >= 2)
          .map(([id, s]) => ({
            id,
            name: s.name,
            role,
            rated_count: s.ratings.length,
            average_rating:
              Math.round((s.ratings.reduce((a, b) => a + b, 0) / s.ratings.length) * 10) / 10,
            loved_count: s.loved,
            liked_count: s.liked,
            okay_count: s.okay,
            disliked_count: s.disliked,
            is_favorite: favIds.has(id),
            profile_path: s.profile_path,
          }))
          .sort((a, b) => b.average_rating - a.average_rating || b.rated_count - a.rated_count)
          .slice(0, 15)

      return c.json(
        {
          favorites: favRows.map((r) => ({
            person_id: r.person_id,
            name: r.name,
            role: r.role,
            profile_path: r.profile_path,
            created_at: r.created_at,
          })),
          top_directors: rank(dirStats, 'Director'),
          top_actors: rank(actStats, 'Actor'),
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/people/{person_id}',
      request: { params: z.object({ person_id: z.coerce.number().int() }) },
      responses: {
        200: { description: 'Person details and enriched filmography', content: { 'application/json': { schema: PersonDetailSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { person_id } = c.req.valid('param')
      const tmdb = requireTmdb(runtime)
      const data = await tmdb.get<Record<string, unknown>>(
        `/person/${person_id}`,
        { append_to_response: 'combined_credits' },
        LOOKUP_CACHE_MS,
      )

      const creditsObj = (data.combined_credits ?? data.movie_credits ?? {}) as {
        cast?: Record<string, unknown>[]
        crew?: Record<string, unknown>[]
      }
      const EXCLUDED_TV_GENRE_IDS = new Set([10763, 10764, 10766, 10767])
      const merged = new Map<
        string,
        {
          media_type: MediaType
          tmdb_id: number
          title: string
          original_title: string
          year: number | null
          poster_path: string | null
          character: string | null
          job: string | null
          department: string
          roles: Set<string>
          vote_average: number | null
          vote_count: number | null
          popularity: number
          genre_ids: number[]
        }
      >()

      const upsertCredit = (raw: Record<string, unknown>, department: string, roleLabel: string) => {
        const id = Number(raw.id)
        if (!Number.isInteger(id) || id <= 0) return
        const mediaType: MediaType = raw.media_type === 'tv' ? 'tv' : 'movie'
        const genreIds = Array.isArray(raw.genre_ids) ? (raw.genre_ids as number[]).map(Number) : []
        if (mediaType === 'tv' && genreIds.some((gid) => EXCLUDED_TV_GENRE_IDS.has(gid))) return
        const dateStr =
          mediaType === 'tv'
            ? (raw.first_air_date ?? raw.release_date)
            : (raw.release_date ?? raw.first_air_date)
        const rel =
          typeof dateStr === 'string' && /^\d{4}/.test(dateStr)
            ? Number.parseInt(dateStr.slice(0, 4), 10)
            : null
        const key = titleKey(mediaType, id)
        const existing = merged.get(key)
        if (existing) {
          existing.roles.add(roleLabel)
          if (department === 'Directing' && !existing.job) existing.job = 'Director'
          if (typeof raw.character === 'string' && raw.character && !existing.character) {
            existing.character = raw.character
          }
          return
        }
        merged.set(key, {
          media_type: mediaType,
          tmdb_id: id,
          title: String(raw.title || raw.name || raw.original_title || raw.original_name || ''),
          original_title: String(
            raw.original_title || raw.original_name || raw.title || raw.name || '',
          ),
          year: rel,
          poster_path: typeof raw.poster_path === 'string' ? raw.poster_path : null,
          character: typeof raw.character === 'string' && raw.character ? raw.character : null,
          job: typeof raw.job === 'string' && raw.job ? raw.job : null,
          department,
          roles: new Set([roleLabel]),
          vote_average: typeof raw.vote_average === 'number' ? raw.vote_average : null,
          vote_count: typeof raw.vote_count === 'number' ? raw.vote_count : null,
          popularity: typeof raw.popularity === 'number' ? raw.popularity : 0,
          genre_ids: genreIds,
        })
      }

      for (const item of creditsObj.crew ?? []) {
        const job = String(item.job ?? '')
        const dept = String(item.department ?? 'Crew')
        if (job === 'Director') upsertCredit(item, 'Directing', 'Director')
        else if (dept === 'Writing') upsertCredit(item, 'Writing', 'Writer')
        else if (job === 'Producer') upsertCredit(item, 'Production', 'Producer')
      }
      for (const item of creditsObj.cast ?? []) {
        upsertCredit(item, 'Acting', 'Actor')
      }

      const creditIds = [...new Set([...merged.values()].map((c) => c.tmdb_id))]
      const titleMap = new Map(
        creditIds.length > 0
          ? runtime.db
              .select()
              .from(titles)
              .where(inArray(titles.tmdb_id, creditIds))
              .all()
              .map((t) => [titleKey(t.media_type, t.tmdb_id), t])
          : [],
      )
      const recMap = new Map(
        creditIds.length > 0
          ? runtime.db
              .select()
              .from(recommendations)
              .where(and(eq(recommendations.user_id, user.id), inArray(recommendations.tmdb_id, creditIds)))
              .all()
              .map((r) => [titleKey(r.media_type, r.tmdb_id), r.score])
          : [],
      )
      const utRows =
        creditIds.length > 0
          ? runtime.db
              .select()
              .from(userTitles)
              .where(and(eq(userTitles.user_id, user.id), inArray(userTitles.tmdb_id, creditIds)))
              .all()
          : []
      const userByKey = new Map<string, { rating: number | null; reaction: string | null; watched: boolean }>()
      for (const r of utRows) {
        const k = titleKey(r.media_type, r.tmdb_id)
        const cur = userByKey.get(k) ?? { rating: null, reaction: null, watched: false }
        if (r.rating !== null) cur.rating = r.rating
        if (r.reaction !== null) cur.reaction = r.reaction
        if (r.watched || r.rating !== null || r.reaction !== null) cur.watched = true
        userByKey.set(k, cur)
      }
      const owners = libraryOwners(runtime.db, user)
      const inLib = new Set(
        owners.length > 0 && creditIds.length > 0
          ? runtime.db
              .select({ media_type: libraryItems.media_type, tmdb_id: libraryItems.tmdb_id })
              .from(libraryItems)
              .where(and(inArray(libraryItems.user_id, owners), inArray(libraryItems.tmdb_id, creditIds)))
              .all()
              .map((r) => titleKey(r.media_type, r.tmdb_id!))
          : [],
      )
      const availMap = new Map(
        creditIds.length > 0
          ? runtime.db
              .select()
              .from(availabilityTable)
              .where(
                and(
                  inArray(availabilityTable.tmdb_id, creditIds),
                  eq(availabilityTable.region, user.region),
                ),
              )
              .all()
              .map((a) => [titleKey(a.media_type, a.tmdb_id), a])
          : [],
      )

      const ratingsForAffinity: number[] = []
      let lovedCount = 0
      let likedCount = 0
      let okayCount = 0
      let dislikedCount = 0

      const filmography = [...merged.values()].map((c) => {
        const k = titleKey(c.media_type, c.tmdb_id)
        const local = titleMap.get(k)
        const ut = userByKey.get(k)
        if (ut?.rating != null) ratingsForAffinity.push(ut.rating)
        if (ut?.reaction === 'loved') lovedCount++
        else if (ut?.reaction === 'liked') likedCount++
        else if (ut?.reaction === 'okay') okayCount++
        else if (ut?.reaction === 'disliked') dislikedCount++

        const av = availMap.get(k)
        const playable = watchableOffers(av?.offers ?? [], user.subscriptions)
        const recScore = recMap.get(k) ?? getCachedSingleScore(user.id, c.tmdb_id, c.media_type)
        const imdbVotes = local?.imdb_votes ?? null
        const voteCount = c.vote_count ?? 0
        const popularityScore =
          (imdbVotes ? Math.log10(imdbVotes + 1) * 20 : 0) +
          Math.log10(voteCount + 1) * 10 +
          Math.min(c.popularity, 100) * 0.2

        const itemType = local
          ? classifyItemType(local)
          : classifyItemType({
              media_type: c.media_type,
              genres: c.genre_ids.includes(99) ? ['Documentary'] : [],
              keywords: [],
            })

        return {
          media_type: c.media_type,
          item_type: itemType,
          tmdb_id: c.tmdb_id,
          title: c.title,
          original_title: c.original_title,
          year: c.year,
          poster_path: c.poster_path,
          character: c.character,
          job: c.job,
          department: c.department,
          roles: [...c.roles],
          vote_average: c.vote_average,
          vote_count: c.vote_count,
          imdb_rating: local?.imdb_rating ?? null,
          imdb_votes: imdbVotes,
          match: recScore !== undefined ? Math.round(recScore * 100) : null,
          popularity: c.popularity,
          popularity_score: Math.round(popularityScore * 10) / 10,
          user_rating: ut?.rating ?? null,
          user_reaction: ut?.reaction ?? null,
          watched: Boolean(ut?.watched),
          in_library: inLib.has(k),
          streaming_services: playable.map((o) => o.name),
          streaming_offers: playable,
        }
      })

      filmography.sort((a, b) => b.popularity_score - a.popularity_score)
      const ratedFilms = filmography.filter((f) => f.user_rating !== null || f.user_reaction !== null)
      const isFavorite = Boolean(
        runtime.db
          .select({ id: favoritePeople.id })
          .from(favoritePeople)
          .where(and(eq(favoritePeople.user_id, user.id), eq(favoritePeople.person_id, person_id)))
          .get(),
      )

      return c.json(
        {
          id: Number(data.id ?? person_id),
          name: String(data.name ?? ''),
          biography: String(data.biography ?? ''),
          profile_path: typeof data.profile_path === 'string' ? data.profile_path : null,
          birthday: typeof data.birthday === 'string' ? data.birthday : null,
          deathday: typeof data.deathday === 'string' ? data.deathday : null,
          place_of_birth: typeof data.place_of_birth === 'string' ? data.place_of_birth : null,
          known_for_department:
            typeof data.known_for_department === 'string' ? data.known_for_department : null,
          is_favorite: isFavorite,
          affinity: {
            rated_count: ratingsForAffinity.length,
            average_rating:
              ratingsForAffinity.length > 0
                ? Math.round(
                    (ratingsForAffinity.reduce((a, b) => a + b, 0) / ratingsForAffinity.length) * 10,
                  ) / 10
                : null,
            loved_count: lovedCount,
            liked_count: likedCount,
            okay_count: okayCount,
            disliked_count: dislikedCount,
            rated_films: ratedFilms,
          },
          filmography,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/people/{person_id}/matches',
      request: {
        params: z.object({ person_id: z.coerce.number().int() }),
        body: {
          content: {
            'application/json': {
              schema: z.object({ tmdb_ids: z.array(z.number().int()).min(1).max(20) }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Computed personal match scores for filmography entries',
          content: {
            'application/json': {
              schema: z.object({
                matches: z.array(
                  z.object({
                    tmdb_id: z.number().int(),
                    match: z.number().nullable(),
                    imdb_rating: z.number().nullable(),
                    imdb_votes: z.number().int().nullable(),
                  }),
                ),
              }),
            },
          },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_ids } = c.req.valid('json')
      const tmdb = requireTmdb(runtime)
      const ensured = await ensureTitles(runtime.db, tmdb, tmdb_ids)
      const scored = scoreCandidateFilms(runtime.db, user, tmdb_ids)
      return c.json(
        {
          matches: tmdb_ids.map((id) => {
            const s = scored.get(id)
            const t = ensured.get(id)
            return {
              tmdb_id: id,
              match: s ? Math.round(s.score * 100) : null,
              imdb_rating: t?.imdb_rating ?? null,
              imdb_votes: t?.imdb_votes ?? null,
            }
          }),
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/people/{person_id}/favorite',
      request: {
        params: z.object({ person_id: z.coerce.number().int() }),
        body: {
          content: {
            'application/json': {
              schema: z.object({
                name: z.string().max(128).nullable().optional(),
                role: z.string().max(32).nullable().optional(),
                profile_path: z.string().max(128).nullable().optional(),
              }),
            },
          },
        },
      },
      responses: {
        200: { description: 'Favorited person', content: { 'application/json': { schema: FavoritePersonItemSchema } } },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { person_id } = c.req.valid('param')
      const body = c.req.valid('json')
      const now = utcnowIso()
      const personName = body.name?.trim() || `Person ${person_id}`
      runtime.db
        .insert(favoritePeople)
        .values({
          user_id: user.id,
          person_id,
          name: personName,
          role: body.role ?? null,
          profile_path: body.profile_path ?? null,
          created_at: now,
        })
        .onConflictDoUpdate({
          target: [favoritePeople.user_id, favoritePeople.person_id],
          set: {
            name: personName,
            role: body.role ?? null,
            profile_path: body.profile_path ?? null,
          },
        })
        .run()
      invalidateUserScoreCache(user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      const row = runtime.db
        .select()
        .from(favoritePeople)
        .where(and(eq(favoritePeople.user_id, user.id), eq(favoritePeople.person_id, person_id)))
        .get()!
      return c.json(
        {
          person_id: row.person_id,
          name: row.name,
          role: row.role,
          profile_path: row.profile_path,
          created_at: row.created_at,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/people/{person_id}/favorite',
      request: { params: z.object({ person_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Unfavorited person' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { person_id } = c.req.valid('param')
      runtime.db
        .delete(favoritePeople)
        .where(and(eq(favoritePeople.user_id, user.id), eq(favoritePeople.person_id, person_id)))
        .run()
      invalidateUserScoreCache(user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      return c.body(null, 204)
    },
  )

  return app
}
