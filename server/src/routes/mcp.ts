/**
 * Read-only MCP server for debugging recommendations at /mcp,
 * protected by an admin-created bearer key (mcp_key_sha256).
 *
 * Speaks Streamable HTTP with plain JSON-RPC 2.0 replies:
 * initialize, ping, tools/list, and tools/call — mirroring
 * server/src/iwanttowatch/api/mcp.py 1:1.
 */

import crypto from 'node:crypto'
import { z } from '@hono/zod-openapi'
import { allowedFor, moodsFor } from '@iwanttowatch/core'
import {
  TMDB_API_KEY_SETTING,
  aiPicks,
  availability as availabilityTable,
  connectorStatus,
  explanations,
  feedBuilds,
  feedback,
  getSetting,
  groupShortlist,
  hiddenIds,
  importJobs,
  isAvailabilityStale,
  isDocumentary,
  isNonMovie,
  libraryItems,
  libraryOwners,
  llmCalls,
  llmOrder,
  recommendations,
  rowToTitleRecord,
  seenIds,
  setSetting,
  shortlistedIds,
  titles,
  userTitles,
  users,
  watchableOffers,
  type EngineDb,
  type EngineRuntime,
  type TitleRow,
  type UserRow,
} from '@iwanttowatch/engine'
import { and, asc, desc, eq, gte, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { isImdbEnabled } from '../imdb'
import { JELLYFIN_STATUS_KEY } from '../jellyfinWorker'
import { JELLYFIN_URL_SETTING } from './auth'

/** Setting storing SHA-256 hex digest of the read-only MCP bearer key. */
export const MCP_KEY_SETTING = 'mcp_key_sha256'

/** Newest first; a client asking for another version gets the newest. */
export const MCP_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const

const INSTRUCTIONS =
  "Read-only view of an iWantToWatch server for debugging recommendations. Start with " +
  "server_status or list_users; feed shows a user's feed as stored at the last build, " +
  "with why films are hidden; explain_title says everything known about one film for " +
  "one user; find_title turns a name into a TMDb ID; llm_calls and llm_call show the AI " +
  "log. Nothing here changes data."

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

function timingSafeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

/** Creates and stores a fresh MCP key (only its SHA-256 hash is persisted). */
export function createMcpKey(db: EngineDb): string {
  const key = `iwtw_${crypto.randomBytes(32).toString('base64url')}`
  setSetting(db, MCP_KEY_SETTING, sha256Hex(key))
  return key
}

function isAuthorized(db: EngineDb, c: Context): boolean {
  const stored = getSetting(db, MCP_KEY_SETTING)
  if (!stored) return false
  const header = c.req.header('authorization') ?? ''
  const spaceIdx = header.indexOf(' ')
  if (spaceIdx < 0) return false
  const scheme = header.slice(0, spaceIdx)
  const key = header.slice(spaceIdx + 1)
  if (scheme.toLowerCase() !== 'bearer') return false
  return timingSafeHexEquals(stored, sha256Hex(key))
}

class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolError'
  }
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

function resolveToolUser(db: EngineDb, name: string): UserRow {
  const lowered = name.trim().toLowerCase()
  const allUsers = db.select().from(users).orderBy(asc(users.id)).all()
  const matchers: ((u: UserRow) => boolean)[] = [
    (u) => String(u.id) === lowered,
    (u) => u.username.toLowerCase() === lowered,
    (u) => u.display_name.toLowerCase() === lowered,
  ]
  for (const matcher of matchers) {
    const found = allUsers.filter(matcher)
    if (found.length === 1) return found[0]!
  }
  const known = allUsers.map((u) => u.username).join(', ')
  throw new ToolError(`No single user matches ${JSON.stringify(name)}. Users: ${known}`)
}

function formatFilm(t: TitleRow): string {
  return `${t.title} (${t.year ?? '?'}, ${t.original_language})`
}

function buildInfo(db: EngineDb, userId: number) {
  const state = db.select().from(feedBuilds).where(eq(feedBuilds.user_id, userId)).get()
  if (!state) return null
  return {
    status: state.status,
    step: state.step,
    error: state.error,
    built_at: state.built_at,
  }
}

