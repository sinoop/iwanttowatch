/**
 * Taste scoring: predicting how much a user will like films they haven't seen.
 *
 * Faithful TypeScript port of server/src/iwanttowatch/recommender.py using pure
 * Float32Array / Float64Array math so it runs identically in Node and React Native.
 */

import { TAGS_BY_ID, TAG_CATEGORY, type Tag } from './tags'
import type { TitleRecord } from './types'

export const MAX_FEATURES = 2000
export const FEATURE_WEIGHTS: Readonly<Record<string, number>> = {
  genre: 1.0,
  keyword: 1.0,
  director: 1.5,
  writer: 1.0,
  cast: 1.0,
  language: 1.0,
  decade: 0.5,
}
export const NEIGHBOURS = 20
export const NEIGHBOUR_SHRINK = 1.0
export const RIDGE_ALPHA = 1.0
export const BASELINE_WEIGHT = 5.0
export const LANGUAGE_NORM_FILMS = 5
export const ERA_PENALTY = 0.15
export const ERA_PENALTY_YEARS = 20
export const REMAKE_PENALTY = 0.08
export const DIVERGENT_WEIGHT_BOOST = 1.25
export const OUTLIER_DAMPEN_WEIGHT = 0.4
export const TAG_FEATURE_BONUS = 0.04
export const ERA_WINDOW = 10
export const ERA_LIKED_HALF = 3
export const AI_WEIGHT = 0.25
export const FAVORITE_PERSON_BONUS = 0.05

export const FAMILY_KEYWORDS: ReadonlySet<string> = new Set([
  'friendship',
  'courage',
  'kindness',
  'compassion',
  'teamwork',
  'coming of age',
  'curiosity',
  'imagination',
  'perseverance',
  'animals',
  'animal friendship',
  'magic',
  'fairy tale',
  'heartwarming',
  'feel-good',
  'family',
  'family relationships',
  'parent child relationship',
  'sibling relationship',
])
export const FAMILY_GENRES: ReadonlySet<string> = new Set(['Family', 'Animation'])
export const FAMILY_KEYWORD_BONUS = 0.04
export const FAMILY_GENRE_BONUS = 0.03
export const FAMILY_TAG_BONUS = 0.06

export const FOLDS = 5
export const MIN_RATINGS_FOR_CV = 15
export const BLENDS: readonly [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0.5, 0.5, 0],
  [0.4, 0.4, 0.2],
  [0.3, 0.3, 0.4],
  [0.2, 0.2, 0.6],
]
export const COLD_START_BLEND: readonly [number, number, number] = [0.3, 0.3, 0.4]
export const MAX_REASONS = 2
export const DIVERSIFY_TOP = 200
export const DIVERSITY_LAMBDA = 0.8
export const PERSON_VERBS: Readonly<Record<string, string>> = {
  director: 'directed by',
  writer: 'written by',
  cast: 'starring',
}

export const TYPICAL_RATINGS: readonly [number, number][] = [
  [1, 0.01],
  [2, 0.01],
  [3, 0.02],
  [4, 0.04],
  [5, 0.07],
  [6, 0.13],
  [7, 0.22],
  [8, 0.25],
  [9, 0.15],
  [10, 0.1],
]
export const TYPICAL_WEIGHT = 20

export interface Label {
  readonly tmdb_id: number
  readonly value: number
  readonly weight: number
  readonly explicit: boolean
}

export interface Scored {
  readonly tmdb_id: number
  readonly score: number
  readonly reasons: string[]
}

export interface Evaluation {
  readonly ratings: number
  readonly held_out: number
  readonly model_spearman: number
  readonly model_ndcg: number
  readonly baseline_spearman: number
  readonly baseline_ndcg: number
}

export interface ScoreOptions {
  birthYear?: number | null
  ai?: ReadonlyMap<number, number> | Readonly<Record<number, number>>
  child?: boolean
  familyPicks?: ReadonlySet<number> | readonly number[]
  favoritePeople?: ReadonlySet<number> | readonly number[]
  onlyCandidates?: ReadonlySet<number> | readonly number[] | null
  dampenedOutliers?: ReadonlySet<number> | readonly number[]
  featureAdjustments?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  ratedTags?: ReadonlyMap<number, readonly string[]> | Readonly<Record<number, readonly string[]>>
}

/**
 * Python-compatible MT19937 Fisher-Yates shuffle (`random.Random(seed).shuffle(arr)`)
 * so 5-fold cross-validation splits and evaluate() holdouts match Python bit-for-bit.
 */
export function pythonShuffle<T>(items: T[], seed: number): T[] {
  const N = 624
  const M = 397
  const MATRIX_A = 0x9908b0df
  const UPPER_MASK = 0x80000000
  const LOWER_MASK = 0x7fffffff

  const mt = new Uint32Array(N)
  let mti = N + 1

  const initGenrand = (s: number) => {
    mt[0] = s >>> 0
    for (mti = 1; mti < N; mti++) {
      const prev = mt[mti - 1]! ^ (mt[mti - 1]! >>> 30)
      mt[mti] = (Math.imul(1812433253, prev) + mti) >>> 0
    }
  }

  // Matches CPython's init_by_array for non-negative integer seeds.
  const initByArray = (key: number[]) => {
    initGenrand(19650218)
    let i = 1
    let j = 0
    let k = N > key.length ? N : key.length
    for (; k > 0; k--) {
      const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30)
      mt[i] = ((mt[i]! ^ Math.imul(prev, 1664525)) + key[j]! + j) >>> 0
      i++
      j++
      if (i >= N) {
        mt[0] = mt[N - 1]!
        i = 1
      }
      if (j >= key.length) j = 0
    }
    for (k = N - 1; k > 0; k--) {
      const prev = mt[i - 1]! ^ (mt[i - 1]! >>> 30)
      mt[i] = ((mt[i]! ^ Math.imul(prev, 1566083941)) - i) >>> 0
      i++
      if (i >= N) {
        mt[0] = mt[N - 1]!
        i = 1
      }
    }
    mt[0] = 0x80000000
  }

  const key: number[] = []
  let s = Math.abs(Math.trunc(seed))
  if (s === 0) {
    key.push(0)
  } else {
    while (s > 0) {
      key.push(s % 0x100000000)
      s = Math.floor(s / 0x100000000)
    }
  }
  initByArray(key)

  const genrandInt32 = (): number => {
    let y: number
    if (mti >= N) {
      let kk = 0
      for (; kk < N - M; kk++) {
        y = (mt[kk]! & UPPER_MASK) | (mt[kk + 1]! & LOWER_MASK)
        mt[kk] = (mt[kk + M]! ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0)) >>> 0
      }
      for (; kk < N - 1; kk++) {
        y = (mt[kk]! & UPPER_MASK) | (mt[kk + 1]! & LOWER_MASK)
        mt[kk] = (mt[kk + (M - N)]! ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0)) >>> 0
      }
      y = (mt[N - 1]! & UPPER_MASK) | (mt[0]! & LOWER_MASK)
      mt[N - 1] = (mt[M - 1]! ^ (y >>> 1) ^ (y & 1 ? MATRIX_A : 0)) >>> 0
      mti = 0
    }
    y = mt[mti++]!
    y ^= y >>> 11
    y ^= (y << 7) & 0x9d2c5680
    y ^= (y << 15) & 0xefc60000
    y ^= y >>> 18
    return y >>> 0
  }

  const getrandbits = (k: number): number => {
    if (k === 0) return 0
    return genrandInt32() >>> (32 - k)
  }

  const randbelow = (n: number): number => {
    const k = 32 - Math.clz32(n)
    let r = getrandbits(k)
    while (r >= n) {
      r = getrandbits(k)
    }
    return r
  }

  for (let i = items.length - 1; i > 0; i--) {
    const j = randbelow(i + 1)
    const tmp = items[i]!
    items[i] = items[j]!
    items[j] = tmp
  }
  return items
}

