import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import {
  MAX_NOTE,
  MAX_TAGS,
  REACTION_FALLBACK,
  TAGS_BY_ID,
  TAG_CATEGORY,
  aspectsFor,
  optionsFor,
  ratingToReaction,
  type ReactionKind,
} from '@iwanttowatch/core'
import { and, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import {
  ratingPrompts,
  recommendations,
  shortlist,
  titles,
  todayIso,
  userTitles,
  utcnowIso,
  type EngineDb,
  type TitleRow,
} from '../db'
import {
  ErrorSchema,
  MediaTypeSchema,
  ReactionSchema,
  requireTmdb,
  requireUser,
} from '../schemas'
import { ensureTitle, ensureTitles, rowToTitleRecord } from '../services/catalog'
import { invalidateUserScoreCache } from '../services/feed'

const TagOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  group: z.enum(['suggested', 'more']),
  category: z.enum(['story', 'performances', 'craft', 'feel']),
  fits: z.boolean(),
})

const TagAspectOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  good_id: z.string(),
  good_label: z.string(),
  bad_id: z.string(),
  bad_label: z.string(),
  extra_bad_ids: z.array(z.string()),
  group: z.enum(['suggested', 'more']),
  category: z.enum(['story', 'performances', 'craft', 'feel']),
  fits: z.boolean(),
})

export const TitleReactionSchema = z
  .object({
    tmdb_id: z.number().int(),
    title: z.string(),
    original_title: z.string(),
    year: z.number().int().nullable(),
    poster_path: z.string().nullable(),
    reaction: ReactionSchema.nullable(),
    watched: z.boolean(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
    liked_tags: z.array(TagOptionSchema),
    disliked_tags: z.array(TagOptionSchema),
    tag_aspects: z.array(TagAspectOptionSchema),
  })
  .openapi('TitleReaction')

const ReactionUpdateSchema = z.object({
  reaction: ReactionSchema.nullable().optional(),
  watched: z.boolean().optional(),
  tags: z.array(z.string()).max(MAX_TAGS).default([]),
  note: z.string().max(MAX_NOTE).nullable().optional(),
})

const BatchReactionRequestSchema = z.object({
  tmdb_ids: z.array(z.number().int()).min(1).max(200),
  reaction: ReactionSchema.nullable().optional(),
  watched: z.boolean().optional(),
})

const BatchReactionResponseSchema = z.object({
  updated_count: z.number().int(),
  failed_count: z.number().int(),
  errors: z.array(z.string()),
})

export function buildTitleReaction(
  db: EngineDb,
  userId: number,
  title: TitleRow,
) {
  const entries = db
    .select()
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, userId),
        eq(userTitles.media_type, title.media_type),
        eq(userTitles.tmdb_id, title.tmdb_id),
      ),
    )
    .all()
  const appEntry = entries.find((e) => e.source === 'app')
  const ratedEntry =
    appEntry && (appEntry.reaction || appEntry.rating !== null)
      ? appEntry
      : entries.find((e) => e.reaction !== null || e.rating !== null)

  const reaction = (ratedEntry?.reaction ??
    (ratedEntry?.rating !== null && ratedEntry?.rating !== undefined
      ? ratingToReaction(ratedEntry.rating)
      : null)) as ReactionKind | null
  const watched = entries.some((e) => e.watched || e.rating !== null || e.reaction !== null)
  const tags = appEntry?.tags ?? ratedEntry?.tags ?? []
  const note = appEntry?.note ?? ratedEntry?.note ?? null

  const rec = rowToTitleRecord(title)
  const liked_tags = optionsFor(rec, true).map((o) => ({
    id: o.tag.id,
    label: o.tag.label,
    group: o.group,
    category: TAG_CATEGORY[o.tag.id] ?? 'feel',
    fits: o.fits,
  }))
  const disliked_tags = optionsFor(rec, false).map((o) => ({
    id: o.tag.id,
    label: o.tag.label,
    group: o.group,
    category: TAG_CATEGORY[o.tag.id] ?? 'feel',
    fits: o.fits,
  }))
  const tag_aspects = aspectsFor(rec).map((a) => ({
    id: a.aspect.id,
    label: a.aspect.label,
    good_id: a.aspect.goodId,
    good_label: TAGS_BY_ID[a.aspect.goodId]!.label,
    bad_id: a.aspect.badId,
    bad_label: TAGS_BY_ID[a.aspect.badId]!.label,
    extra_bad_ids: [...a.aspect.extraBadIds],
    group: a.group,
    category: a.aspect.category,
    fits: a.fits,
  }))

  return {
    tmdb_id: title.tmdb_id,
    title: title.title,
    original_title: title.original_title,
    year: title.year,
    poster_path: title.poster_path,
    reaction,
    watched,
    tags,
    note,
    liked_tags,
    disliked_tags,
    tag_aspects,
  }
}