function hideReasonsFor(
  db: EngineDb,
  user: UserRow,
  titleRows: readonly TitleRow[],
): Map<number, string[]> {
  const reasons = new Map<number, string[]>()
  if (titleRows.length === 0) return reasons

  const ids = titleRows.map((t) => t.tmdb_id)
  const watched = seenIds(db, user.id)
  const saved = new Set(shortlistedIds(db, user.id))
  const turnedDown = new Set([...hiddenIds(db, user.id)].filter((id) => !saved.has(id)))
  const owners = libraryOwners(db, user)
  const librarySet = new Set(
    owners.length > 0
      ? db
          .select({ tmdb_id: libraryItems.tmdb_id })
          .from(libraryItems)
          .where(and(inArray(libraryItems.user_id, owners), inArray(libraryItems.tmdb_id, ids)))
          .all()
          .map((r) => r.tmdb_id)
          .filter((id): id is number => id != null)
      : [],
  )
  const offersByTmdb = new Map(
    db
      .select()
      .from(availabilityTable)
      .where(and(eq(availabilityTable.region, user.region), inArray(availabilityTable.tmdb_id, ids)))
      .all()
      .map((r) => [r.tmdb_id, r.offers ?? []]),
  )

  for (const title of titleRows) {
    const why: string[] = []
    if (isDocumentary(title)) {
      why.push('documentary')
    } else if (isNonMovie(title)) {
      why.push('non-movie (stand-up, concert, featurette, or short)')
    }
    if (watched.has(title.tmdb_id)) {
      why.push('watched or rated')
    }
    if (turnedDown.has(title.tmdb_id)) {
      why.push('turned down, not interested, or snoozed')
    }
    if (!allowedFor(rowToTitleRecord(title), user.region, user.allowed_certificates)) {
      why.push(`above the age limit (${user.max_certificate}) or no certificate`)
    }
    const playableFlatrate = watchableOffers(
      offersByTmdb.get(title.tmdb_id) ?? [],
      user.subscriptions ?? [],
    ).some((o) => o.kind === 'flatrate')
    if (!librarySet.has(title.tmdb_id) && !playableFlatrate) {
      why.push('not on Jellyfin or a subscribed service')
    }
    reasons.set(title.tmdb_id, why)
  }
  return reasons
}

// --- Tool argument schemas ---

const NoArgsSchema = z.object({}).strict()

const FeedArgsSchema = z.object({
  user: z.string().min(1),
  limit: z.number().int().min(1).max(200).default(20),
  offset: z.number().int().min(0).default(0),
  include_hidden: z.boolean().default(false),
})

const TitleArgsSchema = z.object({
  user: z.string().min(1),
  tmdb_id: z.number().int(),
})

const FindArgsSchema = z.object({
  query: z.string().min(1),
  limit: z.number().int().min(1).max(50).default(10),
})

const CallsArgsSchema = z.object({
  limit: z.number().int().min(1).max(200).default(10),
  purpose: z.string().nullable().optional(),
  failed_only: z.boolean().default(false),
})

const CallArgsSchema = z.object({
  id: z.number().int(),
})

// --- Tool implementations ---

function toolServerStatus(db: EngineDb) {
  const jellyfin = db
    .select()
    .from(connectorStatus)
    .where(eq(connectorStatus.connector, JELLYFIN_STATUS_KEY))
    .get()
  const recentJobs = db.select().from(importJobs).orderBy(desc(importJobs.id)).limit(5).all()
  const builds = db
    .select({ username: users.username, build: feedBuilds })
    .from(feedBuilds)
    .innerJoin(users, eq(users.id, feedBuilds.user_id))
    .all()
  const countOf = (table: typeof libraryItems | typeof users | typeof titles | typeof availabilityTable) =>
    Number(db.select({ c: sql<number>`count(*)` }).from(table).get()?.c ?? 0)

  const feedBuildsMap: Record<string, ReturnType<typeof buildInfo>> = {}
  for (const row of builds) {
    feedBuildsMap[row.username] = buildInfo(db, row.build.user_id)
  }

  return {
    tmdb_configured: getSetting(db, TMDB_API_KEY_SETTING) !== null,
    llm_order: llmOrder(db),
    imdb_ratings: isImdbEnabled(db),
    jellyfin: {
      connected: getSetting(db, JELLYFIN_URL_SETTING) !== null,
      synced_at: jellyfin?.synced_at ?? null,
      error: jellyfin?.error ?? null,
      last_webhook_at: jellyfin?.webhook_at ?? null,
      library_items: countOf(libraryItems),
    },
    counts: {
      users: countOf(users),
      titles: countOf(titles),
      availability_rows: countOf(availabilityTable),
    },
    feed_builds: feedBuildsMap,
    recent_imports: recentJobs.map((job) => ({
      id: job.id,
      source: job.source,
      status: job.status,
      error: job.error,
      created_at: job.created_at,
    })),
  }
}

