/**
 * Database-backed taste analysis, effective ratings, LLM persona, film review,
 * personalized "Why this?" explanations, divergent ratings, Against-the-Grain,
 * and opinion-clash playground hypotheses.
 */

import {
  CLASH_SYSTEM,
  LlmError,
  MAX_ADDITIONS,
  MAX_TAGS,
  MAX_WHY_LENGTH,
  MIN_RATINGS_FOR_PERSONA,
  NOTES_IN_SUMMARY,
  PERSONA_SYSTEM,
  REACTION_FALLBACK,
  REACTION_LABELS,
  REVIEW_SYSTEM,
  TAGS,
  TAGS_BY_ID,
  WHY_SYSTEM,
  classifyAgainstTheGrain,
  consensusFor,
  extractFeatures,
  parseClashResponse,
  parseMoods,
  parseWhyReply,
  ratingToReaction,
  truncateText,
  type ClashHypothesis,
  type LlmProvider,
  type ReactionKind,
} from '@iwanttowatch/core'
import { and, desc, eq, inArray, isNotNull, notInArray } from 'drizzle-orm'
import {
  explanations,
  opinionClashes,
  personas,
  titles,
  userTitles,
  utcnowIso,
  type EngineDb,
  type TitleRow,
  type UserTitleRow,
} from '../db'
import { rowToTitleRecord } from './catalog'
import { userWatchedTitles } from './children'

export interface EffectiveRatingRow {
  entry: UserTitleRow
  title: TitleRow
}

/**
 * One row per rated title for a user: when multiple sources have a rating, the most
 * recent `rated_at` (nulls last), then highest `id`, wins.
 */
export function getEffectiveRatingEntries(
  db: EngineDb,
  userId: number,
  excludeTmdbIds?: readonly number[],
): UserTitleRow[] {
  const conds = [eq(userTitles.user_id, userId), isNotNull(userTitles.rating)]
  if (excludeTmdbIds && excludeTmdbIds.length > 0) {
    conds.push(notInArray(userTitles.tmdb_id, [...excludeTmdbIds]))
  }
  const rows = db
    .select()
    .from(userTitles)
    .where(and(...conds))
    .all()

  rows.sort((a, b) => {
    if (a.rated_at && b.rated_at && a.rated_at !== b.rated_at) {
      return b.rated_at.localeCompare(a.rated_at)
    }
    if (a.rated_at && !b.rated_at) return -1
    if (!a.rated_at && b.rated_at) return 1
    return b.id - a.id
  })

  const best = new Map<number, UserTitleRow>()
  for (const row of rows) {
    if (!best.has(row.tmdb_id)) best.set(row.tmdb_id, row)
  }
  return [...best.values()].sort((a, b) => a.tmdb_id - b.tmdb_id)
}

export function getEffectiveRatingsWithTitles(
  db: EngineDb,
  userId: number,
  excludeTmdbIds?: readonly number[],
): EffectiveRatingRow[] {
  const entries = getEffectiveRatingEntries(db, userId, excludeTmdbIds)
  if (entries.length === 0) return []
  const ids = entries.map((e) => e.tmdb_id)
  const titleMap = new Map<number, TitleRow>()
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    for (const t of db.select().from(titles).where(inArray(titles.tmdb_id, chunk)).all()) {
      titleMap.set(t.tmdb_id, t)
    }
  }
  const out: EffectiveRatingRow[] = []
  for (const entry of entries) {
    const title = titleMap.get(entry.tmdb_id)
    if (title) out.push({ entry, title })
  }
  return out
}

export function ratingCount(db: EngineDb, userId: number): number {
  return getEffectiveRatingEntries(db, userId).length
}

export function refreshReactionRatings(db: EngineDb, userId: number): number {
  const rows = db.select().from(userTitles).where(eq(userTitles.user_id, userId)).all()
  let changed = 0
  for (const entry of rows) {
    if (entry.reaction === null && entry.rating !== null) {
      db.update(userTitles)
        .set({ reaction: ratingToReaction(entry.rating), updated_at: utcnowIso() })
        .where(eq(userTitles.id, entry.id))
        .run()
      changed++
    } else if (
      entry.reaction !== null &&
      entry.rating === null &&
      entry.reaction in REACTION_FALLBACK
    ) {
      db.update(userTitles)
        .set({
          rating: REACTION_FALLBACK[entry.reaction as ReactionKind],
          updated_at: utcnowIso(),
        })
        .where(eq(userTitles.id, entry.id))
        .run()
      changed++
    }
  }
  return changed
}

