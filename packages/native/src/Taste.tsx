import type { DivergentTitle, Me, OutlierTitle, RatedTitle, Reaction, TitleAvailability } from '@iwanttowatch/api-client'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { Image, ScrollView, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import {
  api,
  NEGATIVE_TAG_IDS,
  ratingToReaction,
  REACTIONS,
  TAG_LABELS,
  useAvailability,
  useImports,
  usePeopleTaste,
  useServerSettings,
} from './api'
import { ClashPlayground } from './ClashPlayground'
import { languageName } from './intl'
import { Link, useNav } from './nav'
import PersonDialog, { HeartIcon } from './PersonDialog'
import { ReactionBadge, ReactionIcon } from './RateDialog'
import { FilmSearch } from './Search'
import { TrashIcon } from './settings/SettingsLayout'
import { WatchBadges } from './Streaming'
import { MultiSelectBar, SelectModeButton, SelectionCheckboxOverlay, useMultiSelect } from './MultiSelect'
import { TagIcon } from './TagIcon'
import { TASTE_VIEWS } from './tasteViews'
import TitleDialog, { DeclutterMarkButton, MatchBadge } from './TitleDialog'
import { tw } from './tw'
import {
  Button,
  ErrorText,
  Grid,
  Input,
  Poster,
  SegmentedBadge,
  Select,
  Spinner,
  T,
  Tap,
  tmdbImage,
} from './ui'
import { YearFilter } from './YearFilter'

const PAGE = 48
const RED_400 = '#f87171'

export default function Taste({ me }: { me: Me }) {
  const [detailId, setDetailId] = useState<number | null>(null)
  const isChild = me.is_child
  const imports = useImports()

  const runningJob = !isChild
    ? imports.data?.find((job) => job.status === 'pending' || job.status === 'running')
    : undefined
  const reviewCount = !isChild
    ? (imports.data?.reduce(
        (sum, job) => sum + (job.status !== 'pending' && job.status !== 'running' ? job.counts.review : 0),
        0,
      ) ?? 0)
    : 0

  return (
    <View>
      {runningJob && (
        <View
          style={tw`mb-6 flex-row flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent/10 p-4`}
        >
          <View style={tw`shrink flex-row items-center gap-2.5`}>
            <View style={tw`size-2 rounded-full bg-accent`} />
            <T style={tw`shrink text-sm text-white/90`}>
              Matching ratings from <T style={tw`text-sm font-medium text-white`}>{runningJob.source}</T> (
              {runningJob.filename}) in the background…
            </T>
          </View>
          <Link to="/settings/imports" style={tw`text-sm font-semibold text-accent`}>
            View progress →
          </Link>
        </View>
      )}

      {reviewCount > 0 && !runningJob && (
        <View
          style={tw`mb-6 flex-row flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/5 p-4`}
        >
          <T style={tw`shrink text-sm text-white/80`}>
            You have <T style={tw`text-sm font-medium text-white`}>{reviewCount}</T> imported{' '}
            {reviewCount === 1 ? 'rating' : 'ratings'} to review.
          </T>
          <Link to="/settings/imports" style={tw`text-sm font-semibold text-accent`}>
            Review matches →
          </Link>
        </View>
      )}

      <Ratings onSelectFilm={setDetailId} isChild={isChild} />
      <TitleDialog tmdbId={detailId} onClose={() => setDetailId(null)} />
    </View>
  )
}

/** A rounded filter pill with a label and a count, like the web's reaction and language pills. */
function FilterPill({
  active,
  activeStyle,
  activeText,
  activeCount,
  onPress,
  icon,
  label,
  count,
  medium = true,
  accessibilityLabel,
}: {
  active: boolean
  activeStyle: StyleProp<ViewStyle>
  activeText: StyleProp<TextStyle>
  activeCount: StyleProp<TextStyle>
  onPress: () => void
  icon?: ReactNode
  label: string
  count: number
  medium?: boolean
  accessibilityLabel?: string
}) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
      style={[tw`flex-row items-center gap-1.5 rounded-full px-3 py-1`, active ? activeStyle : tw`bg-white/5`]}
      activeStyle={!active && tw`bg-white/10`}
    >
      {icon}
      <T style={[tw`text-xs`, medium && tw`font-medium`, active ? activeText : tw`text-white/70`]}>{label}</T>
      <T style={[tw`text-xs`, medium && tw`font-medium`, active ? activeCount : tw`text-white/40`]}>{count}</T>
    </Tap>
  )
}

