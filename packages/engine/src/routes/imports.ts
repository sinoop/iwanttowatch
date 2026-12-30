import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { ImportFormatError, parseExport } from '@iwanttowatch/core'
import { and, asc, desc, eq } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import type { EngineRuntime } from '../context'
import { importJobs, importRows } from '../db'
import { CandidateSchema, ErrorSchema, readMultipartForm, requireAdult } from '../schemas'
import { createImportJob, resolveManualImportRow, runImportJob } from '../services/imports'

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024

const ImportCountsSchema = z.object({
  total: z.number().int(),
  pending: z.number().int(),
  matched: z.number().int(),
  review: z.number().int(),
  skipped: z.number().int(),
})

const ImportJobOutSchema = z
  .object({
    id: z.number().int(),
    source: z.string(),
    filename: z.string(),
    status: z.string(),
    error: z.string().nullable(),
    created_at: z.string(),
    finished_at: z.string().nullable(),
    counts: ImportCountsSchema,
  })
  .openapi('ImportJobOut')

const ImportRowOutSchema = z
  .object({
    id: z.number().int(),
    title: z.string(),
    year: z.number().int().nullable(),
    rating: z.number().nullable(),
    status: z.string(),
    tmdb_id: z.number().int().nullable(),
    candidates: z.array(CandidateSchema),
    message: z.string().nullable(),
  })
  .openapi('ImportRowOut')

function serializeJob(runtime: EngineRuntime, job: typeof importJobs.$inferSelect) {
  const rows = runtime.db
    .select({ status: importRows.status })
    .from(importRows)
    .where(eq(importRows.job_id, job.id))
    .all()
  const counts = { total: rows.length, pending: 0, matched: 0, review: 0, skipped: 0 }
  for (const r of rows) {
    if (r.status === 'pending') counts.pending++
    else if (r.status === 'matched') counts.matched++
    else if (r.status === 'review') counts.review++
    else if (r.status === 'skipped') counts.skipped++
  }
  return {
    id: job.id,
    source: job.source,
    filename: job.filename,
    status: job.status,
    error: job.error,
    created_at: job.created_at,
    finished_at: job.finished_at,
    counts,
  }
}

function serializeRow(row: typeof importRows.$inferSelect) {
  return {
    id: row.id,
    title: String(row.data.title ?? ''),
    year: typeof row.data.year === 'number' ? row.data.year : null,
    rating: typeof row.data.rating === 'number' ? row.data.rating : null,
    status: row.status,
    tmdb_id: row.tmdb_id,
    candidates: row.candidates.map((c) => ({
      tmdb_id: Number(c.tmdb_id ?? c.id ?? 0),
      title: String(c.title ?? ''),
      original_title: String(c.original_title ?? c.title ?? ''),
      original_language: String(c.original_language ?? 'en'),
      year: typeof c.year === 'number' ? c.year : null,
      poster_path: typeof c.poster_path === 'string' ? c.poster_path : null,
      why: typeof c.why === 'string' ? c.why : null,
    })),
    message: row.message,
  }
}

