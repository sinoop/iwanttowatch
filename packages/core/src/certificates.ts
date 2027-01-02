/**
 * Per-country film certificates, child age limits, and family watchability
 * prompt/normalization helpers.
 */

import type { FamilyWatchability, TitleRecord, WatchabilityCategory } from './types'

export const UNRATED: ReadonlySet<string> = new Set(['', 'NR', 'UNRATED', 'NOT RATED', 'N/A'])

export const THEMES_SYSTEM =
  'You write brief, structured "themes and values" notes for films in bullet point format. ' +
  'Answer with exactly four bullet points (each starting with a hyphen "- "), answering ' +
  'these questions in order:\n' +
  '- What values does this film show ? (provide maximum of 3 or 4 keywords)\n' +
  '- Is this based on a real story ? (answer under 15 words, or "No")\n' +
  '- Is this a remake of any of the films I watched already or any other popular movies from ' +
  'another language ? (answer under 15 words, or "No")\n' +
  '- What are the famous other films by the same director / writer (answer under 20 words, or "No")\n\n' +
  'Format the four bullet points as:\n' +
  '- Values: <maximum of 3 or 4 keywords>\n' +
  '- Real story: <answer under 15 words, or "No">\n' +
  '- Remake: <answer under 15 words, or "No">\n' +
  '- Other famous films: <answer under 20 words, or "No">\n\n' +
  'Be factual, concise, and specific. Plain text only: exactly four bullet points starting ' +
  'with "- ", no markdown headings, no intro or outro.'

export const WATCHABILITY_LEVELS = new Set(['none', 'mild', 'moderate', 'severe'] as const)
export const WATCHABILITY_CATEGORIES = [
  'sex_nudity',
  'violence_gore',
  'profanity',
  'substances',
  'frightening',
] as const

type WatchabilityLevel = WatchabilityCategory['level']
type KnownWatchabilityLevel = Exclude<WatchabilityLevel, 'unknown'>

const LEVEL_ALIASES: Readonly<Record<string, KnownWatchabilityLevel>> = {
  none: 'none',
  no: 'none',
  clean: 'none',
  zero: 'none',
  mild: 'mild',
  low: 'mild',
  minimal: 'mild',
  slight: 'mild',
  light: 'mild',
  moderate: 'moderate',
  medium: 'moderate',
  some: 'moderate',
  fair: 'moderate',
  severe: 'severe',
  high: 'severe',
  heavy: 'severe',
  explicit: 'severe',
  graphic: 'severe',
  extreme: 'severe',
  intense: 'severe',
}

export const FAMILY_WATCHABILITY_SYSTEM =
  "You assess a film's family watchability and content advisories for parents and mixed-age " +
  'audiences, using known facts about the film.\n\n' +
  'Return a single JSON object (no markdown fences, no extra text) with this exact shape:\n' +
  '{\n' +
  '  "score": 8,\n' +
  '  "recommended_age": "13+",\n' +
  '  "summary": "One concise sentence (under 25 words) on who this is comfortable to watch with.",\n' +
  '  "sex_nudity": {"level": "none", "note": "Sex scenes and nudity level (under 15 words)."},\n' +
  '  "violence_gore": {"level": "mild", "note": "Blood, gore, and violence (under 15 words)."},\n' +
  '  "profanity": {"level": "mild", "note": "Swearing and language (under 15 words)."},\n' +
  '  "substances": {"level": "none", "note": "Alcohol, drugs, and smoking (under 15 words)."},\n' +
  '  "frightening": {"level": "mild", "note": "Scary or intense scenes (under 15 words)."}\n' +
  '}\n\n' +
  'Rules:\n' +
  '- "score" must be an integer from 1 to 10 (10 = completely family-safe for all ages, ' +
  '7-9 = mostly fine with mild caveats, 4-6 = teen/mature themes or awkward scenes with family, ' +
  '1-3 = strictly adults-only / explicit / extreme gore).\n' +
  '- "recommended_age" must be one of: "All ages", "7+", "10+", "13+", "16+", "18+".\n' +
  '- Each "level" must be strictly one of: "none", "mild", "moderate", "severe".\n' +
  '- Be objective and specific about sex scenes, nudity level, blood, and gore without inventing ' +
  'fake details.'

