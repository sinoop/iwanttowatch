/**
 * Title normalization, Ratcliff/Obershelp similarity matching (matching Python's
 * difflib.SequenceMatcher), media filename cleaning, and TMDb payload field extraction.
 */

import { UNRATED, certificateRank } from './certificates'
import type { PersonRef, TitleRecord } from './types'

export interface MovieCandidate {
  tmdb_id: number
  title: string
  original_title: string
  original_language: string
  year: number | null
  poster_path: string | null
  votes: number
}

export interface PersonCandidate {
  id: number
  name: string
  profile_path: string | null
  known_for_department: string | null
  known_for: MovieCandidate[]
}

export function normaliseTitle(title: string): string {
  const nfkd = title.toLowerCase().normalize('NFKD')
  const stripped = nfkd.replace(/\p{Mn}+/gu, '').replace(/&/g, ' and ')
  const clean = stripped.replace(/[^\p{L}\p{N}_\s]/gu, ' ').trim()
  const withoutArticle = clean.replace(/^(the|a|an)\s+/, '')
  return withoutArticle.split(/\s+/).filter(Boolean).join(' ')
}

/**
 * Exact Ratcliff/Obershelp similarity ratio matching Python's
 * `difflib.SequenceMatcher(None, a, b).ratio()`.
 */
export function sequenceMatcherRatio(a: string, b: string): number {
  const total = a.length + b.length
  if (total === 0) return 1.0

  // Build index of character positions in b (mirroring difflib.__chain_b).
  const b2j = new Map<string, number[]>()
  for (let i = 0; i < b.length; i++) {
    const ch = b[i]!
    const list = b2j.get(ch)
    if (list) list.push(i)
    else b2j.set(ch, [i])
  }

  function findLongestMatch(
    alo: number,
    ahi: number,
    blo: number,
    bhi: number,
  ): [number, number, number] {
    let besti = alo
    let bestj = blo
    let bestsize = 0
    let j2len = new Map<number, number>()
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>()
      const positions = b2j.get(a[i]!)
      if (positions) {
        for (const j of positions) {
          if (j < blo) continue
          if (j >= bhi) break
          const k = (j2len.get(j - 1) ?? 0) + 1
          newj2len.set(j, k)
          if (k > bestsize) {
            besti = i - k + 1
            bestj = j - k + 1
            bestsize = k
          }
        }
      }
      j2len = newj2len
    }
    return [besti, bestj, bestsize]
  }

  let matches = 0
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]]
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop()!
    const [i, j, k] = findLongestMatch(alo, ahi, blo, bhi)
    if (k > 0) {
      matches += k
      if (alo < i && blo < j) queue.push([alo, i, blo, j])
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi])
    }
  }
  return (2.0 * matches) / total
}

export function titleSimilarity(
  name: string,
  candidate: { title: string; original_title: string },
): number {
  const wanted = normaliseTitle(name)
  return Math.max(
    sequenceMatcherRatio(wanted, normaliseTitle(candidate.title)),
    sequenceMatcherRatio(wanted, normaliseTitle(candidate.original_title)),
  )
}

export function selectTitleMatch(
  name: string,
  results: readonly MovieCandidate[],
  year: number | null,
  latestYear: number | null = null,
): { tmdbId: number | null; candidates: MovieCandidate[] } {
  let close = results.slice(0, 10).filter((c) => titleSimilarity(name, c) >= 0.9)
  if (year !== null) {
    close = close.filter((c) => c.year !== null && Math.abs(c.year - year) <= 1)
    const exact = close.filter((c) => c.year === year)
    if (exact.length > 0) close = exact
  }
  if (latestYear !== null) {
    close = close.filter((c) => c.year !== null && c.year <= latestYear)
  }
  if (year === null && close.length > 1) {
    close = [...close].sort((a, b) => b.votes - a.votes)
    if (close[0]!.votes >= 20 && close[0]!.votes >= 10 * close[1]!.votes) {
      close = close.slice(0, 1)
    }
  }
  if (close.length === 1) {
    return { tmdbId: close[0]!.tmdb_id, candidates: results.slice(0, 5) }
  }
  return { tmdbId: null, candidates: results.slice(0, 5) }
}