function Ratings({ onSelectFilm, isChild }: { onSelectFilm: (tmdbId: number) => void; isChild: boolean }) {
  const { path } = useNav()
  const view = TASTE_VIEWS.find((v) => v.to === path) ?? TASTE_VIEWS[0]
  const tab = view.id
  const queryClient = useQueryClient()
  const [personDetailId, setPersonDetailId] = useState<number | null>(null)
  const [outlierSession, setOutlierSession] = useState<{
    items: OutlierTitle[]
    totalCount: number
    index: number
    confirmedIds: Set<number>
  } | null>(null)
  const peopleTaste = usePeopleTaste()

  const outliers = useQuery({
    queryKey: ['outlier-ratings'],
    queryFn: async () => (await api.GET('/api/v1/ratings/outliers')).data,
  })

  const openOutlierReview = () => {
    const batch = outliers.data?.items ?? []
    if (batch.length === 0) return
    setOutlierSession({
      items: batch,
      totalCount: outliers.data?.total ?? batch.length,
      index: 0,
      confirmedIds: new Set(),
    })
  }

  const closeOutlierReview = () => {
    setOutlierSession(null)
    queryClient.invalidateQueries({ queryKey: ['outlier-ratings'] })
    queryClient.invalidateQueries({ queryKey: ['ratings'] })
    queryClient.invalidateQueries({ queryKey: ['taste-summary'] })
    queryClient.invalidateQueries({ queryKey: ['persona'] })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
  }

  // Filter & sort states
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [reactionFilter, setReactionFilter] = useState<string | null>(null)
  const [languageFilter, setLanguageFilter] = useState<string | null>(null)
  const [genreFilter, setGenreFilter] = useState<string | null>(null)
  const [decadeFilter, setDecadeFilter] = useState<number | null>(null)
  const [yearMinFilter, setYearMinFilter] = useState<number | null>(null)
  const [yearMaxFilter, setYearMaxFilter] = useState<number | null>(null)
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [personFilter, setPersonFilter] = useState('')
  const [personFocused, setPersonFocused] = useState(false)
  const [debouncedPerson, setDebouncedPerson] = useState('')
  const [watchOnFilter, setWatchOnFilter] = useState<string | null>(null)
  const [hasNoteFilter, setHasNoteFilter] = useState(false)
  const [markedFilter, setMarkedFilter] = useState(false)
  const [sortOrder, setSortOrder] = useState<string>('newest')

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedPerson(personFilter), 250)
    return () => clearTimeout(timer)
  }, [personFilter])

  const isFiltered = Boolean(
    search.trim() ||
      reactionFilter ||
      languageFilter ||
      genreFilter ||
      decadeFilter !== null ||
      yearMinFilter !== null ||
      yearMaxFilter !== null ||
      tagFilter ||
      personFilter.trim() ||
      watchOnFilter ||
      hasNoteFilter ||
      markedFilter ||
      sortOrder !== 'newest',
  )

  const clearFilters = () => {
    setSearch('')
    setDebouncedSearch('')
    setReactionFilter(null)
    setLanguageFilter(null)
    setGenreFilter(null)
    setDecadeFilter(null)
    setYearMinFilter(null)
    setYearMaxFilter(null)
    setTagFilter(null)
    setPersonFilter('')
    setDebouncedPerson('')
    setWatchOnFilter(null)
    setHasNoteFilter(false)
    setMarkedFilter(false)
    setSortOrder('newest')
  }

  const selectStyle = (active: boolean): StyleProp<ViewStyle> => [
    tw`rounded-lg border px-3 py-1.5`,
    active ? tw`border-accent/60 bg-accent/10` : tw`border-white/10 bg-black/30`,
  ]
  const selectText = (active: boolean): StyleProp<TextStyle> =>
    active ? tw`text-sm text-accent-strong` : tw`text-sm text-white/80`

  const ratings = useInfiniteQuery({
    queryKey: [
      'ratings',
      debouncedSearch,
      reactionFilter,
      languageFilter,
      genreFilter,
      decadeFilter,
      yearMinFilter,
      yearMaxFilter,
      tagFilter,
      debouncedPerson,
      watchOnFilter,
      hasNoteFilter,
      markedFilter,
      sortOrder,
    ],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) =>
      (
        await api.GET('/api/v1/ratings', {
          params: {
            query: {
              limit: PAGE,
              offset: pageParam,
              query: debouncedSearch.trim() || undefined,
              reaction: reactionFilter || undefined,
              language: languageFilter || undefined,
              genre: genreFilter || undefined,
              decade: decadeFilter ?? undefined,
              year_min: yearMinFilter ?? undefined,
              year_max: yearMaxFilter ?? undefined,
              tag: tagFilter || undefined,
              person: debouncedPerson.trim() || undefined,
              watch_on: watchOnFilter || undefined,
              has_note: hasNoteFilter || undefined,
              marked: markedFilter || undefined,
              sort: sortOrder,
            },
          },
        })
      ).data ?? {
        total: 0,
        total_unfiltered: 0,
        items: [],
        languages: [],
        genres: [],
        decades: [],
        tags: [],
        reactions: {},
        top_people: [],
        has_notes_count: 0,
        marked_count: 0,
      },
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return loaded < last.total ? loaded : undefined
    },
  })
  const pages = ratings.data?.pages ?? []
  const items = pages.flatMap((page) => page.items)
  const visibleIds = items.map((item) => item.tmdb_id)
  const multi = useMultiSelect(visibleIds)
  const where = useAvailability(visibleIds)
  const first = pages[0]
  if (!first) return null

  const totalOutliers = outliers.data?.total ?? 0
  const batchSize = outliers.data?.items?.length ?? 0
  const personQuery = personFilter.trim().toLowerCase()
  const personSuggestions = personFocused
    ? first.top_people.filter((name) => name.toLowerCase().includes(personQuery) && name !== personFilter).slice(0, 8)
    : []

  return (
    <View>
      <View style={tw`flex-row flex-wrap items-center justify-between gap-4`}>
        <View style={tw`min-w-0 shrink flex-row flex-wrap items-center gap-2.5`}>
          <T accessibilityRole="header" style={tw`text-2xl font-semibold tracking-tight text-white`}>
            {view.label}
          </T>
          {tab === 'all' && <SegmentedBadge active={false}>{first.total_unfiltered || first.total}</SegmentedBadge>}
          {tab === 'divergent' && (
            <SegmentedBadge active={false} variant="accent">
              Hot takes
            </SegmentedBadge>
          )}
          {tab === 'people' && (peopleTaste.data?.favorites?.length ?? 0) > 0 && (
            <SegmentedBadge active={false} variant="danger">
              {peopleTaste.data?.favorites?.length} fav
            </SegmentedBadge>
          )}
        </View>

        <View style={tw`flex-row items-center gap-2`}>
          <Tap
            disabled={batchSize === 0}
            onPress={openOutlierReview}
            accessibilityLabel={
              totalOutliers > 0
                ? `Review top ${batchSize} of ${totalOutliers} ratings that diverged widely from predicted match`
                : 'No taste outliers found — your ratings align closely with our recommender.'
            }
            style={[
              tw`flex-row items-center gap-2.5 rounded-2xl border px-4 py-2`,
              totalOutliers > 0
                ? [
                    tw`border-accent/80 bg-accent/30`,
                    { shadowColor: '#f5a524', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
                  ]
                : tw`border-white/10 bg-white/5 opacity-60`,
            ]}
            activeStyle={totalOutliers > 0 ? tw`border-accent` : undefined}
          >
            {totalOutliers > 0 ? <View style={tw`size-2.5 rounded-full bg-accent`} /> : null}
            <T style={[tw`text-sm font-semibold`, totalOutliers > 0 ? tw`text-accent-strong` : tw`text-white/70`]}>
              🎯 Review Outliers
            </T>
            {totalOutliers > 0 ? (
              <View style={tw`rounded-full bg-accent px-2 py-0.5`}>
                <T style={[tw`text-xs font-bold text-black`, { lineHeight: 14 }]}>{totalOutliers}</T>
              </View>
            ) : null}
          </Tap>
        </View>

        {tab === 'all' && first.languages.length > 0 && (
          <View accessibilityLabel="Languages you rated" style={tw`flex-row flex-wrap gap-2`}>
            {first.languages.map((lang) => {
              const active = languageFilter === lang.language
              return (
                <FilterPill
                  key={lang.language}
                  active={active}
                  activeStyle={tw`border border-accent/60 bg-accent/20`}
                  activeText={tw`font-semibold text-accent`}
                  activeCount={tw`text-accent/80`}
                  onPress={() => setLanguageFilter(active ? null : lang.language)}
                  label={languageName(lang.language)}
                  count={lang.count}
                  medium={false}
                />
              )
            })}
          </View>
        )}
      </View>

      {tab === 'divergent' ? (
        <DivergentSection onSelectFilm={onSelectFilm} isChild={isChild} />
      ) : tab === 'people' ? (
        <PeopleSection onSelectPerson={(id) => setPersonDetailId(id)} />
      ) : (
        <>
          <View style={tw`mt-5`}>
            <FilmSearch
              placeholder="Rate a film you’ve seen…"
              label="Search for a film to rate"
              prompt="Pick the film to rate"
              onPick={onSelectFilm}
            />
          </View>

          {/* Filter & Sort Controls */}
          {first.total_unfiltered > 0 && (
            <View style={tw`mt-6 gap-3 rounded-2xl border border-white/10 bg-white/2 p-4`}>
              {/* Row 1: Reaction pills & quick toggles */}
              <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
                <View style={tw`flex-row flex-wrap items-center gap-2`}>
                  <FilterPill
                    active={reactionFilter === null}
                    activeStyle={tw`bg-white`}
                    activeText={tw`font-semibold text-black`}
                    activeCount={tw`text-black/60`}
                    onPress={() => setReactionFilter(null)}
                    label="All"
                    count={first.total_unfiltered}
                  />
                  <FilterPill
                    active={reactionFilter === 'loved'}
                    activeStyle={tw`border-2 border-accent/50 bg-accent`}
                    activeText={tw`font-semibold text-black`}
                    activeCount={tw`text-black/60`}
                    onPress={() => setReactionFilter(reactionFilter === 'loved' ? null : 'loved')}
                    icon={
                      <ReactionIcon reaction="loved" size={14} color={reactionFilter === 'loved' ? '#000' : 'rgba(255,255,255,0.7)'} />
                    }
                    label="Rewatch anytime"
                    count={first.reactions?.loved ?? 0}
                  />
                  <FilterPill
                    active={reactionFilter === 'liked'}
                    activeStyle={tw`border-2 border-accent/50 bg-accent`}
                    activeText={tw`font-semibold text-black`}
                    activeCount={tw`text-black/60`}
                    onPress={() => setReactionFilter(reactionFilter === 'liked' ? null : 'liked')}
                    icon={
                      <ReactionIcon reaction="liked" size={14} color={reactionFilter === 'liked' ? '#000' : 'rgba(255,255,255,0.7)'} />
                    }
                    label="Watch once more"
                    count={first.reactions?.liked ?? 0}
                  />
                  <FilterPill
                    active={reactionFilter === 'okay'}
                    activeStyle={tw`border-2 border-slate-200/50 bg-slate-200`}
                    activeText={tw`font-semibold text-black`}
                    activeCount={tw`text-black/60`}
                    onPress={() => setReactionFilter(reactionFilter === 'okay' ? null : 'okay')}
                    icon={
                      <ReactionIcon reaction="okay" size={14} color={reactionFilter === 'okay' ? '#000' : 'rgba(255,255,255,0.7)'} />
                    }
                    label="One-time watch"
                    count={first.reactions?.okay ?? 0}
                  />
                  <FilterPill
                    active={reactionFilter === 'disliked'}
                    activeStyle={tw`border-2 border-white/50 bg-white`}
                    activeText={tw`font-semibold text-black`}
                    activeCount={tw`text-black/60`}
                    onPress={() => setReactionFilter(reactionFilter === 'disliked' ? null : 'disliked')}
                    icon={
                      <ReactionIcon
                        reaction="disliked"
                        size={14}
                        color={reactionFilter === 'disliked' ? '#000' : 'rgba(255,255,255,0.7)'}
                      />
                    }
                    label="Didn’t like"
                    count={first.reactions?.disliked ?? 0}
                  />

                  {first.has_notes_count > 0 && (
                    <FilterPill
                      active={hasNoteFilter}
                      activeStyle={tw`border border-amber-400/50 bg-amber-400/20`}
                      activeText={tw`text-amber-300`}
                      activeCount={tw`text-amber-200`}
                      onPress={() => setHasNoteFilter(!hasNoteFilter)}
                      label="📝 With notes"
                      count={first.has_notes_count}
                    />
                  )}

                  {(first.marked_count > 0 || markedFilter) && (
                    <FilterPill
                      active={markedFilter}
                      activeStyle={tw`border border-rose-500/50 bg-rose-500/20`}
                      activeText={tw`text-rose-300`}
                      activeCount={tw`text-rose-200`}
                      onPress={() => setMarkedFilter(!markedFilter)}
                      accessibilityLabel="Films you marked for deletion from the server"
                      icon={<TrashIcon size={14} color={markedFilter ? '#fda4af' : 'rgba(255,255,255,0.7)'} />}
                      label="Marked for deletion"
                      count={first.marked_count}
                    />
                  )}
                </View>

                {isFiltered && (
                  <View style={tw`flex-row items-center gap-2`}>
                    <T style={tw`text-xs text-white/50`}>
                      Showing {first.total} of {first.total_unfiltered}
                    </T>
                    <Tap onPress={clearFilters} style={tw`rounded`}>
                      <T style={tw`text-xs font-semibold text-accent`}>Reset filters</T>
                    </Tap>
                  </View>
                )}
              </View>

              {/* Row 2: Search, Person, Genre, Language, Decade, Tag, Watch on, Sort */}
              <View style={tw`flex-row flex-wrap items-center gap-2.5 pt-1`}>
                {/* Search title */}
                <View style={tw`relative min-w-[160px] flex-1 justify-center sm:max-w-xs`}>
                  <Input
                    value={search}
                    onChangeText={setSearch}
                    placeholder="Filter by title…"
                    accessibilityLabel="Filter rated films by title"
                    style={tw`py-1.5 pr-7 pl-7 text-white`}
                  />
                  <View pointerEvents="none" style={tw`absolute inset-y-0 left-2 justify-center`}>
                    <T style={tw`text-xs text-white/40`}>🔍</T>
                  </View>
                  {search ? (
                    <Tap
                      onPress={() => setSearch('')}
                      accessibilityLabel="Clear search"
                      style={tw`absolute right-2 rounded px-0.5`}
                    >
                      <T style={tw`text-sm text-white/40`}>×</T>
                    </Tap>
                  ) : null}
                </View>

                {/* Director / Actor */}
                <View style={tw`min-w-[150px] flex-1 sm:max-w-xs`}>
                  <View style={tw`relative justify-center`}>
                    <Input
                      value={personFilter}
                      onChangeText={setPersonFilter}
                      onFocus={() => setPersonFocused(true)}
                      onBlur={() => setTimeout(() => setPersonFocused(false), 150)}
                      placeholder="Director or actor…"
                      accessibilityLabel="Filter by director or actor"
                      style={[
                        tw`py-1.5 pr-7 pl-3`,
                        personFilter ? tw`border-accent/60 bg-accent/10 text-accent-strong` : tw`text-white/80`,
                      ]}
                    />
                    {personFilter ? (
                      <Tap
                        onPress={() => setPersonFilter('')}
                        accessibilityLabel="Clear person filter"
                        style={tw`absolute right-2 rounded px-0.5`}
                      >
                        <T style={tw`text-sm text-white/40`}>×</T>
                      </Tap>
                    ) : null}
                  </View>
                  {personSuggestions.length > 0 && (
                    <View style={tw`mt-1 overflow-hidden rounded-lg border border-white/10 bg-menu`}>
                      {personSuggestions.map((name) => (
                        <Tap
                          key={name}
                          onPress={() => {
                            setPersonFilter(name)
                            setPersonFocused(false)
                          }}
                          style={tw`rounded-none px-3 py-2`}
                          activeStyle={tw`bg-white/10`}
                        >
                          <T style={tw`text-sm text-white/80`}>{name}</T>
                        </Tap>
                      ))}
                    </View>
                  )}
                </View>

                {/* Genre */}
                {first.genres.length > 0 && (
                  <Select<string>
                    value={genreFilter ?? ''}
                    onChange={(v) => setGenreFilter(v || null)}
                    label="Filter by genre"
                    options={[{ value: '', label: 'All genres' }, ...first.genres.map((g) => ({ value: g, label: g }))]}
                    style={selectStyle(genreFilter !== null)}
                    textStyle={selectText(genreFilter !== null)}
                  />
                )}

                {/* Decade / Year range */}
                <YearFilter
                  decades={first.decades}
                  decade={decadeFilter}
                  yearMin={yearMinFilter}
                  yearMax={yearMaxFilter}
                  onDecade={setDecadeFilter}
                  onYearRange={(min, max) => {
                    setYearMinFilter(min)
                    setYearMaxFilter(max)
                  }}
                  allLabel="All eras"
                  ariaLabel="Filter by decade"
                  selectStyle={selectStyle}
                />

                {/* Tag ("What I liked") */}
                {first.tags.length > 0 && (
                  <Select<string>
                    value={tagFilter ?? ''}
                    onChange={(v) => setTagFilter(v || null)}
                    label="Filter by tag"
                    options={[
                      { value: '', label: 'All reaction tags' },
                      ...first.tags.map((t) => ({ value: t, label: TAG_LABELS[t] ?? t })),
                    ]}
                    style={selectStyle(tagFilter !== null)}
                    textStyle={selectText(tagFilter !== null)}
                  />
                )}

                {/* Availability */}
                <Select<string>
                  value={watchOnFilter ?? ''}
                  onChange={(v) => setWatchOnFilter(v || null)}
                  label="Watch availability"
                  options={[
                    { value: '', label: 'Any availability' },
                    { value: 'jellyfin', label: 'In Jellyfin' },
                    { value: 'streamable', label: 'Streamable (Jellyfin / Subscriptions)' },
                  ]}
                  style={selectStyle(watchOnFilter !== null)}
                  textStyle={selectText(watchOnFilter !== null)}
                />

                {/* Sort Order */}
                <Select<string>
                  value={sortOrder}
                  onChange={setSortOrder}
                  label="Sort order"
                  options={[
                    { value: 'newest', label: 'Recently rated' },
                    { value: 'reaction', label: 'Loved first' },
                    { value: 'year_desc', label: 'Release year: Newest' },
                    { value: 'year_asc', label: 'Release year: Oldest' },
                    { value: 'title_asc', label: 'Title: A–Z' },
                  ]}
                  style={selectStyle(sortOrder !== 'newest')}
                  textStyle={selectText(sortOrder !== 'newest')}
                />

                {items.length > 0 && (
                  <SelectModeButton
                    selecting={multi.selecting}
                    count={multi.selectedIds.length}
                    onToggle={multi.toggleSelecting}
                  />
                )}
              </View>
            </View>
          )}

          <MultiSelectBar
            selecting={multi.selecting}
            selectedIds={multi.selectedIds}
            allVisibleSelected={multi.allVisibleSelected}
            isChild={isChild}
            onToggleSelectAll={multi.toggleSelectAll}
            onClear={multi.clearSelection}
            onClose={multi.exitSelection}
          />

          {items.length === 0 ? (
            isFiltered ? (
              <View style={tw`mt-8 items-center rounded-2xl border border-white/10 bg-white/2 p-8`}>
                <T style={tw`text-3xl`}>🔍</T>
                <T accessibilityRole="header" style={tw`mt-3 text-center text-base font-semibold text-white`}>
                  No ratings match your filters
                </T>
                <T style={tw`mt-1.5 max-w-md text-center text-sm text-white/50`}>
                  Try clearing some of your search or filter choices to see your rated movies.
                </T>
                <View style={tw`mt-4`}>
                  <Button variant="ghost" onPress={clearFilters}>
                    Reset all filters
                  </Button>
                </View>
              </View>
            ) : (
              <T style={tw`mt-4 text-sm text-white/50`}>
                No ratings yet. Import a file above, or search for a film you’ve seen.
              </T>
            )
          ) : (
            <Grid cols={{ base: 3, sm: 4, md: 6 }} gap={16} style={tw`mt-5`}>
              {items.map((item) => (
                <RatingCard
                  key={item.tmdb_id}
                  item={item}
                  where={where.get(item.tmdb_id)}
                  onSelectFilm={onSelectFilm}
                  selecting={multi.selecting}
                  selected={multi.selected.has(item.tmdb_id)}
                  onToggleSelect={multi.toggleItem}
                  onLongPressSelect={multi.enterAndSelect}
                />
              ))}
            </Grid>
          )}
          {ratings.hasNextPage && (
            <View style={tw`mt-6 flex-row`}>
              <Button variant="ghost" onPress={() => ratings.fetchNextPage()} disabled={ratings.isFetchingNextPage}>
                Show more
              </Button>
            </View>
          )}
        </>
      )}
      <PersonDialog personId={personDetailId} onClose={() => setPersonDetailId(null)} onSelectFilm={onSelectFilm} />
      <TitleDialog
        tmdbId={outlierSession ? (outlierSession.items[outlierSession.index]?.tmdb_id ?? null) : null}
        initialTab="tags"
        outlierReview={
          outlierSession
            ? {
                items: outlierSession.items,
                totalCount: outlierSession.totalCount,
                index: outlierSession.index,
                confirmedIds: outlierSession.confirmedIds,
                onIndexChange: (nextIndex) =>
                  setOutlierSession((prev) => (prev ? { ...prev, index: nextIndex } : null)),
                onMarkConfirmed: (tmdbId) =>
                  setOutlierSession((prev) => {
                    if (!prev || prev.confirmedIds.has(tmdbId)) return prev
                    const next = new Set(prev.confirmedIds)
                    next.add(tmdbId)
                    return { ...prev, confirmedIds: next }
                  }),
              }
            : undefined
        }
        onClose={closeOutlierReview}
      />
    </View>
  )
}

