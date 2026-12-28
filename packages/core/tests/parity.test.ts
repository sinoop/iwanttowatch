import { describe, expect, it } from 'vitest'
import golden from './fixtures/golden.json'
import {
  ageForCertificate,
  allowedCertificates,
  aspectsFor,
  certificateRank,
  classifyAgainstTheGrain,
  classifyModelTier,
  cleanMediaTitleAndYear,
  evaluate,
  extractFeatures,
  fitModel,
  groupScore,
  limitForAge,
  moodsFor,
  normaliseTitle,
  optionsFor,
  parseClashResponse,
  parseExport,
  parseShare,
  parseWhyReply,
  percentiles,
  ratingLabel,
  ratingToReaction,
  score,
  scoreRated,
  scoreWithModel,
  titleSimilarity,
  type Label,
  type TitleRecord,
} from '../src'

const titlesById = new Map<number, TitleRecord>(
  (golden.titles as TitleRecord[]).map((t) => [t.tmdb_id, t]),
)
const labels = golden.labels as Label[]
const candidates = golden.candidates as number[]

describe('Python golden parity', () => {
  it('matches tags.options_for and tags.aspects_for identically', () => {
    const t1 = golden.titles[0] as TitleRecord
    const pos = optionsFor(t1, true).map((e) => [e.tag.id, e.group, e.fits])
    const neg = optionsFor(t1, false).map((e) => [e.tag.id, e.group, e.fits])
    const asp = aspectsFor(t1).map((e) => [e.aspect.id, e.group, e.fits])
    expect(pos).toEqual(golden.tags_positive_t1)
    expect(neg).toEqual(golden.tags_negative_t1)
    expect(asp).toEqual(golden.aspects_t1)
  })

  it('matches moods.moods_for identically', () => {
    for (const [idStr, expected] of Object.entries(golden.moods)) {
      const t = titlesById.get(Number(idStr))!
      expect(moodsFor(t)).toEqual(expected)
    }
  })

  it('matches per-country certificate rank, allowed lists, and age limits', () => {
    expect(certificateRank('IN', 'UA')).toBe(golden.certificates.IN_rank_UA)
    expect(allowedCertificates('IN', 'U/A 13+')).toEqual(golden.certificates.IN_allowed_13)
    const in10 = limitForAge('IN', 10)
    expect(in10 && [in10.maxCertificate, in10.allowed]).toEqual(golden.certificates.IN_limit_10)
    const us14 = limitForAge('US', 14)
    expect(us14 && [us14.maxCertificate, us14.allowed]).toEqual(golden.certificates.US_limit_14)
    expect(ageForCertificate('IN', 'U/A 16+')).toBe(golden.certificates.IN_age_UA16)
  })

  it('matches title normalisation, SequenceMatcher similarity, and media filename cleaning', () => {
    for (const [input, expected] of golden.matching.normalise as [string, string][]) {
      expect(normaliseTitle(input)).toBe(expected)
    }
    for (const [a, b, expected] of golden.matching.similarity as [string, string, number][]) {
      expect(titleSimilarity(a, { title: b, original_title: '' })).toBeCloseTo(expected, 10)
    }
    for (const [raw, expected] of golden.matching.clean_media as [string, [string, number | null]][]) {
      expect(cleanMediaTitleAndYear(raw)).toEqual(expected)
    }
  })

  it('matches IMDb, Letterboxd ZIP, and Netflix CSV export parsing', () => {
    const zipBytes = Uint8Array.from(Buffer.from(golden.imports.letterboxd_zip_b64, 'base64'))
    const lb = parseExport('export.zip', zipBytes)
    expect(lb.source).toBe('letterboxd')
    expect(lb.rows).toEqual(golden.imports.letterboxd_zip_rows)

    const nf = parseExport(
      'NetflixViewingHistory.csv',
      new TextEncoder().encode(golden.imports.netflix_csv),
    )
    expect(nf.source).toBe('netflix')
    expect(nf.rows).toEqual(golden.imports.netflix_rows)

    const im = parseExport('ratings.csv', new TextEncoder().encode(golden.imports.imdb_csv))
    expect(im.source).toBe('imdb')
    expect(im.rows).toEqual(golden.imports.imdb_rows)
  })

  it('matches Watch Together group_score and taste-card parseShare', () => {
    for (const [matches, expected] of golden.together.group_scores as [number[], number][]) {
      expect(groupScore(matches)).toBeCloseTo(expected, 10)
    }
    const parsed = parseShare({
      format: 'iwanttowatch-taste',
      version: 1,
      labels: [{ tmdb_id: 1, value: 1.5, weight: -0.2, explicit: true }],
      seen: [1, 2],
    })
    expect(parsed).toEqual({
      labels: [{ tmdb_id: 1, value: 1.0, weight: 0.0, explicit: true }],
      seen: [1, 2],
    })
  })

  it('matches recommender.percentiles within 1e-10', () => {
    const raw = Object.fromEntries(
      Object.entries(golden.raw_ratings).map(([k, v]) => [Number(k), v]),
    )
    const got = percentiles(raw)
    for (const [idStr, expected] of Object.entries(golden.percentiles)) {
      expect(got.get(Number(idStr))).toBeCloseTo(expected, 10)
    }
  })

  it('matches recommender.score (full CV + tags + adjustments + AI + era + remake) within 1e-6', () => {
    const got = score(titlesById, labels, candidates, {
      birthYear: 1992,
      ai: { 21: 0.9, 24: 0.4 },
      favoritePeople: [301],
      dampenedOutliers: [7],
      featureAdjustments: { 'genre:Thriller': 0.05, 'genre:Comedy': -0.05 },
      ratedTags: {
        1: ['great_acting', 'weak_story'],
        2: ['great_direction', 'unexpected_suspense'],
        11: ['too_slow', 'boring'],
      },
    })
    expect(got.map((s) => s.tmdb_id)).toEqual(golden.scored_full.map((s) => s.tmdb_id))
    for (let i = 0; i < got.length; i++) {
      expect(got[i]!.score).toBeCloseTo(golden.scored_full[i]!.score, 5)
      expect(got[i]!.reasons).toEqual(golden.scored_full[i]!.reasons)
    }

    // Verify cached FittedModel produces identical results to uncached score()
    const { titles, candidates: validCands, model } = fitModel(titlesById, labels, candidates, [7])
    const reused = scoreWithModel(titles, model, validCands, {
      birthYear: 1992,
      ai: { 21: 0.9, 24: 0.4 },
      favoritePeople: [301],
      featureAdjustments: { 'genre:Thriller': 0.05, 'genre:Comedy': -0.05 },
      ratedTags: {
        1: ['great_acting', 'weak_story'],
        2: ['great_direction', 'unexpected_suspense'],
        11: ['too_slow', 'boring'],
      },
    })
    expect(reused).toEqual(got)
  })

  it('matches recommender.score for child profiles, onlyCandidates, and cold start within 1e-6', () => {
    const childGot = score(titlesById, labels.slice(0, 8), candidates, {
      child: true,
      familyPicks: [22, 28],
    })
    expect(childGot.map((s) => s.tmdb_id)).toEqual(golden.scored_child.map((s) => s.tmdb_id))
    for (let i = 0; i < childGot.length; i++) {
      expect(childGot[i]!.score).toBeCloseTo(golden.scored_child[i]!.score, 5)
      expect(childGot[i]!.reasons).toEqual(golden.scored_child[i]!.reasons)
    }

    const singleGot = score(titlesById, labels, candidates, {
      birthYear: 1992,
      onlyCandidates: [25],
    })
    expect(singleGot).toHaveLength(1)
    expect(singleGot[0]!.tmdb_id).toBe(golden.scored_single[0]!.tmdb_id)
    expect(singleGot[0]!.score).toBeCloseTo(golden.scored_single[0]!.score, 5)

    const coldGot = score(titlesById, [], candidates)
    expect(coldGot.map((s) => s.tmdb_id)).toEqual(golden.scored_cold.map((s) => s.tmdb_id))
    for (let i = 0; i < coldGot.length; i++) {
      expect(coldGot[i]!.score).toBeCloseTo(golden.scored_cold[i]!.score, 6)
    }
  })

  it('matches recommender.score_rated and recommender.evaluate within 1e-5', () => {
    const rated = scoreRated(titlesById, labels, { birthYear: 1992, favoritePeople: [301] })
    for (const [idStr, expected] of Object.entries(golden.score_rated)) {
      expect(rated.get(Number(idStr))).toBeCloseTo(expected, 5)
    }

    const ev = evaluate(titlesById, labels, 0.2, 0)
    expect(ev.ratings).toBe(golden.evaluate.ratings)
    expect(ev.held_out).toBe(golden.evaluate.held_out)
    expect(ev.model_spearman).toBeCloseTo(golden.evaluate.model_spearman, 5)
    expect(ev.model_ndcg).toBeCloseTo(golden.evaluate.model_ndcg, 5)
    expect(ev.baseline_spearman).toBeCloseTo(golden.evaluate.baseline_spearman, 5)
    expect(ev.baseline_ndcg).toBeCloseTo(golden.evaluate.baseline_ndcg, 5)
  })

  it('matches taste rating_label, parse_why_reply, clash parser, and against-the-grain', () => {
    for (const [r, expected] of golden.taste.rating_labels as [number, number][]) {
      expect(ratingLabel(r)).toBeCloseTo(expected, 10)
    }
    expect(ratingToReaction(9.0)).toBe('loved')
    expect(ratingToReaction(7.5)).toBe('liked')
    expect(ratingToReaction(6.0)).toBe('okay')
    expect(ratingToReaction(4.0)).toBe('disliked')

    const parsedWhy = parseWhyReply(golden.taste.why_sample)
    expect([parsedWhy.fit, parsedWhy.themes, parsedWhy.family]).toEqual(golden.taste.why_parsed)

    const t1 = golden.titles[0] as TitleRecord
    const clash = parseClashResponse(
      '```json\n{"summary":"You loved it more than most.","hypotheses":[{"question":"Did the acting carry it?","kind":"tag","tag_id":"great_acting"},{"question":"Big Jeethu fan?","kind":"feature","feature_key":"director:102"},{"question":"Invalid director?","kind":"feature","feature_key":"director:999"},{"question":"Just a one-off mood?","kind":"outlier"}]}\n```',
      {
        existingTags: new Set(),
        validFeatures: extractFeatures(t1),
        positiveClash: true,
      },
    )
    expect(clash.summary).toBe('You loved it more than most.')
    expect(clash.hypotheses).toHaveLength(3)
    expect(clash.hypotheses[0]!.id).toBe('h1')
    expect(clash.hypotheses.map((h) => h.kind)).toEqual(['tag', 'feature', 'outlier'])

    const grain = classifyAgainstTheGrain(
      (golden.titles.slice(0, 6) as TitleRecord[]).map((title, idx) => ({
        title,
        rating: idx < 4 ? 9.5 : 3.0,
        reaction: idx < 4 ? 'loved' : 'disliked',
      })),
    )
    expect(grain.total_compared).toBe(6)
    expect(grain.archetype).toBeTruthy()
  })

  it('matches llm.classify_model_tier identically', () => {
    for (const [modelId, paramSize, expected] of golden.llm_tiers as [
      string,
      string | null,
      string,
    ][]) {
      expect(classifyModelTier(modelId, paramSize)).toBe(expected)
    }
  })
})
