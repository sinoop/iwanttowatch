/**
 * Pure taste math, reaction/rating scale conversions, consensus & Against-the-Grain
 * classification, and LLM prompt templates/parsers (zero DB dependency).
 */

import { parseFamilyWatchabilityLines } from './certificates'
import { MAX_MOODS, MOODS } from './moods'
import { TAGS_BY_ID } from './tags'
import type { FamilyWatchability, ReactionKind, TitleRecord } from './types'

export const MIN_RATINGS_FOR_PERSONA = 5
export const MAX_ADDITIONS = 5
export const MAX_SEEN_IN_PROMPT = 200
export const MAX_WHY_LENGTH = 140
export const MAX_EXPLANATION_LENGTH = 600
export const NOTES_IN_SUMMARY = 10
export const MIN_RATINGS_FOR_DISTRIBUTION = 10

export const REACTION_LABELS: Readonly<Record<ReactionKind, string>> = {
  disliked: "didn't like",
  okay: 'thought was a one-time watch',
  liked: 'liked (worth watching once more)',
  loved: 'loved (rewatchable favorite)',
}

export const REACTION_PERCENTILES: Readonly<Record<ReactionKind, number>> = {
  disliked: 0.15,
  okay: 0.45,
  liked: 0.7,
  loved: 0.95,
}

export const REACTION_FALLBACK: Readonly<Record<ReactionKind, number>> = {
  disliked: 3.0,
  okay: 6.0,
  liked: 8.0,
  loved: 9.5,
}

const REACTIONS_ORDERED: readonly ReactionKind[] = ['disliked', 'okay', 'liked', 'loved']

export const PERSONA_SYSTEM =
  'You sum up someone\'s taste in films for them, from a summary of their\n' +
  'movie ratings. Write two or three short sentences, at most 60 words, speaking to them as\n' +
  '"you": what they love, what they tend to avoid, and what a film needs to win them over.\n' +
  'Be concrete: name languages, genres, eras, and qualities they respond to, and mention at\n' +
  'most two film titles or names, taken only from the summary. Use plain, everyday words:\n' +
  'no metaphors, no jokes, no invented habits or scenes. Plain text only: no lists, no\n' +
  'markdown, no quotation marks around the answer.'

export const REVIEW_SYSTEM = `You are a well-read film critic helping one person choose what to watch.
You get a summary of their movie ratings, including what they loved or disliked about
films in their own words, a numbered list of films they have not seen, and films they
have already seen. For every numbered film, predict the rating out of 10 they would
give it on their own scale (their average is in the summary; use the whole scale, low
for films they would dislike), with one short sentence on why, and up to ${MAX_MOODS}
moods that describe how the film feels to watch, only from: ${MOODS.map((m) => m.label).join(', ')}
(an empty list when none fits; judge the film itself, not its genre alone; prefer moods that
tell the viewer something beyond the obvious genre). Then add up to
${MAX_ADDITIONS} real, released feature films that are not in the list or already seen and
that they are likely to rate higher than most of the list, each with a predicted rating
and why. Answer with only JSON, no markdown, in this form:
{"ratings": [{"n": 1, "rating": 7.5, "why": "...", "moods": ["Heartfelt"]}],
 "new": [{"title": "...", "year": 2019, "rating": 8.5, "why": "..."}]}`