type PersonStat = {
  id: number
  name: string
  is_favorite: boolean
  rated_count: number
  loved_count: number
  liked_count: number
  okay_count?: number
  disliked_count: number
}

function PersonStatCard({ person, onPress }: { person: PersonStat; onPress: () => void }) {
  return (
    <Tap
      onPress={onPress}
      style={tw`flex-row items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/3 p-3`}
      activeStyle={tw`border-accent/40 bg-white/6`}
    >
      {({ focused, pressed }) => (
        <>
          <View style={tw`min-w-0 shrink`}>
            <View style={tw`flex-row items-center gap-1.5`}>
              <T
                numberOfLines={1}
                style={[tw`shrink text-sm font-semibold text-white`, (focused || pressed) && tw`text-accent`]}
              >
                {person.name}
              </T>
              {person.is_favorite && <HeartIcon filled size={12} color={RED_400} />}
            </View>
            <View style={tw`mt-1 flex-row items-center gap-2`}>
              <T style={tw`text-xs text-white/50`}>{person.rated_count} films rated</T>
            </View>
          </View>
          <View style={tw`shrink-0 flex-row flex-wrap items-center gap-1.5`}>
            {person.loved_count > 0 && <ReactionBadge reaction="loved" label={`${person.loved_count}`} size="xs" />}
            {person.liked_count > 0 && <ReactionBadge reaction="liked" label={`${person.liked_count}`} size="xs" />}
            {(person.okay_count ?? 0) > 0 && <ReactionBadge reaction="okay" label={`${person.okay_count}`} size="xs" />}
            {person.disliked_count > 0 && (
              <ReactionBadge reaction="disliked" label={`${person.disliked_count}`} size="xs" />
            )}
          </View>
        </>
      )}
    </Tap>
  )
}