function toolListUsers(db: EngineDb) {
  const allUsers = db.select().from(users).orderBy(asc(users.id)).all()
  return allUsers.map((user) => {
    const ratedRow = db
      .select({ c: sql<number>`count(distinct ${userTitles.tmdb_id})` })
      .from(userTitles)
      .where(and(eq(userTitles.user_id, user.id), isNotNull(userTitles.rating)))
      .get()
    return {
      id: user.id,
      username: user.username,
      display_name: user.display_name,
      admin: user.is_admin,
      child: user.is_child,
      max_certificate: user.max_certificate,
      region: user.region,
      languages: user.languages ?? [],
      subscriptions: user.subscriptions ?? [],
      birth_year: user.birth_year,
      jellyfin_linked: user.jellyfin_user_id !== null,
      rated_films: Number(ratedRow?.c ?? 0),
      seen_films: seenIds(db, user.id).size,
      feed: buildInfo(db, user.id),
    }
  })
}

function toolFeed(db: EngineDb, args: z.infer<typeof FeedArgsSchema>) {
  const user = resolveToolUser(db, args.user)
  const rows = db
    .select({ rec: recommendations, title: titles })
    .from(recommendations)
    .innerJoin(titles, eq(titles.tmdb_id, recommendations.tmdb_id))
    .where(eq(recommendations.user_id, user.id))
    .orderBy(asc(recommendations.rank))
    .all()

  const whyHidden = hideReasonsFor(
    db,
    user,
    rows.map((r) => r.title),
  )
  const picks = new Map(
    db
      .select()
      .from(aiPicks)
      .where(eq(aiPicks.user_id, user.id))
      .all()
      .map((p) => [p.tmdb_id, p]),
  )

  const listed = rows.filter(
    ({ title }) => args.include_hidden || (whyHidden.get(title.tmdb_id)?.length ?? 0) === 0,
  )
  const page = listed.slice(args.offset, args.offset + args.limit)
  const items = page.map(({ rec, title }, index) => {
    const item: Record<string, unknown> = {
      position: args.offset + index + 1,
      stored_rank: rec.rank,
      tmdb_id: title.tmdb_id,
      film: formatFilm(title),
      match: Math.round(rec.score * 100),
      reasons: rec.reasons ?? [],
    }
    const pick = picks.get(title.tmdb_id)
    if (pick) {
      item.ai = { added: pick.added, expects: pick.rating, why: pick.why }
    }
    const hiddenReasons = whyHidden.get(title.tmdb_id) ?? []
    if (hiddenReasons.length > 0) {
      item.hidden_because = hiddenReasons
    }
    return item
  })

  const shownCount = rows.filter(({ title }) => (whyHidden.get(title.tmdb_id)?.length ?? 0) === 0).length
  return {
    user: user.username,
    build: buildInfo(db, user.id),
    stored: rows.length,
    shown: shownCount,
    items,
  }
}