export function applyReaction(
  runtime: EngineRuntime,
  userId: number,
  tmdbId: number,
  body: { reaction?: ReactionKind | null; watched?: boolean; tags?: string[]; note?: string | null },
  mediaType: 'movie' | 'tv' = 'movie',
): void {
  const { db } = runtime
  const cleanTags = (body.tags ?? []).filter((id) => id in TAGS_BY_ID).slice(0, MAX_TAGS)
  const cleanNote = body.note ? body.note.trim().slice(0, MAX_NOTE) || null : null
  const reaction = body.reaction ?? null
  const rating = reaction ? REACTION_FALLBACK[reaction] : null
  const watched = body.watched ?? Boolean(reaction !== null)
  const now = utcnowIso()
  const today = todayIso()

  const existing = db
    .select()
    .from(userTitles)
    .where(
      and(
        eq(userTitles.user_id, userId),
        eq(userTitles.media_type, mediaType),
        eq(userTitles.tmdb_id, tmdbId),
        eq(userTitles.source, 'app'),
      ),
    )
    .get()

  if (existing) {
    db.update(userTitles)
      .set({
        reaction,
        rating,
        rated_at: reaction ? (existing.rated_at ?? today) : null,
        watched,
        watched_at: watched ? (existing.watched_at ?? today) : null,
        tags: reaction ? cleanTags : [],
        note: cleanNote,
        updated_at: now,
      })
      .where(eq(userTitles.id, existing.id))
      .run()
  } else {
    db.insert(userTitles)
      .values({
        user_id: userId,
        media_type: mediaType,
        tmdb_id: tmdbId,
        source: 'app',
        reaction,
        rating,
        rated_at: reaction ? today : null,
        watched,
        watched_at: watched ? today : null,
        favorite: reaction === 'loved',
        tags: reaction ? cleanTags : [],
        note: cleanNote,
        updated_at: now,
      })
      .run()
  }

  // Seen titles drop off the feed, shortlist, and pending rating prompts
  if (watched || reaction !== null) {
    db.delete(recommendations)
      .where(
        and(
          eq(recommendations.user_id, userId),
          eq(recommendations.media_type, mediaType),
          eq(recommendations.tmdb_id, tmdbId),
        ),
      )
      .run()
    db.delete(shortlist)
      .where(
        and(
          eq(shortlist.user_id, userId),
          eq(shortlist.media_type, mediaType),
          eq(shortlist.tmdb_id, tmdbId),
        ),
      )
      .run()
    db.update(ratingPrompts)
      .set({ dismissed: true })
      .where(
        and(
          eq(ratingPrompts.user_id, userId),
          eq(ratingPrompts.media_type, mediaType),
          eq(ratingPrompts.tmdb_id, tmdbId),
        ),
      )
      .run()
  }
  invalidateUserScoreCache(userId)
}