export function createImportsRouter(runtime: EngineRuntime): OpenAPIHono {
  const app = new OpenAPIHono()

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/imports',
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
        201: { description: 'Created import job', content: { 'application/json': { schema: ImportJobOutSchema } } },
        400: { description: 'Unrecognised export file', content: { 'application/json': { schema: ErrorSchema } } },
        413: { description: 'File too large', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const form = await readMultipartForm(c)
      const file = form.files.file
      if (!file) {
        throw new HTTPException(400, { message: 'Missing uploaded file' })
      }
      if (file.size > MAX_UPLOAD_BYTES) {
        throw new HTTPException(413, { message: 'The file is larger than 20 MB' })
      }
      const bytes = await file.bytes()
      if (bytes.byteLength > MAX_UPLOAD_BYTES) {
        throw new HTTPException(413, { message: 'The file is larger than 20 MB' })
      }
      let parsed: ReturnType<typeof parseExport>
      try {
        parsed = parseExport(file.name || 'upload.csv', bytes)
      } catch (err) {
        if (err instanceof ImportFormatError) {
          throw new HTTPException(400, { message: err.message })
        }
        throw err
      }
      const job = createImportJob(
        runtime.db,
        user.id,
        parsed.source,
        file.name || 'upload.csv',
        parsed.rows,
      )
      if (runtime.onImportCreated) {
        runtime.onImportCreated(job.id)
      } else {
        await runImportJob(runtime, job.id)
      }
      const refreshed = runtime.db.select().from(importJobs).where(eq(importJobs.id, job.id)).get()!
      return c.json(serializeJob(runtime, refreshed), 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/imports',
      responses: {
        200: {
          description: 'List user import jobs',
          content: { 'application/json': { schema: z.array(ImportJobOutSchema) } },
        },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const jobs = runtime.db
        .select()
        .from(importJobs)
        .where(eq(importJobs.user_id, user.id))
        .orderBy(desc(importJobs.id))
        .all()
      return c.json(
        jobs.map((j) => serializeJob(runtime, j)),
        200,
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: '/api/v1/imports/{job_id}/rows',
      request: {
        params: z.object({ job_id: z.coerce.number().int() }),
        query: z.object({ status: z.string().optional() }),
      },
      responses: {
        200: {
          description: 'Import job rows',
          content: { 'application/json': { schema: z.array(ImportRowOutSchema) } },
        },
        404: { description: 'Job not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    (c) => {
      const user = requireAdult(runtime, c)
      const { job_id } = c.req.valid('param')
      const { status } = c.req.valid('query')
      const job = runtime.db
        .select()
        .from(importJobs)
        .where(and(eq(importJobs.id, job_id), eq(importJobs.user_id, user.id)))
        .get()
      if (!job) throw new HTTPException(404, { message: 'Import job not found' })
      const conds = [eq(importRows.job_id, job_id)]
      if (status) conds.push(eq(importRows.status, status))
      const rows = runtime.db
        .select()
        .from(importRows)
        .where(and(...conds))
        .orderBy(asc(importRows.position))
        .all()
      return c.json(rows.map(serializeRow), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/imports/{job_id}/retry',
      request: { params: z.object({ job_id: z.coerce.number().int() }) },
      responses: {
        200: { description: 'Retried import job', content: { 'application/json': { schema: ImportJobOutSchema } } },
        404: { description: 'Job not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const { job_id } = c.req.valid('param')
      const job = runtime.db
        .select()
        .from(importJobs)
        .where(and(eq(importJobs.id, job_id), eq(importJobs.user_id, user.id)))
        .get()
      if (!job) throw new HTTPException(404, { message: 'Import job not found' })
      runtime.db
        .update(importJobs)
        .set({ status: 'pending', error: null })
        .where(eq(importJobs.id, job_id))
        .run()
      if (runtime.onImportCreated) {
        runtime.onImportCreated(job_id)
      } else {
        await runImportJob(runtime, job_id)
      }
      const refreshed = runtime.db.select().from(importJobs).where(eq(importJobs.id, job_id)).get()!
      return c.json(serializeJob(runtime, refreshed), 200)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: '/api/v1/imports/{job_id}/rows/{row_id}/resolve',
      request: {
        params: z.object({
          job_id: z.coerce.number().int(),
          row_id: z.coerce.number().int(),
        }),
        body: {
          content: {
            'application/json': {
              schema: z.object({ tmdb_id: z.number().int().nullable() }),
            },
          },
        },
      },
      responses: {
        200: { description: 'Resolved row', content: { 'application/json': { schema: ImportRowOutSchema } } },
        404: { description: 'Row not found', content: { 'application/json': { schema: ErrorSchema } } },
      },
    }),
    async (c) => {
      const user = requireAdult(runtime, c)
      const { job_id, row_id } = c.req.valid('param')
      const { tmdb_id } = c.req.valid('json')
      const resolved = await resolveManualImportRow(runtime, user.id, job_id, row_id, tmdb_id)
      if (!resolved) throw new HTTPException(404, { message: 'Import row not found' })
      return c.json(serializeRow(resolved), 200)
    },
  )

  return app
}
