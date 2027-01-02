import type { components, Me, Reaction } from '@iwanttowatch/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Image, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg'
import {
  api,
  fetchTitleDetail,
  type MediaType,
  ratingToReaction,
  type TitlePreview,
  useFavoritePerson,
  usePerson,
  useQuickRate,
} from './api'
import { MultiSelectBar, SelectModeButton, SelectionCheckboxOverlay, useMultiSelect } from './MultiSelect'
import { ReactionBadge, ReactionIcon } from './RateDialog'
import { JellyfinLogo, ProviderLogo } from './Streaming'
import { ImdbBadge, MatchBadge } from './TitleDialog'
import { tw } from './tw'
import {
  Button,
  Dialog,
  ErrorText,
  Grid,
  Icon,
  Input,
  Poster,
  Select,
  Spinner,
  T,
  Tap,
  tmdbImage,
  TypeBadge,
} from './ui'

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

const TABULAR = { fontVariant: ['tabular-nums' as const] }
const X_PATH =
  'M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z'

export function HeartIcon({ filled, size = 16, color = '#e7e9ee' }: { filled: boolean; size?: number; color?: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? color : 'none'}
      stroke={color}
      strokeWidth={filled ? 0 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </Svg>
  )
}

function FilmCreditTile({
  film,
  activeRole = null,
  isPopular = false,
  compact = false,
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
  onLongPressSelect,
}: {
  film: PersonCredit
  activeRole?: string | null
  isPopular?: boolean
  compact?: boolean
  scoringMatch?: boolean
  ratingBusy?: boolean
  selecting?: boolean
  selected?: boolean
  onPrefetchSchedule: (tmdbId: number) => void
  onPrefetchCancel: () => void
  onPrefetchImmediate: (tmdbId: number) => void
  onSelect: (film: PersonCredit) => void
  onQuickRate: (film: PersonCredit, reaction: Reaction | 'watched') => void
  onToggleSelect: (tmdbId: number) => void
  onLongPressSelect: (tmdbId: number) => void
}) {
  const reaction =
    (film.user_reaction as Reaction | null) ||
    (film.user_rating !== null && film.user_rating !== undefined ? ratingToReaction(film.user_rating) : null)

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
  const compactRatingColor =
    film.imdb_rating !== null && film.imdb_rating !== undefined
      ? film.imdb_rating >= 7.5
        ? '#34d399'
        : film.imdb_rating >= 6.0
          ? '#f5a524'
          : 'rgba(255,255,255,0.55)'
      : 'rgba(255,255,255,0.8)'

  const posterCard = (
    <View
      style={[
        isPopular
          ? compact
            ? tw`relative overflow-hidden rounded-[8.5px] bg-[#11141b]`
            : tw`relative overflow-hidden rounded-xl bg-[#11141b]`
          : compact
            ? tw`relative overflow-hidden rounded-[8.5px] border border-white/10 bg-white/3`
            : tw`relative overflow-hidden rounded-xl border border-white/10 bg-white/3`,
        selecting && selected && tw`border-2 border-accent`,
      ]}
    >
      <Tap
        onHoverIn={selecting ? undefined : () => onPrefetchSchedule(film.tmdb_id)}
        onHoverOut={selecting ? undefined : onPrefetchCancel}
        onFocus={selecting ? undefined : () => onPrefetchImmediate(film.tmdb_id)}
        onPress={() => (selecting ? onToggleSelect(film.tmdb_id) : onSelect(film))}
        onLongPress={() => onLongPressSelect(film.tmdb_id)}
        accessibilityLabel={
          selecting
            ? `${selected ? 'Deselect' : 'Select'} ${film.title}`
            : `${film.title}${film.year ? ` (${film.year})` : ''}`
        }
        style={tw`w-full`}
        activeStyle={tw`opacity-90`}
      >
        <Poster path={film.poster_path ?? null} title={film.title} style={tw`rounded-none`} />
        {!selecting && film.item_type && film.item_type !== 'movie' && (
          <View pointerEvents="none" style={tw`absolute bottom-1.5 right-1.5`}>
            <TypeBadge type={film.item_type} />
          </View>
        )}
      </Tap>

      {selecting && <SelectionCheckboxOverlay selected={selected} />}

      {!selecting && (compact ? (
        <>
          {/* Compact mobile top-left Match + top-right Rating overlays */}
          <View pointerEvents="none" style={tw`absolute top-1.5 left-1.5`}>
            {film.match !== null && film.match !== undefined ? (
              <MatchBadge match={film.match} size={28} />
            ) : scoringMatch ? (
              <View
                accessibilityLabel="Calculating match"
                style={tw`size-7 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/75`}
              >
                <Spinner />
              </View>
            ) : null}
          </View>
          {(film.imdb_rating !== null && film.imdb_rating !== undefined) || film.vote_average ? (
            <View
              pointerEvents="none"
              accessibilityLabel={
                film.imdb_rating !== null && film.imdb_rating !== undefined
                  ? `IMDb ${film.imdb_rating.toFixed(1)}`
                  : `TMDb ${film.vote_average?.toFixed(1)}`
              }
              style={tw`absolute top-1.5 right-1.5 h-[19px] flex-row items-center gap-0.5 rounded-full border border-white/15 bg-black/85 px-1.5`}
            >
              {film.imdb_rating !== null && film.imdb_rating !== undefined ? (
                <>
                  <T style={tw`text-[8.5px] text-[#f5c518]`}>★</T>
                  <T style={[tw`text-[9.5px] font-bold`, { color: compactRatingColor }, TABULAR]}>
                    {film.imdb_rating.toFixed(1)}
                  </T>
                </>
              ) : (
                <T style={[tw`text-[9px] font-semibold text-white/80`, TABULAR]}>
                  {film.vote_average?.toFixed(1)}
                </T>
              )}
            </View>
          ) : null}

          {isAvailable && (
            <View
              pointerEvents="none"
              accessibilityLabel="Available to watch"
              style={tw`absolute bottom-1.5 left-1.5 flex-row items-center gap-0.5 rounded-full border border-emerald-400/40 bg-black/80 px-1.5 py-0.5`}
            >
              <T style={tw`text-[6.5px] font-semibold text-emerald-300`}>▶</T>
              <T style={tw`text-[8.5px] font-semibold text-emerald-300`}>Watch</T>
            </View>
          )}
        </>
      ) : (
        <>
          {/* Wide/TV top-left Match + IMDb/TMDb overlay */}
          <View pointerEvents="none" style={tw`absolute top-2 left-2 flex-row flex-wrap items-center gap-1`}>
            {film.match !== null && film.match !== undefined ? (
              <MatchBadge match={film.match} />
            ) : scoringMatch ? (
              <View
                accessibilityLabel="Calculating match"
                style={tw`size-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/75`}
              >
                <Spinner />
              </View>
            ) : null}
            {film.imdb_rating !== null && film.imdb_rating !== undefined ? (
              <ImdbBadge imdb={{ id: '', rating: film.imdb_rating, votes: film.imdb_votes ?? 0 }} />
            ) : film.vote_average ? (
              <View style={tw`rounded-full border border-white/10 bg-black/75 px-1.5 py-0.5`}>
                <T style={[tw`text-[10px] font-semibold text-white/80`, TABULAR]}>
                  TMDb {film.vote_average.toFixed(1)}
                </T>
              </View>
            ) : null}
          </View>

          {/* Top-right Available to watch pill (clears the bottom quick-rate dock on wide/TV) */}
          {isAvailable && (
            <View
              pointerEvents="none"
              accessibilityLabel="Available to watch"
              style={tw`absolute top-2 right-2 flex-row items-center gap-1 rounded-full border border-emerald-400/40 bg-black/75 px-2 py-0.5`}
            >
              <T style={tw`text-[8px] font-semibold text-emerald-300`}>▶</T>
              <T style={tw`text-[10px] font-semibold text-emerald-300`}>Watch</T>
            </View>
          )}

          {/* Bottom quick-rate capsule (matches Discover FeedCard on wide/TV) */}
          <View
            accessibilityLabel={`Quick rate ${film.title}`}
            style={tw`absolute bottom-2 left-2 z-10 flex-row items-center gap-0.5 rounded-full border border-white/15 bg-black/70 p-0.5`}
          >
            {(
              [
                { id: 'watched', label: 'Watched', active: Boolean(film.watched && !reaction), activeColor: '#ffffff', activeBg: tw`bg-white/20` },
                { id: 'disliked', label: 'Didn’t like', active: reaction === 'disliked', activeColor: '#fda4af', activeBg: tw`bg-rose-500/30` },
                { id: 'okay', label: 'Okay — One-time watch', active: reaction === 'okay', activeColor: '#e2e8f0', activeBg: tw`bg-slate-400/30` },
                { id: 'liked', label: 'Liked — Watch once more', active: reaction === 'liked', activeColor: '#fcd34d', activeBg: tw`bg-amber-500/30` },
                { id: 'loved', label: 'Loved — Rewatch anytime', active: reaction === 'loved', activeColor: '#6ee7b7', activeBg: tw`bg-emerald-500/30` },
              ] as const
            ).map((btn) => (
              <Tap
                key={btn.id}
                disabled={ratingBusy}
                accessibilityLabel={btn.label}
                accessibilityState={{ selected: btn.active }}
                onPress={() => onQuickRate(film, btn.id)}
                style={[tw`rounded-full p-1`, btn.active && btn.activeBg]}
                activeStyle={tw`bg-white/15`}
              >
                <ReactionIcon
                  reaction={btn.id}
                  size={14}
                  color={btn.active ? btn.activeColor : 'rgba(255,255,255,0.75)'}
                />
              </Tap>
            ))}
          </View>
        </>
      ))}
    </View>
  )

  return (
    <View style={tw`flex-col`}>
      {isPopular ? (
        <View style={[compact ? tw`relative overflow-hidden rounded-[10px]` : tw`relative overflow-hidden rounded-[13px]`, { padding: 1.5 }]}>
          <Svg pointerEvents="none" style={StyleSheet.absoluteFill}>
            <Defs>
              <LinearGradient id={`pop-gold-${film.tmdb_id}`} x1="0%" y1="0%" x2="85%" y2="100%">
                <Stop offset="0%" stopColor="#fcd34d" stopOpacity="0.9" />
                <Stop offset="45%" stopColor="#f59e0b" stopOpacity="0.55" />
                <Stop offset="100%" stopColor="#f59e0b" stopOpacity="0.18" />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height="100%" fill={`url(#pop-gold-${film.tmdb_id})`} />
          </Svg>
          {posterCard}
        </View>
      ) : (
        posterCard
      )}

      {/* Metadata below poster */}
      <View style={compact ? tw`mt-1.5 flex-row items-start justify-between gap-1 px-0.5` : tw`mt-2 flex-row items-start justify-between gap-1.5 px-0.5`}>
        <Tap onPress={() => onSelect(film)} style={tw`min-w-0 flex-1`}>
          <T numberOfLines={1} style={compact ? tw`text-[11px] font-semibold text-white` : tw`text-xs font-semibold text-white`}>
            {film.title}
          </T>
          <View style={tw`mt-0.5 flex-row items-center gap-1`}>
            {film.year ? (
              <T style={[compact ? tw`shrink-0 text-[10px] text-white/50` : tw`shrink-0 text-[11px] text-white/50`, TABULAR]}>
                {film.year}
              </T>
            ) : null}
            {film.year && roleLabel ? <T style={compact ? tw`text-[10px] text-white/40` : tw`text-[11px] text-white/40`}>·</T> : null}
            {roleLabel ? (
              <T numberOfLines={1} style={compact ? tw`min-w-0 shrink text-[10px] text-white/60` : tw`min-w-0 shrink text-[11px] text-white/60`}>
                {roleLabel}
              </T>
            ) : null}
          </View>
        </Tap>

        {hasWatchBadges && (
          <View style={compact ? tw`shrink-0 flex-row items-center gap-0.5 pt-0.5` : tw`shrink-0 flex-row items-center gap-1 pt-0.5`}>
            {film.in_library && (
              <View accessibilityLabel="On Jellyfin" style={tw`flex-row items-center`}>
                <JellyfinLogo size={compact ? 14 : 16} />
              </View>
            )}
            {film.streaming_offers?.slice(0, 2).map((offer) => (
              <View
                key={offer.provider_id}
                accessibilityLabel={`On ${offer.name}${offer.kind === 'flatrate' ? '' : ' (free)'}`}
                style={tw`flex-row items-center`}
              >
                <ProviderLogo path={offer.logo_path} name={offer.name} size={compact ? 14 : 16} />
              </View>
            ))}
          </View>
        )}
      </View>

      {/* Personal reaction or watched pill */}
      {(reaction || film.watched) && (
        <View style={tw`mt-1 flex-row px-0.5`}>
          {reaction ? (
            <ReactionBadge reaction={reaction} />
          ) : (
            <View style={tw`rounded-full border border-white/10 bg-white/5 px-2 py-0.5`}>
              <T style={tw`text-[10px] font-medium text-white/50`}>✓ Watched</T>
            </View>
          )}
        </View>
      )}
    </View>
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

export default function PersonDialog({ personId, onClose, onSelectFilm, onBack, backLabel }: PersonDialogProps) {
  const { width, height } = useWindowDimensions()
  const wide = width >= 640
  const dialogWidth = wide ? Math.min(width * 0.9, 1216) : width
  const dialogHeight = wide ? Math.min(height * 0.88, 896) : height - 24
  const dossierWidth = Math.min(300, Math.max(230, Math.round(dialogWidth * 0.26)))

  const queryClient = useQueryClient()
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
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

  const handleClose = () => {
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

  const searchFilteredFilms = isSearching ? roleFilteredFilms.filter(matchesFilmQuery) : roleFilteredFilms
  const availableInScopeCount = searchFilteredFilms.filter(isFilmAvailable).length
  const baseFilms = availableOnly ? searchFilteredFilms.filter(isFilmAvailable) : searchFilteredFilms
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
  const multi = useMultiSelect(displayedFilms.map((f) => f.tmdb_id))
  const exitMultiSelect = multi.exitSelection
  useEffect(() => {
    exitMultiSelect()
  }, [personId, exitMultiSelect])

  const availableDisplayedCount = displayedFilms.filter(isFilmAvailable).length
  const hasAudienceVotes = (f: PersonCredit) => (f.vote_count ?? 0) > 0 || (f.imdb_votes ?? 0) > 0
  const canHighlightPopular = roleFilteredFilms.length >= 5
  const maxPopular = Math.min(5, Math.floor(roleFilteredFilms.length / 2))
  const popularFilms = canHighlightPopular ? roleFilteredFilms.filter(hasAudienceVotes).slice(0, maxPopular) : []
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
  const matchAttemptKey = activePersonId !== null && popularTargetCsv ? `${activePersonId}:${popularTargetCsv}` : null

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
    const timer = setTimeout(() => {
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
      clearTimeout(timer)
      setScoringMatchIds(new Set())
    }
  }, [personId, activePersonId, personQuery.isLoading, personQuery.isFetching, popularTargetCsv, matchAttemptKey, queryClient])

  const prefetchFilm = (tmdbId: number) => {
    void queryClient.prefetchQuery({
      queryKey: ['title', tmdbId],
      queryFn: () => fetchTitleDetail(tmdbId),
      staleTime: 60_000,
    })
  }

  const schedulePrefetch = (tmdbId: number) => {
    if (prefetchTimer.current !== null) {
      clearTimeout(prefetchTimer.current)
    }
    prefetchTimer.current = setTimeout(() => {
      prefetchTimer.current = null
      prefetchFilm(tmdbId)
    }, 120)
  }

  const cancelPrefetch = () => {
    if (prefetchTimer.current !== null) {
      clearTimeout(prefetchTimer.current)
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
          credit.tmdb_id === film.tmdb_id ? { ...credit, watched: true, user_reaction: nextReaction } : credit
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

  const roleSelectOptions = [
    { value: 'all', label: `All roles (${allFilms.length})` },
    ...roleOptions.map(({ role, count }) => ({ value: role, label: `${role} (${count})` })),
  ]

  const dossierContent = person ? (
    <View style={wide ? tw`p-5` : tw`px-3 py-2.5`}>
      {/* Top nav row */}
      <View style={tw`flex-row items-center justify-between gap-2`}>
        {onBack ? (
          <Tap onPress={onBack} style={tw`min-w-0 shrink rounded-lg px-1.5 py-1`} activeStyle={tw`bg-white/10`}>
            <T numberOfLines={1} style={tw`text-xs font-semibold text-white/65`}>
              ← {backLabel ? `Back to ${backLabel}` : 'Back'}
            </T>
          </Tap>
        ) : (
          <View />
        )}
        {!wide && (
          <Tap
            onPress={handleClose}
            accessibilityLabel="Close"
            style={tw`size-7 items-center justify-center rounded-full`}
            activeStyle={tw`bg-white/10`}
          >
            <Icon viewBox="0 0 20 20" size={18} fill="rgba(255,255,255,0.5)" d={X_PATH} />
          </Tap>
        )}
      </View>

      {wide ? (
        <>
          <View style={tw`mt-3 items-center`}>
            <View style={tw`size-32 overflow-hidden rounded-full border border-white/15 bg-white/5`}>
              {person.profile_path ? (
                <Image
                  source={{ uri: tmdbImage(person.profile_path, 'h632') }}
                  accessibilityLabel={person.name}
                  style={tw`h-full w-full`}
                  resizeMode="cover"
                />
              ) : (
                <View style={tw`h-full w-full items-center justify-center bg-[#181d2a]`}>
                  <T style={tw`text-3xl font-bold text-white/30`}>{person.name.slice(0, 2).toUpperCase()}</T>
                </View>
              )}
            </View>
            <View style={tw`mt-3 items-center`}>
              <T accessibilityRole="header" numberOfLines={2} style={tw`text-center text-lg font-bold text-white`}>
                {person.name}
              </T>
              {person.known_for_department && (
                <View style={tw`mt-1.5 rounded-full border border-white/10 bg-white/10 px-2.5 py-0.5`}>
                  <T style={tw`text-[10px] font-semibold text-white/85`}>{person.known_for_department}</T>
                </View>
              )}
            </View>
          </View>

          {(person.birthday || person.deathday) && (
            <T style={tw`mt-2 text-center text-[11px] leading-relaxed text-white/50`}>
              {person.birthday
                ? `Born ${person.birthday.slice(0, 4)}${person.place_of_birth ? ` in ${person.place_of_birth}` : ''}`
                : ''}
              {person.deathday ? ` (Died ${person.deathday.slice(0, 4)})` : ''}
            </T>
          )}

          {/* Favourite button (wide) */}
          <Tap
            onPress={toggleFavorite}
            disabled={favoriteMutation.isPending}
            style={[
              tw`mt-3 w-full flex-row items-center justify-center gap-2 rounded-xl border px-3 py-2`,
              person.is_favorite ? tw`border-red-500/40 bg-red-500/15` : tw`border-white/10 bg-white/5`,
            ]}
            activeStyle={person.is_favorite ? tw`bg-red-500/25` : tw`border-white/20`}
          >
            <HeartIcon
              filled={person.is_favorite}
              size={14}
              color={person.is_favorite ? '#fca5a5' : 'rgba(255,255,255,0.75)'}
            />
            <T style={[tw`text-xs font-semibold`, person.is_favorite ? tw`text-red-300` : tw`text-white/75`]}>
              {person.is_favorite ? 'In your favourites' : 'Add to favourites'}
            </T>
          </Tap>

          {/* Taste Affinity Card (wide) */}
          <View style={tw`mt-3.5 rounded-xl border border-white/10 bg-black/25 p-3.5`}>
            <View style={tw`flex-row items-center justify-between gap-2`}>
              <T style={tw`text-[10px] font-bold tracking-wider text-accent uppercase`}>Taste affinity</T>
              {affinityScore !== null && (
                <T style={[tw`text-xs font-bold text-emerald-300`, TABULAR]}>{affinityScore}%</T>
              )}
            </View>

            {person.affinity.rated_count > 0 ? (
              <>
                {affinityScore !== null && (
                  <View style={tw`mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10`}>
                    <View style={[tw`h-full rounded-full bg-accent`, { width: `${affinityScore}%` }]} />
                  </View>
                )}
                <T style={tw`mt-1.5 text-[11px] text-white/50`}>
                  Based on {person.affinity.rated_count} {person.affinity.rated_count === 1 ? 'film' : 'films'}
                </T>
                <View style={tw`mt-2 flex-row flex-wrap items-center gap-1.5`}>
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
                </View>
              </>
            ) : (
              <T style={tw`mt-1.5 text-[11px] leading-relaxed text-white/50`}>
                Rate films on any tile to teach iWantToWatch your taste.
              </T>
            )}
          </View>

          {/* Roles sidebar list (wide) */}
          {hasMultipleRoles && (
            <View style={tw`mt-4`}>
              <T style={tw`text-[10px] font-semibold tracking-wider text-white/40 uppercase`}>Roles</T>
              <View accessibilityLabel="Filter filmography by role" style={tw`mt-1.5 gap-1`}>
                <Tap
                  onPress={() => setRoleFilter('all')}
                  accessibilityState={{ selected: roleFilter === 'all' }}
                  style={[
                    tw`w-full flex-row items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5`,
                    roleFilter === 'all' ? tw`border-accent/35 bg-accent/15` : tw`border-transparent`,
                  ]}
                  activeStyle={tw`bg-white/5`}
                >
                  <T
                    numberOfLines={1}
                    style={[
                      tw`min-w-0 shrink text-xs`,
                      roleFilter === 'all' ? tw`font-semibold text-accent` : tw`text-white/70`,
                    ]}
                  >
                    All roles
                  </T>
                  <View
                    style={[
                      tw`shrink-0 rounded-full px-1.5 py-0.5`,
                      roleFilter === 'all' ? tw`bg-accent/20` : tw`bg-white/10`,
                    ]}
                  >
                    <T
                      style={[
                        tw`text-[10px] font-semibold`,
                        roleFilter === 'all' ? tw`text-accent` : tw`text-white/55`,
                        TABULAR,
                      ]}
                    >
                      {allFilms.length}
                    </T>
                  </View>
                </Tap>
                {visibleRoleOptions.map(({ role, count }) => {
                  const active = roleFilter === role
                  return (
                    <Tap
                      key={role}
                      onPress={() => setRoleFilter(role)}
                      accessibilityState={{ selected: active }}
                      style={[
                        tw`w-full flex-row items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5`,
                        active ? tw`border-accent/35 bg-accent/15` : tw`border-transparent`,
                      ]}
                      activeStyle={tw`bg-white/5`}
                    >
                      <T
                        numberOfLines={1}
                        style={[tw`min-w-0 shrink text-xs`, active ? tw`font-semibold text-accent` : tw`text-white/70`]}
                      >
                        {role}
                      </T>
                      <View
                        style={[
                          tw`shrink-0 rounded-full px-1.5 py-0.5`,
                          active ? tw`bg-accent/20` : tw`bg-white/10`,
                        ]}
                      >
                        <T
                          style={[
                            tw`text-[10px] font-semibold`,
                            active ? tw`text-accent` : tw`text-white/55`,
                            TABULAR,
                          ]}
                        >
                          {count}
                        </T>
                      </View>
                    </Tap>
                  )
                })}
                {hiddenRoleCount > 0 && (
                  <Tap onPress={() => setRolesExpanded(!rolesExpanded)} style={tw`mt-0.5 self-start rounded px-2.5 py-1`}>
                    <T style={tw`text-xs font-medium text-accent`}>
                      {rolesExpanded ? 'Show fewer' : `Show ${hiddenRoleCount} more`}
                    </T>
                  </Tap>
                )}
              </View>
            </View>
          )}

          {/* Biography (wide) */}
          {person.biography && (
            <View style={tw`mt-4`}>
              <T style={tw`text-[10px] font-semibold tracking-wider text-white/40 uppercase`}>About</T>
              <T numberOfLines={bioExpanded ? undefined : 5} style={tw`mt-1.5 text-xs leading-relaxed text-white/70`}>
                {person.biography}
              </T>
              {person.biography.length > 220 && (
                <Tap onPress={() => setBioExpanded(!bioExpanded)} style={tw`mt-1 self-start rounded`}>
                  <T style={tw`text-xs font-medium text-accent`}>{bioExpanded ? 'Show less' : 'Read more'}</T>
                </Tap>
              )}
            </View>
          )}
        </>
      ) : (
        <>
          {/* MOBILE SPLIT-TOP HERO: Profile + inline Favourite (left) & Affinity mini-card (top-right) */}
          <View style={tw`mt-2 flex-row items-stretch gap-2.5`}>
            <View style={tw`min-w-0 flex-1 flex-row items-center gap-2.5`}>
              <View style={tw`size-[52px] shrink-0 overflow-hidden rounded-full border border-white/15 bg-white/5`}>
                {person.profile_path ? (
                  <Image
                    source={{ uri: tmdbImage(person.profile_path, 'w185') }}
                    accessibilityLabel={person.name}
                    style={tw`h-full w-full`}
                    resizeMode="cover"
                  />
                ) : (
                  <View style={tw`h-full w-full items-center justify-center bg-[#181d2a]`}>
                    <T style={tw`text-base font-bold text-white/30`}>{person.name.slice(0, 2).toUpperCase()}</T>
                  </View>
                )}
              </View>

              <View style={tw`min-w-0 flex-1`}>
                <T accessibilityRole="header" numberOfLines={1} style={tw`text-[15.5px] font-bold text-white`}>
                  {person.name}
                </T>
                <View style={tw`mt-0.5 flex-row flex-wrap items-center gap-1.5`}>
                  {person.known_for_department && (
                    <View style={tw`rounded-full bg-white/10 px-1.5 py-0.5`}>
                      <T style={tw`text-[10px] font-semibold text-white/80`}>{person.known_for_department}</T>
                    </View>
                  )}
                  {person.birthday && (
                    <T style={[tw`text-[10.5px] text-white/55`, TABULAR]}>
                      b. {person.birthday.slice(0, 4)}
                      {person.deathday ? `–${person.deathday.slice(0, 4)}` : ''}
                    </T>
                  )}
                </View>
                <Tap
                  onPress={toggleFavorite}
                  disabled={favoriteMutation.isPending}
                  style={[
                    tw`mt-1.5 self-start flex-row items-center gap-1 rounded-full border px-2 py-0.5`,
                    person.is_favorite ? tw`border-red-500/45 bg-red-500/20` : tw`border-white/15 bg-white/5`,
                  ]}
                  activeStyle={person.is_favorite ? tw`bg-red-500/30` : tw`bg-white/10`}
                >
                  <HeartIcon
                    filled={person.is_favorite}
                    size={11}
                    color={person.is_favorite ? '#fca5a5' : 'rgba(255,255,255,0.75)'}
                  />
                  <T style={[tw`text-[10px] font-semibold`, person.is_favorite ? tw`text-red-300` : tw`text-white/75`]}>
                    {person.is_favorite ? 'Favourited' : 'Favourite'}
                  </T>
                </Tap>
              </View>
            </View>

            {/* Top-right compact Taste Affinity mini-card */}
            <Tap
              disabled={!hasMobileExtraDetails}
              onPress={() => hasMobileExtraDetails && setMobileDetailsExpanded((v) => !v)}
              style={tw`w-[124px] shrink-0 justify-center rounded-xl border border-white/10 bg-black/35 px-2.5 py-2`}
              activeStyle={tw`border-white/20`}
            >
              <View style={tw`flex-row items-center justify-between gap-1`}>
                <T style={tw`text-[8.5px] font-extrabold tracking-wider text-accent uppercase`}>Affinity</T>
                <T
                  style={[
                    tw`text-[11px] font-bold`,
                    affinityScore !== null ? tw`text-emerald-300` : tw`text-white/40`,
                    TABULAR,
                  ]}
                >
                  {affinityScore !== null ? `${affinityScore}%` : '—'}
                </T>
              </View>

              {person.affinity.rated_count > 0 ? (
                <>
                  {affinityScore !== null && (
                    <View style={tw`mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10`}>
                      <View style={[tw`h-full rounded-full bg-accent`, { width: `${affinityScore}%` }]} />
                    </View>
                  )}
                  <View style={tw`mt-1.5 flex-row items-center gap-1`}>
                    <T style={[tw`text-[9.5px] text-white/55`, TABULAR]}>{person.affinity.rated_count} rated</T>
                    {person.affinity.loved_count > 0 ? (
                      <View style={tw`flex-row items-center gap-0.5`}>
                        <T style={tw`text-[9.5px] text-rose-300`}>·</T>
                        <HeartIcon filled size={9} color="#fda4af" />
                        <T style={[tw`text-[9.5px] text-rose-300`, TABULAR]}>{person.affinity.loved_count}</T>
                      </View>
                    ) : person.affinity.liked_count > 0 ? (
                      <T style={[tw`text-[9.5px] text-emerald-300`, TABULAR]}>
                        · {person.affinity.liked_count} liked
                      </T>
                    ) : null}
                  </View>
                </>
              ) : (
                <T style={tw`mt-1 text-[9.5px] leading-snug text-white/50`}>
                  Tap films to teach your taste
                </T>
              )}
            </Tap>
          </View>

          {/* Slim collapsible details bar (Bio, Birthplace, Reaction Breakdown) */}
          {hasMobileExtraDetails && (
            <View style={tw`mt-2`}>
              <Tap
                onPress={() => setMobileDetailsExpanded((v) => !v)}
                accessibilityState={{ expanded: mobileDetailsExpanded }}
                style={tw`w-full flex-row items-center justify-between gap-2 rounded-lg border border-white/10 bg-white/3 px-2.5 py-1.5`}
                activeStyle={tw`bg-white/10`}
              >
                <T numberOfLines={1} style={tw`min-w-0 flex-1 text-[10.5px] text-white/60`}>
                  {mobileDetailsSummary}
                </T>
                <T style={tw`shrink-0 text-[10.5px] font-semibold text-accent`}>
                  {mobileDetailsExpanded ? 'Less ▴' : 'More ▾'}
                </T>
              </Tap>

              {mobileDetailsExpanded && (
                <View style={tw`mt-2 gap-2.5 rounded-xl border border-white/10 bg-black/25 p-3`}>
                  {(person.birthday || person.deathday || person.place_of_birth) && (
                    <T style={tw`text-[11px] leading-relaxed text-white/60`}>
                      {person.birthday
                        ? `Born ${person.birthday.slice(0, 4)}${person.place_of_birth ? ` in ${person.place_of_birth}` : ''}`
                        : person.place_of_birth
                          ? `From ${person.place_of_birth}`
                          : ''}
                      {person.deathday ? ` (Died ${person.deathday.slice(0, 4)})` : ''}
                    </T>
                  )}

                  {person.affinity.rated_count > 0 && (
                    <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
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
                    </View>
                  )}

                  {person.biography && (
                    <T style={tw`text-xs leading-relaxed text-white/75`}>{person.biography}</T>
                  )}
                </View>
              )}
            </View>
          )}
        </>
      )}
    </View>
  ) : null

  const toolbarContent = person ? (
    wide ? (
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2.5 border-b border-white/10 px-5 py-3.5`}>
        <View style={tw`flex-row items-center gap-2`}>
          <T style={tw`text-sm font-semibold text-white`}>Filmography</T>
          <View style={tw`rounded-full bg-white/10 px-2 py-0.5`}>
            <T style={[tw`text-xs font-semibold text-white/75`, TABULAR]}>{displayedFilms.length}</T>
          </View>
          {availableInScopeCount > 0 && (
            <Tap
              onPress={() => setAvailableOnly((v) => !v)}
              accessibilityState={{ selected: availableOnly }}
              style={[
                tw`flex-row items-center gap-1 rounded-full border px-2 py-0.5`,
                availableOnly
                  ? tw`border-emerald-400 bg-emerald-500/25`
                  : tw`border-emerald-400/25 bg-emerald-500/10`,
              ]}
            >
              <View style={tw`size-1.5 rounded-full bg-emerald-400`} />
              <T style={[tw`text-xs font-medium`, availableOnly ? tw`text-emerald-200` : tw`text-emerald-300`, TABULAR]}>
                {availableInScopeCount} available
              </T>
            </Tap>
          )}
        </View>

        <View style={tw`flex-row flex-wrap items-center gap-2`}>
          {allFilms.length > 0 && (
            <View style={tw`relative w-44 justify-center`}>
              <Input
                value={filmSearch}
                onChangeText={setFilmSearch}
                placeholder="Search films…"
                accessibilityLabel="Search films under this person"
                placeholderTextColor="rgba(255,255,255,0.35)"
                style={tw`rounded-lg bg-black/35 py-1.5 pr-7 pl-8 text-xs text-white`}
              />
              <View pointerEvents="none" style={tw`absolute inset-y-0 left-2.5 justify-center`}>
                <Icon
                  viewBox="0 0 20 20"
                  size={14}
                  fill="rgba(255,255,255,0.35)"
                  d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z"
                />
              </View>
              {isSearching && (
                <Tap
                  onPress={() => setFilmSearch('')}
                  accessibilityLabel="Clear film search"
                  style={tw`absolute right-1.5 rounded p-0.5`}
                  activeStyle={tw`bg-white/10`}
                >
                  <Icon viewBox="0 0 20 20" size={14} fill="rgba(255,255,255,0.45)" d={X_PATH} />
                </Tap>
              )}
            </View>
          )}

          <Select
            value={sortBy}
            onChange={setSortBy}
            label="Sort filmography"
            options={[
              { value: 'popular', label: 'Popular' },
              { value: 'available', label: 'Available first' },
              { value: 'newest', label: 'Newest' },
              { value: 'rating', label: 'Top rated' },
            ]}
            style={tw`rounded-lg border border-white/10 bg-[#0b0d12] px-2.5 py-1.5`}
            textStyle={tw`text-xs text-white/80`}
          />

          <Tap
            onPress={handleClose}
            accessibilityLabel="Close"
            style={tw`size-7 items-center justify-center rounded-full`}
            activeStyle={tw`bg-white/10`}
          >
            <Icon viewBox="0 0 20 20" size={18} fill="rgba(255,255,255,0.5)" d={X_PATH} />
          </Tap>
        </View>
      </View>
    ) : (
      <View style={tw`gap-1.5 border-b border-white/10 bg-[#11141b] px-3 py-2`}>
        {/* Row 1: Single-pill Role dropdown + Avail toggle + Sort pill */}
        <View style={tw`flex-row items-center gap-1.5`}>
          {hasMultipleRoles ? (
            <Select
              value={roleFilter}
              onChange={setRoleFilter}
              label="Filter filmography by role"
              options={roleSelectOptions}
              style={tw`max-w-[165px] rounded-full border border-accent/40 bg-accent/15 px-2.5 py-1`}
              textStyle={tw`text-[11px] font-semibold text-accent`}
            />
          ) : (
            <View style={tw`rounded-full bg-white/10 px-2.5 py-1`}>
              <T style={[tw`text-[11px] font-semibold text-white/80`, TABULAR]}>
                {displayedFilms.length} {displayedFilms.length === 1 ? 'film' : 'films'}
              </T>
            </View>
          )}

          {availableInScopeCount > 0 && (
            <Tap
              onPress={() => setAvailableOnly((v) => !v)}
              accessibilityState={{ selected: availableOnly }}
              style={[
                tw`shrink-0 flex-row items-center gap-1 rounded-full border px-2.5 py-1`,
                availableOnly
                  ? tw`border-emerald-400 bg-emerald-500/25`
                  : tw`border-emerald-400/30 bg-emerald-500/10`,
              ]}
            >
              <View style={tw`size-1.5 rounded-full bg-emerald-400`} />
              <T style={[tw`text-[11px] font-semibold`, availableOnly ? tw`text-emerald-200` : tw`text-emerald-300`, TABULAR]}>
                {availableInScopeCount} avail
              </T>
            </Tap>
          )}

          <Select
            value={sortBy}
            onChange={setSortBy}
            label="Sort filmography"
            options={[
              { value: 'popular', label: 'Popular' },
              { value: 'available', label: 'Available first' },
              { value: 'newest', label: 'Newest' },
              { value: 'rating', label: 'Top rated' },
            ]}
            style={tw`ml-auto shrink-0 rounded-full border border-white/15 bg-[#0b0d12] px-2.5 py-1`}
            textStyle={tw`text-[11px] font-medium text-white/85`}
          />
        </View>

        {/* Row 2: Slim full-width search */}
        {allFilms.length > 0 && (
          <View style={tw`relative w-full justify-center`}>
            <Input
              value={filmSearch}
              onChangeText={setFilmSearch}
              placeholder={`Search ${roleFilteredFilms.length} films…`}
              accessibilityLabel="Search films under this person"
              placeholderTextColor="rgba(255,255,255,0.35)"
              style={tw`w-full rounded-lg bg-black/35 py-1.5 pr-7 pl-8 text-xs text-white`}
            />
            <View pointerEvents="none" style={tw`absolute inset-y-0 left-2.5 justify-center`}>
              <Icon
                viewBox="0 0 20 20"
                size={14}
                fill="rgba(255,255,255,0.35)"
                d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z"
              />
            </View>
            {isSearching && (
              <Tap
                onPress={() => setFilmSearch('')}
                accessibilityLabel="Clear film search"
                style={tw`absolute right-1.5 rounded p-0.5`}
                activeStyle={tw`bg-white/10`}
              >
                <Icon viewBox="0 0 20 20" size={14} fill="rgba(255,255,255,0.45)" d={X_PATH} />
              </Tap>
            )}
          </View>
        )}
      </View>
    )
  ) : null

  const gridContent = person ? (
    <View style={wide ? tw`p-5` : tw`p-3`}>
      {displayedFilms.length === 0 ? (
        <View style={tw`items-center py-12`}>
          {isSearching || availableOnly ? (
            <View style={tw`items-center gap-2`}>
              <T style={tw`text-center text-xs text-white/45`}>
                {isSearching
                  ? `No films matching “${filmSearch.trim()}”${availableOnly ? ' available to watch' : ''}.`
                  : 'No available films in this selection.'}
              </T>
              <View style={tw`flex-row items-center gap-3`}>
                {isSearching && (
                  <Tap onPress={() => setFilmSearch('')} style={tw`rounded`}>
                    <T style={tw`text-xs font-medium text-white/70`}>Clear search</T>
                  </Tap>
                )}
                {availableOnly && (
                  <Tap onPress={() => setAvailableOnly(false)} style={tw`rounded`}>
                    <T style={tw`text-xs font-medium text-accent`}>Show all films</T>
                  </Tap>
                )}
              </View>
            </View>
          ) : (
            <T style={tw`text-center text-xs text-white/45`}>No film credits available.</T>
          )}
        </View>
      ) : (
        <>
          <View style={wide ? tw`mb-3 flex-row flex-wrap items-center justify-between gap-2` : tw`mb-2.5 flex-row flex-wrap items-center justify-between gap-2`}>
            <T style={wide ? tw`text-[11px] text-white/45` : tw`text-[10.5px] text-white/45`}>
              Showing {displayedFilms.length} {displayedFilms.length === 1 ? 'film' : 'films'}
              {activeRole ? ` · ${activeRole}` : ''}
              {availableOnly ? ' · Available' : ''}
              {scoringMatchIds.size > 0 ? ' · Calculating matches…' : ''}
            </T>
            <View style={tw`flex-row flex-wrap items-center gap-2.5`}>
              {hasPopularHighlights && (
                <View style={tw`flex-row items-center gap-1`}>
                  <View style={tw`size-2 rounded-sm border border-amber-400 bg-amber-400/20`} />
                  <T style={wide ? tw`text-[11px] text-amber-300/90` : tw`text-[10.5px] text-amber-300/90`}>Popular</T>
                </View>
              )}
              {availableDisplayedCount > 0 && (
                <View style={tw`flex-row items-center gap-1`}>
                  <View style={tw`size-3 items-center justify-center rounded-full bg-emerald-500/25`}>
                    <T style={tw`text-[7px] text-emerald-300`}>▶</T>
                  </View>
                  <T style={wide ? tw`text-[11px] text-emerald-300/90` : tw`text-[10.5px] text-emerald-300/90`}>
                    {wide ? 'Available to watch' : 'Available'}
                  </T>
                </View>
              )}
              <SelectModeButton
                selecting={multi.selecting}
                count={multi.selectedIds.length}
                onToggle={multi.toggleSelecting}
              />
            </View>
          </View>
          <MultiSelectBar
            selecting={multi.selecting}
            selectedIds={multi.selectedIds}
            allVisibleSelected={multi.allVisibleSelected}
            isChild={Boolean(me?.is_child)}
            onToggleSelectAll={multi.toggleSelectAll}
            onClear={multi.clearSelection}
            onClose={multi.exitSelection}
          />
          <Grid cols={{ base: 3, sm: 3, lg: 4 }} gap={wide ? 16 : 10} rowGap={wide ? 16 : 12}>
            {displayedFilms.map((film) => (
              <FilmCreditTile
                key={film.tmdb_id}
                film={film}
                activeRole={activeRole}
                isPopular={hasPopularHighlights && popularIds.has(film.tmdb_id)}
                compact={!wide}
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
                onLongPressSelect={multi.enterAndSelect}
              />
            ))}
          </Grid>
        </>
      )}
    </View>
  ) : null

  return (
    <Dialog
      visible={personId !== null}
      onClose={handleClose}
      scroll={false}
      maxWidth={Math.min(width * 0.9, 1216)}
      label={person?.name}
    >
      <View style={[tw`w-full bg-[#11141b]`, { height: dialogHeight }]}>
        {personQuery.isLoading && (
          <View style={tw`flex-1 items-center justify-center`}>
            <Spinner size="large" />
          </View>
        )}

        {personQuery.error && (
          <View style={tw`p-6`}>
            <ErrorText>{personQuery.error.message}</ErrorText>
            <View style={tw`mt-4 flex-row justify-end`}>
              <Button variant="ghost" onPress={handleClose}>
                Close
              </Button>
            </View>
          </View>
        )}

        {person &&
          (wide ? (
            <View style={tw`flex-1 flex-row overflow-hidden`}>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={[tw`shrink-0 border-r border-white/10 bg-[#0e1118]`, { width: dossierWidth }]}
              >
                {dossierContent}
              </ScrollView>
              <View style={tw`min-w-0 flex-1 bg-[#11141b]`}>
                {toolbarContent}
                <ScrollView keyboardShouldPersistTaps="handled" style={tw`flex-1`}>
                  {gridContent}
                </ScrollView>
              </View>
            </View>
          ) : (
            <ScrollView keyboardShouldPersistTaps="handled" stickyHeaderIndices={[1]} style={tw`flex-1`}>
              <View style={tw`border-b border-white/10 bg-[#0e1118]`}>{dossierContent}</View>
              {toolbarContent}
              {gridContent}
            </ScrollView>
          ))}
      </View>
    </Dialog>
  )
}
