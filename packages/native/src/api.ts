import { createApiClient, type Capabilities, type FeedPage, type Reaction, type TitleDetail, type TitleReaction } from '@iwanttowatch/api-client'
import { useMutation, useQueries, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query'
import * as Clipboard from 'expo-clipboard'
import { useEffect, useState } from 'react'
import { languageName } from './intl'

type ApiClient = ReturnType<typeof createApiClient>

export const LOCAL_MODE_URL = 'local://device'
const LOCAL_ORIGIN = 'http://local.iwanttowatch'

export const ALL_SERVER_CAPABILITIES: Capabilities = {
  multi_user: true,
  jellyfin: true,
  radarr: true,
  declutter: true,
  guest_vote_links: true,
  server_backups: true,
  home_assistant: true,
  mcp: true,
  imdb_dataset: true,
}

export const LOCAL_ONLY_CAPABILITIES: Capabilities = {
  multi_user: false,
  jellyfin: false,
  radarr: false,
  declutter: false,
  guest_vote_links: false,
  server_backups: false,
  home_assistant: false,
  mcp: false,
  imdb_dataset: false,
}

let client: ApiClient = createApiClient('')
let baseUrl = ''
let customFetch: typeof fetch | null = null
let localMode = false

/** Points every request at either a remote iWantToWatch server or the in-process local engine. */
export function configureApi(url: string, options?: { fetch?: typeof fetch; local?: boolean }) {
  if (options?.fetch) {
    baseUrl = LOCAL_ORIGIN
    customFetch = options.fetch
    localMode = options.local ?? true
    client = createApiClient(LOCAL_ORIGIN, { fetch: options.fetch })
    return
  }
  baseUrl = url
  customFetch = null
  localMode = false
  client = createApiClient(url)
}

/** The connected server's URL, without a trailing slash (or internal origin in local mode). */
export function serverUrl() {
  return baseUrl
}

/** Whether the app is currently running in standalone on-device Local mode. */
export function isLocalMode() {
  return localMode
}

/** Low-level fetch routed through either the remote server (with cookies) or the local engine. */
export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = `${baseUrl}${path}`
  if (customFetch) {
    return await customFetch(url, init)
  }
  return await fetch(url, { credentials: 'include', ...init })
}

/** The same typed client the web app uses, following the server or local engine chosen with configureApi. */
export const api: ApiClient = new Proxy({} as ApiClient, {
  get: (_, key) => client[key as keyof ApiClient],
})

/** Server vs standalone local runtime capabilities; falls back safely on older servers. */
export function useCapabilities(enabled = true) {
  const fallback = localMode ? LOCAL_ONLY_CAPABILITIES : ALL_SERVER_CAPABILITIES
  return useQuery({
    queryKey: ['capabilities', localMode],
    queryFn: async () => {
      try {
        const { data } = await api.GET('/api/v1/me/capabilities')
        return data ?? fallback
      } catch {
        return fallback
      }
    },
    enabled,
    staleTime: 60 * 60 * 1000,
    placeholderData: fallback,
  })
}

/** Debounce a search input value for search-as-you-type, with immediate flush on submit. */
export function useDebouncedSearch(
  value: string,
  delayMs = 300,
  minAutoLength = 2,
): [string, () => void, () => void] {
  const trimmed = value.trim()
  const [debounced, setDebounced] = useState('')

  useEffect(() => {
    const next = trimmed.length >= minAutoLength ? trimmed : ''
    const timer = setTimeout(() => setDebounced(next), next ? delayMs : 0)
    return () => clearTimeout(timer)
  }, [trimmed, delayMs, minAutoLength])

  const flush = () => setDebounced(trimmed)
  const reset = () => setDebounced('')
  return [trimmed ? debounced : '', flush, reset]
}

/** Turns a FastAPI error body into a sentence for the user. */
export function errorMessage(error: unknown): string {
  const detail = (error as { detail?: unknown } | undefined)?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail) && detail[0]?.msg) return String(detail[0].msg)
  return 'Something went wrong. Please try again.'
}