export function tasteSummary(
  db: EngineDb,
  userId: number,
  exclude: readonly number[] = [],
): string {
  const rows = getEffectiveRatingsWithTitles(db, userId, exclude)
  if (rows.length === 0) return 'No rated films yet.'

  const ratings = rows.map((r) => r.entry.rating!).filter((x) => Number.isFinite(x))
  const avg = ratings.reduce((a, b) => a + b, 0) / ratings.length

  const byLang = new Map<string, number[]>()
  const byGenre = new Map<string, number[]>()
  const byDirector = new Map<string, number[]>()
  const posTags = new Map<string, number>()
  const negTags = new Map<string, number>()
  const divergentLines: string[] = []

  for (const { entry, title } of rows) {
    const rating = entry.rating!
    const langList = byLang.get(title.original_language) ?? []
    langList.push(rating)
    byLang.set(title.original_language, langList)

    for (const g of title.genres) {
      const gl = byGenre.get(g) ?? []
      gl.push(rating)
      byGenre.set(g, gl)
    }
    for (const d of title.directors.slice(0, 1)) {
      const dl = byDirector.get(d.name) ?? []
      dl.push(rating)
      byDirector.set(d.name, dl)
    }
    for (const tagId of entry.tags) {
      const tag = TAGS_BY_ID[tagId]
      if (!tag) continue
      const target = tag.positive ? posTags : negTags
      target.set(tag.label, (target.get(tag.label) ?? 0) + 1)
    }
    const cons = consensusFor(rowToTitleRecord(title))
    if (cons && Math.abs(rating - cons[0]) >= 2.0) {
      divergentLines.push(
        `${title.title} (${title.year ?? '?'}, you: ${rating}/10, crowd: ${cons[0].toFixed(1)}/10)`,
      )
    }
  }

  const lines: string[] = [`Rated ${rows.length} films, average ${avg.toFixed(1)}/10.`]

  const topLangs = [...byLang.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 6)
    .map(([lang, vals]) => `${lang} (${vals.length}, avg ${(vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)})`)
  if (topLangs.length > 0) lines.push(`Languages: ${topLangs.join(', ')}.`)

  const genreStats = [...byGenre.entries()]
    .filter(([, vals]) => vals.length >= 2)
    .map(([g, vals]) => ({
      g,
      n: vals.length,
      avg: vals.reduce((a, b) => a + b, 0) / vals.length,
    }))
    .sort((a, b) => b.avg - a.avg)
  if (genreStats.length > 0) {
    lines.push(
      `Highest-rated genres: ${genreStats
        .slice(0, 5)
        .map((x) => `${x.g} (${x.avg.toFixed(1)})`)
        .join(', ')}.`,
    )
    if (genreStats.length > 5) {
      lines.push(
        `Lowest-rated genres: ${genreStats
          .slice(-3)
          .reverse()
          .map((x) => `${x.g} (${x.avg.toFixed(1)})`)
          .join(', ')}.`,
      )
    }
  }

  const favDirs = [...byDirector.entries()]
    .filter(([, vals]) => vals.length >= 2)
    .map(([name, vals]) => ({ name, avg: vals.reduce((a, b) => a + b, 0) / vals.length }))
    .filter((x) => x.avg >= 7.5)
    .sort((a, b) => b.avg - a.avg)
    .slice(0, 6)
  if (favDirs.length > 0) {
    lines.push(`Favourite directors: ${favDirs.map((x) => x.name).join(', ')}.`)
  }

  const topLoved = [...rows]
    .sort((a, b) => (b.entry.rating ?? 0) - (a.entry.rating ?? 0))
    .slice(0, 10)
    .map((r) => `${r.title.title} (${r.title.year ?? '?'})`)
  if (topLoved.length > 0) lines.push(`Top favourites: ${topLoved.join(', ')}.`)

  const disliked = rows
    .filter((r) => (r.entry.rating ?? 10) <= 4.5)
    .slice(0, 8)
    .map((r) => `${r.title.title} (${r.title.year ?? '?'})`)
  if (disliked.length > 0) lines.push(`Disliked: ${disliked.join(', ')}.`)

  if (posTags.size > 0) {
    const topPos = [...posTags.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([lbl, n]) => `${lbl} (${n})`)
    lines.push(`Often praises: ${topPos.join(', ')}.`)
  }
  if (negTags.size > 0) {
    const topNeg = [...negTags.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([lbl, n]) => `${lbl} (${n})`)
    lines.push(`Often put off by: ${topNeg.join(', ')}.`)
  }
  if (divergentLines.length > 0) {
    lines.push(`Where they break from the crowd: ${divergentLines.slice(0, 6).join('; ')}.`)
  }

  const notes = db
    .select({
      note: userTitles.note,
      reaction: userTitles.reaction,
      title: titles.title,
    })
    .from(userTitles)
    .innerJoin(titles, and(eq(titles.media_type, userTitles.media_type), eq(titles.tmdb_id, userTitles.tmdb_id)))
    .where(and(eq(userTitles.user_id, userId), isNotNull(userTitles.note)))
    .orderBy(desc(userTitles.updated_at))
    .limit(NOTES_IN_SUMMARY)
    .all()
    .filter((r) => r.note && r.note.trim().length > 0)
  if (notes.length > 0) {
    lines.push(
      'Recent notes: ' +
        notes.map((n) => `${n.title}: "${n.note!.trim()}"`).join('; '),
    )
  }

  return lines.join('\n')
}