export const WHY_SYSTEM =
  'You tell one person how well a film fits their taste using bullet points, ' +
  "judging from their rating history and the recommender's match reasons.\n\n" +
  'Give between 2 and 4 bullet points in total for fit:\n' +
  '- Use "+ " for strengths that match what they love.\n' +
  '- Use "- " for honest caveats, flaws, or drawbacks.\n' +
  '- Adapt the ratio of "+ " and "- " to reality: use more "+ " if the film genuinely fits ' +
  'their taste (e.g. 3 pluses and 1 minus), balanced if mixed (e.g. 2 pluses and 2 minuses), ' +
  'or more "- " if it is a poor or risky match (e.g. 1 plus and 3 minuses).\n' +
  '- Keep each bullet point under 20 words, speaking to them as "you".\n' +
  '- Use simple, everyday words: avoid critic jargon (no "neo-noir", "third act", "tonal detours", ' +
  '"mise-en-scène", "pacing lag", "set pieces", or film-school terms). Write like a knowledgeable ' +
  'friend recommending a film.\n' +
  '- Never repeat genres or match reasons verbatim.\n' +
  '- Focus caveats on real viewing hurdles and common audience criticisms of this specific film ' +
  '(such as slow pacing, weak story/second half, flat characters, contrived twists, emotionally ' +
  'heavy/bleak tone, jarring humor, or weak dialogue), and explicitly compare them against ' +
  'what puts this user off in their summary and notes.\n' +
  '- A long runtime is not automatically a negative if the film keeps the viewer engaged: ' +
  'only cite length if the film genuinely drags, has slow filler, or tests patience. When ' +
  'mentioning runtime, always express it in hours and minutes (e.g. 2h 15m), never raw minutes.\n' +
  '- Pay special attention to where they break from the crowd in their summary: if they tend ' +
  'to love or hate traits that divide general audiences, weigh that heavily.\n' +
  '- Mention at most one film title or name, taken only from the summary: never invent names.\n\n' +
  'Also provide structured "themes and values" notes in four bullet points:\n' +
  '- Values: <maximum of 3 or 4 keywords>\n' +
  '- Real story: <is this based on a real story or true events? answer under 15 words, or "No">\n' +
  '- Remake: <is this a remake of any of the films they watched already or any popular movies ' +
  'from another language? answer under 15 words, or "No">\n' +
  '- Other famous films: <famous other films by the same director or writer, as a comma-separated ' +
  'list under 20 words, or "No">\n\n' +
  'Also provide a "family watchability" assessment for parents and mixed-age viewing in eight ' +
  'bullet points:\n' +
  '- Family score: <integer 1-10, where 10 is family-safe for all ages and 1 is adults-only>\n' +
  '- Recommended age: <All ages | 7+ | 10+ | 13+ | 16+ | 18+>\n' +
  '- Sex & nudity: <None | Mild | Moderate | Severe> — <sex scenes & nudity note, under 15 words>\n' +
  '- Violence & gore: <None | Mild | Moderate | Severe> — <blood, gore & violence note, under 15 words>\n' +
  '- Profanity: <None | Mild | Moderate | Severe> — <swearing & language note, under 15 words>\n' +
  '- Substances: <None | Mild | Moderate | Severe> — <alcohol, drugs & smoking note, under 15 words>\n' +
  '- Frightening & intense: <None | Mild | Moderate | Severe> — <scary/intense note, under 15 words>\n' +
  '- Family summary: <one sentence under 25 words on who this is comfortable to watch with>\n\n' +
  'Format your entire reply as:\n' +
  '+ <strength>\n' +
  '+ <strength>\n' +
  '- <caveat>\n' +
  '- <caveat>\n\n' +
  '- Values: <keywords>\n' +
  '- Real story: <answer>\n' +
  '- Remake: <answer>\n' +
  '- Other famous films: <comma-separated titles>\n\n' +
  '- Family score: <1-10>\n' +
  '- Recommended age: <All ages | 7+ | 10+ | 13+ | 16+ | 18+>\n' +
  '- Sex & nudity: <None | Mild | Moderate | Severe> — <brief note>\n' +
  '- Violence & gore: <None | Mild | Moderate | Severe> — <brief note>\n' +
  '- Profanity: <None | Mild | Moderate | Severe> — <brief note>\n' +
  '- Substances: <None | Mild | Moderate | Severe> — <brief note>\n' +
  '- Frightening & intense: <None | Mild | Moderate | Severe> — <brief note>\n' +
  '- Family summary: <one sentence>\n\n' +
  'Plain text only: no markdown headings, no intro or outro, no quotes around the answer.'

