/**
 * Portable parsers for IMDb, Letterboxd (CSV or ZIP), and Netflix viewing history exports.
 * Uses pure JS + fflate so it runs identically on Node and React Native.
 */

import { unzipSync } from 'fflate'
import type { MediaType } from './types'

export const IMDB_MOVIE_TYPES: ReadonlySet<string> = new Set([
  'movie',
  'tvmovie',
  'video',
  'short',
])

export const IMDB_TV_TYPES: ReadonlySet<string> = new Set([
  'tvseries',
  'tvminiseries',
])

export type ImportSource = 'imdb' | 'letterboxd' | 'netflix'

export interface NormalizedImportRow {
  imdb_id?: string
  title: string
  year: number | null
  rating: number | null
  rated_at: string | null
  watched_at: string | null
  liked: boolean
  title_type?: string
}

export class ImportFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImportFormatError'
  }
}

export function isMovieTitleType(titleType: unknown): boolean {
  const normalized = String(titleType ?? 'movie')
    .replace(/ /g, '')
    .toLowerCase()
  return IMDB_MOVIE_TYPES.has(normalized)
}

/** Map an IMDb or Netflix title_type to 'movie', 'tv', or null if unsupported (e.g. tvEpisode, videoGame). */
export function importMediaType(titleType: unknown): MediaType | null {
  const normalized = String(titleType ?? 'movie')
    .replace(/[\s_-]+/g, '')
    .toLowerCase()
  if (IMDB_MOVIE_TYPES.has(normalized)) return 'movie'
  if (IMDB_TV_TYPES.has(normalized)) return 'tv'
  return null
}

function decodeBytes(content: Uint8Array): string {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const text = decoder.decode(content)
    return text.startsWith('\uFEFF') ? text.slice(1) : text
  } catch {
    return new TextDecoder('latin1').decode(content)
  }
}

/** RFC 4180 CSV parser returning array of header-keyed objects (like Python csv.DictReader). */
export function parseCsv(content: Uint8Array | string): Record<string, string>[] {
  const text = typeof content === 'string' ? content.replace(/^\uFEFF/, '') : decodeBytes(content)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.length > 1 || row[0] !== '') {
        rows.push(row)
      }
      row = []
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.length > 1 || row[0] !== '') {
      rows.push(row)
    }
  }

  if (rows.length === 0) return []
  const headers = rows[0]!
  return rows.slice(1).map((values) => {
    const obj: Record<string, string> = {}
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]!] = values[i] ?? ''
    }
    return obj
  })
}

function isZipSignature(content: Uint8Array): boolean {
  return (
    content.length >= 4 &&
    content[0] === 0x50 &&
    content[1] === 0x4b &&
    (content[2] === 0x03 || content[2] === 0x05 || content[2] === 0x07) &&
    (content[3] === 0x04 || content[3] === 0x06 || content[3] === 0x08)
  )
}

function parseIntOrNull(value: string | undefined): number | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!/^-?\d+$/.test(trimmed)) return null
  return Number.parseInt(trimmed, 10)
}

function parseFloatOrNull(value: string | undefined): number | null {
  if (!value) return null
  const num = Number(value.trim())
  return Number.isFinite(num) && value.trim().length > 0 ? num : null
}

function parseIsoDateOrNull(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null
  const [y, m, d] = trimmed.split('-').map((n) => Number.parseInt(n, 10))
  const dt = new Date(Date.UTC(y!, m! - 1, d!))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) {
    return null
  }
  return trimmed
}

function parseImdbRow(r: Record<string, string>): NormalizedImportRow {
  return {
    imdb_id: (r.Const ?? '').trim(),
    title: r.Title ?? '',
    year: parseIntOrNull(r.Year),
    rating: parseFloatOrNull(r['Your Rating']),
    rated_at: parseIsoDateOrNull(r['Date Rated']),
    watched_at: null,
    liked: false,
    title_type: r['Title Type'] ?? 'movie',
  }
}

export function mergeLetterboxd(
  files: Readonly<Record<string, readonly Record<string, string>[]>>,
): NormalizedImportRow[] {
  const films = new Map<string, NormalizedImportRow>()
  for (const [name, rows] of Object.entries(files)) {
    for (const r of rows) {
      const key = `${r.Name ?? 'None'}|${r.Year ?? 'None'}`
      let film = films.get(key)
      if (!film) {
        film = {
          title: r.Name ?? '',
          year: parseIntOrNull(r.Year),
          rating: null,
          rated_at: null,
          watched_at: null,
          liked: false,
        }
        films.set(key, film)
      }
      if (name === 'likes/films.csv') {
        film.liked = true
        continue
      }
      const stars = parseFloatOrNull(r.Rating)
      if (stars !== null && name !== 'diary.csv') {
        film.rating = stars * 2
        film.rated_at = parseIsoDateOrNull(r.Date)
      }
      const watched =
        parseIsoDateOrNull(r['Watched Date']) ??
        ('Rating' in r ? null : parseIsoDateOrNull(r.Date))
      if (watched && (film.watched_at === null || watched > film.watched_at)) {
        film.watched_at = watched
      }
    }
  }
  return [...films.values()]
}