export async function generatePersona(
  db: EngineDb,
  userId: number,
  llm: LlmProvider,
): Promise<{ text: string; rating_count: number; generated_at: string }> {
  const count = ratingCount(db, userId)
  if (count < MIN_RATINGS_FOR_PERSONA) {
    throw new LlmError(`Rate at least ${MIN_RATINGS_FOR_PERSONA} films first`)
  }
  const summary = tasteSummary(db, userId)
  const raw = await llm.generate(PERSONA_SYSTEM, summary)
  const text = raw.trim().replace(/^["“”]+|["“”]+$/g, '').trim()
  if (!text) throw new LlmError('The LLM returned an empty answer')
  const generated_at = utcnowIso()
  db.insert(personas)
    .values({ user_id: userId, text, rating_count: count, generated_at })
    .onConflictDoUpdate({
      target: personas.user_id,
      set: { text, rating_count: count, generated_at },
    })
    .run()
  return { text, rating_count: count, generated_at }
}

export interface FilmReviewResult {
  rating: number
  why: string
  moods: string[] | null
}

export interface SuggestedAddition {
  title: string
  year: number | null
  rating: number
  why: string
}

export async function reviewFilms(
  db: EngineDb,
  userId: number,
  llm: LlmProvider,
  films: readonly TitleRow[],
  exclude: readonly number[] = [],
): Promise<{ ratings: Map<number, FilmReviewResult>; additions: SuggestedAddition[] } | null> {
  if (films.length === 0 || ratingCount(db, userId) < MIN_RATINGS_FOR_PERSONA) return null
  const summary = tasteSummary(db, userId, exclude)
  const filmLines = films.map((t, idx) => {
    const orig = t.original_title !== t.title ? ` / ${t.original_title}` : ''
    const dir = t.directors[0]?.name ? `, dir. ${t.directors[0].name}` : ''
    return `${idx + 1}. ${t.title}${orig} (${t.year ?? '?'}, ${t.original_language}, ${t.genres.slice(0, 3).join('/')}${dir})`
  })
  const watched = userWatchedTitles(db, userId, 200)
  const prompt = [
    summary,
    '',
    'Films to rate:',
    ...filmLines,
    ...(watched.length > 0 ? ['', `Already seen: ${watched.join(', ')}`] : []),
  ].join('\n')

  const text = await llm.generate(REVIEW_SYSTEM, prompt, { jsonReply: true })
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) throw new LlmError("The LLM's answer wasn't JSON")
  const answer = JSON.parse(text.slice(start, end + 1)) as {
    ratings?: unknown[]
    new?: unknown[]
  }

  const ratings = new Map<number, FilmReviewResult>()
  if (Array.isArray(answer.ratings)) {
    for (const item of answer.ratings) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const n = rec.n
      const rating = typeof rec.rating === 'number' ? rec.rating : Number(rec.rating)
      if (
        typeof n === 'number' &&
        Number.isInteger(n) &&
        n >= 1 &&
        n <= films.length &&
        Number.isFinite(rating)
      ) {
        ratings.set(films[n - 1]!.tmdb_id, {
          rating: Math.max(0, Math.min(10, rating)),
          why: String(rec.why ?? '').trim().slice(0, MAX_WHY_LENGTH),
          moods: parseMoods(rec.moods),
        })
      }
    }
  }

  const additions: SuggestedAddition[] = []
  if (Array.isArray(answer.new)) {
    for (const item of answer.new.slice(0, MAX_ADDITIONS)) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const title = String(rec.title ?? '').trim()
      const rating = typeof rec.rating === 'number' ? rec.rating : Number(rec.rating)
      if (!title || !Number.isFinite(rating)) continue
      const year =
        typeof rec.year === 'number' && Number.isInteger(rec.year) ? rec.year : null
      additions.push({
        title,
        year,
        rating: Math.max(0, Math.min(10, rating)),
        why: String(rec.why ?? '').trim().slice(0, MAX_WHY_LENGTH),
      })
    }
  }
  return { ratings, additions }
}