/** Copy text to the clipboard. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text)
    return true
  } catch {
    return false
  }
}

export type MediaType = 'movie' | 'tv'
export type ItemType = 'movie' | 'web_series' | 'documentary' | 'docuseries' | 'standup' | 'concert'

export const titleQueryKey = (tmdbId: number, mediaType: MediaType = 'movie') =>
  mediaType === 'movie' ? ['title', tmdbId] : ['title', tmdbId, mediaType]
export const shortlistOverrideKey = (tmdbId: number, mediaType: MediaType = 'movie') =>
  mediaType === 'movie' ? ['shortlist-override', tmdbId] : ['shortlist-override', tmdbId, mediaType]

export const ITEM_TYPE_BADGES: Record<ItemType, { label: string; bg: string; text: string; border: string }> = {
  movie: { label: 'Movie', bg: 'bg-slate-900/85', text: 'text-slate-100', border: 'border-slate-300/30' },
  web_series: { label: 'Web Series', bg: 'bg-violet-600/90', text: 'text-white', border: 'border-violet-300/40' },
  documentary: { label: 'Documentary', bg: 'bg-emerald-600/90', text: 'text-white', border: 'border-emerald-300/40' },
  docuseries: { label: 'Docuseries', bg: 'bg-teal-600/90', text: 'text-white', border: 'border-teal-300/40' },
  standup: { label: 'Stand-up', bg: 'bg-amber-500/90', text: 'text-black', border: 'border-amber-200/40' },
  concert: { label: 'Concert', bg: 'bg-pink-600/90', text: 'text-white', border: 'border-pink-300/40' },
}

export const CONTENT_TYPE_OPTIONS: { value: string; label: string }[] = [
  { value: 'movies', label: 'Movies' },
  { value: 'series', label: 'Web Series' },
  { value: 'documentaries', label: 'Documentaries' },
  { value: 'standup', label: 'Stand-up' },
  { value: 'concerts', label: 'Concerts' },
  { value: 'all', label: 'All types' },
]

/** Save a title to the shortlist, or take it off. */
export function useShortlist() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbId,
      save,
      mediaType = 'movie',
    }: {
      tmdbId: number
      save: boolean
      mediaType?: MediaType
    }) => {
      const params = { params: { path: { tmdb_id: tmdbId }, query: { media_type: mediaType } } }
      const { error } = save
        ? await api.PUT('/api/v1/titles/{tmdb_id}/shortlist', params)
        : await api.DELETE('/api/v1/titles/{tmdb_id}/shortlist', params)
      if (error) throw new Error(errorMessage(error))
    },
    onMutate: ({ tmdbId, save, mediaType = 'movie' }) => {
      const titleKey = titleQueryKey(tmdbId, mediaType)
      const overrideKey = shortlistOverrideKey(tmdbId, mediaType)
      const same = (item: { tmdb_id: number; media_type?: string }) =>
        item.tmdb_id === tmdbId && (item.media_type ?? 'movie') === mediaType
      const previousTitle = queryClient.getQueryData<TitleDetail>(titleKey)
      const previousOverride = queryClient.getQueryData<boolean | null>(overrideKey)
      queryClient.setQueryData<boolean | null>(overrideKey, save)
      queryClient.setQueryData<TitleDetail>(titleKey, (old) =>
        old ? { ...old, shortlisted: save } : old,
      )
      queryClient.setQueriesData<InfiniteData<FeedPage>>({ queryKey: ['feed'] }, (old) => {
        if (!old) return old
        const hadShortlisted = old.pages.some((p) => p.items.some((item) => same(item) && item.shortlisted))
        const hasItem = old.pages.some((p) => p.items.some(same))
        const delta = hasItem ? (save && !hadShortlisted ? 1 : !save && hadShortlisted ? -1 : 0) : save ? 1 : 0
        return {
          ...old,
          pages: old.pages.map((page) => ({
            ...page,
            shortlist_count: Math.max(0, page.shortlist_count + delta),
            items: page.items.map((item) => (same(item) ? { ...item, shortlisted: save } : item)),
          })),
        }
      })
      return { previousTitle, previousOverride }
    },
    onSuccess: (_, { tmdbId, save, mediaType = 'movie' }) => {
      queryClient.setQueryData<TitleDetail>(titleQueryKey(tmdbId, mediaType), (old) =>
        old ? { ...old, shortlisted: save } : old,
      )
      queryClient.invalidateQueries({ queryKey: ['title-series'] })
    },
    onError: (_, { tmdbId, mediaType = 'movie' }, context) => {
      queryClient.setQueryData<boolean | null>(
        shortlistOverrideKey(tmdbId, mediaType),
        context?.previousOverride ?? null,
      )
      if (context?.previousTitle) {
        queryClient.setQueryData<TitleDetail>(titleQueryKey(tmdbId, mediaType), context.previousTitle)
      } else {
        queryClient.invalidateQueries({ queryKey: titleQueryKey(tmdbId, mediaType) })
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['radarr', 'shortlist'] })
    },
  })
}

