/**
 * Optional GitHub Releases update checker with in-memory caching,
 * mirroring server/src/iwanttowatch/updates.py.
 */

import { getSetting, setSetting, utcnowIso, type EngineDb } from '@iwanttowatch/engine'

export const RELEASES_API_URL = 'https://api.github.com/repos/sinoop/iwanttowatch/releases/latest'
export const RELEASES_PAGE_URL = 'https://github.com/sinoop/iwanttowatch/releases'
export const UPDATE_CHECK_SETTING = 'update_check'

export const DEFAULT_CHECK_INTERVAL_MS = 6 * 3600 * 1000
export const DEFAULT_ERROR_RETRY_INTERVAL_MS = 15 * 60 * 1000
export const DEFAULT_UPDATE_TIMEOUT_MS = 5_000

const SEMVER_RE = /^[vV]?(\d+(?:\.\d+)*)$/

export interface UpdateStatus {
  enabled: boolean
  latest_version: string | null
  latest_release_url: string | null
  update_available: boolean
  checked_at: string | null
}

export function isUpdateCheckEnabled(db: EngineDb): boolean {
  return getSetting(db, UPDATE_CHECK_SETTING) !== 'off'
}

export function setUpdateCheckEnabled(db: EngineDb, enabled: boolean): void {
  setSetting(db, UPDATE_CHECK_SETTING, enabled ? 'on' : 'off')
}

export function parseVersion(raw: string | null | undefined): number[] | null {
  if (!raw) return null
  const match = SEMVER_RE.exec(raw.trim())
  if (!match) return null
  return match[1]!.split('.').map((part) => Number.parseInt(part, 10))
}

export function normalizeVersion(raw: string | null | undefined): string | null {
  const parsed = parseVersion(raw)
  return parsed ? parsed.join('.') : null
}

export function isNewerVersion(
  latest: string | null | undefined,
  current: string | null | undefined,
): boolean {
  const latestParts = parseVersion(latest)
  const currentParts = parseVersion(current)
  if (!latestParts || !currentParts) return false
  const width = Math.max(latestParts.length, currentParts.length)
  for (let i = 0; i < width; i++) {
    const l = latestParts[i] ?? 0
    const c = currentParts[i] ?? 0
    if (l !== c) return l > c
  }
  return false
}

export interface UpdateCheckerOptions {
  apiUrl?: string
  currentVersion?: string
  checkIntervalMs?: number
  errorRetryIntervalMs?: number
  timeoutMs?: number
  fetchFn?: typeof fetch
}

export class UpdateChecker {
  private readonly apiUrl: string
  private readonly currentVersion: string
  private readonly checkIntervalMs: number
  private readonly errorRetryIntervalMs: number
  private readonly timeoutMs: number
  private readonly fetchFn: typeof fetch

  private latestVersion: string | null = null
  private latestReleaseUrl: string | null = null
  private checkedAt: string | null = null
  private checkedAtMs: number | null = null
  private lastOk = false
  private inFlight = false

  constructor(options: UpdateCheckerOptions = {}) {
    this.apiUrl = options.apiUrl ?? RELEASES_API_URL
    this.currentVersion = options.currentVersion ?? '0.1.1'
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
    this.errorRetryIntervalMs = options.errorRetryIntervalMs ?? DEFAULT_ERROR_RETRY_INTERVAL_MS
    this.timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS
    this.fetchFn = options.fetchFn ?? fetch
  }

  private async fetchRelease(): Promise<{
    latest: string | null
    releaseUrl: string | null
    ok: boolean
  }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const res = await this.fetchFn(this.apiUrl, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `iWantToWatch/${this.currentVersion}`,
        },
        signal: controller.signal,
        redirect: 'follow',
      })
      if (res.status !== 200) {
        return { latest: null, releaseUrl: null, ok: false }
      }
      const payload = (await res.json()) as Record<string, unknown>
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return { latest: null, releaseUrl: null, ok: false }
      }
      if (payload.draft || payload.prerelease) {
        return { latest: null, releaseUrl: null, ok: true }
      }
      const latest = normalizeVersion(typeof payload.tag_name === 'string' ? payload.tag_name : null)
      if (!latest) {
        return { latest: null, releaseUrl: null, ok: true }
      }
      const rawUrl = payload.html_url
      const releaseUrl =
        typeof rawUrl === 'string' && rawUrl.startsWith('https://') ? rawUrl : RELEASES_PAGE_URL
      return { latest, releaseUrl, ok: true }
    } catch {
      return { latest: null, releaseUrl: null, ok: false }
    } finally {
      clearTimeout(timer)
    }
  }

  private applyResult(latest: string | null, releaseUrl: string | null, ok: boolean): void {
    if (ok) {
      this.latestVersion = latest
      this.latestReleaseUrl = releaseUrl
    }
    this.lastOk = ok
    this.checkedAt = utcnowIso()
    this.checkedAtMs = Date.now()
    this.inFlight = false
  }

  async checkNow(currentVersion = this.currentVersion): Promise<UpdateStatus> {
    this.inFlight = true
    const { latest, releaseUrl, ok } = await this.fetchRelease()
    this.applyResult(latest, releaseUrl, ok)
    return this.snapshot(true, currentVersion)
  }

  getStatus(enabled: boolean, currentVersion = this.currentVersion): UpdateStatus {
    if (!enabled) {
      return {
        enabled: false,
        latest_version: null,
        latest_release_url: null,
        update_available: false,
        checked_at: null,
      }
    }
    const interval = this.lastOk ? this.checkIntervalMs : this.errorRetryIntervalMs
    const stale = this.checkedAtMs === null || Date.now() - this.checkedAtMs >= interval
    if (stale && !this.inFlight) {
      this.inFlight = true
      void this.fetchRelease().then(({ latest, releaseUrl, ok }) => {
        this.applyResult(latest, releaseUrl, ok)
      })
    }
    return this.snapshot(true, currentVersion)
  }

  private snapshot(enabled: boolean, currentVersion: string): UpdateStatus {
    return {
      enabled,
      latest_version: this.latestVersion,
      latest_release_url: this.latestReleaseUrl,
      update_available: isNewerVersion(this.latestVersion, currentVersion),
      checked_at: this.checkedAt,
    }
  }
}