export async function explainTitle(
  db: EngineDb,
  userId: number,
  title: TitleRow,
  llm: LlmProvider,
  options: { match?: number | null; reasons?: readonly string[]; refresh?: boolean } = {},
): Promise<string> {
  const existing = db
    .select()
    .from(explanations)
    .where(
      and(
        eq(explanations.user_id, userId),
        eq(explanations.media_type, title.media_type),
        eq(explanations.tmdb_id, title.tmdb_id),
      ),
    )
    .get()
  if (existing && !options.refresh) return existing.text

  const about = [String(title.year ?? '?'), title.original_language, ...title.genres]
  if (title.media_type === 'tv' && title.number_of_seasons) {
    about.push(`${title.number_of_seasons} ${title.number_of_seasons === 1 ? 'season' : 'seasons'}`)
  }
  if (title.runtime) {
    const h = Math.floor(title.runtime / 60)
    const m = title.runtime % 60
    about.push(h ? `${h}h ${m}m` : `${m}m`)
  }
  const lines = [
    tasteSummary(db, userId, [title.tmdb_id]),
    `${title.media_type === 'tv' ? 'Web Series' : 'Film'}: ${title.title} (${about.join(', ')})`,
  ]
  if (title.media_type === 'tv' && title.creators && title.creators.length > 0) {
    lines.push(`Created by ${title.creators.slice(0, 2).map((c) => c.name).join(', ')}`)
  } else if (title.directors.length > 0) {
    lines.push(`Directed by ${title.directors.slice(0, 2).map((d) => d.name).join(', ')}`)
  }
  if (title.cast.length > 0) {
    lines.push(`Starring ${title.cast.slice(0, 4).map((c) => c.name).join(', ')}`)
  }
  if (title.overview) lines.push(`Overview: ${title.overview}`)
  if (options.match != null) lines.push(`Predicted match: ${Math.round(options.match * 100)}%`)
  if (options.reasons && options.reasons.length > 0) {
    lines.push(`Match reasons: ${options.reasons.join('; ')}`)
  }
  const watched = userWatchedTitles(db, userId)
  lines.push(watched.length > 0 ? `Films watched already: ${watched.join(', ')}` : 'Films watched already: None')

  const raw = await llm.generate(WHY_SYSTEM, lines.join('\n'))
  if (!raw.trim()) throw new LlmError('The LLM returned an empty answer')
  const { fit, themes, family } = parseWhyReply(raw)
  const finalFit = truncateText(fit || raw.trim())
  const now = utcnowIso()

  db.insert(explanations)
    .values({
      user_id: userId,
      media_type: title.media_type,
      tmdb_id: title.tmdb_id,
      text: finalFit,
      created_at: now,
    })
    .onConflictDoUpdate({
      target: [explanations.user_id, explanations.media_type, explanations.tmdb_id],
      set: { text: finalFit, created_at: now },
    })
    .run()

  const titlePatch: Partial<typeof titles.$inferInsert> = {}
  if (themes) titlePatch.themes_note = themes
  if (family) titlePatch.family_watchability = family
  if (Object.keys(titlePatch).length > 0) {
    db.update(titles).set(titlePatch).where(and(eq(titles.media_type, title.media_type), eq(titles.tmdb_id, title.tmdb_id))).run()
  }
  return finalFit
}