export interface Certificate {
  readonly code: string
  readonly meaning: string
  readonly order: number
  readonly age: number | null
}

export const KNOWN_CERTIFICATES: Readonly<Record<string, readonly Certificate[]>> = {
  IN: [
    { code: 'U', meaning: 'Unrestricted public exhibition (all ages)', order: 1, age: 0 },
    { code: 'U/A 7+', meaning: 'Parental guidance for children under 7', order: 2, age: 7 },
    { code: 'U/A 13+', meaning: 'Parental guidance for children under 13', order: 3, age: 13 },
    { code: 'U/A 16+', meaning: 'Parental guidance for children under 16', order: 4, age: 16 },
    { code: 'A', meaning: 'Restricted to adults (18+)', order: 5, age: 18 },
  ],
  US: [
    { code: 'G', meaning: 'General audiences (all ages)', order: 1, age: 0 },
    { code: 'PG', meaning: 'Parental guidance suggested', order: 2, age: 8 },
    { code: 'PG-13', meaning: 'Parents strongly cautioned (under 13)', order: 3, age: 13 },
    { code: 'R', meaning: 'Restricted (17+)', order: 4, age: 17 },
    { code: 'NC-17', meaning: 'Adults only (18+)', order: 5, age: 18 },
  ],
  GB: [
    { code: 'U', meaning: 'Universal, suitable for all', order: 1, age: 0 },
    { code: 'PG', meaning: 'Parental guidance', order: 2, age: 8 },
    { code: '12A', meaning: 'Suitable for 12 years and over', order: 3, age: 12 },
    { code: '15', meaning: 'Suitable only for 15 years and over', order: 4, age: 15 },
    { code: '18', meaning: 'Suitable only for adults (18+)', order: 5, age: 18 },
  ],
  AU: [
    { code: 'G', meaning: 'General (all ages)', order: 1, age: 0 },
    { code: 'PG', meaning: 'Parental guidance recommended', order: 2, age: 8 },
    { code: 'M', meaning: 'Mature audiences (15+)', order: 3, age: 15 },
    { code: 'MA 15+', meaning: 'Mature accompanied (15+)', order: 4, age: 15 },
    { code: 'R 18+', meaning: 'Restricted to 18 and over', order: 5, age: 18 },
  ],
  CA: [
    { code: 'G', meaning: 'General audience', order: 1, age: 0 },
    { code: 'PG', meaning: 'Parental guidance advised', order: 2, age: 8 },
    { code: '14A', meaning: 'Suitable for 14 years and over', order: 3, age: 14 },
    { code: '18A', meaning: 'Persons under 18 must be accompanied', order: 4, age: 18 },
    { code: 'R', meaning: 'Restricted to 18 and over', order: 5, age: 18 },
  ],
  DE: [
    { code: '0', meaning: 'Approved for all ages', order: 1, age: 0 },
    { code: '6', meaning: 'Approved for ages 6 and up', order: 2, age: 6 },
    { code: '12', meaning: 'Approved for ages 12 and up', order: 3, age: 12 },
    { code: '16', meaning: 'Approved for ages 16 and up', order: 4, age: 16 },
    { code: '18', meaning: 'No youth admission (18+)', order: 5, age: 18 },
  ],
  FR: [
    { code: 'U', meaning: 'Suitable for all audiences', order: 1, age: 0 },
    { code: '10', meaning: 'Not recommended for under 10', order: 2, age: 10 },
    { code: '12', meaning: 'Forbidden for under 12', order: 3, age: 12 },
    { code: '16', meaning: 'Forbidden for under 16', order: 4, age: 16 },
    { code: '18', meaning: 'Forbidden for under 18', order: 5, age: 18 },
  ],
}

export const CERTIFICATE_ALIASES: Readonly<Record<string, number>> = {
  'IN|UA': 3,
  'IN|U/A': 3,
  'IN|UA 7+': 2,
  'IN|UA 13+': 3,
  'IN|UA 16+': 4,
  'IN|S': 5,
  'GB|12': 3,
  'GB|R18': 5,
  'AU|MA15+': 4,
  'AU|R18+': 5,
  'AU|X 18+': 5,
  'AU|X18+': 5,
  'US|X': 5,
}