export function percentileOf(ratings: readonly number[], rating: number): number {
  let own = 0
  for (const v of ratings) {
    if (v < rating) own += 1
    else if (v === rating) own += 0.5
  }
  let typical = 0
  for (const [v, w] of TYPICAL_RATINGS) {
    if (v < rating) typical += w
    else if (v === rating) typical += w / 2
  }
  return (own + TYPICAL_WEIGHT * typical) / (ratings.length + TYPICAL_WEIGHT)
}

export function percentiles(ratings: ReadonlyMap<number, number> | Readonly<Record<number, number>>): Map<number, number> {
  const entries: [number, number][] =
    ratings instanceof Map
      ? [...ratings.entries()]
      : Object.entries(ratings).map(([k, v]) => [Number(k), v])
  const values = entries.map(([, v]) => v)
  const out = new Map<number, number>()
  for (const [id, r] of entries) {
    out.set(id, percentileOf(values, r))
  }
  return out
}

export function extractFeatures(title: TitleRecord): Map<string, string> {
  const found = new Map<string, string>()
  for (const g of title.genres) found.set(`genre:${g}`, g)
  for (const k of title.keywords.slice(0, 25)) found.set(`keyword:${k}`, k)
  for (const p of title.directors.slice(0, 2)) found.set(`director:${p.id}`, p.name)
  for (const p of title.writers.slice(0, 3)) found.set(`writer:${p.id}`, p.name)
  for (const p of title.cast.slice(0, 5)) found.set(`cast:${p.id}`, p.name)
  found.set(`language:${title.original_language}`, title.original_language)
  if (title.year) {
    const decade = Math.floor(title.year / 10) * 10
    found.set(`decade:${decade}`, `${decade}s`)
  }
  return found
}

export class Vectors {
  readonly index: Map<string, number>
  readonly vocab: string[]
  readonly names: Map<string, string>
  readonly rows: Map<number, number>
  readonly nRows: number
  readonly nCols: number
  readonly matrix: Float32Array

