/**
 * Spoiler-free audience reception summaries ("What People Say") combining TMDb
 * reviews, optional web search snippets, and LLM synthesis.
 */

import { LlmError, TmdbError, type LlmProvider, type TmdbClient } from '@iwanttowatch/core'
import { and, eq } from 'drizzle-orm'
import type { EngineRuntime } from '../context'
import { titles, type AudienceReceptionData, type TitleRow } from '../db'
import { searchWebFromSettings } from './llm'

const REVIEWS_CACHE_MS = 3 * 24 * 3600 * 1000
const MAX_TMDB_REVIEWS = 8
const MAX_WEB_SNIPPETS = 5
const MAX_REVIEW_CHARS = 600
const MAX_DISPLAY_REVIEW_CHARS = 2000
const MAX_PRAISED = 4
const MAX_CRITICISMS = 3

const CONSENSUS_VALUES = [
  'acclaimed',
  'positive',
  'mixed',
  'divisive',
  'negative',
  'insufficient',
] as const

type ConsensusValue = (typeof CONSENSUS_VALUES)[number]

const CONSENSUS_ALIASES: Readonly<Record<string, ConsensusValue>> = {
  acclaimed: 'acclaimed',
  'widely acclaimed': 'acclaimed',
  'universally acclaimed': 'acclaimed',
  'overwhelmingly positive': 'acclaimed',
  rave: 'acclaimed',
  positive: 'positive',
  'mostly positive': 'positive',
  'generally positive': 'positive',
  favorable: 'positive',
  favourable: 'positive',
  'well received': 'positive',
  good: 'positive',
  mixed: 'mixed',
  'mixed to positive': 'mixed',
  'mixed to negative': 'mixed',
  average: 'mixed',
  lukewarm: 'mixed',
  divisive: 'divisive',
  polarizing: 'divisive',
  polarising: 'divisive',
  split: 'divisive',
  negative: 'negative',
  'mostly negative': 'negative',
  'generally negative': 'negative',
  unfavorable: 'negative',
  unfavourable: 'negative',
  'poorly received': 'negative',
  poor: 'negative',
  insufficient: 'insufficient',
  unknown: 'insufficient',
  none: 'insufficient',
  unreleased: 'insufficient',
  'too early': 'insufficient',
  'not enough data': 'insufficient',
}

export const RECEPTION_SYSTEM =
  'You summarize what audiences and critics say about a film ("What People Say") in a ' +
  'completely spoiler-free way.\n\n' +
  'Return a single JSON object (no markdown fences, no extra text) with this exact shape:\n' +
  '{\n' +
  '  "consensus": "positive",\n' +
  '  "summary": "2-3 concise sentences on overall audience reception without spoilers.",\n' +
  '  "praised": [\n' +
  '    "Short spoiler-free highlight of what viewers loved (under 18 words)."\n' +
  '  ],\n' +
  '  "criticisms": [\n' +
  '    "Short spoiler-free common criticism (under 18 words)."\n' +
  '  ],\n' +
  '  "best_for": "One short line on who tends to enjoy this film most (under 22 words)."\n' +
  '}\n\n' +
  'Rules:\n' +
  '- STRICTLY NO SPOILERS: never reveal plot twists, endings, character deaths, surprise cameos, ' +
  'or key story turns. Stick to performances, direction, tone, pacing, writing, visuals, music, ' +
  'emotional impact, and general reception.\n' +
  '- "consensus" must be strictly one of: "acclaimed", "positive", "mixed", "divisive", ' +
  '"negative", "insufficient".\n' +
  '- When TMDb reviews, IMDb / web search snippets, or live web search results are available, ' +
  'ground your summary in them — explicitly combining IMDb user review sentiment and broader ' +
  'audience/critic reception with TMDb reviews, balancing praise with criticisms fairly.\n' +
  '- If the film is unreleased, in post-production, or you have too little real audience ' +
  'reception to summarize honestly, set "consensus" to "insufficient", explain briefly in ' +
  '"summary" that it is too early for audience consensus, and leave "praised", "criticisms", ' +
  'and "best_for" empty. Never invent fake reception.\n' +
  '- Keep "praised" to 2-4 concise items and "criticisms" to 1-3 concise items (or empty if ' +
  'consensus is "insufficient").'