function PeopleSection({ onSelectPerson }: { onSelectPerson: (id: number) => void }) {
  const people = usePeopleTaste()

  if (people.isLoading) {
    return (
      <View style={tw`mt-12 items-center justify-center py-12`}>
        <Spinner size="large" />
      </View>
    )
  }

  if (people.error) {
    return (
      <View style={tw`mt-6`}>
        <ErrorText>{people.error.message}</ErrorText>
      </View>
    )
  }

  const favorites = people.data?.favorites ?? []
  const top_directors = people.data?.top_directors ?? []
  const top_actors = people.data?.top_actors ?? []

  const hasAny = favorites.length > 0 || top_directors.length > 0 || top_actors.length > 0

  if (!hasAny) {
    return (
      <View style={tw`mt-8 items-center rounded-2xl border border-white/10 bg-white/2 p-8`}>
        <T style={tw`text-3xl`}>🎬</T>
        <T accessibilityRole="header" style={tw`mt-3 text-center text-base font-semibold text-white`}>
          No people data yet
        </T>
        <T style={tw`mt-1.5 max-w-md text-center text-sm text-white/50`}>
          As you rate films, iWantToWatch will discover your favourite directors and lead actors. You can also favorite
          any person directly from movie details.
        </T>
      </View>
    )
  }

  return (
    <View style={tw`mt-6 gap-8`}>
      {favorites.length > 0 && (
        <View>
          <View style={tw`mb-3 flex-row items-center justify-between`}>
            <View style={tw`flex-row items-center gap-2`}>
              <HeartIcon filled size={16} color={RED_400} />
              <T accessibilityRole="header" style={tw`text-sm font-semibold tracking-wide text-accent uppercase`}>
                Favorited People ({favorites.length})
              </T>
            </View>
          </View>
          <Grid cols={{ base: 2, sm: 3, md: 4, lg: 5 }} gap={12}>
            {favorites.map((fav) => (
              <Tap
                key={fav.person_id}
                onPress={() => onSelectPerson(fav.person_id)}
                style={tw`items-center rounded-xl border border-white/10 bg-white/3 p-3`}
                activeStyle={tw`border-accent/40 bg-white/6`}
              >
                {({ focused, pressed }) => (
                  <>
                    <View style={tw`mb-2.5 size-16 shrink-0 overflow-hidden rounded-full border border-white/10 bg-white/5`}>
                      {fav.profile_path ? (
                        <Image
                          source={{ uri: tmdbImage(fav.profile_path, 'w185') }}
                          accessibilityLabel={fav.name}
                          style={tw`h-full w-full`}
                          resizeMode="cover"
                        />
                      ) : (
                        <View style={tw`h-full w-full items-center justify-center`}>
                          <T style={tw`text-sm font-bold text-white/30`}>{fav.name.slice(0, 2).toUpperCase()}</T>
                        </View>
                      )}
                    </View>
                    <T
                      numberOfLines={1}
                      style={[tw`text-center text-sm font-semibold text-white`, (focused || pressed) && tw`text-accent`]}
                    >
                      {fav.name}
                    </T>
                    {fav.role ? <T style={tw`mt-0.5 text-center text-xs text-white/40`}>{fav.role}</T> : null}
                  </>
                )}
              </Tap>
            ))}
          </Grid>
        </View>
      )}

      {top_directors.length > 0 && (
        <View>
          <View style={tw`mb-3 flex-row items-center justify-between`}>
            <View>
              <T accessibilityRole="header" style={tw`text-sm font-semibold tracking-wide text-white/80 uppercase`}>
                Top Directors
              </T>
              <T style={tw`text-xs text-white/40`}>Learned from your ratings (minimum 2 films)</T>
            </View>
          </View>
          <Grid cols={{ base: 1, sm: 2, md: 3, lg: 4 }} gap={12}>
            {top_directors.map((dir) => (
              <PersonStatCard key={dir.id} person={dir} onPress={() => onSelectPerson(dir.id)} />
            ))}
          </Grid>
        </View>
      )}

      {top_actors.length > 0 && (
        <View>
          <View style={tw`mb-3 flex-row items-center justify-between`}>
            <View>
              <T accessibilityRole="header" style={tw`text-sm font-semibold tracking-wide text-white/80 uppercase`}>
                Top Lead Cast
              </T>
              <T style={tw`text-xs text-white/40`}>Learned from your ratings (minimum 3 films)</T>
            </View>
          </View>
          <Grid cols={{ base: 1, sm: 2, md: 3, lg: 4 }} gap={12}>
            {top_actors.map((actor) => (
              <PersonStatCard key={actor.id} person={actor} onPress={() => onSelectPerson(actor.id)} />
            ))}
          </Grid>
        </View>
      )}
    </View>
  )
}

