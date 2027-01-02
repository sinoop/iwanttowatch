import type {
  AudienceReception,
  ChildProfile,
  ContentAdvisoryItem,
  FamilyWatchability,
  Me,
  MovieSeries,
  OutlierTitle,
  Reaction,
  RelatedFilms,
  SeriesFilm,
  TitleDetail,
} from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ClashPlayground } from './ClashPlayground'
import {
  api,
  errorMessage,
  facts,
  fetchTitleDetail,
  formatReleaseDate,
  ratingToReaction,
  refreshAfterReaction,
  shortlistOverrideKey,
  titleQueryKey,
  type MediaType,
  type TitlePreview,
  useAssignToChild,
  useChildren,
  useDeclutterMarked,
  useMarkForDeclutter,
  useReaction,
  useServerSettings,
  useShortlist,
} from './api'
import { RatingHeaderDock, ReactionBadge, ReactionIcon, SentimentTagsCard } from './RateDialog'
import { JellyfinLogo, JustWatchCredit, ProviderLogo } from './Streaming'
import { segmentedBadgeClass, segmentedTabClass } from './tabs'
import { Button, ErrorText, Poster, TypeBadge } from './ui'
import { TagIcon } from './TagIcon'
import PersonDialog from './PersonDialog'
import { TrashIcon } from './settings/SettingsLayout'

export type TitleTab = 'details' | 'tags' | 'cast' | 'series' | 'remakes' | 'family' | 'reception' | 'watch'

export interface OutlierReviewContext {
  items: OutlierTitle[]
  totalCount: number
  index: number
  confirmedIds: ReadonlySet<number>
  onIndexChange: (nextIndex: number) => void
  onMarkConfirmed: (tmdbId: number) => void
}