export function cleanMediaTitleAndYear(raw: string): [string, number | null] {
  let text = raw.trim()
  const isSceneOrDot =
    /\.(1080p|720p|2160p|4k|bluray|webrip|web-dl|x264|x265|dvdrip)\b/i.test(text) ||
    (text.includes('.') && !text.includes(' '))
  if (isSceneOrDot) {
    text = text.replace(/\./g, ' ').replace(/_/g, ' ')
  }

  let year: number | null = null
  const matchedBracket = /[([]\s*(19\d\d|20\d\d)\s*[)\]]/.exec(text)
  if (matchedBracket) {
    year = Number.parseInt(matchedBracket[1]!, 10)
    text = `${text.slice(0, matchedBracket.index)} ${text.slice(matchedBracket.index + matchedBracket[0].length)}`
  }

  text = text.replace(/\[[^\]]*\]/g, ' ').replace(/\([^)]*\)/g, ' ')

  const sceneMatch =
    /\b(1080p|720p|2160p|4k|uhd|bluray|webrip|web-dl|remux|h264|x264|h265|x265|hevc|dvdrip|aac|ac3|dts|flux|yify|rarbg)\b.*$/i.exec(
      text,
    )
  if (sceneMatch) {
    let beforeScene = text.slice(0, sceneMatch.index).trim()
    const trailingYear = /\b(19\d\d|20\d\d)$/.exec(beforeScene)
    if (trailingYear) {
      if (year === null) year = Number.parseInt(trailingYear[1]!, 10)
      beforeScene = beforeScene.slice(0, trailingYear.index).trim()
    }
    text = beforeScene
  } else if (isSceneOrDot) {
    const words = text.split(/\s+/).filter(Boolean)
    if (words.length > 1 && /^(19\d\d|20\d\d)$/.test(words[words.length - 1]!)) {
      if (year === null) year = Number.parseInt(words[words.length - 1]!, 10)
      text = words.slice(0, -1).join(' ')
    }
  }

  text = text.replace(/\s+/g, ' ').replace(/^[ \-_. :]+|[ \-_. :]+$/g, '')
  return [text, year]
}

export function parseIsoDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [y, m, d] = value.split('-').map((n) => Number.parseInt(n, 10))
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return value
}

export function movieCandidate(result: Record<string, unknown>): MovieCandidate {
  const release = parseIsoDate(result.release_date)
  return {
    tmdb_id: Number(result.id),
    title: String(result.title ?? ''),
    original_title: String(result.original_title ?? ''),
    original_language: String(result.original_language ?? ''),
    year: release ? Number.parseInt(release.slice(0, 4), 10) : null,
    poster_path: typeof result.poster_path === 'string' ? result.poster_path : null,
    votes: Number(result.vote_count ?? 0),
  }
}

export function personCandidate(result: Record<string, unknown>): PersonCandidate {
  const knownFor = Array.isArray(result.known_for) ? result.known_for : []
  const knownMovies: MovieCandidate[] = []
  for (const item of knownFor) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const isMovie = rec.media_type === 'movie' || ('title' in rec && rec.media_type !== 'tv')
    if (isMovie && rec.id) knownMovies.push(movieCandidate(rec))
  }
  return {
    id: Number(result.id),
    name: String(result.name ?? result.original_name ?? ''),
    profile_path: typeof result.profile_path === 'string' ? result.profile_path : null,
    known_for_department:
      typeof result.known_for_department === 'string' ? result.known_for_department : null,
    known_for: knownMovies,
  }
}

export function extractCollectionFields(
  details: Record<string, unknown>,
): [number, string | null] {
  const coll = details.belongs_to_collection
  if (coll && typeof coll === 'object' && !Array.isArray(coll)) {
    const rec = coll as Record<string, unknown>
    const rawId = rec.id
    if (typeof rawId === 'number' && Number.isInteger(rawId) && rawId > 0) {
      const name = String(rec.name ?? '').trim() || null
      return [rawId, name]
    }
  }
  return [0, null]
}