export interface DivergentItem {
  tmdb_id: number
  title: string
  original_title: string
  original_language: string
  year: number | null
  poster_path: string | null
  user_rating: number
  consensus_rating: number
  vote_count: number
  divergence: number
  reaction: string | null
  tags: string[]
  note: string | null
  clash: string | null
  clash_hypotheses: ClashHypothesis[]
}

export function findDivergentRatings(
  db: EngineDb,
  userId: number,
  options: { threshold?: number; limit?: number } = {},
): DivergentItem[] {
  const threshold = options.threshold ?? 1.5
  const limit = options.limit ?? 50
  const rows = getEffectiveRatingsWithTitles(db, userId)
  const scored: { weight: number; item: DivergentItem }[] = []

  for (const { entry, title } of rows) {
    const cons = consensusFor(rowToTitleRecord(title))
    if (!cons) continue
    const [cRating, votes] = cons
    const userRating =
      entry.rating ??
      (entry.reaction ? (REACTION_FALLBACK[entry.reaction as ReactionKind] ?? 7.5) : null)
    if (userRating === null) continue
    const diff = Math.round((userRating - cRating) * 10) / 10
    if (Math.abs(diff) < threshold) continue
    const weight = Math.abs(diff) * Math.log10(Math.max(votes, 10))
    scored.push({
      weight,
      item: {
        tmdb_id: title.tmdb_id,
        title: title.title,
        original_title: title.original_title,
        original_language: title.original_language,
        year: title.year,
        poster_path: title.poster_path,
        user_rating: userRating,
        consensus_rating: Math.round(cRating * 10) / 10,
        vote_count: votes,
        divergence: diff,
        reaction: entry.reaction,
        tags: [...entry.tags],
        note: entry.note,
        clash: null,
        clash_hypotheses: [],
      },
    })
  }

  scored.sort((a, b) => b.weight - a.weight)
  const top = scored.slice(0, limit).map((s) => s.item)
  if (top.length === 0) return []

  const clashes = db
    .select()
    .from(opinionClashes)
    .where(
      and(
        eq(opinionClashes.user_id, userId),
        inArray(
          opinionClashes.tmdb_id,
          top.map((t) => t.tmdb_id),
        ),
      ),
    )
    .all()
  const clashMap = new Map(clashes.map((c) => [c.tmdb_id, c]))
  return top.map((item) => {
    const c = clashMap.get(item.tmdb_id)
    return c ? { ...item, clash: c.text, clash_hypotheses: c.hypotheses ?? [] } : item
  })
}

export function againstTheGrainProfile(
  db: EngineDb,
  userId: number,
  options: { threshold?: number; limit?: number } = {},
) {
  const threshold = options.threshold ?? 1.5
  const limit = options.limit ?? 50
  const rows = getEffectiveRatingsWithTitles(db, userId)
  const summary = classifyAgainstTheGrain(
    rows.map(({ entry, title }) => ({
      title: rowToTitleRecord(title),
      rating: entry.rating,
      reaction: entry.reaction as ReactionKind | null,
      tags: entry.tags,
    })),
    threshold,
  )
  const items = findDivergentRatings(db, userId, { threshold, limit })
  return { ...summary, items }
}