export interface TmdbReviewDetail {
  id: string
  author: string
  rating: number | null
  content: string
  created_at: string | null
  url: string | null
}

export async function fetchTmdbReviewsDetail(
  tmdb: TmdbClient | null,
  tmdbId: number,
): Promise<TmdbReviewDetail[]> {
  if (!tmdb) return []
  let data: { results?: unknown[] }
  try {
    data = await tmdb.get<{ results?: unknown[] }>(
      `/movie/${tmdbId}/reviews`,
      { language: 'en-US', page: 1 },
      REVIEWS_CACHE_MS,
    )
  } catch (err) {
    if (err instanceof TmdbError) return []
    throw err
  }
  const results = Array.isArray(data.results) ? data.results : []
  const out: TmdbReviewDetail[] = []
  for (let idx = 0; idx < results.length; idx++) {
    const item = results[idx]
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const rawContent = String(rec.content ?? '')
      .replace(/\r\n/g, '\n')
      .trim()
    const content = rawContent.replace(/\n{3,}/g, '\n\n').slice(0, MAX_DISPLAY_REVIEW_CHARS).trim()
    if (!content) continue
    const details =
      rec.author_details && typeof rec.author_details === 'object'
        ? (rec.author_details as Record<string, unknown>)
        : null
    const rating =
      details && typeof details.rating === 'number' && Number.isFinite(details.rating)
        ? details.rating
        : null
    const author =
      String(details?.name || details?.username || rec.author || '').trim() || 'TMDb user'
    out.push({
      id: String(rec.id || `tmdb-${idx}`),
      author,
      rating,
      content,
      created_at: String(rec.created_at ?? '').trim() || null,
      url: String(rec.url ?? '').trim() || null,
    })
    if (out.length >= MAX_TMDB_REVIEWS) break
  }
  return out
}

function normalizeConsensus(value: unknown): ConsensusValue | null {
  if (typeof value !== 'string') return null
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z\s-]/g, '')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned in CONSENSUS_ALIASES) return CONSENSUS_ALIASES[cleaned]!
  for (const token of CONSENSUS_VALUES) {
    if (cleaned.includes(token)) return token
  }
  return null
}

function cleanBullets(raw: unknown, limit: number): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const cleaned = item
      .trim()
      .replace(/^[•\-*]\s+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= limit) break
  }
  return out
}

export function normalizeAudienceReception(raw: unknown): AudienceReceptionData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const consensus = normalizeConsensus(rec.consensus)
  if (!consensus) return null
  let summary = String(rec.summary ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600)
  if (!summary) {
    if (consensus === 'insufficient') {
      summary = "There isn't enough audience reception yet to summarize what people say."
    } else {
      return null
    }
  }
  const praised = consensus === 'insufficient' ? [] : cleanBullets(rec.praised, MAX_PRAISED)
  const criticisms =
    consensus === 'insufficient' ? [] : cleanBullets(rec.criticisms, MAX_CRITICISMS)
  const best_for =
    consensus === 'insufficient'
      ? ''
      : String(rec.best_for ?? '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 220)
  const review_count =
    typeof rec.review_count === 'number' && Number.isInteger(rec.review_count) && rec.review_count >= 0
      ? rec.review_count
      : 0
  return {
    consensus,
    summary,
    praised,
    criticisms,
    best_for,
    review_count,
    web_grounded: Boolean(rec.web_grounded),
  }
}