function DivergentSection({ onSelectFilm, isChild }: { onSelectFilm: (tmdbId: number) => void; isChild: boolean }) {
  const settings = useServerSettings()
  const llmConfigured =
    Boolean(settings.data?.llm.order.length) &&
    !(settings.data?.llm.disabled_purposes ?? []).includes('clash')

  const divergent = useQuery({
    queryKey: ['against-the-grain'],
    queryFn: async () => (await api.GET('/api/v1/me/against-the-grain')).data,
  })

  const profile = divergent.data
  const items = profile?.items ?? []
  const visibleIds = items.map((item) => item.tmdb_id)
  const multi = useMultiSelect(visibleIds)
  const where = useAvailability(visibleIds)

  if (divergent.isLoading) {
    return <T style={tw`mt-6 text-sm text-white/50`}>Analyzing where your taste diverges from the crowd…</T>
  }

  if (items.length === 0) {
    return (
      <View style={tw`mt-6 items-center rounded-xl border border-white/10 p-6`}>
        <T style={tw`text-center text-sm font-medium text-white`}>No conflicting opinions found yet</T>
        <T style={tw`mt-1 max-w-xl text-center text-sm text-white/60`}>
          Films where your rating differs by at least 1.5 stars from the IMDb or TMDb consensus will appear here, along
          with an AI analysis explaining why you disagreed with the audience.
        </T>
      </View>
    )
  }

  return (
    <View style={tw`mt-6`}>
      {profile && (
        <View
          style={tw`mb-5 flex-row flex-wrap items-center justify-between gap-4 rounded-xl border border-accent/25 bg-accent/5 p-4`}
        >
          <View style={tw`min-w-0 flex-1`}>
            <View style={tw`flex-row flex-wrap items-center gap-2`}>
              <View style={tw`rounded-full border border-accent/40 bg-accent/15 px-3 py-0.5`}>
                <T style={tw`text-xs font-semibold text-accent-strong`}>{profile.archetype}</T>
              </View>
              <T style={tw`text-xs text-white/50`}>
                {profile.divergent_count} of {profile.total_compared} films diverge ≥ 1.5★ from consensus
              </T>
            </View>
            <T style={tw`mt-1.5 text-sm text-white/80`}>{profile.summary}</T>
          </View>
          <View style={tw`shrink-0 items-end`}>
            <T style={tw`text-2xl font-bold text-accent-strong`}>{profile.score}%</T>
            <T style={tw`text-[11px] tracking-wider text-white/45 uppercase`}>Against the grain</T>
          </View>
        </View>
      )}
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
        <T style={tw`flex-1 text-sm text-white/60`}>
          Films where your ratings strongly conflicted with general audience ratings on IMDb and TMDb.
        </T>
        <SelectModeButton
          selecting={multi.selecting}
          count={multi.selectedIds.length}
          onToggle={multi.toggleSelecting}
        />
      </View>
      <MultiSelectBar
        selecting={multi.selecting}
        selectedIds={multi.selectedIds}
        allVisibleSelected={multi.allVisibleSelected}
        isChild={isChild}
        onToggleSelectAll={multi.toggleSelectAll}
        onClear={multi.clearSelection}
        onClose={multi.exitSelection}
      />
      <Grid cols={{ base: 1, sm: 2, lg: 3 }} gap={16} style={tw`mt-4`}>
        {items.map((item) => (
          <DivergentCard
            key={item.tmdb_id}
            item={item}
            where={where.get(item.tmdb_id)}
            onSelectFilm={onSelectFilm}
            llmConfigured={llmConfigured}
            selecting={multi.selecting}
            selected={multi.selected.has(item.tmdb_id)}
            onToggleSelect={multi.toggleItem}
            onLongPressSelect={multi.enterAndSelect}
          />
        ))}
      </Grid>
    </View>
  )
}