/** The household's child profiles. */
export function useChildren(enabled = true) {
  return useQuery({
    queryKey: ['children'],
    queryFn: async () => (await api.GET('/api/v1/children')).data ?? [],
    enabled,
  })
}

/** The user's ratings import jobs. */
export function useImports() {
  return useQuery({
    queryKey: ['imports'],
    queryFn: async () => (await api.GET('/api/v1/imports')).data ?? [],
    refetchInterval: (query) =>
      query.state.data?.some((job) => job.status === 'pending' || job.status === 'running')
        ? 1500
        : false,
  })
}

/** Assign a film to a child profile's shortlist, or take it off. */
export function useAssignToChild() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ childId, tmdbId, save }: { childId: number; tmdbId: number; save: boolean }) => {
      const params = { params: { path: { child_id: childId, tmdb_id: tmdbId } } }
      const { error } = save
        ? await api.PUT('/api/v1/children/{child_id}/shortlist/{tmdb_id}', params)
        : await api.DELETE('/api/v1/children/{child_id}/shortlist/{tmdb_id}', params)
      if (error) throw new Error(errorMessage(error))
    },
    onMutate: ({ childId, tmdbId, save }) => {
      const updateAssigned = (assigned: number[] = []) =>
        save
          ? assigned.includes(childId)
            ? assigned
            : [...assigned, childId].sort((a, b) => a - b)
          : assigned.filter((id) => id !== childId)

      const previousTitle = queryClient.getQueryData<TitleDetail>(['title', tmdbId])
      queryClient.setQueryData<TitleDetail>(['title', tmdbId], (old) =>
        old ? { ...old, assigned_children: updateAssigned(old.assigned_children) } : old,
      )
      queryClient.setQueriesData<InfiniteData<FeedPage>>({ queryKey: ['feed'] }, (old) =>
        old
          ? {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.map((item) =>
                  item.tmdb_id === tmdbId
                    ? { ...item, assigned_children: updateAssigned(item.assigned_children) }
                    : item,
                ),
              })),
            }
          : old,
      )
      return { previousTitle }
    },
    onError: (_, { tmdbId }, context) => {
      if (context?.previousTitle) {
        queryClient.setQueryData<TitleDetail>(['title', tmdbId], context.previousTitle)
      } else {
        queryClient.invalidateQueries({ queryKey: ['title', tmdbId] })
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['together', 'picks'] })
    },
  })
}

export function useServerSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: async () => (await api.GET('/api/v1/settings')).data ?? null,
    // Until a newly connected Jellyfin finishes its first sync, or the initial update check completes.
    refetchInterval: (query) => {
      const data = query.state.data
      const jellyfin = data?.jellyfin
      if (jellyfin?.url && !jellyfin.synced_at && !jellyfin.error) return 2000
      if (data?.update_check_enabled && !data.update_checked_at) return 2000
      return false
    },
  })
}

export const REACTIONS: {
  value: Reaction
  label: string
  ratedLabel: string
  hint: string
}[] = [
  {
    value: 'disliked',
    label: 'Didn’t like',
    ratedLabel: 'Didn’t like',
    hint: 'Not for me — wouldn’t watch again',
  },
  {
    value: 'okay',
    label: 'Okay',
    ratedLabel: 'One-time watch',
    hint: 'Fine once — wouldn’t watch again',
  },
  {
    value: 'liked',
    label: 'Liked',
    ratedLabel: 'Watch once more',
    hint: 'Good — could watch once more',
  },
  {
    value: 'loved',
    label: 'Loved',
    ratedLabel: 'Rewatch anytime',
    hint: 'Could rewatch again and never get bored',
  },
]

/** Converts a numeric 0–10 rating to the 4-point reaction scale. */
export function ratingToReaction(rating: number): Reaction {
  if (rating >= 9.0) return 'loved'
  if (rating >= 7.0) return 'liked'
  if (rating >= 5.5) return 'okay'
  return 'disliked'
}

