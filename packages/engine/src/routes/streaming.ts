import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { titleKey } from '@iwanttowatch/core'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import {
  availability as availabilityTable,
  libraryItems,
  scopedFeedItems,
  shortlist,
  titles,
  users,
} from '../db'
import {
  ImdbScoreSchema,
  OfferSchema,
  RegionCodeSchema,
  TitleAvailabilitySchema,
  imdbScoreOf,
  requireAdult,
  requireTmdb,
  requireUser,
} from '../schemas'
import {
  getAvailability,
  isAvailabilityStale,
  otherOffers,
  providerCatalogue,
  streamingRegions,
  watchableOffers,
} from '../services/availability'
import { libraryOwners } from '../services/children'
import { buildScopedFeed, clearScopedFeed, isScopedFeedStale } from '../services/feed'

const StreamingRegionSchema = z.object({
  code: z.string(),
  name: z.string(),
})

const ProviderSchema = z
  .object({
    provider_id: z.number().int(),
    name: z.string(),
    logo_path: z.string().nullable(),
  })
  .openapi('Provider')

const StreamingUpdateSchema = z.object({
  region: RegionCodeSchema,
  subscriptions: z.array(z.number().int()).max(100),
  show_rent_buy: z.boolean().optional(),
})

const RecentlyAddedItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    poster_path: z.string().nullable(),
    genres: z.array(z.string()),
    match: z.number().nullable(),
    imdb: ImdbScoreSchema.nullable(),
    offers: z.array(OfferSchema),
    shortlisted: z.boolean(),
  })
  .openapi('RecentlyAddedItem')

const RecentlyAddedResponseSchema = z
  .object({
    items: z.array(RecentlyAddedItemSchema),
    days: z.number().int(),
    total: z.number().int(),
  })
  .openapi('RecentlyAddedResponse')

