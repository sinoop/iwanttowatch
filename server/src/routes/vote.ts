/**
 * Guest voting rooms: hosts share a link so guests can vote on Watch Together ballots
 * without an account. Mirrors server/src/iwanttowatch/api/vote.py 1:1.
 */

import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { allowedFor, type TmdbClient } from '@iwanttowatch/core'
import {
  ErrorSchema,
  TitleAvailabilitySchema,
  ensureTitles,
  getAvailability,
  groupPicks,
  groupShortlist,
  householdMatches,
  isAvailabilityStale,
  libraryItems,
  libraryOwners,
  localMember,
  otherOffers,
  requireAdult,
  requireTmdb,
  rowToTitleRecord,
  searchMovies,
  titles,
  users,
  utcnowIso,
  voteSessions,
  voters,
  votes,
  watchableOffers,
  type AvailabilityOffer,
  type BallotEntry,
  type EngineDb,
  type EngineRuntime,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, eq, inArray, lt } from 'drizzle-orm'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { randomToken } from '../crypto'

type VoteSessionRow = typeof voteSessions.$inferSelect

export const DEFAULT_VOTE_LENGTH_MS = 24 * 3600 * 1000
export const BALLOT_SIZE = 24
export const MAX_ADDED = 12
export const MAX_VOTERS = 30
export const SEARCH_RESULTS = 8
export const DEFAULT_GUEST_REQUESTS_PER_MINUTE = 120

const ChoiceSchema = z.enum(['yes', 'maybe', 'no', 'seen'])
type Choice = z.infer<typeof ChoiceSchema>

const CHOICE_VALUE: Record<'yes' | 'maybe' | 'no', number> = {
  yes: 1.0,
  maybe: 0.5,
  no: 0.0,
}

const VoteCreateSchema = z.object({
  users: z.array(z.number().int()).min(1),
})

const TallySchema = z.object({
  yes: z.array(z.string()),
  maybe: z.array(z.string()),
  no: z.array(z.string()),
  seen: z.array(z.string()),
})

const TallyFilmSchema = z.object({
  tmdb_id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  poster_path: z.string().nullable(),
  match: z.number().int().nullable(),
  tally: TallySchema,
  score: z.number().int().nullable(),
  added: z.boolean(),
})

const VoteSessionOutSchema = z
  .object({
    token: z.string(),
    expires_at: z.string(),
    voters: z.array(z.string()),
    films: z.array(TallyFilmSchema),
  })
  .openapi('VoteSessionOut')

const BallotFilmSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    year: z.number().int().nullable(),
    release_date: z.string().nullable(),
    status: z.string().nullable(),
    runtime: z.number().int().nullable(),
    genres: z.array(z.string()),
    poster_path: z.string().nullable(),
    availability: TitleAvailabilitySchema,
  })
  .openapi('BallotFilm')

const BallotSchema = z
  .object({
    expires_at: z.string(),
    films: z.array(BallotFilmSchema),
    votes: z.record(z.string(), ChoiceSchema),
    can_add: z.boolean(),
  })
  .openapi('Ballot')

const SearchResultSchema = z.object({
  tmdb_id: z.number().int(),
  title: z.string(),
  year: z.number().int().nullable(),
  poster_path: z.string().nullable(),
  on_ballot: z.boolean(),
})

interface TitleAvailabilityOut {
  tmdb_id: number
  on_jellyfin: boolean
  offers: AvailabilityOffer[]
  other_offers: AvailabilityOffer[]
  link: string | null
  checked_at: string | null
  stale: boolean
  in_theaters: boolean
}

function shownForPlayable(place: TitleAvailabilityOut): boolean {
  return place.on_jellyfin || place.offers.length > 0
}