export async function explainClash(
  db: EngineDb,
  userId: number,
  title: TitleRow,
  userRating: number,
  reaction: string | null,
  tags: readonly string[],
  note: string | null,
  llm: LlmProvider,
  options: { refresh?: boolean } = {},
): Promise<{ text: string; hypotheses: ClashHypothesis[] }> {
  const cached = db
    .select()
    .from(opinionClashes)
    .where(
      and(
        eq(opinionClashes.user_id, userId),
        eq(opinionClashes.media_type, title.media_type),
        eq(opinionClashes.tmdb_id, title.tmdb_id),
      ),
    )
    .get()
  if (cached && !options.refresh) {
    return { text: cached.text, hypotheses: cached.hypotheses ?? [] }
  }

  const rec = rowToTitleRecord(title)
  const cons = consensusFor(rec)
  const consVal = cons ? cons[0] : (title.vote_average ?? 6.5)
  const consText = cons
    ? `${cons[0].toFixed(1)}/10 (${cons[1].toLocaleString()} votes)`
    : title.vote_average
      ? `${title.vote_average.toFixed(1)}/10`
      : 'unknown'
  let scoreStr = `${userRating}/10`
  if (reaction) {
    scoreStr += ` (${REACTION_LABELS[reaction as ReactionKind] ?? reaction})`
  }
  const existingTags = new Set(tags)
  const positiveClash = userRating >= consVal
  const allowedTags = TAGS.filter(
    (t) => t.positive === positiveClash && !existingTags.has(t.id),
  ).map((t) => `${t.id} (${t.label})`)
  const validFeatures = extractFeatures(rec)
  const featureChoices = [...validFeatures.entries()]
    .slice(0, 25)
    .map(([k, v]) => `${k} (${v})`)

  const lines = [
    tasteSummary(db, userId),
    `Film: ${title.title} (${title.year ?? '?'}, ${title.original_language}, ${title.genres.join(', ')})`,
    `Audience consensus rating: ${consText}`,
    `This user's rating: ${scoreStr}`,
    `Allowed tag_id values: ${allowedTags.join(', ')}`,
    `Film feature_key values: ${featureChoices.join(', ')}`,
  ]
  if (tags.length > 0) {
    const labels = tags.map((id) => TAGS_BY_ID[id]?.label).filter(Boolean)
    if (labels.length > 0) lines.push(`What the user already noted: ${labels.join(', ')}`)
  }
  if (note) lines.push(`User note: "${note.trim()}"`)
  if (title.overview) lines.push(`Overview: ${title.overview}`)

  const rawText = (await llm.generate(CLASH_SYSTEM, lines.join('\n')))
    .trim()
    .replace(/^["“”]+|["“”]+$/g, '')
    .trim()
  if (!rawText) throw new LlmError('The LLM returned an empty answer')

  const { summary, hypotheses } = parseClashResponse(rawText, {
    existingTags,
    validFeatures,
    positiveClash,
  })
  const now = utcnowIso()
  db.insert(opinionClashes)
    .values({
      user_id: userId,
      media_type: title.media_type,
      tmdb_id: title.tmdb_id,
      text: summary,
      hypotheses: hypotheses.length > 0 ? hypotheses : null,
      created_at: now,
    })
    .onConflictDoUpdate({
      target: [opinionClashes.user_id, opinionClashes.media_type, opinionClashes.tmdb_id],
      set: {
        text: summary,
        hypotheses: hypotheses.length > 0 ? hypotheses : null,
        created_at: now,
      },
    })
    .run()

  return { text: summary, hypotheses }
}

