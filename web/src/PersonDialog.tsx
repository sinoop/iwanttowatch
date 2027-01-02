import type { components, Me, Reaction } from '@iwanttowatch/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import {
  api,
  fetchTitleDetail,
  titleQueryKey,
  type MediaType,
  ratingToReaction,
  type TitlePreview,
  useFavoritePerson,
  usePerson,
  useQuickRate,
} from './api'
import { ReactionBadge, ReactionIcon } from './RateDialog'
import { MultiSelectBar, SelectModeButton, SelectionCheckboxOverlay } from './MultiSelect'
import { selectionRingClass, useMultiSelect } from './useMultiSelect'
import { JellyfinLogo, ProviderLogo } from './Streaming'
import { ImdbBadge, MatchBadge } from './TitleDialog'
import { Button, ErrorText, Poster, TypeBadge } from './ui'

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

function CompactMatchBadge({ match }: { match: number }) {
  const clamped = Math.max(0, Math.min(100, match))
  const arcColor =
    match >= 80 ? 'text-emerald-400' : match >= 60 ? 'text-accent' : 'text-white/55'
  return (
    <span
      title={`${match}% match`}
      aria-label={`${match}% match`}
      className="inline-grid size-7 shrink-0 place-items-center rounded-full bg-black/85 ring-1 ring-white/15 shadow-md shadow-black/60 backdrop-blur-sm"
    >
      <svg viewBox="0 0 36 36" className="col-start-1 row-start-1 size-[26px] -rotate-90" aria-hidden="true">
        <circle
          cx="18"
          cy="18"
          r="15.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          className="text-white/15"
        />
        {clamped > 0 && (
          <circle
            cx="18"
            cy="18"
            r="15.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${clamped} 100`}
            className={arcColor}
          />
        )}
      </svg>
      <span className="col-start-1 row-start-1 flex items-baseline text-[8.5px] leading-none font-bold tracking-tight text-white tabular-nums">
        {match}
        <span className="text-[6px] font-semibold text-white/70">%</span>
      </span>
    </span>
  )
}

function CompactRatingBadge({
  imdbRating,
  voteAverage,
}: {
  imdbRating?: number | null
  voteAverage?: number | null
}) {
  if (imdbRating !== null && imdbRating !== undefined) {
    const color =
      imdbRating >= 7.5 ? 'text-emerald-400' : imdbRating >= 6.0 ? 'text-accent' : 'text-white/55'
    return (
      <span
        title={`IMDb ${imdbRating.toFixed(1)}`}
        aria-label={`IMDb ${imdbRating.toFixed(1)}`}
        className="inline-flex h-[19px] shrink-0 items-center gap-0.5 rounded-full bg-black/85 px-1.5 text-[9.5px] leading-none font-bold tabular-nums ring-1 ring-white/15 shadow-md shadow-black/60 backdrop-blur-sm"
      >
        <span className="text-[8.5px] text-[#f5c518]" aria-hidden="true">
          ★
        </span>
        <span className={color}>{imdbRating.toFixed(1)}</span>
      </span>
    )
  }
  if (voteAverage) {
    return (
      <span
        title={`TMDb ${voteAverage.toFixed(1)}`}
        aria-label={`TMDb ${voteAverage.toFixed(1)}`}
        className="inline-flex h-[19px] shrink-0 items-center rounded-full bg-black/80 px-1.5 text-[9px] leading-none font-semibold text-white/80 tabular-nums ring-1 ring-white/15 shadow-md backdrop-blur-sm"
      >
        {voteAverage.toFixed(1)}
      </span>
    )
  }
  return null
}