async function hostPlaces(
  db: EngineDb,
  tmdb: TmdbClient,
  host: UserRow,
  ids: readonly number[],
): Promise<Map<number, TitleAvailabilityOut>> {
  const unique = [...new Set(ids)]
  const out = new Map<number, TitleAvailabilityOut>()
  if (unique.length === 0) return out

  const owners = libraryOwners(db, host)
  const availRows = await getAvailability(db, tmdb, unique, host.region)
  const libRows =
    owners.length > 0
      ? db
          .select({ tmdb_id: libraryItems.tmdb_id })
          .from(libraryItems)
          .where(and(inArray(libraryItems.user_id, owners), inArray(libraryItems.tmdb_id, unique)))
          .all()
      : []
  const onJellyfin = new Set(libRows.map((r) => r.tmdb_id).filter((id): id is number => id != null))
  const subs = host.subscriptions ?? []

  for (const id of unique) {
    const row = availRows.get(id)
    const offersList = row?.offers ?? []
    out.set(id, {
      tmdb_id: id,
      on_jellyfin: onJellyfin.has(id),
      offers: watchableOffers(offersList, subs),
      other_offers: otherOffers(offersList, subs),
      link: row?.link ?? null,
      checked_at: row?.checked_at ?? null,
      stale: row ? isAvailabilityStale(row.checked_at) : true,
      in_theaters: false,
    })
  }
  return out
}

function purgeExpiredVotes(db: EngineDb): void {
  db.delete(voteSessions).where(lt(voteSessions.expires_at, utcnowIso())).run()
}

function openVoteSession(db: EngineDb, token: string): VoteSessionRow {
  purgeExpiredVotes(db)
  const session = db.select().from(voteSessions).where(eq(voteSessions.token, token)).get()
  if (!session) {
    throw new HTTPException(404, { message: 'This vote has ended or the link is wrong' })
  }
  return session
}

function findVoter(db: EngineDb, sessionId: number, token: string | undefined) {
  if (!token) return null
  return (
    db
      .select()
      .from(voters)
      .where(and(eq(voters.session_id, sessionId), eq(voters.token, token)))
      .get() ?? null
  )
}

function sessionOut(db: EngineDb, voteSession: VoteSessionRow) {
  const ballot = (voteSession.ballot ?? []) as BallotEntry[]
  const ids = ballot.map((e) => e.tmdb_id)
  const titleRows =
    ids.length > 0 ? db.select().from(titles).where(inArray(titles.tmdb_id, ids)).all() : []
  const titleById = new Map(titleRows.map((t) => [t.tmdb_id, t]))

  const voterRows = db.select().from(voters).where(eq(voters.session_id, voteSession.id)).all()
  const voterNames = new Map(voterRows.map((v) => [v.id, v.name]))
  const voterIds = voterRows.map((v) => v.id)

  const tallies = new Map<number, { yes: string[]; maybe: string[]; no: string[]; seen: string[] }>()
  for (const id of ids) {
    tallies.set(id, { yes: [], maybe: [], no: [], seen: [] })
  }
  if (voterIds.length > 0) {
    const voteRows = db.select().from(votes).where(inArray(votes.voter_id, voterIds)).all()
    for (const v of voteRows) {
      const t = tallies.get(v.tmdb_id)
      const name = voterNames.get(v.voter_id)
      if (!t || !name) continue
      if (v.choice === 'yes' || v.choice === 'maybe' || v.choice === 'no' || v.choice === 'seen') {
        t[v.choice].push(name)
      }
    }
  }

  const films = ballot
    .map((entry) => {
      const title = titleById.get(entry.tmdb_id)
      if (!title) return null
      const tally = tallies.get(entry.tmdb_id) ?? { yes: [], maybe: [], no: [], seen: [] }
      const values: number[] = []
      for (const c of ['yes', 'maybe', 'no'] as const) {
        for (let i = 0; i < tally[c].length; i++) values.push(CHOICE_VALUE[c])
      }
      if (entry.match != null) values.push(entry.match)
      const combined = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null
      const score =
        tally.seen.length > 0 || combined === null ? null : Math.round(combined * 100)
      return {
        tmdb_id: entry.tmdb_id,
        title: title.title,
        year: title.year,
        poster_path: title.poster_path,
        match: entry.match != null ? Math.round(entry.match * 100) : null,
        tally,
        score,
        added: Boolean(entry.added),
      }
    })
    .filter((f): f is NonNullable<typeof f> => f !== null)

  films.sort((a, b) => {
    const aNull = a.score === null ? 1 : 0
    const bNull = b.score === null ? 1 : 0
    if (aNull !== bNull) return aNull - bNull
    return (b.score ?? 0) - (a.score ?? 0)
  })

  return {
    token: voteSession.token,
    expires_at: voteSession.expires_at,
    voters: voterRows.map((v) => v.name),
    films,
  }
}

