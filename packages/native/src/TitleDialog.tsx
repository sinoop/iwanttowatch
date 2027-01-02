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
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native'
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg'
import { ClashPlayground } from './ClashPlayground'
import {
  api,
  errorMessage,
  facts,
  fetchTitleDetail,
  shortlistOverrideKey,
  titleQueryKey,
  type MediaType,
  formatReleaseDate,
  ratingToReaction,
  refreshAfterReaction,
  type TitlePreview,
  useAssignToChild,
  useCapabilities,
  useChildren,
  useDeclutterMarked,
  useMarkForDeclutter,
  useReaction,
  useServerSettings,
  useShortlist,
} from './api'
import { languageName } from './intl'
import PersonDialog from './PersonDialog'
import { usePlatform } from './platform'
import { RatingHeaderDock, ReactionBadge, ReactionIcon, SentimentTagsCard } from './RateDialog'
import { TrashIcon } from './settings/SettingsLayout'
import { JellyfinLogo, JustWatchCredit, ProviderLogo } from './Streaming'
import { TagIcon } from './TagIcon'
import { colors, tw } from './tw'
import { Button, Dialog, ErrorText, Icon, Poster, SegmentedTab, T, Tap, TypeBadge, tmdbImage } from './ui'

export type TitleTab = 'details' | 'tags' | 'cast' | 'series' | 'remakes' | 'family' | 'reception' | 'watch'

export interface OutlierReviewContext {
  items: OutlierTitle[]
  totalCount: number
  index: number
  confirmedIds: ReadonlySet<number>
  onIndexChange: (nextIndex: number) => void
  onMarkConfirmed: (tmdbId: number) => void
}

const EMERALD_200 = '#a7f3d0'
const EMERALD_300 = '#6ee7b7'
const EMERALD_400 = '#34d399'
const AMBER_200 = '#fde68a'
const AMBER_300 = '#fcd34d'
const AMBER_400 = '#fbbf24'
const ROSE_300 = '#fda4af'
const ROSE_400 = '#fb7185'
const SKY_200 = '#bae6fd'
const SKY_300 = '#7dd3fc'
const RED_400 = '#f87171'

const YOUTUBE_PATH =
  'M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.5 12 3.5 12 3.5s-7.5 0-9.4.6A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.6 9.4.6 9.4.6s7.5 0 9.4-.6a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8ZM9.6 15.6V8.4l6.3 3.6-6.3 3.6Z'

const CLOSE_PATH =
  'M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z'
const SPARKLE_PATH =
  'm12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z'
const USER_PLUS_PATH =
  'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M19 8v6M22 11h-6'

/** A film's details: why it was suggested, who made it, and where to watch it. */
export default function TitleDialog({
  tmdbId,
  mediaType = 'movie',
  onClose,
  initialTab = 'details',
  outlierReview,
}: {
  tmdbId: number | null
  mediaType?: MediaType
  onClose: () => void
  initialTab?: TitleTab
  outlierReview?: OutlierReviewContext
}) {
  const { width, height } = useWindowDimensions()
  const wide = width >= 640
  const { openUrl } = usePlatform()
  // Where Back returns to: a film, and the person popup open over it, if any.
  const [history, setHistory] = useState<{ tmdbId: number; mediaType: MediaType; personId: number | null }[]>([])
  const [activeId, setActiveId] = useState<number | null>(tmdbId)
  const [activeMediaType, setActiveMediaType] = useState<MediaType>(mediaType)
  const [prevTmdbId, setPrevTmdbId] = useState<number | null>(tmdbId)
  const [prevMediaType, setPrevMediaType] = useState<MediaType>(mediaType)
  const [searchingTitle, setSearchingTitle] = useState<string | null>(null)
  const [personId, setPersonId] = useState<number | null>(null)
  const queryClient = useQueryClient()

  if (tmdbId !== prevTmdbId || mediaType !== prevMediaType) {
    setPrevTmdbId(tmdbId)
    setPrevMediaType(mediaType)
    setActiveId(tmdbId)
    setActiveMediaType(mediaType)
    setHistory([])
  }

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
    void openUrl(`https://www.themoviedb.org/search?query=${encodeURIComponent(filmName)}`)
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
      onClose()
      return
    }
    setHistory([])
    setPersonId(null)
    outlierReview.onIndexChange(nextIndex)
  }

  // Phones: the full screen less 1rem, like h-[calc(100dvh-1rem)]; wider: min(88dvh, 56rem) by min(90vw, 76rem).
  const dialogHeight = wide ? Math.min(height * 0.88, 896) : height - 24
  return (
    <Dialog
      visible={tmdbId !== null}
      onClose={onClose}
      scroll={false}
      maxWidth={Math.min(width * 0.9, 1216)}
      label={outlierReview ? 'Review Outliers' : 'Film details'}
    >
      <View style={[tw`w-full overflow-hidden`, { height: dialogHeight }]}>
        {outlierReview && currentOutlier && (
          <OutlierStepperBar
            index={outlierReview.index}
            total={outlierReview.items.length}
            totalCount={outlierReview.totalCount}
            isConfirmed={outlierReview.confirmedIds.has(currentOutlier.tmdb_id)}
            wide={wide}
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
            onClose={onClose}
            onSelectFilm={handleSelectFilm}
            onOpenFilm={openFilm}
            onSelectPerson={(pid) => setPersonId(pid)}
            onBack={history.length > 0 ? handleBack : undefined}
            searchingTitle={searchingTitle}
          />
        )}
      </View>
      {/* Inside the film's modal so it opens over it on both platforms. */}
      <PersonDialog
        personId={personId}
        onClose={() => setPersonId(null)}
        onSelectFilm={openFilm}
        onBack={() => setPersonId(null)}
        backLabel={activeId !== null ? queryClient.getQueryData<TitleDetail>(titleQueryKey(activeId, activeMediaType))?.title : undefined}
      />
    </Dialog>
  )
}

/** Request a film in Radarr, and remember the new Radarr status on the film. */
function useRadarrDownload(tmdbId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/titles/{tmdb_id}/radarr', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['title-radarr', tmdbId], data)
      queryClient.setQueryData<TitleDetail>(['title', tmdbId], (current) =>
        current ? { ...current, radarr: data } : current,
      )
    },
  })
}

/** A spinner of about the given size, for the web's small border spinners. */
function MiniSpinner({ size = 14, color }: { size?: number; color: string }) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator size="small" color={color} style={{ transform: [{ scale: size / 20 }] }} />
    </View>
  )
}

/** A placeholder block that fades in and out, like animate-pulse. */
function Pulse({ style }: { style: StyleProp<ViewStyle> }) {
  const opacity = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.5, duration: 1000, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 1000, useNativeDriver: true }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [opacity])
  return <Animated.View style={[style, { opacity }]} />
}

/** A count badge in a section tab, like segmentedBadgeClass({ size: 'xs' }). */
function TabBadge({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <View style={[tw`rounded-full px-1.5 py-0.2`, active ? tw`bg-accent` : tw`bg-white/10`]}>
      <T style={[tw`text-[10px] font-bold leading-none`, active ? tw`text-black` : tw`text-white/60`]}>{children}</T>
    </View>
  )
}

function BackButton({ onPress }: { onPress: () => void }) {
  return (
    <Button
      variant="ghost"
      onPress={onPress}
      style={tw`mb-3 self-start px-2 py-0.5`}
      textStyle={tw`text-xs font-normal text-white/70`}
    >
      ← Back
    </Button>
  )
}

function ShortlistToggle({ shortlisted, onPress, wide }: { shortlisted: boolean; onPress: () => void; wide: boolean }) {
  const label = shortlisted ? 'On your shortlist' : 'Add to shortlist'
  const color = shortlisted ? colors.accentStrong : 'rgba(255,255,255,0.7)'
  return (
    <Tap
      accessibilityLabel={label}
      accessibilityState={{ selected: shortlisted }}
      onPress={onPress}
      style={[
        tw`h-7 flex-row items-center gap-1 rounded-full border px-2`,
        shortlisted ? tw`border-accent/40 bg-accent/15` : tw`border-white/10 bg-white/5`,
      ]}
      activeStyle={shortlisted ? undefined : tw`border-white/20`}
    >
      <BookmarkIcon filled={shortlisted} size={14} color={color} />
      {wide && <T style={[tw`text-xs font-medium`, { color }]}>{shortlisted ? 'Shortlisted' : 'Shortlist'}</T>}
    </Tap>
  )
}

function CloseDialogButton({ onPress }: { onPress: () => void }) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel="Close dialog"
      style={tw`size-7 items-center justify-center rounded-full`}
      activeStyle={tw`bg-white/10`}
    >
      <Icon d={CLOSE_PATH} viewBox="0 0 20 20" size={16} fill="rgba(255,255,255,0.5)" />
    </Tap>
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

function StreamingDock({
  film,
  onNavigateToWhereToWatch,
}: {
  film: TitleDetail
  onNavigateToWhereToWatch: () => void
}) {
  const queryClient = useQueryClient()
  const me = queryClient.getQueryData<Me>(['me'])
  const { openJellyfin, openOffer } = usePlatform()
  const { availability } = film
  const isTv = film.media_type === 'tv'
  const download = useRadarrDownload(film.tmdb_id)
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
    element: ReactNode
  }> = []

  if (availability.on_jellyfin) {
    streamingItems.push({
      id: 'jellyfin',
      name: 'Jellyfin',
      element: film.jellyfin_url ? (
        <Tap
          onPress={() => void openJellyfin({ url: film.jellyfin_url ?? null, title: film.title })}
          accessibilityLabel="Play on Jellyfin"
          style={tw`size-7 items-center justify-center rounded-lg bg-violet-600/20 p-1`}
          activeStyle={tw`bg-violet-600/40`}
        >
          <JellyfinLogo size={20} rounded={6} />
        </Tap>
      ) : (
        <View accessibilityLabel="On Jellyfin" style={tw`size-7 items-center justify-center rounded-lg bg-violet-600/20 p-1`}>
          <JellyfinLogo size={20} rounded={6} />
        </View>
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
          <Tap
            onPress={() => void openOffer({ providerName: offer.name, title: film.title, link: availability.link ?? null })}
            accessibilityLabel={`Stream on ${offer.name}`}
            style={tw`size-7 items-center justify-center overflow-hidden rounded-lg border border-white/10 bg-white/5 shadow-sm`}
          >
            <ProviderLogo path={offer.logo_path} name={offer.name} size={26} rounded={0} />
          </Tap>
        ),
      })
    }
  }

  if (streamingItems.length === 0) {
    if (isTv && sonarrQuery.data?.configured) {
      if (sonarrQuery.data.has_file) {
        return (
          <View style={tw`flex-row items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5`}>
            <T style={tw`text-xs font-medium text-emerald-300`}>✓ Downloaded</T>
          </View>
        )
      }
      if (sonarrQuery.data.monitored || sonarrQuery.data.in_sonarr) {
        return (
          <View style={tw`flex-row items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5`}>
            <T style={tw`text-xs font-medium text-amber-300`}>⏳ In Sonarr</T>
          </View>
        )
      }
      return (
        <Tap
          disabled={sonarrDownload.isPending || me?.is_child || !sonarrQuery.data.tvdb_id}
          onPress={() => sonarrDownload.mutate()}
          style={tw`flex-row items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5`}
          activeStyle={tw`bg-sky-500/25`}
        >
          <DownloadIcon size={14} color={SKY_200} />
          <T style={tw`text-xs font-medium text-sky-200`}>{sonarrDownload.isPending ? 'Requesting…' : 'Sonarr download'}</T>
        </Tap>
      )
    }
    if (!isTv && film.radarr?.configured) {
      if (film.radarr.has_file) {
        return (
          <View style={tw`flex-row items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/15 px-2.5 py-0.5`}>
            <T style={tw`text-xs font-medium text-emerald-300`}>✓ Downloaded</T>
          </View>
        )
      }
      if (film.radarr.monitored) {
        return (
          <View style={tw`flex-row items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5`}>
            <T style={tw`text-xs font-medium text-amber-300`}>⏳ In Radarr</T>
          </View>
        )
      }
      return (
        <Tap
          disabled={download.isPending || me?.is_child}
          onPress={() => download.mutate()}
          style={tw`flex-row items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/15 px-2.5 py-0.5`}
          activeStyle={tw`bg-sky-500/25`}
        >
          <DownloadIcon size={14} color={SKY_200} />
          <T style={tw`text-xs font-medium text-sky-200`}>{download.isPending ? 'Requesting…' : 'Radarr download'}</T>
        </Tap>
      )
    }

    return (
      <View style={tw`flex-row items-center rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5`}>
        <T style={tw`text-xs text-white/40`}>Not streaming</T>
      </View>
    )
  }

  const MAX_VISIBLE = 4
  const hasOverflow = streamingItems.length > MAX_VISIBLE
  const visible = hasOverflow ? streamingItems.slice(0, 3) : streamingItems
  const overflowCount = streamingItems.length - 3

  return (
    <View style={tw`flex-row items-center gap-1.5`} accessibilityLabel="Available streaming services">
      {visible.map((item) => (
        <View key={item.id}>{item.element}</View>
      ))}
      {hasOverflow && (
        <Tap
          onPress={onNavigateToWhereToWatch}
          accessibilityLabel={`+${overflowCount} more services. Click to view all.`}
          style={tw`size-7 items-center justify-center rounded-lg border border-white/10 bg-white/10`}
          activeStyle={tw`bg-white/20`}
        >
          <T style={tw`text-[11px] font-bold leading-4 text-white/80`}>+{overflowCount}</T>
        </Tap>
      )}
    </View>
  )
}

const BACKDROP_BASE = 'https://image.tmdb.org/t/p/w1280'

