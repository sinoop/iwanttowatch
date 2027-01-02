import type { ChildProfile, FeedItem, FeedPage, FeedSort, InProgressItem, Me, RadarrShortlistStatus, RatingPromptItem, Reaction } from '@iwanttowatch/api-client'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Animated, Easing, Modal, ScrollView, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg'
import { api, CONTENT_TYPE_OPTIONS, errorMessage, facts, useCapabilities, useChildren, useDismissRatingPrompt, useInProgress, useQuickRate, useRadarrBatchSync, useRadarrShortlist, useRatingPrompts, useServerSettings, useShortlist, watchOnQuery, type MediaType, type WatchOn } from './api'
import { languageName } from './intl'
import { Link, useNavigate } from './nav'
import { usePlatform } from './platform'
import { QuickTags, ReactionIcon } from './RateDialog'
import HeaderSearch from './Search'
import { JellyfinLogo, PlatformFilter, WatchBadges } from './Streaming'
import { ColdStartQuickRate } from './LocalOnboarding'
import { MultiSelectBar, SelectModeButton, SelectionCheckboxOverlay, useMultiSelect } from './MultiSelect'
import TitleDialog, { AssignToChildButton, BookmarkIcon, Chips, DownloadIcon, ImdbBadge, MatchBadge } from './TitleDialog'
import { colors, tw } from './tw'
import { Button, CloseButton, Dialog, ErrorText, Grid, Icon, Poster, Select, T, Tap, TypeBadge } from './ui'
import { YearFilter } from './YearFilter'

const PAGE = 24
// Below this many ratings the feed leans on quality rather than taste.
const FEW_RATINGS = 15
const TOAST_SECONDS = 10

type Toast =
  | { type: 'reaction'; item: FeedItem; reaction: Reaction | 'watched' }
  | { type: 'feedback'; item: FeedItem; kind: 'snoozed' | 'dismissed' }
type ShortlistFilter = 'all' | 'only' | 'hide'
type OpenTitle = { tmdbId: number; mediaType: MediaType }
const mediaOf = (item: { media_type?: MediaType | null }): MediaType => item.media_type ?? 'movie'
const sameTitle = (
  a: { tmdb_id: number; media_type?: MediaType | null },
  b: { tmdb_id: number; media_type?: MediaType | null } | undefined,
) => !!b && a.tmdb_id === b.tmdb_id && mediaOf(a) === mediaOf(b)
const SORT_LABELS: Record<FeedSort, string> = {
  recommended: 'Recommended',
  match: 'Highest match',
  rating: 'Highest rated',
  newest: 'Newest first',
  oldest: 'Oldest first',
  shortest: 'Shortest first',
}