export interface VoteRouterOptions {
  voteLengthMs?: number
  guestRequestsPerMinute?: number
}

export function createVoteRouter(
  runtime: EngineRuntime,
  options: VoteRouterOptions = {},
): OpenAPIHono {
  const app = new OpenAPIHono()
  const voteLengthMs = options.voteLengthMs ?? DEFAULT_VOTE_LENGTH_MS
  const guestLimitPerMin = options.guestRequestsPerMinute ?? DEFAULT_GUEST_REQUESTS_PER_MINUTE
  const recentHits = new Map<string, number[]>()

  function checkGuestRateLimit(c: Context): void {
    const addr =
      c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ||
      c.req.header('x-real-ip') ||
      'unknown'
    const now = Date.now()
    const hits = recentHits.get(addr) ?? []
    while (hits.length > 0 && now - hits[0]! > 60_000) {
      hits.shift()
    }
    if (hits.length >= guestLimitPerMin) {
      throw new HTTPException(429, { message: 'Too many requests; wait a minute' })
    }
    hits.push(now)
    recentHits.set(addr, hits)
  }

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/together/vote',
      request: { body: { content: { 'application/json': { schema: VoteCreateSchema } } } },
      responses: {
        201: {
          description: 'Started guest voting room',
          content: { 'application/json': { schema: VoteSessionOutSchema } },
        },
        400: {
          description: 'No household members selected',
          content: { 'application/json': { schema: ErrorSchema } },
        },
        409: {
          description: 'No playable group picks available',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const host = requireAdult(runtime, c)
      const tmdb = requireTmdb(runtime)
      const body = c.req.valid('json')

      const people = runtime.db
        .select()
        .from(users)
        .where(inArray(users.id, body.users))
        .all()
      if (people.length === 0) {
        throw new HTTPException(400, { message: 'Pick at least one person at home' })
      }

      const members = people.map((p) => localMember(runtime.db, p))
      const savedIds = runtime.db
        .select({ tmdb_id: groupShortlist.tmdb_id })
        .from(groupShortlist)
        .all()
        .map((r) => r.tmdb_id)
      const savedSet = new Set(savedIds)

      let picks = groupPicks(
        runtime.db,
        people.map((p) => p.id),
        members,
        savedIds,
      )
      const pickIds = picks.map((p) => p.tmdb_id)
      const titleRows =
        pickIds.length > 0
          ? runtime.db.select().from(titles).where(inArray(titles.tmdb_id, pickIds)).all()
          : []
      const titleMap = new Map(titleRows.map((t) => [t.tmdb_id, rowToTitleRecord(t)]))

      picks = picks.filter((p) => {
        const rec = titleMap.get(p.tmdb_id)
        return rec ? allowedFor(rec, host.region, host.allowed_certificates) : false
      })

      const places = await hostPlaces(
        runtime.db,
        tmdb,
        host,
        picks.map((p) => p.tmdb_id),
      )
      const playable = picks.filter((p) => {
        const place = places.get(p.tmdb_id)
        return place ? shownForPlayable(place) : false
      })
      const ordered = [
        ...playable.filter((p) => savedSet.has(p.tmdb_id)),
        ...playable.filter((p) => !savedSet.has(p.tmdb_id)),
      ]
      const ballot: BallotEntry[] = ordered.slice(0, BALLOT_SIZE).map((p) => ({
        tmdb_id: p.tmdb_id,
        match: p.matches.reduce((a, b) => a + b, 0) / Math.max(1, p.matches.length),
      }))
      if (ballot.length === 0) {
        throw new HTTPException(409, {
          message: 'No group picks are on your Jellyfin server or services yet',
        })
      }

      runtime.db.delete(voteSessions).where(eq(voteSessions.host_id, host.id)).run()
      const now = Date.now()
      const created = runtime.db
        .insert(voteSessions)
        .values({
          token: randomToken(18),
          host_id: host.id,
          user_ids: people.map((p) => p.id),
          ballot,
          created_at: new Date(now).toISOString(),
          expires_at: new Date(now + voteLengthMs).toISOString(),
        })
        .returning()
        .get()!
      return c.json(sessionOut(runtime.db, created), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/together/vote',
      responses: {
        200: {
          description: 'Active host voting session or null',
          content: {
            'application/json': {
              schema: z.union([VoteSessionOutSchema, z.null()]),
            },
          },
        },
      },
    }),
    (c) => {
      const host = requireAdult(runtime, c)
      purgeExpiredVotes(runtime.db)
      const active = runtime.db
        .select()
        .from(voteSessions)
        .where(eq(voteSessions.host_id, host.id))
        .get()
      return c.json(active ? sessionOut(runtime.db, active) : null, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/together/vote',
      responses: {
        204: { description: 'Closed voting room and deleted guest data' },
      },
    }),
    (c) => {
      const host = requireAdult(runtime, c)
      runtime.db.delete(voteSessions).where(eq(voteSessions.host_id, host.id)).run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/vote/{token}',
      request: {
        params: z.object({ token: z.string() }),
        headers: z.object({ 'x-voter': z.string().nullable().optional() }),
      },
      responses: {
        200: {
          description: 'Public guest ballot',
          content: { 'application/json': { schema: BallotSchema } },
        },
        404: {
          description: 'Vote ended or unknown link',
          content: { 'application/json': { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      checkGuestRateLimit(c)
      const tmdb = requireTmdb(runtime)
      const { token } = c.req.valid('param')
      const voteSession = openVoteSession(runtime.db, token)
      const host = runtime.db.select().from(users).where(eq(users.id, voteSession.host_id)).get()!
      const ballot = (voteSession.ballot ?? []) as BallotEntry[]
      const ids = ballot.map((e) => e.tmdb_id)
      const titleRows =
        ids.length > 0
          ? runtime.db.select().from(titles).where(inArray(titles.tmdb_id, ids)).all()
          : []
      const titleById = new Map(titleRows.map((t) => [t.tmdb_id, t]))
      const places = await hostPlaces(runtime.db, tmdb, host, ids)

      const voter = findVoter(runtime.db, voteSession.id, c.req.header('x-voter'))
      const voteMap: Record<string, Choice> = {}
      if (voter) {
        for (const v of runtime.db.select().from(votes).where(eq(votes.voter_id, voter.id)).all()) {
          if (v.choice === 'yes' || v.choice === 'maybe' || v.choice === 'no' || v.choice === 'seen') {
            voteMap[String(v.tmdb_id)] = v.choice
          }
        }
      }

      const addedCount = ballot.filter((e) => Boolean(e.added)).length
      return c.json(
        {
          expires_at: voteSession.expires_at,
          films: ids
            .map((id) => {
              const t = titleById.get(id)
              const place = places.get(id)
              if (!t || !place) return null
              return {
                tmdb_id: id,
                title: t.title,
                original_title: t.original_title,
                year: t.year,
                release_date: t.release_date,
                status: t.status,
                runtime: t.runtime,
                genres: t.genres ?? [],
                poster_path: t.poster_path,
                availability: place,
              }
            })
            .filter((x): x is NonNullable<typeof x> => x !== null),
          votes: voteMap,
          can_add: addedCount < MAX_ADDED,
        },
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/vote/{token}/join',
      request: {
        params: z.object({ token: z.string() }),
        body: { content: { 'application/json': { schema: z.object({ name: z.string().min(1).max(32) }) } } },
      },
      responses: {
        201: {
          description: 'Joined vote as guest',
          content: { 'application/json': { schema: z.object({ voter_token: z.string() }) } },
        },
        400: { description: 'Empty name', content: { 'application/json': { schema: ErrorSchema } } },
        404: { description: 'Vote ended', content: { 'application/json': { schema: ErrorSchema } } },
        409: { description: 'Vote full', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      checkGuestRateLimit(c)
      const { token } = c.req.valid('param')
      const body = c.req.valid('json')
      const voteSession = openVoteSession(runtime.db, token)
      const name = body.name.trim().replace(/\s+/g, ' ')
      if (!name) {
        throw new HTTPException(400, { message: 'Enter your first name' })
      }
      const existing = runtime.db
        .select({ id: voters.id })
        .from(voters)
        .where(eq(voters.session_id, voteSession.id))
        .all()
      if (existing.length >= MAX_VOTERS) {
        throw new HTTPException(409, { message: 'This vote is full' })
      }
      const created = runtime.db
        .insert(voters)
        .values({
          session_id: voteSession.id,
          name,
          token: randomToken(18),
        })
        .returning()
        .get()!
      return c.json({ voter_token: created.token }, 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/vote/{token}/votes/{tmdb_id}',
      request: {
        params: z.object({
          token: z.string(),
          tmdb_id: z.coerce.number().int(),
        }),
        headers: z.object({ 'x-voter': z.string().nullable().optional() }),
        body: { content: { 'application/json': { schema: z.object({ choice: ChoiceSchema }) } } },
      },
      responses: {
        204: { description: 'Recorded guest vote' },
        401: { description: 'Voter token required', content: { 'application/json': { schema: ErrorSchema } } },
        404: { description: 'Vote ended or film not on ballot', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      checkGuestRateLimit(c)
      const { token, tmdb_id } = c.req.valid('param')
      const { choice } = c.req.valid('json')
      const voteSession = openVoteSession(runtime.db, token)
      const voter = findVoter(runtime.db, voteSession.id, c.req.header('x-voter'))
      if (!voter) {
        throw new HTTPException(401, { message: 'Enter your name to vote' })
      }
      const ballot = (voteSession.ballot ?? []) as BallotEntry[]
      if (!ballot.some((e) => e.tmdb_id === tmdb_id)) {
        throw new HTTPException(404, { message: "That film isn't on the ballot" })
      }
      runtime.db
        .insert(votes)
        .values({ voter_id: voter.id, tmdb_id, choice })
        .onConflictDoUpdate({
          target: [votes.voter_id, votes.media_type, votes.tmdb_id],
          set: { choice },
        })
        .run()
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/vote/{token}/search',
      request: {
        params: z.object({ token: z.string() }),
        query: z.object({ query: z.string().min(2).max(100) }),
      },
      responses: {
        200: {
          description: 'Playable films matching guest search query',
          content: { 'application/json': { schema: z.array(SearchResultSchema) } },
        },
        404: { description: 'Vote ended', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      checkGuestRateLimit(c)
      const tmdb = requireTmdb(runtime)
      const { token } = c.req.valid('param')
      const { query } = c.req.valid('query')
      const voteSession = openVoteSession(runtime.db, token)
      const host = runtime.db.select().from(users).where(eq(users.id, voteSession.host_id)).get()!
      const found = (await searchMovies(tmdb, query)).slice(0, SEARCH_RESULTS)
      const ids = found.map((f) => f.tmdb_id)
      const ensured = await ensureTitles(runtime.db, tmdb, ids)
      const presentIds = ids.filter((id) => ensured.has(id))
      const places = await hostPlaces(runtime.db, tmdb, host, presentIds)
      const people =
        voteSession.user_ids.length > 0
          ? runtime.db.select().from(users).where(inArray(users.id, voteSession.user_ids)).all()
          : []
      const onBallot = new Set(((voteSession.ballot ?? []) as BallotEntry[]).map((e) => e.tmdb_id))

      const results = presentIds
        .filter((id) => {
          const t = ensured.get(id)
          const place = places.get(id)
          if (!t || !place || !shownForPlayable(place)) return false
          const rec = rowToTitleRecord(t)
          return [host, ...people].every((p) => allowedFor(rec, p.region, p.allowed_certificates))
        })
        .map((id) => {
          const t = ensured.get(id)!
          return {
            tmdb_id: id,
            title: t.title,
            year: t.year,
            poster_path: t.poster_path,
            on_ballot: onBallot.has(id),
          }
        })
      return c.json(results, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/vote/{token}/films/{tmdb_id}',
      request: {
        params: z.object({
          token: z.string(),
          tmdb_id: z.coerce.number().int(),
        }),
        headers: z.object({ 'x-voter': z.string().nullable().optional() }),
      },
      responses: {
        204: { description: 'Added film to ballot' },
        401: { description: 'Voter token required', content: { 'application/json': { schema: ErrorSchema } } },
        404: { description: 'Film unavailable or disallowed', content: { 'application/json': { schema: ErrorSchema } } },
        409: { description: 'Ballot full', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      checkGuestRateLimit(c)
      const tmdb = requireTmdb(runtime)
      const { token, tmdb_id } = c.req.valid('param')
      const voteSession = openVoteSession(runtime.db, token)
      if (!findVoter(runtime.db, voteSession.id, c.req.header('x-voter'))) {
        throw new HTTPException(401, { message: 'Enter your name to add films' })
      }
      const ballot = (voteSession.ballot ?? []) as BallotEntry[]
      if (ballot.some((e) => e.tmdb_id === tmdb_id)) {
        return c.body(null, 204)
      }
      if (ballot.filter((e) => Boolean(e.added)).length >= MAX_ADDED) {
        throw new HTTPException(409, { message: 'The ballot is full' })
      }
      const host = runtime.db.select().from(users).where(eq(users.id, voteSession.host_id)).get()!
      const ensured = await ensureTitles(runtime.db, tmdb, [tmdb_id])
      const titleRow = ensured.get(tmdb_id)
      const people =
        voteSession.user_ids.length > 0
          ? runtime.db.select().from(users).where(inArray(users.id, voteSession.user_ids)).all()
          : []
      if (
        !titleRow ||
        ![host, ...people].every((p) =>
          allowedFor(rowToTitleRecord(titleRow), p.region, p.allowed_certificates),
        )
      ) {
        throw new HTTPException(404, { message: "That film can't be added" })
      }
      const place = (await hostPlaces(runtime.db, tmdb, host, [tmdb_id])).get(tmdb_id)
      if (!place || !shownForPlayable(place)) {
        throw new HTTPException(404, { message: "That film isn't on the host's services" })
      }
      const matches = householdMatches(
        runtime.db,
        people.map((p) => localMember(runtime.db, p)),
        [tmdb_id],
      )
      const updatedBallot: BallotEntry[] = [
        ...ballot,
        { tmdb_id, match: matches.get(tmdb_id) ?? null, added: true },
      ]
      runtime.db
        .update(voteSessions)
        .set({ ballot: updatedBallot })
        .where(eq(voteSessions.id, voteSession.id))
        .run()
      return c.body(null, 204)
    },
  )

  return app
}