function toolExplainTitle(db: EngineDb, args: z.infer<typeof TitleArgsSchema>) {
  const user = resolveToolUser(db, args.user)
  const title = db.select().from(titles).where(eq(titles.tmdb_id, args.tmdb_id)).get()
  if (!title) {
    throw new ToolError(`TMDb ${args.tmdb_id} isn't in the local catalogue`)
  }
  const rec = db
    .select()
    .from(recommendations)
    .where(and(eq(recommendations.user_id, user.id), eq(recommendations.tmdb_id, title.tmdb_id)))
    .get()
  const storedRow = db
    .select({ c: sql<number>`count(*)` })
    .from(recommendations)
    .where(eq(recommendations.user_id, user.id))
    .get()
  const storedCount = Number(storedRow?.c ?? 0)

  const pick = db
    .select()
    .from(aiPicks)
    .where(and(eq(aiPicks.user_id, user.id), eq(aiPicks.tmdb_id, title.tmdb_id)))
    .get()
  const fb = db
    .select()
    .from(feedback)
    .where(and(eq(feedback.user_id, user.id), eq(feedback.tmdb_id, title.tmdb_id)))
    .get()
  const group = db
    .select()
    .from(groupShortlist)
    .where(eq(groupShortlist.tmdb_id, title.tmdb_id))
    .get()
  const place = db
    .select()
    .from(availabilityTable)
    .where(and(eq(availabilityTable.tmdb_id, title.tmdb_id), eq(availabilityTable.region, user.region)))
    .get()
  const owners = libraryOwners(db, user)
  const onJellyfin =
    owners.length > 0
      ? db
          .select({ id: libraryItems.id })
          .from(libraryItems)
          .where(and(inArray(libraryItems.user_id, owners), eq(libraryItems.tmdb_id, title.tmdb_id)))
          .get() != null
      : false

  const whyHidden = hideReasonsFor(db, user, [title]).get(title.tmdb_id) ?? []
  let verdict: string
  if (!rec) {
    verdict = 'Not in the stored feed: not a candidate at the last build, or new since.'
  } else if (whyHidden.length > 0) {
    verdict = `Stored at rank ${rec.rank + 1} of ${storedCount} but hidden: ${whyHidden.join('; ')}.`
  } else {
    verdict = `In the feed at stored rank ${rec.rank + 1} of ${storedCount}.`
  }

  const explained = db
    .select()
    .from(explanations)
    .where(and(eq(explanations.user_id, user.id), eq(explanations.tmdb_id, title.tmdb_id)))
    .get()
  const entries = db
    .select()
    .from(userTitles)
    .where(and(eq(userTitles.user_id, user.id), eq(userTitles.tmdb_id, title.tmdb_id)))
    .all()
  const saved = new Set(shortlistedIds(db, user.id))

  return {
    verdict,
    film: {
      tmdb_id: title.tmdb_id,
      imdb_id: title.imdb_id,
      title: title.title,
      original_title: title.original_title,
      year: title.year,
      language: title.original_language,
      runtime: title.runtime,
      genres: title.genres ?? [],
      moods: moodsFor(rowToTitleRecord(title)),
      moods_from: title.ai_moods !== null ? 'AI' : 'keywords',
      keywords: (title.keywords ?? []).slice(0, 15),
      directors: (title.directors ?? []).map((d) => d.name ?? null),
      certifications: title.certifications ?? {},
      tmdb_votes: { average: title.vote_average, count: title.vote_count },
      imdb: { rating: title.imdb_rating, votes: title.imdb_votes },
      fetched_at: title.fetched_at,
    },
    recommendation: rec ? { match: Math.round(rec.score * 100), reasons: rec.reasons ?? [] } : null,
    ai: pick ? { added: pick.added, expects: pick.rating, why: pick.why } : null,
    why_this: explained ? explained.text : null,
    user_sources: entries.map((e) => ({
      source: e.source,
      rating: e.rating,
      watched: e.watched,
      watched_at: e.watched_at,
      favorite: e.favorite,
      reaction: e.reaction,
      tags: e.tags ?? [],
      note: e.note,
    })),
    feedback: fb ? { kind: fb.kind, until: fb.until } : null,
    shortlisted: saved.has(title.tmdb_id),
    group_shortlist_added_by: group ? group.added_by : null,
    availability: {
      region: user.region,
      on_jellyfin: onJellyfin,
      offers: place ? (place.offers ?? []).map((o) => `${o.name} (${o.kind})`) : null,
      playable_for_user: place
        ? watchableOffers(place.offers ?? [], user.subscriptions ?? []).map((o) => o.name)
        : [],
      checked_at: place ? place.checked_at : null,
      stale: place ? isAvailabilityStale(place.checked_at) : null,
    },
  }
}

function toolFindTitle(db: EngineDb, args: z.infer<typeof FindArgsSchema>) {
  const pattern = `%${args.query.trim().toLowerCase()}%`
  const rows = db
    .select()
    .from(titles)
    .where(
      or(
        sql`lower(${titles.title}) like ${pattern}`,
        sql`lower(${titles.original_title}) like ${pattern}`,
      ),
    )
    .orderBy(sql`${titles.vote_count} IS NULL`, desc(titles.vote_count))
    .limit(args.limit)
    .all()
  return rows.map((t) => ({ tmdb_id: t.tmdb_id, film: formatFilm(t) }))
}

