/**
 * Background import job queue worker, mirroring ImportWorker in server/src/iwanttowatch/imports.py.
 */

import {
  importJobs,
  refreshReactionRatings,
  runImportJob,
  type EngineRuntime,
} from '@iwanttowatch/engine'
import { eq, inArray } from 'drizzle-orm'

export interface ImportWorkerOptions {
  onDone?: (userId: number) => void
  onError?: (msg: string) => void
}

export class ImportWorker {
  private readonly queue: number[] = []
  private processing = false
  private stopped = false
  private idleResolvers: (() => void)[] = []

  constructor(
    private readonly runtime: EngineRuntime,
    private readonly options: ImportWorkerOptions = {},
  ) {}

  start(): void {
    this.stopped = false
    const unfinished = this.runtime.db
      .select({ id: importJobs.id })
      .from(importJobs)
      .where(inArray(importJobs.status, ['pending', 'running']))
      .all()
    for (const row of unfinished) {
      this.submit(row.id)
    }
  }

  stop(): void {
    this.stopped = true
  }

  submit(jobId: number): void {
    if (this.stopped) return
    this.queue.push(jobId)
    if (!this.processing) {
      void this.drain()
    }
  }

  async waitUntilIdle(): Promise<void> {
    if (!this.processing && this.queue.length === 0) return
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve)
    })
  }

  private async drain(): Promise<void> {
    this.processing = true
    try {
      while (this.queue.length > 0 && !this.stopped) {
        const jobId = this.queue.shift()!
        try {
          await runImportJob(this.runtime, jobId)
          const job = this.runtime.db
            .select()
            .from(importJobs)
            .where(eq(importJobs.id, jobId))
            .get()
          if (job && job.status === 'done') {
            refreshReactionRatings(this.runtime.db, job.user_id)
            this.options.onDone?.(job.user_id)
          }
        } catch (err) {
          this.options.onError?.(`Import job ${jobId} crashed: ${String(err)}`)
          this.runtime.db
            .update(importJobs)
            .set({ status: 'failed', error: 'Unexpected error; see the server log' })
            .where(eq(importJobs.id, jobId))
            .run()
        }
      }
    } finally {
      this.processing = false
      const resolvers = this.idleResolvers.splice(0)
      for (const resolve of resolvers) resolve()
    }
  }
}