  constructor(titles: readonly TitleRecord[]) {
    const found = titles.map((t) => extractFeatures(t))
    const counts = new Map<string, number>()
    for (const f of found) {
      for (const key of f.keys()) {
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    // Stable descending sort by frequency, breaking ties by insertion order (matches Counter.most_common).
    const vocab = [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_FEATURES)
      .map(([key]) => key)

    this.vocab = vocab
    this.index = new Map(vocab.map((key, i) => [key, i]))
    this.names = new Map()
    for (const f of found) {
      for (const [key, name] of f.entries()) {
        if (this.index.has(key)) this.names.set(key, name)
      }
    }
    this.rows = new Map(titles.map((t, row) => [t.tmdb_id, row]))
    this.nRows = titles.length
    this.nCols = vocab.length

    const weights = new Float32Array(this.nCols)
    for (let c = 0; c < this.nCols; c++) {
      const key = vocab[c]!
      const kind = key.split(':', 1)[0]!
      const idf = Math.log((this.nRows + 1) / (counts.get(key)! + 1)) + 1
      weights[c] = Math.fround(idf * (FEATURE_WEIGHTS[kind] ?? 1.0))
    }

    const matrix = new Float32Array(this.nRows * this.nCols)
    for (let row = 0; row < this.nRows; row++) {
      const offset = row * this.nCols
      let normSq = 0
      for (const key of found[row]!.keys()) {
        const col = this.index.get(key)
        if (col !== undefined) {
          const val = weights[col]!
          matrix[offset + col] = val
          normSq = Math.fround(normSq + Math.fround(val * val))
        }
      }
      const norm = Math.fround(Math.sqrt(normSq))
      if (norm > 0) {
        for (let col = 0; col < this.nCols; col++) {
          const v = matrix[offset + col]!
          if (v !== 0) matrix[offset + col] = Math.fround(v / norm)
        }
      }
    }
    this.matrix = matrix
  }
}

function votesFor(title: TitleRecord): [number, number] | null {
  if (title.imdb_votes && title.imdb_rating != null) {
    return [title.imdb_rating, title.imdb_votes]
  }
  if (title.vote_count && title.vote_average != null) {
    return [title.vote_average, title.vote_count]
  }
  return null
}

function medianNumber(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

function voteNorms(votes: readonly [number, number][]): [number, number] {
  if (votes.length === 0) return [6.0, 1.0]
  let sumAvg = 0
  const counts: number[] = []
  for (const [avg, count] of votes) {
    sumAvg += avg
    counts.push(count)
  }
  return [sumAvg / votes.length, medianNumber(counts)]
}

export function ranks(values: Float64Array): Float64Array {
  const n = values.length
  const order = Array.from({ length: n }, (_, i) => i)
  order.sort((a, b) => values[a]! - values[b]!)
  const out = new Float64Array(n)
  let i = 0
  while (i < n) {
    let j = i + 1
    while (j < n && values[order[j]!] === values[order[i]!]) j++
    const avgRank = (i + (j - 1)) / 2
    for (let k = i; k < j; k++) {
      out[order[k]!] = avgRank
    }
    i = j
  }
  return out
}

export function qualityPrior(titles: readonly TitleRecord[]): Float64Array {
  const byLanguage = new Map<string, TitleRecord[]>()
  const known = new Map<string, [number, number]>()
  for (const t of titles) {
    const mt = t.media_type ?? 'movie'
    const langKey = `${mt}:${t.original_language}`
    const grp = byLanguage.get(langKey)
    if (grp) grp.push(t)
    else byLanguage.set(langKey, [t])
    const v = votesFor(t)
    if (v) known.set(`${mt}:${t.tmdb_id}`, v)
  }
  const [overallMean, overallVotes] = voteNorms([...known.values()])
  const averages = new Map<string, number>()
  for (const group of byLanguage.values()) {
    const voted: [number, number][] = []
    for (const t of group) {
      const v = known.get(`${t.media_type ?? 'movie'}:${t.tmdb_id}`)
      if (v) voted.push(v)
    }
    const own = voted.length / (voted.length + LANGUAGE_NORM_FILMS)
    const [langMean, langVotes] = voteNorms(voted)
    const meanVote = own * langMean + (1 - own) * overallMean
    const priorVotes = Math.exp(own * Math.log(langVotes) + (1 - own) * Math.log(overallVotes))
    for (const t of group) {
      const k = `${t.media_type ?? 'movie'}:${t.tmdb_id}`
      const [average, votes] = known.get(k) ?? [0.0, 0]
      const denom = votes + priorVotes || 1
      averages.set(k, (votes * average + priorVotes * meanVote) / denom)
    }
  }
  const values = new Float64Array(titles.length)
  for (let i = 0; i < titles.length; i++) {
    const t = titles[i]!
    values[i] = averages.get(`${t.media_type ?? 'movie'}:${t.tmdb_id}`)!
  }
  const r = ranks(values)
  const out = new Float64Array(titles.length)
  for (let i = 0; i < titles.length; i++) {
    out[i] = (r[i]! + 0.5) / titles.length
  }
  return out
}

/** Solve Ax = b via Gaussian elimination with partial pivoting (handles non-symmetric A). */
function solveLinearSystem(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const mat = new Float64Array(A)
  const rhs = new Float64Array(b)
  for (let col = 0; col < n; col++) {
    let pivotRow = col
    let maxAbs = Math.abs(mat[col * n + col]!)
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(mat[row * n + col]!)
      if (val > maxAbs) {
        maxAbs = val
        pivotRow = row
      }
    }
    if (pivotRow !== col) {
      for (let k = col; k < n; k++) {
        const tmp = mat[col * n + k]!
        mat[col * n + k] = mat[pivotRow * n + k]!
        mat[pivotRow * n + k] = tmp
      }
      const tmpRhs = rhs[col]!
      rhs[col] = rhs[pivotRow]!
      rhs[pivotRow] = tmpRhs
    }
    const pivot = mat[col * n + col]!
    if (pivot === 0) continue
    for (let row = col + 1; row < n; row++) {
      const factor = mat[row * n + col]! / pivot
      if (factor === 0) continue
      for (let k = col + 1; k < n; k++) {
        mat[row * n + k] = mat[row * n + k]! - factor * mat[col * n + k]!
      }
      rhs[row] = rhs[row]! - factor * rhs[col]!
    }
  }
  const x = new Float64Array(n)
  for (let row = n - 1; row >= 0; row--) {
    let sum = rhs[row]!
    for (let k = row + 1; k < n; k++) {
      sum -= mat[row * n + k]! * x[k]!
    }
    const diag = mat[row * n + row]!
    x[row] = diag !== 0 ? sum / diag : 0
  }
  return x
}

interface Prediction {
  neighbours: Float64Array
  ridge: Float64Array
  nearest: Int32Array // shape: nTargets * k
  k: number
  similarity: Float64Array // shape: nTargets * nTrain
  coef: Float64Array // shape: nCols
}

function fitRidgeAndMean(
  vectors: Vectors,
  train: readonly Label[],
): { mean: number; coef: Float64Array; trainRows: Int32Array; y: Float64Array; w: Float64Array } {
  const nTrain = train.length
  const d = vectors.nCols
  const trainRows = new Int32Array(nTrain)
  const y = new Float64Array(nTrain)
  const w = new Float64Array(nTrain)
  let wy = 0
  let wSum = 0
  for (let i = 0; i < nTrain; i++) {
    const lbl = train[i]!
    trainRows[i] = vectors.rows.get(lbl.tmdb_id)!
    y[i] = lbl.value
    w[i] = lbl.weight
    wy += lbl.weight * lbl.value
    wSum += lbl.weight
  }
  const mean = (wy + BASELINE_WEIGHT * 0.5) / (wSum + BASELINE_WEIGHT)
  const centred = new Float64Array(nTrain)
  for (let i = 0; i < nTrain; i++) centred[i] = y[i]! - mean

  const coef = new Float64Array(d)
  if (d === 0 || nTrain === 0) {
    return { mean, coef, trainRows, y, w }
  }

  const m = vectors.matrix
  if (nTrain < d) {
    // Dual form: gram[i, j] = (x_i . x_j) * w_i + alpha * delta_ij
    const gram = new Float64Array(nTrain * nTrain)
    for (let i = 0; i < nTrain; i++) {
      const offI = trainRows[i]! * d
      const wi = w[i]!
      for (let j = i; j < nTrain; j++) {
        const offJ = trainRows[j]! * d
        let dot = 0
        for (let c = 0; c < d; c++) dot += m[offI + c]! * m[offJ + c]!
        gram[i * nTrain + j] = dot * wi + (i === j ? RIDGE_ALPHA : 0)
        if (i !== j) gram[j * nTrain + i] = dot * w[j]!
      }
    }
    const rhs = new Float64Array(nTrain)
    for (let i = 0; i < nTrain; i++) rhs[i] = w[i]! * centred[i]!
    const dual = solveLinearSystem(gram, rhs, nTrain)
    for (let i = 0; i < nTrain; i++) {
      const offI = trainRows[i]! * d
      const alphaI = dual[i]!
      for (let c = 0; c < d; c++) {
        const v = m[offI + c]!
        if (v !== 0) coef[c] = coef[c]! + v * alphaI
      }
    }
  } else {
    // Primal form: (X^T W X + alpha I) coef = X^T W centred
    const system = new Float64Array(d * d)
    const rhs = new Float64Array(d)
    for (let c = 0; c < d; c++) system[c * d + c] = RIDGE_ALPHA
    for (let i = 0; i < nTrain; i++) {
      const offI = trainRows[i]! * d
      const wi = w[i]!
      const wc = wi * centred[i]!
      // Collect non-zero columns in row i for huge speedup on sparse TF-IDF vectors.
      const nzCols: number[] = []
      for (let c = 0; c < d; c++) {
        if (m[offI + c]! !== 0) nzCols.push(c)
      }
      for (let a = 0; a < nzCols.length; a++) {
        const ca = nzCols[a]!
        const va = m[offI + ca]!
        rhs[ca] = rhs[ca]! + va * wc
        const wva = wi * va
        for (let b = a; b < nzCols.length; b++) {
          const cb = nzCols[b]!
          const add = wva * m[offI + cb]!
          system[ca * d + cb] = system[ca * d + cb]! + add
          if (ca !== cb) system[cb * d + ca] = system[cb * d + ca]! + add
        }
      }
    }
    const solved = solveLinearSystem(system, rhs, d)
    coef.set(solved)
  }

  return { mean, coef, trainRows, y, w }
}

function predictFromFit(
  vectors: Vectors,
  fit: { mean: number; coef: Float64Array; trainRows: Int32Array; y: Float64Array; w: Float64Array },
  targets: readonly number[],
): Prediction {
  const nTargets = targets.length
  const nTrain = fit.trainRows.length
  const d = vectors.nCols
  const k = Math.min(NEIGHBOURS, nTrain)
  const m = vectors.matrix

  const similarity = new Float64Array(nTargets * nTrain)
  const neighbours = new Float64Array(nTargets)
  const ridge = new Float64Array(nTargets)
  const nearest = new Int32Array(nTargets * k)

  // Precompute non-zero column indices for training rows for fast dot products.
  const trainNz: number[][] = Array.from({ length: nTrain }, (_, i) => {
    const off = fit.trainRows[i]! * d
    const cols: number[] = []
    for (let c = 0; c < d; c++) if (m[off + c]! !== 0) cols.push(c)
    return cols
  })

  const idxBuf = Array.from({ length: nTrain }, (_, i) => i)

  for (let t = 0; t < nTargets; t++) {
    const tRow = vectors.rows.get(targets[t]!)!
    const tOff = tRow * d
    let ridgeDot = 0
    for (let c = 0; c < d; c++) {
      const v = m[tOff + c]!
      if (v !== 0) ridgeDot += v * fit.coef[c]!
    }
    ridge[t] = fit.mean + ridgeDot

    const simOff = t * nTrain
    for (let i = 0; i < nTrain; i++) {
      const iOff = fit.trainRows[i]! * d
      const cols = trainNz[i]!
      let dot = 0
      for (let p = 0; p < cols.length; p++) {
        const c = cols[p]!
        dot += m[tOff + c]! * m[iOff + c]!
      }
      similarity[simOff + i] = dot
    }

    idxBuf.sort((a, b) => similarity[simOff + b]! - similarity[simOff + a]!)
    let weightedSum = 0
    let strengthSum = 0
    const nearOff = t * k
    for (let j = 0; j < k; j++) {
      const idx = idxBuf[j]!
      nearest[nearOff + j] = idx
      const sim = Math.max(0, similarity[simOff + idx]!)
      const s = sim * fit.w[idx]!
      weightedSum += s * fit.y[idx]!
      strengthSum += s
    }
    neighbours[t] = (weightedSum + NEIGHBOUR_SHRINK * fit.mean) / (strengthSum + NEIGHBOUR_SHRINK)
  }

  return { neighbours, ridge, nearest, k, similarity, coef: fit.coef }
}

function predict(
  vectors: Vectors,
  train: readonly Label[],
  targets: readonly number[],
): Prediction {
  const fit = fitRidgeAndMean(vectors, train)
  return predictFromFit(vectors, fit, targets)
}

function linearFit(x: Float64Array, y: Float64Array): [number, number] {
  const n = x.length
  if (n === 0) return [1.0, 0.0]
  let meanX = 0
  let meanY = 0
  for (let i = 0; i < n; i++) {
    meanX += x[i]!
    meanY += y[i]!
  }
  meanX /= n
  meanY /= n
  let varX = 0
  let covXY = 0
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - meanX
    varX += dx * dx
    covXY += dx * (y[i]! - meanY)
  }
  if (varX <= 0) return [1.0, 0.0]
  const slope = covXY / varX
  const intercept = meanY - slope * meanX
  return [slope, intercept]
}

function chooseBlend(
  vectors: Vectors,
  labels: readonly Label[],
  quality: Float64Array,
): { blend: readonly [number, number, number]; intercept: number; slope: number } {
  const explicit = labels.filter((label) => label.explicit)
  if (explicit.length < MIN_RATINGS_FOR_CV) {
    return { blend: COLD_START_BLEND, intercept: 0.0, slope: 1.0 }
  }
  const order = pythonShuffle([...explicit], 0)
  const compN: number[] = []
  const compR: number[] = []
  const compQ: number[] = []
  const actual: number[] = []

  for (let fold = 0; fold < FOLDS; fold++) {
    const heldOut: Label[] = []
    for (let i = fold; i < order.length; i += FOLDS) heldOut.push(order[i]!)
    const heldIds = new Set(heldOut.map((l) => l.tmdb_id))
    const train = labels.filter((l) => !heldIds.has(l.tmdb_id))
    const targets = heldOut.map((l) => l.tmdb_id)
    const p = predict(vectors, train, targets)
    for (let i = 0; i < targets.length; i++) {
      compN.push(p.neighbours[i]!)
      compR.push(p.ridge[i]!)
      compQ.push(quality[vectors.rows.get(targets[i]!)!]!)
      actual.push(heldOut[i]!.value)
    }
  }

  const truth = Float64Array.from(actual)
  let bestBlend: readonly [number, number, number] = BLENDS[0]!
  let bestSpearman = Number.NEGATIVE_INFINITY
  const predBuf = new Float64Array(actual.length)

  for (const b of BLENDS) {
    for (let i = 0; i < actual.length; i++) {
      predBuf[i] = b[0] * compN[i]! + b[1] * compR[i]! + b[2] * compQ[i]!
    }
    const sp = spearman(predBuf, truth)
    if (sp > bestSpearman) {
      bestSpearman = sp
      bestBlend = b
    }
  }

  for (let i = 0; i < actual.length; i++) {
    predBuf[i] = bestBlend[0] * compN[i]! + bestBlend[1] * compR[i]! + bestBlend[2] * compQ[i]!
  }
  const [slope, intercept] = linearFit(predBuf, truth)
  if (slope <= 0) {
    return { blend: bestBlend, intercept: 0.0, slope: 1.0 }
  }
  return { blend: bestBlend, intercept, slope }
}

function toSet<T>(input?: ReadonlySet<T> | readonly T[] | null): Set<T> {
  if (!input) return new Set()
  return input instanceof Set ? new Set(input) : new Set(input)
}

function toNumberMap(
  input?: ReadonlyMap<number, number> | Readonly<Record<number, number>>,
): Map<number, number> {
  if (!input) return new Map()
  if (input instanceof Map) return new Map(input)
  return new Map(Object.entries(input).map(([k, v]) => [Number(k), v]))
}

function toStringNumberMap(
  input?: ReadonlyMap<string, number> | Readonly<Record<string, number>>,
): Map<string, number> {
  if (!input) return new Map()
  if (input instanceof Map) return new Map(input)
  return new Map(Object.entries(input))
}

function toRatedTagsMap(
  input?: ReadonlyMap<number, readonly string[]> | Readonly<Record<number, readonly string[]>>,
): Map<number, readonly string[]> {
  if (!input) return new Map()
  if (input instanceof Map) return new Map(input)
  return new Map(Object.entries(input).map(([k, v]) => [Number(k), v]))
}

function favoritePersonBonus(
  titles: ReadonlyMap<number, TitleRecord>,
  candidates: readonly number[],
  favSet: ReadonlySet<number>,
): Float64Array {
  const out = new Float64Array(candidates.length)
  if (favSet.size === 0) return out
  for (let n = 0; n < candidates.length; n++) {
    const t = titles.get(candidates[n]!)
    if (!t) continue
    let matched = false
    for (const p of t.directors) {
      if (favSet.has(p.id)) {
        matched = true
        break
      }
    }
    if (!matched) {
      for (const p of t.cast.slice(0, 5)) {
        if (favSet.has(p.id)) {
          matched = true
          break
        }
      }
    }
    if (matched) out[n] = FAVORITE_PERSON_BONUS
  }
  return out
}

function familyBonus(
  titles: ReadonlyMap<number, TitleRecord>,
  candidates: readonly number[],
  familyPicks: ReadonlySet<number>,
): Float64Array {
  const out = new Float64Array(candidates.length)
  for (let n = 0; n < candidates.length; n++) {
    const id = candidates[n]!
    const t = titles.get(id)!
    let kwMatches = 0
    for (const k of t.keywords) {
      if (FAMILY_KEYWORDS.has(k.toLowerCase())) kwMatches++
    }
    const hasGenre = t.genres.some((g) => FAMILY_GENRES.has(g))
    const tagged = familyPicks.has(id)
    out[n] =
      Math.min(kwMatches, 2) * FAMILY_KEYWORD_BONUS +
      (hasGenre ? FAMILY_GENRE_BONUS : 0.0) +
      (tagged ? FAMILY_TAG_BONUS : 0.0)
  }
  return out
}

function familyReasons(
  titles: ReadonlyMap<number, TitleRecord>,
  candidates: readonly number[],
  familyPicks: ReadonlySet<number>,
): string[][] {
  return candidates.map((id) => {
    const reasons: string[] = []
    if (familyPicks.has(id)) reasons.push('Tagged Great with family')
    const matched = titles
      .get(id)!
      .keywords.filter((k) => FAMILY_KEYWORDS.has(k.toLowerCase()))
      .slice(0, 2)
    if (matched.length > 0) reasons.push(`Themes of ${matched.join(' and ')}`)
    return reasons
  })
}

function eraPenalty(
  titles: ReadonlyMap<number, TitleRecord>,
  labels: readonly Label[],
  candidates: readonly number[],
  birthYear: number | null | undefined,
): Float64Array {
  const out = new Float64Array(candidates.length)
  if (birthYear == null) return out
  const likedYears: number[] = []
  for (const label of labels) {
    if (!label.explicit || label.value < 0.6) continue
    const y = titles.get(label.tmdb_id)?.year
    if (y != null && y < birthYear) likedYears.push(y)
  }
  for (let n = 0; n < candidates.length; n++) {
    const year = titles.get(candidates[n]!)?.year
    if (year == null || year >= birthYear) continue
    let nearby = 0
    for (const ly of likedYears) {
      if (Math.abs(ly - year) <= ERA_WINDOW) nearby++
    }
    const age = Math.min(1.0, (birthYear - year) / ERA_PENALTY_YEARS)
    out[n] = (ERA_PENALTY * age * ERA_LIKED_HALF) / (ERA_LIKED_HALF + nearby)
  }
  return out
}

function weightDivergentLabels(
  vectors: Vectors,
  labels: readonly Label[],
  quality: Float64Array,
  dampenedOutliers: ReadonlySet<number>,
): Label[] {
  return labels.map((label) => {
    if (label.explicit && dampenedOutliers.has(label.tmdb_id)) {
      return {
        tmdb_id: label.tmdb_id,
        value: label.value,
        weight: label.weight * OUTLIER_DAMPEN_WEIGHT,
        explicit: label.explicit,
      }
    }
    const row = vectors.rows.get(label.tmdb_id)
    if (label.explicit && row !== undefined) {
      const q = quality[row]!
      if (Math.abs(label.value - q) >= 0.25) {
        return {
          tmdb_id: label.tmdb_id,
          value: label.value,
          weight: label.weight * DIVERGENT_WEIGHT_BOOST,
          explicit: label.explicit,
        }
      }
    }
    return label
  })
}

function featureAdjustmentBonus(
  vectors: Vectors,
  candidates: readonly number[],
  adjustments: ReadonlyMap<string, number>,
): Float64Array {
  const out = new Float64Array(candidates.length)
  if (adjustments.size === 0 || vectors.nCols === 0) return out
  const weights = new Float64Array(vectors.nCols)
  let any = false
  for (const [key, delta] of adjustments.entries()) {
    const col = vectors.index.get(key)
    if (col !== undefined && delta !== 0) {
      weights[col] = delta
      any = true
    }
  }
  if (!any) return out
  const d = vectors.nCols
  for (let n = 0; n < candidates.length; n++) {
    const off = vectors.rows.get(candidates[n]!)! * d
    let sum = 0
    for (let c = 0; c < d; c++) {
      if (vectors.matrix[off + c]! > 0) sum += weights[c]!
    }
    out[n] = Math.max(-0.12, Math.min(0.12, sum))
  }
  return out
}

function tagRoutedVector(vectors: Vectors, filmVec: Float64Array, tag: Tag): Float64Array {
  const d = vectors.nCols
  const activeCols: number[] = []
  for (let c = 0; c < d; c++) {
    if (filmVec[c]! > 0) activeCols.push(c)
  }
  if (activeCols.length === 0) return new Float64Array(d)

  const cat = TAG_CATEGORY[tag.id]
  const tagGenres = new Set([...tag.genres].map((g) => `genre:${g}`))
  const tagKeywords = tag.keywords
  const matchesMeta = (key: string): boolean => {
    if (tagGenres.has(key)) return true
    return key.startsWith('keyword:') && tagKeywords.has(key.slice(8).toLowerCase())
  }

  let routed: number[] = []
  if (cat === 'performances') {
    routed = activeCols.filter((c) => {
      const k = vectors.vocab[c]!
      return k.startsWith('cast:') || matchesMeta(k)
    })
  } else if (cat === 'story') {
    const writers = activeCols.filter((c) => vectors.vocab[c]!.startsWith('writer:'))
    const people =
      writers.length > 0
        ? writers
        : activeCols.filter((c) => vectors.vocab[c]!.startsWith('director:'))
    const meta = activeCols.filter((c) => matchesMeta(vectors.vocab[c]!))
    routed = [...people, ...meta]
  } else if (cat === 'craft') {
    routed = activeCols.filter((c) => {
      const k = vectors.vocab[c]!
      return k.startsWith('director:') || matchesMeta(k)
    })
  } else if (cat === 'feel') {
    routed = activeCols.filter((c) => matchesMeta(vectors.vocab[c]!))
    if (routed.length === 0) {
      routed = activeCols.filter((c) => {
        const k = vectors.vocab[c]!
        return k.startsWith('genre:') || k.startsWith('keyword:')
      })
    }
  }

  if (routed.length > 0) {
    const out = new Float64Array(d)
    for (const c of routed) out[c] = filmVec[c]!
    return out
  }
  return new Float64Array(filmVec)
}

function l2Norm(vec: Float64Array): number {
  let sum = 0
  for (let i = 0; i < vec.length; i++) sum += vec[i]! * vec[i]!
  return Math.sqrt(sum)
}

function tagFeatureBonus(
  vectors: Vectors,
  labels: readonly Label[],
  candidates: readonly number[],
  ratedTags: ReadonlyMap<number, readonly string[]>,
): Float64Array {
  const out = new Float64Array(candidates.length)
  if (ratedTags.size === 0 || vectors.nCols === 0) return out
  const d = vectors.nCols
  const profile = new Float64Array(d)
  const filmVec = new Float64Array(d)
  let used = 0

  for (const label of labels) {
    const tags = ratedTags.get(label.tmdb_id)
    const row = vectors.rows.get(label.tmdb_id)
    if (!tags || tags.length === 0 || row === undefined) continue
    const off = row * d
    for (let c = 0; c < d; c++) filmVec[c] = vectors.matrix[off + c]!
    for (const tagId of tags) {
      const tag = TAGS_BY_ID[tagId]
      if (!tag) continue
      const routed = tagRoutedVector(vectors, filmVec, tag)
      const routedNorm = l2Norm(routed)
      if (routedNorm === 0) continue
      const sign = tag.positive ? 1.0 : -1.0
      for (let c = 0; c < d; c++) {
        if (routed[c]! !== 0) profile[c] = profile[c]! + sign * (routed[c]! / routedNorm)
      }
      used++
    }
  }

  const norm = l2Norm(profile)
  if (used < 2 || norm === 0) return out
  for (let c = 0; c < d; c++) profile[c] = profile[c]! / norm

  for (let n = 0; n < candidates.length; n++) {
    const off = vectors.rows.get(candidates[n]!)! * d
    let sim = 0
    for (let c = 0; c < d; c++) sim += vectors.matrix[off + c]! * profile[c]!
    out[n] = Math.max(-0.06, Math.min(0.06, sim * TAG_FEATURE_BONUS))
  }
  return out
}

function remakePenalty(
  titles: ReadonlyMap<number, TitleRecord>,
  labels: readonly Label[],
  candidates: readonly number[],
): Float64Array {
  const seenTitles = new Map<string, number | null>()
  const remakeScores: number[] = []
  for (const label of labels) {
    const t = titles.get(label.tmdb_id)
    if (!t) continue
    for (const name of [t.title, t.original_title]) {
      const norm = name ? name.toLowerCase().split(/\s+/).filter(Boolean).join(' ') : ''
      if (norm) seenTitles.set(norm, t.year)
    }
    if (label.explicit && t.keywords.some((k) => k.toLowerCase() === 'remake')) {
      remakeScores.push(label.value)
    }
  }
  const out = new Float64Array(candidates.length)
  if (remakeScores.length > 0) {
    const avg = remakeScores.reduce((a, b) => a + b, 0) / remakeScores.length
    if (avg >= 0.75) return out
  }
  for (let n = 0; n < candidates.length; n++) {
    const t = titles.get(candidates[n]!)!
    for (const name of [t.title, t.original_title]) {
      const norm = name ? name.toLowerCase().split(/\s+/).filter(Boolean).join(' ') : ''
      if (norm && seenTitles.has(norm)) {
        const seenYear = seenTitles.get(norm)
        if (seenYear == null || t.year == null || t.year !== seenYear) {
          out[n] = REMAKE_PENALTY
          break
        }
      }
    }
  }
  return out
}

function buildReasons(
  vectors: Vectors,
  labels: readonly Label[],
  titles: ReadonlyMap<number, TitleRecord>,
  candidates: readonly number[],
  p: Prediction,
  favSet: ReadonlySet<number>,
): string[][] {
  const d = vectors.nCols
  const likedCountByCol = new Int32Array(d)
  for (const label of labels) {
    if (!label.explicit || label.value < 0.6) continue
    const off = vectors.rows.get(label.tmdb_id)! * d
    for (let c = 0; c < d; c++) {
      if (vectors.matrix[off + c]! > 0) likedCountByCol[c] = likedCountByCol[c]! + 1
    }
  }

  const favouritePeople: string[] = []
  for (const [key, col] of vectors.index.entries()) {
    const [kind, idStr] = key.split(':')
    if (!kind || !(kind in PERSON_VERBS)) continue
    const pid = idStr && /^\d+$/.test(idStr) ? Number.parseInt(idStr, 10) : null
    if ((pid !== null && favSet.has(pid)) || likedCountByCol[col]! >= 2) {
      favouritePeople.push(key)
    }
  }

  const out: string[][] = []
  const nTrain = labels.length
  for (let n = 0; n < candidates.length; n++) {
    const tmdbId = candidates[n]!
    const off = vectors.rows.get(tmdbId)! * d
    const reasons: string[] = []

    const people: [number, string][] = []
    for (const key of favouritePeople) {
      const col = vectors.index.get(key)!
      const xVal = vectors.matrix[off + col]!
      if (xVal <= 0) continue
      const idStr = key.split(':')[1]
      const pid = idStr && /^\d+$/.test(idStr) ? Number.parseInt(idStr, 10) : null
      const contrib = xVal * p.coef[col]! + (pid !== null && favSet.has(pid) ? 10.0 : 0.0)
      people.push([contrib, key])
    }
    people.sort((a, b) => (b[0] !== a[0] ? b[0] - a[0] : b[1].localeCompare(a[1])))
    if (people.length > 0) {
      const [contrib, key] = people[0]!
      const [kind, idStr] = key.split(':')
      const isExplicit = Boolean(idStr && /^\d+$/.test(idStr) && favSet.has(Number.parseInt(idStr, 10)))
      const verb = PERSON_VERBS[kind!]!
      const personName = vectors.names.get(key)!
      if (isExplicit) {
        reasons.push(`${verb[0]!.toUpperCase()}${verb.slice(1)} your favourite ${personName}`)
      } else if (contrib > 0) {
        reasons.push(`You like films ${verb} ${personName}`)
      }
    }

    const close: [number, number][] = []
    const nearOff = n * p.k
    const simOff = n * nTrain
    for (let j = 0; j < p.k; j++) {
      const idx = p.nearest[nearOff + j]!
      const lbl = labels[idx]!
      const sim = p.similarity[simOff + idx]!
      if (lbl.explicit && lbl.value >= 0.75 && sim > 0.15) {
        close.push([sim, lbl.tmdb_id])
      }
    }
    close.sort((a, b) => (b[0] !== a[0] ? b[0] - a[0] : b[1] - a[1]))
    const names = close.slice(0, 2).map(([, id]) => titles.get(id)!.title)
    if (names.length > 0) {
      reasons.push(`Like ${names.join(' and ')}, which you rated highly`)
    }
    out.push(reasons.slice(0, MAX_REASONS))
  }
  return out
}

function diversify(
  vectors: Vectors,
  candidates: readonly number[],
  scores: Float64Array,
): number[] {
  const order = Array.from({ length: candidates.length }, (_, i) => i)
  order.sort((a, b) => scores[b]! - scores[a]!)
  const top = order.slice(0, DIVERSIFY_TOP)
  const d = vectors.nCols
  const topRows = top.map((i) => vectors.rows.get(candidates[i]!)!)
  const closest = new Float64Array(top.length)
  const remaining = Array.from({ length: top.length }, (_, i) => i)
  const picked: number[] = []

  while (remaining.length > 0) {
    let bestPos = 0
    let bestVal = Number.NEGATIVE_INFINITY
    for (let r = 0; r < remaining.length; r++) {
      const i = remaining[r]!
      const val = DIVERSITY_LAMBDA * scores[top[i]!]! - (1 - DIVERSITY_LAMBDA) * closest[i]!
      if (val > bestVal) {
        bestVal = val
        bestPos = r
      }
    }
    const best = remaining.splice(bestPos, 1)[0]!
    picked.push(top[best]!)
    const bestOff = topRows[best]! * d
    for (let i = 0; i < top.length; i++) {
      const iOff = topRows[i]! * d
      let dot = 0
      for (let c = 0; c < d; c++) dot += vectors.matrix[iOff + c]! * vectors.matrix[bestOff + c]!
      if (dot > closest[i]!) closest[i] = dot
    }
  }
  return [...picked, ...order.slice(DIVERSIFY_TOP)]
}

/**
 * Reusable fitted model for a user & pool so single-title/person requests don't
 * refit 5-fold CV and ridge regression on every call.
 */
export interface FittedModel {
  readonly vectors: Vectors
  readonly quality: Float64Array
  readonly weightedLabels: Label[]
  readonly blend: readonly [number, number, number]
  readonly intercept: number
  readonly slope: number
  readonly fit: {
    mean: number
    coef: Float64Array
    trainRows: Int32Array
    y: Float64Array
    w: Float64Array
  } | null
}

export function fitModel(
  titlesInput: ReadonlyMap<number, TitleRecord> | Readonly<Record<number, TitleRecord>>,
  rawLabels: readonly Label[],
  rawCandidates: readonly number[],
  dampenedOutliers?: ReadonlySet<number> | readonly number[],
): {
  titles: Map<number, TitleRecord>
  candidates: number[]
  model: FittedModel
} {
  const titles: Map<number, TitleRecord> =
    titlesInput instanceof Map
      ? new Map(titlesInput)
      : new Map(Object.entries(titlesInput).map(([k, v]) => [Number(k), v]))
  const labels = rawLabels.filter((l) => titles.has(l.tmdb_id))
  const candidates = [...new Set(rawCandidates)].filter((id) => titles.has(id))
  const poolIds = [...new Set([...labels.map((l) => l.tmdb_id), ...candidates])]
  const pool = poolIds.map((id) => titles.get(id)!)
  const vectors = new Vectors(pool)
  const quality = pool.length > 0 ? qualityPrior(pool) : new Float64Array(0)
  const weightedLabels = weightDivergentLabels(vectors, labels, quality, toSet(dampenedOutliers))

  if (weightedLabels.length === 0) {
    return {
      titles,
      candidates,
      model: {
        vectors,
        quality,
        weightedLabels,
        blend: COLD_START_BLEND,
        intercept: 0.0,
        slope: 1.0,
        fit: null,
      },
    }
  }
  const { blend, intercept, slope } = chooseBlend(vectors, weightedLabels, quality)
  const fit = fitRidgeAndMean(vectors, weightedLabels)
  return {
    titles,
    candidates,
    model: { vectors, quality, weightedLabels, blend, intercept, slope, fit },
  }
}

export function scoreWithModel(
  titles: ReadonlyMap<number, TitleRecord>,
  model: FittedModel,
  candidates: readonly number[],
  options: ScoreOptions = {},
): Scored[] {
  const targetSet = options.onlyCandidates != null ? toSet(options.onlyCandidates) : null
  const scoredCandidates =
    targetSet !== null ? candidates.filter((id) => targetSet.has(id)) : [...candidates]
  if (scoredCandidates.length === 0) return []

  const aiMap = toNumberMap(options.ai)
  const familyPicks = toSet(options.familyPicks)
  const favSet = toSet(options.favoritePeople)
  const featAdj = toStringNumberMap(options.featureAdjustments)
  const ratedTags = toRatedTagsMap(options.ratedTags)
  const child = Boolean(options.child)

  const { vectors, quality, weightedLabels } = model
  const n = scoredCandidates.length
  const candQuality = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    candQuality[i] = quality[vectors.rows.get(scoredCandidates[i]!)!]!
  }