function toolLlmCalls(db: EngineDb, args: z.infer<typeof CallsArgsSchema>) {
  const nowMs = Date.now()
  const dayAgo = new Date(nowMs - 24 * 3600 * 1000).toISOString()
  const hourAgo = new Date(nowMs - 3600 * 1000).toISOString()

  const conds = [gte(llmCalls.created_at, dayAgo)]
  if (args.purpose) conds.push(eq(llmCalls.purpose, args.purpose))
  if (args.failed_only) conds.push(isNotNull(llmCalls.error))

  const rows = db
    .select({ call: llmCalls, username: users.username })
    .from(llmCalls)
    .leftJoin(users, eq(users.id, llmCalls.user_id))
    .where(and(...conds))
    .orderBy(desc(llmCalls.id))
    .limit(args.limit)
    .all()

  const lastHourRow = db
    .select({ c: sql<number>`count(*)` })
    .from(llmCalls)
    .where(gte(llmCalls.created_at, hourAgo))
    .get()
  const lastDayRow = db
    .select({ c: sql<number>`count(*)` })
    .from(llmCalls)
    .where(gte(llmCalls.created_at, dayAgo))
    .get()

  return {
    last_hour: Number(lastHourRow?.c ?? 0),
    last_day: Number(lastDayRow?.c ?? 0),
    calls: rows.map(({ call, username }) => ({
      id: call.id,
      at: call.created_at,
      purpose: call.purpose,
      model: `${call.provider}/${call.model}`,
      user: username ?? null,
      duration_ms: call.duration_ms,
      error: call.error,
      reply_start: (call.reply ?? '').slice(0, 200),
    })),
  }
}

function toolLlmCall(db: EngineDb, args: z.infer<typeof CallArgsSchema>) {
  const call = db.select().from(llmCalls).where(eq(llmCalls.id, args.id)).get()
  if (!call) {
    throw new ToolError(`No LLM call ${args.id}; only the newest 200 are kept`)
  }
  return {
    id: call.id,
    at: call.created_at,
    purpose: call.purpose,
    model: `${call.provider}/${call.model}`,
    duration_ms: call.duration_ms,
    system: call.system,
    prompt: call.prompt,
    reply: call.reply,
    error: call.error,
  }
}

interface ToolDef {
  description: string
  inputSchema: Record<string, unknown>
  run: (db: EngineDb, rawArgs: unknown) => unknown
}

const TOOLS: Record<string, ToolDef> = {
  server_status: {
    description:
      'Connectors (TMDb, Jellyfin, LLM order, IMDb ratings), catalogue counts, every ' +
      "user's feed build state, and recent imports.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (db, raw) => {
      NoArgsSchema.parse(raw ?? {})
      return toolServerStatus(db)
    },
  },
  list_users: {
    description:
      'Every user and child profile with region, languages, services, age limit, ' +
      'rating counts, and feed build state.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (db, raw) => {
      NoArgsSchema.parse(raw ?? {})
      return toolListUsers(db)
    },
  },
  feed: {
    description: "A user's feed in order, with match, reasons, and AI picks.",
    inputSchema: {
      type: 'object',
      properties: {
        user: { type: 'string', description: 'User ID, username, or display name' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 20 },
        offset: { type: 'integer', minimum: 0, default: 0 },
        include_hidden: {
          type: 'boolean',
          default: false,
          description:
            'Also list stored films the feed hides, with why (seen, turned down, ' +
            "above the age limit, or not playable on Jellyfin or the user's services)",
        },
      },
      required: ['user'],
    },
    run: (db, raw) => toolFeed(db, FeedArgsSchema.parse(raw ?? {})),
  },
  explain_title: {
    description:
      'Everything known about one film for one user: where it stands in their feed and ' +
      'why, its scores and reasons, their ratings per source, feedback, and availability.',
    inputSchema: {
      type: 'object',
      properties: {
        user: { type: 'string', description: 'User ID, username, or display name' },
        tmdb_id: { type: 'integer', description: 'TMDb movie ID; find_title looks one up by name' },
      },
      required: ['user', 'tmdb_id'],
    },
    run: (db, raw) => toolExplainTitle(db, TitleArgsSchema.parse(raw ?? {})),
  },
  find_title: {
    description: 'Look up TMDb IDs by title in the local catalogue.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, description: 'Part of a title, original title, or year' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
      },
      required: ['query'],
    },
    run: (db, raw) => toolFindTitle(db, FindArgsSchema.parse(raw ?? {})),
  },
  llm_calls: {
    description: 'Recent LLM calls with counts for the last hour and day; llm_call has the full text.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 10 },
        purpose: {
          type: ['string', 'null'],
          description: 'suggestions, persona, themes, moods, why, ask, check, or test',
        },
        failed_only: { type: 'boolean', default: false },
      },
    },
    run: (db, raw) => toolLlmCalls(db, CallsArgsSchema.parse(raw ?? {})),
  },
  llm_call: {
    description: "One LLM call's full system prompt, prompt, and reply.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'integer', description: 'An ID from llm_calls' },
      },
      required: ['id'],
    },
    run: (db, raw) => toolLlmCall(db, CallArgsSchema.parse(raw ?? {})),
  },
}