export const TAG_LABELS: Record<string, string> = {
  great_story: 'Great story',
  great_acting: 'Great acting',
  great_direction: 'Great direction',
  beautiful_visuals: 'Beautiful visuals',
  great_music: 'Great music',
  sharp_dialogue: 'Sharp dialogue',
  exciting: 'Exciting',
  great_action: 'Great action scenes',
  unexpected_suspense: 'Unexpected suspense',
  clever_twist: 'Clever twist',
  great_villain: 'Great villain performance',
  genuinely_scary: 'Genuinely scary',
  made_me_laugh: 'Made me laugh',
  feel_good: 'Feel-good',
  moved_me: 'Moved me',
  lovely_romance: 'Lovely romance',
  relatable_characters: 'Relatable characters',
  slice_of_life: 'Slice of life',
  felt_real: 'Felt real',
  thought_provoking: 'Thought-provoking',
  mind_bending: 'Mind-bending',
  world_building: 'Great world-building',
  epic_scale: 'Epic scale',
  great_with_family: 'Great with family',
  learned_something: 'Learned something',
  great_cinematography: 'Stunning cinematography',
  great_pacing: 'Great pacing',
  creative_original: 'Original concept',
  great_chemistry: 'Great chemistry',
  atmospheric: 'Atmospheric',
  cozy_comfort: 'Cozy & comfort watch',
  dark_intense: 'Dark & intense',
  rewatchable: 'Highly rewatchable',
  weak_story: 'Weak story',
  predictable: 'Predictable',
  too_slow: 'Too slow',
  too_long: 'Too long',
  unconvincing_acting: 'Unconvincing acting',
  disappointing_ending: 'Disappointing ending',
  cliched: 'Clichéd',
  too_violent: 'Too violent',
  not_funny: 'Not funny',
  not_scary: 'Not scary',
  confusing: 'Confusing',
  overhyped: 'Overhyped',
  pacing_issues: 'Pacing issues / Drags',
  flat_characters: 'Flat characters',
  plot_holes: 'Plot holes / Illogical',
  cringe_dialogue: 'Awkward dialogue',
  poor_cgi: 'Poor CGI / effects',
  wasted_potential: 'Wasted potential',
  boring: 'Boring',
  inconsistent_tone: 'Inconsistent tone',
}

export const NEGATIVE_TAG_IDS: ReadonlySet<string> = new Set([
  'weak_story',
  'predictable',
  'too_slow',
  'too_long',
  'unconvincing_acting',
  'disappointing_ending',
  'cliched',
  'too_violent',
  'not_funny',
  'not_scary',
  'confusing',
  'overhyped',
  'pacing_issues',
  'flat_characters',
  'plot_holes',
  'cringe_dialogue',
  'poor_cgi',
  'wasted_potential',
  'boring',
  'inconsistent_tone',
])

const reactionKey = (tmdbId: number) => ['reaction', tmdbId]

/** A rating changes what the user has seen, their taste, and what the feed and group picks offer. */
export function refreshAfterReaction(queryClient: QueryClient, tmdbId: number) {
  queryClient.invalidateQueries({ queryKey: ['ratings'] })
  queryClient.invalidateQueries({ queryKey: ['persona'] })
  // Rated films leave the feed and group picks.
  queryClient.invalidateQueries({ queryKey: ['feed'] })
  queryClient.invalidateQueries({ queryKey: ['together'] })
  queryClient.invalidateQueries({ queryKey: ['title', tmdbId] })
  queryClient.invalidateQueries({ queryKey: ['title-series'] })
  queryClient.invalidateQueries({ queryKey: ['person'] })
  queryClient.invalidateQueries({ queryKey: ['jellyfin', 'rating-prompts'] })
  queryClient.invalidateQueries({ queryKey: ['jellyfin', 'in-progress'] })
}

