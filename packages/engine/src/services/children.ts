/**
 * Child profile helpers, family-tagged film queries, themes note & family watchability generation.
 */

import {
  FAMILY_WATCHABILITY_SYSTEM,
  KNOWN_CERTIFICATES,
  LlmError,
  THEMES_SYSTEM,
  childAge,
  limitForAge,
  normalizeFamilyWatchability,
  parseTmdbCertificationsScale,
  titleContextLines,
  type Certificate,
  type FamilyWatchability,
  type LlmProvider,
  type TmdbClient,
} from '@iwanttowatch/core'
import { and, desc, eq, inArray, isNotNull, or } from 'drizzle-orm'
import { titles, userTitles, users, type EngineDb, type TitleRow, type UserRow } from '../db'
import { rowToTitleRecord } from './catalog'

const CERTIFICATIONS_CACHE_MS = 30 * 24 * 3600 * 1000

export async function fetchRegionScale(
  region: string,
  tmdb: TmdbClient | null,
): Promise<readonly Certificate[]> {
  if (region in KNOWN_CERTIFICATES) return KNOWN_CERTIFICATES[region]!
  if (!tmdb) return []
  try {
    const raw = await tmdb.get<{
      certifications?: Record<string, { certification?: string; meaning?: string; order?: number }[]>
    }>('/certification/movie/list', undefined, CERTIFICATIONS_CACHE_MS)
    return parseTmdbCertificationsScale(raw.certifications?.[region])
  } catch {
    return []
  }
}

export async function refreshChildLimit(
  db: EngineDb,
  user: UserRow,
  tmdb: TmdbClient | null,
  today = new Date(),
): Promise<{ max_certificate: string; allowed_certificates: string[] } | null> {
  const age = childAge(user.birth_year, today)
  if (age === null) return null
  const scale = await fetchRegionScale(user.region, tmdb)
  const limit = limitForAge(user.region, age, scale)
  if (!limit) return null
  db.update(users)
    .set({ max_certificate: limit.maxCertificate, allowed_certificates: limit.allowed })
    .where(eq(users.id, user.id))
    .run()
  return { max_certificate: limit.maxCertificate, allowed_certificates: limit.allowed }
}

export function familyTaggedFilms(db: EngineDb): Set<number> {
  const rows = db
    .select({ tmdb_id: userTitles.tmdb_id, tags: userTitles.tags })
    .from(userTitles)
    .innerJoin(users, eq(users.id, userTitles.user_id))
    .where(and(eq(users.is_child, false), inArray(userTitles.reaction, ['liked', 'loved'])))
    .all()
  const out = new Set<number>()
  for (const row of rows) {
    if (row.tags.includes('great_with_family')) out.add(row.tmdb_id)
  }
  return out
}

export function libraryOwners(db: EngineDb, user: UserRow): number[] {
  if (!user.is_child) return [user.id]
  return db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.is_child, false))
    .all()
    .map((r) => r.id)
}

export function userWatchedTitles(db: EngineDb, userId: number, limit = 50): string[] {
  const rows = db
    .select({ title: titles.title })
    .from(titles)
    .innerJoin(userTitles, eq(userTitles.tmdb_id, titles.tmdb_id))
    .where(
      and(
        eq(userTitles.user_id, userId),
        or(
          eq(userTitles.watched, true),
          isNotNull(userTitles.rating),
          isNotNull(userTitles.reaction),
        ),
      ),
    )
    .orderBy(desc(userTitles.updated_at))
    .limit(limit)
    .all()
  const seen = new Set<string>()
  const out: string[] = []
  for (const r of rows) {
    if (r.title && !seen.has(r.title)) {
      seen.add(r.title)
      out.push(r.title)
    }
  }
  return out
}

export async function generateThemesNote(
  db: EngineDb,
  title: TitleRow,
  llm: LlmProvider,
  options: { userId?: number | null; force?: boolean } = {},
): Promise<string> {
  if (title.themes_note && !options.force) return title.themes_note
  const lines = titleContextLines(rowToTitleRecord(title))
  if (options.userId != null) {
    const watched = userWatchedTitles(db, options.userId)
    lines.push(watched.length > 0 ? `Films I watched already: ${watched.join(', ')}` : 'Films I watched already: None')
  } else {
    lines.push('Films I watched already: None')
  }
  const raw = await llm.generate(THEMES_SYSTEM, lines.join('\n'))
  const text = raw.trim().replace(/^["“”]+|["“”]+$/g, '').trim()
  if (!text) throw new LlmError('The LLM returned an empty answer')
  db.update(titles).set({ themes_note: text }).where(and(eq(titles.media_type, title.media_type), eq(titles.tmdb_id, title.tmdb_id))).run()
  return text
}

export async function generateFamilyWatchability(
  db: EngineDb,
  title: TitleRow,
  llm: LlmProvider,
  options: { force?: boolean } = {},
): Promise<FamilyWatchability> {
  if (!options.force) {
    const cached = normalizeFamilyWatchability(title.family_watchability)
    if (cached) return cached
  }
  const lines = titleContextLines(rowToTitleRecord(title), { includeCertifications: true })
  const text = await llm.generate(FAMILY_WATCHABILITY_SYSTEM, lines.join('\n'), { jsonReply: true })
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new LlmError("The LLM's answer wasn't JSON")
  let answer: unknown
  try {
    answer = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new LlmError("The LLM's answer wasn't JSON")
  }
  const parsed = normalizeFamilyWatchability(answer)
  if (!parsed) throw new LlmError("The LLM's answer was missing required family watchability fields")
  db.update(titles)
    .set({ family_watchability: parsed })
    .where(and(eq(titles.media_type, title.media_type), eq(titles.tmdb_id, title.tmdb_id)))
    .run()
  return parsed
}