export const CLASH_SYSTEM =
  'You help a movie recommender learn from a rating that strongly conflicts ' +
  'with general audience consensus. Instead of lecturing the user about why they liked or ' +
  'disliked the film, propose 2 or 3 concrete, testable yes/no hypotheses that the recommender ' +
  'can learn from when the user answers Yes or No.\n\n' +
  'Do NOT repeat tags or notes the user already gave.\n' +
  'Return a single JSON object (no markdown fences, no extra text) with this shape:\n' +
  '{\n' +
  '  "summary": "One short sentence (under 25 words) framing the divergence.",\n' +
  '  "hypotheses": [\n' +
  '    {"question": "Short yes/no question", "kind": "tag", "tag_id": "<allowed_tag_id>"},\n' +
  '    {"question": "Short yes/no question", "kind": "feature", "feature_key": "<feature_key>"},\n' +
  '    {"question": "Short yes/no question", "kind": "outlier"}\n' +
  '  ]\n' +
  '}\n' +
  'Rules:\n' +
  '- Propose 2 or 3 distinct hypotheses total, each under 14 words.\n' +
  '- For "tag", pick an exact tag_id from the allowed tag list not already in the user\'s tags.\n' +
  '- For "feature", pick an exact feature_key from the film\'s provided feature list.\n' +
  '- Optionally include at most one "outlier" hypothesis (expectation mismatch / wrong mood).'

export function ratingToReaction(rating: number): ReactionKind {
  if (rating >= 9.0) return 'loved'
  if (rating >= 7.0) return 'liked'
  if (rating >= 5.5) return 'okay'
  return 'disliked'
}

/**
 * Piecewise-linear interpolation matching `np.interp(rating, xp, fp)` on the 4-point
 * reaction scale.
 */
export function ratingLabel(rating: number): number {
  const xp = REACTIONS_ORDERED.map((r) => REACTION_FALLBACK[r])
  const fp = REACTIONS_ORDERED.map((r) => REACTION_PERCENTILES[r])
  if (rating <= xp[0]!) return fp[0]!
  if (rating >= xp[xp.length - 1]!) return fp[fp.length - 1]!
  for (let i = 0; i + 1 < xp.length; i++) {
    const x0 = xp[i]!
    const x1 = xp[i + 1]!
    if (rating >= x0 && rating <= x1) {
      const t = (rating - x0) / (x1 - x0)
      return fp[i]! + t * (fp[i + 1]! - fp[i]!)
    }
  }
  return fp[fp.length - 1]!
}

export function reactionScore(reaction: string): number {
  return REACTION_FALLBACK[reaction as ReactionKind] ?? 8.0
}

export function consensusFor(title: Pick<TitleRecord, 'imdb_rating' | 'imdb_votes' | 'vote_average' | 'vote_count'>): [number, number] | null {
  if (title.imdb_rating != null && title.imdb_votes && title.imdb_votes >= 100) {
    return [title.imdb_rating, title.imdb_votes]
  }
  if (title.vote_average != null && title.vote_count && title.vote_count >= 50) {
    return [title.vote_average, title.vote_count]
  }
  return null
}

export interface AgainstTheGrainSummary {
  score: number
  archetype: string
  summary: string
  total_compared: number
  divergent_count: number
}

export interface RatedTitleEntry {
  title: TitleRecord
  rating: number | null
  reaction: ReactionKind | null
  tags?: readonly string[]
}