export function createStreamingRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/streaming/regions',
      responses: {
        200: {
          description: 'Supported streaming regions',
          content: { 'application/json': { schema: z.array(StreamingRegionSchema) } },
        },
      },
    }),
    async (c) => {
      requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      return c.json(await streamingRegions(tmdb), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/streaming/providers',
      request: {
        query: z.object({ region: RegionCodeSchema.optional() }),
      },
      responses: {
        200: {
          description: 'Movie streaming providers in the region',
          content: { 'application/json': { schema: z.array(ProviderSchema) } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const region = c.req.valid('query').region ?? user.region
      return c.json(await providerCatalogue(tmdb, region), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/me/streaming',
      request: {
        body: { content: { 'application/json': { schema: StreamingUpdateSchema } } },
      },
      responses: {
        200: {
          description: 'Updated streaming settings',
          content: {
            'application/json': {
              schema: z.object({
                region: z.string(),
                subscriptions: z.array(z.number().int()),
                show_rent_buy: z.boolean(),
              }),
            },
          },
        },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const body = c.req.valid('json')
      const subs = [...new Set(body.subscriptions)]
      const showRentBuy = body.show_rent_buy ?? user.show_rent_buy
      runtime.db
        .update(users)
        .set({ region: body.region, subscriptions: subs, show_rent_buy: showRentBuy })
        .where(eq(users.id, user.id))
        .run()
      clearScopedFeed(runtime.db, 'recently_added', user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'build')
      return c.json({ region: body.region, subscriptions: subs, show_rent_buy: showRentBuy }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/availability',
      request: {
        query: z.object({
          ids: z
            .union([z.array(z.coerce.number().int()), z.coerce.number().int(), z.string()])
            .optional(),
          tmdb_ids: z.string().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Availability for requested TMDb IDs',
          content: { 'application/json': { schema: z.array(TitleAvailabilitySchema) } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const tmdb = requireTmdb(runtime)
      const q = c.req.valid('query')
      const rawIds: number[] = []
      const pushRaw = (val: unknown) => {
        if (Array.isArray(val)) {
          for (const v of val) pushRaw(v)
        } else if (typeof val === 'number') {
          if (Number.isInteger(val) && val > 0) rawIds.push(val)
        } else if (typeof val === 'string') {
          for (const s of val.split(',')) {
            const n = Number.parseInt(s.trim(), 10)
            if (Number.isInteger(n) && n > 0) rawIds.push(n)
          }
        }
      }
      pushRaw(q.ids)
      pushRaw(q.tmdb_ids)
      for (const s of c.req.queries('ids') ?? []) pushRaw(s)
      const ids = [...new Set(rawIds)].slice(0, 100)
      if (ids.length === 0) return c.json([], 200)

      const availMap = await getAvailability(runtime.db, tmdb, ids, user.region)
      const owners = libraryOwners(runtime.db, user)
      const onJellyfin = new Set(
        owners.length > 0
          ? runtime.db
              .select({ tmdb_id: libraryItems.tmdb_id })
              .from(libraryItems)
              .where(
                and(
                  inArray(libraryItems.user_id, owners),
                  inArray(libraryItems.tmdb_id, ids),
                  isNotNull(libraryItems.tmdb_id),
                ),
              )
              .all()
              .map((r) => r.tmdb_id!)
          : [],
      )

      const result = ids.map((id) => {
        const av = availMap.get(id)
        const allOffers = av?.offers ?? []
        return {
          tmdb_id: id,
          on_jellyfin: onJellyfin.has(id),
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
        }
      })
      return c.json(result, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/streaming/recently-added',
      request: {
        query: z.object({
          days: z.coerce.number().int().min(1).max(30).optional(),
          limit: z.coerce.number().int().min(1).max(50).optional(),
          refresh: z.coerce.boolean().optional(),
        }),
      },
      responses: {
        200: {
          description: 'Recently added to streaming shelf',
          content: { 'application/json': { schema: RecentlyAddedResponseSchema } },
        },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { refresh, limit } = c.req.valid('query')
      let scoped = runtime.db
        .select()
        .from(scopedFeedItems)
        .where(and(eq(scopedFeedItems.user_id, user.id), eq(scopedFeedItems.scope, 'recently_added')))
        .all()
      if (
        scoped.length === 0 ||
        refresh ||
        isScopedFeedStale(runtime.db, user.id, 'recently_added')
      ) {
        await buildScopedFeed(runtime, user, 'recently_added')
        scoped = runtime.db
          .select()
          .from(scopedFeedItems)
          .where(
            and(eq(scopedFeedItems.user_id, user.id), eq(scopedFeedItems.scope, 'recently_added')),
          )
          .all()
      }
      scoped.sort((a, b) => a.rank - b.rank)
      const limited = limit ? scoped.slice(0, limit) : scoped
      const ids = [...new Set(limited.map((s) => s.tmdb_id))]
      const titleMap = new Map(
        ids.length > 0
          ? runtime.db
              .select()
              .from(titles)
              .where(inArray(titles.tmdb_id, ids))
              .all()
              .map((t) => [titleKey(t.media_type, t.tmdb_id), t])
          : [],
      )
      const availMap = new Map(
        ids.length > 0
          ? runtime.db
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
      const savedSet = new Set(
        runtime.db
          .select({ media_type: shortlist.media_type, tmdb_id: shortlist.tmdb_id })
          .from(shortlist)
          .where(eq(shortlist.user_id, user.id))
          .all()
          .map((r) => titleKey(r.media_type, r.tmdb_id)),
      )

      const items = limited
        .map((s) => {
          const k = titleKey(s.media_type, s.tmdb_id)
          const t = titleMap.get(k)
          if (!t) return null
          const av = availMap.get(k)
          const playable = watchableOffers(av?.offers ?? [], user.subscriptions)
          return {
            tmdb_id: t.tmdb_id,
            title: t.title,
            original_title: t.original_title,
            original_language: t.original_language,
            year: t.year,
            release_date: t.release_date,
            poster_path: t.poster_path,
            genres: t.genres,
            match: Math.round(s.score * 100),
            imdb: imdbScoreOf(t),
            offers: playable,
            shortlisted: savedSet.has(k),
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)

      return c.json({ items, days: user.recently_added_days, total: scoped.length }, 200)
    },
  )

  return app
}
