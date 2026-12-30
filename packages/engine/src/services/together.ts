/**
 * Watch Together database service: shared profiles, guest storage, household matches,
 * and least-misery group picks across household members and taste-card guests.
 */

import {
  allowedFor,
  buildSharedProfile,
  groupScore,
  score,
  type Label,
  type ParsedShare,
  type SharedTastePayload,
  type TitleRecord,
  type TmdbClient,
} from '@iwanttowatch/core'
import { eq, inArray } from 'drizzle-orm'
import {
  guests,
  recommendations,
  tasteShares,
  titles,
  utcnowIso,
  type EngineDb,
  type UserRow,
} from '../db'
import { ensureTitles, rowToTitleRecord } from './catalog'
import { familyTaggedFilms } from './children'
import { hiddenIds, isNonMovie, seenIds, userLabels } from './feed'

export interface TogetherMember {
  key: string
  name: string
  labels: Label[]
  seen: Set<number>
  hidden: Set<number>
  birth_year: number | null
  region: string | null
  allowed_certificates: string[] | null
  family_picks: Set<number>
}

export interface GroupPick {
  tmdb_id: number
  score: number
  matches: number[]
  reasons: string[]
}

export function sharedProfile(db: EngineDb, userId: number): SharedTastePayload {
  const labels = userLabels(db, userId)
  const seen = seenIds(db, userId)
  return buildSharedProfile(labels, seen)
}

export function newShareToken(): string {
  const bytes = new Uint8Array(24)
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export function shareOwner(db: EngineDb, token: string): number | null {
  const row = db
    .select({ user_id: tasteShares.user_id })
    .from(tasteShares)
    .where(eq(tasteShares.token, token))
    .get()
  return row?.user_id ?? null
}

export async function storeShare(
  db: EngineDb,
  tmdb: TmdbClient,
  guestId: number,
  data: ParsedShare,
): Promise<void> {
  await ensureTitles(
    db,
    tmdb,
    data.labels.map((l) => l.tmdb_id),
  )
  db.update(guests)
    .set({ labels: data.labels, seen: data.seen, fetched_at: utcnowIso(), error: null })
    .where(eq(guests.id, guestId))
    .run()
}

export function localMember(db: EngineDb, user: UserRow): TogetherMember {
  return {
    key: `user:${user.id}`,
    name: user.display_name,
    labels: userLabels(db, user.id),
    seen: seenIds(db, user.id),
    hidden: hiddenIds(db, user.id),
    birth_year: user.birth_year,
    region: user.region,
    allowed_certificates: user.allowed_certificates,
    family_picks: user.is_child ? familyTaggedFilms(db) : new Set(),
  }
}

export function guestMember(guest: typeof guests.$inferSelect): TogetherMember {
  return {
    key: `guest:${guest.id}`,
    name: guest.name,
    labels: guest.labels.map((x) => ({
      tmdb_id: x.tmdb_id,
      value: x.value,
      weight: x.weight,
      explicit: x.explicit,
    })),
    seen: new Set(guest.seen),
    hidden: new Set(),
    birth_year: null,
    region: null,
    allowed_certificates: null,
    family_picks: new Set(),
  }
}

function loadTitles(db: EngineDb, ids: Iterable<number>): Map<number, TitleRecord> {
  const unique = [...new Set(ids)]
  const out = new Map<number, TitleRecord>()
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500)
    for (const row of db.select().from(titles).where(inArray(titles.tmdb_id, chunk)).all()) {
      out.set(row.tmdb_id, rowToTitleRecord(row))
    }
  }
  return out
}

export function householdMatches(
  db: EngineDb,
  members: readonly TogetherMember[],
  ids: readonly number[],
): Map<number, number> {
  if (members.length === 0 || ids.length === 0) return new Map()
  const wanted = new Set<number>(ids)
  for (const m of members) for (const l of m.labels) wanted.add(l.tmdb_id)
  const titleMap = loadTitles(db, wanted)
  const found = ids.filter((id) => titleMap.has(id))
  const totals = new Map<number, number>(found.map((id) => [id, 0]))

  for (const m of members) {
    for (const s of score(titleMap, m.labels, found, {
      birthYear: m.birth_year,
      child: m.allowed_certificates !== null,
    })) {
      totals.set(s.tmdb_id, (totals.get(s.tmdb_id) ?? 0) + s.score)
    }
  }
  const out = new Map<number, number>()
  for (const [id, total] of totals.entries()) {
    out.set(id, total / members.length)
  }
  return out
}

export function groupPicks(
  db: EngineDb,
  userIds: readonly number[],
  members: readonly TogetherMember[],
  saved: readonly number[] = [],
): GroupPick[] {
  if (members.length === 0) return []
  const savedSet = new Set(saved)
  const pool = new Set<number>(saved)
  if (userIds.length > 0) {
    for (const r of db
      .select({ tmdb_id: recommendations.tmdb_id })
      .from(recommendations)
      .where(inArray(recommendations.user_id, [...userIds]))
      .all()) {
      pool.add(r.tmdb_id)
    }
  }
  for (const m of members) {
    for (const id of m.seen) pool.delete(id)
    for (const id of m.hidden) {
      if (!savedSet.has(id)) pool.delete(id)
    }
  }
  if (pool.size === 0) return []

  const wanted = new Set<number>(pool)
  for (const m of members) for (const l of m.labels) wanted.add(l.tmdb_id)
  const titleMap = loadTitles(db, wanted)

  const candidates = [...pool]
    .filter((id) => {
      const t = titleMap.get(id)
      if (!t) return false
      if (isNonMovie({ genres: t.genres, keywords: t.keywords, runtime: t.runtime ?? null })) {
        return false
      }
      return members.every((m) => allowedFor(t, m.region ?? '', m.allowed_certificates))
    })
    .sort((a, b) => a - b)
  if (candidates.length === 0) return []

  const scoredPerMember = members.map((m) => {
    const scored = score(titleMap, m.labels, candidates, {
      birthYear: m.birth_year,
      child: m.allowed_certificates !== null,
      familyPicks: m.family_picks,
    })
    return new Map(scored.map((s) => [s.tmdb_id, s]))
  })

  const picks: GroupPick[] = candidates.map((tmdbId) => {
    const matches = scoredPerMember.map((byId) => byId.get(tmdbId)!.score)
    const bestOrder = Array.from({ length: members.length }, (_, i) => i).sort(
      (a, b) => matches[b]! - matches[a]!,
    )
    const reasons: string[] = []
    for (const idx of bestOrder) {
      const firstReason = scoredPerMember[idx]!.get(tmdbId)!.reasons[0]
      if (firstReason) {
        reasons.push(`${members[idx]!.name}: ${firstReason}`)
        if (reasons.length >= 2) break
      }
    }
    return { tmdb_id: tmdbId, score: groupScore(matches), matches, reasons }
  })

  picks.sort((a, b) => b.score - a.score)
  return picks
}