export function classifyAgainstTheGrain(
  entries: readonly RatedTitleEntry[],
  threshold = 1.5,
): AgainstTheGrainSummary {
  let totalCompared = 0
  let divergentTotal = 0
  let posCount = 0
  let negCount = 0
  let realStoryHits = 0
  const realStoryKeywords = new Set([
    'based on true story',
    'based on a true story',
    'biography',
    'true story',
  ])

  for (const r of entries) {
    const cons = consensusFor(r.title)
    if (!cons) continue
    const userRating =
      r.rating != null ? r.rating : r.reaction ? (REACTION_FALLBACK[r.reaction] ?? 7.5) : null
    if (userRating == null) continue
    totalCompared++
    const diff = userRating - cons[0]
    if (Math.abs(diff) >= threshold) {
      divergentTotal++
      if (diff > 0) posCount++
      else negCount++
    }
    if (userRating >= 7.5) {
      if (r.title.keywords.some((k) => realStoryKeywords.has(k.toLowerCase()))) {
        realStoryHits++
      }
    }
  }

  const score = totalCompared > 0 ? Math.round((divergentTotal / totalCompared) * 100) : 0
  let archetype: string
  let summary: string
  if (totalCompared < 5) {
    archetype = 'Movie Explorer'
    summary = 'Rate more films to unlock your contrarian taste profile.'
  } else if (realStoryHits >= 5 && realStoryHits / Math.max(totalCompared, 1) >= 0.15) {
    archetype = 'Real Story Lover'
    summary =
      'You gravitate strongly toward true events, biographies, and grounded real-world stories.'
  } else if (score >= 35 && negCount > posCount * 1.4) {
    archetype = 'Contrarian Critic'
    summary = `You break from the crowd on ${score}% of films, holding high standards even for crowd favorites.`
  } else if (score >= 35 && posCount > negCount * 1.4) {
    archetype = 'Hidden Gem Hunter'
    summary = `You disagree with consensus on ${score}% of films, often championing underrated picks others overlook.`
  } else if (score >= 30) {
    archetype = 'Maverick Cinephile'
    summary = `Independent taste: ${score}% of your ratings diverge sharply from mainstream scores.`
  } else if (score >= 15) {
    archetype = 'Selective Movie Enthusiast'
    summary = `Mostly aligned with consensus, with strong personal convictions on ${score}% of films.`
  } else {
    archetype = 'Crowd-Aligned Viewer'
    summary = 'Your ratings closely track mainstream audience consensus.'
  }

  return {
    score,
    archetype,
    summary,
    total_compared: totalCompared,
    divergent_count: divergentTotal,
  }
}