export const TV_CERTIFICATE_ALIASES: Readonly<Record<string, number>> = {
  'US|TV-Y': 1,
  'US|TV-Y7': 1,
  'US|TV-G': 1,
  'US|TV-PG': 2,
  'US|TV-14': 3,
  'US|TV-MA': 5,
  'IN|7+': 2,
  'IN|13+': 3,
  'IN|16+': 4,
  'IN|18+': 5,
}

export function codeAge(code: string, order: number, lowestOrder: number): number | null {
  const digits = /\d+/.exec(code)
  if (digits) return Number.parseInt(digits[0], 10)
  return order === lowestOrder ? 0 : null
}

export function parseTmdbCertificationsScale(
  rawList: readonly { certification?: string; meaning?: string; order?: number }[] | undefined,
): Certificate[] {
  if (!rawList) return []
  const valid = rawList
    .filter((item) => {
      const cert = (item.certification ?? '').trim()
      return cert.length > 0 && !UNRATED.has(cert.toUpperCase()) && Number(item.order ?? 0) > 0
    })
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
  if (valid.length === 0) return []
  const lowest = Number(valid[0]!.order ?? 0)
  return valid.map((item) => {
    const code = (item.certification ?? '').trim()
    const order = Number(item.order ?? 0)
    return {
      code,
      meaning: (item.meaning ?? '').trim(),
      order,
      age: codeAge(code, order, lowest),
    }
  })
}

export function certificateScale(
  region: string,
  extraScale?: readonly Certificate[],
): readonly Certificate[] {
  const known = KNOWN_CERTIFICATES[region]
  if (known) return known
  return extraScale ?? []
}

export function regionCertificates(
  region: string,
  extraScale?: readonly Certificate[],
): string[] {
  return certificateScale(region, extraScale).map((c) => c.code)
}

export function certificateRank(
  region: string,
  certificate: string,
  extraScale?: readonly Certificate[],
): number | null {
  const code = certificate.trim()
  if (!code || UNRATED.has(code.toUpperCase())) return null
  const upper = code.toUpperCase()
  const alias = CERTIFICATE_ALIASES[`${region}|${upper}`] ?? TV_CERTIFICATE_ALIASES[`${region}|${upper}`]
  if (alias !== undefined) return alias
  for (const item of certificateScale(region, extraScale)) {
    if (item.code.toUpperCase() === upper) return item.order
  }
  return null
}

export function allowedCertificates(
  region: string,
  maxCertificate: string,
  extraScale?: readonly Certificate[],
): string[] {
  const limit = certificateRank(region, maxCertificate, extraScale)
  if (limit === null) return []
  const codes = new Set<string>()
  for (const c of certificateScale(region, extraScale)) {
    if (c.order <= limit) codes.add(c.code.toUpperCase())
  }
  for (const [key, rank] of Object.entries(CERTIFICATE_ALIASES)) {
    const [r, aliasCode] = key.split('|')
    if (r === region && rank <= limit && aliasCode) codes.add(aliasCode)
  }
  return [...codes].sort()
}

export function ageForCertificate(
  region: string,
  certificate: string,
  extraScale?: readonly Certificate[],
): number | null {
  const rank = certificateRank(region, certificate, extraScale)
  if (rank === null) return null
  const found = certificateScale(region, extraScale).find((c) => c.order === rank)
  return found ? found.age : null
}

export function childAge(birthYear: number | null | undefined, today = new Date()): number | null {
  if (birthYear == null) return null
  return Math.max(0, today.getUTCFullYear() - birthYear)
}

export function limitForAge(
  region: string,
  age: number,
  extraScale?: readonly Certificate[],
): { maxCertificate: string; allowed: string[] } | null {
  const fits = certificateScale(region, extraScale).filter((c) => c.age !== null && c.age <= age)
  if (fits.length === 0) return null
  const top = fits.reduce((best, cur) => (cur.order > best.order ? cur : best))
  return {
    maxCertificate: top.code,
    allowed: allowedCertificates(region, top.code, extraScale),
  }
}