export function extractTrailerKey(videos: unknown): string {
  const results =
    videos && typeof videos === 'object' && Array.isArray((videos as { results?: unknown }).results)
      ? ((videos as { results: unknown[] }).results as Record<string, unknown>[])
      : []
  const candidates = results.filter(
    (v) =>
      v &&
      typeof v === 'object' &&
      String(v.site ?? '').toLowerCase() === 'youtube' &&
      typeof v.key === 'string' &&
      v.key.trim().length > 0 &&
      (v.type === 'Trailer' || v.type === 'Teaser'),
  )
  if (candidates.length === 0) return ''
  candidates.sort((a, b) => {
    const aTrailer = a.type === 'Trailer' ? 1 : 0
    const bTrailer = b.type === 'Trailer' ? 1 : 0
    if (aTrailer !== bTrailer) return bTrailer - aTrailer
    const aOfficial = a.official ? 1 : 0
    const bOfficial = b.official ? 1 : 0
    if (aOfficial !== bOfficial) return bOfficial - aOfficial
    return String(b.published_at ?? '').localeCompare(String(a.published_at ?? ''))
  })
  return String(candidates[0]!.key).trim()
}

export function trailerUrlFor(trailerKey: string | null | undefined): string | null {
  const key = (trailerKey ?? '').trim()
  return key ? `https://www.youtube.com/watch?v=${key}` : null
}

export function extractCertifications(
  results: readonly Record<string, unknown>[] | undefined,
): Record<string, string> {
  const out: Record<string, string> = {}
  if (!results) return out
  for (const entry of results) {
    const country = typeof entry.iso_3166_1 === 'string' ? entry.iso_3166_1 : ''
    if (!country) continue
    const releaseDates = Array.isArray(entry.release_dates)
      ? (entry.release_dates as Record<string, unknown>[])
      : []
    const certified: [unknown, string][] = []
    for (const rel of releaseDates) {
      const cert = String(rel.certification ?? '').trim()
      if (cert && !UNRATED.has(cert.toUpperCase())) {
        certified.push([rel.type, cert])
      }
    }
    const preferred = certified.filter(([kind]) => kind === 3 || kind === 4).map(([, c]) => c)
    const pool = preferred.length > 0 ? preferred : certified.map(([, c]) => c)
    if (pool.length > 0) {
      out[country] = pool.reduce((best, cur) =>
        (certificateRank(country, cur) ?? 99) > (certificateRank(country, best) ?? 99) ? cur : best,
      )
    }
  }
  return out
}

function extractPeople(credits: unknown, limit?: number): PersonRef[] {
  if (!Array.isArray(credits)) return []
  const seen = new Map<number, PersonRef>()
  for (const person of credits) {
    if (!person || typeof person !== 'object') continue
    const rec = person as Record<string, unknown>
    const id = Number(rec.id)
    if (!Number.isFinite(id) || seen.has(id)) continue
    seen.set(id, {
      id,
      name: String(rec.name ?? ''),
      profile_path: typeof rec.profile_path === 'string' && rec.profile_path ? rec.profile_path : null,
    })
  }
  const list = [...seen.values()]
  return limit !== undefined ? list.slice(0, limit) : list
}