export async function generateAudienceReception(
  runtime: EngineRuntime,
  title: TitleRow,
  llm: LlmProvider,
  options: { tmdb?: TmdbClient | null; force?: boolean } = {},
): Promise<AudienceReceptionData> {
  if (!options.force) {
    const cached = normalizeAudienceReception(title.audience_reception)
    if (cached) return cached
  }
  const reviewsDetail = await fetchTmdbReviewsDetail(options.tmdb ?? null, title.tmdb_id)
  const reviews = reviewsDetail.map((r) => ({
    rating: r.rating,
    content: r.content.replace(/\s+/g, ' ').slice(0, MAX_REVIEW_CHARS),
  }))

  const yearStr = title.year ? ` ${title.year}` : ''
  const rawSnippets = await searchWebFromSettings(
    runtime,
    `"${title.title}"${yearStr} IMDb user reviews audience reception`,
    MAX_WEB_SNIPPETS,
  )
  const webSnippets = rawSnippets
    .map((item) => {
      const content = item.content.replace(/\s+/g, ' ').trim()
      const heading = item.title.replace(/\s+/g, ' ').trim()
      const text = heading && content ? `${heading}: ${content}` : content || heading
      let source = ''
      try {
        source = item.url ? new URL(item.url).hostname.replace(/^www\./, '') : ''
      } catch {
        // ignore
      }
      return { source, content: text.slice(0, MAX_REVIEW_CHARS) }
    })
    .filter((s) => s.content.length > 0)

  const lines = [`Film: ${title.title}${title.year ? ` (${title.year})` : ''}`]
  if (title.original_title && title.original_title !== title.title) {
    lines.push(`Original title: ${title.original_title}`)
  }
  if (title.imdb_id) lines.push(`IMDb ID: ${title.imdb_id}`)
  if (title.original_language) lines.push(`Language: ${title.original_language}`)
  if (title.status) lines.push(`Release status: ${title.status}`)
  if (title.release_date) lines.push(`Release date: ${title.release_date}`)
  if (title.genres.length > 0) lines.push(`Genres: ${title.genres.join(', ')}`)
  const dirs = title.directors.map((d) => d.name).filter(Boolean)
  if (dirs.length > 0) lines.push(`Director: ${dirs.slice(0, 3).join(', ')}`)
  if (title.imdb_rating != null && title.imdb_votes) {
    lines.push(`IMDb rating: ${title.imdb_rating.toFixed(1)}/10 (${title.imdb_votes.toLocaleString()} votes)`)
  } else if (title.vote_average != null && title.vote_count) {
    lines.push(`TMDb rating: ${title.vote_average.toFixed(1)}/10 (${title.vote_count.toLocaleString()} votes)`)
  }
  if (title.overview) lines.push(`Overview: ${title.overview.slice(0, 400)}`)
  if (reviews.length > 0) {
    lines.push('', `TMDb audience reviews (${reviews.length}):`)
    reviews.forEach((rev, i) => {
      const score = rev.rating !== null ? ` [rated ${rev.rating}/10]` : ''
      lines.push(`${i + 1}.${score} ${rev.content}`)
    })
  }
  if (webSnippets.length > 0) {
    lines.push('', `Web search snippets — IMDb & audience reception (${webSnippets.length}):`)
    webSnippets.forEach((snip, i) => {
      const src = snip.source ? ` [${snip.source}]` : ''
      lines.push(`${i + 1}.${src} ${snip.content}`)
    })
  }
  lines.push(
    '',
    reviews.length > 0 || webSnippets.length > 0
      ? 'Also check IMDb user reviews and broader audience/critic reception via web search if available, and synthesize all sources into a balanced, spoiler-free summary.'
      : "No TMDb audience reviews were returned for this title. Search the web (if available) for IMDb user reviews and audience/critic reception, or use known real-world reception; if it is unreleased or you do not have reliable reception info, return consensus 'insufficient'.",
  )

  const text = await llm.generate(RECEPTION_SYSTEM, lines.join('\n'), {
    jsonReply: true,
    webSearch: true,
  })
  const llmGrounded = Boolean((llm as { lastCallWebGrounded?: boolean }).lastCallWebGrounded)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new LlmError("The LLM's answer wasn't JSON")
  let answer: Record<string, unknown>
  try {
    answer = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    throw new LlmError("The LLM's answer wasn't JSON")
  }
  answer.review_count = reviews.length
  answer.web_grounded = webSnippets.length > 0 || llmGrounded
  const parsed = normalizeAudienceReception(answer)
  if (!parsed) throw new LlmError("The LLM's answer was missing required reception fields")

  runtime.db
    .update(titles)
    .set({ audience_reception: parsed })
    .where(and(eq(titles.media_type, title.media_type), eq(titles.tmdb_id, title.tmdb_id)))
    .run()
  return parsed
}