/** A film's details: why it was suggested, who made it, and where to watch it. */
export default function TitleDialog({
  tmdbId,
  mediaType = 'movie',
  onClose,
  initialTab = 'details',
  outlierReview,
}: {
  tmdbId: number | null
  // Whether tmdbId is a movie or a TV series (TMDb ids overlap between the two).
  mediaType?: MediaType
  onClose: () => void
  initialTab?: TitleTab
  outlierReview?: OutlierReviewContext
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const queryClient = useQueryClient()
  // Where Back returns to: a film, and the person popup open over it, if any.
  const [history, setHistory] = useState<{ tmdbId: number; mediaType: MediaType; personId: number | null }[]>([])
  const [activeId, setActiveId] = useState<number | null>(tmdbId)
  const [activeMediaType, setActiveMediaType] = useState<MediaType>(mediaType)
  const [prevTmdbId, setPrevTmdbId] = useState<number | null>(tmdbId)
  const [prevMediaType, setPrevMediaType] = useState<MediaType>(mediaType)
  const [searchingTitle, setSearchingTitle] = useState<string | null>(null)
  const [personId, setPersonId] = useState<number | null>(null)

  if (tmdbId !== prevTmdbId || mediaType !== prevMediaType) {
    setPrevTmdbId(tmdbId)
    setPrevMediaType(mediaType)
    setActiveId(tmdbId)
    setActiveMediaType(mediaType)
    setHistory([])
  }

  useEffect(() => {
    if (tmdbId !== null) dialog.current?.showModal()
    else dialog.current?.close()
  }, [tmdbId])

  const handleSelectFilm = async (filmName: string) => {
    setSearchingTitle(filmName)
    try {
      const cleanName = filmName.replace(/\s*\(\d{4}\)/, '').trim()
      const { data, error } = await api.GET('/api/v1/catalog/search', {
        params: { query: { query: cleanName || filmName } },
      })
      if (!error && data && data.length > 0) {
        openFilm(data[0].tmdb_id, data[0].media_type ?? 'movie')
        return
      }
    } catch {
      // Fallback
    } finally {
      setSearchingTitle(null)
    }
    window.open(`https://www.themoviedb.org/search?query=${encodeURIComponent(filmName)}`, '_blank')
  }

  const openFilm = (newTmdbId: number, newMediaType: MediaType = 'movie') => {
    if (activeId !== null) {
      setHistory((prev) => [...prev, { tmdbId: activeId, mediaType: activeMediaType, personId }])
    }
    setPersonId(null)
    setActiveId(newTmdbId)
    setActiveMediaType(newMediaType)
  }

  const handleBack = () => {
    const previous = history.at(-1)
    if (!previous) return
    setHistory(history.slice(0, -1))
    setActiveId(previous.tmdbId)
    setActiveMediaType(previous.mediaType)
    setPersonId(previous.personId)
  }

  const activeTitle =
    activeId !== null
      ? queryClient.getQueryData<TitleDetail>(titleQueryKey(activeId, activeMediaType))?.title
      : undefined

  const currentOutlier = outlierReview?.items[outlierReview.index]
  const activeOutlier =
    currentOutlier && history.length === 0 && activeId === currentOutlier.tmdb_id
      ? currentOutlier
      : undefined
  const activeInitialTab: TitleTab = history.length === 0 ? initialTab : 'details'

  const handleOutlierStep = (nextIndex: number) => {
    if (!outlierReview) return
    if (nextIndex < 0) return
    if (nextIndex >= outlierReview.items.length) {
      dialog.current?.close()
      return
    }
    setHistory([])
    setPersonId(null)
    outlierReview.onIndexChange(nextIndex)
  }

  return (
    <>
      <dialog
        ref={dialog}
        onClose={onClose}
        onClick={(e) => e.target === dialog.current && dialog.current.close()}
        aria-label={outlierReview ? 'Review Outliers' : 'Film details'}
        className="m-auto open:flex h-[calc(100dvh-1rem)] max-h-none w-[calc(100vw-1rem)] max-w-none flex-col sm:h-[min(88dvh,56rem)] sm:w-[min(90vw,76rem)] overflow-hidden rounded-2xl border border-white/10 bg-[#11141b] p-0 text-[#e7e9ee] shadow-2xl backdrop:bg-black/70"
      >
        {outlierReview && currentOutlier && (
          <OutlierStepperBar
            index={outlierReview.index}
            total={outlierReview.items.length}
            totalCount={outlierReview.totalCount}
            isConfirmed={outlierReview.confirmedIds.has(currentOutlier.tmdb_id)}
            onPrev={() => handleOutlierStep(outlierReview.index - 1)}
            onNext={() => handleOutlierStep(outlierReview.index + 1)}
          />
        )}
        {activeId !== null && (
          <Details
            key={`${activeMediaType}:${activeId}`}
            tmdbId={activeId}
            mediaType={activeMediaType}
            initialTab={activeInitialTab}
            outlierItem={activeOutlier}
            outlierConfirmed={activeOutlier ? outlierReview?.confirmedIds.has(activeOutlier.tmdb_id) : false}
            onOutlierConfirmed={
              activeOutlier && outlierReview
                ? () => outlierReview.onMarkConfirmed(activeOutlier.tmdb_id)
                : undefined
            }
            onClose={() => dialog.current?.close()}
            onSelectFilm={handleSelectFilm}
            onOpenFilm={openFilm}
            onSelectPerson={(pid) => setPersonId(pid)}
            onBack={history.length > 0 ? handleBack : undefined}
            searchingTitle={searchingTitle}
          />
        )}
      </dialog>
      <PersonDialog
        personId={personId}
        onClose={() => setPersonId(null)}
        onSelectFilm={openFilm}
        onBack={() => setPersonId(null)}
        backLabel={activeTitle}
      />
    </>
  )
}

function trailerHref(film: TitleDetail): { url: string; direct: boolean } {
  if (film.trailer_url) {
    return { url: film.trailer_url, direct: true }
  }
  const query = [film.title, film.year, 'trailer'].filter(Boolean).join(' ')
  return {
    url: `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    direct: false,
  }
}

function YouTubeIcon({ className = 'size-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z" />
    </svg>
  )
}

function StreamingDock({
  film,
  onNavigateToWhereToWatch,
}: {
  film: TitleDetail
  onNavigateToWhereToWatch: () => void
}) {
  const queryClient = useQueryClient()
  const me = queryClient.getQueryData<Me>(['me'])
  const { availability } = film
  const isTv = film.media_type === 'tv'
  const download = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/radarr', {
        params: { path: { tmdb_id: film.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['title-radarr', film.tmdb_id], data)
      queryClient.setQueryData<TitleDetail>(['title', film.tmdb_id], (current) =>
        current ? { ...current, radarr: data } : current,
      )
    },
  })
  const sonarrQuery = useQuery({
    queryKey: ['title-sonarr', film.tmdb_id],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/sonarr', {
        params: { path: { tmdb_id: film.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: isTv && !me?.is_child,
    staleTime: 30_000,
  })
  const sonarrDownload = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/sonarr', {
        params: { path: { tmdb_id: film.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['title-sonarr', film.tmdb_id], data)
    },
  })

  const streamingItems: Array<{
    id: string
    name: string
    element: React.ReactNode
  }> = []

  if (availability.on_jellyfin) {
    streamingItems.push({
      id: 'jellyfin',
      name: 'Jellyfin',
      element: film.jellyfin_url ? (
        <a
          href={film.jellyfin_url}
          target="_blank"
          rel="noreferrer"
          title="Play on Jellyfin"
          aria-label="Play on Jellyfin"
          className="flex size-7 items-center justify-center rounded-lg bg-violet-600/20 p-1 transition-colors hover:bg-violet-600/40"
        >
          <JellyfinLogo className="size-full rounded-md" />
        </a>
      ) : (
        <div
          title="On Jellyfin"
          aria-label="On Jellyfin"
          className="flex size-7 items-center justify-center rounded-lg bg-violet-600/20 p-1"
        >
          <JellyfinLogo className="size-full rounded-md" />
        </div>
      ),
    })
  }

  const seenProviders = new Set<number>()
  for (const offer of availability.offers) {
    if (!seenProviders.has(offer.provider_id)) {
      seenProviders.add(offer.provider_id)
      streamingItems.push({
        id: `offer-${offer.provider_id}`,
        name: offer.name,
        element: (
          <div
            title={`Stream on ${offer.name}`}
            aria-label={`Stream on ${offer.name}`}
            className="flex size-7 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-white/5 shadow-sm"
          >
            <ProviderLogo path={offer.logo_path} name={offer.name} className="size-full object-cover" />
          </div>
        ),
      })
    }
  }

  if (streamingItems.length === 0) {
    if (isTv && sonarrQuery.data?.configured) {
      if (sonarrQuery.data.has_file) {
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            ✓ Downloaded
          </span>
        )
      }
      if (sonarrQuery.data.monitored || sonarrQuery.data.in_sonarr) {
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300">
            ⏳ In Sonarr
          </span>
        )
      }
      return (
        <button
          type="button"
          disabled={sonarrDownload.isPending || me?.is_child || !sonarrQuery.data.tvdb_id}
          onClick={() => sonarrDownload.mutate()}
          className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
        >
          <DownloadIcon className="size-3.5" />
          <span>{sonarrDownload.isPending ? 'Requesting…' : 'Sonarr download'}</span>
        </button>
      )
    }
    if (!isTv && film.radarr?.configured) {
      if (film.radarr.has_file) {
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            ✓ Downloaded
          </span>
        )
      }
      if (film.radarr.monitored) {
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300">
            ⏳ In Radarr
          </span>
        )
      }
      return (
        <button
          type="button"
          disabled={download.isPending || me?.is_child}
          onClick={() => download.mutate()}
          className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 disabled:opacity-50"
        >
          <DownloadIcon className="size-3.5" />
          <span>{download.isPending ? 'Requesting…' : 'Radarr download'}</span>
        </button>
      )
    }

    return (
      <span className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-xs text-white/40">
        Not streaming
      </span>
    )
  }

  const MAX_VISIBLE = 4
  const hasOverflow = streamingItems.length > MAX_VISIBLE
  const visible = hasOverflow ? streamingItems.slice(0, 3) : streamingItems
  const overflowCount = streamingItems.length - 3
  const overflowNames = streamingItems.slice(3).map((s) => s.name).join(', ')

  return (
    <div className="flex items-center gap-1.5" aria-label="Available streaming services">
      {visible.map((item) => (
        <span key={item.id}>{item.element}</span>
      ))}
      {hasOverflow && (
        <button
          type="button"
          onClick={onNavigateToWhereToWatch}
          title={`+${overflowCount} more: ${overflowNames}. Click to view all.`}
          aria-label={`+${overflowCount} more services. Click to view all.`}
          className="flex size-7 items-center justify-center rounded-lg border border-white/10 bg-white/10 text-[11px] font-bold text-white/80 transition-colors hover:bg-white/20"
        >
          +{overflowCount}
        </button>
      )}
    </div>
  )
}

const BACKDROP_BASE = 'https://image.tmdb.org/t/p/w1280'

function HeaderBackdrop({ path }: { path?: string | null }) {
  const [failed, setFailed] = useState(false)
  if (!path || failed) return null
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 hidden overflow-hidden sm:block"
    >
      <img
        src={BACKDROP_BASE + path}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover object-center opacity-70"
      />
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(90deg, #11141b 0%, #11141b 28%, rgba(17,20,27,0.38) 52%, rgba(17,20,27,0.48) 72%, rgba(17,20,27,0.92) 89%, #11141b 100%)',
        }}
      />
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(180deg, rgba(17,20,27,0.28) 0%, rgba(17,20,27,0.12) 55%, #11141b 100%)',
        }}
      />
    </div>
  )
}

function TitleSkeleton({
  preview,
  shortlisted = false,
  onShortlist,
  onClose,
  onBack,
}: {
  preview?: TitlePreview
  shortlisted?: boolean
  onShortlist: () => void
  onClose: () => void
  onBack?: () => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-white/10 bg-[#11141b] p-4 sm:p-5">
        {onBack && (
          <Button
            variant="ghost"
            onClick={onBack}
            className="mb-3 px-2 py-0.5 text-xs text-white/70 hover:text-white"
          >
            ← Back
          </Button>
        )}
        <div className="flex items-start justify-between gap-3 sm:gap-4">
          <div className="flex min-w-0 gap-3 sm:gap-4">
            <div className="w-16 shrink-0 sm:w-20">
              {preview ? (
                <Poster path={preview.poster_path ?? null} title={preview.title} />
              ) : (
                <div className="aspect-[2/3] w-full animate-pulse rounded-lg bg-white/10" />
              )}
            </div>
            <div className="min-w-0">
              {preview ? (
                <>
                  <h2 className="line-clamp-2 text-base font-bold leading-tight text-white sm:text-xl">
                    {preview.title}
                  </h2>
                  {(preview.release_date || preview.year || preview.status) && (
                    <p className="mt-1 text-xs text-white/55 sm:text-sm">
                      {[formatReleaseDate(preview.release_date, preview.year), preview.status]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                  {(preview.match !== null && preview.match !== undefined) || preview.imdb ? (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {preview.match !== null && preview.match !== undefined && (
                        <MatchBadge match={preview.match} />
                      )}
                      {preview.imdb && <ImdbBadge imdb={preview.imdb} showVotes />}
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="space-y-2.5 pt-1">
                  <div className="h-5 w-48 animate-pulse rounded bg-white/10" />
                  <div className="h-3.5 w-28 animate-pulse rounded bg-white/10" />
                  <div className="h-5 w-24 animate-pulse rounded-full bg-white/10" />
                </div>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                aria-pressed={shortlisted}
                onClick={onShortlist}
                title={shortlisted ? 'On your shortlist' : 'Add to shortlist'}
                aria-label={shortlisted ? 'On your shortlist' : 'Add to shortlist'}
                className={`flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  shortlisted
                    ? 'border-accent/40 bg-accent/15 text-accent-strong'
                    : 'border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:text-white'
                }`}
              >
                <BookmarkIcon filled={shortlisted} className="size-3.5" />
                <span className="hidden sm:inline">
                  {shortlisted ? 'Shortlisted' : 'Shortlist'}
                </span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
                className="flex size-7 items-center justify-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white"
              >
                <svg viewBox="0 0 20 20" fill="currentColor" className="size-4" aria-hidden="true">
                  <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                </svg>
              </button>
            </div>
            <div className="h-7 w-28 animate-pulse rounded-full bg-white/10" />
          </div>
        </div>
        <div className="mt-4 flex gap-2">
          <div className="h-8 w-20 animate-pulse rounded-xl bg-white/10" />
          <div className="h-8 w-28 animate-pulse rounded-xl bg-white/10" />
          <div className="h-8 w-28 animate-pulse rounded-xl bg-white/10" />
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
        <div className="space-y-2">
          <div className="h-3.5 w-full animate-pulse rounded bg-white/10" />
          <div className="h-3.5 w-11/12 animate-pulse rounded bg-white/10" />
          <div className="h-3.5 w-3/4 animate-pulse rounded bg-white/10" />
        </div>
        <div className="flex flex-wrap gap-1.5 pt-1">
          <div className="h-6 w-16 animate-pulse rounded-full bg-white/10" />
          <div className="h-6 w-20 animate-pulse rounded-full bg-white/10" />
          <div className="h-6 w-14 animate-pulse rounded-full bg-white/10" />
        </div>
        <div className="h-12 w-full animate-pulse rounded-xl bg-white/5" />
      </div>
    </div>
  )
}

function Details({
  tmdbId,
  mediaType = 'movie',
  initialTab = 'details',
  outlierItem,
  outlierConfirmed = false,
  onOutlierConfirmed,
  onClose,
  onSelectFilm,
  onOpenFilm,
  onSelectPerson,
  onBack,
  searchingTitle,
}: {
  tmdbId: number
  mediaType?: MediaType
  initialTab?: TitleTab
  outlierItem?: OutlierTitle
  outlierConfirmed?: boolean
  onOutlierConfirmed?: () => void
  onClose: () => void
  onSelectFilm?: (title: string) => void
  onOpenFilm: (tmdbId: number, mediaType?: MediaType) => void
  onSelectPerson?: (personId: number) => void
  onBack?: () => void
  searchingTitle?: string | null
}) {
  const isMovie = mediaType === 'movie'
  const titleKey = titleQueryKey(tmdbId, mediaType)
  const queryClient = useQueryClient()
  const me = queryClient.getQueryData<Me>(['me'])
  const children = useChildren(!me?.is_child)
  const settings = useServerSettings()
  const llmConfigured = (settings.data?.llm.order.length ?? 0) > 0
  const shortlist = useShortlist()
  const [activeTab, setActiveTab] = useState<TitleTab>(initialTab)
  const [realStoryOpen, setRealStoryOpen] = useState(false)
  const reaction = useReaction(tmdbId, mediaType)
  const confirmOutlier = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/api/v1/ratings/outliers/{tmdb_id}/confirm', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: () => {
      onOutlierConfirmed?.()
    },
  })
  const handleOutlierChanged = outlierItem
    ? () => {
        if (!outlierConfirmed && !confirmOutlier.isPending) {
          confirmOutlier.mutate()
        }
      }
    : undefined
  const bodyRef = useRef<HTMLDivElement>(null)
  const mobileScrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const title = useQuery({
    queryKey: titleKey,
    queryFn: () => fetchTitleDetail(tmdbId, mediaType),
    staleTime: 60_000,
  })
  const radarrQuery = useQuery({
    queryKey: ['title-radarr', tmdbId],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/radarr', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: !me?.is_child && isMovie,
    staleTime: 30_000,
  })
  const related = useQuery({
    queryKey: ['title-remakes', tmdbId],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/remakes', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: isMovie,
    staleTime: 60 * 60_000,
  })
  const series = useQuery({
    queryKey: ['title-series', tmdbId],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/series', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: isMovie && Boolean(title.data?.collection),
    staleTime: 60 * 60_000,
  })
  const shortlistOverride = useQuery<boolean | null>({
    queryKey: shortlistOverrideKey(tmdbId, mediaType),
    queryFn: () => null,
    enabled: false,
    initialData: null,
  })
  const [pendingPurposes, setPendingPurposes] = useState<Set<'why' | 'watchability' | 'reception'>>(
    () => new Set(),
  )
  const aiAnalysis = useMutation({
    mutationFn: async ({
      force,
      needWhy,
      needWatchability,
      needReception,
    }: {
      force: boolean
      needWhy: boolean
      needWatchability: boolean
      needReception: boolean
    }) => {
      const steps: ('why' | 'watchability' | 'reception')[] = []
      if (needWhy) steps.push('why')
      if (needWatchability) steps.push('watchability')
      if (needReception) steps.push('reception')
      setPendingPurposes(new Set(steps))

      let latest: TitleDetail | undefined
      const errors: string[] = []
      const clearStep = (step: 'why' | 'watchability' | 'reception') =>
        setPendingPurposes((prev) => {
          const next = new Set(prev)
          next.delete(step)
          return next
        })

      try {
        if (needWhy) {
          const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/why', {
            params: {
              path: { tmdb_id: tmdbId },
              query: { force, media_type: mediaType },
            },
          })
          clearStep('why')
          if (error) {
            errors.push(errorMessage(error))
          } else if (data) {
            latest = data
            queryClient.setQueryData(titleKey, data)
          }
        }
        if (needWatchability && (force || !latest?.family_watchability)) {
          const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/watchability', {
            params: {
              path: { tmdb_id: tmdbId },
              query: { force, media_type: mediaType },
            },
          })
          clearStep('watchability')
          if (error) {
            errors.push(errorMessage(error))
          } else if (data) {
            latest = data
            queryClient.setQueryData(titleKey, data)
          }
        } else {
          clearStep('watchability')
        }
        if (needReception && (force || !latest?.audience_reception)) {
          const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/reception', {
            params: {
              path: { tmdb_id: tmdbId },
              query: { force, media_type: mediaType },
            },
          })
          clearStep('reception')
          if (error) {
            errors.push(errorMessage(error))
          } else if (data) {
            latest = data
            queryClient.setQueryData(titleKey, data)
          }
        } else {
          clearStep('reception')
        }
      } finally {
        setPendingPurposes(new Set())
      }

      if (errors.length > 0) throw new Error(errors.join(' · '))
      if (!latest) throw new Error('No AI analysis returned.')
      return latest
    },
    onSuccess: (data) => queryClient.setQueryData(titleKey, data),
  })
  const disabledPurposes = new Set(settings.data?.llm.disabled_purposes ?? [])
  const whyEnabled = llmConfigured && !disabledPurposes.has('why')
  const watchabilityEnabled = llmConfigured && !disabledPurposes.has('watchability')
  const receptionEnabled = llmConfigured && !disabledPurposes.has('reception')
  const anyPopupAiEnabled = whyEnabled || watchabilityEnabled || receptionEnabled
  const autoAnalyzeEnabled = Boolean(settings.data?.ai_auto_analyze)
  const autoTriggeredRef = useRef(false)
  const mutateAiAnalysis = aiAnalysis.mutate
  useEffect(() => {
    const filmData = title.data
    if (outlierItem && activeTab === 'tags') return
    if (autoTriggeredRef.current || !autoAnalyzeEnabled || !anyPopupAiEnabled || !filmData) return
    if (filmData.tmdb_id !== tmdbId) return
    const missingWhy = whyEnabled && !filmData.explanation
    const missingWatchability = watchabilityEnabled && !filmData.family_watchability
    const missingReception = receptionEnabled && !filmData.audience_reception
    if (!missingWhy && !missingWatchability && !missingReception) return
    if (aiAnalysis.isPending || aiAnalysis.isSuccess || aiAnalysis.isError) return
    autoTriggeredRef.current = true
    mutateAiAnalysis({
      force: false,
      needWhy: missingWhy,
      needWatchability: missingWatchability,
      needReception: missingReception,
    })
  }, [
    outlierItem,
    activeTab,
    autoAnalyzeEnabled,
    anyPopupAiEnabled,
    whyEnabled,
    watchabilityEnabled,
    receptionEnabled,
    title.data,
    tmdbId,
    aiAnalysis.isPending,
    aiAnalysis.isSuccess,
    aiAnalysis.isError,
    mutateAiAnalysis,
  ])
  const selectTab = (tab: TitleTab) => {
    setActiveTab(tab)
    bodyRef.current?.scrollTo({ top: 0 })
    if (
      mobileScrollRef.current &&
      headerRef.current &&
      mobileScrollRef.current.scrollTop > headerRef.current.offsetHeight
    ) {
      mobileScrollRef.current.scrollTo({ top: headerRef.current.offsetHeight })
    }
  }
  if (title.error) {
    return (
      <div className="space-y-4 p-6">
        <ErrorText>{title.error.message}</ErrorText>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    )
  }
  const preview = queryClient.getQueryData<TitlePreview>(['title-preview', tmdbId])
  if (!title.data) {
    const skeletonShortlisted = shortlistOverride.data ?? preview?.shortlisted ?? false
    return (
      <TitleSkeleton
        preview={preview}
        shortlisted={skeletonShortlisted}
        onShortlist={() => shortlist.mutate({ tmdbId, mediaType, save: !skeletonShortlisted })}
        onClose={onClose}
        onBack={onBack}
      />
    )
  }
  const baseFilm: TitleDetail =
    radarrQuery.data?.configured ? { ...title.data, radarr: radarrQuery.data } : title.data
  const film: TitleDetail =
    shortlistOverride.data !== null && shortlistOverride.data !== undefined
      ? { ...baseFilm, shortlisted: shortlistOverride.data }
      : baseFilm
  const trailer = trailerHref(film)
  const watchOptionCount =
    (film.availability.on_jellyfin ? 1 : 0) +
    new Set(film.availability.offers.map((offer) => offer.provider_id)).size
  const originals = related.data?.originals ?? []
  const remakes = related.data?.remakes ?? []
  const hasRelated = originals.length > 0 || remakes.length > 0
  const seriesParts = series.data?.parts ?? []
  const hasOtherSeriesFilms = seriesParts.some((p) => !p.is_current)
  const hasSeries = Boolean(film.collection) && (series.isPending || hasOtherSeriesFilms)
  const seriesName = series.data?.name ?? film.collection?.name ?? 'Movie Series'
  const currentSeriesIndex = seriesParts.findIndex((p) => p.is_current)
  const seriesChipLabel =
    seriesParts.length > 1 && currentSeriesIndex >= 0
      ? `Part ${currentSeriesIndex + 1} of ${seriesParts.length} · ${seriesName}`
      : seriesParts.length > 1
        ? `${seriesName} · ${seriesParts.length} films`
        : seriesName
  const realStory = parseThemesNote(film.themes_note).realStory
  const hasExplanation = Boolean(film.explanation)
  const hasWatchability = Boolean(film.family_watchability)
  const hasReception = Boolean(film.audience_reception)
  const hasAllAi =
    (!whyEnabled || hasExplanation) &&
    (!watchabilityEnabled || hasWatchability) &&
    (!receptionEnabled || hasReception)
  const whyPending = pendingPurposes.has('why')
  const watchabilityPending = pendingPurposes.has('watchability')
  const receptionPending = pendingPurposes.has('reception')
  const receptionMeta = film.audience_reception
    ? RECEPTION_META[film.audience_reception.consensus]
    : null
  const familyScoreBadgeClass = film.family_watchability
    ? film.family_watchability.score >= 8
      ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
      : film.family_watchability.score >= 5
        ? 'border border-amber-500/40 bg-amber-500/15 text-amber-300'
        : 'border border-rose-500/40 bg-rose-500/15 text-rose-300'
    : ''
  const hasPeople = film.directors.length > 0 || film.cast.length > 0
  const tagCount = reaction.film?.reaction ? reaction.film.tags.length : 0
  const tabs: { id: TitleTab; label: string; badge?: React.ReactNode }[] = [
    { id: 'details', label: 'Details' },
    {
      id: 'tags',
      label: 'Tags',
      badge:
        tagCount > 0 ? (
          <span className={segmentedBadgeClass({ active: activeTab === 'tags', size: 'xs' })}>
            {tagCount}
          </span>
        ) : outlierItem ? (
          <span
            className={segmentedBadgeClass({
              active: activeTab === 'tags',
              variant: 'accent',
              size: 'xs',
            })}
          >
            Outlier
          </span>
        ) : null,
    },
    ...(hasPeople ? [{ id: 'cast' as const, label: 'Cast & Crew' }] : []),
    ...(hasSeries
      ? [
          {
            id: 'series' as const,
            label: 'Movie Series',
            badge:
              seriesParts.length > 1 ? (
                <span className={segmentedBadgeClass({ active: activeTab === 'series', size: 'xs' })}>
                  {seriesParts.length}
                </span>
              ) : series.isPending ? (
                <span aria-hidden="true" className="size-2 shrink-0 animate-pulse rounded-full bg-sky-400" />
              ) : null,
          },
        ]
      : []),
    ...(hasRelated
      ? [
          {
            id: 'remakes' as const,
            label: 'Remake & Original',
            badge: (
              <span className={segmentedBadgeClass({ active: activeTab === 'remakes', size: 'xs' })}>
                {originals.length + remakes.length}
              </span>
            ),
          },
        ]
      : []),
    {
      id: 'family',
      label: 'Family Watchability',
      badge: film.family_watchability ? (
        <span
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums ${familyScoreBadgeClass}`}
        >
          {film.family_watchability.score}/10
        </span>
      ) : watchabilityPending ? (
        <span aria-hidden="true" className="size-2 shrink-0 animate-pulse rounded-full bg-accent" />
      ) : null,
    },
    {
      id: 'reception',
      label: 'What People Say',
      badge: receptionMeta ? (
        <span
          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${receptionMeta.badgeClass}`}
        >
          {receptionMeta.pill}
        </span>
      ) : receptionPending ? (
        <span aria-hidden="true" className="size-2 shrink-0 animate-pulse rounded-full bg-accent" />
      ) : null,
    },
    {
      id: 'watch',
      label: 'Where to Watch',
      badge: watchOptionCount > 0 && (
        <span className={segmentedBadgeClass({ active: activeTab === 'watch', size: 'xs' })}>
          {watchOptionCount}
        </span>
      ),
    },
  ]

  const runtimeShort = film.runtime
    ? film.runtime >= 60
      ? `${Math.floor(film.runtime / 60)}h ${film.runtime % 60}m`
      : `${film.runtime}m`
    : null
  const seasonsShort =
    film.media_type === 'tv' && film.number_of_seasons
      ? `${film.number_of_seasons} ${film.number_of_seasons === 1 ? 'season' : 'seasons'}`
      : null
  const mobileCompactFacts = [
    film.year ?? (film.status && film.status !== 'Released' ? film.status : null),
    seasonsShort,
    film.year && film.status && film.status !== 'Released' ? film.status : null,
    film.certificate,
    runtimeShort,
  ]
    .filter(Boolean)
    .join(' · ')

  const mobileScoreMatchColor =
    film.match !== null
      ? film.match >= 80
        ? 'text-emerald-400'
        : film.match >= 60
          ? 'text-accent'
          : 'text-white/70'
      : 'text-white/40'

  const mobileImdbColor = film.imdb
    ? film.imdb.rating >= 7.5
      ? 'text-emerald-400'
      : film.imdb.rating >= 6.0
        ? 'text-accent'
        : 'text-white/55'
    : 'text-white/55'

  const formatCompactVotes = (votes: number) =>
    votes >= 1_000_000
      ? `${(votes / 1_000_000).toFixed(1)}M`
      : votes >= 1_000
        ? `${Math.round(votes / 1_000)}k`
        : votes.toLocaleString()

  const hasMobileDetailsChips = Boolean(
    film.moods.length > 0 || film.genres.length > 0 || hasSeries || hasRelated || Boolean(realStory),
  )

  return (
    <div
      ref={mobileScrollRef}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain sm:overflow-hidden"
    >
      {/* Header (scrolls away cleanly on mobile; fixed on desktop) */}
      <div
        ref={headerRef}
        className="relative shrink-0 overflow-hidden border-b border-white/10 bg-[#11141b] px-3 py-2.5 sm:p-5 sm:pb-4"
      >
        <HeaderBackdrop path={film.backdrop_path} />
        <div className="relative z-10">
          {/* MOBILE TOP NAV BAR: Back on left, utility actions + close on right */}
          <div className="flex items-center justify-between gap-2 sm:hidden">
            {onBack ? (
              <Button
                variant="ghost"
                onClick={onBack}
                className="px-1.5 py-0.5 text-xs text-white/70 hover:text-white"
              >
                ← Back
              </Button>
            ) : (
              <span />
            )}

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-pressed={film.shortlisted}
                onClick={() => shortlist.mutate({ tmdbId, mediaType, save: !film.shortlisted })}
                title={film.shortlisted ? 'On your shortlist' : 'Add to shortlist'}
                aria-label={film.shortlisted ? 'On your shortlist' : 'Add to shortlist'}
                className={`flex size-7 items-center justify-center rounded-full border text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                  film.shortlisted
                    ? 'border-accent/40 bg-accent/15 text-accent-strong'
                    : 'border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:text-white'
                }`}
              >
                <BookmarkIcon filled={film.shortlisted} className="size-3.5" />
              </button>

              {isMovie && (
                <DeclutterMarkButton
                  tmdbId={tmdbId}
                  title={film.title}
                  onServer={film.availability.on_jellyfin || Boolean(film.radarr?.has_file)}
                />
              )}

              {isMovie && !me?.is_child && (children.data?.length ?? 0) > 0 && (
                <AssignToChildButton
                  tmdbId={tmdbId}
                  title={film.title}
                  assigned={film.assigned_children ?? []}
                  childProfiles={children.data ?? []}
                  compact
                />
              )}

              <button
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
                className="flex size-7 items-center justify-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white"
              >
                <svg viewBox="0 0 20 20" fill="currentColor" className="size-4" aria-hidden="true">
                  <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                </svg>
              </button>
            </div>
          </div>

          {/* MOBILE SPLIT-TOP HERO: Poster + Title + Facts + Trailer/Director (left) & Match/IMDb Card (top-right) */}
          <div className="mt-2 flex items-stretch gap-2 sm:hidden">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <div className="w-[56px] shrink-0">
                <Poster path={film.poster_path} title={film.title} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="line-clamp-2 text-[15.5px] font-bold leading-tight tracking-tight text-white">
                    {film.title}
                  </h2>
                  <TypeBadge type={film.item_type} />
                </div>
                {mobileCompactFacts && (
                  <p className="mt-0.5 truncate text-[10.5px] text-white/55 tabular-nums">
                    {mobileCompactFacts}
                  </p>
                )}
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  <a
                    href={trailer.url}
                    target="_blank"
                    rel="noreferrer"
                    title={trailer.direct ? 'Watch trailer on YouTube' : 'Search trailer on YouTube'}
                    aria-label={
                      trailer.direct
                        ? `Watch ${film.title} trailer on YouTube`
                        : `Search ${film.title} trailer on YouTube`
                    }
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-red-500/35 bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-200 transition-colors hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  >
                    <YouTubeIcon className="size-3 text-red-400" />
                    <span>Trailer</span>
                  </a>
                  {film.directors.slice(0, 1).map((p) => (
                    <PersonCreditChip key={p.id} person={p} onSelect={onSelectPerson} compact />
                  ))}
                </div>
              </div>
            </div>

            {(film.match !== null || Boolean(film.imdb)) && (
              <div className="flex w-[108px] shrink-0 flex-col justify-center gap-1.5 rounded-xl border border-white/10 bg-black/40 px-2.5 py-2 backdrop-blur-sm">
                {film.match !== null && (
                  <div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[8.5px] font-extrabold tracking-wider uppercase text-accent">
                        Match
                      </span>
                      <span className={`text-[11px] font-extrabold tabular-nums ${mobileScoreMatchColor}`}>
                        {film.match}%
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-accent to-emerald-400 transition-all"
                        style={{ width: `${Math.max(0, Math.min(100, film.match))}%` }}
                      />
                    </div>
                  </div>
                )}

                {film.match !== null && film.imdb && <div className="h-px bg-white/10" />}

                {film.imdb &&
                  (film.imdb.id ? (
                    <a
                      href={`https://www.imdb.com/title/${film.imdb.id}/`}
                      target="_blank"
                      rel="noreferrer"
                      title={`View on IMDb (${film.imdb.votes.toLocaleString()} votes)`}
                      aria-label={`IMDb rating ${film.imdb.rating.toFixed(1)}`}
                      className="flex items-center justify-between gap-1 text-[10px] tabular-nums transition-opacity hover:opacity-85"
                    >
                      <span className="rounded bg-[#f5c518] px-1 py-0.5 text-[7.5px] leading-none font-black text-black select-none">
                        IMDb
                      </span>
                      <span className={`font-extrabold ${mobileImdbColor}`}>
                        {film.imdb.rating.toFixed(1)}
                      </span>
                      {film.imdb.votes > 0 && (
                        <span className="text-[9px] text-white/45">
                          {formatCompactVotes(film.imdb.votes)}
                        </span>
                      )}
                    </a>
                  ) : (
                    <div
                      aria-label={`IMDb rating ${film.imdb.rating.toFixed(1)}`}
                      className="flex items-center justify-between gap-1 text-[10px] tabular-nums"
                    >
                      <span className="rounded bg-[#f5c518] px-1 py-0.5 text-[7.5px] leading-none font-black text-black select-none">
                        IMDb
                      </span>
                      <span className={`font-extrabold ${mobileImdbColor}`}>
                        {film.imdb.rating.toFixed(1)}
                      </span>
                      {film.imdb.votes > 0 && (
                        <span className="text-[9px] text-white/45">
                          {formatCompactVotes(film.imdb.votes)}
                        </span>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </div>

          {/* MOBILE COMPACT ACTION BAR: Streaming / Radarr + Rating Dock */}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/8 pt-2 sm:hidden">
            <StreamingDock
              film={film}
              onNavigateToWhereToWatch={() => selectTab('watch')}
            />
            <RatingHeaderDock tmdbId={tmdbId} mediaType={mediaType} onChanged={handleOutlierChanged} />
          </div>

          {/* DESKTOP HEADER (unchanged on sm:) */}
          <div className="hidden sm:block">
            {onBack && (
              <Button
                variant="ghost"
                onClick={onBack}
                className="mb-3 px-2 py-0.5 text-xs text-white/70 hover:text-white"
              >
                ← Back
              </Button>
            )}

            <div className="flex items-start justify-between gap-4">
              {/* Left: Poster + English Title + Facts + Badges + Chips/Related */}
              <div className="flex min-w-0 flex-1 gap-4">
                <div className="w-20 shrink-0">
                  <Poster path={film.poster_path} title={film.title} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="line-clamp-2 text-xl font-bold leading-tight text-white">
                        {film.title}
                      </h2>
                      <TypeBadge type={film.item_type} />
                      <a
                        href={trailer.url}
                        target="_blank"
                        rel="noreferrer"
                        title={trailer.direct ? 'Watch trailer on YouTube' : 'Search trailer on YouTube'}
                        aria-label={
                          trailer.direct
                            ? `Watch ${film.title} trailer on YouTube`
                            : `Search ${film.title} trailer on YouTube`
                        }
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-red-500/35 bg-red-500/15 px-2.5 py-0.5 text-xs font-medium text-red-200 transition-colors hover:bg-red-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <YouTubeIcon className="size-3.5 text-red-400" />
                        <span>Trailer</span>
                      </a>
                    </div>
                  </div>

                  <p className="mt-1 text-sm text-white/55">
                    {[
                      ...facts(film),
                      film.media_type === 'tv' && film.number_of_episodes ? `${film.number_of_episodes} ep` : null,
                      film.media_type === 'tv' && film.networks && film.networks.length > 0
                        ? film.networks.slice(0, 2).join(', ')
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>

                  {(film.match !== null || film.imdb || film.directors.length > 0) && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {film.match !== null && <MatchBadge match={film.match} />}
                      {film.imdb && <ImdbBadge imdb={film.imdb} isLink showVotes />}
                      {film.directors.map((p) => (
                        <PersonCreditChip key={p.id} person={p} onSelect={onSelectPerson} />
                      ))}
                    </div>
                  )}

                  <Chips genres={film.genres} moods={film.moods} className="mt-2" />
                  {(hasSeries || hasRelated || Boolean(realStory)) && (
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {hasSeries && (
                        <button
                          type="button"
                          onClick={() => selectTab('series')}
                          title={`View ${seriesName}`}
                          className="inline-flex max-w-full items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          <SeriesIcon className="size-3.5 shrink-0" />
                          <span className="truncate">{seriesChipLabel}</span>
                        </button>
                      )}
                      {hasRelated && (
                        <button
                          type="button"
                          onClick={() => selectTab('remakes')}
                          title={
                            related.data?.suggested_by_ai
                              ? 'Suggested by AI. Show remakes and original'
                              : 'Show remakes and original'
                          }
                          className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          <TagIcon tagId="remake" />
                          <span className="truncate">
                            {[
                              originals.length > 0 && `Remake of ${originals[0].title}`,
                              remakes.length > 0 && `Remade ${remakes.length}×`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                          {related.data?.suggested_by_ai && <SparkleIcon className="size-3 shrink-0" />}
                        </button>
                      )}
                      {realStory && (
                        <button
                          type="button"
                          aria-expanded={realStoryOpen}
                          onClick={() => setRealStoryOpen((open) => !open)}
                          title={realStory}
                          className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          <TagIcon tagId="real_story" />
                          <span>Real story</span>
                          <span className="text-[10px] opacity-70" aria-hidden="true">
                            {realStoryOpen ? '▲' : '▼'}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                  {realStory && realStoryOpen && (
                    <p className="mt-1.5 max-w-xl rounded-lg border border-emerald-500/25 bg-black/50 px-2.5 py-1.5 text-xs text-white/85 backdrop-blur-sm">
                      {realStory}
                    </p>
                  )}
                </div>
              </div>

              {/* Desktop Right: Actions, Streaming Dock, Rating Controls */}
              <div className="flex shrink-0 flex-col items-end gap-2.5">
                {/* Row 1: Actions Toolbar */}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={film.shortlisted}
                    onClick={() => shortlist.mutate({ tmdbId, mediaType, save: !film.shortlisted })}
                    title={film.shortlisted ? 'On your shortlist' : 'Add to shortlist'}
                    aria-label={film.shortlisted ? 'On your shortlist' : 'Add to shortlist'}
                    className={`flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                      film.shortlisted
                        ? 'border-accent/40 bg-accent/15 text-accent-strong'
                        : 'border-white/10 bg-white/5 text-white/70 hover:border-white/20 hover:text-white'
                    }`}
                  >
                    <BookmarkIcon filled={film.shortlisted} className="size-3.5" />
                    <span>{film.shortlisted ? 'Shortlisted' : 'Shortlist'}</span>
                  </button>

                  {isMovie && (
                    <DeclutterMarkButton
                      tmdbId={tmdbId}
                      title={film.title}
                      onServer={film.availability.on_jellyfin || Boolean(film.radarr?.has_file)}
                    />
                  )}

                  {isMovie && !me?.is_child && (children.data?.length ?? 0) > 0 && (
                    <AssignToChildButton
                      tmdbId={tmdbId}
                      title={film.title}
                      assigned={film.assigned_children ?? []}
                      childProfiles={children.data ?? []}
                      compact
                    />
                  )}

                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close dialog"
                    className="flex size-7 items-center justify-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <svg viewBox="0 0 20 20" fill="currentColor" className="size-4" aria-hidden="true">
                      <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                    </svg>
                  </button>
                </div>

                {/* Row 2: Streaming Dock + Rating Controls (merged on lg+ to fill wide header cleanly) */}
                <div className="flex flex-col items-end gap-2.5 lg:flex-row lg:items-center lg:gap-2.5 lg:pt-0.5">
                  <StreamingDock
                    film={film}
                    onNavigateToWhereToWatch={() => selectTab('watch')}
                  />
                  <span aria-hidden="true" className="hidden h-5 w-px bg-white/15 lg:block" />
                  <RatingHeaderDock tmdbId={tmdbId} mediaType={mediaType} onChanged={handleOutlierChanged} />
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-1 flex-col sm:min-h-0 sm:flex-row">
        {/* Section tabs: sticky row on phones, left rail from sm up */}
        <div className="sticky top-0 z-20 flex shrink-0 items-center gap-2 overflow-x-auto border-b border-white/10 bg-[#11141b]/95 p-2 backdrop-blur-md sm:static sm:w-60 sm:flex-col sm:items-stretch sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0 sm:bg-transparent sm:p-3 sm:backdrop-blur-none">
          <div role="tablist" aria-label="Movie popup sections" className="flex gap-1 sm:flex-col">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                id={`title-tab-${tab.id}`}
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`title-panel-${tab.id}`}
                onClick={() => selectTab(tab.id)}
                className={segmentedTabClass({
                  active: activeTab === tab.id,
                  size: 'sm',
                  className: 'min-w-0 justify-between',
                })}
              >
                <span className="min-w-0 truncate">{tab.label}</span>
                {tab.badge}
              </button>
            ))}
          </div>

          {anyPopupAiEnabled && (
            <button
              type="button"
              onClick={() =>
                aiAnalysis.mutate({
                  force: hasAllAi,
                  needWhy: whyEnabled && (hasAllAi || !hasExplanation),
                  needWatchability: watchabilityEnabled && (hasAllAi || !hasWatchability),
                  needReception: receptionEnabled && (hasAllAi || !hasReception),
                })
              }
              disabled={aiAnalysis.isPending}
              className={`inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-60 sm:mt-3 ${
                hasAllAi
                  ? 'border-white/10 bg-white/[0.04] text-white/75 hover:border-white/25 hover:bg-white/[0.08] hover:text-white'
                  : 'border-accent/40 bg-accent/15 text-accent-strong hover:bg-accent/25'
              }`}
            >
              {aiAnalysis.isPending ? (
                <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
              ) : (
                <SparkleIcon className="size-3.5" />
              )}
              <span>
                {aiAnalysis.isPending
                  ? hasAllAi
                    ? 'Re-analyzing…'
                    : 'Analyzing…'
                  : hasAllAi
                    ? 'Re-analyze with AI'
                    : 'Analyze with AI'}
              </span>
            </button>
          )}
        </div>

        {/* Body (unified scroll on mobile, inner scroll on desktop) */}
        <div ref={bodyRef} className="min-w-0 flex-1 space-y-4 p-3.5 sm:space-y-5 sm:overflow-y-auto sm:p-5">
          {aiAnalysis.error && (
            <div>
              <ErrorText>{aiAnalysis.error.message}</ErrorText>
            </div>
          )}

          {activeTab === 'details' && (
            <div
              role="tabpanel"
              id="title-panel-details"
              aria-labelledby="title-tab-details"
              className="space-y-3.5"
            >
              {/* Mobile-only secondary metadata strip (Option 3: keeps header slim across all tabs) */}
              {(hasMobileDetailsChips || film.directors.length > 1) && (
                <div className="space-y-1.5 sm:hidden">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {film.directors.slice(1).map((p) => (
                      <PersonCreditChip key={p.id} person={p} onSelect={onSelectPerson} compact />
                    ))}
                    <Chips genres={film.genres} moods={film.moods} />
                    {hasSeries && (
                      <button
                        type="button"
                        onClick={() => selectTab('series')}
                        title={`View ${seriesName}`}
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <SeriesIcon className="size-3 shrink-0" />
                        <span className="truncate">{seriesChipLabel}</span>
                      </button>
                    )}
                    {hasRelated && (
                      <button
                        type="button"
                        onClick={() => selectTab('remakes')}
                        title={
                          related.data?.suggested_by_ai
                            ? 'Suggested by AI. Show remakes and original'
                            : 'Show remakes and original'
                        }
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <TagIcon tagId="remake" />
                        <span className="truncate">
                          {[
                            originals.length > 0 && `Remake of ${originals[0].title}`,
                            remakes.length > 0 && `Remade ${remakes.length}×`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                        {related.data?.suggested_by_ai && <SparkleIcon className="size-3 shrink-0" />}
                      </button>
                    )}
                    {realStory && (
                      <button
                        type="button"
                        aria-expanded={realStoryOpen}
                        onClick={() => setRealStoryOpen((open) => !open)}
                        title={realStory}
                        className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                      >
                        <TagIcon tagId="real_story" />
                        <span>Real story</span>
                        <span className="text-[10px] opacity-70" aria-hidden="true">
                          {realStoryOpen ? '▲' : '▼'}
                        </span>
                      </button>
                    )}
                  </div>
                  {realStory && realStoryOpen && (
                    <p className="rounded-lg border border-emerald-500/25 bg-black/45 px-2.5 py-1.5 text-xs text-white/85">
                      {realStory}
                    </p>
                  )}
                </div>
              )}

              {/* Why & overview cards */}
              <WhySection
                film={film}
                isAnalyzing={whyPending}
                onSelectFilm={onSelectFilm}
                searchingTitle={searchingTitle}
              />

              {/* Clash section */}
              <ClashSection film={film} />
            </div>
          )}

          {activeTab === 'tags' && (
            <div role="tabpanel" id="title-panel-tags" aria-labelledby="title-tab-tags" className="space-y-4">
              {outlierItem && (
                <OutlierBanner
                  item={outlierItem}
                  isConfirmed={outlierConfirmed}
                  onConfirm={() => confirmOutlier.mutate()}
                  confirmPending={confirmOutlier.isPending}
                />
              )}
              {reaction.film?.reaction ? (
                <SentimentTagsCard tmdbId={tmdbId} mediaType={mediaType} onChanged={handleOutlierChanged} />
              ) : outlierItem && reaction.film?.watched ? (
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-center">
                  <p className="text-xs text-white/60">
                    Rating removed from taste modeling. Film remains marked as watched in your library.
                  </p>
                </div>
              ) : (
                <p className="text-sm text-white/55">
                  Rate this film with the buttons above to tag what worked for you and what didn’t.
                </p>
              )}
            </div>
          )}

          {activeTab === 'cast' && (
            <CastCrewPanel
              directors={film.media_type === 'tv' && film.creators && film.creators.length > 0 ? film.creators : film.directors}
              directorLabel={film.media_type === 'tv' ? 'Created by' : 'Directed by'}
              cast={film.cast}
              onSelectPerson={onSelectPerson}
            />
          )}

          {activeTab === 'series' && hasSeries && (
            <div
              role="tabpanel"
              id="title-panel-series"
              aria-labelledby="title-tab-series"
            >
              <MovieSeriesPanel
                series={series.data}
                fallbackName={film.collection?.name}
                isLoading={series.isPending}
                error={series.error?.message}
                onOpenFilm={onOpenFilm}
              />
            </div>
          )}

          {activeTab === 'remakes' && hasRelated && (
            <div
              role="tabpanel"
              id="title-panel-remakes"
              aria-labelledby="title-tab-remakes"
              className="space-y-5"
            >
              {related.data?.suggested_by_ai && (
                <p className="flex items-center gap-1.5 text-xs text-white/55">
                  <SparkleIcon className="size-3.5 shrink-0 text-accent" />
                  Suggested by AI, as Wikidata lists none. Each film was checked on TMDb, but
                  may still be wrong.
                </p>
              )}
              {originals.length > 0 && (
                <RelatedRow heading="Remake of" films={originals} onOpenFilm={onOpenFilm} />
              )}
              {remakes.length > 0 && (
                <RelatedRow
                  heading={remadeHeading(remakes, film.original_language)}
                  films={remakes}
                  onOpenFilm={onOpenFilm}
                />
              )}
            </div>
          )}

          {activeTab === 'family' && (
            <div
              role="tabpanel"
              id="title-panel-family"
              aria-labelledby="title-tab-family"
            >
              <FamilyWatchabilityTab
                film={film}
                llmConfigured={watchabilityEnabled}
                isAnalyzing={watchabilityPending}
              />
            </div>
          )}

          {activeTab === 'reception' && (
            <div
              role="tabpanel"
              id="title-panel-reception"
              aria-labelledby="title-tab-reception"
            >
              <WhatPeopleSayTab
                film={film}
                llmConfigured={receptionEnabled}
                isAnalyzing={receptionPending}
                onAnalyze={() =>
                  aiAnalysis.mutate({
                    force: false,
                    needWhy: false,
                    needWatchability: false,
                    needReception: receptionEnabled,
                  })
                }
              />
            </div>
          )}

          {activeTab === 'watch' && (
            <div
              role="tabpanel"
              id="title-panel-watch"
              aria-labelledby="title-tab-watch"
            >
              <WhereToWatch film={film} embedded />
            </div>
          )}

          {shortlist.error && (
            <div>
              <ErrorText>{shortlist.error.message}</ErrorText>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const languageName = new Intl.DisplayNames(['en'], { type: 'language' })

type RelatedFilm = RelatedFilms['remakes'][number]

function remadeHeading(remakes: RelatedFilm[], originalLanguage: string): string {
  const languages = new Set(remakes.map((r) => r.original_language).filter((l) => l !== originalLanguage))
  const times = `Remade ${remakes.length} ${remakes.length === 1 ? 'time' : 'times'}`
  if (languages.size === 0) return times
  return `${times}, in ${languages.size} other ${languages.size === 1 ? 'language' : 'languages'}`
}

function SeriesIcon({ className = 'size-3.5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="3" y="7" width="13" height="14" rx="2" />
      <path d="M7 7V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
    </svg>
  )
}

function MovieSeriesPanel({
  series,
  fallbackName,
  isLoading,
  error,
  onOpenFilm,
}: {
  series?: MovieSeries
  fallbackName?: string
  isLoading: boolean
  error?: string
  onOpenFilm: (tmdbId: number) => void
}) {
  if (error) {
    return <ErrorText>{error}</ErrorText>
  }
  if (isLoading && !series) {
    return (
      <div className="space-y-4">
        <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <div className="h-5 w-48 animate-pulse rounded bg-white/10" />
          <div className="h-3.5 w-full animate-pulse rounded bg-white/10" />
        </div>
        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="space-y-2">
              <div className="aspect-[2/3] w-full animate-pulse rounded-xl bg-white/10" />
              <div className="h-3.5 w-3/4 animate-pulse rounded bg-white/10" />
              <div className="h-3 w-1/3 animate-pulse rounded bg-white/10" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  const parts = series?.parts ?? []
  const heading = series?.name || fallbackName || 'Movie Series'
  const watchedCount = parts.filter((p) => Boolean(p.seen)).length
  const progressPct = parts.length > 0 ? Math.round((watchedCount / parts.length) * 100) : 0

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <SeriesIcon className="size-4 shrink-0 text-sky-300" />
            <h3 className="truncate text-base font-semibold text-white">{heading}</h3>
          </div>
          <div className="flex items-center gap-2 text-xs text-white/60 tabular-nums">
            <span>
              {parts.length} {parts.length === 1 ? 'film' : 'films'}
            </span>
            {watchedCount > 0 && (
              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                {watchedCount} of {parts.length} watched
              </span>
            )}
          </div>
        </div>
        {watchedCount > 0 && (
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-all"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
        {series?.overview && (
          <p className="mt-2.5 text-xs leading-relaxed text-white/65 sm:text-sm">
            {series.overview}
          </p>
        )}
      </div>

      <ul className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4">
        {parts.map((part, idx) => (
          <li key={part.tmdb_id}>
            <SeriesFilmCard part={part} order={idx + 1} onOpenFilm={onOpenFilm} />
          </li>
        ))}
      </ul>
    </div>
  )
}

const SERIES_REACTION_LABEL: Record<Reaction, string> = {
  loved: 'Loved',
  liked: 'Liked',
  okay: 'Okay',
  disliked: 'Disliked',
}

function SeriesFilmCard({
  part,
  order,
  onOpenFilm,
}: {
  part: SeriesFilm
  order: number
  onOpenFilm: (tmdbId: number) => void
}) {
  const reaction = part.seen?.reaction as Reaction | null | undefined
  const ratingLabel = part.imdb
    ? `IMDb ${part.imdb.rating.toFixed(1)}`
    : part.vote_average
      ? `★ ${part.vote_average.toFixed(1)}`
      : null
  const watchLabel = part.on_jellyfin
    ? 'Jellyfin'
    : (part.streaming_services?.[0] ?? null)

  const content = (
    <>
      <div
        className={`relative overflow-hidden rounded-xl border transition-all ${
          part.is_current
            ? 'border-accent/70 ring-2 ring-accent/60'
            : 'border-white/10 group-hover:border-accent/50'
        }`}
      >
        <Poster
          path={part.poster_path ?? null}
          title={part.title}
          className={part.is_current ? '' : 'transition-transform duration-200 group-hover:scale-[1.03]'}
        />
        <span className="absolute top-1.5 left-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white/90 tabular-nums backdrop-blur-sm">
          #{order}
        </span>
        <div className="absolute top-1.5 right-1.5 flex items-center gap-1">
          {part.is_current ? (
            <span className="rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-extrabold text-black shadow-sm">
              Current
            </span>
          ) : reaction ? (
            <ReactionBadge
              reaction={reaction}
              label={SERIES_REACTION_LABEL[reaction]}
              size="xs"
              className="bg-black/80 backdrop-blur-sm"
            />
          ) : part.seen ? (
            <ReactionBadge
              reaction="watched"
              label="Seen"
              size="xs"
              className="bg-black/80 backdrop-blur-sm"
            />
          ) : part.match !== null && part.match !== undefined ? (
            <span className="rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-accent tabular-nums backdrop-blur-sm">
              {part.match}%
            </span>
          ) : null}
        </div>
        {(watchLabel || part.shortlisted) && (
          <div className="absolute right-1.5 bottom-1.5 left-1.5 flex items-center justify-between gap-1">
            {watchLabel ? (
              <span className="truncate rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white/85 backdrop-blur-sm">
                {watchLabel}
              </span>
            ) : (
              <span />
            )}
            {part.shortlisted && (
              <span
                title="On your shortlist"
                className="flex size-5 shrink-0 items-center justify-center rounded-md bg-black/75 text-accent backdrop-blur-sm"
              >
                <BookmarkIcon filled className="size-3" />
              </span>
            )}
          </div>
        )}
      </div>
      <div className="mt-1.5 px-0.5">
        <p
          className={`line-clamp-2 text-xs leading-snug font-semibold ${
            part.is_current ? 'text-accent-strong' : 'text-white/90 group-hover:text-accent'
          }`}
        >
          {part.title}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-white/45 tabular-nums">
          <span>{part.year ?? 'Upcoming'}</span>
          {ratingLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span className={part.imdb ? 'text-[#f5c518]/90' : 'text-white/55'}>{ratingLabel}</span>
            </>
          )}
        </p>
      </div>
    </>
  )

  if (part.is_current) {
    return (
      <div aria-current="true" className="block w-full text-left">
        {content}
      </div>
    )
  }

  return (
    <button
      type="button"
      onClick={() => onOpenFilm(part.tmdb_id)}
      title={`View ${part.title}`}
      className="group block w-full rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {content}
    </button>
  )
}

/** A row of posters for related films, each opening that film. */
function RelatedRow({
  heading,
  films,
  onOpenFilm,
}: {
  heading: string
  films: RelatedFilm[]
  onOpenFilm: (tmdbId: number) => void
}) {
  return (
    <section>
      <h3 className="text-sm text-white/45">{heading}</h3>
      <ul className="mt-2 flex gap-3 overflow-x-auto pb-1">
        {films.map((r) => (
          <li key={r.tmdb_id} className="w-20 shrink-0">
            <button
              type="button"
              onClick={() => onOpenFilm(r.tmdb_id)}
              title={`View ${r.title}`}
              className="block w-full rounded-lg text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            >
              <Poster path={r.poster_path} title={r.title} className="transition-opacity hover:opacity-80" />
              <span className="mt-1 line-clamp-2 block break-words text-xs leading-tight text-white/85">{r.title}</span>
              <span className="block text-[11px] text-white/45">
                {[r.year, r.original_language && languageName.of(r.original_language)]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

const PERSON_AVATAR_BASE = 'https://image.tmdb.org/t/p/w185'
const PERSON_PHOTO_LARGE_BASE = 'https://image.tmdb.org/t/p/h632'

function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
  }
  return name.slice(0, 2).toUpperCase()
}

function PersonCreditChip({
  person,
  onSelect,
  compact = false,
}: {
  person: TitleDetail['directors'][number]
  onSelect?: (personId: number) => void
  compact?: boolean
}) {
  const [failed, setFailed] = useState(false)
  return (
    <button
      type="button"
      onClick={() => onSelect?.(person.id)}
      className={`inline-flex items-center rounded-full border border-white/10 bg-white/5 font-medium whitespace-nowrap text-white/90 transition-colors hover:border-accent/40 hover:bg-accent/10 hover:text-accent ${
        compact ? 'gap-1 py-0.5 pr-2 pl-0.5 text-[10.5px]' : 'gap-1.5 py-0.5 pr-2.5 pl-0.5 text-xs'
      }`}
    >
      <span
        className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-white/10 font-bold text-white/70 ${
          compact ? 'size-4 text-[7.5px]' : 'size-6 text-[9px]'
        }`}
      >
        {person.profile_path && !failed ? (
          <img
            src={`${PERSON_AVATAR_BASE}${person.profile_path}`}
            alt=""
            loading="lazy"
            onError={() => setFailed(true)}
            className="size-full object-cover object-top"
          />
        ) : (
          personInitials(person.name)
        )}
      </span>
      <span className="max-w-[115px] truncate sm:max-w-none">{person.name}</span>
    </button>
  )
}

function CastCrewPanel({
  directors,
  directorLabel = 'Directed by',
  cast,
  onSelectPerson,
}: {
  directors: TitleDetail['directors']
  directorLabel?: string
  cast: TitleDetail['cast']
  onSelectPerson?: (personId: number) => void
}) {
  const [zoomedPerson, setZoomedPerson] = useState<TitleDetail['directors'][number] | null>(null)

  return (
    <div role="tabpanel" id="title-panel-cast" aria-labelledby="title-tab-cast">
      <dl className="space-y-6 text-sm">
        {(
          [
            [directorLabel, directors],
            ['Starring', cast],
          ] as const
        ).map(
          ([label, people]) =>
            people.length > 0 && (
              <div key={label} className="space-y-3">
                <dt className="text-xs font-semibold tracking-wide text-white/45 uppercase">
                  {label}
                </dt>
                <dd className="grid grid-cols-[repeat(auto-fill,minmax(6.75rem,1fr))] gap-4">
                  {people.map((p) => (
                    <PersonCreditTile
                      key={p.id}
                      person={p}
                      onSelect={onSelectPerson}
                      onZoom={setZoomedPerson}
                    />
                  ))}
                </dd>
              </div>
            ),
        )}
      </dl>
      {zoomedPerson?.profile_path && (
        <PersonPhotoLightbox
          person={zoomedPerson}
          onClose={() => setZoomedPerson(null)}
          onOpenProfile={
            onSelectPerson
              ? () => {
                  const id = zoomedPerson.id
                  setZoomedPerson(null)
                  onSelectPerson(id)
                }
              : undefined
          }
        />
      )}
    </div>
  )
}

function PersonCreditTile({
  person,
  onSelect,
  onZoom,
}: {
  person: TitleDetail['directors'][number]
  onSelect?: (personId: number) => void
  onZoom?: (person: TitleDetail['directors'][number]) => void
}) {
  const [failed, setFailed] = useState(false)
  const hasPhoto = Boolean(person.profile_path && !failed)
  const canZoom = hasPhoto && Boolean(onZoom)

  if (!canZoom) {
    return (
      <button
        type="button"
        onClick={() => onSelect?.(person.id)}
        className="group flex flex-col items-center gap-2.5 rounded-xl p-2 text-center transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-white/10 bg-white/10 text-lg font-bold text-white/70 transition-colors group-hover:border-accent/60 group-focus-visible:border-accent/60 sm:size-24">
          {hasPhoto ? (
            <img
              src={`${PERSON_AVATAR_BASE}${person.profile_path}`}
              alt=""
              loading="lazy"
              onError={() => setFailed(true)}
              className="size-full object-cover object-top"
            />
          ) : (
            personInitials(person.name)
          )}
        </span>
        <span className="line-clamp-2 text-xs leading-snug font-medium text-white/90 transition-colors group-hover:text-accent group-focus-visible:text-accent">
          {person.name}
        </span>
      </button>
    )
  }

  return (
    <div className="flex flex-col items-center gap-2.5 rounded-xl p-2 text-center transition-colors hover:bg-white/5">
      <button
        type="button"
        onClick={() => onZoom?.(person)}
        aria-label={`Enlarge photo of ${person.name}`}
        className="group flex size-20 shrink-0 cursor-zoom-in items-center justify-center overflow-hidden rounded-full border-2 border-white/10 bg-white/10 transition-colors hover:border-accent/60 focus-visible:border-accent/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:size-24"
      >
        <img
          src={`${PERSON_AVATAR_BASE}${person.profile_path}`}
          alt={person.name}
          loading="lazy"
          onError={() => setFailed(true)}
          className="size-full object-cover object-top transition-transform duration-200 group-hover:scale-105"
        />
      </button>
      <button
        type="button"
        onClick={() => onSelect?.(person.id)}
        className="line-clamp-2 rounded px-1 text-xs leading-snug font-medium text-white/90 transition-colors hover:text-accent focus-visible:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {person.name}
      </button>
    </div>
  )
}

function PersonPhotoLightbox({
  person,
  onClose,
  onOpenProfile,
}: {
  person: TitleDetail['directors'][number]
  onClose: () => void
  onOpenProfile?: () => void
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={person.name}
      onClick={onClose}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-6 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[90vh] max-w-md flex-col items-center gap-4"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close photo"
          className="absolute -top-3 -right-3 z-10 flex size-9 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white/80 transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <svg viewBox="0 0 20 20" fill="currentColor" className="size-5" aria-hidden="true">
            <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
          </svg>
        </button>
        <img
          src={`${PERSON_PHOTO_LARGE_BASE}${person.profile_path}`}
          alt={person.name}
          className="max-h-[75vh] w-auto max-w-full rounded-2xl border border-white/15 bg-white/5 object-contain shadow-2xl"
        />
        <div className="flex flex-col items-center gap-1.5 text-center">
          <p className="text-base font-semibold text-white">{person.name}</p>
          {onOpenProfile && (
            <button
              type="button"
              onClick={onOpenProfile}
              className="rounded-full border border-white/15 bg-white/10 px-3.5 py-1 text-xs font-medium text-white/90 transition-colors hover:border-accent/50 hover:bg-accent/15 hover:text-accent"
            >
              View profile
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function SparkleIcon({ className = 'size-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
    </svg>
  )
}

type ParsedFitExplanation = {
  strengths: string[]
  watchOuts: string[]
  prose: string | null
}

function parseFitExplanation(explanation: string | null | undefined): ParsedFitExplanation {
  if (!explanation) return { strengths: [], watchOuts: [], prose: null }
  const lines = explanation
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const isBulletList = lines.some((l) => /^[+–—-]\s+/.test(l))

  if (!isBulletList) {
    return { strengths: [], watchOuts: [], prose: explanation.trim() || null }
  }

  const strengths: string[] = []
  const watchOuts: string[] = []
  for (const line of lines) {
    const isNegative = /^[-–—]\s+/.test(line)
    const text = line.replace(/^[+–—-]\s+/, '').trim()
    if (!text) continue
    if (isNegative) watchOuts.push(text)
    else strengths.push(text)
  }
  return { strengths, watchOuts, prose: null }
}

type ParsedThemesNote = {
  realStory: string | null
  chips: Array<{ kind: 'real_story' | 'remake'; label: string; detail: string }>
  values: string[]
  otherFilms: string[]
  extraItems: Array<{ key: number; label?: string; value: string }>
  rawNote: string | null
}

function parseValueList(text: string): string[] {
  return text
    .trim()
    .replace(/\.$/, '')
    .split(/[,;]+/)
    .map((v) => v.trim())
    .filter(Boolean)
}

function parseThemesNote(note: string | null | undefined): ParsedThemesNote {
  if (!note) return { realStory: null, chips: [], values: [], otherFilms: [], extraItems: [], rawNote: null }
  const lines = note
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const isBulletList = lines.some((l) => /^[•\-*]\s+/.test(l))
  if (!isBulletList) {
    return { realStory: null, chips: [], values: [], otherFilms: [], extraItems: [], rawNote: note.trim() || null }
  }

  let realStory: string | null = null
  const chips: ParsedThemesNote['chips'] = []
  const values: string[] = []
  const otherFilms: string[] = []
  const extraItems: ParsedThemesNote['extraItems'] = []

  lines.forEach((line, idx) => {
    const content = line.replace(/^[•\-*]\s+/, '')
    const match = content.match(/^(\*\*[^*]+?\*\*|[^:]+?:)\s*(.*)$/)
    if (!match) {
      extraItems.push({ key: idx, value: content })
      return
    }
    const rawLabel = match[1].replace(/^\*\*|\*\*$/g, '').trim()
    const label = rawLabel.endsWith(':') ? rawLabel : `${rawLabel}:`
    const value = match[2].trim()
    const lower = rawLabel.toLowerCase().replace(/:$/, '')
    if (lower.includes('real story') || lower.includes('true story')) {
      if (!isRealStoryNegative(value) && !realStory) {
        realStory = value
      }
      return
    }
    if (lower.includes('remake')) {
      if (!isRemakeNegative(value)) {
        chips.push({ kind: 'remake', label: 'Remake', detail: value })
      }
      return
    }
    if (lower.includes('other famous films')) {
      if (!isOtherFilmsNegative(value)) {
        otherFilms.push(...parseFilmTitles(value))
      }
      return
    }
    if (lower === 'values' || lower === 'themes' || lower === 'themes & values' || lower === 'values & themes') {
      values.push(...parseValueList(value))
      return
    }
    extraItems.push({ key: idx, label, value })
  })

  return { realStory, chips, values, otherFilms, extraItems, rawNote: null }
}

/** The reasons this film fits the user: overview hero, emerald/amber fit cards, and values/related cards. */
function WhySection({
  film,
  isAnalyzing,
  onSelectFilm,
  searchingTitle,
}: {
  film: TitleDetail
  isAnalyzing: boolean
  onSelectFilm?: (title: string) => void
  searchingTitle?: string | null
}) {
  const nonAiReasons = film.reasons.filter((r) => !r.startsWith('AI'))
  const reasonsToShow = film.explanation ? nonAiReasons : film.reasons
  const hasAiNote = Boolean(film.explanation || film.themes_note)
  const showLoading = isAnalyzing && !film.explanation
  const fit = parseFitExplanation(film.explanation)
  const themes = parseThemesNote(film.themes_note)
  const hasHero = Boolean(
    film.overview || film.tagline || showLoading || fit.prose || themes.chips.length > 0,
  )
  const hasFitCards = fit.strengths.length > 0 || fit.watchOuts.length > 0
  const hasBothFitCards = fit.strengths.length > 0 && fit.watchOuts.length > 0
  const hasValues = themes.values.length > 0
  const hasOtherFilms = themes.otherFilms.length > 0
  const hasFooterMeta = hasValues || hasOtherFilms
  const hasBothFooterMeta = hasValues && hasOtherFilms
  const hasExtraThemes = themes.extraItems.length > 0 || Boolean(themes.rawNote)

  if (!hasHero && !hasFitCards && reasonsToShow.length === 0 && !hasFooterMeta && !hasExtraThemes) {
    return null
  }

  return (
    <div className="space-y-3.5">
      {/* Hero Overview Card */}
      {hasHero && (
        <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-white/15 bg-white/8 px-2.5 py-0.5 text-xs font-semibold text-white/90">
              {hasAiNote || showLoading || film.reasons.length > 0 ? 'How it fits you' : 'Overview'}
            </span>
            {film.tagline && (
              <span className="text-xs italic text-white/50">“{film.tagline}”</span>
            )}
            {hasAiNote && (
              <span className="ml-auto rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent-strong">
                AI-written
              </span>
            )}
          </div>

          {showLoading && (
            <div className="mt-2.5 flex items-center gap-2.5 text-xs text-white/60">
              <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              <span>Analyzing taste fit, themes, and family watchability…</span>
            </div>
          )}

          {film.overview && (
            <p className="mt-2.5 text-sm leading-relaxed text-white/85">{film.overview}</p>
          )}

          {fit.prose && (
            <p
              className={`text-sm leading-relaxed text-white/75 ${
                film.overview ? 'mt-3 border-t border-white/5 pt-2.5' : 'mt-2.5'
              }`}
            >
              {fit.prose}
            </p>
          )}

          {themes.chips.length > 0 && (
            <div className="mt-2.5">
              <ThemeFeatureChips chips={themes.chips} />
            </div>
          )}
        </section>
      )}

      {/* Strengths & Watch-Outs (mirrors What People Say) */}
      {hasFitCards && (
        <div className={`grid gap-3 ${hasBothFitCards ? 'sm:grid-cols-2' : ''}`}>
          {fit.strengths.length > 0 && (
            <section className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-3.5">
              <h3 className="text-xs font-semibold tracking-wider text-emerald-300 uppercase">
                Strengths for You
              </h3>
              <ul className="mt-2 space-y-2">
                {fit.strengths.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-sm leading-relaxed text-white/80">
                    <span
                      className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[11px] font-bold leading-none text-emerald-300"
                      aria-label="Strength"
                    >
                      +
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {fit.watchOuts.length > 0 && (
            <section className="rounded-xl border border-amber-500/20 bg-amber-500/[0.04] p-3.5">
              <h3 className="text-xs font-semibold tracking-wider text-amber-300 uppercase">
                Watch-Outs
              </h3>
              <ul className="mt-2 space-y-2">
                {fit.watchOuts.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-sm leading-relaxed text-white/80">
                    <span
                      className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-[11px] font-bold leading-none text-amber-300"
                      aria-label="Drawback"
                    >
                      −
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {/* Non-AI algorithmic reasons */}
      {reasonsToShow.length > 0 && (
        <section className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
          <h3 className="text-[11px] font-semibold tracking-wider text-white/50 uppercase">
            Why it matched
          </h3>
          <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-relaxed text-white/75">
            {reasonsToShow.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      {/* Split Footer Cards: Values & Other Famous Films */}
      {hasFooterMeta && (
        <div className={`grid gap-3 ${hasBothFooterMeta ? 'sm:grid-cols-2' : ''}`}>
          {hasValues && (
            <section className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
              <h3 className="text-[11px] font-semibold tracking-wider text-white/50 uppercase">
                Values
              </h3>
              <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Values">
                {themes.values.map((val) => (
                  <li
                    key={val}
                    className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-xs text-white/80"
                  >
                    {val}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {hasOtherFilms && (
            <section className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
              <h3 className="text-[11px] font-semibold tracking-wider text-white/50 uppercase">
                Other Famous Films
              </h3>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {themes.otherFilms.map((title) => {
                  const isSearching = searchingTitle === title
                  return onSelectFilm ? (
                    <button
                      key={title}
                      type="button"
                      onClick={() => onSelectFilm(title)}
                      disabled={Boolean(searchingTitle)}
                      title={`View ${title}`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-2 py-0.5 text-xs text-amber-200 transition-colors hover:bg-amber-500/15 focus-visible:ring-1 focus-visible:ring-accent focus-visible:outline-none disabled:opacity-50"
                    >
                      <span>{title}</span>
                      <span aria-hidden="true" className="text-[10px] opacity-80">
                        {isSearching ? '…' : '↗'}
                      </span>
                    </button>
                  ) : (
                    <span
                      key={title}
                      className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-xs text-white/80"
                    >
                      {title}
                    </span>
                  )
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Any extra theme lines or unformatted themes note */}
      {hasExtraThemes && (
        <section className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
          {themes.rawNote ? (
            <p className="text-sm leading-relaxed text-white/75 whitespace-pre-line">
              {themes.rawNote}
            </p>
          ) : (
            <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-white/75">
              {themes.extraItems.map((item) => (
                <li key={item.key}>
                  {item.label ? (
                    <>
                      <span className="font-medium text-white/90">{item.label}</span> {item.value}
                    </>
                  ) : (
                    item.value
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}

function ClashSection({ film }: { film: TitleDetail }) {
  const settings = useServerSettings()
  const llmConfigured =
    Boolean(settings.data?.llm.order.length) &&
    !(settings.data?.llm.disabled_purposes ?? []).includes('clash')

  const userRating = film.seen?.rating
  const audienceRating = film.imdb?.rating
  const reactionValue =
    (film.seen?.reaction as Reaction | undefined) ||
    (userRating != null ? ratingToReaction(userRating) : undefined)
  const isDivergent =
    userRating !== null &&
    userRating !== undefined &&
    audienceRating !== null &&
    audienceRating !== undefined &&
    Math.abs(userRating - audienceRating) >= 1.5

  const hasHypotheses = (film.clash_hypotheses?.length ?? 0) > 0
  if (!film.clash && !hasHypotheses && (!isDivergent || !llmConfigured)) return null

  return (
    <section className="rounded-xl border border-accent/25 bg-accent/5 p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-accent-strong flex items-center gap-1.5">
          <span>⚡ Conflicting opinion</span>
          {audienceRating !== null && audienceRating !== undefined && (reactionValue || userRating != null) && (
            <span className="text-xs text-white/60 font-normal flex items-center gap-1.5">
              <span>(You:</span>
              {reactionValue && <ReactionBadge reaction={reactionValue} size="xs" />}
              <span>vs Audience: {audienceRating.toFixed(1)})</span>
            </span>
          )}
        </h3>
      </div>

      <ClashPlayground
        tmdbId={film.tmdb_id}
        clash={film.clash}
        hypotheses={film.clash_hypotheses}
        llmConfigured={llmConfigured}
      />
    </section>
  )
}

function parseFilmTitles(text: string): string[] {
  const cleaned = text.trim().replace(/\.$/, '')
  return cleaned
    .split(/,\s*(?:and\s+)?|\s+and\s+/i)
    .map((t) => t.trim().replace(/^and\s+/i, ''))
    .filter(Boolean)
}

function isRealStoryNegative(value: string): boolean {
  const v = value.trim().toLowerCase().replace(/^[.,;:\s]+|[.,;:\s]+$/g, '')
  if (!v) return true
  if (v === 'no' || v === 'none' || v === 'n/a' || v === 'false') return true
  if (/^no\b/i.test(v)) return true
  if (/^(not based|not a real|not real|untrue)\b/i.test(v)) return true
  if (/^fiction(al)?\b/i.test(v)) return true
  if (v.includes('fictional') && !v.includes('based on') && !v.includes('true event')) return true
  return false
}

function isRemakeNegative(value: string): boolean {
  const v = value.trim().toLowerCase().replace(/^[.,;:\s]+|[.,;:\s]+$/g, '')
  if (!v) return true
  if (v === 'no' || v === 'none' || v === 'n/a' || v === 'false') return true
  if (/^no\b/i.test(v)) return true
  if (/^original\b/i.test(v)) return true
  if (/^not a remake\b/i.test(v) || /^not remake\b/i.test(v)) return true
  return false
}

function isOtherFilmsNegative(value: string): boolean {
  const v = value.trim().toLowerCase().replace(/^[.,;:\s]+|[.,;:\s]+$/g, '')
  if (!v) return true
  if (v === 'no' || v === 'none' || v === 'n/a' || v === 'na' || v === 'false' || v === 'unknown') return true
  if (/^none\b/i.test(v)) return true
  if (/^no\s+(other|famous|notable|known|major|films|movies)\b/i.test(v)) return true
  if (/^no\s*\(/i.test(v)) return true
  if (/^not\s+(applicable|available|known)\b/i.test(v)) return true
  if (/^nothing\b/i.test(v)) return true
  return false
}

function ThemeFeatureChips({
  chips,
}: {
  chips: Array<{ kind: 'real_story' | 'remake'; label: string; detail: string }>
}) {
  const [expanded, setExpanded] = useState<'real_story' | 'remake' | null>(null)
  if (chips.length === 0) return null
  const active = chips.find((c) => c.kind === expanded)

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map((chip) => {
          const isOpen = expanded === chip.kind
          return (
            <button
              key={chip.kind}
              type="button"
              onClick={() => setExpanded(isOpen ? null : chip.kind)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${
                chip.kind === 'real_story'
                  ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  : 'border-amber-500/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
              }`}
            >
              <TagIcon tagId={chip.kind} />
              <span>{chip.label}</span>
              <span className="text-[10px] opacity-70">{isOpen ? '▲' : '▼'}</span>
            </button>
          )
        })}
      </div>
      {active && (
        <p className="mt-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs text-white/75">
          {active.detail}
        </p>
      )}
    </div>
  )
}

type AdvisoryKey = 'sex_nudity' | 'violence_gore' | 'profanity' | 'substances' | 'frightening'

const ADVISORY_CATEGORIES: ReadonlyArray<{
  key: AdvisoryKey
  label: string
  subtitle: string
}> = [
  { key: 'sex_nudity', label: 'Sex & Nudity', subtitle: 'Sex scenes, nudity level & suggestive content' },
  { key: 'violence_gore', label: 'Violence & Gore', subtitle: 'Blood, gore, fighting & graphic injury' },
  { key: 'profanity', label: 'Language & Profanity', subtitle: 'Swearing, slurs & crude dialogue' },
  { key: 'substances', label: 'Alcohol, Drugs & Smoking', subtitle: 'Drinking, drug use & smoking' },
  { key: 'frightening', label: 'Scary & Intense Scenes', subtitle: 'Horror, tension & disturbing themes' },
]

const LEVEL_META: Record<
  ContentAdvisoryItem['level'],
  { label: string; badgeClass: string; fillClass: string; bars: number }
> = {
  none: {
    label: 'None',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    fillClass: 'bg-emerald-400',
    bars: 0,
  },
  mild: {
    label: 'Mild',
    badgeClass: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
    fillClass: 'bg-sky-400',
    bars: 1,
  },
  moderate: {
    label: 'Moderate',
    badgeClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    fillClass: 'bg-amber-400',
    bars: 2,
  },
  severe: {
    label: 'Severe',
    badgeClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
    fillClass: 'bg-rose-400',
    bars: 3,
  },
  unknown: {
    label: 'Not specified',
    badgeClass: 'border-white/15 bg-white/5 text-white/55',
    fillClass: 'bg-white/25',
    bars: 0,
  },
}

function AdvisoryCategoryIcon({ category, className = 'size-4' }: { category: AdvisoryKey; className?: string }) {
  const stroke = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
  if (category === 'sex_nudity') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...stroke}>
        <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
      </svg>
    )
  }
  if (category === 'violence_gore') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...stroke}>
        <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
      </svg>
    )
  }
  if (category === 'profanity') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...stroke}>
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        <path d="M9 10h6" />
      </svg>
    )
  }
  if (category === 'substances') {
    return (
      <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...stroke}>
        <path d="M8 22h8" />
        <path d="M12 11v11" />
        <path d="m19 3-7 8-7-8Z" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" {...stroke}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  )
}

function WatchabilityScoreRing({ score }: { score: number }) {
  const clamped = Math.max(1, Math.min(10, score))
  const arcColor = clamped >= 8 ? 'text-emerald-400' : clamped >= 5 ? 'text-amber-400' : 'text-rose-400'
  return (
    <div
      title={`Family watchability score ${clamped} out of 10`}
      aria-label={`Family watchability score ${clamped} out of 10`}
      className="inline-grid size-16 shrink-0 place-items-center rounded-full bg-black/60 ring-1 ring-white/15"
    >
      <svg viewBox="0 0 36 36" className="col-start-1 row-start-1 size-full -rotate-90" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r="14.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="text-white/15"
        />
        <circle
          cx="18"
          cy="18"
          r="14.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${clamped * 10} 100`}
          className={arcColor}
        />
      </svg>
      <span className="col-start-1 row-start-1 flex items-baseline text-base font-bold leading-none text-white tabular-nums">
        {clamped}
        <span className="ml-0.5 text-[10px] font-medium text-white/55">/10</span>
      </span>
    </div>
  )
}

function watchabilityTier(score: number): { label: string; colorClass: string } {
  if (score >= 8) return { label: 'Family-Friendly', colorClass: 'text-emerald-300' }
  if (score >= 5) return { label: 'Teen / Parental Guidance', colorClass: 'text-amber-300' }
  return { label: 'Mature / Adults Only', colorClass: 'text-rose-300' }
}

function FamilyWatchabilityTab({
  film,
  llmConfigured,
  isAnalyzing,
}: {
  film: TitleDetail
  llmConfigured: boolean
  isAnalyzing: boolean
}) {
  const fw: FamilyWatchability | null | undefined = film.family_watchability

  if (!fw) {
    return (
      <div className="space-y-4">
        {film.certificate && (
          <div className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3 text-sm">
            <span className="text-white/60">Regional age certificate</span>
            <span className="rounded-md border border-white/15 bg-white/8 px-2.5 py-0.5 text-xs font-semibold text-white">
              {film.certificate}
            </span>
          </div>
        )}

        <section className="rounded-xl border border-white/10 bg-white/[0.02] p-5">
          {isAnalyzing ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <span className="size-5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                <div>
                  <h3 className="text-sm font-semibold text-white">Analyzing family watchability…</h3>
                  <p className="text-xs text-white/55">
                    Checking sex scenes, nudity level, blood &amp; gore, profanity, substances, and intensity.
                  </p>
                </div>
              </div>
              <div className="space-y-2.5">
                {ADVISORY_CATEGORIES.map((cat) => (
                  <div key={cat.key} className="h-12 animate-pulse rounded-lg bg-white/[0.04]" />
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent-strong">
                  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">Family Watchability Score</h3>
                  <p className="mt-1 text-sm leading-relaxed text-white/65">
                    Click <span className="font-medium text-white">Analyze with AI</span> above to populate
                    the Family Watchability Score (1–10) along with severity ratings for sex scenes, nudity
                    level, blood &amp; gore, profanity, substances, and frightening scenes.
                  </p>
                </div>
              </div>

              {!llmConfigured && (
                <p className="rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-xs text-white/55">
                  Connect an AI provider (Ollama, Gemini, OpenAI, or Claude) in Settings to run AI analysis.
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    )
  }

  const tier = watchabilityTier(fw.score)

  return (
    <div className="space-y-4">
      {/* Hero Score Card */}
      <section className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <div className="flex items-start gap-4">
          <WatchabilityScoreRing score={fw.score} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className={`text-sm font-bold ${tier.colorClass}`}>{tier.label}</h3>
              {fw.recommended_age && (
                <span className="rounded-full border border-white/15 bg-white/8 px-2 py-0.5 text-[11px] font-semibold text-white/85">
                  {fw.recommended_age}
                </span>
              )}
              {film.certificate && (
                <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] text-white/60">
                  Cert: {film.certificate}
                </span>
              )}
              <span className="ml-auto rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent-strong">
                AI-analyzed
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-white/80">{fw.summary}</p>
          </div>
        </div>
      </section>

      {/* Content Advisory Breakdown */}
      <section className="divide-y divide-white/8 overflow-hidden rounded-xl border border-white/10 bg-white/[0.02]">
        {ADVISORY_CATEGORIES.map(({ key, label, subtitle }) => {
          const item = fw[key]
          const meta = LEVEL_META[item.level] ?? LEVEL_META.unknown
          return (
            <div key={key} className="p-3.5 sm:px-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-white/75">
                    <AdvisoryCategoryIcon category={key} className="size-3.5" />
                  </span>
                  <div>
                    <h4 className="text-sm font-medium text-white/90">{label}</h4>
                    {!item.note && <p className="text-[11px] text-white/45">{subtitle}</p>}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {item.level !== 'unknown' && (
                    <span className="flex items-center gap-1" aria-hidden="true">
                      {[1, 2, 3].map((step) => (
                        <span
                          key={step}
                          className={`h-1.5 w-3.5 rounded-full ${
                            step <= meta.bars ? meta.fillClass : 'bg-white/12'
                          }`}
                        />
                      ))}
                    </span>
                  )}
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                  >
                    {meta.label}
                  </span>
                </div>
              </div>

              {item.note && (
                <p className="mt-1.5 pl-9.5 text-xs leading-relaxed text-white/70">{item.note}</p>
              )}
            </div>
          )
        })}
      </section>

      <p className="text-[11px] text-white/40">
        AI-generated guide; verify if sensitive.
      </p>
    </div>
  )
}

type ConsensusKey = AudienceReception['consensus']

const RECEPTION_META: Record<
  ConsensusKey,
  { pill: string; heading: string; badgeClass: string; headingClass: string }
> = {
  acclaimed: {
    pill: 'Acclaimed',
    heading: 'Widely Acclaimed',
    badgeClass: 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    headingClass: 'text-emerald-300',
  },
  positive: {
    pill: 'Positive',
    heading: 'Mostly Positive',
    badgeClass: 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    headingClass: 'text-emerald-300',
  },
  mixed: {
    pill: 'Mixed',
    heading: 'Mixed Reception',
    badgeClass: 'border border-amber-500/40 bg-amber-500/15 text-amber-300',
    headingClass: 'text-amber-300',
  },
  divisive: {
    pill: 'Divisive',
    heading: 'Divisive',
    badgeClass: 'border border-amber-500/40 bg-amber-500/15 text-amber-300',
    headingClass: 'text-amber-300',
  },
  negative: {
    pill: 'Negative',
    heading: 'Mostly Negative',
    badgeClass: 'border border-rose-500/40 bg-rose-500/15 text-rose-300',
    headingClass: 'text-rose-300',
  },
  insufficient: {
    pill: 'Early',
    heading: 'Too Early for Consensus',
    badgeClass: 'border border-white/15 bg-white/8 text-white/65',
    headingClass: 'text-white/75',
  },
}

function WhatPeopleSayTab({
  film,
  llmConfigured,
  isAnalyzing,
  onAnalyze,
}: {
  film: TitleDetail
  llmConfigured: boolean
  isAnalyzing: boolean
  onAnalyze: () => void
}) {
  const reception: AudienceReception | null | undefined = film.audience_reception
  const showTmdbFallback = !reception && !llmConfigured
  const [expandedReviews, setExpandedReviews] = useState<Set<string>>(() => new Set())
  const reviewsQuery = useQuery({
    queryKey: ['title-reviews', film.tmdb_id],
    enabled: showTmdbFallback,
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/reviews', {
        params: { path: { tmdb_id: film.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
      return data?.reviews ?? []
    },
  })

  if (!reception) {
    if (showTmdbFallback) {
      if (reviewsQuery.isPending) {
        return (
          <div className="space-y-4">
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5">
              <div className="flex items-center gap-3">
                <span className="size-5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                <div>
                  <h3 className="text-sm font-semibold text-white">Loading TMDb reviews…</h3>
                  <p className="text-xs text-white/55">
                    Fetching audience reviews directly from TMDb.
                  </p>
                </div>
              </div>
              <div className="mt-4 space-y-2.5">
                <div className="h-20 animate-pulse rounded-lg bg-white/[0.04]" />
                <div className="h-20 animate-pulse rounded-lg bg-white/[0.04]" />
              </div>
            </div>
          </div>
        )
      }
      if (reviewsQuery.error) {
        return <ErrorText>{reviewsQuery.error.message}</ErrorText>
      }
      const reviews = reviewsQuery.data ?? []
      if (reviews.length === 0) {
        return (
          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5">
            <h3 className="text-sm font-semibold text-white">What People Say</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-white/60">
              No TMDb audience reviews are available for this film yet.
            </p>
            <p className="mt-3 text-xs text-white/45">
              Turn on What people say in Settings → AI to generate a spoiler-free AI summary instead.
            </p>
          </div>
        )
      }
      const toggleReview = (id: string) =>
        setExpandedReviews((prev) => {
          const next = new Set(prev)
          if (next.has(id)) next.delete(id)
          else next.add(id)
          return next
        })
      return (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-xs font-semibold text-white/80">
              TMDb reviews ({reviews.length})
            </span>
            <span className="ml-auto text-[11px] text-white/45">AI summary off</span>
          </div>
          {reviews.map((rev) => {
            const expanded = expandedReviews.has(rev.id)
            const isLong = rev.content.length > 360
            const shownText =
              isLong && !expanded ? `${rev.content.slice(0, 360).trimEnd()}…` : rev.content
            const ratingBadgeClass =
              rev.rating != null
                ? rev.rating >= 7
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : rev.rating >= 5
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                : ''
            const dateLabel = rev.created_at
              ? new Date(rev.created_at).toLocaleDateString(undefined, {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : null
            return (
              <article
                key={rev.id}
                className="rounded-xl border border-white/10 bg-white/[0.03] p-4"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-white">{rev.author}</span>
                  {dateLabel && <span className="text-xs text-white/45">{dateLabel}</span>}
                  {rev.rating != null && (
                    <span
                      className={`ml-auto rounded-full border px-2 py-0.5 text-[11px] font-bold tabular-nums ${ratingBadgeClass}`}
                    >
                      {Number.isInteger(rev.rating) ? rev.rating : rev.rating.toFixed(1)}/10
                    </span>
                  )}
                </div>
                <p className="mt-2.5 whitespace-pre-line text-sm leading-relaxed text-white/80">
                  {shownText}
                </p>
                {(isLong || rev.url) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs">
                    {isLong && (
                      <button
                        type="button"
                        onClick={() => toggleReview(rev.id)}
                        className="font-medium text-accent-strong hover:underline"
                      >
                        {expanded ? 'Show less' : 'Read more'}
                      </button>
                    )}
                    {rev.url && (
                      <a
                        href={rev.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-white/50 hover:text-white/80 hover:underline"
                      >
                        Read on TMDb ↗
                      </a>
                    )}
                  </div>
                )}
              </article>
            )
          })}
          <p className="text-[11px] text-white/40">
            Showing audience reviews directly from TMDb because AI summarization for What people say
            is turned off.
          </p>
        </div>
      )
    }

    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-5">
          {isAnalyzing ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <span className="size-5 shrink-0 animate-spin rounded-full border-2 border-accent border-t-transparent" />
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Summarizing what people say…
                  </h3>
                  <p className="text-xs text-white/55">
                    Gathering spoiler-free audience views, highlights, and common criticisms.
                  </p>
                </div>
              </div>
              <div className="space-y-2.5">
                <div className="h-16 animate-pulse rounded-lg bg-white/[0.04]" />
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div className="h-24 animate-pulse rounded-lg bg-white/[0.04]" />
                  <div className="h-24 animate-pulse rounded-lg bg-white/[0.04]" />
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10 text-accent-strong">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="size-5">
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M8.625 9.75a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H8.25m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H12m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0h-.375m-13.5 3.01c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.184-4.183a1.14 1.14 0 0 1 .778-.332 48.294 48.294 0 0 0 5.83-.498c1.585-.233 2.708-1.626 2.708-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z"
                    />
                  </svg>
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">What People Say</h3>
                  <p className="mt-1 text-sm leading-relaxed text-white/65">
                    Get a spoiler-free summary of audience and critic reception — what viewers
                    loved, common criticisms, and who tends to enjoy this film most.
                  </p>
                </div>
              </div>

              {llmConfigured ? (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={onAnalyze}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent-strong transition-colors hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  >
                    <SparkleIcon className="size-3.5" />
                    Summarize What People Say
                  </button>
                </div>
              ) : (
                <p className="rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-xs text-white/55">
                  Connect an AI provider (Ollama, Gemini, OpenAI, or Claude) in Settings to
                  summarize audience reception.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  const meta = RECEPTION_META[reception.consensus] ?? RECEPTION_META.mixed
  const praised = reception.praised ?? []
  const criticisms = reception.criticisms ?? []
  const reviewCount = reception.review_count ?? 0
  const hasPraised = praised.length > 0
  const hasCriticisms = criticisms.length > 0

  return (
    <div className="space-y-4">
      {/* Hero Consensus Card */}
      <section className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${meta.badgeClass}`}
          >
            {meta.heading}
          </span>
          <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] font-medium text-white/65">
            Spoiler-free
          </span>
          <span className="ml-auto rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-accent-strong">
            AI-analyzed
          </span>
        </div>
        <p className="mt-3 text-sm leading-relaxed text-white/85">{reception.summary}</p>
      </section>

      {/* What People Loved & Common Criticisms */}
      {(hasPraised || hasCriticisms) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {hasPraised && (
            <section className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-4">
              <h3 className="text-xs font-semibold tracking-wider text-emerald-300 uppercase">
                What People Loved
              </h3>
              <ul className="mt-2.5 space-y-2">
                {praised.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-sm leading-relaxed text-white/80">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {hasCriticisms && (
            <section className="rounded-xl border border-amber-500/20 bg-amber-500/[0.04] p-4">
              <h3 className="text-xs font-semibold tracking-wider text-amber-300 uppercase">
                Common Criticisms
              </h3>
              <ul className="mt-2.5 space-y-2">
                {criticisms.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2 text-sm leading-relaxed text-white/80">
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-400" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {/* Best For */}
      {reception.best_for && (
        <section className="rounded-xl border border-white/10 bg-white/[0.02] px-4 py-3">
          <h3 className="text-[11px] font-semibold tracking-wider text-white/50 uppercase">
            Best for
          </h3>
          <p className="mt-1 text-sm leading-relaxed text-white/80">{reception.best_for}</p>
        </section>
      )}

      <p className="text-[11px] text-white/40">
        {reviewCount > 0 && reception.web_grounded
          ? `Spoiler-free AI summary grounded in ${reviewCount} TMDb ${reviewCount === 1 ? 'review' : 'reviews'} and web search (IMDb & audience reception).`
          : reviewCount > 0
            ? `Spoiler-free AI summary grounded in ${reviewCount} TMDb ${reviewCount === 1 ? 'review' : 'reviews'}.`
            : reception.web_grounded
              ? 'Spoiler-free AI summary grounded in web search (IMDb & audience reception).'
              : 'Spoiler-free AI summary of general audience and critic reception.'}
      </p>
    </div>
  )
}

function WhereToWatch({
  film,
  open,
  onToggle,
  embedded = false,
}: {
  film: TitleDetail
  open?: boolean
  onToggle?: () => void
  embedded?: boolean
}) {
  const queryClient = useQueryClient()
  const me = queryClient.getQueryData<Me>(['me'])
  const [internalOpen, setInternalOpen] = useState(false)
  const isOpen = embedded ? true : open !== undefined ? open : internalOpen
  const toggle = onToggle ?? (() => setInternalOpen((v) => !v))

  const { availability } = film
  const nothing = !availability.on_jellyfin && availability.offers.length === 0
  const others = availability.other_offers ?? []
  const elsewhere = others.filter((o) => o.kind === 'flatrate')
  const rent = others.filter((o) => o.kind === 'rent')
  const buy = others.filter((o) => o.kind === 'buy')
  const hasRentOrBuy = rent.length > 0 || buy.length > 0
  const [showRentBuy, setShowRentBuy] = useState(me?.show_rent_buy ?? false)
  const rentBuyLabel = rent.length > 0 && buy.length > 0 ? 'rent and buy' : rent.length > 0 ? 'rent' : 'buy'

  const download = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/radarr', {
        params: { path: { tmdb_id: film.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['title-radarr', film.tmdb_id], data)
      queryClient.setQueryData<TitleDetail>(['title', film.tmdb_id], (current) =>
        current ? { ...current, radarr: data } : current,
      )
    },
  })

  // Summary labels for collapsed state
  const summaryParts: string[] = []
  if (availability.on_jellyfin) summaryParts.push('Jellyfin')
  if (availability.offers.length > 0) summaryParts.push(`${availability.offers.length} streaming`)
  if (hasRentOrBuy) summaryParts.push(rentBuyLabel)

  const body = (
    <div className={embedded ? 'p-4' : 'border-t border-white/5 p-4 pt-3.5'}>
      {embedded && (
        <h3 className="mb-3 text-sm font-medium text-white/80">Where to watch</h3>
      )}
      {nothing && (
        <p className="mt-1 text-sm text-white/55">Not on your Jellyfin server or your streaming services.</p>
      )}
      <ul className="mt-2 flex flex-wrap gap-2">
        {availability.on_jellyfin && (
          <li>
            {film.jellyfin_url ? (
              <a
                href={film.jellyfin_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 rounded-full bg-violet-500/20 px-3 py-1 text-sm font-medium text-violet-100 hover:bg-violet-500/30"
              >
                <JellyfinLogo className="size-4.5 rounded-full" />
                Play on Jellyfin
              </a>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-full bg-violet-500/20 px-3 py-1 text-sm text-violet-100">
                <JellyfinLogo className="size-4.5 rounded-full" />
                On Jellyfin
              </span>
            )}
          </li>
        )}
        {!availability.on_jellyfin && film.radarr?.configured && (
          <li>
            {film.radarr.has_file ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-3 py-1 text-sm font-medium text-emerald-300">
                ✓ Downloaded in Radarr
              </span>
            ) : film.radarr.monitored ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-3 py-1 text-sm font-medium text-amber-300">
                ⏳ Downloading in Radarr
              </span>
            ) : (
              <button
                type="button"
                disabled={download.isPending || me?.is_child}
                onClick={() => download.mutate()}
                className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/20 px-3 py-1 text-sm font-medium text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
              >
                <DownloadIcon className="size-4" />
                {download.isPending ? 'Requesting…' : 'Download via Radarr'}
              </button>
            )}
          </li>
        )}
        {film.radarr?.radarr_url && (
          <li>
            <a
              href={film.radarr.radarr_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-3 py-1 text-xs text-white/50 hover:bg-white/5 hover:text-white/80"
            >
              Open in Radarr ↗
            </a>
          </li>
        )}
        {availability.offers.map((offer) => (
          <li
            key={offer.provider_id}
            className="flex items-center gap-2 rounded-full border border-white/10 py-1 pr-3 pl-1 text-sm"
          >
            <ProviderLogo path={offer.logo_path} name={offer.name} className="size-6" />
            {offer.name}
            {offer.kind !== 'flatrate' && <span className="text-white/45">free</span>}
          </li>
        ))}
      </ul>
      {download.error && (
        <div className="mt-2">
          <ErrorText>{download.error.message}</ErrorText>
        </div>
      )}
      <OtherOffers label="On other streaming services" offers={elsewhere} />
      {showRentBuy && (
        <>
          <OtherOffers label="Rent" offers={rent} />
          <OtherOffers label="Buy" offers={buy} />
        </>
      )}
      {hasRentOrBuy && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowRentBuy((v) => !v)}
            className="text-xs text-white/50 underline-offset-2 hover:text-white/80 hover:underline"
          >
            {showRentBuy ? `Hide ${rentBuyLabel} options` : `Show ${rentBuyLabel} options`}
          </button>
        </div>
      )}
      {availability.stale && availability.checked_at && (
        <p className="mt-2 text-xs text-amber-300/80">
          Last checked {new Date(availability.checked_at).toLocaleDateString()}
        </p>
      )}
      <p className="mt-3 text-xs text-white/40">
        {availability.link && (
          <>
            <a href={availability.link} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
              All options on TMDb
            </a>
            {' · '}
          </>
        )}
        <JustWatchCredit />
      </p>
    </div>
  )

  if (embedded) {
    return (
      <section id="where-to-watch" className="rounded-xl border border-white/10 bg-white/[0.02]">
        {body}
      </section>
    )
  }

  return (
    <section id="where-to-watch" className="mt-5 rounded-xl border border-white/10 bg-white/[0.02]">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={isOpen}
        className="flex w-full items-center justify-between p-3.5 text-left transition-colors hover:bg-white/[0.02] sm:p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium text-white/80">Where to watch</h3>
          {!isOpen && (
            <span className="text-xs text-white/45">
              {nothing && !hasRentOrBuy
                ? '(Unavailable)'
                : summaryParts.length > 0
                  ? `(${summaryParts.join(' · ')})`
                  : null}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-xs text-white/50">
          <span>{isOpen ? 'Hide' : 'Show details'}</span>
          <svg
            viewBox="0 0 20 20"
            fill="currentColor"
            className={`size-4 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
              clipRule="evenodd"
            />
          </svg>
        </div>
      </button>

      {isOpen && body}
    </section>
  )
}

/** Services the user can't play a film on now, such as ones they don't pay for or to rent. */
function OtherOffers({ label, offers }: { label: string; offers: TitleDetail['availability']['offers'] }) {
  if (offers.length === 0) return null
  return (
    <div className="mt-3">
      <h4 className="text-xs font-medium text-white/50">{label}</h4>
      <ul className="mt-1.5 flex flex-wrap gap-2">
        {offers.map((offer) => (
          <li
            key={offer.provider_id}
            className="flex items-center gap-2 rounded-full border border-white/10 py-1 pr-3 pl-1 text-sm text-white/65"
          >
            <ProviderLogo path={offer.logo_path} name={offer.name} className="size-6" />
            {offer.name}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function MatchBadge({ match, className = '' }: { match: number; className?: string }) {
  const clamped = Math.max(0, Math.min(100, match))
  const arcColor =
    match >= 80 ? 'text-emerald-400' : match >= 60 ? 'text-accent' : 'text-white/55'
  return (
    <span
      title={`${match}% match`}
      aria-label={`${match}% match`}
      className={`inline-grid size-10 shrink-0 place-items-center rounded-full bg-black/85 ring-1 ring-white/15 backdrop-blur-sm ${className}`}
    >
      <svg viewBox="0 0 36 36" className="col-start-1 row-start-1 size-full -rotate-90" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r="14.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="text-white/15"
        />
        {clamped > 0 && (
          <circle
            cx="18"
            cy="18"
            r="14.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${clamped} 100`}
            className={arcColor}
          />
        )}
      </svg>
      <span className="col-start-1 row-start-1 flex items-baseline text-[11px] leading-none font-bold tracking-tight text-white tabular-nums">
        {match}
        <span className="text-[8px] font-semibold text-white/75">%</span>
      </span>
    </span>
  )
}

export function ImdbBadge({
  imdb,
  className = '',
  showVotes = false,
  isLink = false,
}: {
  imdb: { id: string; rating: number; votes: number }
  className?: string
  showVotes?: boolean
  isLink?: boolean
}) {
  const color =
    imdb.rating >= 7.5 ? 'text-emerald-400' : imdb.rating >= 6.0 ? 'text-accent' : 'text-white/55'

  const content = (
    <>
      <span className="rounded bg-[#f5c518] px-1 py-0.5 text-[9.5px] font-black leading-none text-black tracking-tight select-none">
        IMDb
      </span>
      <span className={`text-[12px] font-bold leading-none tabular-nums ${color}`}>
        {imdb.rating.toFixed(1)}
      </span>
      {showVotes && imdb.votes > 0 && (
        <span className="text-[11px] font-normal text-white/45">
          ({imdb.votes >= 1_000_000
            ? `${(imdb.votes / 1_000_000).toFixed(1)}M`
            : imdb.votes >= 1_000
              ? `${Math.round(imdb.votes / 1_000)}k`
              : imdb.votes.toLocaleString()})
        </span>
      )}
    </>
  )

  const classes = `inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-black/85 px-2.5 ring-1 ring-white/15 backdrop-blur-sm ${
    isLink ? 'transition-all hover:ring-white/30 hover:bg-black/95' : ''
  } ${className}`

  if (isLink) {
    return (
      <a
        href={`https://www.imdb.com/title/${imdb.id}/`}
        target="_blank"
        rel="noreferrer"
        title={`IMDb rating ${imdb.rating.toFixed(1)} (${imdb.votes.toLocaleString()} votes)`}
        aria-label={`IMDb rating ${imdb.rating.toFixed(1)} (${imdb.votes.toLocaleString()} votes)`}
        className={classes}
      >
        {content}
      </a>
    )
  }

  return (
    <span
      title={`IMDb rating ${imdb.rating.toFixed(1)} (${imdb.votes.toLocaleString()} votes)`}
      aria-label={`IMDb rating ${imdb.rating.toFixed(1)}`}
      className={classes}
    >
      {content}
    </span>
  )
}

/** Standard TMDb genres that mirror a mood tag in the curated vocabulary. */
const REDUNDANT_GENRES: Record<string, string> = {
  thrilling: 'thriller',
  scary: 'horror',
  funny: 'comedy',
  romantic: 'romance',
  'true story': 'documentary',
}

export function Chips({
  genres,
  moods,
  max,
  className = '',
}: {
  genres: string[]
  moods: string[]
  max?: number
  className?: string
}) {
  const redundant = new Set(moods.map((m) => REDUNDANT_GENRES[m.trim().toLowerCase()]).filter(Boolean))
  const visibleGenres = genres.filter((g) => !redundant.has(g.trim().toLowerCase()))
  const remaining = max !== undefined ? Math.max(0, max - moods.length) : undefined
  const displayedGenres = remaining !== undefined ? visibleGenres.slice(0, remaining) : visibleGenres

  if (moods.length === 0 && displayedGenres.length === 0) return null
  return (
    <ul className={`flex flex-wrap gap-1 ${className}`} aria-label="Genres and moods">
      {moods.map((m) => (
        <li key={m} className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] text-accent-strong">
          {m}
        </li>
      ))}
      {displayedGenres.map((g) => (
        <li key={g} className="rounded-full bg-white/8 px-2 py-0.5 text-[11px] text-white/60">
          {g}
        </li>
      ))}
    </ul>
  )
}

/** A bookmark: outlined, or filled once the film is on the shortlist. */
/**
 * Marks a film on the server for deletion. An admin reviews every household member's marks
 * in Declutter and removes them together. Hidden for child profiles, and for films not on the
 * server unless already marked.
 */
export function DeclutterMarkButton({
  tmdbId,
  title,
  onServer,
  overlay = false,
}: {
  tmdbId: number
  title: string
  onServer: boolean
  overlay?: boolean
}) {
  const queryClient = useQueryClient()
  const me = queryClient.getQueryData<Me>(['me'])
  const canMark = Boolean(me && !me.is_child)
  const markedIds = useDeclutterMarked(canMark)
  const mark = useMarkForDeclutter()
  const marked = markedIds.data?.has(tmdbId) ?? false
  if (!canMark || !markedIds.data || (!onServer && !marked)) return null
  const reviewer = me?.is_admin ? 'in Declutter' : 'for an admin to review'
  const label = marked
    ? `${title} is marked for deletion ${reviewer}. Click to unmark.`
    : `Mark ${title} for deletion ${reviewer}`
  return (
    <button
      type="button"
      aria-pressed={marked}
      disabled={mark.isPending}
      onClick={(e) => {
        e.stopPropagation()
        mark.mutate({ tmdbId, marked: !marked })
      }}
      title={label}
      aria-label={label}
      className={
        overlay
          ? `flex size-7 items-center justify-center rounded-md border backdrop-blur-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:opacity-60 ${
              marked
                ? 'border-rose-400/60 bg-rose-600/90 text-white'
                : 'border-white/15 bg-black/70 text-white/70 opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 hover:text-rose-300 [@media(hover:none)]:opacity-100'
            }`
          : `flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-rose-400 disabled:opacity-60 ${
              marked
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                : 'border-white/10 bg-white/5 text-white/70 hover:border-rose-500/30 hover:text-rose-300'
            }`
      }
    >
      <TrashIcon className="size-3.5" />
      {!overlay && <span className="hidden sm:inline">{marked ? 'Marked to delete' : 'Delete later'}</span>}
    </button>
  )
}

export function BookmarkIcon({ filled, className = 'size-4' }: { filled: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"
        fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function DownloadIcon({ className = 'size-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  )
}

const ASSIGN_MENU_EDGE_MARGIN = 8
const ASSIGN_MENU_GAP = 6
const ASSIGN_MENU_MIN_HEIGHT = 96

type AssignMenuPosition = {
  top: number
  left: number
  maxHeight: number
}

function isTriggerOffscreen(rect: DOMRect, vw: number, vh: number): boolean {
  if (rect.width === 0 && rect.height === 0) return false
  return rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw
}

/** Position the child-assignment menu inside the viewport and any enclosing dialog. */
function computeAssignMenuPosition(
  trigger: HTMLElement,
  popup: HTMLElement,
): AssignMenuPosition | null {
  const triggerRect = trigger.getBoundingClientRect()
  const vw = document.documentElement.clientWidth || window.innerWidth
  const vh = document.documentElement.clientHeight || window.innerHeight
  if (isTriggerOffscreen(triggerRect, vw, vh)) return null

  const popupWidth = popup.offsetWidth
  // Include border thickness so natural height stays exact even while maxHeight clamps offsetHeight.
  const popupHeight = popup.scrollHeight + (popup.offsetHeight - popup.clientHeight)

  const dialogRect = trigger.closest('dialog')?.getBoundingClientRect()
  const boundsLeft = Math.max(
    ASSIGN_MENU_EDGE_MARGIN,
    dialogRect ? dialogRect.left + ASSIGN_MENU_EDGE_MARGIN : ASSIGN_MENU_EDGE_MARGIN,
  )
  const boundsRight = Math.min(
    vw - ASSIGN_MENU_EDGE_MARGIN,
    dialogRect ? dialogRect.right - ASSIGN_MENU_EDGE_MARGIN : vw - ASSIGN_MENU_EDGE_MARGIN,
  )
  const boundsTop = Math.max(
    ASSIGN_MENU_EDGE_MARGIN,
    dialogRect ? dialogRect.top + ASSIGN_MENU_EDGE_MARGIN : ASSIGN_MENU_EDGE_MARGIN,
  )
  const boundsBottom = Math.min(
    vh - ASSIGN_MENU_EDGE_MARGIN,
    dialogRect ? dialogRect.bottom - ASSIGN_MENU_EDGE_MARGIN : vh - ASSIGN_MENU_EDGE_MARGIN,
  )

  let left = triggerRect.left
  if (left + popupWidth > boundsRight) {
    const rightAligned = triggerRect.right - popupWidth
    if (rightAligned >= boundsLeft || boundsRight - triggerRect.right < triggerRect.left - boundsLeft) {
      left = rightAligned
    }
  }
  left = Math.max(boundsLeft, Math.min(left, Math.max(boundsLeft, boundsRight - popupWidth)))

  const spaceBelowBounds = boundsBottom - triggerRect.bottom - ASSIGN_MENU_GAP
  const spaceAboveBounds = triggerRect.top - boundsTop - ASSIGN_MENU_GAP
  const spaceBelowViewport = vh - triggerRect.bottom - ASSIGN_MENU_GAP - ASSIGN_MENU_EDGE_MARGIN
  const spaceAboveViewport = triggerRect.top - ASSIGN_MENU_GAP - ASSIGN_MENU_EDGE_MARGIN

  const openAbove =
    spaceBelowBounds < popupHeight &&
    spaceAboveBounds > spaceBelowBounds &&
    spaceAboveViewport >= Math.min(popupHeight, spaceBelowViewport)

  const maxHeight = Math.max(
    ASSIGN_MENU_MIN_HEIGHT,
    openAbove ? spaceAboveViewport : spaceBelowViewport,
  )
  const renderedHeight = Math.min(popupHeight, maxHeight)

  const rawTop = openAbove
    ? triggerRect.top - ASSIGN_MENU_GAP - renderedHeight
    : triggerRect.bottom + ASSIGN_MENU_GAP
  const top = Math.max(
    ASSIGN_MENU_EDGE_MARGIN,
    Math.min(rawTop, Math.max(ASSIGN_MENU_EDGE_MARGIN, vh - renderedHeight - ASSIGN_MENU_EDGE_MARGIN)),
  )

  return { top, left, maxHeight }
}

/** Dropdown button to assign or unassign a film to household child accounts. */
export function AssignToChildButton({
  tmdbId,
  title,
  assigned,
  childProfiles,
  compact = false,
}: {
  tmdbId: number
  title: string
  assigned: number[]
  childProfiles: ChildProfile[]
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<AssignMenuPosition | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const assign = useAssignToChild()

  const close = useCallback(() => {
    setOpen(false)
    setMenuPos(null)
  }, [])

  const toggle = () => {
    if (open) {
      close()
    } else {
      setMenuPos(null)
      setOpen(true)
    }
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) close()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, close])

  useLayoutEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const trigger = menuRef.current
      const popup = popupRef.current
      if (!trigger || !popup) return
      const next = computeAssignMenuPosition(trigger, popup)
      if (!next) {
        close()
        return
      }
      setMenuPos((prev) =>
        prev && prev.top === next.top && prev.left === next.left && prev.maxHeight === next.maxHeight
          ? prev
          : next,
      )
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, { capture: true, passive: true })
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open, childProfiles.length, close])

  if (childProfiles.length === 0) return null
  const assignedChildren = childProfiles.filter((c) => assigned.includes(c.id))
  const hasAssigned = assignedChildren.length > 0
  const label = hasAssigned
    ? `Assigned to ${assignedChildren.map((c) => c.name).join(', ')}`
    : `Assign ${title} to a child profile`

  return (
    <div ref={menuRef} className="relative inline-flex">
      {compact ? (
        <button
          type="button"
          title={label}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
          className={`flex h-8 min-w-8 items-center justify-center gap-1 rounded-full px-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:outline-none ${
            hasAssigned ? 'bg-accent/15 text-accent-strong' : 'text-white/45 hover:bg-white/10 hover:text-white'
          }`}
        >
          <svg viewBox="0 0 24 24" className="size-4 shrink-0" aria-hidden="true">
            <path
              d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M19 8v6M22 11h-6"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {hasAssigned && (
            <span className="flex items-center -space-x-1" aria-hidden>
              {assignedChildren.slice(0, 3).map((c) => (
                <span
                  key={c.id}
                  className="flex size-4 items-center justify-center rounded-full bg-accent text-[9px] font-bold text-black ring-1 ring-[#0c0e13]"
                >
                  {c.name.slice(0, 1).toUpperCase()}
                </span>
              ))}
            </span>
          )}
        </button>
      ) : (
        <Button
          variant="ghost"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
          className={hasAssigned ? 'text-accent-strong!' : undefined}
        >
          <svg viewBox="0 0 24 24" className="mr-1.5 inline size-4 align-[-3px]" aria-hidden="true">
            <path
              d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M19 8v6M22 11h-6"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          {hasAssigned ? `For ${assignedChildren.map((c) => c.name).join(', ')}` : 'Assign to child'}
        </Button>
      )}
      {open && (
        <div
          ref={popupRef}
          role="menu"
          aria-label={`Assign ${title} to child profile`}
          style={
            menuPos
              ? { top: menuPos.top, left: menuPos.left, maxHeight: menuPos.maxHeight }
              : { top: 0, left: 0, visibility: 'hidden' }
          }
          className="fixed z-50 w-48 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-white/10 bg-[#151922] p-1.5 shadow-2xl shadow-black/70"
        >
          <p className="px-2 py-1 text-[11px] font-medium tracking-wide text-white/40 uppercase">Child shortlist</p>
          {childProfiles.map((child) => {
            const on = assigned.includes(child.id)
            return (
              <button
                key={child.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                disabled={assign.isPending}
                onClick={() => assign.mutate({ childId: child.id, tmdbId, save: !on })}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${
                  on ? 'bg-accent/15 text-accent-strong' : 'text-white/75 hover:bg-white/5 hover:text-white'
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{child.name}</span>
                {child.max_certificate && <span className="text-xs opacity-50">{child.max_certificate}</span>}
                {on && <span aria-hidden>✓</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function getExpectedReaction(item: OutlierTitle): Reaction {
  if (item.outlier_type === 'predicted_dislike_user_liked') {
    return item.predicted_match >= 35 ? 'okay' : 'disliked'
  }
  if (item.outlier_type === 'predicted_like_user_disliked') {
    return item.predicted_match >= 80 ? 'loved' : 'liked'
  }
  if (item.outlier_type === 'loved_rewatch') {
    return item.predicted_match < 40 ? 'disliked' : item.predicted_match < 60 ? 'okay' : 'liked'
  }
  return item.predicted_match >= 80
    ? 'loved'
    : item.predicted_match >= 60
      ? 'liked'
      : item.predicted_match >= 35
        ? 'okay'
        : 'disliked'
}

function OutlierStepperBar({
  index,
  total,
  totalCount,
  isConfirmed,
  onPrev,
  onNext,
}: {
  index: number
  total: number
  totalCount: number
  isConfirmed: boolean
  onPrev: () => void
  onNext: () => void
}) {
  const isLast = index >= total - 1
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#161a24] px-3.5 py-2 sm:px-5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-white">🎯 Review Outliers</span>
        <span className="rounded-full bg-accent/20 px-2 py-0.5 text-[11px] font-semibold text-accent-strong tabular-nums">
          {index + 1} of {total}
        </span>
        {totalCount > total && (
          <span className="hidden rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/60 sm:inline">
            Top {total} of {totalCount}
          </span>
        )}
        {isConfirmed && (
          <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
            ✓ Reviewed
          </span>
        )}
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          variant="ghost"
          onClick={onPrev}
          disabled={index === 0}
          className="px-2.5 py-1 text-xs"
        >
          ← <span className="hidden sm:inline">Previous</span>
        </Button>
        <Button
          variant="ghost"
          onClick={onNext}
          className="px-2 py-1 text-xs text-white/60 hover:text-white"
        >
          Skip
        </Button>
        <Button onClick={onNext} className="px-3 py-1 text-xs">
          {isLast
            ? totalCount > total
              ? `Finish Batch (${total}/${totalCount})`
              : 'Finish & Close'
            : 'Next Outlier →'}
        </Button>
      </div>
    </div>
  )
}

function OutlierBanner({
  item,
  isConfirmed,
  onConfirm,
  confirmPending,
}: {
  item: OutlierTitle
  isConfirmed: boolean
  onConfirm: () => void
  confirmPending: boolean
}) {
  const queryClient = useQueryClient()
  const { film, save } = useReaction(item.tmdb_id)
  const expected = getExpectedReaction(item)
  const activeReaction: Reaction | null = film?.reaction ?? (item.reaction as Reaction) ?? null
  const isCleared = Boolean(film && !film.reaction && film.watched)

  const clearRating = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/api/v1/titles/{tmdb_id}/clear-rating', {
        params: { path: { tmdb_id: item.tmdb_id } },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: () => {
      refreshAfterReaction(queryClient, item.tmdb_id)
      onConfirm()
    },
  })

  const swapReaction = (next: Reaction) => {
    save.mutate({
      reaction: next,
      watched: true,
      tags: film?.tags ?? item.tags ?? [],
      note: film?.note ?? item.note ?? '',
    })
    onConfirm()
  }

  const config =
    item.outlier_type === 'loved_rewatch'
      ? {
          wrap: 'border-accent/30 bg-accent/10',
          titleClass: 'text-accent-strong',
          title: '❤️ Rewatch check',
          body: (
            <>
              You marked this movie <strong className="text-white">Rewatch anytime</strong>, while we predicted{' '}
              <strong className="text-white">{item.predicted_match}% match</strong>. Would you really watch it again?
            </>
          ),
          swap: { reaction: 'liked' as Reaction, label: 'Once was enough → Liked' },
        }
      : item.outlier_type === 'predicted_dislike_user_liked'
        ? {
            wrap: 'border-amber-500/30 bg-amber-500/10',
            titleClass: 'text-amber-300',
            title: '⚡ Unexpected favorite',
            body: (
              <>
                Predicted <strong className="text-white">{item.predicted_match}% match</strong>, yet you rated it{' '}
                <strong className="text-white">Liked</strong>. Tag what worked below so your taste profile learns from it.
              </>
            ),
            swap: { reaction: 'disliked' as Reaction, label: 'Lower to Didn’t like' },
          }
        : {
            wrap: 'border-rose-500/30 bg-rose-500/10',
            titleClass: 'text-rose-300',
            title: '💔 Unexpected dislike',
            body: (
              <>
                Predicted <strong className="text-white">{item.predicted_match}% match</strong>, but you rated it{' '}
                <strong className="text-white">Didn’t like</strong>. Tag what didn’t work below, or adjust your rating above.
              </>
            ),
            swap: { reaction: 'liked' as Reaction, label: 'Actually liked it' },
          }

  return (
    <div className={`space-y-2.5 rounded-xl border p-3.5 ${config.wrap}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-xs font-semibold ${config.titleClass}`}>{config.title}</span>
        <div className="flex items-center gap-1.5 text-[11px] text-white/60">
          <span>Expected:</span>
          <ReactionBadge reaction={expected} size="xs" />
        </div>
      </div>
      <p className="text-xs leading-relaxed text-white/85">{config.body}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onConfirm}
            disabled={confirmPending}
            className="cursor-pointer rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
          >
            {isConfirmed ? '✓ Rating confirmed' : '✓ Keep rating as-is'}
          </button>
          <button
            type="button"
            onClick={() => swapReaction(config.swap.reaction)}
            disabled={save.isPending}
            className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors disabled:opacity-50 ${
              activeReaction === config.swap.reaction
                ? 'border-accent/50 bg-accent/20 font-medium text-accent-strong'
                : 'border-white/15 bg-white/5 text-white/80 hover:bg-white/10'
            }`}
          >
            <ReactionIcon reaction={config.swap.reaction} className="size-3.5" />
            <span>{config.swap.label}</span>
          </button>
        </div>
        <button
          type="button"
          onClick={() => clearRating.mutate()}
          disabled={clearRating.isPending || isCleared}
          className="cursor-pointer text-xs font-medium text-white/65 underline decoration-white/25 underline-offset-2 transition-colors hover:text-rose-300 disabled:opacity-50"
        >
          {isCleared ? '✓ Cleared (kept watched)' : 'Don’t remember? Keep as watched'}
        </button>
      </div>
      {(save.error || clearRating.error) && (
        <ErrorText>{(save.error ?? clearRating.error)?.message}</ErrorText>
      )}
    </div>
  )
}

