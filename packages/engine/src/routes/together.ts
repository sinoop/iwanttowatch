import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { ShareError, ShareRevoked, fetchShare, moodsFor, parseShare } from '@iwanttowatch/core'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import {
  availability as availabilityTable,
  groupShortlist,
  guests,
  libraryItems,
  tasteShares,
  titles,
  users,
  utcnowIso,
} from '../db'
import {
  ErrorSchema,
  ImdbScoreSchema,
  PlatformCountSchema,
  TitleAvailabilitySchema,
  imdbScoreOf,
  readMultipartForm,
  requireAdult,
  requireTmdb,
  requireUser,
} from '../schemas'
import { isAvailabilityStale, otherOffers, watchableOffers } from '../services/availability'
import { ensureTitle, rowToTitleRecord } from '../services/catalog'
import {
  groupPicks,
  guestMember,
  localMember,
  newShareToken,
  shareOwner,
  sharedProfile,
  storeShare,
  type TogetherMember,
} from '../services/together'

const GuestOutSchema = z
  .object({
    id: z.number().int(),
    name: z.string(),
    from_card: z.boolean(),
    ratings: z.number().int(),
    fetched_at: z.string(),
    error: z.string().nullable(),
  })
  .openapi('GuestOut')

const ShareOutSchema = z
  .object({
    token: z.string().nullable(),
  })
  .openapi('ShareOut')

const TogetherOptionsSchema = z
  .object({
    household: z.array(
      z.object({
        id: z.number().int(),
        name: z.string(),
        max_certificate: z.string().nullable(),
      }),
    ),
    guests: z.array(GuestOutSchema),
    share: ShareOutSchema,
  })
  .openapi('TogetherOptions')

const GroupItemSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    original_language: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    status: z.string().nullable(),
    runtime: z.number().int().nullable(),
    certificate: z.string().nullable(),
    poster_path: z.string().nullable(),
    genres: z.array(z.string()),
    moods: z.array(z.string()),
    match: z.number(),
    matches: z.array(z.object({ key: z.string(), name: z.string(), match: z.number() })),
    reasons: z.array(z.string()),
    availability: TitleAvailabilitySchema,
    imdb: ImdbScoreSchema.nullable(),
    shortlisted_by: z.string().nullable(),
    assigned_children: z.array(z.number().int()),
  })
  .openapi('GroupItem')

const GroupPageSchema = z
  .object({
    total: z.number().int(),
    items: z.array(GroupItemSchema),
    platforms: z.array(PlatformCountSchema),
    shortlist_count: z.number().int(),
  })
  .openapi('GroupPage')

