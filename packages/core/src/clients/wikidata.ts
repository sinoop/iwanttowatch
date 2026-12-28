/**
 * Wikidata SPARQL client for cross-language remakes & originals (P144 / P4969 / P4947),
 * plus AI remake prompt & TMDb linkage verification helper.
 */

import { normaliseTitle } from '../matching'
import type { TitleRecord } from '../types'

export const WIKIDATA_SPARQL_URL = 'https://query.wikidata.org/sparql'
export const WIKIDATA_TIMEOUT_MS = 15_000

export const REMAKES_AI_SYSTEM =
  'You know films from every country. Given one film, name the film it is a ' +
  'remake of, if any, and its remakes in any language. Count only official or widely ' +
  'documented remakes: not sequels, other films of the same book or play, dubbed versions, ' +
  'or films that are merely similar. Leave out anything you are unsure of; an empty answer ' +
  "is fine. Give each film's best-known title and release year. Answer with only JSON, no " +
  'markdown, in this form:\n' +
  '{"original": {"title": "...", "year": 1993}, "remakes": [{"title": "...", "year": 2005}]}\n' +
  'Use null for "original" when the film isn\'t a remake.'

export interface RelatedFilmIds {
  originals: number[]
  remakes: number[]
}

export function buildRemakesSparqlQuery(tmdbId: number): string {
  const id = Math.trunc(tmdbId)
  return `
SELECT DISTINCT ?kind ?tmdb WHERE {
  {
    ?this wdt:P4947 "${id}" .
    ?derived (wdt:P144|^wdt:P4969) ?this .
    ?derived wdt:P4947 ?tmdb .
    BIND("remakes" AS ?kind)
  } UNION {
    ?derived wdt:P4947 "${id}" .
    ?derived (wdt:P144|^wdt:P4969) ?base .
    ?base wdt:P4947 ?tmdb .
    BIND("originals" AS ?kind)
  }
  FILTER NOT EXISTS { ?derived wdt:P31 wd:Q24862 }
  FILTER NOT EXISTS { ?derived wdt:P136/wdt:P279* ?genre . VALUES ?genre { wd:Q185529 wd:Q622548 } }
}
`
}

export async function fetchWikidataRelatedIds(
  tmdbId: number,
  options: {
    version?: string
    fetchFn?: typeof fetch
    sparqlUrl?: string
  } = {},
): Promise<RelatedFilmIds> {
  const fetchFn = options.fetchFn ?? fetch
  const sparqlUrl = options.sparqlUrl ?? WIKIDATA_SPARQL_URL
  const version = options.version ?? '0.1.1'
  const url = `${sparqlUrl}?${new URLSearchParams({ query: buildRemakesSparqlQuery(tmdbId) }).toString()}`
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), WIKIDATA_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/sparql-results+json',
          'User-Agent': `iWantToWatch/${version} (self-hosted movie recommender)`,
        },
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
    if (!response.ok) return { originals: [], remakes: [] }
    const data = (await response.json()) as {
      results?: { bindings?: { kind?: { value?: string }; tmdb?: { value?: string } }[] }
    }
    const bindings = data.results?.bindings ?? []
    const collect = (kind: string): number[] => {
      const set = new Set<number>()
      for (const b of bindings) {
        const val = b.tmdb?.value ?? ''
        if (b.kind?.value === kind && /^\d+$/.test(val)) {
          const parsed = Number.parseInt(val, 10)
          if (parsed !== tmdbId) set.add(parsed)
        }
      }
      return [...set].sort((a, b) => a - b)
    }
    return { originals: collect('originals'), remakes: collect('remakes') }
  } catch {
    return { originals: [], remakes: [] }
  }
}

/**
 * Whether TMDb metadata backs up that `remake` remakes `original`: shared writer/director,
 * a "remake" keyword on the remake, or a shared normalized title.
 */
export function areTitlesRemakeLinked(original: TitleRecord, remake: TitleRecord): boolean {
  const origPeople = new Set([
    ...original.writers.map((p) => p.id),
    ...original.directors.map((p) => p.id),
  ])
  for (const p of [...remake.writers, ...remake.directors]) {
    if (origPeople.has(p.id)) return true
  }
  if (remake.keywords.some((k) => k.toLowerCase() === 'remake')) return true

  const allNames = (t: TitleRecord): Set<string> =>
    new Set(
      [t.title, t.original_title, ...(t.alternative_titles ?? [])]
        .filter(Boolean)
        .map((n) => normaliseTitle(n))
        .filter(Boolean),
    )
  const origNames = allNames(original)
  for (const n of allNames(remake)) {
    if (origNames.has(n)) return true
  }
  return false
}
