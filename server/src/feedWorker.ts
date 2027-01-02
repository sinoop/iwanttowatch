/**
 * Background feed build and debounced rescore worker,
 * mirroring FeedWorker in server/src/iwanttowatch/feed.py.
 */

import {
  SCOPED_FEED_STALE_MS,
  buildFeed,
  buildScopedFeed,
  feedBuilds,
  invalidateUserScoreCache,
  rescoreFeed,
  scopedFeedBuilds,
  users,
  type EngineRuntime,
  type ScopedFeedScope,
} from '@iwanttowatch/engine'
import { and, eq, inArray } from 'drizzle-orm'
import { isImdbEnabled, updateImdbRatings } from './imdb'

export type { ScopedFeedScope }

export const DEFAULT_RESCORE_DELAY_MS = 2_000
export const DEFAULT_REBUILD_CHECK_MS = 3600 * 1000
export const FEED_REFRESH_AFTER_MS = 24 * 3600 * 1000

type FeedJob =
  | { kind: 'build'; userId: number; scope: 'main' | ScopedFeedScope }
  | { kind: 'rescore'; userId: number }

export interface FeedWorkerOptions {
  dataDir: string
  rescoreDelayMs?: number
  rebuildCheckMs?: number
  imdbRatingsUrl?: string
  onFeedBuilt?: (userId: number) => Promise<void> | void
  onError?: (msg: string) => void
}

export class FeedWorker {
  private readonly queue: FeedJob[] = []
  private readonly rescoreTimers = new Map<number, ReturnType<typeof setTimeout>>()
  private readonly rescoringUsers = new Set<number>()
  private processing = false
  private idleResolvers: (() => void)[] = []
  private periodicTimer: ReturnType<typeof setInterval> | null = null
  private stopped = false

  private readonly dataDir: string
  private readonly rescoreDelayMs: number
  private readonly rebuildCheckMs: number
  private readonly imdbRatingsUrl?: string
  private readonly onFeedBuilt?: (userId: number) => Promise<void> | void
  private readonly onError?: (msg: string) => void

  constructor(
    private readonly runtime: EngineRuntime,
    options: FeedWorkerOptions,
  ) {
    this.dataDir = options.dataDir
    this.rescoreDelayMs = options.rescoreDelayMs ?? DEFAULT_RESCORE_DELAY_MS
    this.rebuildCheckMs = options.rebuildCheckMs ?? DEFAULT_REBUILD_CHECK_MS
    this.imdbRatingsUrl = options.imdbRatingsUrl
    this.onFeedBuilt = options.onFeedBuilt
    this.onError = options.onError
  }

  start(): void {
    this.stopped = false
    const unfinished = this.runtime.db
      .select({ user_id: feedBuilds.user_id })
      .from(feedBuilds)
      .where(inArray(feedBuilds.status, ['queued', 'building']))
      .all()
    for (const row of unfinished) {
      this.enqueue({ kind: 'build', userId: row.user_id, scope: 'main' })
    }
    const unfinishedScoped = this.runtime.db
      .select({ user_id: scopedFeedBuilds.user_id, scope: scopedFeedBuilds.scope })
      .from(scopedFeedBuilds)
      .where(inArray(scopedFeedBuilds.status, ['queued', 'building']))
      .all()
    for (const row of unfinishedScoped) {
      if (row.scope === 'theatrical' || row.scope === 'recently_added') {
        this.enqueue({ kind: 'build', userId: row.user_id, scope: row.scope })
      }
    }

    if (!this.periodicTimer) {
      this.periodicTimer = setInterval(() => {
        this.queueStaleFeeds()
      }, this.rebuildCheckMs)
      this.periodicTimer.unref?.()
    }
  }