export function createReactionsRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/titles/{tmdb_id}/reaction',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
      },
      responses: {
        200: { description: 'Current reaction & tag options', content: { 'application/json': { schema: TitleReactionSchema } } },
        404: { description: 'Title not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      let title = runtime.db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id)))
        .get()
      if (!title) {
        const tmdb = requireTmdb(runtime)
        title = await ensureTitle(runtime.db, tmdb, tmdb_id, media_type)
      }
      return c.json(buildTitleReaction(runtime.db, user.id, title), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: '/api/v1/titles/{tmdb_id}/reaction',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
        body: { content: { 'application/json': { schema: ReactionUpdateSchema } } },
      },
      responses: {
        200: { description: 'Updated reaction', content: { 'application/json': { schema: TitleReactionSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      const body = c.req.valid('json')
      if (body.tags.some((t) => !(t in TAGS_BY_ID))) {
        throw new HTTPException(400, { message: 'Unknown tag ID' })
      }
      let title = runtime.db
        .select()
        .from(titles)
        .where(and(eq(titles.media_type, media_type), eq(titles.tmdb_id, tmdb_id)))
        .get()
      if (!title) {
        const tmdb = requireTmdb(runtime)
        title = await ensureTitle(runtime.db, tmdb, tmdb_id, media_type)
      }
      applyReaction(runtime, user.id, tmdb_id, body, media_type)
      runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      return c.json(buildTitleReaction(runtime.db, user.id, title), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: '/api/v1/titles/{tmdb_id}/reaction',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
      },
      responses: { 204: { description: 'Deleted reaction' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      runtime.db
        .delete(userTitles)
        .where(
          and(
            eq(userTitles.user_id, user.id),
            eq(userTitles.media_type, media_type),
            eq(userTitles.tmdb_id, tmdb_id),
            eq(userTitles.source, 'app'),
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
      method: 'post',
      path: '/api/v1/titles/{tmdb_id}/clear-rating',
      request: {
        params: z.object({ tmdb_id: z.coerce.number().int() }),
        query: z.object({ media_type: MediaTypeSchema.default('movie') }),
      },
      responses: { 204: { description: 'Cleared rating across all sources' } },
    }),
    (c) => {
      const user = requireUser(runtime, c)
      const { tmdb_id } = c.req.valid('param')
      const { media_type } = c.req.valid('query')
      runtime.db
        .update(userTitles)
        .set({ rating: null, rated_at: null, reaction: null, tags: [], note: null, updated_at: utcnowIso() })
        .where(
          and(
            eq(userTitles.user_id, user.id),
            eq(userTitles.media_type, media_type),
            eq(userTitles.tmdb_id, tmdb_id),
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
      method: 'post',
      path: '/api/v1/titles/batch/reaction',
      request: { body: { content: { 'application/json': { schema: BatchReactionRequestSchema } } } },
      responses: {
        200: { description: 'Batch reaction result', content: { 'application/json': { schema: BatchReactionResponseSchema } } },
      },
    }),
    async (c) => {
      const user = requireUser(runtime, c)
      const body = c.req.valid('json')
      const existingRows = new Set(
        runtime.db
          .select({ tmdb_id: titles.tmdb_id })
          .from(titles)
          .all()
          .map((r) => r.tmdb_id),
      )
      const missing = body.tmdb_ids.filter((id) => !existingRows.has(id))
      if (missing.length > 0) {
        const tmdb = requireTmdb(runtime)
        const ensured = await ensureTitles(runtime.db, tmdb, missing)
        for (const id of ensured.keys()) existingRows.add(id)
      }
      let updatedCount = 0
      let failedCount = 0
      const errors: string[] = []
      for (const id of new Set(body.tmdb_ids)) {
        if (!existingRows.has(id)) {
          failedCount++
          errors.push(`TMDb ${id}: not found`)
          continue
        }
        applyReaction(runtime, user.id, id, {
          reaction: body.reaction ?? null,
          watched: body.watched ?? true,
        })
        updatedCount++
      }
      if (updatedCount > 0) runtime.onFeedRefreshRequested?.(user.id, 'rescore')
      return c.json({ updated_count: updatedCount, failed_count: failedCount, errors }, 200)
    },
  )

  return app
}