function parseLetterboxdZip(content: Uint8Array): NormalizedImportRow[] {
  let archive: Record<string, Uint8Array>
  try {
    archive = unzipSync(content)
  } catch {
    throw new ImportFormatError("This ZIP file doesn't look like a Letterboxd export")
  }
  const files: Record<string, Record<string, string>[]> = {}
  for (const name of ['ratings.csv', 'watched.csv', 'diary.csv', 'likes/films.csv']) {
    const entry = archive[name]
    if (entry) {
      files[name] = parseCsv(entry)
    }
  }
  if (Object.keys(files).length === 0) {
    throw new ImportFormatError("This ZIP file doesn't look like a Letterboxd export")
  }
  return mergeLetterboxd(files)
}

const NETFLIX_SERIES_MARK =
  /^(season|series|volume|collection|book) \d+$|^(limited series|miniseries)$/i

export function parseNetflixDates(values: readonly string[]): (string | null)[] {
  function parseOne(value: string, dayFirst: boolean): string | null {
    const parts = value.trim().split(/[./-]/)
    if (parts.length !== 3) return null
    const nums = parts.map((p) => (/^\d+$/.test(p) ? Number.parseInt(p, 10) : Number.NaN))
    const [a, b, c] = nums as [number, number, number]
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return null
    let year: number
    let month: number
    let day: number
    if (a > 31) {
      year = a
      month = b
      day = c
    } else if (dayFirst) {
      year = c
      month = b
      day = a
    } else {
      year = c
      month = a
      day = b
    }
    if (year < 100) year += 2000
    const dt = new Date(Date.UTC(year, month - 1, day))
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return null
    }
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  }

  function disorder(parsed: readonly (string | null)[]): number {
    const known = parsed.filter((d): d is string => d !== null)
    let rises = 0
    for (let i = 0; i + 1 < known.length; i++) {
      if (known[i]! < known[i + 1]!) rises++
    }
    return rises + (parsed.length - known.length)
  }

  const monthFirst = values.map((v) => parseOne(v, false))
  const dayFirst = values.map((v) => parseOne(v, true))
  return disorder(dayFirst) < disorder(monthFirst) ? dayFirst : monthFirst
}

export function parseNetflix(rows: readonly Record<string, string>[]): NormalizedImportRow[] {
  const dates = parseNetflixDates(rows.map((r) => r.Date ?? ''))
  const films = new Map<string, NormalizedImportRow>()
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!
    const watched = dates[i] ?? null
    const title = (r.Title ?? '').trim()
    if (!title) continue
    const parts = title.split(': ')
    const marks: number[] = []
    for (let p = 1; p < parts.length; p++) {
      if (NETFLIX_SERIES_MARK.test(parts[p]!)) marks.push(p)
    }
    const series = marks.length > 0 || parts.length >= 3
    const name =
      marks.length > 0 ? parts.slice(0, marks[0]!).join(': ') : series ? parts[0]! : title
    const key = `${series}|${name}`
    let film = films.get(key)
    if (!film) {
      film = {
        title: name,
        year: null,
        rating: null,
        rated_at: null,
        watched_at: null,
        liked: false,
        title_type: series ? 'TV series' : 'movie',
      }
      films.set(key, film)
    }
    if (watched && (film.watched_at === null || watched > film.watched_at)) {
      film.watched_at = watched
    }
  }
  return [...films.values()]
}

export function parseExport(
  filename: string,
  content: Uint8Array,
): { source: ImportSource; rows: NormalizedImportRow[] } {
  if (isZipSignature(content)) {
    return { source: 'letterboxd', rows: parseLetterboxdZip(content) }
  }
  const rows = parseCsv(content)
  const header = new Set(rows.length > 0 ? Object.keys(rows[0]!) : [])
  if (header.has('Const') && header.has('Your Rating')) {
    return {
      source: 'imdb',
      rows: rows.filter((r) => Boolean(r.Const)).map(parseImdbRow),
    }
  }
  if (header.has('Letterboxd URI')) {
    return {
      source: 'letterboxd',
      rows: mergeLetterboxd({ upload: rows }),
    }
  }
  if (header.has('Title') && header.has('Date')) {
    return {
      source: 'netflix',
      rows: parseNetflix(rows),
    }
  }
  throw new ImportFormatError(
    `${filename} doesn't look like an IMDb ratings export, a Letterboxd export, ` +
      'or a Netflix viewing history (Viewing activity → Download all)',
  )
}