function callTool(db: EngineDb, params: Record<string, unknown>) {
  const name = typeof params.name === 'string' ? params.name : ''
  const tool = TOOLS[name]
  if (!tool) {
    throw new RpcError(-32602, `Unknown tool: ${String(params.name)}`)
  }
  try {
    const result = tool.run(db, params.arguments ?? {})
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  } catch (err) {
    if (err instanceof ToolError || err instanceof z.ZodError) {
      return { content: [{ type: 'text', text: err.message }], isError: true }
    }
    throw err
  }
}

function answerRpc(runtime: EngineRuntime, message: unknown): Record<string, unknown> | null {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Bad request' } }
  }
  const msg = message as Record<string, unknown>
  if (msg.jsonrpc !== '2.0') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Bad request' } }
  }
  if (!('id' in msg)) {
    // Notification — no response.
    return null
  }
  const method = typeof msg.method === 'string' ? msg.method : ''
  const params =
    msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
      ? (msg.params as Record<string, unknown>)
      : {}
  try {
    let result: Record<string, unknown>
    if (method === 'initialize') {
      const wanted = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
      const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(wanted)
        ? wanted
        : MCP_PROTOCOL_VERSIONS[0]
      result = {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'iwanttowatch', version: runtime.version },
        instructions: INSTRUCTIONS,
      }
    } else if (method === 'ping') {
      result = {}
    } else if (method === 'tools/list') {
      result = {
        tools: Object.entries(TOOLS).map(([name, def]) => ({
          name,
          description: def.description,
          inputSchema: def.inputSchema,
          annotations: { readOnlyHint: true, openWorldHint: false },
        })),
      }
    } else if (method === 'tools/call') {
      result = callTool(runtime.db, params)
    } else {
      throw new RpcError(-32601, `Method not found: ${method}`)
    }
    return { jsonrpc: '2.0', id: msg.id, result }
  } catch (err) {
    if (err instanceof RpcError) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: err.code, message: err.message },
      }
    }
    throw err
  }
}

export function createMcpRouter(runtime: EngineRuntime): Hono {
  const app = new Hono()

  app.post('/mcp', async (c) => {
    if (!isAuthorized(runtime.db, c)) {
      c.header('WWW-Authenticate', 'Bearer')
      return c.json(
        { error: 'Create an MCP key in Settings → Debugging and send it as a bearer token' },
        401,
      )
    }
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
    }

    if (Array.isArray(body)) {
      const answers = body
        .map((m) => answerRpc(runtime, m))
        .filter((a): a is Record<string, unknown> => a !== null)
      if (answers.length === 0) return c.body(null, 202)
      return c.json(answers, 200)
    }
    const reply = answerRpc(runtime, body)
    if (reply === null) return c.body(null, 202)
    return c.json(reply, 200)
  })

  app.get('/mcp', (c) => {
    c.header('Allow', 'POST')
    return c.body(null, 405)
  })

  app.delete('/mcp', (c) => {
    c.header('Allow', 'POST')
    return c.body(null, 405)
  })

  return app
}