/** A film's reaction, tags and note, with saving and removing; rating a film also marks it watched. */
export function useReaction(tmdbId: number, mediaType: MediaType = 'movie') {
  const queryClient = useQueryClient()
  const key = [...reactionKey(tmdbId), mediaType]
  const state = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: tmdbId }, query: { media_type: mediaType } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const save = useMutation({
    mutationFn: async (body: { reaction?: Reaction | null; watched?: boolean; tags?: string[]; note?: string }) => {
      const { data, error } = await api.PUT('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: tmdbId }, query: { media_type: mediaType } },
        body: {
          reaction: body.reaction ?? null,
          watched: body.watched ?? true,
          tags: body.tags ?? [],
          note: body.note ?? '',
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    // Show the choice at once; the server's answer replaces it.
    onMutate: (body) =>
      queryClient.setQueryData<TitleReaction>(key, (old) =>
        old
          ? {
              ...old,
              reaction: body.reaction !== undefined ? body.reaction : old.reaction,
              watched: body.watched !== undefined ? body.watched : true,
              tags: body.tags ?? old.tags,
              note: body.note !== undefined ? (body.note || null) : old.note,
            }
          : undefined,
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(key, data)
      refreshAfterReaction(queryClient, tmdbId)
    },
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
  })
  const remove = useMutation({
    mutationFn: () =>
      api.DELETE('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: tmdbId }, query: { media_type: mediaType } },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: key })
      refreshAfterReaction(queryClient, tmdbId)
    },
  })
  return { film: state.data, error: state.error, save, remove }
}

/** Rate a film or mark as watched in one click, without tags or a note, as from a card in a list. */
export function useQuickRate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbId,
      reaction,
      watched = true,
      mediaType = 'movie',
    }: {
      tmdbId: number
      reaction?: Reaction | null
      watched?: boolean
      mediaType?: MediaType
    }) => {
      const { data, error } = await api.PUT('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: tmdbId }, query: { media_type: mediaType } },
        body: { reaction: reaction ?? null, watched, tags: [], note: '' },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data, vars) => {
      queryClient.setQueryData([...reactionKey(data.tmdb_id), vars.mediaType ?? 'movie'], data)
      refreshAfterReaction(queryClient, data.tmdb_id)
    },
  })
}

const AVAILABILITY_CHUNK = 48

/** Where the signed-in user can watch each title; refetched when their services change. */
export function useAvailability(tmdbIds: number[]) {
  const chunks: number[][] = []
  for (let i = 0; i < tmdbIds.length; i += AVAILABILITY_CHUNK) chunks.push(tmdbIds.slice(i, i + AVAILABILITY_CHUNK))
  return useQueries({
    queries: chunks.map((ids) => ({
      queryKey: ['availability', ids.join()],
      queryFn: async () => (await api.GET('/api/v1/availability', { params: { query: { ids } } })).data ?? [],
      staleTime: 10 * 60 * 1000,
    })),
    combine: (results) => new Map(results.flatMap((r) => r.data ?? []).map((a) => [a.tmdb_id, a])),
  })
}

const releaseDateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeZone: 'UTC',
})

/** Format an ISO YYYY-MM-DD release date, falling back to year when absent. */
export function formatReleaseDate(
  releaseDate?: string | null,
  year?: number | null,
): string | number | null {
  if (releaseDate) {
    const parsed = new Date(`${releaseDate}T00:00:00Z`)
    if (!Number.isNaN(parsed.getTime())) {
      return releaseDateFormat.format(parsed)
    }
  }
  return year ?? null
}

/** Release date (or year), status, certificate, language, and running time. */
export function facts(film: {
  media_type?: MediaType
  year: number | null
  release_date?: string | null
  status?: string | null
  certificate?: string | null
  original_language: string
  runtime: number | null
  number_of_seasons?: number | null
}) {
  const runtimeText = film.runtime
    ? film.runtime >= 60
      ? `${Math.floor(film.runtime / 60)}h ${film.runtime % 60}m`
      : `${film.runtime}m`
    : null
  const seasonsText =
    film.media_type === 'tv' && film.number_of_seasons
      ? `${film.number_of_seasons} ${film.number_of_seasons === 1 ? 'season' : 'seasons'}`
      : null
  return [
    formatReleaseDate(film.release_date, film.year),
    seasonsText,
    film.status,
    film.certificate,
    languageName(film.original_language),
    runtimeText,
  ].filter(Boolean) as (string | number)[]
}

/** Where films must be playable: anywhere the user can watch, on chosen platforms
 * ("jellyfin" or TMDb provider IDs), everything including films on none of them,
 * in theatres, or only films unavailable to the user. */
export type WatchOn = 'anywhere' | 'everything' | 'unavailable' | 'theatrical' | 'recently_added' | string[]

export function watchOnQuery(watchOn: WatchOn) {
  return {
    available_only:
      watchOn !== 'everything' &&
      watchOn !== 'unavailable' &&
      watchOn !== 'theatrical' &&
      watchOn !== 'recently_added',
    unavailable_only: watchOn === 'unavailable' || undefined,
    theatrical: watchOn === 'theatrical' || undefined,
    recently_added: watchOn === 'recently_added' || undefined,
    platforms: Array.isArray(watchOn) ? watchOn : undefined,
  }
}