function TagList({ tags, positive }: { tags: string[]; positive: 'accent' | 'neutral' }) {
  return (
    <View accessibilityLabel="What you thought" style={tw`flex-row flex-wrap gap-1`}>
      {tags.map((tagId) => {
        const negative = NEGATIVE_TAG_IDS.has(tagId)
        return (
          <View
            key={tagId}
            style={[
              tw`flex-row items-center gap-1 rounded-full border px-2 py-0.5`,
              negative
                ? tw`border-amber-400/25 bg-amber-400/10`
                : positive === 'accent'
                  ? tw`border-accent/25 bg-accent/10`
                  : tw`border-white/10 bg-white/5`,
            ]}
          >
            <TagIcon
              tagId={tagId}
              size={12}
              color={negative ? 'rgba(253,230,138,0.8)' : positive === 'accent' ? '#ffb84d' : 'rgba(255,255,255,0.7)'}
            />
            <T
              style={[
                tw`text-[10.5px]`,
                negative ? tw`text-amber-200/80` : positive === 'accent' ? tw`text-accent-strong` : tw`text-white/70`,
              ]}
            >
              {TAG_LABELS[tagId] ?? tagId}
            </T>
          </View>
        )
      })}
    </View>
  )
}

function DivergentCard({
  item,
  where,
  onSelectFilm,
  llmConfigured,
  selecting,
  selected,
  onToggleSelect,
  onLongPressSelect,
}: {
  item: DivergentTitle
  where: TitleAvailability | undefined
  onSelectFilm: (tmdbId: number) => void
  llmConfigured: boolean
  selecting: boolean
  selected: boolean
  onToggleSelect: (tmdbId: number) => void
  onLongPressSelect: (tmdbId: number) => void
}) {
  const showOriginal = item.original_title && item.original_title !== item.title
  const reactionValue =
    (item.reaction as Reaction | null) ||
    (item.user_rating !== null && item.user_rating !== undefined ? ratingToReaction(item.user_rating) : null)
  const lovedMore = item.divergence > 0

  return (
    <View
      style={tw.style(
        'flex-1 rounded-xl border bg-white/2 p-3.5',
        selecting && selected ? 'border-accent' : 'border-white/10',
      )}
    >
      <View style={tw`flex-row gap-3`}>
        <View style={tw`relative w-16 shrink-0 sm:w-20`}>
          {selecting && <SelectionCheckboxOverlay selected={selected} />}
          <Tap
            onPress={() => (selecting ? onToggleSelect(item.tmdb_id) : onSelectFilm(item.tmdb_id))}
            onLongPress={() => onLongPressSelect(item.tmdb_id)}
            accessibilityLabel={selecting ? `${selected ? 'Deselect' : 'Select'} ${item.title}` : item.title}
            style={tw`w-full rounded-lg`}
          >
            <Poster path={item.poster_path} title={item.title} />
          </Tap>
        </View>
        <View style={tw`min-w-0 flex-1`}>
          <View style={tw`flex-row items-start justify-between gap-1`}>
            <Tap
              onPress={() => (selecting ? onToggleSelect(item.tmdb_id) : onSelectFilm(item.tmdb_id))}
              onLongPress={() => onLongPressSelect(item.tmdb_id)}
              style={tw`min-w-0 shrink rounded`}
            >
              {({ focused, pressed }) => (
                <T numberOfLines={1} style={[tw`text-sm font-semibold`, (focused || pressed) && tw`text-accent`]}>
                  {item.title}
                </T>
              )}
            </Tap>
            <Tap
              onPress={() => onSelectFilm(item.tmdb_id)}
              accessibilityLabel="Edit your rating"
              style={tw`shrink-0 rounded px-1.5 py-0.5`}
              activeStyle={tw`bg-white/10`}
            >
              <T style={tw`text-xs text-white/50`}>Edit</T>
            </Tap>
          </View>
          <T numberOfLines={1} style={tw`text-xs text-white/45`}>
            {[item.year, showOriginal ? item.original_title : languageName(item.original_language)]
              .filter(Boolean)
              .join(' · ')}
          </T>

          <View style={tw`mt-2 flex-row flex-wrap items-center gap-1.5`}>
            <View
              style={[
                tw`flex-row items-center gap-1 rounded-md border px-2 py-0.5`,
                lovedMore ? tw`border-emerald-500/30 bg-emerald-500/10` : tw`border-rose-500/30 bg-rose-500/10`,
              ]}
            >
              <T style={[tw`text-xs font-medium`, lovedMore ? tw`text-emerald-300` : tw`text-rose-300`]}>
                {lovedMore ? '▲ You liked more' : '▼ Crowd liked more'} (
                {lovedMore ? `+${item.divergence.toFixed(1)}` : item.divergence.toFixed(1)})
              </T>
            </View>
          </View>

          <View style={tw`mt-1.5 flex-row flex-wrap items-center gap-3`}>
            <View style={tw`flex-row items-center gap-1.5`}>
              <T style={tw`text-xs text-white/40`}>You:</T>
              {reactionValue && <ReactionBadge reaction={reactionValue} size="xs" />}
            </View>
            <View style={tw`flex-row items-center gap-1`}>
              <T style={tw`text-xs text-white/40`}>Audience:</T>
              <T style={tw`text-xs font-semibold text-white`}>{item.consensus_rating.toFixed(1)}</T>
            </View>
          </View>

          {item.tags.length > 0 && (
            <View style={tw`mt-2`}>
              <TagList tags={item.tags} positive="neutral" />
            </View>
          )}

          {item.note ? (
            <T numberOfLines={2} style={tw`mt-2 text-xs text-white/60 italic`}>
              "{item.note}"
            </T>
          ) : null}
        </View>
      </View>

      <View style={tw`mt-3 flex-1 border-t border-white/5 pt-2.5`}>
        <ClashPlayground
          tmdbId={item.tmdb_id}
          clash={item.clash}
          hypotheses={item.clash_hypotheses}
          llmConfigured={llmConfigured}
          compact
        />
      </View>

      <View style={tw`mt-2`}>
        <WatchBadges availability={where} />
      </View>
    </View>
  )
}