  const famB = child ? familyBonus(titles, scoredCandidates, familyPicks) : new Float64Array(n)
  const favB = favoritePersonBonus(titles, scoredCandidates, favSet)
  const adjB = featureAdjustmentBonus(vectors, scoredCandidates, featAdj)
  const tagB = tagFeatureBonus(vectors, weightedLabels, scoredCandidates, ratedTags)
  const eraP = eraPenalty(titles, weightedLabels, scoredCandidates, options.birthYear)
  const remP = remakePenalty(titles, weightedLabels, scoredCandidates)

  const adjust = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    adjust[i] = famB[i]! + favB[i]! + adjB[i]! + tagB[i]! - eraP[i]! - remP[i]!
  }

  const famReasons = child
    ? familyReasons(titles, scoredCandidates, familyPicks)
    : Array.from({ length: n }, () => [] as string[])

  if (weightedLabels.length === 0 || model.fit === null) {
    const scores = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const id = scoredCandidates[i]!
      const w = aiMap.has(id) ? AI_WEIGHT : 0.0
      const pred = aiMap.get(id) ?? 0.0
      scores[i] = Math.max(0.01, Math.min(0.99, (1 - w) * candQuality[i]! + w * pred + adjust[i]!))
    }
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[b]! - scores[a]!)
    return order.map((i) => ({
      tmdb_id: scoredCandidates[i]!,
      score: scores[i]!,
      reasons: famReasons[i]!.slice(0, MAX_REASONS),
    }))
  }

  const p = predictFromFit(vectors, model.fit, scoredCandidates)
  const scores = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const id = scoredCandidates[i]!
    const blended =
      model.blend[0] * p.neighbours[i]! +
      model.blend[1] * p.ridge[i]! +
      model.blend[2] * candQuality[i]!
    const own = model.intercept + model.slope * blended
    const w = aiMap.has(id) ? AI_WEIGHT : 0.0
    const pred = aiMap.get(id) ?? 0.0
    scores[i] = Math.max(0.01, Math.min(0.99, (1 - w) * own + w * pred + adjust[i]!))
  }

  const ownReasons = buildReasons(vectors, weightedLabels, titles, scoredCandidates, p, favSet)
  const reasons = ownReasons.map((r, i) => [...famReasons[i]!, ...r].slice(0, MAX_REASONS))
  const order =
    targetSet !== null && scoredCandidates.length <= 1
      ? Array.from({ length: n }, (_, i) => i)
      : diversify(vectors, scoredCandidates, scores)

  return order.map((i) => ({
    tmdb_id: scoredCandidates[i]!,
    score: scores[i]!,
    reasons: reasons[i]!,
  }))
}