/** Films recently added to streaming services in the user's region in the past N days. */
export function useRecentlyAddedStreaming(days = 7, enabled = true) {
  return useQuery({
    queryKey: ['streaming', 'recently-added', days],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/streaming/recently-added', {
        params: { query: { days } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

/** Inspect streaming availability and Radarr status of shortlisted films. */
export function useRadarrShortlist(scope: 'user' | 'group' | 'all' = 'user', enabled = true) {
  return useQuery({
    queryKey: ['radarr', 'shortlist', scope],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/shortlist/radarr', {
        params: { query: { scope } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled,
  })
}

/** Batch request unstreamable shortlisted films into Radarr. */
export function useRadarrBatchSync() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables?: { scope?: 'user' | 'group' | 'all'; tmdbIds?: number[] }) => {
      const scope = variables?.scope ?? 'user'
      const body = {
        scope,
        tmdb_ids: variables?.tmdbIds ?? null,
      }
      const { data, error } = await api.POST('/api/v1/titles/shortlist/radarr', {
        body,
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['radarr', 'shortlist'] })
      queryClient.invalidateQueries({ queryKey: ['title'] })
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['together'] })
    },
  })
}

/** Declutter inspection: fetch library prune candidates and storage metrics. */
export type DeclutterWhitelistFilter = 'hide' | 'only' | 'all'
export type DeclutterCategoriesMode = 'all' | 'any'

export function useDeclutterCandidates(
  category?: string | string[],
  whitelistFilter: DeclutterWhitelistFilter = 'hide',
  categoriesMode: DeclutterCategoriesMode = 'all',
  enabled = true,
) {
  const categoryParam = Array.isArray(category)
    ? category.filter((c) => c && c !== 'all').join(',')
    : category && category !== 'all'
      ? category
      : undefined

  return useQuery({
    queryKey: ['declutter', categoryParam, whitelistFilter, categoriesMode],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/library/declutter', {
        params: {
          query: {
            category: categoryParam || undefined,
            categories_mode: categoriesMode,
            whitelist: whitelistFilter,
            include_ignored: whitelistFilter !== 'hide',
          },
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled,
  })
}

/** Batch delete prune candidates from Radarr. */
export function useDeleteDeclutterCandidates() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbIds,
      deleteFiles = true,
      addImportExclusion = false,
    }: {
      tmdbIds: number[]
      deleteFiles?: boolean
      addImportExclusion?: boolean
    }) => {
      const { data, error } = await api.POST('/api/v1/library/declutter/delete', {
        body: {
          tmdb_ids: tmdbIds,
          delete_files: deleteFiles,
          add_import_exclusion: addImportExclusion,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['declutter'] })
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['title'] })
    },
  })
}

/** Trigger Radarr upgrade searches for low-quality declutter candidates. */
export function useUpgradeDeclutterCandidates() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbIds,
      useConfiguredProfile = true,
    }: {
      tmdbIds: number[]
      useConfiguredProfile?: boolean
    }) => {
      const { data, error } = await api.POST('/api/v1/library/declutter/upgrade', {
        body: {
          tmdb_ids: tmdbIds,
          use_configured_profile: useConfiguredProfile,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['declutter'] })
    },
  })
}

/** Whitelist/ignore or unignore a prune candidate. */
export function useIgnoreDeclutterCandidate() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ tmdbId, ignored }: { tmdbId: number; ignored: boolean }) => {
      const { data, error } = await api.POST('/api/v1/library/declutter/ignore', {
        body: { tmdb_id: tmdbId, ignored },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['declutter'] })
    },
  })
}

/** Radar: inspect unwatched high-match recommendations missing from streaming. */
export function useRadarMissing(minMatch = 70, scope: 'user' | 'group' = 'user', enabled = true) {
  return useQuery({
    queryKey: ['radar', 'missing', minMatch, scope],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/library/radar/missing', {
        params: {
          query: {
            min_match: minMatch,
            scope,
          },
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled,
  })
}

/** Radar: discover high-taste theatrical releases and check Radarr tracking status. */
export function useRadarTheatrical(minMatch = 50, region?: string, enabled = true) {
  return useQuery({
    queryKey: ['radar', 'theatrical', minMatch, region],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/library/radar/theatrical', {
        params: {
          query: {
            min_match: minMatch,
            region: region || undefined,
          },
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled,
  })
}

/** Radar: queue or track titles in Radarr. */
export function useRadarQueue() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbIds,
      minimumAvailability,
    }: {
      tmdbIds: number[]
      minimumAvailability?: string
    }) => {
      const { data, error } = await api.POST('/api/v1/library/radar/queue', {
        body: {
          tmdb_ids: tmdbIds,
          minimum_availability: minimumAvailability,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['radar'] })
      queryClient.invalidateQueries({ queryKey: ['radarr'] })
      queryClient.invalidateQueries({ queryKey: ['title'] })
    },
  })
}