export function allowedFor(
  title: Pick<TitleRecord, 'certifications'>,
  region: string,
  allowed: readonly string[] | null | undefined,
): boolean {
  if (allowed == null) return true
  const cert = title.certifications?.[region]
  if (cert === undefined) return false
  const upper = cert.trim().toUpperCase()
  if (allowed.includes(upper)) return true
  const tvRank = TV_CERTIFICATE_ALIASES[`${region}|${upper}`]
  if (tvRank === undefined) return false
  const maxRank = allowed.reduce<number>((best, code) => {
    const r = certificateRank(region, code)
    return r !== null && r > best ? r : best
  }, 0)
  return maxRank > 0 && tvRank <= maxRank
}

export function titleContextLines(
  title: TitleRecord,
  options: { includeCertifications?: boolean } = {},
): string[] {
  const lines = [`Title: ${title.title}${title.year ? ` (${title.year})` : ''}`]
  if (title.media_type === 'tv') {
    const parts: string[] = ['Web Series']
    if (title.number_of_seasons) {
      parts.push(`${title.number_of_seasons} ${title.number_of_seasons === 1 ? 'season' : 'seasons'}`)
    }
    if (title.number_of_episodes) parts.push(`${title.number_of_episodes} episodes`)
    lines.push(`Type: ${parts.join(', ')}`)
    if (title.networks && title.networks.length > 0) {
      lines.push(`Network: ${title.networks.slice(0, 3).join(', ')}`)
    }
  }
  if (title.original_title && title.original_title !== title.title) {
    lines.push(`Original title: ${title.original_title}`)
  }
  if (title.original_language) lines.push(`Original language: ${title.original_language}`)
  if (title.genres.length > 0) lines.push(`Genres: ${title.genres.join(', ')}`)
  if (title.tagline) lines.push(`Tagline: ${title.tagline}`)
  if (title.keywords.length > 0) lines.push(`Keywords: ${title.keywords.slice(0, 20).join(', ')}`)
  if (options.includeCertifications && title.certifications) {
    const certs = Object.entries(title.certifications)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, 6)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ')
    if (certs) lines.push(`Certifications: ${certs}`)
  }
  if (title.overview) lines.push(`Overview: ${title.overview}`)
  if (title.media_type === 'tv' && title.creators && title.creators.length > 0) {
    const creators = title.creators.map((c) => c.name).filter(Boolean)
    if (creators.length > 0) lines.push(`Created by: ${creators.slice(0, 3).join(', ')}`)
  } else {
    const directors = title.directors.map((d) => d.name).filter(Boolean)
    if (directors.length > 0) lines.push(`Director: ${directors.slice(0, 3).join(', ')}`)
  }
  const writers = title.writers.map((w) => w.name).filter(Boolean)
  if (writers.length > 0) lines.push(`Writer: ${writers.slice(0, 3).join(', ')}`)
  return lines
}

function normalizeScore(raw: unknown): number | null {
  if (typeof raw === 'boolean') return null
  let value: number
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    value = Math.round(raw)
  } else if (typeof raw === 'string') {
    const match = /\b(10|[0-9])\b/.exec(raw)
    if (!match) return null
    value = Number.parseInt(match[1]!, 10)
  } else {
    return null
  }
  return Math.max(1, Math.min(10, value))
}