export default function Discover({ me }: { me: Me }) {
  const settings = useServerSettings()
  const capabilities = useCapabilities().data
  const children = useChildren(!me.is_child)
  // The web keeps In Theatres and Recently added in the URL (?theatrical=true); the apps have no query string.
  const [watchOn, setWatchOn] = useState<WatchOn>('anywhere')
  const handleWatchOn = (val: WatchOn) => setWatchOn(val)

  const [contentType, setContentType] = useState<string>(me.default_content_type ?? 'movies')
  const [language, setLanguage] = useState<string | null>(null)
  const [genre, setGenre] = useState<string | null>(null)
  const [decade, setDecade] = useState<number | null>(null)
  const [yearMin, setYearMin] = useState<number | null>(null)
  const [yearMax, setYearMax] = useState<number | null>(null)
  const [certificate, setCertificate] = useState<string | null>(null)
  const [shortlistFilter, setShortlistFilter] = useState<ShortlistFilter>('all')
  const [sort, setSort] = useState<FeedSort>('recommended')
  const [ageLimitOffFor, setAgeLimitOffFor] = useState<number | null>(null)
  const ageLimit = ageLimitOffFor !== me.id
  const setAgeLimit = (on: boolean) => setAgeLimitOffFor(on ? null : me.id)
  const [open, setOpenState] = useState<OpenTitle | null>(null)
  const setOpen = (tmdbId: number | null, mediaType: MediaType = 'movie') =>
    setOpenState(tmdbId === null ? null : { tmdbId, mediaType })
  const [quickRateOpen, setQuickRateOpen] = useState(false)
  const [toast, setToast] = useState<Toast | null>(null)
  const queryClient = useQueryClient()
  const refreshFeed = () => queryClient.invalidateQueries({ queryKey: ['feed'] })

  const hasJellyfin = capabilities?.jellyfin !== false
  const hasRadarr = capabilities?.radarr !== false
  const radarrShortlist = useRadarrShortlist(
    'user',
    shortlistFilter === 'only' && hasRadarr && !!settings.data?.radarr.configured && !me.is_child
  )
  const batchSync = useRadarrBatchSync()
  const jellyfinAccount = useQuery({
    queryKey: ['me', 'jellyfin'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/me/jellyfin')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: hasJellyfin && shortlistFilter === 'only' && !me.is_child,
  })
  const jellyfinSync = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/jellyfin/sync-shortlist')
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const quickRate = useQuickRate()
  const feedback = useMutation({
    mutationFn: async ({ item, kind }: { item: FeedItem; kind: 'snoozed' | 'dismissed' }) => {
      const { error } = await api.PUT('/api/v1/titles/{tmdb_id}/feedback', {
        params: { path: { tmdb_id: item.tmdb_id }, query: { media_type: mediaOf(item) } },
        body: { kind },
      })
      if (error) throw new Error(errorMessage(error))
    },
    onSuccess: (_, { item, kind }) => setToast({ type: 'feedback', item, kind }),
    onSettled: refreshFeed,
  })
  const undo = useMutation({
    mutationFn: (item: FeedItem) =>
      api.DELETE('/api/v1/titles/{tmdb_id}/feedback', {
        params: { path: { tmdb_id: item.tmdb_id }, query: { media_type: mediaOf(item) } },
      }),
    onSettled: refreshFeed,
  })
  const undoReaction = useMutation({
    mutationFn: (item: FeedItem) =>
      api.DELETE('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: item.tmdb_id }, query: { media_type: mediaOf(item) } },
      }),
    onSettled: refreshFeed,
  })
  const shortlist = useShortlist()
  const inProgress = useInProgress(hasJellyfin && me.show_continue_watching)
  const hideContinueWatching = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/me/profile', { body: { show_continue_watching: false } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data)
      queryClient.invalidateQueries({ queryKey: ['jellyfin', 'in-progress'] })
    },
  })
  const ratingPrompts = useRatingPrompts(hasJellyfin)
  const dismissRatingPrompt = useDismissRatingPrompt()
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), TOAST_SECONDS * 1000)
    return () => clearTimeout(timer)
  }, [toast])
  const act = (item: FeedItem, kind: 'snoozed' | 'dismissed') => feedback.mutate({ item, kind })
  const rateFilm = (item: FeedItem, reaction: Reaction | 'watched') => {
    quickRate.mutate({
      tmdbId: item.tmdb_id,
      mediaType: mediaOf(item),
      reaction: reaction === 'watched' ? null : reaction,
      watched: true,
    })
    setToast({ type: 'reaction', item, reaction })
  }

  const ratings = useQuery({
    queryKey: ['ratings', 'count'],
    queryFn: async () => (await api.GET('/api/v1/ratings', { params: { query: { limit: 1 } } })).data?.total ?? 0,
  })
  const filters = {
    ...watchOnQuery(watchOn),
    language: language ?? undefined,
    genre: genre ?? undefined,
    decade: decade ?? undefined,
    year_min: yearMin ?? undefined,
    year_max: yearMax ?? undefined,
    content_type: contentType,
    max_certificate: !me.is_child ? (certificate ?? undefined) : undefined,
    shortlist: shortlistFilter === 'only' || undefined,
    hide_shortlisted: shortlistFilter === 'hide' || undefined,
    age_limit: me.max_certificate ? ageLimit : undefined,
  }

  const feed = useInfiniteQuery({
    queryKey: ['feed', me.id, watchOn, language, genre, decade, yearMin, yearMax, contentType, certificate, shortlistFilter, sort, ageLimit],
    queryFn: async ({ pageParam }) => {
      const { data, error } = await api.GET('/api/v1/feed', {
        params: {
          query: {
            ...filters,
            sort: sort !== 'recommended' ? sort : undefined,
            offset: pageParam,
            limit: PAGE,
          },
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.items.length, 0)
      return loaded < last.total ? loaded : undefined
    },
    placeholderData: (previous) => previous,
    // While the feed is being built or re-ranked, watch its progress.
    refetchInterval: (query) => {
      const page = query.state.data?.pages[0]
      return building(page) ? 2000 : page?.rescoring ? 3000 : false
    },
  })

  const first = feed.data?.pages[0]
  const items = feed.data?.pages.flatMap((p) => p.items) ?? []
  const multi = useMultiSelect(items.map((item) => item.tmdb_id))
  const allShortlisted =
    multi.selectedIds.length > 0 &&
    multi.selectedIds.every((id) => items.find((item) => item.tmdb_id === id)?.shortlisted)
  const tmdbMissing = settings.data && !settings.data.tmdb_configured

  return (
    <>
      <View style={tw`w-full`}>
        <HeaderSearch />
      </View>

      {tmdbMissing ? (
        <NextStep to={me.is_admin ? '/settings/integrations' : '/settings/profile'} action="Open Settings">
          {me.is_admin
            ? 'First, add a free TMDb API key so iWantToWatch can look up movies.'
            : 'Ask your admin to add a TMDb API key so iWantToWatch can look up movies.'}
        </NextStep>
      ) : (
        ratings.data !== undefined &&
        ratings.data < FEW_RATINGS && (
          <NextStep
            to="/settings/imports"
            action="Import ratings"
            secondaryAction={{ label: 'Quick-rate films', onPress: () => setQuickRateOpen(true) }}
          >
            {ratings.data === 0
              ? 'These picks are well-loved films, not yet yours. Quick-rate a few films or import your IMDb / Letterboxd ratings to teach iWantToWatch your taste.'
              : `Only ${ratings.data} ratings so far. Quick-rate a few more or import your IMDb / Letterboxd history for picks that match your taste.`}
          </NextStep>
        )
      )}

      {/* Prompts for movies recently finished on Jellyfin */}
      {ratingPrompts.data && ratingPrompts.data.length > 0 && (
        <RatingPromptBanner
          prompt={ratingPrompts.data[0]}
          onRate={(reaction) => {
            const p = ratingPrompts.data[0]
            rateFilm({ tmdb_id: p.tmdb_id, title: p.title } as FeedItem, reaction)
            dismissRatingPrompt.mutate(p.tmdb_id)
          }}
          onDismiss={() => dismissRatingPrompt.mutate(ratingPrompts.data[0].tmdb_id)}
          onOpen={() => setOpen(ratingPrompts.data[0].tmdb_id)}
        />
      )}

      {/* Movies in progress / continue watching on Jellyfin */}
      {me.show_continue_watching && inProgress.data && inProgress.data.length > 0 && (
        <ContinueWatchingShelf
          items={inProgress.data}
          onOpen={(tmdbId) => setOpen(tmdbId)}
          onHide={() => hideContinueWatching.mutate()}
        />
      )}

      {first && (
        <Filters
          page={first}
          maxCertificate={me.max_certificate ?? null}
          ageLimit={ageLimit}
          onAgeLimit={setAgeLimit}
          watchOn={watchOn}
          onWatchOn={handleWatchOn}
          contentType={contentType}
          onContentType={setContentType}
          defaultContentType={me.default_content_type ?? 'movies'}
          language={language}
          onLanguage={setLanguage}
          genre={genre}
          onGenre={setGenre}
          decade={decade}
          onDecade={setDecade}
          yearMin={yearMin}
          yearMax={yearMax}
          onYearRange={(min, max) => {
            setYearMin(min)
            setYearMax(max)
          }}
          certificate={!me.is_child ? certificate : null}
          onCertificate={setCertificate}
          shortlistFilter={shortlistFilter}
          onShortlistFilter={setShortlistFilter}
          sort={sort}
          onSort={setSort}
          radarrShortlist={radarrShortlist.data}
          batchSync={batchSync}
          jellyfinLinked={!!jellyfinAccount.data?.linked}
          jellyfinSync={jellyfinSync}
          selectButton={
            items.length > 0 ? (
              <SelectModeButton
                selecting={multi.selecting}
                count={multi.selectedIds.length}
                onToggle={multi.toggleSelecting}
              />
            ) : null
          }
        />
      )}

      <MultiSelectBar
        selecting={multi.selecting}
        selectedIds={multi.selectedIds}
        allVisibleSelected={multi.allVisibleSelected}
        allShortlisted={allShortlisted}
        isChild={me.is_child}
        onToggleSelectAll={multi.toggleSelectAll}
        onClear={multi.clearSelection}
        onClose={multi.exitSelection}
      />

      {(feedback.error || shortlist.error || batchSync.error || jellyfinSync.error) && (
        <ErrorText style={tw`mt-6`}>
          {(feedback.error ?? shortlist.error ?? batchSync.error ?? jellyfinSync.error)?.message}
        </ErrorText>
      )}
      {feed.error && <ErrorText style={tw`mt-6`}>{feed.error.message}</ErrorText>}
      {first && <BuildStatus page={first} empty={items.length === 0} />}
      {first?.status === 'ready' && items.length === 0 && (
        <EmptyFeed
          emptyShortlist={shortlistFilter === 'only' && first.shortlist_count === 0}
          filtered={
            watchOn === 'theatrical' ||
            watchOn === 'recently_added' ||
            language !== null ||
            genre !== null ||
            decade !== null ||
            yearMin !== null ||
            yearMax !== null ||
            (!me.is_child && certificate !== null) ||
            shortlistFilter === 'hide'
          }
          watchOn={watchOn}
          onWatchOn={handleWatchOn}
          onClearFilters={() => {
            handleWatchOn('anywhere')
            setLanguage(null)
            setGenre(null)
            setDecade(null)
            setYearMin(null)
            setYearMax(null)
            setCertificate(null)
            if (shortlistFilter !== 'all') setShortlistFilter('all')
            if (contentType !== (me.default_content_type ?? 'movies')) setContentType(me.default_content_type ?? 'movies')
          }}
        />
      )}

      {items.length > 0 && (
        <View accessibilityLabel="Recommendations" style={tw`mt-6`}>
          <Grid cols={{ base: 2, sm: 3, lg: 4 }} gap={16} rowGap={24}>
            {items.map((item) => (
              <FeedCard
                key={`${mediaOf(item)}:${item.tmdb_id}`}
                item={item}
                childProfiles={me.is_child ? [] : (children.data ?? [])}
                onOpen={() => setOpen(item.tmdb_id, mediaOf(item))}
                onRate={(reaction) => rateFilm(item, reaction)}
                onAct={(kind) => act(item, kind)}
                onShortlist={() => shortlist.mutate({ tmdbId: item.tmdb_id, mediaType: mediaOf(item), save: !item.shortlisted })}
                busy={
                  (quickRate.isPending &&
                    sameTitle(item, quickRate.variables && { tmdb_id: quickRate.variables.tmdbId, media_type: quickRate.variables.mediaType })) ||
                  (feedback.isPending && sameTitle(item, feedback.variables?.item)) ||
                  (undo.isPending && sameTitle(item, undo.variables)) ||
                  (undoReaction.isPending && sameTitle(item, undoReaction.variables)) ||
                  (shortlist.isPending &&
                    sameTitle(item, { tmdb_id: shortlist.variables.tmdbId, media_type: shortlist.variables.mediaType }))
                }
                selecting={multi.selecting && mediaOf(item) === 'movie'}
                selected={mediaOf(item) === 'movie' && multi.selected.has(item.tmdb_id)}
                onToggleSelect={multi.toggleItem}
                onLongPressSelect={mediaOf(item) === 'movie' ? multi.enterAndSelect : undefined}
              />
            ))}
          </Grid>
        </View>
      )}
      {feed.hasNextPage && (
        <View style={tw`mt-6 flex-row justify-center`}>
          <Button variant="ghost" onPress={() => feed.fetchNextPage()} disabled={feed.isFetchingNextPage}>
            {feed.isFetchingNextPage ? 'Loading…' : `Show more (${(first?.total ?? 0) - items.length} left)`}
          </Button>
        </View>
      )}

      <TitleDialog tmdbId={open?.tmdbId ?? null} mediaType={open?.mediaType} onClose={() => setOpen(null)} />
      <Dialog
        visible={quickRateOpen}
        onClose={() => setQuickRateOpen(false)}
        label="Quick-rate starter films"
      >
        <View style={tw`p-5`}>
          <View style={tw`flex-row items-start justify-between gap-3`}>
            <View style={tw`flex-1`}>
              <T accessibilityRole="header" style={tw`text-lg font-semibold text-white`}>
                Quick-rate films you’ve seen
              </T>
              <T style={tw`mt-1 text-sm text-white/60`}>
                Rate 15–20 films across your languages so Discover learns your taste right away.
              </T>
            </View>
            <CloseButton onPress={() => setQuickRateOpen(false)} />
          </View>
          <ColdStartQuickRate
            languages={me.languages}
            doneLabel="Refresh my feed"
            onDone={() => {
              setQuickRateOpen(false)
              void api.POST('/api/v1/feed/refresh').catch(() => null)
              refreshFeed()
            }}
          />
        </View>
      </Dialog>
      {toast && (
        <UndoToast
          key={
            toast.type === 'reaction'
              ? `${mediaOf(toast.item)}-${toast.item.tmdb_id}-${toast.reaction}`
              : `${mediaOf(toast.item)}-${toast.item.tmdb_id}-${toast.kind}`
          }
          toast={toast}
          onUndo={() => {
            if (toast.type === 'reaction') {
              undoReaction.mutate(toast.item)
            } else {
              undo.mutate(toast.item)
            }
            setToast(null)
          }}
          onMore={() => {
            setOpen(toast.item.tmdb_id, mediaOf(toast.item))
            setToast(null)
          }}
          onClose={() => setToast(null)}
        />
      )}
    </>
  )
}

function building(page: FeedPage | undefined) {
  return page?.status === 'none' || page?.status === 'queued' || page?.status === 'building'
}

/** A rotation transform for the web's animate-spin, running while active. */
function useSpin(active: boolean) {
  const value = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (!active) return
    const loop = Animated.loop(
      Animated.timing(value, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true })
    )
    loop.start()
    return () => {
      loop.stop()
      value.setValue(0)
    }
  }, [active, value])
  return { transform: [{ rotate: value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }
}

/** A left-to-right gradient filling its parent, for the web's bg-gradient-to-r. */
function Gradient({ id, stops }: { id: string; stops: { offset: string; color: string; opacity?: number }[] }) {
  return (
    <Svg pointerEvents="none" style={tw`absolute inset-0`} width="100%" height="100%">
      <Defs>
        <LinearGradient id={id} x1="0%" y1="0%" x2="100%" y2="0%">
          {stops.map((s) => (
            <Stop key={s.offset} offset={s.offset} stopColor={s.color} stopOpacity={s.opacity ?? 1} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  )
}

function formatBuiltAt(builtAt: string) {
  return new Date(builtAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function RefreshButton({
  page,
  language,
  genre,
  contentType,
  watchOn,
}: {
  page: FeedPage
  language: string | null
  genre: string | null
  contentType?: string
  watchOn: WatchOn
}) {
  const queryClient = useQueryClient()
  const wide = useWindowDimensions().width >= 640
  const targetFilters =
    (language !== null || genre !== null || (contentType && contentType !== 'movies')) && page.total < 25
  const refresh = useMutation({
    mutationFn: () =>
      api.POST('/api/v1/feed/refresh', {
        params: {
          query: {
            language: targetFilters ? (language ?? undefined) : undefined,
            genre: targetFilters ? (genre ?? undefined) : undefined,
            content_type: targetFilters ? (contentType ?? undefined) : undefined,
            theatrical: watchOn === 'theatrical' || undefined,
            recently_added: watchOn === 'recently_added' || undefined,
          },
        },
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['feed'] }),
  })
  const spinning = refresh.isPending || building(page)
  const spin = useSpin(spinning)
  return (
    <View style={tw`flex-row items-center gap-2`}>
      <Tap
        onPress={() => refresh.mutate()}
        disabled={spinning}
        accessibilityHint={page.built_at ? `Updated ${formatBuiltAt(page.built_at)}` : undefined}
        style={[tw`flex-row items-center gap-1.5 rounded-lg border border-white/10 bg-black/30 px-3 py-1.5`, spinning && tw`opacity-40`]}
        activeStyle={tw`border-white/25`}
      >
        <Animated.View style={spin}>
          <Icon d="M3.5 10a6.5 6.5 0 1 1 1.9 4.6M3.5 15V10h5" viewBox="0 0 20 20" size={14} strokeWidth={1.8} color="rgba(255,255,255,0.8)" />
        </Animated.View>
        <T style={tw`text-sm font-medium text-white/80`}>{refresh.isPending ? 'Refreshing…' : 'Refresh'}</T>
      </Tap>
      {page.rescoring ? (
        <T accessibilityRole="text" accessibilityLiveRegion="polite" style={tw`text-xs text-accent-strong`}>
          Re-ranking with your feedback…
        </T>
      ) : page.built_at && wide ? (
        <T style={tw`text-xs text-white/40`}>Updated {formatBuiltAt(page.built_at)}</T>
      ) : null}
    </View>
  )
}

function SlidersIcon({ size = 16, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke={color} strokeWidth={1.8}>
      <Path d="M3 5h8M15 5h2M3 10h2M9 10h8M3 15h11M18 15h-1" strokeLinecap="round" />
      <Circle cx="13" cy="5" r="2" />
      <Circle cx="7" cy="10" r="2" />
      <Circle cx="16" cy="15" r="2" />
    </Svg>
  )
}

function Filters({
  page,
  maxCertificate,
  ageLimit,
  onAgeLimit,
  watchOn,
  onWatchOn,
  contentType,
  onContentType,
  defaultContentType,
  language,
  onLanguage,
  genre,
  onGenre,
  decade,
  onDecade,
  yearMin,
  yearMax,
  onYearRange,
  certificate,
  onCertificate,
  shortlistFilter,
  onShortlistFilter,
  sort,
  onSort,
  radarrShortlist,
  batchSync,
  jellyfinLinked,
  jellyfinSync,
  selectButton,
}: {
  page: FeedPage
  maxCertificate: string | null
  ageLimit: boolean
  onAgeLimit: (value: boolean) => void
  watchOn: WatchOn
  onWatchOn: (value: WatchOn) => void
  contentType: string
  onContentType: (value: string) => void
  defaultContentType: string
  language: string | null
  onLanguage: (value: string | null) => void
  genre: string | null
  onGenre: (value: string | null) => void
  decade: number | null
  onDecade: (value: number | null) => void
  yearMin: number | null
  yearMax: number | null
  onYearRange: (min: number | null, max: number | null) => void
  certificate: string | null
  onCertificate: (value: string | null) => void
  shortlistFilter: ShortlistFilter
  onShortlistFilter: (value: ShortlistFilter) => void
  sort: FeedSort
  onSort: (value: FeedSort) => void
  radarrShortlist?: RadarrShortlistStatus | null
  batchSync?: ReturnType<typeof useRadarrBatchSync>
  jellyfinLinked?: boolean
  jellyfinSync?: {
    isPending: boolean
    data?: { synced_count: number; skipped_count: number; playlist_name: string }
    mutate: () => void
  }
  selectButton?: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)

  const filterSelectStyle = (active: boolean): StyleProp<ViewStyle> => [
    tw`rounded-lg border px-3 py-1.5`,
    active ? tw`border-accent/60 bg-accent/15` : tw`border-white/10 bg-black/30`,
  ]
  const filterSelectText = (active: boolean) => (active ? tw`font-medium text-accent-strong` : tw`text-white/80`)

  const panelSelectStyle = (active: boolean): StyleProp<ViewStyle> => [
    tw`w-full rounded-lg border px-3 py-2`,
    active ? tw`border-accent/60 bg-accent/15` : tw`border-white/10 bg-black/40`,
  ]
  const panelSelectText = (active: boolean) => (active ? tw`font-medium text-accent-strong` : tw`text-white/90`)

  const toggleStyle = (active: boolean): StyleProp<ViewStyle> => [
    tw`flex-row items-center gap-1.5 rounded-lg border px-3 py-1.5`,
    active ? tw`border-accent/60 bg-accent/15` : tw`border-white/10 bg-black/30`,
  ]
  const toggleText = (active: boolean) => [tw`text-sm font-medium`, active ? tw`text-accent-strong` : tw`text-white/80`]

  // Keep a chosen filter visible even when it no longer matches anything.
  const languages = page.languages.map((l) => l.language)
  if (language && !languages.includes(language)) languages.push(language)
  const genres = genre && !page.genres.includes(genre) ? [...page.genres, genre] : page.genres
  const certificates =
    certificate && !page.certificates.includes(certificate)
      ? [...page.certificates, certificate]
      : page.certificates

  // Build active filter chips for quick removal
  interface ActiveChip {
    id: string
    label: string
    onRemove: () => void
  }
  const activeChips: ActiveChip[] = []

  if (genre !== null) {
    activeChips.push({
      id: 'genre',
      label: `Genre: ${genre}`,
      onRemove: () => onGenre(null),
    })
  }

  if (yearMin !== null || yearMax !== null) {
    const rangeLabel =
      yearMin !== null && yearMax !== null
        ? `${yearMin}–${yearMax}`
        : yearMin !== null
          ? `From ${yearMin}`
          : `Until ${yearMax}`
    activeChips.push({
      id: 'yearRange',
      label: `Years: ${rangeLabel}`,
      onRemove: () => onYearRange(null, null),
    })
  } else if (decade !== null) {
    activeChips.push({
      id: 'decade',
      label: `${decade}s`,
      onRemove: () => onDecade(null),
    })
  }

  if (language !== null) {
    activeChips.push({
      id: 'language',
      label: `Language: ${languageName(language)}`,
      onRemove: () => onLanguage(null),
    })
  }

  if (sort !== 'recommended') {
    activeChips.push({
      id: 'sort',
      label: `Sort: ${SORT_LABELS[sort]}`,
      onRemove: () => onSort('recommended'),
    })
  }

  if (shortlistFilter !== 'all') {
    activeChips.push({
      id: 'shortlist',
      label: shortlistFilter === 'only' ? 'Shortlist only' : 'Hide shortlisted',
      onRemove: () => onShortlistFilter('all'),
    })
  }

  if (!maxCertificate && certificate !== null) {
    activeChips.push({
      id: 'certificate',
      label: `Rated ${certificate} & under`,
      onRemove: () => onCertificate(null),
    })
  } else if (maxCertificate && !ageLimit) {
    activeChips.push({
      id: 'ageLimit',
      label: 'Age restriction: Off',
      onRemove: () => onAgeLimit(true),
    })
  }

  if (watchOn === 'theatrical') {
    activeChips.push({
      id: 'theatrical',
      label: '🎬 In Theatres',
      onRemove: () => onWatchOn('anywhere'),
    })
  } else if (watchOn === 'recently_added') {
    activeChips.push({
      id: 'recently_added',
      label: '✨ Recently added',
      onRemove: () => onWatchOn('anywhere'),
    })
  }

  const secondaryActiveCount = activeChips.length

  const clearAllFilters = () => {
    onWatchOn('anywhere')
    onGenre(null)
    onDecade(null)
    onYearRange(null, null)
    onLanguage(null)
    onCertificate(null)
    onShortlistFilter('all')
    onSort('recommended')
    if (maxCertificate) onAgeLimit(true)
  }

  const filtersActive = expanded || secondaryActiveCount > 0

  return (
    <View style={tw`mt-6 gap-3`}>
      {/* Primary Filter Toolbar */}
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2.5`}>
        <View style={tw`flex-row flex-wrap items-center gap-2`}>
          {/* Type multi-select dropdown */}
          <TypeFilter
            value={contentType}
            defaultValue={defaultContentType}
            onChange={onContentType}
          />

          {/* More Filters button with active count badge */}
          <Tap
            onPress={() => setExpanded((prev) => !prev)}
            accessibilityState={{ expanded }}
            style={toggleStyle(filtersActive)}
            activeStyle={filtersActive ? undefined : tw`border-white/25`}
          >
            <SlidersIcon size={14} color={filtersActive ? colors.accentStrong : 'rgba(255,255,255,0.8)'} />
            <T style={toggleText(filtersActive)}>Filters</T>
            {secondaryActiveCount > 0 && (
              <View style={tw`rounded-full bg-accent px-1.5`}>
                <T style={tw`text-[10px] leading-tight font-bold text-black`}>{secondaryActiveCount}</T>
              </View>
            )}
            <View style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}>
              <Icon d="m5 7.5 5 5 5-5" viewBox="0 0 20 20" size={12} color="rgba(255,255,255,0.5)" />
            </View>
          </Tap>

          {/* Refresh button next to filter dropdowns */}
          <RefreshButton page={page} language={language} genre={genre} contentType={contentType} watchOn={watchOn} />
          {selectButton}
        </View>

        {/* Right side: Radarr batch sync & Jellyfin playlist sync if shortlist only is selected */}
        {shortlistFilter === 'only' && (
          <View style={tw`flex-row flex-wrap items-center gap-2`}>
            {radarrShortlist?.configured && (
              <>
                {radarrShortlist.to_request_count > 0 && (
                  <Tap
                    disabled={batchSync?.isPending}
                    onPress={() => batchSync?.mutate({ scope: 'user' })}
                    accessibilityHint="Batch request unstreamable shortlisted films to Radarr"
                    style={tw`flex-row items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5`}
                    activeStyle={tw`bg-sky-500/20`}
                  >
                    <DownloadIcon size={14} color="#bae6fd" />
                    <T style={tw`text-xs font-medium text-sky-200`}>
                      {batchSync?.isPending
                        ? 'Requesting…'
                        : `Download via Radarr (${radarrShortlist.to_request_count})`}
                    </T>
                  </Tap>
                )}
                {radarrShortlist.to_request_count === 0 && radarrShortlist.unstreamable_count > 0 && (
                  <View style={tw`flex-row items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5`}>
                    {radarrShortlist.downloading_count > 0 ? (
                      <T style={tw`text-xs text-white/60`}>
                        <T style={tw`text-xs text-amber-400`}>⏳</T> {radarrShortlist.downloading_count} downloading in Radarr
                      </T>
                    ) : (
                      <T style={tw`text-xs text-white/60`}>
                        <T style={tw`text-xs text-emerald-400`}>✓</T> Radarr synced
                      </T>
                    )}
                  </View>
                )}
                {batchSync?.data && (
                  <T style={tw`text-xs text-emerald-400`}>✓ Queued {batchSync.data.requested_count} film(s)</T>
                )}
              </>
            )}
            {jellyfinLinked && (
              <>
                <Tap
                  disabled={jellyfinSync?.isPending}
                  onPress={() => jellyfinSync?.mutate()}
                  accessibilityHint="Sync shortlisted movies on Jellyfin into a Jellyfin playlist"
                  style={tw`flex-row items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5`}
                  activeStyle={tw`bg-indigo-500/20`}
                >
                  <JellyfinLogo size={14} rounded={3} />
                  <T style={tw`text-xs font-medium text-indigo-200`}>
                    {jellyfinSync?.isPending ? 'Syncing…' : 'Sync to Jellyfin playlist'}
                  </T>
                </Tap>
                {jellyfinSync?.data && (
                  <T style={tw`text-xs text-emerald-400`}>
                    ✓ Synced {jellyfinSync.data.synced_count} film(s)
                    {jellyfinSync.data.skipped_count > 0
                      ? ` (${jellyfinSync.data.skipped_count} not in Jellyfin)`
                      : ''}
                  </T>
                )}
              </>
            )}
          </View>
        )}
      </View>

      {/* Expandable Detailed Filters Drawer */}
      {expanded && (
        <View style={tw`rounded-2xl border border-white/10 bg-[#131722]/95 p-4 shadow-xl`}>
          <View style={tw`mb-3.5 flex-row items-center justify-between border-b border-white/10 pb-2.5`}>
            <T style={tw`text-xs font-semibold tracking-wider text-white/50 uppercase`}>Detailed filters</T>
            <View style={tw`flex-row items-center gap-3`}>
              {activeChips.length > 0 && (
                <Tap onPress={clearAllFilters} style={tw`rounded`}>
                  <T style={tw`text-xs font-medium text-white/60`}>Reset all</T>
                </Tap>
              )}
              <Tap onPress={() => setExpanded(false)} style={tw`rounded`}>
                <T style={tw`text-xs text-white/60`}>Done</T>
              </Tap>
            </View>
          </View>

          <Grid cols={{ base: 1, sm: 2, lg: 4 }} gap={14}>
            {/* Where to watch */}
            <View key="where">
              <T style={tw`mb-1 text-xs font-medium text-white/60`}>Where to watch</T>
              <PlatformFilter platforms={page.platforms} value={watchOn} onChange={onWatchOn} />
            </View>

            {/* In Theatres / Recently added */}
            <View key="show">
              <T style={tw`mb-1 text-xs font-medium text-white/60`}>Show</T>
              <View style={tw`flex-row flex-wrap gap-1.5`}>
                <Tap
                  accessibilityState={{ selected: watchOn === 'theatrical' }}
                  onPress={() => onWatchOn(watchOn === 'theatrical' ? 'anywhere' : 'theatrical')}
                  style={toggleStyle(watchOn === 'theatrical')}
                >
                  <T style={tw`text-sm`}>🎬</T>
                  <T style={toggleText(watchOn === 'theatrical')}>In Theatres</T>
                </Tap>
                <Tap
                  accessibilityState={{ selected: watchOn === 'recently_added' }}
                  onPress={() => onWatchOn(watchOn === 'recently_added' ? 'anywhere' : 'recently_added')}
                  style={toggleStyle(watchOn === 'recently_added')}
                >
                  <T style={tw`text-sm`}>✨</T>
                  <T style={toggleText(watchOn === 'recently_added')}>Recently added</T>
                </Tap>
              </View>
            </View>

            {/* Sort order */}
            <View key="sort">
              <T style={tw`mb-1 text-xs font-medium text-white/60`}>Sort by</T>
              <Select<FeedSort>
                value={sort}
                onChange={onSort}
                label="Order by"
                options={Object.entries(SORT_LABELS).map(([value, label]) => ({
                  value: value as FeedSort,
                  label,
                }))}
                style={panelSelectStyle(sort !== 'recommended')}
                textStyle={panelSelectText(sort !== 'recommended')}
              />
            </View>

            {/* Genre */}
            {genres.length > 0 && (
              <View key="genre">
                <T style={tw`mb-1 text-xs font-medium text-white/60`}>Genre</T>
                <Select
                  value={genre ?? ''}
                  onChange={(value) => onGenre(value || null)}
                  label="Genre"
                  options={[{ value: '', label: 'All genres' }, ...genres.map((g) => ({ value: g, label: g }))]}
                  style={panelSelectStyle(genre !== null)}
                  textStyle={panelSelectText(genre !== null)}
                />
              </View>
            )}

            {/* Shortlist Filter */}
            <View key="shortlist">
              <T style={tw`mb-1 text-xs font-medium text-white/60`}>Shortlist</T>
              <Select<ShortlistFilter>
                value={shortlistFilter}
                onChange={onShortlistFilter}
                label="Shortlist"
                options={[
                  { value: 'all', label: 'All titles' },
                  { value: 'only', label: `Shortlist only (${page.shortlist_count})` },
                  { value: 'hide', label: `Hide shortlisted (${page.shortlist_count})` },
                ]}
                style={panelSelectStyle(shortlistFilter !== 'all')}
                textStyle={panelSelectText(shortlistFilter !== 'all')}
              />
            </View>

            {/* Decade & Year Range */}
            <View key="decade">
              <T style={tw`mb-1 text-xs font-medium text-white/60`}>Decade / Era</T>
              <YearFilter
                decades={page.decades ?? []}
                decade={decade}
                yearMin={yearMin}
                yearMax={yearMax}
                onDecade={onDecade}
                onYearRange={onYearRange}
                allLabel="All decades"
                ariaLabel="Decade"
                selectStyle={panelSelectStyle}
              />
            </View>

            {/* Language */}
            {(languages.length > 1 || language) && (
              <View key="language">
                <T style={tw`mb-1 text-xs font-medium text-white/60`}>Language</T>
                <Select
                  value={language ?? ''}
                  onChange={(value) => onLanguage(value || null)}
                  label="Language"
                  options={[
                    { value: '', label: 'All languages' },
                    ...languages.map((code) => ({ value: code, label: languageName(code) })),
                  ]}
                  style={panelSelectStyle(language !== null)}
                  textStyle={panelSelectText(language !== null)}
                />
              </View>
            )}

            {/* Age Rating (Adult) */}
            {!maxCertificate && certificates.length > 0 && (
              <View key="certificate">
                <T style={tw`mb-1 text-xs font-medium text-white/60`}>Age rating</T>
                <Select
                  value={certificate ?? ''}
                  onChange={(value) => onCertificate(value || null)}
                  label="Age rating"
                  options={[
                    { value: '', label: 'All age ratings' },
                    ...certificates.map((cert) => ({ value: cert, label: `Rated ${cert} & under` })),
                  ]}
                  style={panelSelectStyle(certificate !== null)}
                  textStyle={panelSelectText(certificate !== null)}
                />
              </View>
            )}

            {/* Age Restriction (Child) */}
            {!!maxCertificate && (
              <View key="ageLimit">
                <T style={tw`mb-1 text-xs font-medium text-white/60`}>Age limit</T>
                <View style={tw`flex-row items-center gap-1`}>
                  <View style={tw`flex-1`}>
                    <Select
                      value={ageLimit ? 'on' : 'off'}
                      onChange={(value) => onAgeLimit(value === 'on')}
                      label="Age restriction"
                      options={[
                        { value: 'on', label: `Rated ${maxCertificate} & under` },
                        { value: 'off', label: 'All age ratings' },
                      ]}
                      style={panelSelectStyle(ageLimit)}
                      textStyle={panelSelectText(ageLimit)}
                    />
                  </View>
                  {ageLimit && (
                    <Tap
                      accessibilityLabel="Remove age restriction filter"
                      onPress={() => onAgeLimit(false)}
                      style={tw`size-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-black/40`}
                      activeStyle={tw`border-white/25`}
                    >
                      <T style={tw`text-sm text-white/60`}>×</T>
                    </Tap>
                  )}
                </View>
              </View>
            )}
          </Grid>
        </View>
      )}

      {/* Active Filter Chips */}
      {activeChips.length > 0 && (
        <View style={tw`flex-row flex-wrap items-center gap-1.5 pt-1`}>
          <T style={tw`mr-1 text-[11px] font-medium text-white/40`}>Active filters:</T>
          {activeChips.map((chip) => (
            <View
              key={chip.id}
              style={tw`flex-row items-center gap-1.5 rounded-full border border-accent/40 bg-accent/10 px-2.5 py-1`}
            >
              <T style={tw`text-xs font-medium text-accent-strong`}>{chip.label}</T>
              <Tap
                onPress={chip.onRemove}
                accessibilityLabel={`Remove filter ${chip.label}`}
                style={tw`rounded-full p-0.5`}
                activeStyle={tw`bg-accent/25`}
              >
                <Icon d="M4 4l8 8M12 4l-8 8" viewBox="0 0 16 16" size={12} color={colors.accentStrong} />
              </Tap>
            </View>
          ))}
          <Tap onPress={clearAllFilters} style={tw`ml-1 rounded`}>
            <T style={tw`text-xs text-white/50 underline`}>Clear all</T>
          </Tap>
        </View>
      )}
    </View>
  )
}

const MULTI_TYPE_ITEMS = CONTENT_TYPE_OPTIONS.filter((o) => o.value !== 'all')
const TYPE_DOT_COLORS: Record<string, string> = {
  movies: '#cbd5e1',
  series: '#a78bfa',
  documentaries: '#34d399',
  standup: '#fbbf24',
  concerts: '#f472b6',
}

function parseSelectedTypes(value: string): string[] {
  const parts = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0 || parts.includes('all')) return MULTI_TYPE_ITEMS.map((o) => o.value)
  const valid = new Set(MULTI_TYPE_ITEMS.map((o) => o.value))
  const unique = [...new Set(parts.filter((p) => valid.has(p)))]
  return unique.length > 0 ? unique : ['movies']
}

function serializeSelectedTypes(selected: readonly string[]): string {
  const ordered = MULTI_TYPE_ITEMS.map((o) => o.value).filter((v) => selected.includes(v))
  if (ordered.length === 0) return 'movies'
  if (ordered.length === MULTI_TYPE_ITEMS.length) return 'all'
  return ordered.join(',')
}

function TypeFilter({
  value,
  defaultValue,
  onChange,
}: {
  value: string
  defaultValue: string
  onChange: (next: string) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = parseSelectedTypes(value)
  const allSelected = selected.length === MULTI_TYPE_ITEMS.length
  const labelByValue = new Map(MULTI_TYPE_ITEMS.map((o) => [o.value, o.label]))

  const buttonLabel = allSelected
    ? 'All types'
    : selected.length === 1
      ? (labelByValue.get(selected[0]) ?? selected[0])
      : selected.length === 2
        ? `${labelByValue.get(selected[0]) ?? selected[0]} + ${labelByValue.get(selected[1]) ?? selected[1]}`
        : `${selected.length} types`

  const toggle = (key: string) => {
    const exists = selected.includes(key)
    const next = exists ? selected.filter((k) => k !== key) : [...selected, key]
    if (next.length === 0) return
    onChange(serializeSelectedTypes(next))
  }

  const active = value !== defaultValue || open

  return (
    <>
      <Tap
        accessibilityLabel={`Type: ${buttonLabel}`}
        onPress={() => setOpen(true)}
        style={[
          tw`flex-row items-center gap-2 rounded-lg border px-3 py-1.5`,
          active ? tw`border-accent/60 bg-accent/15` : tw`border-white/10 bg-black/30`,
        ]}
      >
        <T style={[tw`text-sm font-medium`, active ? tw`text-accent-strong` : tw`text-white/80`]}>
          {buttonLabel}
        </T>
        <Icon d="m5 7.5 5 5 5-5" viewBox="0 0 20 20" size={12} color="rgba(255,255,255,0.5)" />
      </Tap>

      <Dialog visible={open} onClose={() => setOpen(false)} label="Select types" maxWidth={360}>
        <View style={tw`p-4 gap-2`}>
          <View style={tw`flex-row items-center justify-between pb-1`}>
            <T style={tw`text-sm font-semibold text-white`}>Types</T>
            <CloseButton onPress={() => setOpen(false)} />
          </View>
          <Tap
            accessibilityState={{ checked: allSelected }}
            onPress={() => onChange(allSelected ? 'movies' : 'all')}
            style={[
              tw`flex-row items-center justify-between rounded-lg px-3 py-2.5`,
              allSelected && tw`bg-accent/15`,
            ]}
          >
            <T style={[tw`text-sm`, allSelected ? tw`text-accent-strong font-medium` : tw`text-white/75`]}>
              All types
            </T>
            {allSelected && <Icon d="M5 12.5l4.5 4.5L19 7.5" size={14} color={colors.accentStrong} />}
          </Tap>
          <View style={tw`my-1 h-px bg-white/10`} />
          {MULTI_TYPE_ITEMS.map((item) => {
            const checked = selected.includes(item.value)
            return (
              <Tap
                key={item.value}
                accessibilityState={{ checked }}
                onPress={() => toggle(item.value)}
                style={tw`flex-row items-center justify-between rounded-lg px-3 py-2.5`}
                activeStyle={tw`bg-white/5`}
              >
                <View style={tw`flex-row items-center gap-2.5`}>
                  <View
                    style={[
                      tw`size-2 rounded-full`,
                      { backgroundColor: TYPE_DOT_COLORS[item.value] ?? '#ffffff' },
                    ]}
                  />
                  <T style={[tw`text-sm`, checked ? tw`text-white font-medium` : tw`text-white/60`]}>
                    {item.label}
                  </T>
                </View>
                <View
                  style={tw.style(
                    'size-4 items-center justify-center rounded border',
                    checked ? 'border-accent bg-accent' : 'border-white/25',
                  )}
                >
                  {checked && <T style={tw`text-[10px] font-bold text-black`}>✓</T>}
                </View>
              </Tap>
            )
          })}
          <Button variant="ghost" onPress={() => setOpen(false)} style={tw`mt-2`}>
            Done
          </Button>
        </View>
      </Dialog>
    </>
  )
}

function BuildStatus({ page, empty }: { page: FeedPage; empty: boolean }) {
  const queryClient = useQueryClient()
  const retry = useMutation({
    mutationFn: () => api.POST('/api/v1/feed/refresh'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['feed'] }),
  })
  const spin = useSpin(building(page))
  if (page.status === 'failed') {
    return (
      <View style={tw`mt-6 flex-row flex-wrap items-center gap-3 rounded-xl border border-red-400/20 bg-red-500/5 p-4`}>
        <T accessibilityRole="alert" style={tw`flex-1 text-sm text-red-200`}>
          {empty ? 'Your feed couldn’t be built' : 'Updating your feed failed; showing the last one'}
          {page.error ? `: ${page.error}` : '.'}
        </T>
        <Button variant="ghost" onPress={() => retry.mutate()} disabled={retry.isPending}>
          Try again
        </Button>
      </View>
    )
  }
  if (!building(page)) return null
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[tw`mt-6 flex-row items-center gap-3 rounded-xl border border-white/10`, empty ? tw`p-8` : tw`p-3`]}
    >
      <Animated.View
        style={[tw`size-4 shrink-0 rounded-full border-2 border-white/20`, { borderTopColor: colors.accent }, spin]}
      />
      <T style={tw`flex-1 text-sm text-white/70`}>
        {empty ? 'Building your feed' : 'Updating your feed'}
        {page.step ? ` — ${page.step.charAt(0).toLowerCase()}${page.step.slice(1)}` : ''}…
      </T>
    </View>
  )
}

function EmptyRow({ text, action, onPress }: { text: ReactNode; action: string; onPress: () => void }) {
  return (
    <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
      <T style={tw`shrink text-sm text-white/60`}>{text}</T>
      <Button variant="ghost" onPress={onPress}>
        {action}
      </Button>
    </View>
  )
}

function EmptyFeed({
  emptyShortlist,
  filtered,
  watchOn,
  onWatchOn,
  onClearFilters,
}: {
  emptyShortlist: boolean
  filtered: boolean
  watchOn: WatchOn
  onWatchOn: (value: WatchOn) => void
  onClearFilters: () => void
}) {
  return (
    <View style={[tw`mt-6 rounded-xl border border-white/15 p-6`, { borderStyle: 'dashed' }]}>
      {emptyShortlist ? (
        <T style={tw`text-sm text-white/60`}>
          Your shortlist is empty. Save films with the bookmark on any card to choose from later.
        </T>
      ) : filtered ? (
        <EmptyRow
          text={
            watchOn === 'theatrical'
              ? 'No in-theatre releases match these filters.'
              : watchOn === 'recently_added'
                ? 'No recently added streaming releases match these filters.'
                : 'No picks match these filters.'
          }
          action="Clear filters"
          onPress={onClearFilters}
        />
      ) : watchOn === 'theatrical' ? (
        <EmptyRow
          text="No in-theatre releases found for your region."
          action="Show what’s available to me"
          onPress={() => onWatchOn('anywhere')}
        />
      ) : watchOn === 'recently_added' ? (
        <EmptyRow
          text="No recently added streaming releases found for your region."
          action="Show what’s available to me"
          onPress={() => onWatchOn('anywhere')}
        />
      ) : Array.isArray(watchOn) ? (
        <EmptyRow
          text="None of your picks are on the platforms you chose."
          action="Show what’s available to me"
          onPress={() => onWatchOn('anywhere')}
        />
      ) : watchOn === 'unavailable' ? (
        <EmptyRow
          text="None of your picks are unavailable to you."
          action="Show what’s available to me"
          onPress={() => onWatchOn('anywhere')}
        />
      ) : watchOn === 'anywhere' ? (
        <EmptyRow
          text={
            <>
              None of your picks are on your Jellyfin server or your streaming services. Choose your services in{' '}
              <Link to="/settings/streaming" style={tw`text-sm text-accent`}>
                Settings
              </Link>
              , or see every pick.
            </>
          }
          action="Show all picks"
          onPress={() => onWatchOn('everything')}
        />
      ) : (
        <T style={tw`text-sm text-white/60`}>No picks yet. Import some ratings, then refresh your feed.</T>
      )}
    </View>
  )
}

function FeedCard({
  item,
  childProfiles,
  fit,
  onOpen,
  onRate,
  onAct,
  onShortlist,
  busy,
  selecting = false,
  selected = false,
  onToggleSelect,
  onLongPressSelect,
}: {
  item: FeedItem
  childProfiles: ChildProfile[]
  // How the film fits the user's request, when it's one of the AI's picks.
  fit?: string
  onOpen: () => void
  onRate: (reaction: Reaction | 'watched') => void
  onAct: (kind: 'snoozed' | 'dismissed') => void
  onShortlist: () => void
  busy: boolean
  selecting?: boolean
  selected?: boolean
  onToggleSelect?: (tmdbId: number) => void
  onLongPressSelect?: (tmdbId: number) => void
}) {
  const capsuleColor = 'rgba(255,255,255,0.7)'
  return (
    <View style={tw`flex-col`}>
      <View
        style={tw.style(
          'relative overflow-hidden rounded-lg',
          selecting && selected && 'border-2 border-accent',
        )}
      >
        <Tap
          onPress={() => (selecting && onToggleSelect ? onToggleSelect(item.tmdb_id) : onOpen())}
          onLongPress={() => onLongPressSelect?.(item.tmdb_id)}
          style={tw`w-full rounded-lg`}
          accessibilityLabel={
            selecting
              ? `${selected ? 'Deselect' : 'Select'} ${item.title}`
              : `${item.title}, ${item.match}% match${item.imdb ? `, IMDb ${item.imdb.rating.toFixed(1)}` : ''}`
          }
        >
          <Poster path={item.poster_path} title={item.title} size="w342" />
          {selecting ? (
            <SelectionCheckboxOverlay selected={selected} />
          ) : (
            <View pointerEvents="none" style={tw`absolute top-2 left-2 flex-row items-center gap-1.5`}>
              <MatchBadge match={item.match} style={tw`shadow-lg`} />
              {item.imdb && <ImdbBadge imdb={item.imdb} style={tw`shadow-lg`} />}
            </View>
          )}
          {!selecting && (
            <View pointerEvents="none" style={tw`absolute top-2 right-2`}>
              <TypeBadge type={item.item_type} />
            </View>
          )}
        </Tap>
        {!selecting && (
          <View
            accessibilityLabel={`Rate or mark ${item.title}`}
            style={tw`absolute bottom-2 left-2 z-10 flex-row items-center gap-0.5 rounded-full border border-white/15 bg-black/60 p-0.5 shadow-xl`}
          >
            <CardAction label="Watched" disabled={busy} onPress={() => onRate('watched')} color={capsuleColor} activeStyle={tw`bg-white/15`}>
              {(color) => <ReactionIcon reaction="watched" size={16} color={color} />}
            </CardAction>
            <CardAction label="Didn’t like" disabled={busy} onPress={() => onRate('disliked')} color={capsuleColor} activeStyle={tw`bg-white/15`}>
              {(color) => <ReactionIcon reaction="disliked" size={16} color={color} />}
            </CardAction>
            <CardAction label="Okay — One-time watch" disabled={busy} onPress={() => onRate('okay')} color={capsuleColor} activeStyle={tw`bg-white/15`}>
              {(color) => <ReactionIcon reaction="okay" size={16} color={color} />}
            </CardAction>
            <CardAction label="Liked — Watch once more" disabled={busy} onPress={() => onRate('liked')} color={capsuleColor} activeStyle={tw`bg-white/15`}>
              {(color) => <ReactionIcon reaction="liked" size={16} color={color} />}
            </CardAction>
            <CardAction label="Loved — Rewatch anytime" disabled={busy} onPress={() => onRate('loved')} color={capsuleColor} activeStyle={tw`bg-white/15`}>
              {(color) => <ReactionIcon reaction="loved" size={16} color={color} />}
            </CardAction>
          </View>
        )}
      </View>
      {!selecting && (
        <View style={tw`mt-1.5 flex-row items-center justify-end`} accessibilityLabel={`Actions for ${item.title}`}>
          <CardAction
            label={item.shortlisted ? 'Remove from shortlist' : 'Add to shortlist'}
            pressed={item.shortlisted}
            disabled={busy}
            onPress={onShortlist}
          >
            {(color) => <BookmarkIcon filled={item.shortlisted} size={16} color={color} />}
          </CardAction>
          {mediaOf(item) === 'movie' && (
            <AssignToChildButton
              compact
              tmdbId={item.tmdb_id}
              title={item.title}
              assigned={item.assigned_children ?? []}
              childProfiles={childProfiles}
            />
          )}
          <CardAction label="Not now (hide for 30 days)" disabled={busy} onPress={() => onAct('snoozed')}>
            {(color) => <Icon d="M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2" size={16} color={color} />}
          </CardAction>
          <CardAction label="Not interested" disabled={busy} onPress={() => onAct('dismissed')}>
            {(color) => <Icon d="M18 6 6 18M6 6l12 12" size={16} color={color} />}
          </CardAction>
        </View>
      )}
      <T accessibilityRole="header" style={tw`mt-1 text-sm leading-snug font-medium`}>
        {item.title}
      </T>
      <T style={tw`text-xs text-white/50`}>{facts(item).join(' · ')}</T>
      <WatchBadges availability={item.availability} />
      <Chips genres={item.genres} moods={item.moods} max={3} style={tw`mt-2`} />
      {fit ? (
        <T numberOfLines={3} style={tw`mt-1.5 text-xs text-accent-strong/80`}>
          {fit}
        </T>
      ) : (
        !!item.reasons[0] && (
          <T numberOfLines={2} style={tw`mt-1.5 text-xs text-white/50`}>
            {item.reasons[0]}
          </T>
        )
      )}
    </View>
  )
}

function CardAction({
  label,
  pressed,
  disabled,
  onPress,
  children,
  color = 'rgba(255,255,255,0.45)',
  activeStyle = tw`bg-white/10`,
}: {
  label: string
  pressed?: boolean
  disabled: boolean
  onPress: () => void
  /** Draws the icon in the colour for the button's state. */
  children: (color: string) => ReactNode
  color?: string
  activeStyle?: StyleProp<ViewStyle>
}) {
  return (
    <Tap
      accessibilityLabel={label}
      accessibilityState={{ selected: pressed, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[tw`size-8 items-center justify-center rounded-full`, pressed && tw`bg-accent/15`, disabled && tw`opacity-40`]}
      activeStyle={pressed ? undefined : activeStyle}
    >
      {({ focused, pressed: down }) =>
        children(pressed ? colors.accentStrong : focused || down ? '#ffffff' : color)
      }
    </Tap>
  )
}

function UndoToast({
  toast,
  onUndo,
  onMore,
  onClose,
}: {
  toast: Toast
  onUndo: () => void
  onMore: () => void
  onClose: () => void
}) {
  const insets = useSafeAreaInsets()
  const frame = (content: ReactNode) => (
    // Fixed to the bottom of the screen, above the page's scroll view; touches around the bar pass through.
    <Modal visible transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View pointerEvents="box-none" style={[tw`flex-1 justify-end px-4`, { paddingBottom: 16 + insets.bottom }]}>
        {content}
      </View>
    </Modal>
  )

  if (toast.type === 'reaction') {
    const label =
      toast.reaction === 'watched'
        ? 'Watched'
        : toast.reaction === 'loved'
          ? 'Rewatch anytime'
          : toast.reaction === 'liked'
            ? 'Watch once more'
            : toast.reaction === 'okay'
              ? 'One-time watch'
              : 'Didn’t like'
    return frame(
      <View
        accessibilityLiveRegion="polite"
        style={tw`w-full max-w-xl flex-col gap-2 self-center rounded-xl border border-accent/30 bg-[#1a1e27] p-3 shadow-2xl sm:p-3.5`}
      >
        <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
          <View style={tw`shrink flex-row items-center gap-2`}>
            <View style={tw`flex-row items-center gap-1`}>
              <ReactionIcon reaction={toast.reaction} size={16} color={colors.accentStrong} />
              <T style={tw`text-sm font-semibold text-accent-strong`}>{label}</T>
            </View>
            <T numberOfLines={1} style={tw`shrink text-sm`}>
              <T style={tw`text-sm font-bold`}>{toast.item.title}</T> · Marked as watched
            </T>
          </View>
          <View style={tw`flex-row items-center gap-1.5`}>
            <Button variant="ghost" style={tw`px-2.5 py-1`} textStyle={tw`text-xs`} onPress={onMore}>
              More tags / note…
            </Button>
            <Button variant="ghost" style={tw`px-2.5 py-1`} textStyle={tw`text-xs`} onPress={onUndo}>
              Undo
            </Button>
          </View>
        </View>
        {toast.reaction !== 'watched' && <QuickTags tmdbId={toast.item.tmdb_id} mediaType={toast.item.media_type} />}
      </View>
    )
  }

  return frame(
    <View
      accessibilityLiveRegion="polite"
      style={tw`w-full max-w-md flex-row items-center gap-3 self-center rounded-xl border border-white/10 bg-[#1a1e27] py-2 pr-2 pl-4 shadow-2xl`}
    >
      <T style={tw`flex-1 text-sm`}>
        {toast.kind === 'snoozed'
          ? `${toast.item.title} is hidden for 30 days.`
          : `${toast.item.title} won’t be suggested again.`}
      </T>
      <Button variant="ghost" style={tw`px-3 py-1.5`} onPress={onUndo}>
        Undo
      </Button>
    </View>
  )
}

function NextStep({
  to,
  action,
  secondaryAction,
  children,
}: {
  to: string
  action: string
  secondaryAction?: { label: string; onPress: () => void }
  children: string
}) {
  const navigate = useNavigate()
  return (
    <View style={tw`mt-6 flex-row flex-wrap items-center justify-between gap-4 rounded-xl border border-accent/30 bg-accent/5 p-4`}>
      <T style={[tw`shrink text-sm`, { maxWidth: 500 }]}>{children}</T>
      <View style={tw`flex-row flex-wrap items-center gap-2`}>
        {secondaryAction && (
          <Button variant="ghost" style={tw`border border-white/15`} onPress={secondaryAction.onPress}>
            {secondaryAction.label}
          </Button>
        )}
        <Button accessibilityRole="link" onPress={() => navigate(to)}>
          {action}
        </Button>
      </View>
    </View>
  )
}

function RatingPromptBanner({
  prompt,
  onRate,
  onDismiss,
  onOpen,
}: {
  prompt: RatingPromptItem
  onRate: (reaction: Reaction) => void
  onDismiss: () => void
  onOpen: () => void
}) {
  const wide = useWindowDimensions().width >= 640
  const rateButton = (reaction: Reaction, label: string, active: StyleProp<ViewStyle>) => (
    <Tap
      onPress={() => onRate(reaction)}
      accessibilityLabel={label}
      style={tw`flex-row items-center gap-1.5 rounded-lg px-2.5 py-1.5`}
      activeStyle={active}
    >
      <ReactionIcon reaction={reaction} size={16} color="rgba(255,255,255,0.75)" />
      {wide && <T style={tw`text-xs font-medium text-white/75`}>{label}</T>}
    </Tap>
  )
  return (
    <View style={tw`relative mt-6 overflow-hidden rounded-2xl border border-accent/30 p-4 shadow-xl sm:p-5`}>
      <Gradient
        id="ratingPromptGrad"
        stops={[
          { offset: '0%', color: colors.accent, opacity: 0.15 },
          { offset: '50%', color: '#1a1e27' },
          { offset: '100%', color: '#12161f' },
        ]}
      />
      <View style={tw`flex-col gap-4 sm:flex-row sm:items-center sm:justify-between`}>
        <View style={tw`min-w-0 shrink flex-row items-center gap-3.5 sm:gap-4`}>
          <Tap
            onPress={onOpen}
            accessibilityLabel={prompt.title}
            style={tw`relative shrink-0 overflow-hidden rounded-xl border border-white/10`}
            activeStyle={tw`border-accent`}
          >
            <Poster path={prompt.poster_path} title={prompt.title} style={tw`h-20 w-14 rounded-none sm:h-24 sm:w-16`} />
          </Tap>
          <View style={tw`min-w-0 shrink`}>
            <View style={tw`flex-row items-center gap-2`}>
              <View style={tw`flex-row items-center gap-1 rounded-full border border-white/10 bg-black/40 px-2 py-0.5`}>
                <JellyfinLogo size={14} rounded={7} />
                <T style={tw`text-[11px] font-medium text-white/80`}>Finished on Jellyfin</T>
              </View>
            </View>
            <T accessibilityRole="header" numberOfLines={1} style={tw`mt-1 text-base font-semibold text-white sm:text-lg`}>
              {prompt.title}{' '}
              {prompt.year ? <T style={tw`text-base font-normal text-white/40 sm:text-lg`}>({prompt.year})</T> : null}
            </T>
            <T style={tw`text-xs text-white/60`}>
              How was it? Rating teaches iWantToWatch your taste for tonight’s recommendations.
            </T>
          </View>
        </View>

        <View style={tw`shrink-0 flex-row items-center gap-2 self-end sm:self-center`}>
          <View style={tw`flex-row items-center gap-1.5 rounded-xl border border-white/10 bg-black/40 p-1`}>
            {rateButton('disliked', 'Didn’t like', tw`bg-rose-500/20`)}
            {rateButton('okay', 'Okay', tw`bg-slate-400/20`)}
            {rateButton('liked', 'Liked', tw`bg-amber-500/20`)}
            {rateButton('loved', 'Loved', tw`bg-emerald-500/20`)}
          </View>
          <Tap
            onPress={onDismiss}
            accessibilityLabel="Dismiss rating prompt"
            style={tw`size-8 items-center justify-center rounded-lg border border-white/10 bg-black/30`}
            activeStyle={tw`bg-white/10`}
          >
            <T style={tw`text-white/40`}>×</T>
          </Tap>
        </View>
      </View>
    </View>
  )
}

function ContinueWatchingShelf({
  items,
  onOpen,
  onHide,
}: {
  items: InProgressItem[]
  onOpen: (tmdbId: number) => void
  onHide?: () => void
}) {
  const { openJellyfin } = usePlatform()
  if (items.length === 0) return null
  return (
    <View style={tw`mt-6`}>
      <View style={tw`mb-3 flex-row items-center justify-between gap-2`}>
        <View style={tw`flex-row items-center gap-2`}>
          <JellyfinLogo size={18} rounded={4} />
          <T accessibilityRole="header" style={tw`text-sm font-semibold text-white/90`}>
            Continue Watching on Jellyfin
          </T>
          <View style={tw`rounded-full bg-white/10 px-2 py-0.5`}>
            <T style={tw`text-[11px] font-medium text-white/60`}>{items.length}</T>
          </View>
        </View>
        {onHide && (
          <Tap
            onPress={onHide}
            accessibilityHint="Hide shelf from Discover (can re-enable in Settings)"
            style={tw`rounded`}
          >
            <T style={tw`text-xs text-white/40`}>Hide shelf</T>
          </Tap>
        )}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tw`gap-3.5 pb-2`}>
        {items.map((item) => {
          const minsLeft = item.runtime
            ? Math.max(1, Math.round(item.runtime * (1 - item.playback_percentage / 100)))
            : null
          const progressLabel =
            minsLeft !== null
              ? minsLeft >= 60
                ? `${Math.floor(minsLeft / 60)}h ${minsLeft % 60}m left`
                : `${minsLeft}m left`
              : `${Math.round(item.playback_percentage)}%`

          return (
            <View
              key={item.tmdb_id}
              style={tw`relative w-36 shrink-0 flex-col rounded-xl border border-white/10 bg-[#161922] p-2 shadow-lg sm:w-40`}
            >
              <View style={[tw`relative w-full overflow-hidden rounded-lg bg-black/40`, { aspectRatio: 2 / 3 }]}>
                <Tap
                  onPress={() => onOpen(item.tmdb_id)}
                  accessibilityLabel={`View details for ${item.title}`}
                  style={tw`h-full w-full rounded-lg`}
                >
                  <Poster path={item.poster_path} title={item.title} style={tw`h-full w-full`} />
                </Tap>
                {/* Match badge on top left */}
                {item.match !== undefined && item.match !== null && (
                  <View pointerEvents="none" style={tw`absolute top-1.5 left-1.5`}>
                    <MatchBadge match={item.match} />
                  </View>
                )}
                {/* Progress pill on top right */}
                <View pointerEvents="none" style={tw`absolute top-1.5 right-1.5`}>
                  <View style={tw`rounded-md border border-emerald-500/30 bg-black/80 px-1.5 py-0.5`}>
                    <T style={tw`text-[10px] font-semibold text-emerald-300`}>{progressLabel}</T>
                  </View>
                </View>
                {/* Progress bar at bottom */}
                <View pointerEvents="none" style={tw`absolute inset-x-0 bottom-0 h-1.5 overflow-hidden bg-black/60`}>
                  <View style={[tw`h-full overflow-hidden`, { width: `${Math.min(100, Math.max(2, item.playback_percentage))}%` }]}>
                    <Gradient
                      id="progressGrad"
                      stops={[
                        { offset: '0%', color: '#10b981' },
                        { offset: '100%', color: colors.accent },
                      ]}
                    />
                  </View>
                </View>
              </View>

              <View style={tw`mt-2 min-w-0 flex-1`}>
                <Tap onPress={() => onOpen(item.tmdb_id)} accessibilityLabel={item.title} style={tw`w-full rounded`}>
                  <T numberOfLines={1} style={tw`text-xs font-semibold text-white/90`}>
                    {item.title}
                  </T>
                </Tap>
                <View style={tw`mt-0.5 flex-row items-center justify-between`}>
                  <View style={tw`flex-row items-center gap-1.5`}>
                    {!!item.year && <T style={tw`text-[11px] text-white/50`}>{item.year}</T>}
                    {!!item.is_rewatch && (
                      <View style={tw`rounded bg-amber-400/15 px-1`}>
                        <T style={tw`text-[9px] font-semibold text-amber-300`}>Rewatch</T>
                      </View>
                    )}
                  </View>
                  <T style={tw`text-[11px] text-white/50`}>{Math.round(item.playback_percentage)}%</T>
                </View>
              </View>

              {!!item.jellyfin_url && (
                <Tap
                  onPress={() => void openJellyfin({ url: item.jellyfin_url ?? null, title: item.title })}
                  accessibilityLabel="Resume in Jellyfin"
                  style={tw`mt-2 flex-row items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 py-1`}
                  activeStyle={tw`bg-white/10`}
                >
                  <Icon d="M5 3 19 12 5 21 5 3Z" size={12} fill="rgba(255,255,255,0.8)" />
                  <T style={tw`text-xs font-medium text-white/80`}>Resume</T>
                </Tap>
              )}
            </View>
          )
        })}
      </ScrollView>
    </View>
  )
}
