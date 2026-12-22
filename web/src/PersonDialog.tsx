import type { components, Reaction } from '@iwanttowatch/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import {
  api,
  fetchTitleDetail,
  ratingToReaction,
  type TitlePreview,
  useFavoritePerson,
  usePerson,
  useQuickRate,
} from './api'
import { ReactionBadge, ReactionIcon } from './RateDialog'
import { JellyfinLogo, ProviderLogo } from './Streaming'
import { ImdbBadge, MatchBadge } from './TitleDialog'
import { Button, ErrorText, Poster } from './ui'

type PersonCredit = components['schemas']['PersonCredit']
type PersonDetail = components['schemas']['PersonDetail']

const isFilmAvailable = (f: PersonCredit) =>
  Boolean(f.in_library || (f.streaming_offers?.length ?? f.streaming_services?.length ?? 0) > 0)

const PRIMARY_ROLE_ORDER = [
  'Director',
  'Actor',
  'Producer',
  'Executive Producer',
  'Screenplay',
  'Writer',
  'Story',
  'Dialogue',
]

const COLLAPSED_ROLES_LIMIT = 6

const getCreditRoles = (f: PersonCredit): string[] => {
  if (f.roles && f.roles.length > 0) return f.roles
  const out: string[] = []
  if (f.job) out.push(f.job)
  if (f.character || !f.job) out.push('Actor')
  return out
}