export function createTogetherRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/together',
      responses: {
        200: {
          description: 'Household members, guests, and share link status',
          content: { 'application/json': { schema: TogetherOptionsSchema } },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const household = runtime.db.select().from(users).orderBy(asc(users.id)).all()
      const guestRows = runtime.db
        .select()
        .from(guests)
        .where(eq(guests.owner_id, user.id))
        .orderBy(asc(guests.id))
        .all()
      const shareRow = runtime.db
        .select()
        .from(tasteShares)
        .where(eq(tasteShares.user_id, user.id))
        .get()
      return c.json(
        {
          household: household.map((u) => ({
            id: u.id,
            name: u.display_name,
            max_certificate: u.max_certificate,
          })),
          guests: guestRows.map((g) => ({
            id: g.id,
            name: g.name,
            from_card: g.link === null,
            ratings: g.labels.length,
            fetched_at: g.fetched_at,
            error: g.error,
          })),
          share: { token: shareRow?.token ?? null },
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/together/picks',
      request: {
        query: z.object({
          users: z
            .union([z.array(z.coerce.number().int()), z.coerce.number().int(), z.string()])
            .optional(),
          guests: z
            .union([z.array(z.coerce.number().int()), z.coerce.number().int(), z.string()])
            .optional(),
          user_ids: z.string().optional(),
          guest_ids: z.string().optional(),
          available_only: z.coerce.boolean().optional(),
          unavailable_only: z.coerce.boolean().optional(),
          platforms: z.union([z.array(z.string()), z.string()]).optional(),
          shortlist: z.coerce.boolean().optional(),
          shortlisted: z.coerce.boolean().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(24),
          offset: z.coerce.number().int().min(0).default(0),
        }),
      },
      responses: {
        200: { description: 'Group picks', content: { 'application/json': { schema: GroupPageSchema } } },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const q = c.req.valid('query')
      const parseIntList = (val: unknown, queryAll: string[]): number[] => {
        const out: number[] = []
        const push = (v: unknown) => {
          if (Array.isArray(v)) {
            for (const x of v) push(x)
          } else if (typeof v === 'number') {
            if (Number.isInteger(v) && v > 0) out.push(v)
          } else if (typeof v === 'string') {
            for (const s of v.split(',')) {
              const n = Number.parseInt(s.trim(), 10)
              if (Number.isInteger(n) && n > 0) out.push(n)
            }
          }
        }
        push(val)
        for (const s of queryAll) push(s)
        return [...new Set(out)]
      }
      const parsedUserIds = parseIntList(q.users ?? q.user_ids, c.req.queries('users') ?? [])
      const selectedUserIds = parsedUserIds.length > 0 ? parsedUserIds : [user.id]
      const selectedGuestIds = parseIntList(q.guests ?? q.guest_ids, c.req.queries('guests') ?? [])

      const memberUsers = runtime.db
        .select()
        .from(users)
        .where(inArray(users.id, selectedUserIds))
        .all()
      const memberGuests =
        selectedGuestIds.length > 0
          ? runtime.db
              .select()
              .from(guests)
              .where(and(eq(guests.owner_id, user.id), inArray(guests.id, selectedGuestIds)))
              .all()
          : []

      const members: TogetherMember[] = [
        ...memberUsers.map((u) => localMember(runtime.db, u)),
        ...memberGuests.map(guestMember),
      ]

      const savedRows = runtime.db.select().from(groupShortlist).all()
      const savedByMap = new Map<number, string>()
      const allUsersMap = new Map(
        runtime.db
          .select({ id: users.id, display_name: users.display_name })
          .from(users)
          .all()
          .map((u) => [u.id, u.display_name]),
      )
      for (const s of savedRows) {
        savedByMap.set(s.tmdb_id, allUsersMap.get(s.added_by) ?? 'Someone')
      }

      let picks = groupPicks(
        runtime.db,
        selectedUserIds,
        members,
        savedRows.map((s) => s.tmdb_id),
      )
      if (q.shortlist || q.shortlisted) {
        picks = picks.filter((p) => savedByMap.has(p.tmdb_id))
      }

      const page = picks.slice(q.offset, q.offset + q.limit)
      const pageIds = page.map((p) => p.tmdb_id)
      const titleMap = new Map(
        pageIds.length > 0
          ? runtime.db
              .select()
              .from(titles)
              .where(inArray(titles.tmdb_id, pageIds))
              .all()
              .map((t) => [t.tmdb_id, t])
          : [],
      )
      const availMap = new Map(
        pageIds.length > 0
          ? runtime.db
              .select()
              .from(availabilityTable)
              .where(
                and(
                  inArray(availabilityTable.tmdb_id, pageIds),
                  eq(availabilityTable.region, user.region),
                ),
              )
              .all()
              .map((a) => [a.tmdb_id, a])
          : [],
      )
      const onJellyfin = new Set(
        pageIds.length > 0
          ? runtime.db
              .select({ tmdb_id: libraryItems.tmdb_id })
              .from(libraryItems)
              .where(inArray(libraryItems.tmdb_id, pageIds))
              .all()
              .map((r) => r.tmdb_id!)
          : [],
      )

      const percent = (v: number) => Math.min(Math.max(Math.round(v * 100), 1), 99)
      const platformCounts = new Map<
        string,
        { name: string; logo_path: string | null; count: number; free: boolean }
      >()

      const items = page
        .map((p) => {
          const t = titleMap.get(p.tmdb_id)
          if (!t) return null
          const av = availMap.get(p.tmdb_id)
          const allOffers = av?.offers ?? []
          const playable = watchableOffers(allOffers, user.subscriptions)
          const jf = onJellyfin.has(t.tmdb_id)
          if (jf) {
            const cur = platformCounts.get('jellyfin') ?? {
              name: 'Jellyfin',
              logo_path: null,
              count: 0,
              free: false,
            }
            cur.count++
            platformCounts.set('jellyfin', cur)
          }
          for (const o of playable) {
            const key = String(o.provider_id)
            const cur = platformCounts.get(key) ?? {
              name: o.name,
              logo_path: o.logo_path ?? null,
              count: 0,
              free: o.kind === 'free' || o.kind === 'ads',
            }
            cur.count++
            platformCounts.set(key, cur)
          }
          const avgMatch =
            p.matches.length > 0
              ? p.matches.reduce((sum, m) => sum + m, 0) / p.matches.length
              : p.score
          return {
            tmdb_id: t.tmdb_id,
            title: t.title,
            original_title: t.original_title,
            original_language: t.original_language,
            year: t.year,
            release_date: t.release_date,
            status: t.status,
            runtime: t.runtime,
            certificate: t.certifications[user.region] ?? null,
            poster_path: t.poster_path,
            genres: t.genres,
            moods: moodsFor(rowToTitleRecord(t)),
            match: percent(avgMatch),
            matches: members.map((m, idx) => ({
              key: m.key,
              name: m.name,
              match: percent(p.matches[idx] ?? 0),
            })),
            reasons: p.reasons,
            availability: {
              tmdb_id: t.tmdb_id,
              on_jellyfin: jf,
              offers: playable,
              other_offers: otherOffers(allOffers, user.subscriptions),
              link: av?.link ?? null,
              checked_at: av?.checked_at ?? null,
              stale: av ? isAvailabilityStale(av.checked_at) : false,
              in_theaters: false,
            },
            imdb: imdbScoreOf(t),
            shortlisted_by: savedByMap.get(t.tmdb_id) ?? null,
            assigned_children: [] as number[],
          }
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)

      return c.json(
        {
          total: picks.length,
          items,
          platforms: [...platformCounts.entries()]
            .sort((a, b) => b[1].count - a[1].count)
            .map(([key, info]) => ({
              key,
              name: info.name,
              logo_path: info.logo_path,
              count: info.count,
              free: info.free,
            })),
          shortlist_count: savedRows.length,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/together/shortlist/{tmdb_id}',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Added to group shortlist' } },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const exists = runtime.db.select().from(titles).where(eq(titles.tmdb_id, tmdb_id)).get()
      if (!exists) {
        const tmdb = requireTmdb(runtime)
        await ensureTitle(runtime.db, tmdb, tmdb_id)
      }
      runtime.db
        .insert(groupShortlist)
        .values({ tmdb_id, added_by: user.id, added_at: utcnowIso() })
        .onConflictDoNothing()
        .run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/together/shortlist/{tmdb_id}',
      request: { params: z.object({ tmdb_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Removed from group shortlist' } },
    }),
    (c) => {
      requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      runtime.db.delete(groupShortlist).where(eq(groupShortlist.tmdb_id, tmdb_id)).run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/guests',
      request: {
        body: {
          content: {
            'application/json': {
              schema: z.object({ name: z.string().trim().min(1).max(64), link: z.string().url() }),
            },
          },
        },
      },
      responses: {
        201: { description: 'Added guest from link', content: { 'application/json': { schema: GuestOutSchema } } },
        400: { description: 'Invalid share link', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const tmdb = requireTmdb(runtime)
      const { name, link } = c.req.valid('json')
      let data
      try {
        data = await fetchShare(link, runtime.fetchFn)
      } catch (err) {
        if (err instanceof ShareRevoked || err instanceof ShareError) {
          throw new HTTPException(400, { message: err.message })
        }
        throw err
      }
      const created = runtime.db
        .insert(guests)
        .values({
          owner_id: user.id,
          name,
          link,
          labels: [],
          seen: [],
          fetched_at: utcnowIso(),
          error: null,
        })
        .returning()
        .get()!
      await storeShare(runtime.db, tmdb, created.id, data)
      const refreshed = runtime.db.select().from(guests).where(eq(guests.id, created.id)).get()!
      return c.json(
        {
          id: refreshed.id,
          name: refreshed.name,
          from_card: refreshed.link === null,
          ratings: refreshed.labels.length,
          fetched_at: refreshed.fetched_at,
          error: refreshed.error,
        },
        201,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/guests/card',
      request: {
        body: {
          content: {
            'multipart/form-data': {
              schema: z.object({
                name: z.string(),
                file: z.any().openapi({ type: 'string', format: 'binary' }),
              }),
            },
          },
        },
      },
      responses: {
        201: { description: 'Added guest from taste card', content: { 'application/json': { schema: GuestOutSchema } } },
        400: { description: 'Invalid taste card', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const tmdb = requireTmdb(runtime)
      const form = await readMultipartForm(c)
      const name = (form.fields.name ?? '').trim()
      const file = form.files.file
      if (!name || !file) {
        throw new HTTPException(400, { message: 'Name and taste card file are required' })
      }
      let data
      try {
        data = parseShare(JSON.parse(await file.text()))
      } catch (err) {
        throw new HTTPException(400, {
          message: err instanceof ShareError ? err.message : "This isn't an iWantToWatch taste card",
        })
      }
      const created = runtime.db
        .insert(guests)
        .values({
          owner_id: user.id,
          name: name.slice(0, 64),
          link: null,
          labels: [],
          seen: [],
          fetched_at: utcnowIso(),
          error: null,
        })
        .returning()
        .get()!
      await storeShare(runtime.db, tmdb, created.id, data)
      const refreshed = runtime.db.select().from(guests).where(eq(guests.id, created.id)).get()!
      return c.json(
        {
          id: refreshed.id,
          name: refreshed.name,
          from_card: true,
          ratings: refreshed.labels.length,
          fetched_at: refreshed.fetched_at,
          error: refreshed.error,
        },
        201,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/guests/{guest_id}',
      request: { params: z.object({ guest_id: z.coerce.number().int() }) },
      responses: { 204: { description: 'Deleted guest' } },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const { guest_id } = c.req.valid('param')
      runtime.db
        .delete(guests)
        .where(and(eq(guests.id, guest_id), eq(guests.owner_id, user.id)))
        .run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/me/share',
      responses: {
        200: { description: 'Created or rotated taste share token', content: { 'application/json': { schema: ShareOutSchema } } },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const token = newShareToken()
      const created_at = utcnowIso()
      runtime.db
        .insert(tasteShares)
        .values({ user_id: user.id, token, created_at })
        .onConflictDoUpdate({ target: tasteShares.user_id, set: { token, created_at } })
        .run()
      return c.json({ token }, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/me/share',
      responses: { 204: { description: 'Revoked taste share link' } },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      runtime.db.delete(tasteShares).where(eq(tasteShares.user_id, user.id)).run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/taste-card',
      responses: {
        200: {
          description: 'Downloadable anonymous taste card JSON',
          content: {
            'application/json': {
              schema: z.object({
                format: z.literal('iwanttowatch-taste'),
                version: z.literal(1),
                labels: z.array(
                  z.object({
                    tmdb_id: z.number().int(),
                    value: z.number(),
                    weight: z.number(),
                    explicit: z.boolean(),
                  }),
                ),
                seen: z.array(z.number().int()),
              }),
            },
          },
        },
      },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      c.header('Content-Disposition', `attachment; filename="taste-card-${user.username}.json"`)
      return c.json(sharedProfile(runtime.db, user.id), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/shared/{token}',
      request: { params: z.object({ token: z.string() }) },
      responses: {
        200: {
          description: 'Public anonymous taste profile by share token',
          content: {
            'application/json': {
              schema: z.object({
                format: z.literal('iwanttowatch-taste'),
                version: z.literal(1),
                labels: z.array(
                  z.object({
                    tmdb_id: z.number().int(),
                    value: z.number(),
                    weight: z.number(),
                    explicit: z.boolean(),
                  }),
                ),
                seen: z.array(z.number().int()),
              }),
            },
          },
        },
        404: { description: 'Share token not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      const { token } = c.req.valid('param')
      const ownerId = shareOwner(runtime.db, token)
      if (ownerId === null) throw new HTTPException(404, { message: 'Share link not found' })
      return c.json(sharedProfile(runtime.db, ownerId), 200)
    },
  )

  return app
}