export function score(
  titlesInput: ReadonlyMap<number, TitleRecord> | Readonly<Record<number, TitleRecord>>,
  labels: readonly Label[],
  candidates: readonly number[],
  options: ScoreOptions = {},
): Scored[] {
  const { titles, candidates: validCandidates, model } = fitModel(
    titlesInput,
    labels,
    candidates,
    options.dampenedOutliers,
  )
  if (validCandidates.length === 0) return []
  return scoreWithModel(titles, model, validCandidates, options)
}

export function scoreRated(
  titlesInput: ReadonlyMap<number, TitleRecord> | Readonly<Record<number, TitleRecord>>,
  labels: readonly Label[],
  options: { birthYear?: number | null; favoritePeople?: ReadonlySet<number> | readonly number[] } = {},
): Map<number, number> {
  const titles: Map<number, TitleRecord> =
    titlesInput instanceof Map
      ? new Map(titlesInput)
      : new Map(Object.entries(titlesInput).map(([k, v]) => [Number(k), v]))
  const explicit = labels.filter((l) => l.explicit && titles.has(l.tmdb_id))
  if (explicit.length < 2) return new Map()
  const pool = labels.filter((l) => titles.has(l.tmdb_id)).map((l) => titles.get(l.tmdb_id)!)
  const vectors = new Vectors(pool)
  const quality = qualityPrior(pool)

  const targets = explicit.map((l) => l.tmdb_id)
  const favB = favoritePersonBonus(titles, targets, toSet(options.favoritePeople))
  const eraP = eraPenalty(titles, labels, targets, options.birthYear)
  const adjust = new Float64Array(targets.length)
  for (let i = 0; i < targets.length; i++) adjust[i] = favB[i]! - eraP[i]!

  const predictions = new Map<number, number>()
  if (explicit.length < MIN_RATINGS_FOR_CV) {
    for (let idx = 0; idx < explicit.length; idx++) {
      const label = explicit[idx]!
      const train = labels.filter((l) => l.tmdb_id !== label.tmdb_id && titles.has(l.tmdb_id))
      if (train.length === 0) continue
      const p = predict(vectors, train, [label.tmdb_id])
      const candQual = quality[vectors.rows.get(label.tmdb_id)!]!
      const blended =
        COLD_START_BLEND[0] * p.neighbours[0]! +
        COLD_START_BLEND[1] * p.ridge[0]! +
        COLD_START_BLEND[2] * candQual
      predictions.set(label.tmdb_id, Math.max(0.01, Math.min(0.99, blended + adjust[idx]!)))
    }
    return predictions
  }

  const order = pythonShuffle([...explicit], 0)
  const compN: number[] = []
  const compR: number[] = []
  const compQ: number[] = []
  const actual: number[] = []
  const allHeldIds: number[] = []

  for (let fold = 0; fold < FOLDS; fold++) {
    const heldOut: Label[] = []
    for (let i = fold; i < order.length; i += FOLDS) heldOut.push(order[i]!)
    const heldIds = new Set(heldOut.map((l) => l.tmdb_id))
    const train = labels.filter((l) => !heldIds.has(l.tmdb_id) && titles.has(l.tmdb_id))
    const tIds = heldOut.map((l) => l.tmdb_id)
    const p = predict(vectors, train, tIds)
    for (let i = 0; i < tIds.length; i++) {
      allHeldIds.push(tIds[i]!)
      compN.push(p.neighbours[i]!)
      compR.push(p.ridge[i]!)
      compQ.push(quality[vectors.rows.get(tIds[i]!)!]!)
      actual.push(heldOut[i]!.value)
    }
  }

  const truth = Float64Array.from(actual)
  const predBuf = new Float64Array(actual.length)
  let bestBlend: readonly [number, number, number] = BLENDS[0]!
  let bestSp = Number.NEGATIVE_INFINITY
  for (const b of BLENDS) {
    for (let i = 0; i < actual.length; i++) {
      predBuf[i] = b[0] * compN[i]! + b[1] * compR[i]! + b[2] * compQ[i]!
    }
    const sp = spearman(predBuf, truth)
    if (sp > bestSp) {
      bestSp = sp
      bestBlend = b
    }
  }
  for (let i = 0; i < actual.length; i++) {
    predBuf[i] = bestBlend[0] * compN[i]! + bestBlend[1] * compR[i]! + bestBlend[2] * compQ[i]!
  }
  let [slope, intercept] = linearFit(predBuf, truth)
  if (slope <= 0) {
    slope = 1.0
    intercept = 0.0
  }

  const targetIdxMap = new Map(targets.map((id, i) => [id, i]))
  for (let rowIdx = 0; rowIdx < allHeldIds.length; rowIdx++) {
    const tmdbId = allHeldIds[rowIdx]!
    const own = intercept + slope * predBuf[rowIdx]!
    const adj = adjust[targetIdxMap.get(tmdbId)!]!
    predictions.set(tmdbId, Math.max(0.01, Math.min(0.99, own + adj)))
  }
  return predictions
}

