/**
 * Cross-language remakes & originals service backed by Wikidata SPARQL and
 * optional AI fallback verified against TMDb metadata, cached 30 days in api_cache.
 */

import {
  REMAKES_AI_SYSTEM,
  areTitlesRemakeLinked,
  fetchWikidataRelatedIds,
  type LlmProvider,
  type RelatedFilmIds,
  type TmdbClient,
} from '@iwanttowatch/core'
import type { EngineRuntime } from '../context'
import { DrizzleApiCacheStore, type TitleRow } from '../db'
import { ensureTitles, findByTitle, rowToTitleRecord } from './catalog'

const CACHE_TTL_MS = 30 * 24 * 3600 * 1000

export async function getWikidataRelatedIds(
  runtime: EngineRuntime,
  tmdbId: number,
): Promise<RelatedFilmIds> {
  const cache = new DrizzleApiCacheStore(runtime.db)
  const key = `wikidata:related:${tmdbId}`
  const cached = cache.get(key) as RelatedFilmIds | null
  if (cached) return cached
  const found = await fetchWikidataRelatedIds(tmdbId, {
    version: runtime.version,
    fetchFn: runtime.fetchFn,
  })
  cache.set(key, found, CACHE_TTL_MS)
  return found
}

export async function getAiRelatedIds(
  runtime: EngineRuntime,
  tmdb: TmdbClient,
  llm: LlmProvider,
  film: TitleRow,
): Promise<RelatedFilmIds> {
  const cache = new DrizzleApiCacheStore(runtime.db)
  const key = `ai:related:${film.tmdb_id}`
  const cached = cache.get(key) as RelatedFilmIds | null
  if (cached) return cached

  const original = film.original_title !== film.title ? ` / ${film.original_title}` : ''
  const director = film.directors[0]?.name ? `, dir. ${film.directors[0].name}` : ''
  const prompt = `${film.title}${original} (${film.year ?? '?'}, ${film.original_language}${director})`

  let answer: Record<string, unknown>
  try {
    const text = await llm.generate(REMAKES_AI_SYSTEM, prompt, { jsonReply: true })
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end < start) return { originals: [], remakes: [] }
    const parsed = JSON.parse(text.slice(start, end + 1))
    answer = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return { originals: [], remakes: [] }
  }

  const extractNamed = (value: unknown): [string, number | null][] => {
    const items = Array.isArray(value) ? value : [value]
    const out: [string, number | null][] = []
    for (const item of items) {
      if (item && typeof item === 'object' && typeof (item as { title?: unknown }).title === 'string') {
        const rec = item as { title: string; year?: unknown }
        const yr = typeof rec.year === 'number' && Number.isInteger(rec.year) ? rec.year : null
        out.push([rec.title, yr])
      }
    }
    return out
  }

  const wantedOriginals = extractNamed(answer.original)
  const wantedRemakes = extractNamed(answer.remakes)

  const matchList = async (list: [string, number | null][]): Promise<number[]> => {
    const ids: number[] = []
    for (const [name, year] of list) {
      const m = await findByTitle(tmdb, name, year)
      if (m.tmdbId !== null) ids.push(m.tmdbId)
    }
    return ids
  }

  const [origMatched, remakeMatched] = await Promise.all([
    matchList(wantedOriginals),
    matchList(wantedRemakes),
  ])
  const titleMap = await ensureTitles(runtime.db, tmdb, [...origMatched, ...remakeMatched])
  const filmRecord = rowToTitleRecord(film)
  const year = film.year

  const fits = (id: number, kind: 'originals' | 'remakes'): boolean => {
    const other = titleMap.get(id)
    if (!other || id === film.tmdb_id || year == null || other.year == null) return false
    const otherRecord = rowToTitleRecord(other)
    return kind === 'originals'
      ? other.year < year && areTitlesRemakeLinked(otherRecord, filmRecord)
      : other.year > year && areTitlesRemakeLinked(filmRecord, otherRecord)
  }

  const found: RelatedFilmIds = {
    originals: [...new Set(origMatched.filter((id) => fits(id, 'originals')))].sort((a, b) => a - b),
    remakes: [...new Set(remakeMatched.filter((id) => fits(id, 'remakes')))].sort((a, b) => a - b),
  }
  cache.set(key, found, CACHE_TTL_MS)
  return found
}
