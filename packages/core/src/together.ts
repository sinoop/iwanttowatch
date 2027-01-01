/**
 * Pure Watch Together helpers: taste-card JSON codec, group score blending
 * (average with least-misery penalty), and taste share link fetching.
 */

export const SHARE_FORMAT = 'iwanttowatch-taste'
export const MAX_SHARED_LABELS = 1000
export const FETCH_TIMEOUT_MS = 10_000
export const MISERY_THRESHOLD = 0.6
export const MISERY_PENALTY = 2.0

export class ShareError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShareError'
  }
}

export class ShareRevoked extends ShareError {
  constructor(message: string) {
    super(message)
    this.name = 'ShareRevoked'
  }
}

export interface SharedLabel {
  tmdb_id: number
  value: number
  weight: number
  explicit: boolean
}

export interface SharedTastePayload {
  format: typeof SHARE_FORMAT
  version: 1
  labels: SharedLabel[]
  seen: number[]
}

export interface ParsedShare {
  labels: SharedLabel[]
  seen: number[]
}

export function buildSharedProfile(
  labels: readonly SharedLabel[],
  seenIds: Iterable<number>,
): SharedTastePayload {
  const ordered = [...labels].sort((a, b) => {
    if (a.explicit !== b.explicit) return a.explicit ? -1 : 1
    return b.weight - a.weight
  })
  const seen = [...new Set(seenIds)].sort((a, b) => a - b)
  return {
    format: SHARE_FORMAT,
    version: 1,
    labels: ordered.slice(0, MAX_SHARED_LABELS).map((x) => ({
      tmdb_id: x.tmdb_id,
      value: x.value,
      weight: x.weight,
      explicit: x.explicit,
    })),
    seen,
  }
}

function toIntStrict(value: unknown): number {
  if (typeof value === 'boolean') throw new Error('boolean not int')
  const n = Number(value)
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error('not int')
  return n
}

function toFloatStrict(value: unknown): number {
  if (typeof value === 'boolean') throw new Error('boolean not float')
  const n = Number(value)
  if (!Number.isFinite(n)) throw new Error('not float')
  return n
}

export function parseShare(data: unknown): ParsedShare {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ShareError("This isn't an iWantToWatch taste profile")
  }
  const rec = data as Record<string, unknown>
  if (rec.format !== SHARE_FORMAT || !Array.isArray(rec.labels) || !Array.isArray(rec.seen)) {
    throw new ShareError("This isn't an iWantToWatch taste profile")
  }
  try {
    const labels: SharedLabel[] = rec.labels.slice(0, MAX_SHARED_LABELS).map((entry) => {
      if (!entry || typeof entry !== 'object') throw new Error('bad label')
      const x = entry as Record<string, unknown>
      if (!('tmdb_id' in x) || !('value' in x) || !('weight' in x) || !('explicit' in x)) {
        throw new Error('missing field')
      }
      return {
        tmdb_id: toIntStrict(x.tmdb_id),
        value: Math.min(Math.max(toFloatStrict(x.value), 0.0), 1.0),
        weight: Math.min(Math.max(toFloatStrict(x.weight), 0.0), 1.0),
        explicit: Boolean(x.explicit),
      }
    })
    const seen = rec.seen.map((id) => toIntStrict(id))
    return { labels, seen }
  } catch {
    throw new ShareError("This isn't an iWantToWatch taste profile")
  }
}

export async function fetchShare(
  link: string,
  fetchFn: typeof fetch = fetch,
): Promise<ParsedShare> {
  let response: Response
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      response = await fetchFn(link, { redirect: 'follow', signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    throw new ShareError(`Couldn't reach the link: ${String(error)}`)
  }
  if (response.status === 403 || response.status === 404 || response.status === 410) {
    throw new ShareRevoked('The link was revoked or is wrong')
  }
  if (response.status >= 400) {
    throw new ShareError(`The link answered HTTP ${response.status}`)
  }
  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw new ShareError("The link isn't an iWantToWatch taste profile")
  }
  try {
    return parseShare(payload)
  } catch {
    throw new ShareError("The link isn't an iWantToWatch taste profile")
  }
}

/**
 * The average match, minus a penalty for anyone likely to be miserable.
 */
export function groupScore(matches: readonly number[]): number {
  const minMatch = Math.min(...matches)
  const misery = Math.max(0.0, MISERY_THRESHOLD - minMatch)
  const avg = matches.reduce((sum, x) => sum + x, 0) / matches.length
  return avg - MISERY_PENALTY * misery
}

export type PassAndPlayChoice = 'yes' | 'maybe' | 'no'

export interface PassAndPlayCandidate {
  tmdb_id: number
  title: string
  match?: number | null
}

export interface PassAndPlayRankedItem<T extends PassAndPlayCandidate> {
  item: T
  yes: string[]
  maybe: string[]
  no: string[]
  score: number
  vetoed: boolean
}

/**
 * Rank pass-and-play group voting candidates on a single device.
 * Mirrors least-misery consensus: films with zero vetoes ("no") always rank ahead
 * of vetoed films, then by weighted vote score (yes=+2, maybe=+1, no=-3), then
 * by yes count, then by the Watch Together group match percentage.
 */
export function tallyPassAndPlay<T extends PassAndPlayCandidate>(
  candidates: readonly T[],
  votesByPlayer: Record<string, Record<number, PassAndPlayChoice>>,
): PassAndPlayRankedItem<T>[] {
  const players = Object.keys(votesByPlayer)
  const ranked: PassAndPlayRankedItem<T>[] = candidates.map((item) => {
    const yes: string[] = []
    const maybe: string[] = []
    const no: string[] = []
    for (const player of players) {
      const choice = votesByPlayer[player]?.[item.tmdb_id]
      if (choice === 'yes') yes.push(player)
      else if (choice === 'maybe') maybe.push(player)
      else if (choice === 'no') no.push(player)
    }
    const score = yes.length * 2 + maybe.length - no.length * 3
    return {
      item,
      yes,
      maybe,
      no,
      score,
      vetoed: no.length > 0,
    }
  })

  ranked.sort((a, b) => {
    if (a.vetoed !== b.vetoed) return a.vetoed ? 1 : -1
    if (b.score !== a.score) return b.score - a.score
    if (b.yes.length !== a.yes.length) return b.yes.length - a.yes.length
    return (b.item.match ?? 0) - (a.item.match ?? 0)
  })
  return ranked
}