export function spearman(predicted: Float64Array, truth: Float64Array): number {
  const a = ranks(predicted)
  const b = ranks(truth)
  const n = a.length
  if (n === 0) return 0.0
  let meanA = 0
  let meanB = 0
  for (let i = 0; i < n; i++) {
    meanA += a[i]!
    meanB += b[i]!
  }
  meanA /= n
  meanB /= n
  let num = 0
  let denA = 0
  let denB = 0
  for (let i = 0; i < n; i++) {
    const da = a[i]! - meanA
    const db = b[i]! - meanB
    num += da * db
    denA += da * da
    denB += db * db
  }
  if (denA === 0 || denB === 0) return 0.0
  return num / Math.sqrt(denA * denB)
}

export function ndcg(predicted: Float64Array, truth: Float64Array, k = 20): number {
  const n = Math.min(k, truth.length)
  if (n === 0) return 0.0
  const order = Array.from({ length: truth.length }, (_, i) => i).sort(
    (a, b) => predicted[b]! - predicted[a]!,
  )
  const ideal = [...truth].sort((a, b) => b - a)
  let dcg = 0
  let idcg = 0
  for (let i = 0; i < n; i++) {
    const discount = 1 / Math.log2(i + 2)
    dcg += truth[order[i]!]! * discount
    idcg += ideal[i]! * discount
  }
  return idcg === 0 ? 0.0 : dcg / idcg
}