export function extractTitleFields(d: Record<string, unknown>): Omit<TitleRecord, 'tmdb_id'> {
  const release = parseIsoDate(d.release_date)
  const credits = (d.credits && typeof d.credits === 'object' ? d.credits : {}) as Record<
    string,
    unknown
  >
  const crew = Array.isArray(credits.crew) ? (credits.crew as Record<string, unknown>[]) : []
  const translations: Record<string, { title?: string; overview?: string }> = {}
  const rawTranslations =
    d.translations && typeof d.translations === 'object'
      ? (d.translations as { translations?: unknown[] }).translations
      : undefined
  if (Array.isArray(rawTranslations)) {
    for (const t of rawTranslations) {
      if (!t || typeof t !== 'object') continue
      const rec = t as Record<string, unknown>
      const lang = typeof rec.iso_639_1 === 'string' ? rec.iso_639_1 : ''
      const data =
        rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : {}
      const text: { title?: string; overview?: string } = {}
      if (typeof data.title === 'string' && data.title) text.title = data.title
      if (typeof data.overview === 'string' && data.overview) text.overview = data.overview
      if ((text.title || text.overview) && lang && !(lang in translations)) {
        translations[lang] = text
      }
    }
  }

  const spokenLanguages = Array.isArray(d.spoken_languages)
    ? (d.spoken_languages as Record<string, unknown>[])
        .map((l) => String(l.iso_639_1 ?? ''))
        .filter(Boolean)
    : []
  const originCountries =
    Array.isArray(d.origin_country) && d.origin_country.length > 0
      ? d.origin_country.map(String)
      : Array.isArray(d.production_countries)
        ? (d.production_countries as Record<string, unknown>[])
            .map((c) => String(c.iso_3166_1 ?? ''))
            .filter(Boolean)
        : []

  const altTitlesSet = new Set<string>()
  const rawAlt =
    d.alternative_titles && typeof d.alternative_titles === 'object'
      ? (d.alternative_titles as { titles?: unknown[] }).titles
      : undefined
  if (Array.isArray(rawAlt)) {
    for (const t of rawAlt) {
      if (t && typeof t === 'object' && typeof (t as { title?: unknown }).title === 'string') {
        const val = (t as { title: string }).title
        if (val) altTitlesSet.add(val)
      }
    }
  }

  const rawReleaseResults =
    d.release_dates && typeof d.release_dates === 'object'
      ? ((d.release_dates as { results?: Record<string, unknown>[] }).results ?? [])
      : []

  const [collection_id, collection_name] = extractCollectionFields(d)

  return {
    imdb_id: typeof d.imdb_id === 'string' && d.imdb_id ? d.imdb_id : null,
    title: String(d.title || d.original_title || ''),
    original_title: String(d.original_title || d.title || ''),
    original_language: String(d.original_language || ''),
    spoken_languages: spokenLanguages,
    origin_countries: originCountries,
    release_date: release,
    status: typeof d.status === 'string' && d.status ? d.status : null,
    year: release ? Number.parseInt(release.slice(0, 4), 10) : null,
    runtime: typeof d.runtime === 'number' && d.runtime > 0 ? d.runtime : null,
    overview: String(d.overview || ''),
    tagline: String(d.tagline || ''),
    genres: Array.isArray(d.genres)
      ? (d.genres as Record<string, unknown>[]).map((g) => String(g.name ?? '')).filter(Boolean)
      : [],
    keywords:
      d.keywords &&
      typeof d.keywords === 'object' &&
      Array.isArray((d.keywords as { keywords?: unknown[] }).keywords)
        ? ((d.keywords as { keywords: Record<string, unknown>[] }).keywords)
            .map((k) => String(k.name ?? ''))
            .filter(Boolean)
        : [],
    cast: extractPeople(credits.cast, 10),
    directors: extractPeople(crew.filter((c) => c.job === 'Director')),
    writers: extractPeople(
      crew.filter((c) => c.department === 'Writing'),
      5,
    ),
    alternative_titles: [...altTitlesSet].sort(),
    translations,
    certifications: extractCertifications(rawReleaseResults),
    vote_average: typeof d.vote_average === 'number' ? d.vote_average : null,
    vote_count: typeof d.vote_count === 'number' ? d.vote_count : null,
    popularity: typeof d.popularity === 'number' ? d.popularity : null,
    poster_path: typeof d.poster_path === 'string' ? d.poster_path : null,
    backdrop_path: typeof d.backdrop_path === 'string' ? d.backdrop_path : '',
    trailer_key: extractTrailerKey(d.videos),
    collection_id,
    collection_name,
  }
}
