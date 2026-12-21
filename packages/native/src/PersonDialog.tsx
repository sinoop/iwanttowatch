import type { components, Reaction } from '@iwanttowatch/api-client'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Image, View, type StyleProp, type ViewStyle } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { api, fetchTitleDetail, ratingToReaction, type TitlePreview, useFavoritePerson, usePerson } from './api'
import { ReactionBadge } from './RateDialog'
import { JellyfinLogo, ProviderLogo } from './Streaming'
import { ImdbBadge, MatchBadge } from './TitleDialog'
import { tw } from './tw'
import {
  Button,
  Dialog,
  ErrorText,
  Icon,
  Input,
  Poster,
  SegmentedBadge,
  SegmentedCapsule,
  SegmentedTab,
  Select,
  Spinner,
  T,
  Tap,
  tmdbImage,
} from './ui'

type PersonCredit = components['schemas']['PersonCredit']
type PersonDetail = components['schemas']['PersonDetail']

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

function FilmCreditRow({
  film,
  highlight,
  scoringMatch = false,
  divider,
  onPrefetchSchedule,
  onPrefetchCancel,
  onPrefetchImmediate,
  onSelect,
}: {
  film: PersonCredit
  highlight?: 'section' | 'inline'
  scoringMatch?: boolean
  /** The divide-y line above every row but the first. */
  divider?: StyleProp<ViewStyle>
  onPrefetchSchedule: (tmdbId: number) => void
  onPrefetchCancel: () => void
  onPrefetchImmediate: (tmdbId: number) => void
  onSelect: (film: PersonCredit) => void
}) {
  const rowStyle =
    highlight === 'inline' ? tw`border-l-2 border-amber-400/70 bg-amber-500/7` : undefined
  const activeStyle =
    highlight === 'section'
      ? tw`bg-amber-400/10`
      : highlight === 'inline'
        ? tw`bg-amber-500/12`
        : tw`bg-white/4`

  const reaction =
    (film.user_reaction as Reaction | null) ||
    (film.user_rating !== null && film.user_rating !== undefined ? ratingToReaction(film.user_rating) : null)

  return (
    <View style={divider}>
      <Tap
        onHoverIn={() => onPrefetchSchedule(film.tmdb_id)}
        onHoverOut={onPrefetchCancel}
        onFocus={() => onPrefetchImmediate(film.tmdb_id)}
        onPress={() => onSelect(film)}
        style={[tw`w-full flex-row items-center justify-between gap-3 rounded-lg px-2 py-2.5`, rowStyle]}
        activeStyle={activeStyle}
      >
        {({ focused, pressed }) => (
          <>
            <View style={tw`min-w-0 shrink flex-row items-center gap-3`}>
              <View style={tw`w-10 shrink-0 sm:w-11`}>
                <Poster path={film.poster_path ?? null} title={film.title} style={tw`rounded-md`} />
              </View>
              <View style={tw`min-w-0 shrink`}>
                <View style={tw`flex-row items-center gap-2`}>
                  <T
                    numberOfLines={1}
                    style={[tw`shrink text-sm font-semibold text-white`, (focused || pressed) && tw`text-accent`]}
                  >
                    {film.title}
                  </T>
                  {film.year ? <T style={tw`shrink-0 text-xs text-white/40`}>({film.year})</T> : null}
                  {highlight === 'inline' && (
                    <View style={tw`shrink-0 rounded bg-amber-400/15 px-1.5 py-0.5`}>
                      <T style={tw`text-[10px] font-semibold text-amber-300`}>Popular</T>
                    </View>
                  )}
                </View>

                <View style={tw`mt-0.5 flex-row flex-wrap items-center gap-1.5`}>
                  {film.job ? (
                    film.character ? (
                      <View style={tw`rounded bg-amber-500/15 px-1.5 py-px`}>
                        <T style={tw`text-[10px] font-semibold text-amber-300`}>{film.job}</T>
                      </View>
                    ) : (
                      <T style={tw`text-xs font-medium text-white/70`}>{film.job}</T>
                    )
                  ) : null}
                  {film.character ? (
                    <T numberOfLines={1} style={tw`max-w-[200px] text-xs text-white/50`}>
                      as {film.character}
                    </T>
                  ) : null}
                </View>

                {/* Badges row */}
                <View style={tw`mt-1 flex-row flex-wrap items-center gap-1.5`}>
                  {film.match !== null && film.match !== undefined ? (
                    <MatchBadge match={film.match} />
                  ) : scoringMatch ? (
                    <View
                      accessibilityLabel="Calculating match"
                      style={tw`size-10 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/4`}
                    >
                      <Spinner />
                    </View>
                  ) : null}
                  {film.imdb_rating !== null && film.imdb_rating !== undefined ? (
                    <ImdbBadge imdb={{ id: '', rating: film.imdb_rating, votes: film.imdb_votes ?? 0 }} showVotes />
                  ) : film.vote_average ? (
                    <View style={tw`rounded bg-white/10 px-1.5 py-0.5`}>
                      <T style={[tw`text-[10px] font-medium text-white/70`, TABULAR]}>
                        TMDb {film.vote_average.toFixed(1)}
                      </T>
                    </View>
                  ) : null}
                  {film.in_library && (
                    <View accessibilityLabel="On Jellyfin" style={tw`flex-row items-center`}>
                      <JellyfinLogo size={18} />
                    </View>
                  )}
                  {film.streaming_offers?.map((offer) => (
                    <View
                      key={offer.provider_id}
                      accessibilityLabel={`On ${offer.name}${offer.kind === 'flatrate' ? '' : ' (free)'}`}
                      style={tw`flex-row items-center`}
                    >
                      <ProviderLogo path={offer.logo_path} name={offer.name} size={18} />
                    </View>
                  ))}
                </View>
              </View>
            </View>

            {/* Right status: personal reaction or watched pill */}
            <View style={tw`shrink-0 flex-row items-center gap-2`}>
              {reaction ? (
                <ReactionBadge reaction={reaction} />
              ) : film.watched ? (
                <View style={tw`rounded bg-white/5 px-2 py-0.5`}>
                  <T style={tw`text-xs text-white/40`}>✓ Watched</T>
                </View>
              ) : null}
              <Icon
                viewBox="0 0 20 20"
                size={16}
                fill={focused || pressed ? '#ffffff' : 'rgba(255,255,255,0.3)'}
                d="M7.21 14.77a.75.75 0 0 1 .02-1.06L11.168 10 7.23 6.29a.75.75 0 1 1 1.04-1.08l4.5 4.25a.75.75 0 0 1 0 1.08l-4.5 4.25a.75.75 0 0 1-1.06-.02Z"
              />
            </View>
          </>
        )}
      </Tap>
    </View>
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

export default function PersonDialog({ personId, onClose, onSelectFilm, onBack, backLabel }: PersonDialogProps) {
  const queryClient = useQueryClient()
  const prefetchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const personQuery = usePerson(personId)
  const favoriteMutation = useFavoritePerson()
  const [prevPersonId, setPrevPersonId] = useState<number | null>(personId)
  const [tab, setTab] = useState<'available' | 'all'>('available')
  const [roleFilter, setRoleFilter] = useState<'all' | 'directed' | 'acted'>('all')
  const [sortBy, setSortBy] = useState<'popular' | 'newest' | 'rating'>('popular')
  const [filmSearch, setFilmSearch] = useState('')
  const [bioExpanded, setBioExpanded] = useState(false)
  const [scoringMatchIds, setScoringMatchIds] = useState<Set<number>>(new Set())
  const attemptedMatchKeys = useRef<Set<string>>(new Set())

  if (personId !== prevPersonId) {
    setPrevPersonId(personId)
    setTab('available')
    setRoleFilter('all')
    setSortBy('popular')
    setFilmSearch('')
    setBioExpanded(false)
    setScoringMatchIds(new Set())
  }

  const person = personQuery.data

  const handleClose = () => {
    onClose()
  }

  const allFilms = person?.filmography ?? []
  const hasDirected = allFilms.some((f) => f.job === 'Director')
  const hasActed = allFilms.some((f) => Boolean(f.character) || !f.job)
  const isDualRole = hasDirected && hasActed
  const availableFilms = allFilms.filter(
    (f) => f.in_library || (f.streaming_offers?.length ?? f.streaming_services?.length ?? 0) > 0,
  )
  const filterByRole = (films: PersonCredit[]) =>
    !isDualRole || roleFilter === 'all'
      ? films
      : films.filter((f) => (roleFilter === 'directed' ? f.job === 'Director' : Boolean(f.character) || !f.job))

  const tabFilms = tab === 'available' ? availableFilms : allFilms
  const roleFilteredFilms = filterByRole(tabFilms)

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
          if (sortBy === 'newest') {
            return (b.year ?? -1) - (a.year ?? -1) || (b.vote_count ?? 0) - (a.vote_count ?? 0)
          }
          return (b.vote_average ?? -1) - (a.vote_average ?? -1) || (b.vote_count ?? 0) - (a.vote_count ?? 0)
        })

  const hasAudienceVotes = (f: PersonCredit) => (f.vote_count ?? 0) > 0 || (f.imdb_votes ?? 0) > 0
  const canHighlightPopular = tab === 'all' && roleFilteredFilms.length >= 5
  const maxPopular = Math.min(5, Math.floor(roleFilteredFilms.length / 2))
  const popularFilms = canHighlightPopular ? roleFilteredFilms.filter(hasAudienceVotes).slice(0, maxPopular) : []
  const popularIds = new Set(popularFilms.map((f) => f.tmdb_id))
  const otherFilms = canHighlightPopular
    ? roleFilteredFilms.filter((f) => !popularIds.has(f.tmdb_id))
    : roleFilteredFilms
  const hasPopularHighlights = canHighlightPopular && popularFilms.length > 0 && otherFilms.length > 0
  const showPopularSection = !isSearching && hasPopularHighlights
  const popularHasImdb = popularFilms.some((f) => (f.imdb_votes ?? 0) > 0)
  const allSearchMatchesCount =
    isSearching && tab === 'available' ? filterByRole(allFilms).filter(matchesFilmQuery).length : 0

  const matchScopeFilms = tab === 'all' && isDualRole && roleFilter !== 'all' ? roleFilteredFilms : allFilms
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
      onSelectFilm(film.tmdb_id)
    }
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

  const row = (film: PersonCredit, i: number, highlight: 'section' | 'inline' | undefined, divider: StyleProp<ViewStyle>) => (
    <FilmCreditRow
      key={film.tmdb_id}
      film={film}
      highlight={highlight}
      divider={i > 0 ? divider : undefined}
      scoringMatch={scoringMatchIds.has(film.tmdb_id)}
      onPrefetchSchedule={schedulePrefetch}
      onPrefetchCancel={cancelPrefetch}
      onPrefetchImmediate={prefetchFilm}
      onSelect={handleSelectFilm}
    />
  )

  return (
    <Dialog visible={personId !== null} onClose={handleClose} maxWidth={1216} label={person?.name}>
      <View style={tw`bg-[#121316]`}>
        {personQuery.isLoading && (
          <View style={tw`h-64 items-center justify-center`}>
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

        {person && (
          <View style={tw`p-6 sm:p-7`}>
            {/* Top header navigation & actions */}
            <View style={tw`flex-row items-center justify-between gap-3`}>
              <View style={tw`min-w-0 shrink flex-row items-center gap-2`}>
                {onBack && (
                  <Tap onPress={onBack} style={tw`min-w-0 shrink rounded-lg px-2 py-1.5`} activeStyle={tw`bg-white/10`}>
                    <T numberOfLines={1} style={tw`text-xs font-semibold text-white/70`}>
                      ← {backLabel ? `Back to ${backLabel}` : 'Back'}
                    </T>
                  </Tap>
                )}
                <Tap
                  onPress={toggleFavorite}
                  disabled={favoriteMutation.isPending}
                  style={[
                    tw`flex-row items-center gap-2 rounded-lg border px-3 py-1.5`,
                    person.is_favorite ? tw`border-red-500/40 bg-red-500/10` : tw`border-white/10 bg-white/5`,
                  ]}
                  activeStyle={person.is_favorite ? tw`bg-red-500/20` : tw`border-white/20`}
                >
                  <HeartIcon
                    filled={person.is_favorite}
                    size={14}
                    color={person.is_favorite ? '#f87171' : 'rgba(255,255,255,0.7)'}
                  />
                  <T style={[tw`text-xs font-semibold`, person.is_favorite ? tw`text-red-400` : tw`text-white/70`]}>
                    {person.is_favorite ? 'Favorited' : 'Add to favourites'}
                  </T>
                </Tap>
              </View>

              <Tap
                onPress={handleClose}
                accessibilityLabel="Close"
                style={tw`rounded-lg p-1.5`}
                activeStyle={tw`bg-white/10`}
              >
                <Icon viewBox="0 0 20 20" size={20} fill="rgba(255,255,255,0.5)" d={X_PATH} />
              </Tap>
            </View>

            {/* Person overview profile */}
            <View style={tw`mt-5 flex-row gap-4 sm:gap-6`}>
              <View style={tw`size-20 shrink-0 overflow-hidden rounded-2xl border border-white/10 bg-white/5 sm:size-24`}>
                {person.profile_path ? (
                  <Image
                    source={{ uri: tmdbImage(person.profile_path, 'w185') }}
                    accessibilityLabel={person.name}
                    style={tw`h-full w-full`}
                    resizeMode="cover"
                  />
                ) : (
                  <View style={tw`h-full w-full items-center justify-center`}>
                    <T style={tw`text-xl font-bold text-white/30`}>{person.name.slice(0, 2).toUpperCase()}</T>
                  </View>
                )}
              </View>

              <View style={tw`min-w-0 flex-1`}>
                <T accessibilityRole="header" style={tw`text-xl font-bold tracking-tight text-white sm:text-2xl`}>
                  {person.name}
                </T>
                <View style={tw`mt-1 flex-row flex-wrap items-center gap-2`}>
                  {person.known_for_department && (
                    <View style={tw`rounded bg-white/10 px-2 py-0.5`}>
                      <T style={tw`text-xs font-medium text-white/80`}>{person.known_for_department}</T>
                    </View>
                  )}
                  {person.birthday && (
                    <T style={tw`text-xs text-white/50`}>
                      Born {person.birthday.slice(0, 4)}
                      {person.place_of_birth ? ` in ${person.place_of_birth}` : ''}
                    </T>
                  )}
                  {person.deathday && <T style={tw`text-xs text-white/50`}>(Died {person.deathday.slice(0, 4)})</T>}
                </View>

                {person.biography && (
                  <View style={tw`mt-2`}>
                    <T numberOfLines={bioExpanded ? undefined : 2} style={tw`text-xs leading-relaxed text-white/70`}>
                      {person.biography}
                    </T>
                    {person.biography.length > 150 && (
                      <Tap onPress={() => setBioExpanded(!bioExpanded)} style={tw`mt-0.5 self-start rounded`}>
                        <T style={tw`text-xs font-medium text-accent`}>{bioExpanded ? 'Show less' : 'Read more'}</T>
                      </Tap>
                    )}
                  </View>
                )}
              </View>
            </View>

            {/* Taste Affinity Section */}
            <View style={tw`mt-6 rounded-2xl border border-white/10 bg-white/3 p-4 sm:p-5`}>
              <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
                <View style={tw`shrink`}>
                  <T style={tw`text-xs font-semibold tracking-wider text-accent uppercase`}>Your taste affinity</T>
                  <T style={tw`mt-0.5 text-xs text-white/60`}>
                    {person.affinity.rated_count > 0
                      ? `Based on ${person.affinity.rated_count} ${person.affinity.rated_count === 1 ? 'film' : 'films'} you've rated or watched`
                      : 'Rate films to teach iWantToWatch how much you like this person’s work'}
                  </T>
                </View>

                {person.affinity.rated_count > 0 && (
                  <View style={tw`flex-row flex-wrap items-center gap-2`}>
                    {person.affinity.loved_count > 0 && (
                      <ReactionBadge reaction="loved" label={`${person.affinity.loved_count} Loved`} />
                    )}
                    {person.affinity.liked_count > 0 && (
                      <ReactionBadge reaction="liked" label={`${person.affinity.liked_count} Liked`} />
                    )}
                    {person.affinity.disliked_count > 0 && (
                      <ReactionBadge reaction="disliked" label={`${person.affinity.disliked_count} Disliked`} />
                    )}
                  </View>
                )}
              </View>
            </View>

            {/* Filmography Section with Tabs */}
            <View style={tw`mt-6 min-h-72`}>
              <View style={tw`flex-row flex-wrap items-center justify-between gap-2 pb-2.5`}>
                <SegmentedCapsule>
                  <SegmentedTab active={tab === 'available'} size="xs" onPress={() => setTab('available')}>
                    <T style={[tw`text-xs font-semibold sm:text-sm`, tab === 'available' ? tw`text-white` : tw`text-white/60`]}>
                      Available to watch
                    </T>
                    <SegmentedBadge active={tab === 'available'}>{availableFilms.length}</SegmentedBadge>
                  </SegmentedTab>
                  <SegmentedTab active={tab === 'all'} size="xs" onPress={() => setTab('all')}>
                    <T style={[tw`text-xs font-semibold sm:text-sm`, tab === 'all' ? tw`text-white` : tw`text-white/60`]}>
                      All filmography
                    </T>
                    <SegmentedBadge active={tab === 'all'}>{allFilms.length}</SegmentedBadge>
                  </SegmentedTab>
                </SegmentedCapsule>
                <View style={tw`flex-row items-center gap-2`}>
                  {isDualRole && (
                    <View style={tw`flex-row rounded-lg border border-white/10 bg-black/40 p-0.5`}>
                      {(['all', 'directed', 'acted'] as const).map((role) => (
                        <Tap
                          key={role}
                          onPress={() => setRoleFilter(role)}
                          accessibilityState={{ selected: roleFilter === role }}
                          style={[tw`rounded-md px-2 py-0.5`, roleFilter === role && tw`bg-accent`]}
                        >
                          <T style={[tw`text-xs font-medium`, roleFilter === role ? tw`text-white` : tw`text-white/60`]}>
                            {role === 'all' ? 'All roles' : role === 'directed' ? 'Directed' : 'Acted'}
                          </T>
                        </Tap>
                      ))}
                    </View>
                  )}
                  <Select
                    value={sortBy}
                    onChange={setSortBy}
                    label="Sort filmography"
                    options={[
                      { value: 'popular', label: 'Popular' },
                      { value: 'newest', label: 'Newest' },
                      { value: 'rating', label: 'Top rated' },
                    ]}
                    style={tw`rounded-lg border border-white/10 bg-black/40 px-2.5 py-1`}
                    textStyle={tw`text-xs text-white/80`}
                  />
                </View>
              </View>

              {allFilms.length > 0 && (
                <View style={tw`relative mb-2 justify-center`}>
                  <Input
                    value={filmSearch}
                    onChangeText={setFilmSearch}
                    placeholder={`Search ${person.name}’s films by title, role, or year…`}
                    accessibilityLabel="Search films under this person"
                    placeholderTextColor="rgba(255,255,255,0.35)"
                    style={tw`rounded-xl bg-black/35 py-2 pr-20 pl-9 text-xs text-white`}
                  />
                  <View pointerEvents="none" style={tw`absolute inset-y-0 left-3 justify-center`}>
                    <Icon
                      viewBox="0 0 20 20"
                      size={16}
                      fill="rgba(255,255,255,0.35)"
                      d="M9 3.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11ZM2 9a7 7 0 1 1 12.452 4.391l3.328 3.329a.75.75 0 1 1-1.06 1.06l-3.329-3.328A7 7 0 0 1 2 9Z"
                    />
                  </View>
                  {isSearching && (
                    <View style={tw`absolute inset-y-0 right-2.5 flex-row items-center gap-1.5`}>
                      <T style={[tw`text-[11px] text-white/45`, TABULAR]}>{displayedFilms.length}</T>
                      <Tap
                        onPress={() => setFilmSearch('')}
                        accessibilityLabel="Clear film search"
                        style={tw`rounded p-0.5`}
                        activeStyle={tw`bg-white/10`}
                      >
                        <Icon viewBox="0 0 20 20" size={14} fill="rgba(255,255,255,0.45)" d={X_PATH} />
                      </Tap>
                    </View>
                  )}
                </View>
              )}

              {displayedFilms.length === 0 ? (
                <View style={tw`items-center py-12`}>
                  {isSearching ? (
                    <View style={tw`items-center gap-2`}>
                      <T style={tw`text-center text-xs text-white/40`}>
                        {tab === 'available'
                          ? `No available films matching “${filmSearch.trim()}”.`
                          : `No films matching “${filmSearch.trim()}”.`}
                      </T>
                      <View style={tw`flex-row flex-wrap items-center justify-center gap-3`}>
                        {tab === 'available' && allSearchMatchesCount > 0 && (
                          <Tap onPress={() => setTab('all')} style={tw`rounded`}>
                            <T style={tw`text-xs font-medium text-accent`}>
                              Show {allSearchMatchesCount} {allSearchMatchesCount === 1 ? 'match' : 'matches'} in All
                              filmography →
                            </T>
                          </Tap>
                        )}
                        <Tap onPress={() => setFilmSearch('')} style={tw`rounded`}>
                          <T style={tw`text-xs font-medium text-white/70`}>Clear search</T>
                        </Tap>
                      </View>
                    </View>
                  ) : tab === 'available' ? (
                    <View style={tw`items-center`}>
                      <T style={tw`text-center text-xs text-white/40`}>
                        No films currently found in your Jellyfin library or subscribed streaming services.
                      </T>
                      <Tap onPress={() => setTab('all')} style={tw`mt-2 rounded`}>
                        <T style={tw`text-xs font-medium text-accent`}>Browse full filmography →</T>
                      </Tap>
                    </View>
                  ) : (
                    <T style={tw`text-center text-xs text-white/40`}>No film credits available.</T>
                  )}
                </View>
              ) : showPopularSection && sortBy === 'popular' ? (
                <View key={tab} style={tw`mt-3`}>
                  <View style={tw`rounded-xl border border-amber-400/25 bg-amber-500/8 p-2.5`}>
                    <View style={tw`mb-1.5 flex-row items-center justify-between gap-2 px-1`}>
                      <View style={tw`flex-row items-center gap-1.5`}>
                        <Icon
                          viewBox="0 0 20 20"
                          size={14}
                          fill="#fbbf24"
                          d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z"
                        />
                        <T style={tw`text-[11px] font-semibold tracking-wider text-amber-300 uppercase`}>Popular films</T>
                        <View style={tw`rounded-full bg-amber-400/20 px-1.5 py-0.5`}>
                          <T style={[tw`text-[10px] font-bold text-amber-200`, TABULAR]}>{popularFilms.length}</T>
                        </View>
                      </View>
                      <T style={tw`shrink text-right text-[10px] text-amber-200/60`}>
                        {scoringMatchIds.size > 0
                          ? 'Calculating matches…'
                          : popularHasImdb
                            ? 'IMDb & TMDb votes'
                            : 'TMDb votes & buzz'}
                      </T>
                    </View>
                    <View>
                      {popularFilms.map((film, i) => row(film, i, 'section', tw`border-t border-amber-400/15`))}
                    </View>
                  </View>

                  <View style={tw`mt-3`}>
                    <View style={tw`mb-1 px-2`}>
                      <T style={tw`text-[11px] font-semibold tracking-wider text-white/45 uppercase`}>
                        All other films ({otherFilms.length})
                      </T>
                    </View>
                    <View>{otherFilms.map((film, i) => row(film, i, undefined, tw`border-t border-white/5`))}</View>
                  </View>
                </View>
              ) : (
                <View key={tab} style={tw`mt-3`}>
                  {displayedFilms.map((film, i) =>
                    row(
                      film,
                      i,
                      hasPopularHighlights && popularIds.has(film.tmdb_id) ? 'inline' : undefined,
                      tw`border-t border-white/5`,
                    ),
                  )}
                </View>
              )}
            </View>
          </View>
        )}
      </View>
    </Dialog>
  )
}