/** Radar: fetch background auto-downloader config, remaining HDD space, and weekly quota. */
export function useRadarAutoDownload(enabled = true) {
  return useQuery({
    queryKey: ['radar', 'auto-download'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/library/radar/auto-download')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled,
  })
}

/** Radar: update background auto-downloader settings. */
export function useUpdateRadarAutoDownload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (body: {
      enabled: boolean
      min_match: number
      min_free_space_gb: number
      weekly_limit: number
      min_votes: number
      released_only: boolean
    }) => {
      const { data, error } = await api.PUT('/api/v1/library/radar/auto-download', {
        body,
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['radar', 'auto-download'], data)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['radar'] })
    },
  })
}

/** Radar: trigger the background auto-downloader on demand. */
export function useRunRadarAutoDownload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/library/radar/auto-download/run')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      if (data?.status) {
        queryClient.setQueryData(['radar', 'auto-download'], data.status)
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['radar'] })
      queryClient.invalidateQueries({ queryKey: ['radarr'] })
    },
  })
}

/** Lightweight title metadata used as an instant placeholder while full details load. */
export interface TitlePreview {
  title: string
  year?: number | null
  release_date?: string | null
  status?: string | null
  poster_path?: string | null
  match?: number | null
  imdb?: TitleDetail['imdb']
  shortlisted?: boolean
}

/** Fetch full title details without blocking on Radarr status. */
export async function fetchTitleDetail(
  tmdbId: number,
  mediaType: MediaType = 'movie',
): Promise<TitleDetail> {
  const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}', {
    params: { path: { tmdb_id: tmdbId }, query: { include_radarr: false, media_type: mediaType } },
  })
  if (error) throw new Error(errorMessage(error))
  return data
}

/** A person's biography, credits, and affinity. */
export function usePerson(personId: number | null) {
  return useQuery({
    queryKey: ['person', personId],
    queryFn: async () => {
      if (!personId) return null
      const { data, error } = await api.GET('/api/v1/people/{person_id}', {
        params: { path: { person_id: personId } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: personId !== null,
  })
}

/** Toggle favorite status for a person. */
export function useFavoritePerson() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      personId,
      favorite,
      name,
      role,
      profilePath,
    }: {
      personId: number
      favorite: boolean
      name?: string
      role?: string
      profilePath?: string | null
    }) => {
      const params = { params: { path: { person_id: personId } } }
      const { error } = favorite
        ? await api.PUT('/api/v1/people/{person_id}/favorite', {
            ...params,
            body: { name, role, profile_path: profilePath },
          })
        : await api.DELETE('/api/v1/people/{person_id}/favorite', params)
      if (error) throw new Error(errorMessage(error))
    },
    onSettled: (_, __, { personId }) => {
      queryClient.invalidateQueries({ queryKey: ['person', personId] })
      queryClient.invalidateQueries({ queryKey: ['people', 'favorites'] })
      queryClient.invalidateQueries({ queryKey: ['people', 'taste'] })
    },
  })
}

/** The user's favorited people. */
export function useFavoritePeople() {
  return useQuery({
    queryKey: ['people', 'favorites'],
    queryFn: async () => (await api.GET('/api/v1/people/favorites')).data ?? [],
  })
}

/** The user's people taste overview: favorites + top learned directors and actors. */
export function usePeopleTaste() {
  return useQuery({
    queryKey: ['people', 'taste'],
    queryFn: async () =>
      (await api.GET('/api/v1/people/taste')).data ?? {
        favorites: [],
        top_directors: [],
        top_actors: [],
      },
  })
}

/** Movies the user is currently watching on Jellyfin (in progress / resume). */
export function useInProgress(enabled = true) {
  return useQuery({
    queryKey: ['jellyfin', 'in-progress'],
    queryFn: async () => (await api.GET('/api/v1/me/in-progress')).data ?? [],
    enabled,
    refetchInterval: enabled ? 30_000 : false,
  })
}

/** Prompts to rate movies recently finished on Jellyfin. */
export function useRatingPrompts(enabled = true) {
  return useQuery({
    queryKey: ['jellyfin', 'rating-prompts'],
    queryFn: async () => (await api.GET('/api/v1/me/rating-prompts')).data ?? [],
    enabled,
    refetchInterval: enabled ? 30_000 : false,
  })
}