export function evaluate(
  titlesInput: ReadonlyMap<number, TitleRecord> | Readonly<Record<number, TitleRecord>>,
  labels: readonly Label[],
  holdout = 0.2,
  seed = 0,
): Evaluation {
  const titles: Map<number, TitleRecord> =
    titlesInput instanceof Map
      ? new Map(titlesInput)
      : new Map(Object.entries(titlesInput).map(([k, v]) => [Number(k), v]))
  const explicit = pythonShuffle(
    labels.filter((l) => l.explicit && titles.has(l.tmdb_id)),
    seed,
  )
  const test = explicit.slice(0, Math.max(1, Math.floor(explicit.length * holdout)))
  const testIds = new Set(test.map((l) => l.tmdb_id))
  const train = labels.filter((l) => !testIds.has(l.tmdb_id))
  const scored = score(
    titles,
    train,
    test.map((t) => t.tmdb_id),
  )
  const byId = new Map(scored.map((s) => [s.tmdb_id, s.score]))
  const truth = Float64Array.from(test.map((l) => l.value))
  const model = Float64Array.from(test.map((l) => byId.get(l.tmdb_id)!))
  const baseline = Float64Array.from(test.map((l) => titles.get(l.tmdb_id)?.popularity ?? 0))
  return {
    ratings: explicit.length,
    held_out: test.length,
    model_spearman: spearman(model, truth),
    model_ndcg: ndcg(model, truth),
    baseline_spearman: spearman(baseline, truth),
    baseline_ndcg: ndcg(baseline, truth),
  }
}