function normalizeLevel(raw: unknown): WatchabilityLevel {
  if (typeof raw !== 'string') return 'unknown'
  const token = raw
    .trim()
    .replace(/^[*_]+|[*_]+$/g, '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
  if (WATCHABILITY_LEVELS.has(token as KnownWatchabilityLevel)) {
    return token as KnownWatchabilityLevel
  }
  const direct = LEVEL_ALIASES[token]
  if (direct) return direct
  const first = /^([a-z]+)\b/.exec(token)
  if (first && first[1] && LEVEL_ALIASES[first[1]]) {
    return LEVEL_ALIASES[first[1]]!
  }
  return 'unknown'
}

function splitLevelAndNote(value: string): [WatchabilityLevel, string] {
  const text = value.trim()
  if (!text) return ['unknown', '']
  const sepMatch = /\s*[—–]\s*|\s+-\s+/.exec(text)
  if (sepMatch) {
    const left = text.slice(0, sepMatch.index)
    const right = text.slice(sepMatch.index + sepMatch[0].length)
    const level = normalizeLevel(left)
    if (level !== 'unknown') return [level, right.trim().slice(0, 200)]
  }
  const match =
    /^(none|no|clean|zero|mild|low|minimal|slight|light|moderate|medium|some|fair|severe|high|heavy|explicit|graphic|extreme|intense)\b[\s:.,;—–-]*(.*)$/i.exec(
      text,
    )
  if (match) {
    const level = normalizeLevel(match[1])
    let note = (match[2] ?? '').trim()
    if (note.startsWith('(') && note.endsWith(')')) {
      note = note.slice(1, -1).trim()
    }
    return [level, note.slice(0, 200)]
  }
  return ['unknown', text.slice(0, 200)]
}

function defaultSummary(score: number): string {
  if (score >= 8) return 'Suitable for family viewing with minimal or no mature content.'
  if (score >= 5) return 'Best for older kids or teens; contains some mature or intense elements.'
  return 'Intended for mature audiences; likely uncomfortable for family viewing.'
}

export function normalizeFamilyWatchability(raw: unknown): FamilyWatchability | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const score = normalizeScore(obj.score)
  if (score === null) return null
  const rawAge = obj.recommended_age
  const recommended_age =
    typeof rawAge === 'string' && rawAge.trim()
      ? rawAge
          .trim()
          .replace(/^["“”]+|["“”]+$/g, '')
          .replace(/\.+$/, '')
          .slice(0, 24)
      : null
  const summary = String(obj.summary ?? '').trim().slice(0, 300)

  const categories = {} as Record<(typeof WATCHABILITY_CATEGORIES)[number], WatchabilityCategory>
  let knownCategories = 0
  for (const key of WATCHABILITY_CATEGORIES) {
    const item = obj[key]
    let level: WatchabilityLevel = 'unknown'
    let note = ''
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>
      level = normalizeLevel(rec.level)
      note = String(rec.note ?? '').trim().slice(0, 200)
    } else if (typeof item === 'string') {
      ;[level, note] = splitLevelAndNote(item)
    }
    if (level !== 'unknown' || note) knownCategories++
    categories[key] = { level, note }
  }
  if (knownCategories === 0) return null

  return {
    score,
    recommended_age,
    summary: summary || defaultSummary(score),
    ...categories,
  }
}

export function parseFamilyWatchabilityLines(text: string): FamilyWatchability | null {
  const raw: Record<string, unknown> = {}
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.trim().replace(/^[•\-*]\s+/, '')
    if (!stripped) continue
    const match = /^(?:\*\*|__)?([^*_:]+?)(?::\s*(?:\*\*|__)|(?:\*\*|__)?\s*:)\s*(.*)$/.exec(
      stripped,
    )
    if (!match) continue
    const key = match[1]!.trim().toLowerCase()
    const value = match[2]!.trim()
    if (key.includes('family score') || key === 'score') raw.score = value
    else if (key.includes('recommended age') || key === 'age') raw.recommended_age = value
    else if (key.includes('sex') || key.includes('nudity')) raw.sex_nudity = value
    else if (key.includes('violence') || key.includes('gore') || key.includes('blood'))
      raw.violence_gore = value
    else if (key.includes('profanity') || key.includes('language') || key.includes('swearing'))
      raw.profanity = value
    else if (
      key.includes('substance') ||
      key.includes('alcohol') ||
      key.includes('drug') ||
      key.includes('smoking')
    )
      raw.substances = value
    else if (key.includes('frightening') || key.includes('intense') || key.includes('scary'))
      raw.frightening = value
    else if (key.includes('family summary') || key.includes('family note') || key === 'summary')
      raw.summary = value
  }
  return normalizeFamilyWatchability(raw)
}