  stop(): void {
    this.stopped = true
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer)
      this.periodicTimer = null
    }
    for (const timer of this.rescoreTimers.values()) {
      clearTimeout(timer)
    }
    this.rescoreTimers.clear()
    this.rescoringUsers.clear()
  }

  request(userId: number, scope: 'main' | ScopedFeedScope = 'main'): void {
    invalidateUserScoreCache(userId)
    if (scope === 'main') {
      const existing = this.runtime.db
        .select()
        .from(feedBuilds)
        .where(eq(feedBuilds.user_id, userId))
        .get()
      if (existing?.status === 'queued') return
      if (existing?.status !== 'building') {
        this.runtime.db
          .insert(feedBuilds)
          .values({ user_id: userId, status: 'queued', step: null, error: null, built_at: null })
          .onConflictDoUpdate({
            target: feedBuilds.user_id,
            set: { status: 'queued', error: null },
          })
          .run()
      }
    } else {
      const existing = this.runtime.db
        .select()
        .from(scopedFeedBuilds)
        .where(and(eq(scopedFeedBuilds.user_id, userId), eq(scopedFeedBuilds.scope, scope)))
        .get()
      if (existing?.status === 'queued') return
      if (existing?.status !== 'building') {
        this.runtime.db
          .insert(scopedFeedBuilds)
          .values({
            user_id: userId,
            scope,
            status: 'queued',
            step: null,
            error: null,
            built_at: null,
          })
          .onConflictDoUpdate({
            target: [scopedFeedBuilds.user_id, scopedFeedBuilds.scope],
            set: { status: 'queued', error: null },
          })
          .run()
      }
    }
    this.enqueue({ kind: 'build', userId, scope })
  }

  rescoreSoon(userId: number): void {
    invalidateUserScoreCache(userId)
    const prev = this.rescoreTimers.get(userId)
    if (prev) clearTimeout(prev)
    this.rescoringUsers.add(userId)
    const timer = setTimeout(() => {
      this.rescoreTimers.delete(userId)
      this.enqueue({ kind: 'rescore', userId })
    }, this.rescoreDelayMs)
    timer.unref?.()
    this.rescoreTimers.set(userId, timer)
  }

  isRescoring(userId: number): boolean {
    return this.rescoringUsers.has(userId)
  }

  async waitUntilIdle(): Promise<void> {
    // Flush any pending debounced rescore timers immediately for deterministic tests.
    for (const [userId, timer] of Array.from(this.rescoreTimers.entries())) {
      clearTimeout(timer)
      this.rescoreTimers.delete(userId)
      this.enqueue({ kind: 'rescore', userId })
    }
    if (!this.processing && this.queue.length === 0) return
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve)
    })
  }

  private queueStaleFeeds(): void {
    const now = Date.now()
    const cutoff = now - FEED_REFRESH_AFTER_MS
    const scopedCutoff = now - SCOPED_FEED_STALE_MS
    const allUsers = this.runtime.db.select({ id: users.id }).from(users).all()
    const builds = new Map(
      this.runtime.db
        .select()
        .from(feedBuilds)
        .all()
        .map((b) => [b.user_id, b]),
    )
    for (const u of allUsers) {
      const b = builds.get(u.id)
      if (!b?.built_at) continue
      const builtMs = Date.parse(b.built_at)
      if (!Number.isNaN(builtMs) && builtMs < cutoff) {
        this.request(u.id, 'main')
      }
    }

    const scopedRows = this.runtime.db
      .select()
      .from(scopedFeedBuilds)
      .where(inArray(scopedFeedBuilds.scope, ['recently_added', 'theatrical']))
      .all()
    for (const row of scopedRows) {
      if (!row.built_at) continue
      const builtMs = Date.parse(row.built_at)
      if (!Number.isNaN(builtMs) && builtMs < scopedCutoff) {
        if (row.scope === 'recently_added' || row.scope === 'theatrical') {
          this.request(row.user_id, row.scope)
        }
      }
    }
  }

  private enqueue(job: FeedJob): void {
    if (this.stopped) return
    this.queue.push(job)
    if (!this.processing) {
      void this.drain()
    }
  }

  private async drain(): Promise<void> {
    this.processing = true
    try {
      while (this.queue.length > 0 && !this.stopped) {
        const job = this.queue.shift()!
        try {
          if (job.kind === 'rescore') {
            rescoreFeed(this.runtime.db, job.userId)
          } else if (job.scope === 'main') {
            if (isImdbEnabled(this.runtime.db)) {
              await updateImdbRatings(this.runtime.db, this.dataDir, {
                fetchFn: this.runtime.fetchFn,
                ratingsUrl: this.imdbRatingsUrl,
                onWarn: this.onError,
              })
            }
            await buildFeed(this.runtime, job.userId)
            await this.onFeedBuilt?.(job.userId)
          } else {
            const userRow = this.runtime.db
              .select()
              .from(users)
              .where(eq(users.id, job.userId))
              .get()
            if (userRow) {
              await buildScopedFeed(this.runtime, userRow, job.scope)
            }
          }
        } catch (err) {
          this.onError?.(`Feed worker job (${job.kind} user=${job.userId}) failed: ${String(err)}`)
        } finally {
          if (job.kind === 'rescore' && !this.rescoreTimers.has(job.userId)) {
            this.rescoringUsers.delete(job.userId)
          }
        }
      }
    } finally {
      this.processing = false
      const resolvers = this.idleResolvers.splice(0)
      for (const resolve of resolvers) resolve()
    }
  }
}