/** Dismiss a rating prompt without rating the movie. */
export function useDismissRatingPrompt() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (tmdbId: number) => {
      const { error } = await api.POST('/api/v1/me/rating-prompts/{tmdb_id}/dismiss', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: (_, tmdbId) => {
      queryClient.setQueryData<Array<{ tmdb_id: number }>>(['jellyfin', 'rating-prompts'], (prev) =>
        prev ? prev.filter((p) => p.tmdb_id !== tmdbId) : []
      )
      queryClient.invalidateQueries({ queryKey: ['jellyfin', 'rating-prompts'] })
    },
  })
}

/** Films the signed-in user marked for deletion, for an admin to review in Declutter. */
export function useDeclutterMarked(enabled = true) {
  return useQuery({
    queryKey: ['declutter', 'marked'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/library/declutter/marked')
      if (error) throw new Error(errorMessage(error))
      return new Set(data.tmdb_ids)
    },
    enabled,
    staleTime: 30_000,
  })
}

/** Mark or unmark a film for deletion in Declutter. */
export function useMarkForDeclutter() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbId,
      marked,
      forEveryone = false,
    }: {
      tmdbId: number
      marked: boolean
      /** Admin only: unmarking removes every household member's mark. */
      forEveryone?: boolean
    }) => {
      const { data, error } = await api.POST('/api/v1/library/declutter/mark', {
        body: { tmdb_id: tmdbId, marked, for_everyone: forEveryone },
      })
      if (error) throw new Error(errorMessage(error))
      return new Set(data.tmdb_ids)
    },
    onSuccess: (marked) => queryClient.setQueryData(['declutter', 'marked'], marked),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['declutter'] })
      queryClient.invalidateQueries({ queryKey: ['ratings'] })
    },
  })
}

/** Mark or unmark multiple films for deletion in Declutter. */
export function useBatchMarkForDeclutter() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ tmdbIds, marked }: { tmdbIds: number[]; marked: boolean }) => {
      const { data, error } = await api.POST('/api/v1/library/declutter/mark-batch', {
        body: { tmdb_ids: tmdbIds, marked },
      })
      if (error) throw new Error(errorMessage(error))
      return new Set(data.tmdb_ids)
    },
    onSuccess: (marked) => queryClient.setQueryData(['declutter', 'marked'], marked),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['declutter'] })
      queryClient.invalidateQueries({ queryKey: ['ratings'] })
    },
  })
}

/** Rate multiple films at once with a single reaction. */
export function useBatchReaction() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbIds,
      reaction,
      watched = true,
    }: {
      tmdbIds: number[]
      reaction: Reaction | null
      watched?: boolean
    }) => {
      const { data, error } = await api.POST('/api/v1/titles/batch/reaction', {
        body: { tmdb_ids: tmdbIds, reaction, watched },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['ratings'] })
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['together', 'picks'] })
      queryClient.invalidateQueries({ queryKey: ['taste'] })
      queryClient.invalidateQueries({ queryKey: ['person'] })
      queryClient.invalidateQueries({ queryKey: ['reaction'] })
      queryClient.invalidateQueries({ queryKey: ['title'] })
      queryClient.invalidateQueries({ queryKey: ['outliers'] })
      queryClient.invalidateQueries({ queryKey: ['declutter'] })
    },
  })
}

/** Add or remove multiple films on the user's or household group's shortlist. */
export function useBatchShortlist() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      tmdbIds,
      save,
      scope = 'user',
    }: {
      tmdbIds: number[]
      save: boolean
      scope?: 'user' | 'group'
    }) => {
      const { data, error } = await api.POST('/api/v1/titles/batch/shortlist', {
        body: { tmdb_ids: tmdbIds, save, scope },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      queryClient.invalidateQueries({ queryKey: ['together', 'picks'] })
      queryClient.invalidateQueries({ queryKey: ['radarr', 'shortlist'] })
      queryClient.invalidateQueries({ queryKey: ['title'] })
    },
  })
}

/** Queue multiple films for download in Radarr. */
export function useBatchRadarrDownload() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ tmdbIds }: { tmdbIds: number[] }) => {
      const { data, error } = await api.POST('/api/v1/titles/batch/radarr', {
        body: { tmdb_ids: tmdbIds },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['radarr'] })
      queryClient.invalidateQueries({ queryKey: ['title'] })
    },
  })
}