const VALUES_MARKER = /^[-*•]\s*(?:\*\*|__)?values(?:\*\*|__)?\s*:/im
const FAMILY_MARKER = /^[-*•]\s*(?:\*\*|__)?family\s+score(?:\*\*|__)?\s*:/im
const SECTION_HEADING =
  /^(?:#+\s*|\*\*)?(?:themes(?:\s+and\s+values)?|family\s+watchability(?:\s+assessment)?)(?:\*\*)?\s*:?\s*$/i

function stripTrailingHeadings(text: string): string {
  const lines = text.split(/\r?\n/)
  while (lines.length > 0) {
    const last = lines[lines.length - 1]!.trim()
    if (!last || SECTION_HEADING.test(last)) lines.pop()
    else break
  }
  return lines.join('\n').trim()
}

export function parseWhyReply(text: string): {
  fit: string
  themes: string | null
  family: FamilyWatchability | null
} {
  const cleaned = text
    .trim()
    .replace(/^["“”]+|["“”]+$/g, '')
    .trim()
  const valuesMatch = VALUES_MARKER.exec(cleaned)
  const familyMatch = FAMILY_MARKER.exec(cleaned)
  const vIdx = valuesMatch ? valuesMatch.index : null
  const fIdx = familyMatch ? familyMatch.index : null

  const starts = [vIdx, fIdx].filter((idx): idx is number => idx !== null)
  const firstIdx = starts.length > 0 ? Math.min(...starts) : null

  let fit = firstIdx !== null ? cleaned.slice(0, firstIdx).trim() : cleaned
  fit = stripTrailingHeadings(fit)
  if (fit.toLowerCase().startsWith('fit:')) fit = fit.slice(4).trim()

  let themes: string | null = null
  if (vIdx !== null) {
    const vEnd = fIdx !== null && fIdx > vIdx ? fIdx : cleaned.length
    themes = stripTrailingHeadings(cleaned.slice(vIdx, vEnd)) || null
  }

  let family: FamilyWatchability | null = null
  if (fIdx !== null) {
    const fEnd = vIdx !== null && vIdx > fIdx ? vIdx : cleaned.length
    family = parseFamilyWatchabilityLines(cleaned.slice(fIdx, fEnd))
  }

  return { fit, themes, family }
}

export function truncateText(text: string, limit = MAX_EXPLANATION_LENGTH): string {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  const end = Math.max(
    cut.lastIndexOf('. '),
    cut.lastIndexOf('! '),
    cut.lastIndexOf('? '),
    cut.lastIndexOf('\n'),
  )
  if (end > 0) return cut.slice(0, end + 1)
  const space = cut.lastIndexOf(' ')
  return `${space > 0 ? cut.slice(0, space) : cut}…`
}

export function stripJsonFences(raw: string): string {
  let text = raw.trim()
  if (text.startsWith('```')) {
    const lines = text.split(/\r?\n/)
    if (lines.length > 0 && lines[0]!.startsWith('```')) lines.shift()
    if (lines.length > 0 && lines[lines.length - 1]!.trim() === '```') lines.pop()
    text = lines.join('\n').trim()
  }
  return text
}

export interface ClashHypothesis {
  id: string
  question: string
  kind: 'tag' | 'feature' | 'outlier'
  tag_id: string | null
  feature_key: string | null
  answer: boolean | null
  effect: string | null
}

export function parseClashResponse(
  rawText: string,
  options: {
    existingTags: ReadonlySet<string>
    validFeatures: ReadonlyMap<string, string>
    positiveClash: boolean
  },
): { summary: string; hypotheses: ClashHypothesis[] } {
  const cleaned = stripJsonFences(rawText)
  let parsed: unknown
  try {
    parsed = JSON.parse(cleaned)
  } catch {
    return { summary: truncateText(rawText), hypotheses: [] }
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !Array.isArray((parsed as { hypotheses?: unknown }).hypotheses)
  ) {
    return { summary: truncateText(rawText), hypotheses: [] }
  }
  const rec = parsed as { summary?: unknown; hypotheses: unknown[] }
  const summary =
    typeof rec.summary === 'string' && rec.summary.trim()
      ? truncateText(rec.summary.trim())
      : 'Explore what drove this disagreement:'

  const hypotheses: ClashHypothesis[] = []
  const seen = new Set<string>()
  for (const item of rec.hypotheses) {
    if (!item || typeof item !== 'object') continue
    const h = item as Record<string, unknown>
    const question = h.question
    const kind = h.kind
    if (typeof question !== 'string' || !question.trim()) continue
    if (kind !== 'tag' && kind !== 'feature' && kind !== 'outlier') continue

    let tagId: string | null = null
    let featureKey: string | null = null
    if (kind === 'tag') {
      const rawTag = h.tag_id
      if (
        typeof rawTag !== 'string' ||
        !(rawTag in TAGS_BY_ID) ||
        options.existingTags.has(rawTag) ||
        TAGS_BY_ID[rawTag]!.positive !== options.positiveClash
      ) {
        continue
      }
      tagId = rawTag
    } else if (kind === 'feature') {
      const rawFeat = h.feature_key
      if (typeof rawFeat !== 'string' || !options.validFeatures.has(rawFeat)) continue
      featureKey = rawFeat
    }

    const dedup = `${kind}|${tagId ?? ''}|${featureKey ?? ''}`
    if (seen.has(dedup)) continue
    seen.add(dedup)
    hypotheses.push({
      id: `h${hypotheses.length + 1}`,
      question: question.trim().slice(0, 140),
      kind,
      tag_id: tagId,
      feature_key: featureKey,
      answer: null,
      effect: null,
    })
    if (hypotheses.length >= 3) break
  }

  return { summary, hypotheses }
}
