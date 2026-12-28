/**
 * Mood tags for feed cards.
 *
 * A small curated vocabulary, like the rating tags: the same mood means the same
 * thing on every card. When an LLM is configured it picks each film's moods from the
 * vocabulary, once per film; until then, or without one, they come from the film's TMDb
 * genres and keywords.
 */

import { LlmError, type LlmProvider, type TitleRecord } from './types'

export const MAX_MOODS = 2

export interface Mood {
  readonly label: string
  readonly genres: ReadonlySet<string>
  readonly keywords: ReadonlySet<string>
}

function makeMood(label: string, genres: string, keywords: string): Mood {
  const split = (text: string): ReadonlySet<string> =>
    new Set(
      text
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean),
    )
  return { label, genres: split(genres), keywords: split(keywords) }
}

export const MOODS: readonly Mood[] = [
  makeMood(
    'Mind-bending',
    '',
    'time travel,dream,parallel world,twist ending,plot twist,nonlinear timeline,alternate reality,time loop',
  ),
  makeMood('Thrilling', 'Thriller,Action', 'suspense,chase,cat and mouse,heist,hostage'),
  makeMood(
    'Dark',
    '',
    'revenge,murder,serial killer,psychological thriller,dark comedy,corruption,gangster,violence',
  ),
  makeMood('Scary', 'Horror', 'supernatural,ghost,haunted house,possession,monster'),
  makeMood(
    'Feel-good',
    'Family,Animation,Music',
    'feel-good,friendship,heartwarming,coming of age,underdog',
  ),
  makeMood('Funny', 'Comedy', 'satire,parody,slapstick,spoof'),
  makeMood('Romantic', 'Romance', 'love,romance,wedding,love triangle'),
  makeMood(
    'Heartfelt',
    '',
    'family relationships,grief,loss of loved one,father son relationship,mother daughter relationship,small town,village',
  ),
  makeMood('Epic', 'War,History', 'epic,battle,kingdom,war'),
  makeMood(
    'True story',
    'Documentary',
    'based on true story,biography,based on real events,historical figure',
  ),
]

export const MOOD_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  MOODS.map((mood) => [mood.label.toLowerCase(), mood.label]),
)

export const MOODS_SYSTEM = `You tag films with moods for a movie app. For each numbered film, pick
up to ${MAX_MOODS} moods that best describe how it feels to watch, only from this list:
${MOODS.map((m) => m.label).join(', ')}.
Judge the film itself, not its genre alone: a gentle prison drama is not Scary, and a
tragedy is not Feel-good. Prefer moods that tell the viewer something beyond the obvious
genre (for example, a psychological thriller might feel Dark or Mind-bending rather than
just Thrilling; a dark comedy might feel Dark rather than Funny). Use an empty list when
none fits well. Answer with only JSON, no markdown, in this form: {"moods": [{"n": 1, "moods": ["Dark", "Thrilling"]}]}`

function intersectionCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0
  for (const item of a) {
    if (b.has(item)) count++
  }
  return count
}

export function moodsFor(
  title: Pick<TitleRecord, 'genres' | 'keywords' | 'ai_moods'>,
): string[] {
  if (title.ai_moods != null) {
    return title.ai_moods.slice(0, MAX_MOODS)
  }
  const genres = new Set(title.genres)
  const keywords = new Set(title.keywords)
  const scored = MOODS.map((mood, n) => ({
    score: 2 * intersectionCount(mood.keywords, keywords) + intersectionCount(mood.genres, genres),
    negIndex: -n,
    label: mood.label,
  }))
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.negIndex !== a.negIndex) return b.negIndex - a.negIndex
    return b.label.localeCompare(a.label)
  })
  return scored
    .filter((entry) => entry.score > 0)
    .slice(0, MAX_MOODS)
    .map((entry) => entry.label)
}

export function parseMoods(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  const seen = new Set<string>()
  for (const v of value) {
    if (typeof v !== 'string') continue
    const label = MOOD_LABELS[v.trim().toLowerCase()]
    if (label && !seen.has(label)) {
      seen.add(label)
      out.push(label)
      if (out.length >= MAX_MOODS) break
    }
  }
  return out
}

export async function tagMoods(
  llm: LlmProvider,
  titles: readonly TitleRecord[],
): Promise<Map<number, string[]>> {
  const lines = titles.map((t, idx) => {
    const original = t.original_title !== t.title ? ` / ${t.original_title}` : ''
    const about = [String(t.year ?? '?'), t.original_language, ...t.genres.slice(0, 3)].join(', ')
    const keywords = t.keywords.length > 0 ? `; keywords: ${t.keywords.slice(0, 8).join(', ')}` : ''
    return `${idx + 1}. ${t.title}${original} (${about}${keywords}): ${t.overview.slice(0, 300)}`
  })
  const text = await llm.generate(MOODS_SYSTEM, lines.join('\n'), { jsonReply: true })
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) {
    throw new LlmError("The LLM's answer wasn't JSON")
  }
  let answer: unknown
  try {
    answer = JSON.parse(text.slice(start, end + 1))
  } catch {
    throw new LlmError("The LLM's answer wasn't JSON")
  }
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
    throw new LlmError("The LLM's answer wasn't a JSON object")
  }
  const result = new Map<number, string[]>()
  const rawMoods = (answer as { moods?: unknown }).moods
  if (Array.isArray(rawMoods)) {
    for (const item of rawMoods) {
      if (!item || typeof item !== 'object') continue
      const n = (item as { n?: unknown }).n
      const moods = parseMoods((item as { moods?: unknown }).moods)
      if (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= titles.length && moods !== null) {
        result.set(titles[n - 1]!.tmdb_id, moods)
      }
    }
  }
  return result
}