function RatingCard({
  item,
  where,
  onSelectFilm,
  selecting,
  selected,
  onToggleSelect,
  onLongPressSelect,
}: {
  item: RatedTitle
  where: TitleAvailability | undefined
  onSelectFilm: (tmdbId: number) => void
  selecting: boolean
  selected: boolean
  onToggleSelect: (tmdbId: number) => void
  onLongPressSelect: (tmdbId: number) => void
}) {
  const showOriginal = item.original_title && item.original_title !== item.title
  const reactionVal =
    (item.reaction as Reaction | undefined) || (item.rating != null ? ratingToReaction(item.rating) : undefined)
  const reaction = reactionVal ? REACTIONS.find((r) => r.value === reactionVal) : null
  const reactionColor =
    reaction?.value === 'loved'
      ? '#6ee7b7'
      : reaction?.value === 'okay'
        ? '#e2e8f0'
        : reaction?.value === 'disliked'
          ? '#fca5a5'
          : '#ffb84d'
  return (
    <View style={tw`relative min-w-0`}>
      <Tap
        onPress={() => (selecting ? onToggleSelect(item.tmdb_id) : onSelectFilm(item.tmdb_id))}
        onLongPress={() => onLongPressSelect(item.tmdb_id)}
        accessibilityLabel={
          selecting
            ? `${selected ? 'Deselect' : 'Select'} ${item.title}`
            : `${item.title}${item.year ? `, ${item.year}` : ''}${item.match != null ? `, ${item.match}% match` : ''}${item.favorite ? ', Liked on Letterboxd' : ''}${reaction ? `, ${reaction.ratedLabel}` : ''}`
        }
        style={tw`w-full rounded-lg`}
      >
        <View
          style={tw.style(
            'relative overflow-hidden rounded-lg',
            selecting && selected && 'border-2 border-accent',
          )}
        >
          <Poster path={item.poster_path} title={item.title} />
          {selecting ? (
            <SelectionCheckboxOverlay selected={selected} />
          ) : (
            item.match !== null &&
            item.match !== undefined && (
              <View style={[tw`absolute top-1.5 left-1.5 z-10`, { transform: [{ scale: 0.75 }], transformOrigin: 'top left' }]}>
                <MatchBadge
                  match={item.match}
                  style={{ shadowColor: '#000', shadowOpacity: 0.6, shadowRadius: 8, shadowOffset: { width: 0, height: 4 }, elevation: 6 }}
                />
              </View>
            )
          )}
          {(item.favorite || reaction) && (
            <View
              style={[
                tw`absolute top-1.5 right-1.5 flex-row items-center gap-1 rounded-md border px-1.5 py-0.5`,
                reaction?.value === 'loved'
                  ? tw`border-emerald-500/30 bg-emerald-950/80`
                  : reaction?.value === 'okay'
                    ? tw`border-slate-400/30 bg-slate-900/80`
                    : reaction?.value === 'disliked'
                      ? tw`border-red-500/30 bg-red-950/80`
                      : tw`border-white/10 bg-black/80`,
              ]}
            >
              {item.favorite && <T style={[tw`text-xs font-semibold`, { color: reactionColor }]}>♥</T>}
              {reaction && <ReactionIcon reaction={reaction.value} size={14} color={reactionColor} />}
            </View>
          )}
        </View>
        <T numberOfLines={1} style={tw`mt-2 text-sm font-medium`}>
          {item.title}
        </T>
        <T numberOfLines={1} style={tw`text-xs text-white/45`}>
          {[item.year, showOriginal ? item.original_title : languageName(item.original_language)]
            .filter(Boolean)
            .join(' · ')}
        </T>
        {item.tags.length > 0 && (
          <View style={tw`mt-1.5`}>
            <TagList tags={item.tags} positive="accent" />
          </View>
        )}
        {item.note ? (
          <T numberOfLines={2} style={tw`mt-1.5 text-xs text-white/60 italic`}>
            "{item.note}"
          </T>
        ) : null}
      </Tap>
      {!selecting && (
        <View pointerEvents="box-none" style={[tw`absolute inset-x-0 top-0`, { aspectRatio: 2 / 3 }]}>
          <View style={tw`absolute right-1.5 bottom-1.5`}>
            <DeclutterMarkButton tmdbId={item.tmdb_id} title={item.title} onServer={where?.on_jellyfin ?? false} compact />
          </View>
        </View>
      )}
      <WatchBadges availability={where} />
    </View>
  )
}