const getRoleOptions = (films: PersonCredit[]): { role: string; count: number }[] => {
  const counts = new Map<string, number>()
  for (const film of films) {
    for (const role of new Set(getCreditRoles(film))) {
      counts.set(role, (counts.get(role) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([role, count]) => ({ role, count }))
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count
      const ai = PRIMARY_ROLE_ORDER.indexOf(a.role)
      const bi = PRIMARY_ROLE_ORDER.indexOf(b.role)
      if (ai !== -1 || bi !== -1) {
        return (ai === -1 ? Infinity : ai) - (bi === -1 ? Infinity : bi)
      }
      return a.role.localeCompare(b.role)
    })
}

export function HeartIcon({ filled, className = 'size-4' }: { filled: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={filled ? '0' : '2'}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </svg>
  )
}

function FilmCreditTile({
  film,
  activeRole = null,
  isPopular = false,
  scoringMatch = false,
  ratingBusy = false,
  onPrefetchSchedule,
  onPrefetchCancel,
  onPrefetchImmediate,
  onSelect,
  onQuickRate,
}: {
  film: PersonCredit
  activeRole?: string | null
  isPopular?: boolean
  scoringMatch?: boolean
  ratingBusy?: boolean
  onPrefetchSchedule: (tmdbId: number) => void
  onPrefetchCancel: () => void
  onPrefetchImmediate: (tmdbId: number) => void
  onSelect: (film: PersonCredit) => void
  onQuickRate: (film: PersonCredit, reaction: Reaction | 'watched') => void
}) {
  const reaction =
    (film.user_reaction as Reaction | null) ||
    (film.user_rating !== null && film.user_rating !== undefined
      ? ratingToReaction(film.user_rating)
      : null)

  const roleLabel = activeRole
    ? activeRole === 'Actor'
      ? film.character
        ? `as ${film.character}`
        : 'Actor'
      : activeRole
    : film.character
      ? film.job
        ? `${film.job} · as ${film.character}`
        : `as ${film.character}`
      : film.job || ''

  const isAvailable = isFilmAvailable(film)
  const hasWatchBadges = Boolean(film.in_library || (film.streaming_offers?.length ?? 0) > 0)

  const posterCard = (
    <div
      className={`relative overflow-hidden rounded-xl transition-all duration-200 ${
        isPopular
          ? 'bg-[#11141b]'
          : 'border border-white/10 bg-white/[0.03] shadow-lg group-hover:-translate-y-0.5 group-hover:border-accent/60 group-hover:shadow-[0_10px_28px_rgba(0,0,0,0.6)]'
      }`}
    >
      <button
        type="button"
        onMouseEnter={() => onPrefetchSchedule(film.tmdb_id)}
        onMouseLeave={onPrefetchCancel}
        onFocus={() => onPrefetchImmediate(film.tmdb_id)}
        onClick={() => onSelect(film)}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        aria-label={`${film.title}${film.year ? ` (${film.year})` : ''}`}
      >
        <Poster
          path={film.poster_path ?? null}
          title={film.title}
          className="w-full rounded-none"
        />

        {/* Top-left Match + IMDb/TMDb overlay */}
        <div className="pointer-events-none absolute top-2 left-2 flex flex-wrap items-center gap-1">
          {film.match !== null && film.match !== undefined ? (
            <MatchBadge match={film.match} className="shadow-lg shadow-black/60" />
          ) : scoringMatch ? (
            <span
              title="Calculating match…"
              aria-label="Calculating match"
              className="inline-grid size-8 shrink-0 animate-pulse place-items-center rounded-full bg-black/75 ring-1 ring-white/15 backdrop-blur-sm"
            >
              <span className="size-3 animate-spin rounded-full border-2 border-amber-300/80 border-t-transparent" />
            </span>
          ) : null}
          {film.imdb_rating !== null && film.imdb_rating !== undefined ? (
            <ImdbBadge
              imdb={{ id: '', rating: film.imdb_rating, votes: film.imdb_votes ?? 0 }}
              className="shadow-lg shadow-black/60"
            />
          ) : film.vote_average ? (
            <span className="rounded-full border border-white/10 bg-black/75 px-1.5 py-0.5 text-[10px] font-semibold text-white/80 tabular-nums shadow-md backdrop-blur-sm">
              TMDb {film.vote_average.toFixed(1)}
            </span>
          ) : null}
        </div>

        {/* Bottom-left Available to watch badge (fades out on hover when quick-rate dock appears) */}
        {isAvailable && (
          <span
            title="Available to watch"
            aria-label="Available to watch"
            className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-black/75 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 shadow-md backdrop-blur-md transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0"
          >
            <span className="text-[8px]" aria-hidden="true">
              ▶
            </span>
            <span>Watch</span>
          </span>
        )}
      </button>

      {/* Bottom quick-rate hover dock */}
      <div
        className="absolute inset-x-2 bottom-2 z-10 flex items-center justify-center gap-0.5 rounded-full border border-white/15 bg-black/75 p-0.5 opacity-0 shadow-xl shadow-black/60 backdrop-blur-md transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
        role="group"
        aria-label={`Quick rate ${film.title}`}
        onClick={(e) => e.stopPropagation()}
      >
        {(
          [
            { id: 'watched', label: 'Watched', active: Boolean(film.watched && !reaction), activeCls: 'bg-white/20 text-white' },
            { id: 'disliked', label: 'Didn’t like', active: reaction === 'disliked', activeCls: 'bg-rose-500/30 text-rose-300' },
            { id: 'liked', label: 'Liked', active: reaction === 'liked', activeCls: 'bg-emerald-500/30 text-emerald-300' },
            { id: 'loved', label: 'Loved', active: reaction === 'loved', activeCls: 'bg-rose-500/30 text-rose-300' },
          ] as const
        ).map((btn) => (
          <button
            key={btn.id}
            type="button"
            disabled={ratingBusy}
            title={btn.label}
            aria-label={btn.label}
            aria-pressed={btn.active}
            onClick={() => onQuickRate(film, btn.id)}
            className={`rounded-full p-1.5 transition-colors disabled:opacity-50 ${
              btn.active ? btn.activeCls : 'text-white/75 hover:bg-white/15 hover:text-white'
            }`}
          >
            <ReactionIcon reaction={btn.id} className="size-3.5" />
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <div className="group flex flex-col text-left">
      {isPopular ? (
        <div className="rounded-[13px] bg-[linear-gradient(155deg,rgba(252,211,77,0.9)_0%,rgba(245,158,11,0.55)_45%,rgba(245,158,11,0.18)_100%)] p-[1.5px] shadow-lg transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-[0_10px_28px_rgba(0,0,0,0.6)]">
          {posterCard}
        </div>
      ) : (
        posterCard
      )}

      {/* Metadata below poster */}
      <div className="mt-2 flex items-start justify-between gap-1.5 px-0.5">
        <button
          type="button"
          onClick={() => onSelect(film)}
          className="min-w-0 flex-1 text-left focus-visible:outline-none"
        >
          <div className="truncate text-xs font-semibold text-white transition-colors group-hover:text-accent">
            {film.title}
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-white/50">
            {film.year && <span className="shrink-0 tabular-nums">{film.year}</span>}
            {film.year && roleLabel && <span className="shrink-0">·</span>}
            {roleLabel && <span className="truncate text-white/60">{roleLabel}</span>}
          </div>
        </button>

        {hasWatchBadges && (
          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {film.in_library && (
              <span title="On Jellyfin" className="inline-flex items-center">
                <JellyfinLogo className="size-4" />
                <span className="sr-only">On Jellyfin</span>
              </span>
            )}
            {film.streaming_offers?.slice(0, 2).map((offer) => (
              <span
                key={offer.provider_id}
                title={`On ${offer.name}${offer.kind === 'flatrate' ? '' : ' (free)'}`}
                className="inline-flex items-center"
              >
                <ProviderLogo path={offer.logo_path} name={offer.name} className="size-4" />
                <span className="sr-only">On {offer.name}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Personal reaction / watched pill */}
      {(reaction || film.watched) && (
        <div className="mt-1 px-0.5">
          {reaction ? (
            <ReactionBadge reaction={reaction} />
          ) : (
            <span className="inline-flex rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] font-medium text-white/50">
              ✓ Watched
            </span>
          )}
        </div>
      )}
    </div>
  )
}

interface PersonDialogProps {
  personId: number | null
  onClose: () => void
  onSelectFilm?: (tmdbId: number) => void
  /** When opened from a film, returns to it; backLabel names that film. */
  onBack?: () => void
  backLabel?: string
}

export default function PersonDialog({
  personId,
  onClose,
  onSelectFilm,
  onBack,
  backLabel,
}: PersonDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const queryClient = useQueryClient()
  const prefetchTimer = useRef<number | null>(null)
  const personQuery = usePerson(personId)
  const favoriteMutation = useFavoritePerson()
  const quickRate = useQuickRate()
  const [prevPersonId, setPrevPersonId] = useState<number | null>(personId)
  const [roleFilter, setRoleFilter] = useState<string>('all')
  const [rolesExpanded, setRolesExpanded] = useState(false)
  const [sortBy, setSortBy] = useState<'popular' | 'available' | 'newest' | 'rating'>('popular')
  const [filmSearch, setFilmSearch] = useState('')
  const [bioExpanded, setBioExpanded] = useState(false)
  const [scoringMatchIds, setScoringMatchIds] = useState<Set<number>>(new Set())
  const attemptedMatchKeys = useRef<Set<string>>(new Set())

  if (personId !== prevPersonId) {
    setPrevPersonId(personId)
    setRoleFilter('all')
    setRolesExpanded(false)
    setSortBy('popular')
    setFilmSearch('')
    setBioExpanded(false)
    setScoringMatchIds(new Set())
  }

  const person = personQuery.data

  useEffect(() => {
    if (personId !== null) {
      dialog.current?.showModal()
    } else {
      dialog.current?.close()
    }
  }, [personId])

  const handleClose = () => {
    dialog.current?.close()
    onClose()
  }

  const allFilms = person?.filmography ?? []
  const roleOptions = getRoleOptions(allFilms)
  const hasMultipleRoles = roleOptions.length > 1
  const hiddenRoleCount = Math.max(0, roleOptions.length - COLLAPSED_ROLES_LIMIT)
  const visibleRoleOptions =
    rolesExpanded || hiddenRoleCount === 0
      ? roleOptions
      : roleOptions.slice(0, COLLAPSED_ROLES_LIMIT)
  const activeRole = hasMultipleRoles && roleFilter !== 'all' ? roleFilter : null

  const roleFilteredFilms = activeRole
    ? allFilms.filter((f) => getCreditRoles(f).includes(activeRole))
    : allFilms

  const normalizedQuery = filmSearch.trim().toLowerCase()
  const isSearching = normalizedQuery.length > 0
  const matchesFilmQuery = (f: PersonCredit) => {
    if (!isSearching) return true
    return (
      f.title.toLowerCase().includes(normalizedQuery) ||
      f.original_title.toLowerCase().includes(normalizedQuery) ||
      (f.character?.toLowerCase().includes(normalizedQuery) ?? false) ||
      (f.year !== null && f.year !== undefined && String(f.year).includes(normalizedQuery))
    )
  }

  const baseFilms = isSearching ? roleFilteredFilms.filter(matchesFilmQuery) : roleFilteredFilms
  const displayedFilms =
    sortBy === 'popular'
      ? baseFilms
      : [...baseFilms].sort((a, b) => {
          if (sortBy === 'available') {
            return Number(isFilmAvailable(b)) - Number(isFilmAvailable(a))
          }
          if (sortBy === 'newest') {
            return (b.year ?? -1) - (a.year ?? -1) || (b.vote_count ?? 0) - (a.vote_count ?? 0)
          }
          return (b.vote_average ?? -1) - (a.vote_average ?? -1) || (b.vote_count ?? 0) - (a.vote_count ?? 0)
        })

  const availableDisplayedCount = displayedFilms.filter(isFilmAvailable).length
  const hasAudienceVotes = (f: PersonCredit) => (f.vote_count ?? 0) > 0 || (f.imdb_votes ?? 0) > 0
  const canHighlightPopular = roleFilteredFilms.length >= 5
  const maxPopular = Math.min(5, Math.floor(roleFilteredFilms.length / 2))
  const popularFilms = canHighlightPopular
    ? roleFilteredFilms.filter(hasAudienceVotes).slice(0, maxPopular)
    : []
  const popularIds = new Set(popularFilms.map((f) => f.tmdb_id))
  const otherFilms = canHighlightPopular
    ? roleFilteredFilms.filter((f) => !popularIds.has(f.tmdb_id))
    : roleFilteredFilms
  const hasPopularHighlights = canHighlightPopular && popularFilms.length > 0 && otherFilms.length > 0

  const matchScopeFilms = activeRole ? roleFilteredFilms : allFilms
  const matchScopeVoted = matchScopeFilms.filter(hasAudienceVotes)
  const topFivePopular = (matchScopeVoted.length > 0 ? matchScopeVoted : matchScopeFilms).slice(0, 5)
  const popularTargetCsv = topFivePopular
    .filter(
      (f) =>
        (f.match === null || f.match === undefined) &&
        (!f.watched || (f.user_rating !== null && f.user_rating !== undefined)),
    )
    .map((f) => f.tmdb_id)
    .join(',')
  const activePersonId = person?.id ?? null
  // Patching in the scores bumps the query's update time, so keying on it re-asked for
  // films the server can't score, forever. Each set of films is asked about once.
  const matchAttemptKey =
    activePersonId !== null && popularTargetCsv ? `${activePersonId}:${popularTargetCsv}` : null

  useEffect(() => {
    if (
      personId === null ||
      activePersonId === null ||
      personId !== activePersonId ||
      personQuery.isLoading ||
      personQuery.isFetching ||
      !popularTargetCsv ||
      !matchAttemptKey ||
      attemptedMatchKeys.current.has(matchAttemptKey)
    ) {
      return
    }

    const idsToScore = popularTargetCsv.split(',').map(Number)
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return
      attemptedMatchKeys.current.add(matchAttemptKey)
      setScoringMatchIds(new Set(idsToScore))

      void api
        .POST('/api/v1/people/{person_id}/matches', {
          params: { path: { person_id: activePersonId } },
          body: { tmdb_ids: idsToScore },
          signal: controller.signal,
        })
        .then(({ data }) => {
          if (controller.signal.aborted || !data?.matches?.length) return
          const byId = new Map(data.matches.map((m) => [m.tmdb_id, m]))
          queryClient.setQueryData<PersonDetail | null>(['person', activePersonId], (current) => {
            if (!current) return current
            const patchCredit = (credit: PersonCredit): PersonCredit => {
              const updated = byId.get(credit.tmdb_id)
              if (!updated) return credit
              return {
                ...credit,
                match: updated.match ?? credit.match,
                imdb_rating: updated.imdb_rating ?? credit.imdb_rating,
                imdb_votes: updated.imdb_votes ?? credit.imdb_votes,
              }
            }
            return {
              ...current,
              filmography: current.filmography?.map(patchCredit),
              affinity: current.affinity
                ? {
                    ...current.affinity,
                    rated_films: current.affinity.rated_films?.map(patchCredit),
                  }
                : current.affinity,
            }
          })
        })
        .catch(() => {
          // Non-blocking background enrichment; leave existing UI untouched on failure.
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setScoringMatchIds(new Set())
          }
        })
    }, 350)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
      setScoringMatchIds(new Set())
    }
  }, [
    personId,
    activePersonId,
    personQuery.isLoading,
    personQuery.isFetching,
    popularTargetCsv,
    matchAttemptKey,
    queryClient,
  ])

  const prefetchFilm = (tmdbId: number) => {
    void queryClient.prefetchQuery({
      queryKey: ['title', tmdbId],
      queryFn: () => fetchTitleDetail(tmdbId),
      staleTime: 60_000,
    })
  }

  const schedulePrefetch = (tmdbId: number) => {
    if (prefetchTimer.current !== null) {
      window.clearTimeout(prefetchTimer.current)
    }
    prefetchTimer.current = window.setTimeout(() => {
      prefetchTimer.current = null
      prefetchFilm(tmdbId)
    }, 120)
  }

  const cancelPrefetch = () => {
    if (prefetchTimer.current !== null) {
      window.clearTimeout(prefetchTimer.current)
      prefetchTimer.current = null
    }
  }

  useEffect(() => () => cancelPrefetch(), [])

  const handleSelectFilm = (film: PersonCredit) => {
    cancelPrefetch()
    queryClient.setQueryData<TitlePreview>(['title-preview', film.tmdb_id], {
      title: film.title,
      year: film.year,
      poster_path: film.poster_path,
      match: film.match,
      imdb:
        film.imdb_rating !== null && film.imdb_rating !== undefined
          ? { id: '', rating: film.imdb_rating, votes: film.imdb_votes ?? 0 }
          : null,
    })
    if (onSelectFilm) {
      onSelectFilm(film.tmdb_id)
    }
  }

  const handleQuickRate = (film: PersonCredit, next: Reaction | 'watched') => {
    const nextReaction = next === 'watched' ? null : next
    if (activePersonId !== null) {
      queryClient.setQueryData<PersonDetail | null>(['person', activePersonId], (current) => {
        if (!current) return current
        const patchCredit = (credit: PersonCredit): PersonCredit =>
          credit.tmdb_id === film.tmdb_id
            ? { ...credit, watched: true, user_reaction: nextReaction }
            : credit
        return {
          ...current,
          filmography: current.filmography?.map(patchCredit),
        }
      })
    }
    quickRate.mutate({
      tmdbId: film.tmdb_id,
      reaction: nextReaction,
      watched: true,
    })
  }

  const toggleFavorite = () => {
    if (!person) return
    favoriteMutation.mutate({
      personId: person.id,
      favorite: !person.is_favorite,
      name: person.name,
      role: person.known_for_department ?? undefined,
      profilePath: person.profile_path,
    })
  }

  const reactionTotal = person
    ? person.affinity.loved_count + person.affinity.liked_count + person.affinity.disliked_count
    : 0
  const affinityScore = person
    ? person.affinity.average_rating !== null && person.affinity.average_rating !== undefined
      ? Math.round(Math.max(0, Math.min(100, person.affinity.average_rating * 10)))
      : reactionTotal > 0
        ? Math.round(
            (person.affinity.loved_count * 100 +
              person.affinity.liked_count * 75 +
              person.affinity.disliked_count * 20) /
              reactionTotal,
          )
        : null
    : null

  return (
    <dialog
      ref={dialog}
      onClose={handleClose}
      onClick={(e) => e.target === dialog.current && handleClose()}
      aria-label={person ? `${person.name} details` : 'Person details'}
      className="m-auto h-[calc(100dvh-1rem)] max-h-none w-[calc(100vw-1rem)] max-w-none flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#11141b] p-0 text-[#e7e9ee] shadow-2xl open:flex backdrop:bg-black/70 sm:h-[min(88dvh,56rem)] sm:w-[min(90vw,76rem)]"
    >
      {personQuery.isLoading && (
        <div className="flex h-64 flex-1 items-center justify-center">
          <span className="size-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
        </div>
      )}

      {personQuery.error && (
        <div className="p-6">
          <ErrorText>{personQuery.error.message}</ErrorText>
          <div className="mt-4 flex justify-end">
            <Button variant="ghost" onClick={handleClose}>
              Close
            </Button>
          </div>
        </div>
      )}

      {person && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
          {/* LEFT PANE (~25%): Rich Person Dossier */}
          <aside className="flex shrink-0 flex-col border-b border-white/10 bg-gradient-to-b from-[#151924] to-[#0e1118] p-4 sm:w-[26%] sm:min-w-[250px] sm:max-w-[310px] sm:overflow-y-auto sm:border-r sm:border-b-0 sm:p-5">
            {/* Top nav row */}
            <div className="flex items-center justify-between gap-2">
              {onBack ? (
                <button
                  type="button"
                  onClick={onBack}
                  className="min-w-0 truncate rounded-lg px-2 py-1 text-xs font-semibold text-white/65 transition-colors hover:bg-white/10 hover:text-white"
                >
                  ← {backLabel ? `Back to ${backLabel}` : 'Back'}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={handleClose}
                className="flex size-7 shrink-0 items-center justify-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white sm:hidden"
                aria-label="Close"
              >
                <svg viewBox="0 0 20 20" fill="currentColor" className="size-4">
                  <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                </svg>
              </button>
            </div>

            {/* Centered circular avatar (desktop) / compact profile row (mobile) */}
            <div className="mt-2.5 flex items-center gap-3.5 sm:mt-3 sm:flex-col sm:gap-0 sm:text-center">
              <div className="relative size-16 shrink-0 overflow-hidden rounded-full border border-white/15 bg-white/5 shadow-xl ring-1 ring-white/10 sm:size-32">
                {person.profile_path ? (
                  <img
                    src={`https://image.tmdb.org/t/p/h632${person.profile_path}`}
                    alt={person.name}
                    className="h-full w-full object-cover object-[50%_20%]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-amber-600/35 via-slate-800 to-[#0e1118] text-xl font-black tracking-tight text-white/40 sm:text-3xl">
                    {person.name.slice(0, 2).toUpperCase()}
                  </div>
                )}
              </div>

              {/* Desktop title + department */}
              <div className="mt-3 hidden flex-col items-center sm:flex">
                <h2 className="text-xl font-bold leading-tight tracking-tight text-white">
                  {person.name}
                </h2>
                {person.known_for_department && (
                  <span className="mt-1.5 inline-flex rounded-full border border-white/10 bg-white/10 px-2.5 py-0.5 text-[10px] font-semibold text-white/85">
                    {person.known_for_department}
                  </span>
                )}
              </div>

              {/* Mobile-only title + department */}
              <div className="min-w-0 flex-1 sm:hidden">
                <h2 className="truncate text-lg font-bold tracking-tight text-white">{person.name}</h2>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-white/55">
                  {person.known_for_department && (
                    <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/80">
                      {person.known_for_department}
                    </span>
                  )}
                  {person.birthday && <span>Born {person.birthday.slice(0, 4)}</span>}
                </div>
              </div>
            </div>

            {/* Birth & Death facts (desktop) */}
            {(person.birthday || person.deathday) && (
              <p className="mt-2 hidden text-center text-[11px] leading-relaxed text-white/50 sm:block">
                {person.birthday && (
                  <>
                    Born {person.birthday.slice(0, 4)}
                    {person.place_of_birth ? ` in ${person.place_of_birth}` : ''}
                  </>
                )}
                {person.deathday && <> (Died {person.deathday.slice(0, 4)})</>}
              </p>
            )}

            {/* Favourite button */}
            <button
              type="button"
              onClick={toggleFavorite}
              disabled={favoriteMutation.isPending}
              className={`mt-3 flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                person.is_favorite
                  ? 'border-red-500/40 bg-red-500/15 text-red-300 hover:bg-red-500/25'
                  : 'border-white/10 bg-white/5 text-white/75 hover:border-white/20 hover:text-white'
              }`}
            >
              <HeartIcon filled={person.is_favorite} className="size-3.5" />
              <span>{person.is_favorite ? 'In your favourites' : 'Add to favourites'}</span>
            </button>

            {/* Taste Affinity Card */}
            <div className="mt-3.5 rounded-xl border border-white/10 bg-black/25 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold tracking-wider uppercase text-accent">
                  Taste affinity
                </span>
                {affinityScore !== null && (
                  <span className="text-xs font-bold tabular-nums text-emerald-300">{affinityScore}%</span>
                )}
              </div>

              {person.affinity.rated_count > 0 ? (
                <>
                  {affinityScore !== null && (
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                      <div
                        className="h-full rounded-full bg-gradient-to-r from-accent to-emerald-400 transition-all"
                        style={{ width: `${affinityScore}%` }}
                      />
                    </div>
                  )}
                  <p className="mt-1.5 text-[11px] text-white/50">
                    Based on {person.affinity.rated_count}{' '}
                    {person.affinity.rated_count === 1 ? 'film' : 'films'}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {person.affinity.loved_count > 0 && (
                      <ReactionBadge reaction="loved" label={`${person.affinity.loved_count} Loved`} />
                    )}
                    {person.affinity.liked_count > 0 && (
                      <ReactionBadge reaction="liked" label={`${person.affinity.liked_count} Liked`} />
                    )}
                    {person.affinity.disliked_count > 0 && (
                      <ReactionBadge reaction="disliked" label={`${person.affinity.disliked_count} Disliked`} />
                    )}
                  </div>
                </>
              ) : (
                <p className="mt-1.5 text-[11px] leading-relaxed text-white/50">
                  Hover any film tile to rate it and teach iWantToWatch your taste.
                </p>
              )}
            </div>

            {/* Roles filter (shown when a person has multiple roles) */}
            {hasMultipleRoles && (
              <div className="mt-4">
                <span className="text-[10px] font-semibold tracking-wider uppercase text-white/40">
                  Roles
                </span>

                {/* Desktop: vertical list on the left sidebar */}
                <div
                  role="group"
                  aria-label="Filter filmography by role"
                  className="mt-1.5 hidden flex-col gap-1 sm:flex"
                >
                  <button
                    type="button"
                    aria-pressed={roleFilter === 'all'}
                    onClick={() => setRoleFilter('all')}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      roleFilter === 'all'
                        ? 'bg-accent/15 font-semibold text-accent ring-1 ring-inset ring-accent/35'
                        : 'text-white/70 hover:bg-white/5 hover:text-white'
                    }`}
                  >
                    <span className="truncate">All roles</span>
                    <span
                      className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                        roleFilter === 'all'
                          ? 'bg-accent/20 text-accent'
                          : 'bg-white/10 text-white/55'
                      }`}
                    >
                      {allFilms.length}
                    </span>
                  </button>
                  {visibleRoleOptions.map(({ role, count }) => {
                    const active = roleFilter === role
                    return (
                      <button
                        key={role}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setRoleFilter(role)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                          active
                            ? 'bg-accent/15 font-semibold text-accent ring-1 ring-inset ring-accent/35'
                            : 'text-white/70 hover:bg-white/5 hover:text-white'
                        }`}
                      >
                        <span className="truncate">{role}</span>
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                            active
                              ? 'bg-accent/20 text-accent'
                              : 'bg-white/10 text-white/55'
                          }`}
                        >
                          {count}
                        </span>
                      </button>
                    )
                  })}
                  {hiddenRoleCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setRolesExpanded(!rolesExpanded)}
                      className="mt-0.5 self-start px-2.5 py-1 text-xs font-medium text-accent hover:underline"
                    >
                      {rolesExpanded ? 'Show fewer' : `Show ${hiddenRoleCount} more`}
                    </button>
                  )}
                </div>

                {/* Mobile: compact wrapping pills */}
                <div
                  role="group"
                  aria-label="Filter filmography by role"
                  className="mt-1.5 flex flex-wrap gap-1.5 sm:hidden"
                >
                  <button
                    type="button"
                    aria-pressed={roleFilter === 'all'}
                    onClick={() => setRoleFilter('all')}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                      roleFilter === 'all'
                        ? 'border-accent/40 bg-accent/15 font-semibold text-accent'
                        : 'border-white/10 bg-white/5 text-white/70 hover:text-white'
                    }`}
                  >
                    <span>All</span>
                    <span className="text-[10px] tabular-nums opacity-75">{allFilms.length}</span>
                  </button>
                  {visibleRoleOptions.map(({ role, count }) => {
                    const active = roleFilter === role
                    return (
                      <button
                        key={role}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setRoleFilter(role)}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors ${
                          active
                            ? 'border-accent/40 bg-accent/15 font-semibold text-accent'
                            : 'border-white/10 bg-white/5 text-white/70 hover:text-white'
                        }`}
                      >
                        <span>{role}</span>
                        <span className="text-[10px] tabular-nums opacity-75">{count}</span>
                      </button>
                    )
                  })}
                  {hiddenRoleCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setRolesExpanded(!rolesExpanded)}
                      className="rounded-full px-2 py-1 text-xs font-medium text-accent hover:underline"
                    >
                      {rolesExpanded ? 'Show fewer' : `+${hiddenRoleCount} more`}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Biography */}
            {person.biography && (
              <div className="mt-4 hidden sm:block">
                <span className="text-[10px] font-semibold tracking-wider uppercase text-white/40">
                  About
                </span>
                <p
                  className={`mt-1.5 text-xs leading-relaxed text-white/70 ${
                    bioExpanded ? '' : 'line-clamp-5'
                  }`}
                >
                  {person.biography}
                </p>
                {person.biography.length > 220 && (
                  <button
                    type="button"
                    onClick={() => setBioExpanded(!bioExpanded)}
                    className="mt-1 text-xs font-medium text-accent hover:underline"
                  >
                    {bioExpanded ? 'Show less' : 'Read more'}
                  </button>
                )}
              </div>
            )}
          </aside>

          {/* RIGHT PANE (~75%): Sticky Toolbar + Movie Poster Tile Grid */}
          <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#11141b]">
            {/* Sticky Toolbar */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-white/10 px-4 py-3 sm:px-5 sm:py-3.5">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">Filmography</span>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-white/75">
                  {displayedFilms.length}
                </span>
                {availableDisplayedCount > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-300">
                    <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span className="tabular-nums">{availableDisplayedCount} available</span>
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {allFilms.length > 0 && (
                  <div className="relative">
                    <svg
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-white/35"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z"
                        clipRule="evenodd"
                      />
                    </svg>
                    <input
                      type="text"
                      value={filmSearch}
                      onChange={(e) => setFilmSearch(e.target.value)}
                      placeholder="Search films…"
                      aria-label="Search films under this person"
                      className="w-36 rounded-lg border border-white/10 bg-black/35 py-1.5 pl-8 pr-7 text-xs text-white outline-none transition-colors placeholder:text-white/35 focus:border-accent sm:w-44"
                    />
                    {isSearching && (
                      <button
                        type="button"
                        onClick={() => setFilmSearch('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-white/45 transition-colors hover:bg-white/10 hover:text-white"
                        aria-label="Clear film search"
                        title="Clear search"
                      >
                        <svg viewBox="0 0 20 20" fill="currentColor" className="size-3.5">
                          <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                        </svg>
                      </button>
                    )}
                  </div>
                )}

                <select
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as 'popular' | 'available' | 'newest' | 'rating')
                  }
                  aria-label="Sort filmography"
                  className="rounded-lg border border-white/10 bg-[#0b0d12] px-2.5 py-1.5 text-xs text-white/80 outline-none transition-colors hover:border-white/25 focus:border-accent"
                >
                  <option value="popular">Popular</option>
                  <option value="available">Available first</option>
                  <option value="newest">Newest</option>
                  <option value="rating">Top rated</option>
                </select>

                <button
                  type="button"
                  onClick={handleClose}
                  className="hidden size-7 items-center justify-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white sm:flex"
                  aria-label="Close"
                >
                  <svg viewBox="0 0 20 20" fill="currentColor" className="size-4">
                    <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Scrollable Movie Tile Grid */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
              {displayedFilms.length === 0 ? (
                <div className="flex h-full min-h-48 flex-col items-center justify-center py-12 text-center text-xs text-white/45">
                  {isSearching ? (
                    <div className="space-y-2.5">
                      <p>No films matching “{filmSearch.trim()}”.</p>
                      <button
                        type="button"
                        onClick={() => setFilmSearch('')}
                        className="font-medium text-white/70 hover:text-white hover:underline"
                      >
                        Clear search
                      </button>
                    </div>
                  ) : (
                    <p>No film credits available.</p>
                  )}
                </div>
              ) : (
                <>
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/45">
                    <span>
                      Showing {displayedFilms.length}{' '}
                      {displayedFilms.length === 1 ? 'film' : 'films'}
                      {activeRole ? ` · ${activeRole}` : ''}
                      {scoringMatchIds.size > 0
                        ? ' · Calculating matches…'
                        : ' · Hover a poster to quick-rate'}
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      {hasPopularHighlights && (
                        <span className="inline-flex items-center gap-1.5 text-amber-300/90">
                          <span
                            className="inline-block size-2.5 rounded-sm border border-amber-400 bg-amber-400/20"
                            aria-hidden="true"
                          />
                          <span>Popular</span>
                        </span>
                      )}
                      {availableDisplayedCount > 0 && (
                        <span className="inline-flex items-center gap-1.5 text-emerald-300/90">
                          <span
                            className="inline-flex size-3.5 items-center justify-center rounded-full bg-emerald-500/25 text-[8px] text-emerald-300"
                            aria-hidden="true"
                          >
                            ▶
                          </span>
                          <span>Available to watch</span>
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                    {displayedFilms.map((film) => (
                      <FilmCreditTile
                        key={film.tmdb_id}
                        film={film}
                        activeRole={activeRole}
                        isPopular={hasPopularHighlights && popularIds.has(film.tmdb_id)}
                        scoringMatch={scoringMatchIds.has(film.tmdb_id)}
                        ratingBusy={quickRate.isPending}
                        onPrefetchSchedule={schedulePrefetch}
                        onPrefetchCancel={cancelPrefetch}
                        onPrefetchImmediate={prefetchFilm}
                        onSelect={handleSelectFilm}
                        onQuickRate={handleQuickRate}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </dialog>
  )
}