export function answerClashHypothesis(
  db: EngineDb,
  userId: number,
  title: TitleRow,
  hypothesisId: string,
  answer: boolean | null,
): { clash_hypotheses: ClashHypothesis[]; effect: string | null; tags: string[] } {
  const clash = db
    .select()
    .from(opinionClashes)
    .where(
      and(
        eq(opinionClashes.user_id, userId),
        eq(opinionClashes.media_type, title.media_type),
        eq(opinionClashes.tmdb_id, title.tmdb_id),
      ),
    )
    .get()
  if (!clash || !clash.hypotheses) {
    throw new Error('No clash hypotheses found for this film')
  }

  const featureNames = extractFeatures(rowToTitleRecord(title))
  let matched: ClashHypothesis | null = null
  const updated = clash.hypotheses.map((h) => {
    const copy = { ...h }
    if (copy.id === hypothesisId) {
      copy.answer = answer
      matched = copy
    }
    return copy
  })
  if (!matched) throw new Error(`Hypothesis '${hypothesisId}' not found`)
  const target = matched as ClashHypothesis

  const entries = db
    .select()
    .from(userTitles)
    .where(and(eq(userTitles.user_id, userId), eq(userTitles.tmdb_id, title.tmdb_id)))
    .all()
  const primary =
    ['app', 'imdb', 'letterboxd']
      .map((src) => entries.find((e) => e.source === src && (e.rating !== null || e.reaction !== null)))
      .find(Boolean) ?? entries[0]
  let currentTags: string[] = primary ? [...primary.tags] : []

  let effect: string | null = null
  if (answer !== null) {
    if (target.kind === 'tag' && target.tag_id && target.tag_id in TAGS_BY_ID) {
      const tagId = target.tag_id
      const tagLabel = TAGS_BY_ID[tagId]!.label
      if (primary) {
        const nextTags = [...primary.tags]
        if (answer) {
          if (!nextTags.includes(tagId) && nextTags.length < MAX_TAGS) {
            nextTags.push(tagId)
            db.update(userTitles)
              .set({ tags: nextTags, updated_at: utcnowIso() })
              .where(eq(userTitles.id, primary.id))
              .run()
          }
          currentTags = nextTags
          effect = `Added tag: ${tagLabel}`
        } else {
          const filtered = nextTags.filter((id) => id !== tagId)
          if (filtered.length !== nextTags.length) {
            db.update(userTitles)
              .set({ tags: filtered, updated_at: utcnowIso() })
              .where(eq(userTitles.id, primary.id))
              .run()
          }
          currentTags = filtered
          effect = `Noted — didn't add ${tagLabel}`
        }
      } else {
        effect = answer ? `Noted: ${tagLabel}` : `Noted — not ${tagLabel}`
      }
    } else if (target.kind === 'outlier') {
      effect = answer
        ? 'Marked as outlier — down-weighted in your model'
        : 'Not an outlier — kept full taste weight'
    } else if (target.kind === 'feature' && target.feature_key) {
      const label =
        featureNames.get(target.feature_key) ?? target.feature_key.split(':').slice(1).join(':')
      effect = answer ? `Adjusted model weight for ${label}` : `Protected ${label} from blame`
    }
  }

  target.effect = effect
  db.update(opinionClashes)
    .set({ hypotheses: updated })
    .where(
      and(
        eq(opinionClashes.user_id, userId),
        eq(opinionClashes.media_type, title.media_type),
        eq(opinionClashes.tmdb_id, title.tmdb_id),
      ),
    )
    .run()

  return { clash_hypotheses: updated, effect, tags: currentTags }
}

export function clashModelSignals(db: EngineDb, userId: number): {
  dampenedOutliers: Set<number>
  featureAdjustments: Map<string, number>
  ratedTags: Map<number, string[]>
} {
  const entries = getEffectiveRatingEntries(db, userId)
  const ratingsById = new Map<number, number>()
  const ratedTags = new Map<number, string[]>()
  for (const row of entries) {
    if (row.rating !== null) ratingsById.set(row.tmdb_id, row.rating)
    if (row.tags.length > 0) ratedTags.set(row.tmdb_id, [...row.tags])
  }

  const clashes = db
    .select()
    .from(opinionClashes)
    .where(and(eq(opinionClashes.user_id, userId), isNotNull(opinionClashes.hypotheses)))
    .all()
  if (clashes.length === 0) {
    return { dampenedOutliers: new Set(), featureAdjustments: new Map(), ratedTags }
  }

  const titleIds = clashes.map((c) => c.tmdb_id)
  const titleMap = new Map(
    db
      .select()
      .from(titles)
      .where(inArray(titles.tmdb_id, titleIds))
      .all()
      .map((t) => [t.tmdb_id, t]),
  )

  const dampenedOutliers = new Set<number>()
  const featureAdjustments = new Map<string, number>()

  for (const clash of clashes) {
    const title = titleMap.get(clash.tmdb_id)
    const cons = title ? consensusFor(rowToTitleRecord(title)) : null
    const consRating = cons ? cons[0] : 6.5
    const userRating = ratingsById.get(clash.tmdb_id)
    const positive = userRating !== undefined ? userRating >= consRating : false
    for (const h of clash.hypotheses ?? []) {
      if (h.answer !== true) continue
      if (h.kind === 'outlier') {
        dampenedOutliers.add(clash.tmdb_id)
      } else if (h.kind === 'feature' && h.feature_key) {
        const delta = positive ? 0.05 : -0.05
        const next = Math.max(
          -0.12,
          Math.min(0.12, (featureAdjustments.get(h.feature_key) ?? 0) + delta),
        )
        featureAdjustments.set(h.feature_key, next)
      }
    }
  }

  return { dampenedOutliers, featureAdjustments, ratedTags }
}