function HeaderBackdrop({ path }: { path?: string | null }) {
  const [failed, setFailed] = useState(false)
  if (!path || failed) return null
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, tw`overflow-hidden`]}>
      <Image
        source={{ uri: BACKDROP_BASE + path }}
        resizeMode="cover"
        onError={() => setFailed(true)}
        style={[StyleSheet.absoluteFill, { opacity: 0.7 }]}
      />
      <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100" style={StyleSheet.absoluteFill}>
        <Defs>
          <LinearGradient id="backdropH" x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="#11141b" stopOpacity="1" />
            <Stop offset="0.28" stopColor="#11141b" stopOpacity="1" />
            <Stop offset="0.52" stopColor="#11141b" stopOpacity="0.38" />
            <Stop offset="0.72" stopColor="#11141b" stopOpacity="0.48" />
            <Stop offset="0.89" stopColor="#11141b" stopOpacity="0.92" />
            <Stop offset="1" stopColor="#11141b" stopOpacity="1" />
          </LinearGradient>
          <LinearGradient id="backdropV" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor="#11141b" stopOpacity="0.28" />
            <Stop offset="0.55" stopColor="#11141b" stopOpacity="0.12" />
            <Stop offset="1" stopColor="#11141b" stopOpacity="1" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100" height="100" fill="url(#backdropH)" />
        <Rect x="0" y="0" width="100" height="100" fill="url(#backdropV)" />
      </Svg>
    </View>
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
  const wide = useWindowDimensions().width >= 640
  return (
    <View style={tw`min-h-0 flex-1 overflow-hidden`}>
      <View style={tw`shrink-0 border-b border-white/10 bg-dialog p-4 sm:p-5`}>
        {onBack && <BackButton onPress={onBack} />}
        <View style={tw`flex-row items-start justify-between gap-3 sm:gap-4`}>
          <View style={tw`min-w-0 flex-1 flex-row gap-3 sm:gap-4`}>
            <View style={tw`w-16 shrink-0 sm:w-20`}>
              {preview ? (
                <Poster path={preview.poster_path ?? null} title={preview.title} />
              ) : (
                <Pulse style={[tw`w-full rounded-lg bg-white/10`, { aspectRatio: 2 / 3 }]} />
              )}
            </View>
            <View style={tw`min-w-0 flex-1`}>
              {preview ? (
                <>
                  <T numberOfLines={2} style={tw`text-base font-bold leading-tight text-white sm:text-xl`}>
                    {preview.title}
                  </T>
                  {(preview.release_date || preview.year || preview.status) && (
                    <T style={tw`mt-1 text-xs text-white/55 sm:text-sm`}>
                      {[formatReleaseDate(preview.release_date, preview.year), preview.status]
                        .filter(Boolean)
                        .join(' · ')}
                    </T>
                  )}
                  {(preview.match !== null && preview.match !== undefined) || preview.imdb ? (
                    <View style={tw`mt-2.5 flex-row flex-wrap items-center gap-2`}>
                      {preview.match !== null && preview.match !== undefined && <MatchBadge match={preview.match} />}
                      {preview.imdb && <ImdbBadge imdb={preview.imdb} showVotes />}
                    </View>
                  ) : null}
                </>
              ) : (
                <View style={tw`gap-2.5 pt-1`}>
                  <Pulse style={tw`h-5 w-48 rounded bg-white/10`} />
                  <Pulse style={tw`h-3.5 w-28 rounded bg-white/10`} />
                  <Pulse style={tw`h-5 w-24 rounded-full bg-white/10`} />
                </View>
              )}
            </View>
          </View>
          <View style={tw`shrink-0 items-end gap-2`}>
            <View style={tw`flex-row items-center gap-1.5 sm:gap-2`}>
              <ShortlistToggle shortlisted={shortlisted} onPress={onShortlist} wide={wide} />
              <CloseDialogButton onPress={onClose} />
            </View>
            <Pulse style={tw`h-7 w-28 rounded-full bg-white/10`} />
          </View>
        </View>
        <View style={tw`mt-4 flex-row gap-2`}>
          <Pulse style={tw`h-8 w-20 rounded-xl bg-white/10`} />
          <Pulse style={tw`h-8 w-28 rounded-xl bg-white/10`} />
          <Pulse style={tw`h-8 w-28 rounded-xl bg-white/10`} />
        </View>
      </View>

      <ScrollView style={tw`flex-1`} contentContainerStyle={tw`gap-4 p-4 sm:p-5`}>
        <View style={tw`gap-2`}>
          <Pulse style={tw`h-3.5 w-full rounded bg-white/10`} />
          <Pulse style={tw`h-3.5 w-11/12 rounded bg-white/10`} />
          <Pulse style={tw`h-3.5 w-3/4 rounded bg-white/10`} />
        </View>
        <View style={tw`flex-row flex-wrap gap-1.5 pt-1`}>
          <Pulse style={tw`h-6 w-16 rounded-full bg-white/10`} />
          <Pulse style={tw`h-6 w-20 rounded-full bg-white/10`} />
          <Pulse style={tw`h-6 w-14 rounded-full bg-white/10`} />
        </View>
        <Pulse style={tw`h-12 w-full rounded-xl bg-white/5`} />
      </ScrollView>
    </View>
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
  const { width: windowWidth } = useWindowDimensions()
  const wide = windowWidth >= 640
  const extraWide = windowWidth >= 1024
  const { openUrl } = usePlatform()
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
  const bodyRef = useRef<ScrollViewInstance>(null)
  const title = useQuery({
    queryKey: titleKey,
    queryFn: () => fetchTitleDetail(tmdbId, mediaType),
    staleTime: 60_000,
  })
  const capabilities = useCapabilities().data
  const radarrQuery = useQuery({
    queryKey: ['title-radarr', tmdbId],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/titles/{tmdb_id}/radarr', {
        params: { path: { tmdb_id: tmdbId } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: !me?.is_child && capabilities?.radarr !== false && isMovie,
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
    bodyRef.current?.scrollTo({ y: 0, animated: false })
  }
  if (title.error) {
    return (
      <View style={tw`gap-4 p-6`}>
        <ErrorText>{title.error.message}</ErrorText>
        <Button variant="ghost" onPress={onClose} style={tw`self-start`}>
          Close
        </Button>
      </View>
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
  const familyScoreBadge = film.family_watchability
    ? film.family_watchability.score >= 8
      ? { box: tw`border border-emerald-500/40 bg-emerald-500/15`, text: tw`text-emerald-300` }
      : film.family_watchability.score >= 5
        ? { box: tw`border border-amber-500/40 bg-amber-500/15`, text: tw`text-amber-300` }
        : { box: tw`border border-rose-500/40 bg-rose-500/15`, text: tw`text-rose-300` }
    : null
  const hasPeople = film.directors.length > 0 || film.cast.length > 0
  const tagCount = reaction.film?.reaction ? reaction.film.tags.length : 0
  const tabs: { id: TitleTab; label: string; badge?: ReactNode }[] = [
    { id: 'details', label: 'Details' },
    {
      id: 'tags',
      label: 'Tags',
      badge:
        tagCount > 0 ? (
          <TabBadge active={activeTab === 'tags'}>{tagCount}</TabBadge>
        ) : outlierItem ? (
          <View style={tw`rounded-full bg-accent/20 px-1.5 py-0.5`}>
            <T style={tw`text-[10px] font-semibold leading-none text-accent-strong`}>Outlier</T>
          </View>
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
                <TabBadge active={activeTab === 'series'}>{seriesParts.length}</TabBadge>
              ) : series.isPending ? (
                <Pulse style={tw`size-2 shrink-0 rounded-full bg-sky-400`} />
              ) : null,
          },
        ]
      : []),
    ...(hasRelated
      ? [
          {
            id: 'remakes' as const,
            label: 'Remake & Original',
            badge: <TabBadge active={activeTab === 'remakes'}>{originals.length + remakes.length}</TabBadge>,
          },
        ]
      : []),
    {
      id: 'family',
      label: 'Family Watchability',
      badge:
        film.family_watchability && familyScoreBadge ? (
          <View style={[tw`shrink-0 rounded-full px-1.5 py-0.5`, familyScoreBadge.box]}>
            <T style={[tw`text-[10px] font-bold leading-none tabular-nums`, familyScoreBadge.text]}>
              {film.family_watchability.score}/10
            </T>
          </View>
        ) : watchabilityPending ? (
          <Pulse style={tw`size-2 shrink-0 rounded-full bg-accent`} />
        ) : null,
    },
    {
      id: 'reception',
      label: 'What People Say',
      badge: receptionMeta ? (
        <View style={[tw`shrink-0 rounded-full px-1.5 py-0.5`, receptionMeta.box]}>
          <T style={[tw`text-[10px] font-bold leading-none`, receptionMeta.text]}>
            {receptionMeta.pill}
          </T>
        </View>
      ) : receptionPending ? (
        <Pulse style={tw`size-2 shrink-0 rounded-full bg-accent`} />
      ) : null,
    },
    {
      id: 'watch',
      label: 'Where to Watch',
      badge: watchOptionCount > 0 && <TabBadge active={activeTab === 'watch'}>{watchOptionCount}</TabBadge>,
    },
  ]
  const aiButtonColor = hasAllAi ? 'rgba(255,255,255,0.75)' : colors.accentStrong

  const tabList = (
    <View accessibilityRole="tablist" accessibilityLabel="Movie popup sections" style={wide ? tw`gap-1` : tw`flex-row gap-1`}>
      {tabs.map((tab) => {
        const active = activeTab === tab.id
        return (
          <SegmentedTab
            key={tab.id}
            active={active}
            size="sm"
            onPress={() => selectTab(tab.id)}
            accessibilityLabel={tab.label}
            style={tw`justify-between gap-2`}
          >
            <T numberOfLines={1} style={[tw`shrink text-xs font-semibold sm:text-sm`, active ? tw`text-white` : tw`text-white/60`]}>
              {tab.label}
            </T>
            {tab.badge}
          </SegmentedTab>
        )
      })}
    </View>
  )

  const aiButton = anyPopupAiEnabled && (
    <Tap
      onPress={() =>
        aiAnalysis.mutate({
          force: hasAllAi,
          needWhy: whyEnabled && (hasAllAi || !hasExplanation),
          needWatchability: watchabilityEnabled && (hasAllAi || !hasWatchability),
          needReception: receptionEnabled && (hasAllAi || !hasReception),
        })
      }
      disabled={aiAnalysis.isPending}
      style={[
        tw`shrink-0 flex-row items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 sm:mt-3`,
        hasAllAi ? tw`border-white/10 bg-white/4` : tw`border-accent/40 bg-accent/15`,
      ]}
      activeStyle={hasAllAi ? tw`border-white/25 bg-white/8` : tw`bg-accent/25`}
    >
      {aiAnalysis.isPending ? <MiniSpinner size={14} color={aiButtonColor} /> : <SparkleIcon size={14} color={aiButtonColor} />}
      <T numberOfLines={1} style={[tw`text-xs font-semibold`, { color: aiButtonColor }]}>
        {aiAnalysis.isPending
          ? hasAllAi
            ? 'Re-analyzing…'
            : 'Analyzing…'
          : hasAllAi
            ? 'Re-analyze with AI'
            : 'Analyze with AI'}
      </T>
    </Tap>
  )

  const mobileCompactFacts = [
    film.year ?? (film.status && film.status !== 'Released' ? film.status : null),
    film.year && film.status && film.status !== 'Released' ? film.status : null,
    film.certificate,
    film.runtime ? `${Math.floor(film.runtime / 60)}h ${film.runtime % 60}m` : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const mobileScoreMatchColor =
    film.match !== null
      ? film.match >= 80
        ? EMERALD_400
        : film.match >= 60
          ? colors.accent
          : 'rgba(255,255,255,0.7)'
      : 'rgba(255,255,255,0.4)'

  const mobileImdbColor = film.imdb
    ? film.imdb.rating >= 7.5
      ? EMERALD_400
      : film.imdb.rating >= 6.0
        ? colors.accent
        : 'rgba(255,255,255,0.55)'
    : 'rgba(255,255,255,0.55)'

  const formatCompactVotes = (votes: number) =>
    votes >= 1_000_000
      ? `${(votes / 1_000_000).toFixed(1)}M`
      : votes >= 1_000
        ? `${Math.round(votes / 1_000)}k`
        : votes.toLocaleString()

  const hasMobileDetailsChips = Boolean(
    film.moods.length > 0 || film.genres.length > 0 || hasSeries || hasRelated || Boolean(realStory),
  )

  const bodyPanels = (
    <>
      {aiAnalysis.error && <ErrorText>{aiAnalysis.error.message}</ErrorText>}

      {activeTab === 'details' && (
        <View style={tw`gap-3.5`}>
          {/* Mobile-only secondary metadata strip (Option 3: keeps header slim across all tabs) */}
          {!wide && (hasMobileDetailsChips || film.directors.length > 1) && (
            <View style={tw`gap-1.5`}>
              <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
                {film.directors.slice(1).map((p) => (
                  <PersonCreditChip key={p.id} person={p} onSelect={onSelectPerson} compact />
                ))}
                <Chips genres={film.genres} moods={film.moods} />
                {hasSeries && (
                  <Tap
                    onPress={() => selectTab('series')}
                    accessibilityLabel={`View ${seriesName}`}
                    style={tw`max-w-full flex-row items-center gap-1 self-start rounded-full border border-sky-500/35 bg-sky-500/15 px-2.5 py-0.5`}
                    activeStyle={tw`bg-sky-500/25`}
                  >
                    <SeriesIcon size={12} color={SKY_200} />
                    <T numberOfLines={1} style={tw`shrink text-[11px] font-medium text-sky-200`}>
                      {seriesChipLabel}
                    </T>
                  </Tap>
                )}
                {hasRelated && (
                  <Tap
                    onPress={() => selectTab('remakes')}
                    accessibilityLabel={
                      related.data?.suggested_by_ai
                        ? 'Suggested by AI. Show remakes and original'
                        : 'Show remakes and original'
                    }
                    style={tw`max-w-full flex-row items-center gap-1 self-start rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5`}
                    activeStyle={tw`bg-amber-500/25`}
                  >
                    <TagIcon tagId="remake" size={14} color={AMBER_200} />
                    <T numberOfLines={1} style={tw`shrink text-[11px] font-medium text-amber-200`}>
                      {[
                        originals.length > 0 && `Remake of ${originals[0].title}`,
                        remakes.length > 0 && `Remade ${remakes.length}×`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </T>
                    {related.data?.suggested_by_ai && <SparkleIcon size={12} color={AMBER_200} />}
                  </Tap>
                )}
                {realStory && (
                  <Tap
                    onPress={() => setRealStoryOpen((open) => !open)}
                    accessibilityLabel="Real story"
                    accessibilityState={{ expanded: realStoryOpen }}
                    style={tw`max-w-full flex-row items-center gap-1 self-start rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5`}
                    activeStyle={tw`bg-emerald-500/25`}
                  >
                    <TagIcon tagId="real_story" size={14} color={EMERALD_200} />
                    <T style={tw`text-[11px] font-medium text-emerald-200`}>Real story</T>
                    <T style={tw`text-[10px] leading-4 text-emerald-200/70`}>
                      {realStoryOpen ? '▲' : '▼'}
                    </T>
                  </Tap>
                )}
              </View>
              {realStory && realStoryOpen && (
                <View style={tw`rounded-lg border border-emerald-500/25 bg-black/45 px-2.5 py-1.5`}>
                  <T style={tw`text-xs text-white/85`}>{realStory}</T>
                </View>
              )}
            </View>
          )}

          {/* Why & overview cards */}
          <WhySection
            film={film}
            isAnalyzing={whyPending}
            wide={wide}
            onSelectFilm={onSelectFilm}
            searchingTitle={searchingTitle}
          />

          {/* Clash section */}
          <ClashSection film={film} />
        </View>
      )}

      {activeTab === 'tags' && (
        <View style={tw`gap-4`}>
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
            <View style={tw`rounded-xl border border-white/10 bg-white/2 p-4`}>
              <T style={tw`text-center text-xs text-white/60`}>
                Rating removed from taste modeling. Film remains marked as watched in your library.
              </T>
            </View>
          ) : (
            <T style={tw`text-sm text-white/55`}>
              Rate this film with the buttons above to tag what worked for you and what didn’t.
            </T>
          )}
        </View>
      )}

      {activeTab === 'cast' && (
        <CastCrewSection
          directors={film.media_type === 'tv' && film.creators && film.creators.length > 0 ? film.creators : film.directors}
          directorLabel={film.media_type === 'tv' ? 'Created by' : 'Directed by'}
          cast={film.cast}
          onSelect={onSelectPerson}
        />
      )}

      {activeTab === 'series' && hasSeries && (
        <MovieSeriesPanel
          series={series.data}
          fallbackName={film.collection?.name}
          isLoading={series.isPending}
          error={series.error?.message}
          onOpenFilm={onOpenFilm}
        />
      )}

      {activeTab === 'remakes' && hasRelated && (
        <View style={tw`gap-5`}>
          {related.data?.suggested_by_ai && (
            <View style={tw`flex-row items-center gap-1.5`}>
              <SparkleIcon size={14} color={colors.accent} />
              <T style={tw`flex-1 text-xs text-white/55`}>
                Suggested by AI, as Wikidata lists none. Each film was checked on TMDb, but may still be wrong.
              </T>
            </View>
          )}
          {originals.length > 0 && <RelatedRow heading="Remake of" films={originals} onOpenFilm={onOpenFilm} />}
          {remakes.length > 0 && (
            <RelatedRow
              heading={remadeHeading(remakes, film.original_language)}
              films={remakes}
              onOpenFilm={onOpenFilm}
            />
          )}
        </View>
      )}

      {activeTab === 'family' && (
        <FamilyWatchabilityTab
          film={film}
          llmConfigured={watchabilityEnabled}
          isAnalyzing={watchabilityPending}
        />
      )}

      {activeTab === 'reception' && (
        <WhatPeopleSayTab
          film={film}
          llmConfigured={receptionEnabled}
          isAnalyzing={receptionPending}
          wide={wide}
          onAnalyze={() =>
            aiAnalysis.mutate({
              force: false,
              needWhy: false,
              needWatchability: false,
              needReception: receptionEnabled,
            })
          }
        />
      )}

      {activeTab === 'watch' && <WhereToWatch film={film} embedded />}

      {shortlist.error && <ErrorText>{shortlist.error.message}</ErrorText>}
    </>
  )

  if (!wide) {
    return (
      <ScrollView
        ref={bodyRef}
        keyboardShouldPersistTaps="handled"
        stickyHeaderIndices={[1]}
        style={tw`min-h-0 flex-1 bg-dialog`}
      >
        {/* Mobile Header (scrolls away cleanly while tabs stick) */}
        <View style={tw`relative overflow-hidden border-b border-white/10 bg-dialog px-3 py-2.5`}>
          <HeaderBackdrop path={film.backdrop_path} />

          {/* Top Nav Bar: Back on left, utility actions + close on right */}
          <View style={tw`flex-row items-center justify-between gap-2`}>
            {onBack ? (
              <Tap onPress={onBack} style={tw`rounded-lg px-1.5 py-0.5`} activeStyle={tw`bg-white/10`}>
                <T style={tw`text-xs font-medium text-white/70`}>← Back</T>
              </Tap>
            ) : (
              <View />
            )}

            <View style={tw`shrink-0 flex-row items-center gap-1`}>
              <ShortlistToggle
                shortlisted={film.shortlisted}
                onPress={() => shortlist.mutate({ tmdbId, mediaType, save: !film.shortlisted })}
                wide={false}
              />

              <DeclutterMarkButton
                tmdbId={tmdbId}
                title={film.title}
                onServer={film.availability.on_jellyfin || Boolean(film.radarr?.has_file)}
              />

              {!me?.is_child && (children.data?.length ?? 0) > 0 && (
                <AssignToChildButton
                  tmdbId={tmdbId}
                  title={film.title}
                  assigned={film.assigned_children ?? []}
                  childProfiles={children.data ?? []}
                  compact
                />
              )}

              <CloseDialogButton onPress={onClose} />
            </View>
          </View>

          {/* Split-Top Hero: Poster + Identity (left) & Match/IMDb Card (top-right) */}
          <View style={tw`mt-2 flex-row items-stretch gap-2`}>
            <View style={tw`min-w-0 flex-1 flex-row items-center gap-2.5`}>
              <View style={tw`w-[56px] shrink-0`}>
                <Poster path={film.poster_path} title={film.title} />
              </View>
              <View style={tw`min-w-0 flex-1`}>
                <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
                  <T accessibilityRole="header" numberOfLines={2} style={tw`text-[15.5px] font-bold leading-tight text-white`}>
                    {film.title}
                  </T>
                  <TypeBadge type={film.item_type} />
                </View>
                {mobileCompactFacts ? (
                  <T numberOfLines={1} style={tw`mt-0.5 text-[10.5px] text-white/55 tabular-nums`}>
                    {mobileCompactFacts}
                  </T>
                ) : null}
                <View style={tw`mt-1.5 flex-row flex-wrap items-center gap-1`}>
                  <Tap
                    onPress={() => void openUrl(trailer.url)}
                    accessibilityRole="link"
                    accessibilityLabel={
                      trailer.direct
                        ? `Watch ${film.title} trailer on YouTube`
                        : `Search ${film.title} trailer on YouTube`
                    }
                    style={tw`shrink-0 flex-row items-center gap-1 rounded-full border border-red-500/35 bg-red-500/15 px-2 py-0.5`}
                    activeStyle={tw`bg-red-500/25`}
                  >
                    <Icon d={YOUTUBE_PATH} viewBox="0 0 24 24" size={12} fill={RED_400} />
                    <T style={tw`text-[10px] font-semibold text-red-200`}>Trailer</T>
                  </Tap>
                  {film.directors.slice(0, 1).map((p) => (
                    <PersonCreditChip key={p.id} person={p} onSelect={onSelectPerson} compact />
                  ))}
                </View>
              </View>
            </View>

            {(film.match !== null || Boolean(film.imdb)) && (
              <View style={tw`w-[108px] shrink-0 justify-center gap-1.5 rounded-xl border border-white/10 bg-black/40 px-2.5 py-2`}>
                {film.match !== null && (
                  <View>
                    <View style={tw`flex-row items-center justify-between gap-1`}>
                      <T style={tw`text-[8.5px] font-extrabold tracking-wider text-accent uppercase`}>Match</T>
                      <T style={[tw`text-[11px] font-extrabold tabular-nums`, { color: mobileScoreMatchColor }]}>
                        {film.match}%
                      </T>
                    </View>
                    <View style={tw`mt-1 h-1.5 w-full overflow-hidden rounded-full bg-white/10`}>
                      <View
                        style={[
                          tw`h-full rounded-full bg-accent`,
                          { width: `${Math.max(0, Math.min(100, film.match))}%` },
                        ]}
                      />
                    </View>
                  </View>
                )}

                {film.match !== null && film.imdb && <View style={tw`h-px bg-white/10`} />}

                {film.imdb &&
                  (film.imdb.id ? (
                    <Tap
                      onPress={() => void openUrl(`https://www.imdb.com/title/${film.imdb!.id}/`)}
                      accessibilityRole="link"
                      accessibilityLabel={`IMDb rating ${film.imdb.rating.toFixed(1)}`}
                      style={tw`flex-row items-center justify-between gap-1`}
                      activeStyle={tw`opacity-80`}
                    >
                      <View style={tw`rounded bg-[#f5c518] px-1 py-0.5`}>
                        <T style={tw`text-[7.5px] leading-none font-black text-black`}>IMDb</T>
                      </View>
                      <T style={[tw`text-[10px] font-extrabold tabular-nums`, { color: mobileImdbColor }]}>
                        {film.imdb.rating.toFixed(1)}
                      </T>
                      {film.imdb.votes > 0 && (
                        <T style={tw`text-[9px] text-white/45 tabular-nums`}>
                          {formatCompactVotes(film.imdb.votes)}
                        </T>
                      )}
                    </Tap>
                  ) : (
                    <View
                      accessibilityLabel={`IMDb rating ${film.imdb.rating.toFixed(1)}`}
                      style={tw`flex-row items-center justify-between gap-1`}
                    >
                      <View style={tw`rounded bg-[#f5c518] px-1 py-0.5`}>
                        <T style={tw`text-[7.5px] leading-none font-black text-black`}>IMDb</T>
                      </View>
                      <T style={[tw`text-[10px] font-extrabold tabular-nums`, { color: mobileImdbColor }]}>
                        {film.imdb.rating.toFixed(1)}
                      </T>
                      {film.imdb.votes > 0 && (
                        <T style={tw`text-[9px] text-white/45 tabular-nums`}>
                          {formatCompactVotes(film.imdb.votes)}
                        </T>
                      )}
                    </View>
                  ))}
              </View>
            )}
          </View>

          {/* Compact Action Bar: Streaming / Radarr + Rating Dock */}
          <View style={tw`mt-2 flex-row flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2`}>
            <StreamingDock film={film} onNavigateToWhereToWatch={() => selectTab('watch')} />
            <RatingHeaderDock tmdbId={tmdbId} mediaType={mediaType} onChanged={handleOutlierChanged} />
          </View>
        </View>

        {/* Sticky Tabs Bar */}
        <View style={tw`border-b border-white/10 bg-dialog`}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tw`items-center gap-2 p-2`}>
            {tabList}
            {aiButton}
          </ScrollView>
        </View>

        {/* Tab Body */}
        <View style={tw`gap-4 p-3.5`}>{bodyPanels}</View>
      </ScrollView>
    )
  }

  return (
    <View style={tw`min-h-0 flex-1 overflow-hidden`}>
      {/* Sticky Header (wide / tablet / TV) */}
      <View style={tw`relative shrink-0 overflow-hidden border-b border-white/10 bg-dialog p-5 pb-4`}>
        <HeaderBackdrop path={film.backdrop_path} />
        {onBack && <BackButton onPress={onBack} />}

        <View style={tw`flex-row items-start justify-between gap-4`}>
          {/* Left: Poster + English Title + Facts + Badges + Chips/Related */}
          <View style={tw`min-w-0 flex-1 flex-row gap-4`}>
            <View style={tw`w-20 shrink-0`}>
              <Poster path={film.poster_path} title={film.title} />
            </View>
            <View style={tw`min-w-0 flex-1`}>
              <View style={tw`flex-row items-start justify-between gap-2`}>
                <View style={tw`min-w-0 flex-1 flex-row flex-wrap items-center gap-2`}>
                  <T accessibilityRole="header" numberOfLines={2} style={tw`shrink text-xl font-bold leading-tight text-white`}>
                    {film.title}
                  </T>
                  <TypeBadge type={film.item_type} />
                  <Tap
                    onPress={() => void openUrl(trailer.url)}
                    accessibilityRole="link"
                    accessibilityLabel={
                      trailer.direct
                        ? `Watch ${film.title} trailer on YouTube`
                        : `Search ${film.title} trailer on YouTube`
                    }
                    style={tw`shrink-0 flex-row items-center gap-1 rounded-full border border-red-500/35 bg-red-500/15 px-2.5 py-0.5`}
                    activeStyle={tw`bg-red-500/25`}
                  >
                    <Icon d={YOUTUBE_PATH} viewBox="0 0 24 24" size={14} fill={RED_400} />
                    <T style={tw`text-xs font-medium text-red-200`}>Trailer</T>
                  </Tap>
                </View>
              </View>

              <T style={tw`mt-1 text-sm text-white/55`}>{facts(film).join(' · ')}</T>
              {(film.match !== null || film.imdb || film.directors.length > 0) && (
                <View style={tw`mt-2.5 flex-row flex-wrap items-center gap-2`}>
                  {film.match !== null && <MatchBadge match={film.match} />}
                  {film.imdb && <ImdbBadge imdb={film.imdb} showVotes />}
                  {film.directors.map((p) => (
                    <PersonCreditChip key={p.id} person={p} onSelect={onSelectPerson} />
                  ))}
                </View>
              )}

              <Chips genres={film.genres} moods={film.moods} style={tw`mt-2`} />
              {(hasSeries || hasRelated || Boolean(realStory)) && (
                <View style={tw`mt-2 flex-row flex-wrap items-center gap-1.5`}>
                  {hasSeries && (
                    <Tap
                      onPress={() => selectTab('series')}
                      accessibilityLabel={`View ${seriesName}`}
                      style={tw`max-w-full flex-row items-center gap-1 self-start rounded-full border border-sky-500/35 bg-sky-500/15 px-2.5 py-0.5`}
                      activeStyle={tw`bg-sky-500/25`}
                    >
                      <SeriesIcon size={13} color={SKY_200} />
                      <T numberOfLines={1} style={tw`shrink text-xs font-medium text-sky-200`}>
                        {seriesChipLabel}
                      </T>
                    </Tap>
                  )}
                  {hasRelated && (
                    <Tap
                      onPress={() => selectTab('remakes')}
                      accessibilityLabel={
                        related.data?.suggested_by_ai
                          ? 'Suggested by AI. Show remakes and original'
                          : 'Show remakes and original'
                      }
                      style={tw`max-w-full flex-row items-center gap-1 self-start rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5`}
                      activeStyle={tw`bg-amber-500/25`}
                    >
                      <TagIcon tagId="remake" size={14} color={AMBER_200} />
                      <T numberOfLines={1} style={tw`shrink text-xs font-medium text-amber-200`}>
                        {[
                          originals.length > 0 && `Remake of ${originals[0].title}`,
                          remakes.length > 0 && `Remade ${remakes.length}×`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </T>
                      {related.data?.suggested_by_ai && <SparkleIcon size={12} color={AMBER_200} />}
                    </Tap>
                  )}
                  {realStory && (
                    <Tap
                      onPress={() => setRealStoryOpen((open) => !open)}
                      accessibilityLabel="Real story"
                      accessibilityState={{ expanded: realStoryOpen }}
                      style={tw`max-w-full flex-row items-center gap-1 self-start rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5`}
                      activeStyle={tw`bg-emerald-500/25`}
                    >
                      <TagIcon tagId="real_story" size={14} color={EMERALD_200} />
                      <T style={tw`text-xs font-medium text-emerald-200`}>Real story</T>
                      <T style={tw`text-[10px] leading-4 text-emerald-200/70`}>
                        {realStoryOpen ? '▲' : '▼'}
                      </T>
                    </Tap>
                  )}
                </View>
              )}
              {realStory && realStoryOpen && (
                <View style={tw`mt-1.5 max-w-xl self-start rounded-lg border border-emerald-500/25 bg-black/50 px-2.5 py-1.5`}>
                  <T style={tw`text-xs text-white/85`}>{realStory}</T>
                </View>
              )}
            </View>
          </View>

          {/* Desktop/TV Right: Actions, Streaming Dock, Rating Controls */}
          <View style={tw`shrink-0 items-end gap-2.5`}>
            {/* Row 1: Actions Toolbar */}
            <View style={tw`flex-row items-center gap-2`}>
              <ShortlistToggle
                shortlisted={film.shortlisted}
                onPress={() => shortlist.mutate({ tmdbId, mediaType, save: !film.shortlisted })}
                wide
              />

              <DeclutterMarkButton
                tmdbId={tmdbId}
                title={film.title}
                onServer={film.availability.on_jellyfin || Boolean(film.radarr?.has_file)}
              />

              {!me?.is_child && (children.data?.length ?? 0) > 0 && (
                <AssignToChildButton
                  tmdbId={tmdbId}
                  title={film.title}
                  assigned={film.assigned_children ?? []}
                  childProfiles={children.data ?? []}
                  compact
                />
              )}

              <CloseDialogButton onPress={onClose} />
            </View>

            {/* Row 2: Streaming Dock + Rating Controls (merged on wide screens) */}
            <View style={extraWide ? tw`flex-row items-center gap-2.5 pt-0.5` : tw`items-end gap-2.5`}>
              <StreamingDock film={film} onNavigateToWhereToWatch={() => selectTab('watch')} />
              {extraWide && <View style={tw`h-5 w-px bg-white/15`} />}
              <RatingHeaderDock tmdbId={tmdbId} mediaType={mediaType} onChanged={handleOutlierChanged} />
            </View>
          </View>
        </View>
      </View>

      <View style={tw`min-h-0 flex-1 flex-row`}>
        <ScrollView style={tw`w-60 shrink-0 grow-0 border-r border-white/10`} contentContainerStyle={tw`p-3`}>
          {tabList}
          {aiButton}
        </ScrollView>

        <ScrollView ref={bodyRef} style={tw`min-w-0 flex-1`} contentContainerStyle={tw`gap-5 p-5`}>
          {bodyPanels}
        </ScrollView>
      </View>
    </View>
  )
}

type RelatedFilm = RelatedFilms['remakes'][number]

function remadeHeading(remakes: RelatedFilm[], originalLanguage: string): string {
  const languages = new Set(remakes.map((r) => r.original_language).filter((l) => l !== originalLanguage))
  const times = `Remade ${remakes.length} ${remakes.length === 1 ? 'time' : 'times'}`
  if (languages.size === 0) return times
  return `${times}, in ${languages.size} other ${languages.size === 1 ? 'language' : 'languages'}`
}

function SeriesIcon({ size = 14, color = SKY_300 }: { size?: number; color?: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Rect x="3" y="7" width="13" height="14" rx="2" />
      <Path d="M7 7V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" />
    </Svg>
  )
}

const SERIES_TILE_GAP = 14
const SERIES_TILE_MIN_WIDTH = 128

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
  const windowWidth = useWindowDimensions().width
  const [measuredWidth, setMeasuredWidth] = useState(0)
  const containerWidth = measuredWidth > 0 ? measuredWidth : Math.max(0, windowWidth - 48)
  const cols = Math.max(
    2,
    Math.min(4, Math.floor((containerWidth + SERIES_TILE_GAP) / (SERIES_TILE_MIN_WIDTH + SERIES_TILE_GAP))),
  )
  const tileWidth =
    containerWidth > 0 ? Math.floor((containerWidth - SERIES_TILE_GAP * (cols - 1)) / cols) : SERIES_TILE_MIN_WIDTH

  if (error) {
    return <ErrorText>{error}</ErrorText>
  }
  if (isLoading && !series) {
    return (
      <View style={tw`gap-4`}>
        <View style={tw`gap-2 rounded-xl border border-white/10 bg-white/3 p-4`}>
          <Pulse style={tw`h-5 w-48 rounded bg-white/10`} />
          <Pulse style={tw`h-3.5 w-full rounded bg-white/10`} />
        </View>
        <View style={[tw`flex-row flex-wrap`, { gap: SERIES_TILE_GAP }]}>
          {[0, 1, 2, 3].map((i) => (
            <View key={i} style={[{ width: tileWidth }, tw`gap-2`]}>
              <Pulse style={[tw`w-full rounded-xl bg-white/10`, { aspectRatio: 2 / 3 }]} />
              <Pulse style={tw`h-3.5 w-3/4 rounded bg-white/10`} />
              <Pulse style={tw`h-3 w-1/3 rounded bg-white/10`} />
            </View>
          ))}
        </View>
      </View>
    )
  }

  const parts = series?.parts ?? []
  const heading = series?.name || fallbackName || 'Movie Series'
  const watchedCount = parts.filter((p) => Boolean(p.seen)).length
  const progressPct = parts.length > 0 ? Math.round((watchedCount / parts.length) * 100) : 0

  return (
    <View
      style={tw`gap-5`}
      onLayout={(e) => {
        const w = Math.floor(e.nativeEvent.layout.width)
        if (w > 0 && w !== measuredWidth) setMeasuredWidth(w)
      }}
    >
      <View style={tw`rounded-xl border border-white/10 bg-white/3 p-4`}>
        <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
          <View style={tw`min-w-0 flex-1 flex-row items-center gap-2`}>
            <SeriesIcon size={16} color={SKY_300} />
            <T numberOfLines={1} style={tw`shrink text-base font-semibold text-white`}>
              {heading}
            </T>
          </View>
          <View style={tw`flex-row items-center gap-2`}>
            <T style={tw`text-xs text-white/60 tabular-nums`}>
              {parts.length} {parts.length === 1 ? 'film' : 'films'}
            </T>
            {watchedCount > 0 && (
              <View style={tw`rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5`}>
                <T style={tw`text-[11px] font-semibold text-emerald-300 tabular-nums`}>
                  {watchedCount} of {parts.length} watched
                </T>
              </View>
            )}
          </View>
        </View>
        {watchedCount > 0 && (
          <View style={tw`mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10`}>
            <View style={[tw`h-full rounded-full bg-emerald-400`, { width: `${progressPct}%` }]} />
          </View>
        )}
        {series?.overview ? (
          <T style={tw`mt-2.5 text-xs leading-relaxed text-white/65 sm:text-sm`}>{series.overview}</T>
        ) : null}
      </View>

      <View style={[tw`flex-row flex-wrap`, { gap: SERIES_TILE_GAP }]}>
        {parts.map((part, idx) => (
          <SeriesFilmCard
            key={part.tmdb_id}
            part={part}
            order={idx + 1}
            width={tileWidth}
            onOpenFilm={onOpenFilm}
          />
        ))}
      </View>
    </View>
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
  width,
  onOpenFilm,
}: {
  part: SeriesFilm
  order: number
  width: number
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

  const body = (
    <>
      <View
        style={[
          tw`relative overflow-hidden rounded-xl border`,
          part.is_current ? tw`border-2 border-accent` : tw`border-white/10`,
        ]}
      >
        <Poster path={part.poster_path ?? null} title={part.title} />
        <View style={tw`absolute top-1.5 left-1.5 rounded-md bg-black/75 px-1.5 py-0.5`}>
          <T style={tw`text-[10px] font-bold text-white/90 tabular-nums`}>#{order}</T>
        </View>
        <View style={tw`absolute top-1.5 right-1.5 flex-row items-center gap-1`}>
          {part.is_current ? (
            <View style={tw`rounded-md bg-accent px-1.5 py-0.5`}>
              <T style={tw`text-[10px] font-extrabold text-black`}>Current</T>
            </View>
          ) : reaction ? (
            <ReactionBadge
              reaction={reaction}
              label={SERIES_REACTION_LABEL[reaction]}
              size="xs"
              style={tw`bg-black/80`}
            />
          ) : part.seen ? (
            <ReactionBadge
              reaction="watched"
              label="Seen"
              size="xs"
              style={tw`bg-black/80`}
            />
          ) : part.match !== null && part.match !== undefined ? (
            <View style={tw`rounded-md bg-black/75 px-1.5 py-0.5`}>
              <T style={tw`text-[10px] font-bold text-accent tabular-nums`}>{part.match}%</T>
            </View>
          ) : null}
        </View>
        {(watchLabel || part.shortlisted) && (
          <View style={tw`absolute right-1.5 bottom-1.5 left-1.5 flex-row items-center justify-between gap-1`}>
            {watchLabel ? (
              <View style={tw`max-w-[75%] rounded-md bg-black/75 px-1.5 py-0.5`}>
                <T numberOfLines={1} style={tw`text-[10px] font-medium text-white/85`}>
                  {watchLabel}
                </T>
              </View>
            ) : (
              <View />
            )}
            {part.shortlisted && (
              <View style={tw`size-5 items-center justify-center rounded-md bg-black/75`}>
                <BookmarkIcon filled size={12} color={colors.accent} />
              </View>
            )}
          </View>
        )}
      </View>
      <View style={tw`mt-1.5 px-0.5`}>
        <T
          numberOfLines={2}
          style={[
            tw`text-xs leading-snug font-semibold`,
            part.is_current ? tw`text-accent-strong` : tw`text-white/90`,
          ]}
        >
          {part.title}
        </T>
        <T numberOfLines={1} style={tw`mt-0.5 text-[11px] text-white/45 tabular-nums`}>
          {[part.year ?? 'Upcoming', ratingLabel].filter(Boolean).join(' · ')}
        </T>
      </View>
    </>
  )

  if (part.is_current) {
    return (
      <View accessibilityState={{ selected: true }} style={{ width }}>
        {body}
      </View>
    )
  }

  return (
    <Tap
      onPress={() => onOpenFilm(part.tmdb_id)}
      accessibilityLabel={`View ${part.title}`}
      style={[tw`rounded-xl`, { width }]}
      activeStyle={tw`opacity-80`}
    >
      {body}
    </Tap>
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
    <View>
      <T accessibilityRole="header" style={tw`text-sm text-white/45`}>
        {heading}
      </T>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tw`mt-2 gap-3 pb-1`}>
        {films.map((r) => (
          <Tap
            key={r.tmdb_id}
            onPress={() => onOpenFilm(r.tmdb_id)}
            accessibilityLabel={`View ${r.title}`}
            style={tw`w-20 shrink-0 rounded-lg`}
          >
            <Poster path={r.poster_path} title={r.title} />
            <T numberOfLines={2} style={tw`mt-1 text-xs leading-tight text-white/85`}>
              {r.title}
            </T>
            <T style={tw`text-[11px] leading-4 text-white/45`}>
              {[r.year, r.original_language && languageName(r.original_language)].filter(Boolean).join(' · ')}
            </T>
          </Tap>
        ))}
      </ScrollView>
    </View>
  )
}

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
    <Tap
      onPress={() => onSelect?.(person.id)}
      accessibilityLabel={person.name}
      style={
        compact
          ? tw`flex-row items-center gap-1 rounded-full border border-white/10 bg-white/5 py-0.5 pr-2 pl-0.5`
          : tw`flex-row items-center gap-1.5 rounded-full border border-white/10 bg-white/5 py-0.5 pr-2.5 pl-0.5`
      }
      activeStyle={tw`border-accent/40 bg-accent/10`}
    >
      {({ pressed, focused }) => (
        <>
          <View
            style={
              compact
                ? tw`size-4 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-white/10`
                : tw`size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-white/10`
            }
          >
            {person.profile_path && !failed ? (
              <Image
                source={{ uri: tmdbImage(person.profile_path, 'w185') }}
                onError={() => setFailed(true)}
                style={tw`h-full w-full`}
                resizeMode="cover"
              />
            ) : (
              <T style={compact ? tw`text-[7.5px] font-bold leading-3 text-white/70` : tw`text-[9px] font-bold leading-3 text-white/70`}>
                {personInitials(person.name)}
              </T>
            )}
          </View>
          <T
            numberOfLines={1}
            style={[
              compact ? tw`max-w-[115px] text-[10.5px] font-medium text-white/90` : tw`text-xs font-medium text-white/90`,
              (pressed || focused) && tw`text-accent`,
            ]}
          >
            {person.name}
          </T>
        </>
      )}
    </Tap>
  )
}

const CAST_TILE_MIN_WIDTH = 108
const CAST_TILE_GAP = 16

function CastCrewSection({
  directors,
  directorLabel = 'Directed by',
  cast,
  onSelect,
}: {
  directors: TitleDetail['directors']
  directorLabel?: string
  cast: TitleDetail['cast']
  onSelect?: (personId: number) => void
}) {
  const windowWidth = useWindowDimensions().width
  const [measuredWidth, setMeasuredWidth] = useState(0)
  const [zoomedPerson, setZoomedPerson] = useState<TitleDetail['directors'][number] | null>(null)
  const containerWidth = measuredWidth > 0 ? measuredWidth : Math.max(0, windowWidth - 48)
  const cols = Math.max(2, Math.floor((containerWidth + CAST_TILE_GAP) / (CAST_TILE_MIN_WIDTH + CAST_TILE_GAP)))
  const tileWidth =
    containerWidth > 0 ? Math.floor((containerWidth - CAST_TILE_GAP * (cols - 1)) / cols) : CAST_TILE_MIN_WIDTH
  const avatarSize = windowWidth >= 640 ? 96 : 80

  return (
    <View
      style={tw`gap-6`}
      onLayout={(e) => {
        const w = Math.floor(e.nativeEvent.layout.width)
        if (w > 0 && w !== measuredWidth) setMeasuredWidth(w)
      }}
    >
      {(
        [
          [directorLabel, directors],
          ['Starring', cast],
        ] as const
      ).map(
        ([label, people]) =>
          people.length > 0 && (
            <View key={label} style={tw`gap-3`}>
              <T style={tw`text-xs font-semibold tracking-wide text-white/45 uppercase`}>{label}</T>
              <View style={[tw`flex-row flex-wrap`, { gap: CAST_TILE_GAP }]}>
                {people.map((p) => (
                  <PersonCreditTile
                    key={p.id}
                    person={p}
                    width={tileWidth}
                    avatarSize={avatarSize}
                    onSelect={onSelect}
                    onZoom={setZoomedPerson}
                  />
                ))}
              </View>
            </View>
          ),
      )}
      {zoomedPerson?.profile_path && (
        <PersonPhotoLightbox
          person={zoomedPerson}
          onClose={() => setZoomedPerson(null)}
          onOpenProfile={
            onSelect
              ? () => {
                  const id = zoomedPerson.id
                  setZoomedPerson(null)
                  onSelect(id)
                }
              : undefined
          }
        />
      )}
    </View>
  )
}

function PersonCreditTile({
  person,
  width,
  avatarSize,
  onSelect,
  onZoom,
}: {
  person: TitleDetail['directors'][number]
  width: number
  avatarSize: number
  onSelect?: (personId: number) => void
  onZoom?: (person: TitleDetail['directors'][number]) => void
}) {
  const [failed, setFailed] = useState(false)
  const hasPhoto = Boolean(person.profile_path && !failed)
  const canZoom = hasPhoto && Boolean(onZoom)

  if (!canZoom) {
    return (
      <Tap
        onPress={() => onSelect?.(person.id)}
        accessibilityLabel={person.name}
        style={[tw`items-center gap-2.5 rounded-xl p-2`, { width }]}
        activeStyle={tw`bg-white/5`}
      >
        {({ pressed, focused }) => (
          <>
            <View
              style={[
                tw`shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-white/10 bg-white/10`,
                { width: avatarSize, height: avatarSize },
                (pressed || focused) && tw`border-accent/60`,
              ]}
            >
              {hasPhoto ? (
                <Image
                  source={{ uri: tmdbImage(person.profile_path!, 'w185') }}
                  onError={() => setFailed(true)}
                  style={tw`h-full w-full`}
                  resizeMode="cover"
                />
              ) : (
                <T style={tw`text-lg font-bold text-white/70`}>{personInitials(person.name)}</T>
              )}
            </View>
            <T
              numberOfLines={2}
              style={[
                tw`text-center text-xs font-medium leading-snug text-white/90`,
                (pressed || focused) && tw`text-accent`,
              ]}
            >
              {person.name}
            </T>
          </>
        )}
      </Tap>
    )
  }

  return (
    <View style={[tw`items-center gap-2.5 rounded-xl p-2`, { width }]}>
      <Tap
        onPress={() => onZoom?.(person)}
        accessibilityLabel={`Enlarge photo of ${person.name}`}
        style={[tw`shrink-0 overflow-hidden rounded-full`, { width: avatarSize, height: avatarSize }]}
      >
        {({ pressed, focused }) => (
          <View
            style={[
              tw`h-full w-full overflow-hidden rounded-full border-2 border-white/10 bg-white/10`,
              (pressed || focused) && tw`border-accent/60`,
            ]}
          >
            <Image
              source={{ uri: tmdbImage(person.profile_path!, 'w185') }}
              onError={() => setFailed(true)}
              style={tw`h-full w-full`}
              resizeMode="cover"
            />
          </View>
        )}
      </Tap>
      <Tap onPress={() => onSelect?.(person.id)} accessibilityLabel={person.name} style={tw`rounded px-1`}>
        {({ pressed, focused }) => (
          <T
            numberOfLines={2}
            style={[
              tw`text-center text-xs font-medium leading-snug text-white/90`,
              (pressed || focused) && tw`text-accent`,
            ]}
          >
            {person.name}
          </T>
        )}
      </Tap>
    </View>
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
  const { width, height } = useWindowDimensions()
  const maxWidth = Math.min(420, Math.max(220, width - 64))
  const maxHeight = Math.min(560, Math.max(260, height - 180))

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={tw`flex-1 items-center justify-center bg-black/85 p-6`}>
        <Tap
          onPress={onClose}
          accessibilityLabel="Close photo backdrop"
          style={tw`absolute inset-0`}
        />
        <View style={tw`items-center gap-4`}>
          <View style={tw`relative`}>
            <Image
              source={{ uri: tmdbImage(person.profile_path!, 'h632') }}
              accessibilityLabel={person.name}
              style={[
                tw`rounded-2xl border border-white/15 bg-white/5`,
                { width: maxWidth, height: maxHeight },
              ]}
              resizeMode="contain"
            />
            <Tap
              onPress={onClose}
              accessibilityLabel="Close photo"
              style={tw`absolute -top-3 -right-3 size-9 items-center justify-center rounded-full border border-white/15 bg-black/80`}
              activeStyle={tw`bg-white/15`}
            >
              <Icon
                viewBox="0 0 20 20"
                size={20}
                fill="rgba(255,255,255,0.85)"
                d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"
              />
            </Tap>
          </View>
          <View style={tw`items-center gap-2`}>
            <T style={tw`text-base font-semibold text-white`}>{person.name}</T>
            {onOpenProfile && (
              <Tap
                onPress={onOpenProfile}
                accessibilityLabel={`View profile for ${person.name}`}
                style={tw`rounded-full border border-white/15 bg-white/10 px-4 py-1.5`}
                activeStyle={tw`border-accent/50 bg-accent/15`}
              >
                {({ pressed, focused }) => (
                  <T style={[tw`text-xs font-medium text-white/90`, (pressed || focused) && tw`text-accent`]}>
                    View profile
                  </T>
                )}
              </Tap>
            )}
          </View>
        </View>
      </View>
    </Modal>
  )
}

function SparkleIcon({ size = 16, color = colors.ink }: { size?: number; color?: string }) {
  return <Icon d={SPARKLE_PATH} size={size} color={color} />
}

/** A list item with a disc marker in a 1.25rem gutter, like list-disc pl-5. */
function Bullet({ children, textStyle }: { children: ReactNode; textStyle: StyleProp<TextStyle> }) {
  return (
    <View style={tw`flex-row`}>
      <T style={[textStyle, tw`w-5 text-center`]}>•</T>
      <View style={tw`min-w-0 flex-1`}>
        {typeof children === 'string' ? <T style={textStyle}>{children}</T> : children}
      </View>
    </View>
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
  wide,
  onSelectFilm,
  searchingTitle,
}: {
  film: TitleDetail
  isAnalyzing: boolean
  wide: boolean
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
  const hasValues = themes.values.length > 0
  const hasOtherFilms = themes.otherFilms.length > 0
  const hasFooterMeta = hasValues || hasOtherFilms
  const hasExtraThemes = themes.extraItems.length > 0 || Boolean(themes.rawNote)

  if (!hasHero && !hasFitCards && reasonsToShow.length === 0 && !hasFooterMeta && !hasExtraThemes) {
    return null
  }

  return (
    <View style={tw`gap-3.5`}>
      {/* Hero Overview Card */}
      {hasHero && (
        <View style={tw`rounded-xl border border-white/10 bg-white/3 p-3.5 sm:p-4`}>
          <View style={tw`flex-row flex-wrap items-center gap-2`}>
            <View style={tw`rounded-full border border-white/15 bg-white/8 px-2.5 py-0.5`}>
              <T style={tw`text-xs font-semibold leading-4 text-white/90`}>
                {hasAiNote || showLoading || film.reasons.length > 0 ? 'How it fits you' : 'Overview'}
              </T>
            </View>
            {Boolean(film.tagline) && (
              <T style={tw`text-xs italic text-white/50`}>“{film.tagline}”</T>
            )}
            {hasAiNote && (
              <View style={tw`ml-auto rounded-full bg-accent/10 px-2 py-0.5`}>
                <T style={tw`text-[11px] font-medium leading-4 text-accent-strong`}>AI-written</T>
              </View>
            )}
          </View>

          {showLoading && (
            <View style={tw`mt-2.5 flex-row items-center gap-2.5`}>
              <MiniSpinner size={14} color={colors.accent} />
              <T style={tw`flex-1 text-xs text-white/60`}>Analyzing taste fit, themes, and family watchability…</T>
            </View>
          )}

          {Boolean(film.overview) && (
            <T style={tw`mt-2.5 text-sm leading-relaxed text-white/85`}>{film.overview}</T>
          )}

          {Boolean(fit.prose) && (
            <View style={film.overview ? tw`mt-3 border-t border-white/5 pt-2.5` : tw`mt-2.5`}>
              <T style={tw`text-sm leading-relaxed text-white/75`}>{fit.prose}</T>
            </View>
          )}

          {themes.chips.length > 0 && (
            <View style={tw`mt-2.5`}>
              <ThemeFeatureChips chips={themes.chips} />
            </View>
          )}
        </View>
      )}

      {/* Strengths & Watch-Outs (mirrors What People Say) */}
      {hasFitCards && (
        <View style={wide ? tw`flex-row gap-3` : tw`gap-3`}>
          {fit.strengths.length > 0 && (
            <View style={[tw`rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5`, wide && tw`flex-1`]}>
              <T style={tw`text-xs font-semibold tracking-wider text-emerald-300 uppercase`}>
                Strengths for You
              </T>
              <View style={tw`mt-2 gap-2`}>
                {fit.strengths.map((item, idx) => (
                  <View key={idx} style={tw`flex-row items-start gap-2`}>
                    <View
                      accessibilityLabel="Strength"
                      style={tw`mt-0.5 size-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20`}
                    >
                      <T style={tw`text-[11px] font-bold leading-none text-emerald-300`}>+</T>
                    </View>
                    <T style={tw`flex-1 text-sm leading-relaxed text-white/80`}>{item}</T>
                  </View>
                ))}
              </View>
            </View>
          )}

          {fit.watchOuts.length > 0 && (
            <View style={[tw`rounded-xl border border-amber-500/20 bg-amber-500/5 p-3.5`, wide && tw`flex-1`]}>
              <T style={tw`text-xs font-semibold tracking-wider text-amber-300 uppercase`}>
                Watch-Outs
              </T>
              <View style={tw`mt-2 gap-2`}>
                {fit.watchOuts.map((item, idx) => (
                  <View key={idx} style={tw`flex-row items-start gap-2`}>
                    <View
                      accessibilityLabel="Drawback"
                      style={tw`mt-0.5 size-4 shrink-0 items-center justify-center rounded-full bg-amber-500/20`}
                    >
                      <T style={tw`text-[11px] font-bold leading-none text-amber-300`}>−</T>
                    </View>
                    <T style={tw`flex-1 text-sm leading-relaxed text-white/80`}>{item}</T>
                  </View>
                ))}
              </View>
            </View>
          )}
        </View>
      )}

      {/* Non-AI algorithmic reasons */}
      {reasonsToShow.length > 0 && (
        <View style={tw`rounded-xl border border-white/10 bg-white/2 px-4 py-3`}>
          <T style={tw`text-[11px] font-semibold tracking-wider text-white/50 uppercase`}>
            Why it matched
          </T>
          <View style={tw`mt-1.5 gap-1`}>
            {reasonsToShow.map((r) => (
              <Bullet key={r} textStyle={tw`text-sm leading-relaxed text-white/75`}>
                {r}
              </Bullet>
            ))}
          </View>
        </View>
      )}

      {/* Split Footer Cards: Values & Other Famous Films */}
      {hasFooterMeta && (
        <View style={wide ? tw`flex-row gap-3` : tw`gap-3`}>
          {hasValues && (
            <View style={[tw`rounded-xl border border-white/10 bg-white/2 px-4 py-3`, wide && tw`flex-1`]}>
              <T style={tw`text-[11px] font-semibold tracking-wider text-white/50 uppercase`}>
                Values
              </T>
              <View style={tw`mt-2 flex-row flex-wrap gap-1.5`}>
                {themes.values.map((val) => (
                  <View key={val} style={tw`rounded-md border border-white/10 bg-white/4 px-2 py-0.5`}>
                    <T style={tw`text-xs text-white/80`}>{val}</T>
                  </View>
                ))}
              </View>
            </View>
          )}

          {hasOtherFilms && (
            <View style={[tw`rounded-xl border border-white/10 bg-white/2 px-4 py-3`, wide && tw`flex-1`]}>
              <T style={tw`text-[11px] font-semibold tracking-wider text-white/50 uppercase`}>
                Other Famous Films
              </T>
              <View style={tw`mt-2 flex-row flex-wrap gap-1.5`}>
                {themes.otherFilms.map((title) => {
                  const isSearching = searchingTitle === title
                  return onSelectFilm ? (
                    <Tap
                      key={title}
                      onPress={() => onSelectFilm(title)}
                      disabled={Boolean(searchingTitle)}
                      accessibilityLabel={`View ${title}`}
                      style={tw`flex-row items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/8 px-2 py-0.5`}
                      activeStyle={tw`bg-amber-500/20`}
                    >
                      <T style={tw`text-xs text-amber-200`}>{title}</T>
                      <T style={tw`text-[10px] text-amber-200/80`}>{isSearching ? '…' : '↗'}</T>
                    </Tap>
                  ) : (
                    <View key={title} style={tw`rounded-md border border-white/10 bg-white/4 px-2 py-0.5`}>
                      <T style={tw`text-xs text-white/80`}>{title}</T>
                    </View>
                  )
                })}
              </View>
            </View>
          )}
        </View>
      )}

      {/* Any extra theme lines or unformatted themes note */}
      {hasExtraThemes && (
        <View style={tw`rounded-xl border border-white/10 bg-white/2 px-4 py-3`}>
          {themes.rawNote ? (
            <T style={tw`text-sm leading-relaxed text-white/75`}>{themes.rawNote}</T>
          ) : (
            <View style={tw`gap-1.5`}>
              {themes.extraItems.map((item) => (
                <Bullet key={item.key} textStyle={tw`text-sm leading-relaxed text-white/75`}>
                  {item.label ? (
                    <T style={tw`text-sm leading-relaxed text-white/75`}>
                      <T style={tw`text-sm font-medium leading-relaxed text-white/90`}>{item.label}</T> {item.value}
                    </T>
                  ) : (
                    item.value
                  )}
                </Bullet>
              ))}
            </View>
          )}
        </View>
      )}
    </View>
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
    (film.seen?.reaction as Reaction | undefined) || (userRating != null ? ratingToReaction(userRating) : undefined)
  const isDivergent =
    userRating !== null &&
    userRating !== undefined &&
    audienceRating !== null &&
    audienceRating !== undefined &&
    Math.abs(userRating - audienceRating) >= 1.5

  const hasHypotheses = (film.clash_hypotheses?.length ?? 0) > 0
  if (!film.clash && !hasHypotheses && (!isDivergent || !llmConfigured)) return null

  return (
    <View style={tw`rounded-xl border border-accent/25 bg-accent/5 p-3.5`}>
      <View style={tw`mb-2 flex-row flex-wrap items-center justify-between gap-2`}>
        <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
          <T accessibilityRole="header" style={tw`text-sm font-medium text-accent-strong`}>
            ⚡ Conflicting opinion
          </T>
          {audienceRating !== null && audienceRating !== undefined && (reactionValue || userRating != null) && (
            <View style={tw`flex-row items-center gap-1.5`}>
              <T style={tw`text-xs font-normal text-white/60`}>(You:</T>
              {reactionValue && <ReactionBadge reaction={reactionValue} size="xs" />}
              <T style={tw`text-xs font-normal text-white/60`}>vs Audience: {audienceRating.toFixed(1)})</T>
            </View>
          )}
        </View>
      </View>

      <ClashPlayground
        tmdbId={film.tmdb_id}
        clash={film.clash}
        hypotheses={film.clash_hypotheses}
        llmConfigured={llmConfigured}
      />
    </View>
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
    <View>
      <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
        {chips.map((chip) => {
          const isOpen = expanded === chip.kind
          const realStory = chip.kind === 'real_story'
          const color = realStory ? EMERALD_200 : AMBER_200
          return (
            <Tap
              key={chip.kind}
              onPress={() => setExpanded(isOpen ? null : chip.kind)}
              accessibilityState={{ expanded: isOpen }}
              style={[
                tw`flex-row items-center gap-1 rounded-full border px-2.5 py-0.5`,
                realStory ? tw`border-emerald-500/35 bg-emerald-500/15` : tw`border-amber-500/35 bg-amber-500/15`,
              ]}
              activeStyle={realStory ? tw`bg-emerald-500/25` : tw`bg-amber-500/25`}
            >
              <TagIcon tagId={chip.kind} size={14} color={color} />
              <T style={[tw`text-xs font-medium`, { color }]}>{chip.label}</T>
              <T style={[tw`text-[10px] leading-4 opacity-70`, { color }]}>{isOpen ? '▲' : '▼'}</T>
            </Tap>
          )
        })}
      </View>
      {active && (
        <View style={tw`mt-1.5 rounded-lg border border-white/10 bg-white/3 px-2.5 py-1.5`}>
          <T style={tw`text-xs text-white/75`}>{active.detail}</T>
        </View>
      )}
    </View>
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
  { label: string; badge: StyleProp<ViewStyle>; badgeText: StyleProp<TextStyle>; fill: StyleProp<ViewStyle>; bars: number }
> = {
  none: {
    label: 'None',
    badge: tw`border-emerald-500/30 bg-emerald-500/15`,
    badgeText: tw`text-emerald-300`,
    fill: tw`bg-emerald-400`,
    bars: 0,
  },
  mild: {
    label: 'Mild',
    badge: tw`border-sky-500/30 bg-sky-500/15`,
    badgeText: tw`text-sky-300`,
    fill: tw`bg-sky-400`,
    bars: 1,
  },
  moderate: {
    label: 'Moderate',
    badge: tw`border-amber-500/30 bg-amber-500/15`,
    badgeText: tw`text-amber-300`,
    fill: tw`bg-amber-400`,
    bars: 2,
  },
  severe: {
    label: 'Severe',
    badge: tw`border-rose-500/30 bg-rose-500/15`,
    badgeText: tw`text-rose-300`,
    fill: tw`bg-rose-400`,
    bars: 3,
  },
  unknown: {
    label: 'Not specified',
    badge: tw`border-white/15 bg-white/5`,
    badgeText: tw`text-white/55`,
    fill: tw`bg-white/25`,
    bars: 0,
  },
}

const ADVISORY_ICON_PATHS: Record<AdvisoryKey, string[]> = {
  sex_nudity: [
    'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
  ],
  violence_gore: ['M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z'],
  profanity: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', 'M9 10h6'],
  substances: ['M8 22h8', 'M12 11v11', 'm19 3-7 8-7-8Z'],
  frightening: ['m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z', 'M12 9v4', 'M12 17h.01'],
}

function AdvisoryCategoryIcon({ category, size = 16, color }: { category: AdvisoryKey; size?: number; color: string }) {
  return <Icon d={ADVISORY_ICON_PATHS[category]} size={size} color={color} strokeWidth={1.8} />
}

/** A ring of 0–100 around a centred label, like the web's conic SVG discs. */
function RingArc({ size, percent, color }: { size: number; percent: number; color: string }) {
  const circumference = 2 * Math.PI * 14.5
  return (
    <Svg width={size} height={size} viewBox="0 0 36 36" style={tw`absolute`}>
      <G transform="rotate(-90 18 18)">
        <Circle cx="18" cy="18" r="14.5" fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth={3} />
        {percent > 0 && (
          <Circle
            cx="18"
            cy="18"
            r="14.5"
            fill="none"
            stroke={color}
            strokeWidth={3}
            strokeLinecap="round"
            strokeDasharray={`${(percent / 100) * circumference} ${circumference}`}
          />
        )}
      </G>
    </Svg>
  )
}

function WatchabilityScoreRing({ score }: { score: number }) {
  const clamped = Math.max(1, Math.min(10, score))
  const arcColor = clamped >= 8 ? EMERALD_400 : clamped >= 5 ? AMBER_400 : ROSE_400
  return (
    <View
      accessibilityLabel={`Family watchability score ${clamped} out of 10`}
      style={tw`size-16 shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/60`}
    >
      <RingArc size={62} percent={clamped * 10} color={arcColor} />
      <T style={tw`text-base font-bold leading-none text-white tabular-nums`}>
        {clamped}
        <T style={tw`text-[10px] font-medium leading-none text-white/55`}> /10</T>
      </T>
    </View>
  )
}

function watchabilityTier(score: number): { label: string; color: string } {
  if (score >= 8) return { label: 'Family-Friendly', color: EMERALD_300 }
  if (score >= 5) return { label: 'Teen / Parental Guidance', color: AMBER_300 }
  return { label: 'Mature / Adults Only', color: ROSE_300 }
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
      <View style={tw`gap-4`}>
        {film.certificate && (
          <View style={tw`flex-row items-center justify-between rounded-xl border border-white/10 bg-white/2 px-4 py-3`}>
            <T style={tw`text-sm text-white/60`}>Regional age certificate</T>
            <View style={tw`rounded-md border border-white/15 bg-white/8 px-2.5 py-0.5`}>
              <T style={tw`text-xs font-semibold text-white`}>{film.certificate}</T>
            </View>
          </View>
        )}

        <View style={tw`rounded-xl border border-white/10 bg-white/2 p-5`}>
          {isAnalyzing ? (
            <View style={tw`gap-4`}>
              <View style={tw`flex-row items-center gap-3`}>
                <MiniSpinner size={20} color={colors.accent} />
                <View style={tw`flex-1`}>
                  <T accessibilityRole="header" style={tw`text-sm font-semibold text-white`}>
                    Analyzing family watchability…
                  </T>
                  <T style={tw`text-xs text-white/55`}>
                    Checking sex scenes, nudity level, blood &amp; gore, profanity, substances, and intensity.
                  </T>
                </View>
              </View>
              <View style={tw`gap-2.5`}>
                {ADVISORY_CATEGORIES.map((cat) => (
                  <Pulse key={cat.key} style={tw`h-12 rounded-lg bg-white/4`} />
                ))}
              </View>
            </View>
          ) : (
            <View style={tw`gap-3`}>
              <View style={tw`flex-row items-start gap-3`}>
                <View style={tw`size-9 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10`}>
                  <Icon d={['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'm9 12 2 2 4-4']} size={20} color={colors.accentStrong} strokeWidth={1.8} />
                </View>
                <View style={tw`flex-1`}>
                  <T accessibilityRole="header" style={tw`text-sm font-semibold text-white`}>
                    Family Watchability Score
                  </T>
                  <T style={tw`mt-1 text-sm leading-relaxed text-white/65`}>
                    Click <T style={tw`text-sm font-medium leading-relaxed text-white`}>Analyze with AI</T> above to
                    populate the Family Watchability Score (1–10) along with severity ratings for sex scenes, nudity
                    level, blood &amp; gore, profanity, substances, and frightening scenes.
                  </T>
                </View>
              </View>

              {!llmConfigured && (
                <View style={tw`rounded-lg border border-white/10 bg-black/25 px-3 py-2`}>
                  <T style={tw`text-xs text-white/55`}>
                    Connect an AI provider (Ollama, Gemini, OpenAI, or Claude) in Settings to run AI analysis.
                  </T>
                </View>
              )}
            </View>
          )}
        </View>
      </View>
    )
  }

  const tier = watchabilityTier(fw.score)

  return (
    <View style={tw`gap-4`}>
      {/* Hero Score Card */}
      <View style={tw`rounded-xl border border-white/10 bg-white/3 p-4`}>
        <View style={tw`flex-row items-start gap-4`}>
          <WatchabilityScoreRing score={fw.score} />
          <View style={tw`min-w-0 flex-1`}>
            <View style={tw`flex-row flex-wrap items-center gap-2`}>
              <T accessibilityRole="header" style={[tw`text-sm font-bold`, { color: tier.color }]}>
                {tier.label}
              </T>
              {fw.recommended_age && (
                <View style={tw`rounded-full border border-white/15 bg-white/8 px-2 py-0.5`}>
                  <T style={tw`text-[11px] font-semibold leading-4 text-white/85`}>{fw.recommended_age}</T>
                </View>
              )}
              {film.certificate && (
                <View style={tw`rounded-full border border-white/10 bg-white/5 px-2 py-0.5`}>
                  <T style={tw`text-[11px] leading-4 text-white/60`}>Cert: {film.certificate}</T>
                </View>
              )}
              <View style={tw`ml-auto rounded-full bg-accent/10 px-2 py-0.5`}>
                <T style={tw`text-[11px] font-medium leading-4 text-accent-strong`}>AI-analyzed</T>
              </View>
            </View>
            <T style={tw`mt-2 text-sm leading-relaxed text-white/80`}>{fw.summary}</T>
          </View>
        </View>
      </View>

      {/* Content Advisory Breakdown */}
      <View style={tw`overflow-hidden rounded-xl border border-white/10 bg-white/2`}>
        {ADVISORY_CATEGORIES.map(({ key, label, subtitle }, index) => {
          const item = fw[key]
          const meta = LEVEL_META[item.level] ?? LEVEL_META.unknown
          return (
            <View key={key} style={[tw`p-3.5 sm:px-4`, index > 0 && tw`border-t border-white/8`]}>
              <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
                <View style={tw`shrink flex-row items-center gap-2.5`}>
                  <View style={tw`size-7 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/4`}>
                    <AdvisoryCategoryIcon category={key} size={14} color="rgba(255,255,255,0.75)" />
                  </View>
                  <View style={tw`shrink`}>
                    <T style={tw`text-sm font-medium text-white/90`}>{label}</T>
                    {!item.note && <T style={tw`text-[11px] leading-4 text-white/45`}>{subtitle}</T>}
                  </View>
                </View>

                <View style={tw`flex-row items-center gap-2`}>
                  {item.level !== 'unknown' && (
                    <View style={tw`flex-row items-center gap-1`} importantForAccessibility="no-hide-descendants">
                      {[1, 2, 3].map((step) => (
                        <View key={step} style={[tw`h-1.5 w-3.5 rounded-full`, step <= meta.bars ? meta.fill : tw`bg-white/12`]} />
                      ))}
                    </View>
                  )}
                  <View style={[tw`rounded-full border px-2.5 py-0.5`, meta.badge]}>
                    <T style={[tw`text-[11px] font-semibold leading-4`, meta.badgeText]}>{meta.label}</T>
                  </View>
                </View>
              </View>

              {item.note && <T style={tw`mt-1.5 pl-9.5 text-xs leading-relaxed text-white/70`}>{item.note}</T>}
            </View>
          )
        })}
      </View>

      <T style={tw`text-[11px] leading-4 text-white/40`}>AI-generated guide; verify if sensitive.</T>
    </View>
  )
}

type ConsensusKey = AudienceReception['consensus']

const RECEPTION_META: Record<
  ConsensusKey,
  { pill: string; heading: string; box: ViewStyle; text: TextStyle }
> = {
  acclaimed: {
    pill: 'Acclaimed',
    heading: 'Widely Acclaimed',
    box: tw`border border-emerald-500/40 bg-emerald-500/15`,
    text: tw`text-emerald-300`,
  },
  positive: {
    pill: 'Positive',
    heading: 'Mostly Positive',
    box: tw`border border-emerald-500/40 bg-emerald-500/15`,
    text: tw`text-emerald-300`,
  },
  mixed: {
    pill: 'Mixed',
    heading: 'Mixed Reception',
    box: tw`border border-amber-500/40 bg-amber-500/15`,
    text: tw`text-amber-300`,
  },
  divisive: {
    pill: 'Divisive',
    heading: 'Divisive',
    box: tw`border border-amber-500/40 bg-amber-500/15`,
    text: tw`text-amber-300`,
  },
  negative: {
    pill: 'Negative',
    heading: 'Mostly Negative',
    box: tw`border border-rose-500/40 bg-rose-500/15`,
    text: tw`text-rose-300`,
  },
  insufficient: {
    pill: 'Early',
    heading: 'Too Early for Consensus',
    box: tw`border border-white/15 bg-white/8`,
    text: tw`text-white/65`,
  },
}

function WhatPeopleSayTab({
  film,
  llmConfigured,
  isAnalyzing,
  wide,
  onAnalyze,
}: {
  film: TitleDetail
  llmConfigured: boolean
  isAnalyzing: boolean
  wide: boolean
  onAnalyze: () => void
}) {
  const { openUrl } = usePlatform()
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
          <View style={tw`gap-4`}>
            <View style={tw`rounded-xl border border-white/10 bg-white/2 p-5`}>
              <View style={tw`flex-row items-center gap-3`}>
                <MiniSpinner size={20} color={colors.accent} />
                <View style={tw`flex-1`}>
                  <T accessibilityRole="header" style={tw`text-sm font-semibold text-white`}>
                    Loading TMDb reviews…
                  </T>
                  <T style={tw`text-xs text-white/55`}>
                    Fetching audience reviews directly from TMDb.
                  </T>
                </View>
              </View>
              <View style={tw`mt-4 gap-2.5`}>
                <Pulse style={tw`h-20 rounded-lg bg-white/4`} />
                <Pulse style={tw`h-20 rounded-lg bg-white/4`} />
              </View>
            </View>
          </View>
        )
      }
      if (reviewsQuery.error) {
        return <ErrorText>{reviewsQuery.error.message}</ErrorText>
      }
      const reviews = reviewsQuery.data ?? []
      if (reviews.length === 0) {
        return (
          <View style={tw`rounded-xl border border-white/10 bg-white/2 p-5`}>
            <T accessibilityRole="header" style={tw`text-sm font-semibold text-white`}>
              What People Say
            </T>
            <T style={tw`mt-1.5 text-sm leading-relaxed text-white/60`}>
              No TMDb audience reviews are available for this film yet.
            </T>
            <T style={tw`mt-3 text-xs text-white/45`}>
              Turn on What people say in Settings → AI to generate a spoiler-free AI summary instead.
            </T>
          </View>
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
        <View style={tw`gap-3`}>
          <View style={tw`flex-row flex-wrap items-center gap-2`}>
            <View style={tw`rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5`}>
              <T style={tw`text-xs font-semibold leading-4 text-white/80`}>
                TMDb reviews ({reviews.length})
              </T>
            </View>
            <T style={tw`ml-auto text-[11px] text-white/45`}>AI summary off</T>
          </View>
          {reviews.map((rev) => {
            const expanded = expandedReviews.has(rev.id)
            const isLong = rev.content.length > 360
            const shownText =
              isLong && !expanded ? `${rev.content.slice(0, 360).trimEnd()}…` : rev.content
            const ratingBadge =
              rev.rating != null
                ? rev.rating >= 7
                  ? { box: tw`border border-emerald-500/40 bg-emerald-500/15`, text: tw`text-emerald-300` }
                  : rev.rating >= 5
                    ? { box: tw`border border-amber-500/40 bg-amber-500/15`, text: tw`text-amber-300` }
                    : { box: tw`border border-rose-500/40 bg-rose-500/15`, text: tw`text-rose-300` }
                : null
            const dateLabel = rev.created_at
              ? new Date(rev.created_at).toLocaleDateString(undefined, {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : null
            return (
              <View key={rev.id} style={tw`rounded-xl border border-white/10 bg-white/3 p-4`}>
                <View style={tw`flex-row flex-wrap items-center gap-2`}>
                  <T style={tw`text-sm font-semibold text-white`}>{rev.author}</T>
                  {dateLabel && <T style={tw`text-xs text-white/45`}>{dateLabel}</T>}
                  {rev.rating != null && ratingBadge && (
                    <View style={[tw`ml-auto rounded-full px-2 py-0.5`, ratingBadge.box]}>
                      <T style={[tw`text-[11px] font-bold leading-4 tabular-nums`, ratingBadge.text]}>
                        {Number.isInteger(rev.rating) ? rev.rating : rev.rating.toFixed(1)}/10
                      </T>
                    </View>
                  )}
                </View>
                <T style={tw`mt-2.5 text-sm leading-relaxed text-white/80`}>{shownText}</T>
                {(isLong || Boolean(rev.url)) && (
                  <View style={tw`mt-2.5 flex-row flex-wrap items-center gap-3`}>
                    {isLong && (
                      <Tap onPress={() => toggleReview(rev.id)}>
                        <T style={tw`text-xs font-medium text-accent-strong`}>
                          {expanded ? 'Show less' : 'Read more'}
                        </T>
                      </Tap>
                    )}
                    {rev.url && (
                      <Tap onPress={() => openUrl(rev.url!)}>
                        <T style={tw`text-xs text-white/50`}>Read on TMDb ↗</T>
                      </Tap>
                    )}
                  </View>
                )}
              </View>
            )
          })}
          <T style={tw`text-[11px] leading-4 text-white/40`}>
            Showing audience reviews directly from TMDb because AI summarization for What people say
            is turned off.
          </T>
        </View>
      )
    }

    return (
      <View style={tw`gap-4`}>
        <View style={tw`rounded-xl border border-white/10 bg-white/2 p-5`}>
          {isAnalyzing ? (
            <View style={tw`gap-4`}>
              <View style={tw`flex-row items-center gap-3`}>
                <MiniSpinner size={20} color={colors.accent} />
                <View style={tw`flex-1`}>
                  <T accessibilityRole="header" style={tw`text-sm font-semibold text-white`}>
                    Summarizing what people say…
                  </T>
                  <T style={tw`text-xs text-white/55`}>
                    Gathering spoiler-free audience views, highlights, and common criticisms.
                  </T>
                </View>
              </View>
              <View style={tw`gap-2.5`}>
                <Pulse style={tw`h-16 rounded-lg bg-white/4`} />
                <Pulse style={tw`h-24 rounded-lg bg-white/4`} />
              </View>
            </View>
          ) : (
            <View style={tw`gap-3`}>
              <View style={tw`flex-row items-start gap-3`}>
                <View style={tw`size-9 shrink-0 items-center justify-center rounded-xl border border-accent/30 bg-accent/10`}>
                  <Icon
                    d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
                    size={18}
                    color={colors.accentStrong}
                    strokeWidth={1.8}
                  />
                </View>
                <View style={tw`flex-1`}>
                  <T accessibilityRole="header" style={tw`text-sm font-semibold text-white`}>
                    What People Say
                  </T>
                  <T style={tw`mt-1 text-sm leading-relaxed text-white/65`}>
                    Get a spoiler-free summary of audience and critic reception — what viewers
                    loved, common criticisms, and who tends to enjoy this film most.
                  </T>
                </View>
              </View>

              {llmConfigured ? (
                <View style={tw`pt-1`}>
                  <Tap
                    onPress={onAnalyze}
                    style={tw`self-start flex-row items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/15 px-3 py-1.5`}
                    activeStyle={tw`bg-accent/25`}
                  >
                    <SparkleIcon size={14} color={colors.accentStrong} />
                    <T style={tw`text-xs font-semibold text-accent-strong`}>
                      Summarize What People Say
                    </T>
                  </Tap>
                </View>
              ) : (
                <View style={tw`rounded-lg border border-white/10 bg-black/25 px-3 py-2`}>
                  <T style={tw`text-xs text-white/55`}>
                    Connect an AI provider (Ollama, Gemini, OpenAI, or Claude) in Settings to
                    summarize audience reception.
                  </T>
                </View>
              )}
            </View>
          )}
        </View>
      </View>
    )
  }

  const meta = RECEPTION_META[reception.consensus] ?? RECEPTION_META.mixed
  const praised = reception.praised ?? []
  const criticisms = reception.criticisms ?? []
  const reviewCount = reception.review_count ?? 0
  const hasPraised = praised.length > 0
  const hasCriticisms = criticisms.length > 0

  return (
    <View style={tw`gap-4`}>
      {/* Hero Consensus Card */}
      <View style={tw`rounded-xl border border-white/10 bg-white/3 p-4`}>
        <View style={tw`flex-row flex-wrap items-center gap-2`}>
          <View style={[tw`rounded-full px-2.5 py-0.5`, meta.box]}>
            <T style={[tw`text-xs font-semibold leading-4`, meta.text]}>{meta.heading}</T>
          </View>
          <View style={tw`rounded-full border border-white/10 bg-white/5 px-2 py-0.5`}>
            <T style={tw`text-[11px] font-medium leading-4 text-white/65`}>Spoiler-free</T>
          </View>
          <View style={tw`ml-auto rounded-full bg-accent/10 px-2 py-0.5`}>
            <T style={tw`text-[11px] font-medium leading-4 text-accent-strong`}>AI-analyzed</T>
          </View>
        </View>
        <T style={tw`mt-3 text-sm leading-relaxed text-white/85`}>{reception.summary}</T>
      </View>

      {/* What People Loved & Common Criticisms */}
      {(hasPraised || hasCriticisms) && (
        <View style={wide ? tw`flex-row gap-3` : tw`gap-3`}>
          {hasPraised && (
            <View style={[tw`rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4`, wide && tw`flex-1`]}>
              <T style={tw`text-xs font-semibold tracking-wider text-emerald-300 uppercase`}>
                What People Loved
              </T>
              <View style={tw`mt-2.5 gap-2`}>
                {praised.map((item, idx) => (
                  <View key={idx} style={tw`flex-row items-start gap-2`}>
                    <View style={tw`mt-1.5 size-1.5 shrink-0 rounded-full bg-emerald-400`} />
                    <T style={tw`flex-1 text-sm leading-relaxed text-white/80`}>{item}</T>
                  </View>
                ))}
              </View>
            </View>
          )}

          {hasCriticisms && (
            <View style={[tw`rounded-xl border border-amber-500/20 bg-amber-500/5 p-4`, wide && tw`flex-1`]}>
              <T style={tw`text-xs font-semibold tracking-wider text-amber-300 uppercase`}>
                Common Criticisms
              </T>
              <View style={tw`mt-2.5 gap-2`}>
                {criticisms.map((item, idx) => (
                  <View key={idx} style={tw`flex-row items-start gap-2`}>
                    <View style={tw`mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-400`} />
                    <T style={tw`flex-1 text-sm leading-relaxed text-white/80`}>{item}</T>
                  </View>
                ))}
              </View>
            </View>
          )}
        </View>
      )}

      {/* Best For */}
      {Boolean(reception.best_for) && (
        <View style={tw`rounded-xl border border-white/10 bg-white/2 px-4 py-3`}>
          <T style={tw`text-[11px] font-semibold tracking-wider text-white/50 uppercase`}>
            Best for
          </T>
          <T style={tw`mt-1 text-sm leading-relaxed text-white/80`}>{reception.best_for}</T>
        </View>
      )}

      <T style={tw`text-[11px] leading-4 text-white/40`}>
        {reviewCount > 0 && reception.web_grounded
          ? `Spoiler-free AI summary grounded in ${reviewCount} TMDb ${reviewCount === 1 ? 'review' : 'reviews'} and web search (IMDb & audience reception).`
          : reviewCount > 0
            ? `Spoiler-free AI summary grounded in ${reviewCount} TMDb ${reviewCount === 1 ? 'review' : 'reviews'}.`
            : reception.web_grounded
              ? 'Spoiler-free AI summary grounded in web search (IMDb & audience reception).'
              : 'Spoiler-free AI summary of general audience and critic reception.'}
      </T>
    </View>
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
  const { openJellyfin, openOffer, openUrl } = usePlatform()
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

  const download = useRadarrDownload(film.tmdb_id)

  // Summary labels for collapsed state
  const summaryParts: string[] = []
  if (availability.on_jellyfin) summaryParts.push('Jellyfin')
  if (availability.offers.length > 0) summaryParts.push(`${availability.offers.length} streaming`)
  if (hasRentOrBuy) summaryParts.push(rentBuyLabel)

  const body = (
    <View style={embedded ? tw`p-4` : tw`border-t border-white/5 p-4 pt-3.5`}>
      {embedded && (
        <T accessibilityRole="header" style={tw`mb-3 text-sm font-medium text-white/80`}>
          Where to watch
        </T>
      )}
      {nothing && <T style={tw`mt-1 text-sm text-white/55`}>Not on your Jellyfin server or your streaming services.</T>}
      <View style={tw`mt-2 flex-row flex-wrap gap-2`}>
        {availability.on_jellyfin &&
          (film.jellyfin_url ? (
            <Tap
              onPress={() => void openJellyfin({ url: film.jellyfin_url ?? null, title: film.title })}
              style={tw`flex-row items-center gap-2 rounded-full bg-violet-500/20 px-3 py-1`}
              activeStyle={tw`bg-violet-500/30`}
            >
              <JellyfinLogo size={18} rounded={9} />
              <T style={tw`text-sm font-medium text-violet-100`}>Play on Jellyfin</T>
            </Tap>
          ) : (
            <View style={tw`flex-row items-center gap-2 rounded-full bg-violet-500/20 px-3 py-1`}>
              <JellyfinLogo size={18} rounded={9} />
              <T style={tw`text-sm text-violet-100`}>On Jellyfin</T>
            </View>
          ))}
        {!availability.on_jellyfin &&
          film.radarr?.configured &&
          (film.radarr.has_file ? (
            <View style={tw`flex-row items-center gap-1.5 rounded-full bg-emerald-500/20 px-3 py-1`}>
              <T style={tw`text-sm font-medium text-emerald-300`}>✓ Downloaded in Radarr</T>
            </View>
          ) : film.radarr.monitored ? (
            <View style={tw`flex-row items-center gap-1.5 rounded-full bg-amber-500/20 px-3 py-1`}>
              <T style={tw`text-sm font-medium text-amber-300`}>⏳ Downloading in Radarr</T>
            </View>
          ) : (
            <Tap
              disabled={download.isPending || me?.is_child}
              onPress={() => download.mutate()}
              style={tw`flex-row items-center gap-1.5 rounded-full bg-sky-500/20 px-3 py-1`}
              activeStyle={tw`bg-sky-500/30`}
            >
              <DownloadIcon size={16} color={SKY_200} />
              <T style={tw`text-sm font-medium text-sky-200`}>{download.isPending ? 'Requesting…' : 'Download via Radarr'}</T>
            </Tap>
          ))}
        {film.radarr?.radarr_url && (
          <Tap
            onPress={() => film.radarr?.radarr_url && void openUrl(film.radarr.radarr_url)}
            style={tw`flex-row items-center gap-1.5 rounded-full border border-white/10 px-3 py-1`}
            activeStyle={tw`bg-white/5`}
          >
            <T style={tw`text-xs text-white/50`}>Open in Radarr ↗</T>
          </Tap>
        )}
        {availability.offers.map((offer) => (
          <Tap
            key={offer.provider_id}
            onPress={() => void openOffer({ providerName: offer.name, title: film.title, link: availability.link ?? null })}
            accessibilityLabel={`Stream on ${offer.name}`}
            style={tw`flex-row items-center gap-2 rounded-full border border-white/10 py-1 pr-3 pl-1`}
            activeStyle={tw`bg-white/5`}
          >
            <ProviderLogo path={offer.logo_path} name={offer.name} size={24} />
            <T style={tw`text-sm`}>{offer.name}</T>
            {offer.kind !== 'flatrate' && <T style={tw`text-sm text-white/45`}>free</T>}
          </Tap>
        ))}
      </View>
      {download.error && <ErrorText style={tw`mt-2`}>{download.error.message}</ErrorText>}
      <OtherOffers label="On other streaming services" offers={elsewhere} />
      {showRentBuy && (
        <>
          <OtherOffers label="Rent" offers={rent} />
          <OtherOffers label="Buy" offers={buy} />
        </>
      )}
      {hasRentOrBuy && (
        <View style={tw`mt-3`}>
          <Tap onPress={() => setShowRentBuy((v) => !v)} style={tw`self-start rounded`}>
            {({ pressed, focused }) => (
              <T
                style={[
                  tw`text-xs text-white/50`,
                  (pressed || focused) && [tw`text-white/80`, { textDecorationLine: 'underline' }],
                ]}
              >
                {showRentBuy ? `Hide ${rentBuyLabel} options` : `Show ${rentBuyLabel} options`}
              </T>
            )}
          </Tap>
        </View>
      )}
      {availability.stale && availability.checked_at && (
        <T style={tw`mt-2 text-xs text-amber-300/80`}>
          Last checked {new Date(availability.checked_at).toLocaleDateString()}
        </T>
      )}
      <View style={tw`mt-3 flex-row flex-wrap items-center`}>
        {availability.link && (
          <>
            <Tap onPress={() => availability.link && void openUrl(availability.link)} style={tw`rounded`}>
              {({ pressed, focused }) => (
                <T style={[tw`text-xs text-white/40`, (pressed || focused) && { textDecorationLine: 'underline' }]}>
                  All options on TMDb
                </T>
              )}
            </Tap>
            <T style={tw`text-xs text-white/40`}>{' · '}</T>
          </>
        )}
        <JustWatchCredit />
      </View>
    </View>
  )

  if (embedded) {
    return <View style={tw`rounded-xl border border-white/10 bg-white/2`}>{body}</View>
  }

  return (
    <View style={tw`mt-5 rounded-xl border border-white/10 bg-white/2`}>
      <Tap
        onPress={toggle}
        accessibilityState={{ expanded: isOpen }}
        style={tw`w-full flex-row items-center justify-between rounded-xl p-3.5 sm:p-4`}
        activeStyle={tw`bg-white/2`}
      >
        <View style={tw`shrink flex-row flex-wrap items-center gap-2`}>
          <T accessibilityRole="header" style={tw`text-sm font-medium text-white/80`}>
            Where to watch
          </T>
          {!isOpen && (
            <T style={tw`text-xs text-white/45`}>
              {nothing && !hasRentOrBuy
                ? '(Unavailable)'
                : summaryParts.length > 0
                  ? `(${summaryParts.join(' · ')})`
                  : null}
            </T>
          )}
        </View>
        <View style={tw`flex-row items-center gap-1.5`}>
          <T style={tw`text-xs text-white/50`}>{isOpen ? 'Hide' : 'Show details'}</T>
          <View style={{ transform: [{ rotate: isOpen ? '180deg' : '0deg' }] }}>
            <Svg width={16} height={16} viewBox="0 0 20 20">
              <Path
                fillRule="evenodd"
                clipRule="evenodd"
                fill="rgba(255,255,255,0.5)"
                d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06Z"
              />
            </Svg>
          </View>
        </View>
      </Tap>

      {isOpen && body}
    </View>
  )
}

/** Services the user can't play a film on now, such as ones they don't pay for or to rent. */
function OtherOffers({ label, offers }: { label: string; offers: TitleDetail['availability']['offers'] }) {
  if (offers.length === 0) return null
  return (
    <View style={tw`mt-3`}>
      <T style={tw`text-xs font-medium text-white/50`}>{label}</T>
      <View style={tw`mt-1.5 flex-row flex-wrap gap-2`}>
        {offers.map((offer) => (
          <View key={offer.provider_id} style={tw`flex-row items-center gap-2 rounded-full border border-white/10 py-1 pr-3 pl-1`}>
            <ProviderLogo path={offer.logo_path} name={offer.name} size={24} />
            <T style={tw`text-sm text-white/65`}>{offer.name}</T>
          </View>
        ))}
      </View>
    </View>
  )
}

/** The match percentage as a ring around the number, 40pt across by default. */
export function MatchBadge({ match, size = 40, style }: { match: number; size?: number; style?: StyleProp<ViewStyle> }) {
  const clamped = Math.max(0, Math.min(100, match))
  const arcColor = match >= 80 ? EMERALD_400 : match >= 60 ? colors.accent : 'rgba(255,255,255,0.55)'
  const scale = size / 40
  return (
    <View
      accessibilityLabel={`${match}% match`}
      style={[
        tw`shrink-0 items-center justify-center rounded-full border border-white/15 bg-black/85`,
        { width: size, height: size },
        style,
      ]}
    >
      <RingArc size={size - 2} percent={clamped} color={arcColor} />
      <T style={[tw`font-bold text-white tabular-nums`, { fontSize: 11 * scale, lineHeight: 11 * scale, letterSpacing: -0.3 }]}>
        {match}
        <T style={[tw`font-semibold text-white/75`, { fontSize: 8 * scale, lineHeight: 11 * scale }]}>%</T>
      </T>
    </View>
  )
}

/** The IMDb rating pill; opens the film's IMDb page when it has an IMDb id. */
export function ImdbBadge({
  imdb,
  showVotes = false,
  compact = false,
  style,
}: {
  imdb: NonNullable<TitleDetail['imdb']>
  showVotes?: boolean
  /** A smaller pill, for tight rows such as film cards. */
  compact?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const { openUrl } = usePlatform()
  const color = imdb.rating >= 7.5 ? EMERALD_400 : imdb.rating >= 6.0 ? colors.accent : 'rgba(255,255,255,0.55)'
  const label = `IMDb rating ${imdb.rating.toFixed(1)} (${imdb.votes.toLocaleString()} votes)`

  const content = (
    <>
      <View style={tw`rounded bg-[#f5c518] px-1 py-0.5`}>
        <T style={tw`text-[9.5px] font-black leading-none tracking-tight text-black`}>IMDb</T>
      </View>
      <T style={[tw`text-[12px] font-bold leading-none tabular-nums`, { color }]}>{imdb.rating.toFixed(1)}</T>
      {showVotes && imdb.votes > 0 && (
        <T style={tw`text-[11px] font-normal leading-4 text-white/45`}>
          (
          {imdb.votes >= 1_000_000
            ? `${(imdb.votes / 1_000_000).toFixed(1)}M`
            : imdb.votes >= 1_000
              ? `${Math.round(imdb.votes / 1_000)}k`
              : imdb.votes.toLocaleString()}
          )
        </T>
      )}
    </>
  )

  const box = [
    tw`shrink-0 flex-row items-center gap-1.5 self-start rounded-full border border-white/15 bg-black/85`,
    compact ? tw`h-8 px-2` : tw`h-10 px-2.5`,
    style,
  ]

  if (imdb.id) {
    return (
      <Tap
        onPress={() => void openUrl(`https://www.imdb.com/title/${imdb.id}/`)}
        accessibilityRole="link"
        accessibilityLabel={label}
        style={box}
        activeStyle={tw`border-white/30 bg-black/95`}
      >
        {content}
      </Tap>
    )
  }

  return (
    <View accessibilityLabel={`IMDb rating ${imdb.rating.toFixed(1)}`} style={box}>
      {content}
    </View>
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
  moods = [],
  max,
  style,
}: {
  genres: string[]
  moods?: string[]
  max?: number
  style?: StyleProp<ViewStyle>
}) {
  const redundant = new Set(moods.map((m) => REDUNDANT_GENRES[m.trim().toLowerCase()]).filter(Boolean))
  const visibleGenres = genres.filter((g) => !redundant.has(g.trim().toLowerCase()))
  const remaining = max !== undefined ? Math.max(0, max - moods.length) : undefined
  const displayedGenres = remaining !== undefined ? visibleGenres.slice(0, remaining) : visibleGenres

  if (moods.length === 0 && displayedGenres.length === 0) return null
  return (
    <View accessibilityLabel="Genres and moods" style={[tw`flex-row flex-wrap gap-1`, style]}>
      {moods.map((m) => (
        <View key={m} style={tw`rounded-full bg-accent/10 px-2 py-0.5`}>
          <T style={tw`text-[11px] leading-4 text-accent-strong`}>{m}</T>
        </View>
      ))}
      {displayedGenres.map((g) => (
        <View key={g} style={tw`rounded-full bg-white/8 px-2 py-0.5`}>
          <T style={tw`text-[11px] leading-4 text-white/60`}>{g}</T>
        </View>
      ))}
    </View>
  )
}

/**
 * Marks a film on the server for deletion. An admin reviews every household member's marks
 * in Declutter and removes them together. Hidden for child profiles, and for films not on the
 * server unless already marked. compact is the web's overlay style: an icon-only square for
 * poster corners.
 */
export function DeclutterMarkButton({
  tmdbId,
  title,
  onServer = false,
  compact = false,
}: {
  tmdbId: number
  title: string
  onServer?: boolean
  compact?: boolean
}) {
  const queryClient = useQueryClient()
  const wide = useWindowDimensions().width >= 640
  const { openUrl } = usePlatform()
  const me = queryClient.getQueryData<Me>(['me'])
  const capabilities = useCapabilities().data
  const canMark = Boolean(me && !me.is_child && capabilities?.declutter !== false)
  const markedIds = useDeclutterMarked(canMark)
  const mark = useMarkForDeclutter()
  const marked = markedIds.data?.has(tmdbId) ?? false
  if (!canMark || !markedIds.data || (!onServer && !marked)) return null
  const reviewer = me?.is_admin ? 'in Declutter' : 'for an admin to review'
  const label = marked
    ? `${title} is marked for deletion ${reviewer}. Click to unmark.`
    : `Mark ${title} for deletion ${reviewer}`
  const iconColor = compact ? (marked ? '#ffffff' : 'rgba(255,255,255,0.7)') : marked ? ROSE_300 : 'rgba(255,255,255,0.7)'
  return (
    <Tap
      accessibilityLabel={label}
      accessibilityState={{ selected: marked }}
      disabled={mark.isPending}
      onPress={() => mark.mutate({ tmdbId, marked: !marked })}
      style={
        compact
          ? [
              tw`size-7 items-center justify-center rounded-md border`,
              marked ? tw`border-rose-400/60 bg-rose-600/90` : tw`border-white/15 bg-black/70`,
            ]
          : [
              tw`h-7 flex-row items-center gap-1 rounded-full border px-2`,
              marked ? tw`border-rose-500/40 bg-rose-500/15` : tw`border-white/10 bg-white/5`,
            ]
      }
      activeStyle={marked ? undefined : compact ? undefined : tw`border-rose-500/30`}
    >
      <TrashIcon size={14} color={iconColor} />
      {!compact && wide && (
        <T style={[tw`text-xs font-medium`, { color: iconColor }]}>{marked ? 'Marked to delete' : 'Delete later'}</T>
      )}
    </Tap>
  )
}

/** A bookmark: outlined, or filled once the film is on the shortlist. */
export function BookmarkIcon({ filled, size = 16, color = colors.ink }: { filled: boolean; size?: number; color?: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path
        d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"
        fill={filled ? color : 'none'}
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  )
}

export function DownloadIcon({ size = 16, color = colors.ink }: { size?: number; color?: string }) {
  return <Icon d={['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3']} size={size} color={color} />
}

/** Button to assign or unassign a film to household child accounts, from a list in a dialog. */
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
  const assign = useAssignToChild()

  if (childProfiles.length === 0) return null
  const assignedChildren = childProfiles.filter((c) => assigned.includes(c.id))
  const hasAssigned = assignedChildren.length > 0
  const label = hasAssigned
    ? `Assigned to ${assignedChildren.map((c) => c.name).join(', ')}`
    : `Assign ${title} to a child profile`

  return (
    <>
      {compact ? (
        <Tap
          accessibilityLabel={label}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(true)}
          style={[
            tw`h-8 min-w-8 flex-row items-center justify-center gap-1 rounded-full px-1.5`,
            hasAssigned && tw`bg-accent/15`,
          ]}
          activeStyle={hasAssigned ? undefined : tw`bg-white/10`}
        >
          <Icon d={USER_PLUS_PATH} size={16} color={hasAssigned ? colors.accentStrong : 'rgba(255,255,255,0.45)'} />
          {hasAssigned && (
            <View style={tw`flex-row items-center`} importantForAccessibility="no-hide-descendants">
              {assignedChildren.slice(0, 3).map((c, i) => (
                <View
                  key={c.id}
                  style={[
                    tw`size-4 items-center justify-center rounded-full border border-[#0c0e13] bg-accent`,
                    i > 0 && { marginLeft: -4 },
                  ]}
                >
                  <T style={tw`text-[9px] font-bold leading-3 text-black`}>{c.name.slice(0, 1).toUpperCase()}</T>
                </View>
              ))}
            </View>
          )}
        </Tap>
      ) : (
        <Button
          variant="ghost"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(true)}
        >
          <Icon d={USER_PLUS_PATH} size={16} color={hasAssigned ? colors.accentStrong : 'rgba(255,255,255,0.7)'} />
          <T style={[tw`text-sm font-semibold`, hasAssigned ? tw`text-accent-strong` : tw`text-white/70`]}>
            {hasAssigned ? `For ${assignedChildren.map((c) => c.name).join(', ')}` : 'Assign to child'}
          </T>
        </Button>
      )}
      <Dialog visible={open} onClose={() => setOpen(false)} maxWidth={420} label={`Assign ${title} to child profile`}>
        <View style={tw`p-1.5 pt-3`}>
          <T style={tw`px-2 py-1 text-[11px] font-medium leading-4 tracking-wide text-white/40 uppercase`}>Child shortlist</T>
          {childProfiles.map((child, i) => {
            const on = assigned.includes(child.id)
            return (
              <Tap
                key={child.id}
                hasTVPreferredFocus={i === 0}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                disabled={assign.isPending}
                onPress={() => assign.mutate({ childId: child.id, tmdbId, save: !on })}
                style={[tw`w-full flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-1.5`, on && tw`bg-accent/15`]}
                activeStyle={on ? undefined : tw`bg-white/5`}
              >
                <T numberOfLines={1} style={[tw`min-w-0 flex-1 text-sm`, on ? tw`text-accent-strong` : tw`text-white/75`]}>
                  {child.name}
                </T>
                {child.max_certificate && (
                  <T style={[tw`text-xs opacity-50`, on ? tw`text-accent-strong` : tw`text-white/75`]}>{child.max_certificate}</T>
                )}
                {on && <T style={tw`text-sm text-accent-strong`}>✓</T>}
              </Tap>
            )
          })}
        </View>
      </Dialog>
    </>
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
  wide,
  onPrev,
  onNext,
}: {
  index: number
  total: number
  totalCount: number
  isConfirmed: boolean
  wide: boolean
  onPrev: () => void
  onNext: () => void
}) {
  const isLast = index >= total - 1
  return (
    <View style={tw`shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#161a24] px-3.5 py-2`}>
      <View style={tw`min-w-0 flex-row flex-wrap items-center gap-2`}>
        <T style={tw`text-xs font-semibold text-white`}>🎯 Review Outliers</T>
        <View style={tw`rounded-full bg-accent/20 px-2 py-0.5`}>
          <T style={tw`text-[11px] font-semibold text-accent-strong tabular-nums`}>
            {index + 1} of {total}
          </T>
        </View>
        {wide && totalCount > total && (
          <View style={tw`rounded-full bg-white/10 px-2 py-0.5`}>
            <T style={tw`text-[11px] text-white/60`}>
              Top {total} of {totalCount}
            </T>
          </View>
        )}
        {isConfirmed && (
          <View style={tw`rounded-full bg-emerald-500/20 px-2 py-0.5`}>
            <T style={tw`text-[11px] font-medium text-emerald-300`}>✓ Reviewed</T>
          </View>
        )}
      </View>
      <View style={tw`flex-row items-center gap-1.5`}>
        <Button
          variant="ghost"
          onPress={onPrev}
          disabled={index === 0}
          style={tw`px-2.5 py-1`}
          textStyle={tw`text-xs`}
        >
          {wide ? '← Previous' : '←'}
        </Button>
        <Button
          variant="ghost"
          onPress={onNext}
          style={tw`px-2 py-1`}
          textStyle={tw`text-xs text-white/60`}
        >
          Skip
        </Button>
        <Button onPress={onNext} style={tw`px-3 py-1`} textStyle={tw`text-xs`}>
          {isLast
            ? totalCount > total
              ? `Finish Batch (${total}/${totalCount})`
              : 'Finish & Close'
            : wide
              ? 'Next Outlier →'
              : 'Next →'}
        </Button>
      </View>
    </View>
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
          wrap: tw`border-accent/30 bg-accent/10`,
          titleStyle: tw`text-accent-strong`,
          title: '❤️ Rewatch check',
          body: (
            <T style={tw`text-xs leading-relaxed text-white/85`}>
              You marked this movie <T style={tw`font-semibold text-white`}>Rewatch anytime</T>, while we predicted{' '}
              <T style={tw`font-semibold text-white`}>{item.predicted_match}% match</T>. Would you really watch it again?
            </T>
          ),
          swap: { reaction: 'liked' as Reaction, label: 'Once was enough → Liked' },
        }
      : item.outlier_type === 'predicted_dislike_user_liked'
        ? {
            wrap: tw`border-amber-500/30 bg-amber-500/10`,
            titleStyle: tw`text-amber-300`,
            title: '⚡ Unexpected favorite',
            body: (
              <T style={tw`text-xs leading-relaxed text-white/85`}>
                Predicted <T style={tw`font-semibold text-white`}>{item.predicted_match}% match</T>, yet you rated it{' '}
                <T style={tw`font-semibold text-white`}>Liked</T>. Tag what worked below so your taste profile learns from it.
              </T>
            ),
            swap: { reaction: 'disliked' as Reaction, label: 'Lower to Didn’t like' },
          }
        : {
            wrap: tw`border-rose-500/30 bg-rose-500/10`,
            titleStyle: tw`text-rose-300`,
            title: '💔 Unexpected dislike',
            body: (
              <T style={tw`text-xs leading-relaxed text-white/85`}>
                Predicted <T style={tw`font-semibold text-white`}>{item.predicted_match}% match</T>, but you rated it{' '}
                <T style={tw`font-semibold text-white`}>Didn’t like</T>. Tag what didn’t work below, or adjust your rating above.
              </T>
            ),
            swap: { reaction: 'liked' as Reaction, label: 'Actually liked it' },
          }

  const swapActive = activeReaction === config.swap.reaction
  return (
    <View style={[tw`gap-2.5 rounded-xl border p-3.5`, config.wrap]}>
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2`}>
        <T style={[tw`text-xs font-semibold`, config.titleStyle]}>{config.title}</T>
        <View style={tw`flex-row items-center gap-1.5`}>
          <T style={tw`text-[11px] text-white/60`}>Expected:</T>
          <ReactionBadge reaction={expected} size="xs" />
        </View>
      </View>
      {config.body}
      <View style={tw`flex-row flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2`}>
        <View style={tw`flex-row flex-wrap items-center gap-2`}>
          <Tap
            onPress={onConfirm}
            disabled={confirmPending}
            style={[
              tw`rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1`,
              confirmPending && tw`opacity-50`,
            ]}
            activeStyle={tw`bg-emerald-500/25`}
          >
            <T style={tw`text-xs font-medium text-emerald-200`}>
              {isConfirmed ? '✓ Rating confirmed' : '✓ Keep rating as-is'}
            </T>
          </Tap>
          <Tap
            onPress={() => swapReaction(config.swap.reaction)}
            disabled={save.isPending}
            style={[
              tw`flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1`,
              swapActive ? tw`border-accent/50 bg-accent/20` : tw`border-white/15 bg-white/5`,
              save.isPending && tw`opacity-50`,
            ]}
            activeStyle={tw`bg-white/10`}
          >
            <ReactionIcon
              reaction={config.swap.reaction}
              size={14}
              color={swapActive ? colors.accentStrong : 'rgba(255,255,255,0.8)'}
            />
            <T style={[tw`text-xs`, swapActive ? tw`font-medium text-accent-strong` : tw`text-white/80`]}>
              {config.swap.label}
            </T>
          </Tap>
        </View>
        <Tap
          onPress={() => clearRating.mutate()}
          disabled={clearRating.isPending || isCleared}
          style={(clearRating.isPending || isCleared) && tw`opacity-50`}
        >
          <T style={tw`text-xs font-medium text-white/65 underline`}>
            {isCleared ? '✓ Cleared (kept watched)' : 'Don’t remember? Keep as watched'}
          </T>
        </Tap>
      </View>
      {(save.error || clearRating.error) && (
        <ErrorText>{(save.error ?? clearRating.error)?.message}</ErrorText>
      )}
    </View>
  )
}

