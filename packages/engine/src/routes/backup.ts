import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { MAX_NOTE, MAX_TAGS, TAGS_BY_ID } from '@iwanttowatch/core'
import { and, asc, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import {
  favoritePeople,
  feedback,
  shortlist,
  titles,
  userTitles,
  users,
  utcnowIso,
} from '../db'
import {
  BirthYearSchema,
  ErrorSchema,
  FeedbackKindSchema,
  LanguageCodeSchema,
  MediaTypeSchema,
  ReactionSchema,
  RegionCodeSchema,
  readMultipartForm,
  requireAdult,
  requireTmdb,
} from '../schemas'
import { ensureTitles } from '../services/catalog'
import { invalidateUserScoreCache } from '../services/feed'
import { refreshReactionRatings } from '../services/taste'

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

const SourceSchema = z.enum(['imdb', 'letterboxd', 'netflix', 'app', 'jellyfin', 'trakt'])

const ExportedProfileSchema = z.object({
  region: RegionCodeSchema,
  languages: z.array(LanguageCodeSchema).max(20),
  subscriptions: z.array(z.number().int()),
  show_rent_buy: z.boolean().default(false),
  show_continue_watching: z.boolean().default(false),
  birth_year: BirthYearSchema.nullable().optional(),
})

const ExportedEntrySchema = z
  .object({
    media_type: MediaTypeSchema.default('movie'),
    tmdb_id: z.number().int(),
    title: z.string().default(''),
    year: z.number().int().nullable().default(null),
    source: SourceSchema,
    rating: z.number().min(0).max(10).nullable().default(null),
    rated_at: z.string().nullable().default(null),
    watched: z.boolean().default(false),
    watched_at: z.string().nullable().default(null),
    favorite: z.boolean().default(false),
    reaction: ReactionSchema.nullable().default(null),
    tags: z.array(z.string()).max(MAX_TAGS).default([]),
    note: z.string().max(MAX_NOTE).nullable().default(null),
  })
  .superRefine((val, ctx) => {
    for (const tag of val.tags) {
      if (val.reaction === null || !(tag in TAGS_BY_ID)) {
        ctx.addIssue({
          code: 'custom',
          message: `'${tag}' isn't a known tag or requires a reaction`,
        })
      }
    }
  })

const ExportedFeedbackSchema = z.object({
  media_type: MediaTypeSchema.default('movie'),
  tmdb_id: z.number().int(),
  title: z.string().default(''),
  kind: FeedbackKindSchema,
  until: z.string().nullable().default(null),
  created_at: z.string(),
})

const ExportedShortlistItemSchema = z.object({
  media_type: MediaTypeSchema.default('movie'),
  tmdb_id: z.number().int(),
  title: z.string().default(''),
  added_at: z.string(),
})

const ExportedFavoritePersonSchema = z.object({
  person_id: z.number().int(),
  name: z.string(),
  role: z.string().nullable().default(null),
  profile_path: z.string().nullable().default(null),
  created_at: z.string(),
})

export const DataExportSchema = z
  .object({
    format: z.literal('iwanttowatch').default('iwanttowatch'),
    version: z.literal(1).default(1),
    exported_at: z.string(),
    profile: ExportedProfileSchema,
    entries: z.array(ExportedEntrySchema),
    feedback: z.array(ExportedFeedbackSchema),
    shortlist: z.array(ExportedShortlistItemSchema).default([]),
    favorite_people: z.array(ExportedFavoritePersonSchema).default([]),
  })
  .openapi('DataExport')

const RestoreSummarySchema = z
  .object({
    entries: z.number().int(),
    feedback: z.number().int(),
    skipped: z.number().int(),
  })
  .openapi('RestoreSummary')

export function createBackupRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/me/export',
      responses: {
        200: {
          description: 'Full JSON export of user profile, ratings, feedback, shortlist, and favourites',
          content: { 'application/json': { schema: DataExportSchema } },
        },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const { db } = runtime
      const entryRows = db
        .select({ entry: userTitles, title: titles })
        .from(userTitles)
        .innerJoin(
          titles,
          and(eq(titles.media_type, userTitles.media_type), eq(titles.tmdb_id, userTitles.tmdb_id)),
        )
        .where(eq(userTitles.user_id, user.id))
        .orderBy(asc(userTitles.media_type), asc(userTitles.tmdb_id), asc(userTitles.source))
        .all()
      const fbRows = db
        .select({ fb: feedback, title: titles })
        .from(feedback)
        .innerJoin(
          titles,
          and(eq(titles.media_type, feedback.media_type), eq(titles.tmdb_id, feedback.tmdb_id)),
        )
        .where(eq(feedback.user_id, user.id))
        .orderBy(asc(feedback.media_type), asc(feedback.tmdb_id))
        .all()
      const slRows = db
        .select({ sl: shortlist, title: titles })
        .from(shortlist)
        .innerJoin(
          titles,
          and(eq(titles.media_type, shortlist.media_type), eq(titles.tmdb_id, shortlist.tmdb_id)),
        )
        .where(eq(shortlist.user_id, user.id))
        .orderBy(asc(shortlist.added_at))
        .all()
      const favRows = db
        .select()
        .from(favoritePeople)
        .where(eq(favoritePeople.user_id, user.id))
        .orderBy(asc(favoritePeople.created_at))
        .all()

      const exportedAt = utcnowIso()
      const payload = {
        format: 'iwanttowatch' as const,
        version: 1 as const,
        exported_at: exportedAt,
        profile: {
          region: user.region,
          languages: user.languages,
          subscriptions: user.subscriptions,
          show_rent_buy: user.show_rent_buy,
          show_continue_watching: user.show_continue_watching,
          birth_year: user.birth_year,
        },
        entries: entryRows.map(({ entry, title }) => ({
          media_type: entry.media_type,
          tmdb_id: entry.tmdb_id,
          title: title.title,
          year: title.year,
          source: entry.source as z.infer<typeof SourceSchema>,
          rating: entry.rating,
          rated_at: entry.rated_at,
          watched: entry.watched,
          watched_at: entry.watched_at,
          favorite: entry.favorite,
          reaction: entry.reaction as z.infer<typeof ReactionSchema> | null,
          tags: entry.tags,
          note: entry.note,
        })),
        feedback: fbRows.map(({ fb, title }) => ({
          media_type: fb.media_type,
          tmdb_id: fb.tmdb_id,
          title: title.title,
          kind: fb.kind as z.infer<typeof FeedbackKindSchema>,
          until: fb.until,
          created_at: fb.created_at,
        })),
        shortlist: slRows.map(({ sl, title }) => ({
          media_type: sl.media_type,
          tmdb_id: sl.tmdb_id,
          title: title.title,
          added_at: sl.added_at,
        })),
        favorite_people: favRows.map((fp) => ({
          person_id: fp.person_id,
          name: fp.name,
          role: fp.role,
          profile_path: fp.profile_path,
          created_at: fp.created_at,
        })),
      }
      const datePart = exportedAt.slice(0, 10)
      c.header(
        'Content-Disposition',
        `attachment; filename="iwanttowatch-${user.username}-${datePart}.json"`,
      )
      return c.json(payload, 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/me/import',
      request: {
        body: {
          content: {
            'multipart/form-data': {
              schema: z.object({ file: z.any().openapi({ type: 'string', format: 'binary' }) }),
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Restore summary',
          content: { 'application/json': { schema: RestoreSummarySchema } },
        },
        400: { description: 'Invalid export file', content: { 'application/json': { schema: ErrorSchema } } },
        413: { description: 'File too large', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const tmdb = requireTmdb(runtime)
      const contentType = c.req.header('content-type') ?? ''

      let rawText = ''
      let filename = 'The file'
      if (contentType.includes('multipart/form-data')) {
        const form = await readMultipartForm(c)
        const file = form.files.file
        if (!file) {
          throw new HTTPException(400, { message: 'Missing uploaded file' })
        }
        if (file.size > MAX_UPLOAD_BYTES) {
          throw new HTTPException(413, { message: 'The file is larger than 20 MB' })
        }
        filename = file.name || filename
        rawText = await file.text()
        if (rawText.length > MAX_UPLOAD_BYTES) {
          throw new HTTPException(413, { message: 'The file is larger than 20 MB' })
        }
      } else {
        rawText = await c.req.text()
        if (rawText.length > MAX_UPLOAD_BYTES) {
          throw new HTTPException(413, { message: 'The file is larger than 20 MB' })
        }
      }

      let rawJson: unknown
      try {
        rawJson = JSON.parse(rawText)
      } catch {
        throw new HTTPException(400, { message: `${filename} isn't valid JSON` })
      }
      const parsed = DataExportSchema.safeParse(rawJson)
      if (!parsed.success) {
        const issue = parsed.error.issues[0]
        const where = issue?.path.join('.') || 'root'
        throw new HTTPException(400, {
          message: `${filename} isn't an iWantToWatch export (${where}: ${issue?.message ?? 'invalid'})`,
        })
      }

      const data = parsed.data
      const allIds = [
        ...data.entries.map((e) => e.tmdb_id),
        ...data.feedback.map((f) => f.tmdb_id),
        ...data.shortlist.map((s) => s.tmdb_id),
      ]
      const titleMap = await ensureTitles(runtime.db, tmdb, allIds)
      const now = utcnowIso()

      const validEntries = data.entries.filter((e) => titleMap.has(e.tmdb_id))
      for (const item of validEntries) {
        const existing = runtime.db
          .select()
          .from(userTitles)
          .where(
            and(
              eq(userTitles.user_id, user.id),
              eq(userTitles.media_type, item.media_type),
              eq(userTitles.tmdb_id, item.tmdb_id),
              eq(userTitles.source, item.source),
            ),
          )
          .get()
        if (existing) {
          runtime.db
            .update(userTitles)
            .set({
              rating: item.rating,
              rated_at: item.rated_at,
              watched: item.watched,
              watched_at: item.watched_at,
              favorite: item.favorite,
              reaction: item.reaction,
              tags: item.tags,
              note: item.note,
              updated_at: now,
            })
            .where(eq(userTitles.id, existing.id))
            .run()
        } else {
          runtime.db
            .insert(userTitles)
            .values({
              user_id: user.id,
              media_type: item.media_type,
              tmdb_id: item.tmdb_id,
              source: item.source,
              rating: item.rating,
              rated_at: item.rated_at,
              watched: item.watched,
              watched_at: item.watched_at,
              favorite: item.favorite,
              reaction: item.reaction,
              tags: item.tags,
              note: item.note,
              updated_at: now,
            })
            .run()
        }
      }

      const validFeedback = data.feedback.filter((f) => titleMap.has(f.tmdb_id))
      for (const fb of validFeedback) {
        runtime.db
          .insert(feedback)
          .values({
            user_id: user.id,
            media_type: fb.media_type,
            tmdb_id: fb.tmdb_id,
            kind: fb.kind,
            until: fb.until,
            created_at: fb.created_at,
          })
          .onConflictDoUpdate({
            target: [feedback.user_id, feedback.media_type, feedback.tmdb_id],
            set: { kind: fb.kind, until: fb.until, created_at: fb.created_at },
          })
          .run()
      }

      for (const saved of data.shortlist) {
        if (!titleMap.has(saved.tmdb_id)) continue
        runtime.db
          .insert(shortlist)
          .values({
            user_id: user.id,
            media_type: saved.media_type,
            tmdb_id: saved.tmdb_id,
            added_at: saved.added_at,
          })
          .onConflictDoUpdate({
            target: [shortlist.user_id, shortlist.media_type, shortlist.tmdb_id],
            set: { added_at: saved.added_at },
          })
          .run()
      }

      for (const fav of data.favorite_people) {
        runtime.db
          .insert(favoritePeople)
          .values({
            user_id: user.id,
            person_id: fav.person_id,
            name: fav.name,
            role: fav.role,
            profile_path: fav.profile_path,
            created_at: fav.created_at,
          })
          .onConflictDoUpdate({
            target: [favoritePeople.user_id, favoritePeople.person_id],
            set: { name: fav.name, role: fav.role, profile_path: fav.profile_path },
          })
          .run()
      }

      refreshReactionRatings(runtime.db, user.id)
      runtime.db
        .update(users)
        .set({
          region: data.profile.region,
          languages: data.profile.languages,
          subscriptions: data.profile.subscriptions,
          show_rent_buy: data.profile.show_rent_buy,
          show_continue_watching: data.profile.show_continue_watching,
          ...(data.profile.birth_year != null ? { birth_year: data.profile.birth_year } : {}),
        })
        .where(eq(users.id, user.id))
        .run()

      invalidateUserScoreCache(user.id)
      runtime.onFeedRefreshRequested?.(user.id, 'build')
      const skipped =
        data.entries.length - validEntries.length + data.feedback.length - validFeedback.length
      return c.json({ entries: validEntries.length, feedback: validFeedback.length, skipped }, 200)
    },
  )

  return app
}