function FilmCreditTile({
  film,
  activeRole = null,
  isPopular = false,
  scoringMatch = false,
  ratingBusy = false,
  selecting = false,
  selected = false,
  onPrefetchSchedule,
  onPrefetchCancel,
  onPrefetchImmediate,
  onSelect,
  onQuickRate,
  onToggleSelect,
}: {
  film: PersonCredit
  activeRole?: string | null
  isPopular?: boolean
  scoringMatch?: boolean
  ratingBusy?: boolean
  selecting?: boolean
  selected?: boolean
  onPrefetchSchedule: (tmdbId: number, mediaType?: MediaType) => void
  onPrefetchCancel: () => void
  onPrefetchImmediate: (tmdbId: number, mediaType?: MediaType) => void
  onSelect: (film: PersonCredit) => void
  onQuickRate: (film: PersonCredit, reaction: Reaction | 'watched') => void
  onToggleSelect: (tmdbId: number, shiftKey?: boolean) => void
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
      className={`relative overflow-hidden rounded-[8.5px] transition-all duration-200 sm:rounded-xl ${
        isPopular
          ? 'bg-[#11141b]'
          : 'border border-white/10 bg-white/[0.03] shadow-lg group-hover:-translate-y-0.5 group-hover:border-accent/60 group-hover:shadow-[0_10px_28px_rgba(0,0,0,0.6)]'
      } ${selectionRingClass(selecting, selected)}`}
    >
      <button
        type="button"
        onMouseEnter={selecting ? undefined : () => onPrefetchSchedule(film.tmdb_id, film.media_type)}
        onMouseLeave={selecting ? undefined : onPrefetchCancel}
        onFocus={selecting ? undefined : () => onPrefetchImmediate(film.tmdb_id, film.media_type)}
        onClick={(e) => (selecting ? onToggleSelect(film.tmdb_id, e.shiftKey) : onSelect(film))}
        aria-pressed={selecting ? selected : undefined}
        className={`block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
          selecting ? 'cursor-pointer select-none' : ''
        }`}
        aria-label={
          selecting
            ? `${selected ? 'Deselect' : 'Select'} ${film.title}`
            : `${film.title}${film.year ? ` (${film.year})` : ''}`
        }
      >
        <Poster
          path={film.poster_path ?? null}
          title={film.title}
          className="w-full rounded-none"
        />
        {!selecting && film.item_type && film.item_type !== 'movie' && (
          <TypeBadge type={film.item_type} className="pointer-events-none absolute bottom-1.5 right-1.5" />
        )}

        {selecting ? (
          <SelectionCheckboxOverlay selected={selected} />
        ) : (
          <>
            {/* Mobile compact top-left Match + top-right Rating overlays */}
            <div className="pointer-events-none absolute top-1.5 left-1.5 sm:hidden">
              {film.match !== null && film.match !== undefined ? (
                <CompactMatchBadge match={film.match} />
              ) : scoringMatch ? (
                <span
                  title="Calculating match…"
                  aria-label="Calculating match"
                  className="inline-grid size-7 shrink-0 animate-pulse place-items-center rounded-full bg-black/75 ring-1 ring-white/15 backdrop-blur-sm"
                >
                  <span className="size-2.5 animate-spin rounded-full border-2 border-amber-300/80 border-t-transparent" />
                </span>
              ) : null}
            </div>
            {(film.imdb_rating !== null && film.imdb_rating !== undefined) || film.vote_average ? (
              <div className="pointer-events-none absolute top-1.5 right-1.5 sm:hidden">
                <CompactRatingBadge imdbRating={film.imdb_rating} voteAverage={film.vote_average} />
              </div>
            ) : null}

            {/* Desktop top-left Match + IMDb/TMDb overlay */}
            <div className="pointer-events-none absolute top-2 left-2 hidden flex-wrap items-center gap-1 sm:flex">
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
          </>
        )}

        {/* Bottom-left Available to watch badge (fades out on hover when quick-rate dock appears) */}
        {isAvailable && (
          <span
            title="Available to watch"
            aria-label="Available to watch"
            className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-0.5 rounded-full border border-emerald-400/40 bg-black/80 px-1.5 py-0.5 text-[8.5px] font-semibold text-emerald-300 shadow-md backdrop-blur-md transition-opacity duration-150 sm:bottom-2 sm:left-2 sm:gap-1 sm:px-2 sm:text-[10px] sm:group-hover:opacity-0 sm:group-focus-within:opacity-0"
          >
            <span className="text-[6.5px] sm:text-[8px]" aria-hidden="true">
              ▶
            </span>
            <span>Watch</span>
          </span>
        )}
      </button>

      {/* Bottom quick-rate hover dock (desktop/pointer) */}
      {!selecting && (
        <div
          className="absolute inset-x-2 bottom-2 z-10 hidden items-center justify-center gap-0.5 rounded-full border border-white/15 bg-black/75 p-0.5 opacity-0 shadow-xl shadow-black/60 backdrop-blur-md transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 sm:flex"
          role="group"
          aria-label={`Quick rate ${film.title}`}
          onClick={(e) => e.stopPropagation()}
        >
        {(
          [
            { id: 'watched', label: 'Watched', active: Boolean(film.watched && !reaction), activeCls: 'bg-white/20 text-white' },
            { id: 'disliked', label: 'Didn’t like — Not for me', active: reaction === 'disliked', activeCls: 'bg-rose-500/30 text-rose-300' },
            { id: 'okay', label: 'Okay — One-time watch', active: reaction === 'okay', activeCls: 'bg-slate-400/30 text-slate-200' },
            { id: 'liked', label: 'Liked — Watch once more', active: reaction === 'liked', activeCls: 'bg-amber-500/30 text-amber-300' },
            { id: 'loved', label: 'Loved — Rewatch anytime', active: reaction === 'loved', activeCls: 'bg-emerald-500/30 text-emerald-300' },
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
      )}
    </div>
  )

  return (
    <div className="group flex flex-col text-left">
      {isPopular ? (
        <div className="rounded-[10px] bg-[linear-gradient(155deg,rgba(252,211,77,0.9)_0%,rgba(245,158,11,0.55)_45%,rgba(245,158,11,0.18)_100%)] p-[1.5px] shadow-lg transition-all duration-200 group-hover:-translate-y-0.5 group-hover:shadow-[0_10px_28px_rgba(0,0,0,0.6)] sm:rounded-[13px]">
          {posterCard}
        </div>
      ) : (
        posterCard
      )}

      {/* Metadata below poster */}
      <div className="mt-1.5 flex items-start justify-between gap-1 px-0.5 sm:mt-2 sm:gap-1.5">
        <button
          type="button"
          onClick={() => onSelect(film)}
          className="min-w-0 flex-1 text-left focus-visible:outline-none"
        >
          <div className="truncate text-[11px] font-semibold text-white transition-colors group-hover:text-accent sm:text-xs">
            {film.title}
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[10px] text-white/50 sm:text-[11px]">
            {film.year && <span className="shrink-0 tabular-nums">{film.year}</span>}
            {film.year && roleLabel && <span className="shrink-0">·</span>}
            {roleLabel && <span className="truncate text-white/60">{roleLabel}</span>}
          </div>
        </button>

        {hasWatchBadges && (
          <div className="flex shrink-0 items-center gap-0.5 pt-0.5 sm:gap-1">
            {film.in_library && (
              <span title="On Jellyfin" className="inline-flex items-center">
                <JellyfinLogo className="size-3.5 sm:size-4" />
                <span className="sr-only">On Jellyfin</span>
              </span>
            )}
            {film.streaming_offers?.slice(0, 2).map((offer) => (
              <span
                key={offer.provider_id}
                title={`On ${offer.name}${offer.kind === 'flatrate' ? '' : ' (free)'}`}
                className="inline-flex items-center"
              >
                <ProviderLogo path={offer.logo_path} name={offer.name} className="size-3.5 sm:size-4" />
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
  onSelectFilm?: (tmdbId: number, mediaType?: MediaType) => void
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
  const [availableOnly, setAvailableOnly] = useState(false)
  const [sortBy, setSortBy] = useState<'popular' | 'available' | 'newest' | 'rating'>('popular')
  const [filmSearch, setFilmSearch] = useState('')
  const [bioExpanded, setBioExpanded] = useState(false)
  const [mobileDetailsExpanded, setMobileDetailsExpanded] = useState(false)
  const [scoringMatchIds, setScoringMatchIds] = useState<Set<number>>(new Set())
  const attemptedMatchKeys = useRef<Set<string>>(new Set())

  if (personId !== prevPersonId) {
    setPrevPersonId(personId)
    setRoleFilter('all')
    setRolesExpanded(false)
    setAvailableOnly(false)
    setSortBy('popular')
    setFilmSearch('')
    setBioExpanded(false)
    setMobileDetailsExpanded(false)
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

  const searchFilteredFilms = isSearching
    ? roleFilteredFilms.filter(matchesFilmQuery)
    : roleFilteredFilms
  const availableInScopeCount = searchFilteredFilms.filter(isFilmAvailable).length
  const baseFilms = availableOnly
    ? searchFilteredFilms.filter(isFilmAvailable)
    : searchFilteredFilms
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

  const me = queryClient.getQueryData<Me>(['me'])
  const multi = useMultiSelect(
    displayedFilms.map((f) => f.tmdb_id),
    { escapeExits: false },
  )
  const exitMultiSelect = multi.exitSelection
  useEffect(() => {
    exitMultiSelect()
  }, [personId, exitMultiSelect])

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

  const prefetchFilm = (tmdbId: number, mediaType: MediaType = 'movie') => {
    void queryClient.prefetchQuery({
      queryKey: titleQueryKey(tmdbId, mediaType),
      queryFn: () => fetchTitleDetail(tmdbId, mediaType),
      staleTime: 60_000,
    })
  }

  const schedulePrefetch = (tmdbId: number, mediaType: MediaType = 'movie') => {
    if (prefetchTimer.current !== null) {
      window.clearTimeout(prefetchTimer.current)
    }
    prefetchTimer.current = window.setTimeout(() => {
      prefetchTimer.current = null
      prefetchFilm(tmdbId, mediaType)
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
      onSelectFilm(film.tmdb_id, film.media_type)
    }
  }

  const handleQuickRate = (film: PersonCredit, next: Reaction | 'watched') => {
    const nextReaction = next === 'watched' ? null : next
    if (activePersonId !== null) {
      queryClient.setQueryData<PersonDetail | null>(['person', activePersonId], (current) => {
        if (!current) return current
        const patchCredit = (credit: PersonCredit): PersonCredit =>
          credit.tmdb_id === film.tmdb_id && (credit.media_type ?? 'movie') === (film.media_type ?? 'movie')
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
      mediaType: film.media_type,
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
    ? person.affinity.loved_count +
      person.affinity.liked_count +
      (person.affinity.okay_count ?? 0) +
      person.affinity.disliked_count
    : 0
  const affinityScore = person
    ? person.affinity.average_rating !== null && person.affinity.average_rating !== undefined
      ? Math.round(Math.max(0, Math.min(100, person.affinity.average_rating * 10)))
      : reactionTotal > 0
        ? Math.round(
            (person.affinity.loved_count * 100 +
              person.affinity.liked_count * 75 +
              (person.affinity.okay_count ?? 0) * 50 +
              person.affinity.disliked_count * 20) /
              reactionTotal,
          )
        : null
    : null

  const hasMobileExtraDetails = Boolean(
    person &&
      (person.biography ||
        person.place_of_birth ||
        person.deathday ||
        person.affinity.rated_count > 0),
  )

  const mobileDetailsSummary = person
    ? person.place_of_birth && person.biography
      ? `Born in ${person.place_of_birth} · Biography & stats`
      : person.place_of_birth
        ? `Born in ${person.place_of_birth}${person.affinity.rated_count > 0 ? ' · Taste stats' : ''}`
        : person.biography
          ? `Biography${person.affinity.rated_count > 0 ? ' & taste stats' : ''}`
          : person.affinity.rated_count > 0
            ? `Taste breakdown · ${person.affinity.rated_count} ${person.affinity.rated_count === 1 ? 'film' : 'films'}`
            : 'Life details'
    : ''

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
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain sm:flex-row sm:overflow-hidden">
          {/* LEFT PANE (~25% on desktop) / SCROLLABLE SPLIT-TOP DOSSIER (mobile) */}
          <aside className="flex shrink-0 flex-col border-b border-white/10 bg-gradient-to-b from-[#151924] to-[#0e1118] px-3 py-2.5 sm:w-[26%] sm:min-w-[250px] sm:max-w-[310px] sm:overflow-y-auto sm:border-r sm:border-b-0 sm:p-5">
            {/* Top nav row */}
            <div className="flex items-center justify-between gap-2">
              {onBack ? (
                <button
                  type="button"
                  onClick={onBack}
                  className="min-w-0 truncate rounded-lg px-1.5 py-1 text-xs font-semibold text-white/65 transition-colors hover:bg-white/10 hover:text-white sm:px-2"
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

            {/* MOBILE SPLIT-TOP HERO: Profile + Inline Favourite (left) & Affinity Mini-Card (top-right) */}
            <div className="mt-2 flex items-stretch gap-2.5 sm:hidden">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <div className="relative size-[52px] shrink-0 overflow-hidden rounded-full border border-white/15 bg-white/5 shadow-lg ring-1 ring-white/10">
                  {person.profile_path ? (
                    <img
                      src={`https://image.tmdb.org/t/p/w185${person.profile_path}`}
                      alt={person.name}
                      className="h-full w-full object-cover object-[50%_20%]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-amber-600/35 via-slate-800 to-[#0e1118] text-base font-black tracking-tight text-white/40">
                      {person.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-[15.5px] font-bold leading-tight tracking-tight text-white">
                    {person.name}
                  </h2>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-white/55">
                    {person.known_for_department && (
                      <span className="rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-white/80">
                        {person.known_for_department}
                      </span>
                    )}
                    {person.birthday && (
                      <span className="tabular-nums">
                        b. {person.birthday.slice(0, 4)}
                        {person.deathday ? `–${person.deathday.slice(0, 4)}` : ''}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={toggleFavorite}
                    disabled={favoriteMutation.isPending}
                    className={`mt-1.5 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                      person.is_favorite
                        ? 'border-red-500/45 bg-red-500/20 text-red-300 hover:bg-red-500/30'
                        : 'border-white/15 bg-white/5 text-white/75 hover:border-white/25 hover:text-white'
                    }`}
                  >
                    <HeartIcon filled={person.is_favorite} className="size-3" />
                    <span>{person.is_favorite ? 'Favourited' : 'Favourite'}</span>
                  </button>
                </div>
              </div>

              {/* Top-right compact Taste Affinity mini-card */}
              <button
                type="button"
                disabled={!hasMobileExtraDetails}
                onClick={() => hasMobileExtraDetails && setMobileDetailsExpanded((v) => !v)}
                aria-expanded={hasMobileExtraDetails ? mobileDetailsExpanded : undefined}
                className="flex w-[124px] shrink-0 flex-col justify-center rounded-xl border border-white/10 bg-black/35 px-2.5 py-2 text-left transition-colors enabled:hover:border-white/20"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[8.5px] font-extrabold tracking-wider uppercase text-accent">
                    Affinity
                  </span>
                  <span
                    className={`text-[11px] font-bold tabular-nums ${
                      affinityScore !== null ? 'text-emerald-300' : 'text-white/40'
                    }`}
                  >
                    {affinityScore !== null ? `${affinityScore}%` : '—'}
                  </span>
                </div>

                {person.affinity.rated_count > 0 ? (
                  <>
                    {affinityScore !== null && (
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-accent to-emerald-400 transition-all"
                          style={{ width: `${affinityScore}%` }}
                        />
                      </div>
                    )}
                    <div className="mt-1.5 flex items-center gap-1 text-[9.5px] text-white/55 tabular-nums">
                      <span>{person.affinity.rated_count} rated</span>
                      {person.affinity.loved_count > 0 ? (
                        <span className="inline-flex items-center gap-0.5 text-rose-300">
                          <span>·</span>
                          <HeartIcon filled className="size-2.5" />
                          <span>{person.affinity.loved_count}</span>
                        </span>
                      ) : person.affinity.liked_count > 0 ? (
                        <span className="text-emerald-300">· {person.affinity.liked_count} liked</span>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <p className="mt-1 text-[9.5px] leading-snug text-white/50">
                    Tap films to teach your taste
                  </p>
                )}
              </button>
            </div>

            {/* MOBILE SLIM COLLAPSIBLE DETAILS BAR (Bio, Birthplace, Reaction Breakdown) */}
            {hasMobileExtraDetails && (
              <div className="mt-2 sm:hidden">
                <button
                  type="button"
                  onClick={() => setMobileDetailsExpanded((v) => !v)}
                  aria-expanded={mobileDetailsExpanded}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/[0.035] px-2.5 py-1.5 text-left text-[10.5px] text-white/60 transition-colors hover:bg-white/[0.06]"
                >
                  <span className="min-w-0 truncate">{mobileDetailsSummary}</span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-accent">
                    <span>{mobileDetailsExpanded ? 'Less' : 'More'}</span>
                    <svg
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className={`size-3 transition-transform ${mobileDetailsExpanded ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  </span>
                </button>

                {mobileDetailsExpanded && (
                  <div className="mt-2 space-y-2.5 rounded-xl border border-white/10 bg-black/25 p-3">
                    {(person.birthday || person.deathday || person.place_of_birth) && (
                      <p className="text-[11px] leading-relaxed text-white/60">
                        {person.birthday && (
                          <>
                            Born {person.birthday.slice(0, 4)}
                            {person.place_of_birth ? ` in ${person.place_of_birth}` : ''}
                          </>
                        )}
                        {!person.birthday && person.place_of_birth && <>From {person.place_of_birth}</>}
                        {person.deathday && <> (Died {person.deathday.slice(0, 4)})</>}
                      </p>
                    )}

                    {person.affinity.rated_count > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {person.affinity.loved_count > 0 && (
                          <ReactionBadge
                            reaction="loved"
                            label={`${person.affinity.loved_count} Rewatch anytime`}
                          />
                        )}
                        {person.affinity.liked_count > 0 && (
                          <ReactionBadge
                            reaction="liked"
                            label={`${person.affinity.liked_count} Watch once more`}
                          />
                        )}
                        {(person.affinity.okay_count ?? 0) > 0 && (
                          <ReactionBadge
                            reaction="okay"
                            label={`${person.affinity.okay_count} One-time watch`}
                          />
                        )}
                        {person.affinity.disliked_count > 0 && (
                          <ReactionBadge
                            reaction="disliked"
                            label={`${person.affinity.disliked_count} Didn’t like`}
                          />
                        )}
                      </div>
                    )}

                    {person.biography && (
                      <p className="text-xs leading-relaxed text-white/75">{person.biography}</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* DESKTOP DOSSIER CONTENT (unchanged on sm:) */}
            <div className="mt-3 hidden flex-col items-center text-center sm:flex">
              <div className="relative size-32 shrink-0 overflow-hidden rounded-full border border-white/15 bg-white/5 shadow-xl ring-1 ring-white/10">
                {person.profile_path ? (
                  <img
                    src={`https://image.tmdb.org/t/p/h632${person.profile_path}`}
                    alt={person.name}
                    className="h-full w-full object-cover object-[50%_20%]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-amber-600/35 via-slate-800 to-[#0e1118] text-3xl font-black tracking-tight text-white/40">
                    {person.name.slice(0, 2).toUpperCase()}
                  </div>
                )}
              </div>

              <div className="mt-3 flex flex-col items-center">
                <h2 className="text-xl font-bold leading-tight tracking-tight text-white">
                  {person.name}
                </h2>
                {person.known_for_department && (
                  <span className="mt-1.5 inline-flex rounded-full border border-white/10 bg-white/10 px-2.5 py-0.5 text-[10px] font-semibold text-white/85">
                    {person.known_for_department}
                  </span>
                )}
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

            {/* Favourite button (desktop) */}
            <button
              type="button"
              onClick={toggleFavorite}
              disabled={favoriteMutation.isPending}
              className={`mt-3 hidden w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors sm:flex ${
                person.is_favorite
                  ? 'border-red-500/40 bg-red-500/15 text-red-300 hover:bg-red-500/25'
                  : 'border-white/10 bg-white/5 text-white/75 hover:border-white/20 hover:text-white'
              }`}
            >
              <HeartIcon filled={person.is_favorite} className="size-3.5" />
              <span>{person.is_favorite ? 'In your favourites' : 'Add to favourites'}</span>
            </button>

            {/* Taste Affinity Card (desktop) */}
            <div className="mt-3.5 hidden rounded-xl border border-white/10 bg-black/25 p-3.5 sm:block">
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
                      <ReactionBadge reaction="loved" label={`${person.affinity.loved_count} Rewatch anytime`} />
                    )}
                    {person.affinity.liked_count > 0 && (
                      <ReactionBadge reaction="liked" label={`${person.affinity.liked_count} Watch once more`} />
                    )}
                    {(person.affinity.okay_count ?? 0) > 0 && (
                      <ReactionBadge reaction="okay" label={`${person.affinity.okay_count} One-time watch`} />
                    )}
                    {person.affinity.disliked_count > 0 && (
                      <ReactionBadge reaction="disliked" label={`${person.affinity.disliked_count} Didn’t like`} />
                    )}
                  </div>
                </>
              ) : (
                <p className="mt-1.5 text-[11px] leading-relaxed text-white/50">
                  Hover any film tile to rate it and teach iWantToWatch your taste.
                </p>
              )}
            </div>

            {/* Roles filter (desktop sidebar list) */}
            {hasMultipleRoles && (
              <div className="mt-4 hidden sm:block">
                <span className="text-[10px] font-semibold tracking-wider uppercase text-white/40">
                  Roles
                </span>
                <div
                  role="group"
                  aria-label="Filter filmography by role"
                  className="mt-1.5 flex flex-col gap-1"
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
              </div>
            )}

            {/* Biography (desktop) */}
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

          {/* RIGHT PANE (~75% desktop) / FILM FEED (mobile) */}
          <section className="flex min-w-0 flex-1 flex-col bg-[#11141b] sm:min-h-0 sm:overflow-hidden">
            {/* MOBILE STICKY COMPACT FILTER BAR: Single-pill Role dropdown + Avail toggle + Sort + Slim Search */}
            <div className="sticky top-0 z-20 flex flex-col gap-1.5 border-b border-white/10 bg-[#11141b]/95 px-3 py-2 backdrop-blur-md sm:hidden">
              <div className="flex items-center gap-1.5">
                {hasMultipleRoles ? (
                  <div className="relative min-w-0">
                    <select
                      value={roleFilter}
                      onChange={(e) => setRoleFilter(e.target.value)}
                      aria-label="Filter filmography by role"
                      className="max-w-[165px] appearance-none truncate rounded-full border border-accent/40 bg-accent/15 py-1 pl-2.5 pr-6 text-[11px] font-semibold text-accent outline-none transition-colors focus:border-accent"
                    >
                      <option value="all" className="bg-[#0b0d12] text-white">
                        All roles ({allFilms.length})
                      </option>
                      {roleOptions.map(({ role, count }) => (
                        <option key={role} value={role} className="bg-[#0b0d12] text-white">
                          {role} ({count})
                        </option>
                      ))}
                    </select>
                    <svg
                      viewBox="0 0 20 20"
                      fill="currentColor"
                      className="pointer-events-none absolute right-2 top-1/2 size-3 -translate-y-1/2 text-accent"
                      aria-hidden="true"
                    >
                      <path
                        fillRule="evenodd"
                        d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
                        clipRule="evenodd"
                      />
                    </svg>
                  </div>
                ) : (
                  <span className="inline-flex items-center rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-white/80">
                    {displayedFilms.length} {displayedFilms.length === 1 ? 'film' : 'films'}
                  </span>
                )}

                {availableInScopeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setAvailableOnly((v) => !v)}
                    aria-pressed={availableOnly}
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors ${
                      availableOnly
                        ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200'
                        : 'border-emerald-400/30 bg-emerald-500/10 text-emerald-300'
                    }`}
                  >
                    <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span>{availableInScopeCount} avail</span>
                  </button>
                )}

                <div className="relative ml-auto shrink-0">
                  <select
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(e.target.value as 'popular' | 'available' | 'newest' | 'rating')
                    }
                    aria-label="Sort filmography"
                    className="appearance-none rounded-full border border-white/12 bg-[#0b0d12] py-1 pl-2.5 pr-6 text-[11px] font-medium text-white/85 outline-none transition-colors focus:border-accent"
                  >
                    <option value="popular">Popular</option>
                    <option value="available">Available first</option>
                    <option value="newest">Newest</option>
                    <option value="rating">Top rated</option>
                  </select>
                  <svg
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className="pointer-events-none absolute right-2 top-1/2 size-3 -translate-y-1/2 text-white/50"
                    aria-hidden="true"
                  >
                    <path
                      fillRule="evenodd"
                      d="M10.53 3.47a.75.75 0 0 0-1.06 0L6.22 6.72a.75.75 0 0 0 1.06 1.06L10 5.06l2.72 2.72a.75.75 0 1 0 1.06-1.06l-3.25-3.25Zm-4.31 9.81 3.25 3.25a.75.75 0 0 0 1.06 0l3.25-3.25a.75.75 0 1 0-1.06-1.06L10 14.94l-2.72-2.72a.75.75 0 0 0-1.06 1.06Z"
                      clipRule="evenodd"
                    />
                  </svg>
                </div>
              </div>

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
                    placeholder={`Search ${roleFilteredFilms.length} films…`}
                    aria-label="Search films under this person"
                    className="w-full rounded-lg border border-white/10 bg-black/35 py-1.5 pl-8 pr-7 text-xs text-white outline-none transition-colors placeholder:text-white/35 focus:border-accent"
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
            </div>

            {/* DESKTOP STICKY TOOLBAR (unchanged on sm:) */}
            <div className="hidden shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-white/10 px-5 py-3.5 sm:flex">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-white">Filmography</span>
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs font-semibold tabular-nums text-white/75">
                  {displayedFilms.length}
                </span>
                {availableInScopeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setAvailableOnly((v) => !v)}
                    aria-pressed={availableOnly}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium transition-colors ${
                      availableOnly
                        ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200'
                        : 'border-emerald-400/25 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400/45'
                    }`}
                  >
                    <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
                    <span className="tabular-nums">{availableInScopeCount} available</span>
                  </button>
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
                      className="w-44 rounded-lg border border-white/10 bg-black/35 py-1.5 pl-8 pr-7 text-xs text-white outline-none transition-colors placeholder:text-white/35 focus:border-accent"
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
                  className="flex size-7 items-center justify-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Close"
                >
                  <svg viewBox="0 0 20 20" fill="currentColor" className="size-4">
                    <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Movie Tile Grid (unified scroll on mobile, inner scroll on desktop) */}
            <div className="p-3 sm:min-h-0 sm:flex-1 sm:overflow-y-auto sm:overscroll-contain sm:p-5">
              {displayedFilms.length === 0 ? (
                <div className="flex h-full min-h-48 flex-col items-center justify-center py-12 text-center text-xs text-white/45">
                  {isSearching || availableOnly ? (
                    <div className="space-y-2.5">
                      <p>
                        {isSearching
                          ? `No films matching “${filmSearch.trim()}”${availableOnly ? ' available to watch' : ''}.`
                          : 'No available films in this selection.'}
                      </p>
                      <div className="flex items-center justify-center gap-3">
                        {isSearching && (
                          <button
                            type="button"
                            onClick={() => setFilmSearch('')}
                            className="font-medium text-white/70 hover:text-white hover:underline"
                          >
                            Clear search
                          </button>
                        )}
                        {availableOnly && (
                          <button
                            type="button"
                            onClick={() => setAvailableOnly(false)}
                            className="font-medium text-accent hover:underline"
                          >
                            Show all films
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p>No film credits available.</p>
                  )}
                </div>
              ) : (
                <>
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-white/45 sm:mb-3 sm:text-[11px]">
                    <span>
                      Showing {displayedFilms.length}{' '}
                      {displayedFilms.length === 1 ? 'film' : 'films'}
                      {activeRole ? ` · ${activeRole}` : ''}
                      {availableOnly ? ' · Available' : ''}
                      {scoringMatchIds.size > 0 ? (
                        ' · Calculating matches…'
                      ) : (
                        <span className="hidden sm:inline"> · Hover a poster to quick-rate</span>
                      )}
                    </span>
                    <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                      {hasPopularHighlights && (
                        <span className="inline-flex items-center gap-1 text-amber-300/90 sm:gap-1.5">
                          <span
                            className="inline-block size-2 rounded-sm border border-amber-400 bg-amber-400/20 sm:size-2.5"
                            aria-hidden="true"
                          />
                          <span>Popular</span>
                        </span>
                      )}
                      {availableDisplayedCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-emerald-300/90 sm:gap-1.5">
                          <span
                            className="inline-flex size-3 items-center justify-center rounded-full bg-emerald-500/25 text-[7px] text-emerald-300 sm:size-3.5 sm:text-[8px]"
                            aria-hidden="true"
                          >
                            ▶
                          </span>
                          <span className="sm:hidden">Available</span>
                          <span className="hidden sm:inline">Available to watch</span>
                        </span>
                      )}
                      <SelectModeButton
                        selecting={multi.selecting}
                        count={multi.selectedIds.length}
                        onToggle={multi.toggleSelecting}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-x-2.5 gap-y-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
                    {displayedFilms.map((film) => (
                      <FilmCreditTile
                        key={film.tmdb_id}
                        film={film}
                        activeRole={activeRole}
                        isPopular={hasPopularHighlights && popularIds.has(film.tmdb_id)}
                        scoringMatch={scoringMatchIds.has(film.tmdb_id)}
                        ratingBusy={quickRate.isPending}
                        selecting={multi.selecting}
                        selected={multi.selected.has(film.tmdb_id)}
                        onPrefetchSchedule={schedulePrefetch}
                        onPrefetchCancel={cancelPrefetch}
                        onPrefetchImmediate={prefetchFilm}
                        onSelect={handleSelectFilm}
                        onQuickRate={handleQuickRate}
                        onToggleSelect={multi.toggleItem}
                      />
                    ))}
                  </div>
                  <MultiSelectBar
                    sticky
                    selecting={multi.selecting}
                    selectedIds={multi.selectedIds}
                    allVisibleSelected={multi.allVisibleSelected}
                    isChild={Boolean(me?.is_child)}
                    onToggleSelectAll={multi.toggleSelectAll}
                    onClear={multi.clearSelection}
                    onClose={multi.exitSelection}
                  />
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </dialog>
  )
}
