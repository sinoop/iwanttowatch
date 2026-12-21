import type { createApiClient, RelatedFilms } from '@iwanttowatch/api-client'
import { useQuery } from '@tanstack/react-query'
import { ScrollView, View } from 'react-native'
import { languageName } from './intl'
import { TagIcon } from './TagIcon'
import { colors, tw } from './tw'
import { Icon, Poster, T, Tap } from './ui'

type ApiClient = ReturnType<typeof createApiClient>
type RelatedFilm = RelatedFilms['remakes'][number]

const SPARKLE = 'M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z'

/** The films a film remakes and its remakes, as the web app's Remake & Original tab
 * shows them. Takes the app's own client, since the phone and TV apps make their own. */
export function useRelatedFilms(client: ApiClient, tmdbId: number | null, enabled = true) {
  return useQuery({
    queryKey: ['title-remakes', tmdbId],
    queryFn: async () => {
      const { data, error } = await client.GET('/api/v1/titles/{tmdb_id}/remakes', {
        params: { path: { tmdb_id: tmdbId ?? 0 } },
      })
      if (error) throw new Error('Could not load remakes')
      return data
    },
    enabled: enabled && tmdbId !== null,
    staleTime: 60 * 60_000,
  })
}

export function hasRelatedFilms(related: RelatedFilms | undefined): related is RelatedFilms {
  return Boolean(related && (related.originals.length > 0 || related.remakes.length > 0))
}

function remadeHeading(remakes: RelatedFilm[], originalLanguage: string): string {
  const languages = new Set(remakes.map((r) => r.original_language).filter((l) => l !== originalLanguage))
  const times = `Remade ${remakes.length} ${remakes.length === 1 ? 'time' : 'times'}`
  if (languages.size === 0) return times
  return `${times}, in ${languages.size} other ${languages.size === 1 ? 'language' : 'languages'}`
}

/** "Remake of X · Remade 4×", under a film's badges; opens the Remake & Original section. */
export function RelatedFilmsChip({ related, onPress }: { related: RelatedFilms; onPress: () => void }) {
  const label = [
    related.originals.length > 0 && `Remake of ${related.originals[0].title}`,
    related.remakes.length > 0 && `Remade ${related.remakes.length}×`,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={`${label}. Show remakes and original`}
      style={tw`flex-row items-center gap-1.5 self-start rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-1`}
      activeStyle={tw`bg-amber-500/25`}
    >
      <TagIcon tagId="remake" size={13} color="#fde68a" />
      <T style={tw`text-xs font-medium text-amber-200`} numberOfLines={1}>
        {label}
      </T>
      {related.suggested_by_ai && <Icon d={SPARKLE} size={11} color="#fde68a" />}
    </Tap>
  )
}

/** The Remake & Original section: the original and the remakes, each opening that film. */
export function RelatedFilmsSection({
  related,
  originalLanguage,
  onOpenFilm,
  posterWidth = 80,
}: {
  related: RelatedFilms
  originalLanguage: string
  onOpenFilm: (tmdbId: number) => void
  posterWidth?: number
}) {
  return (
    <View style={tw`gap-4`}>
      <T style={tw`text-xs font-semibold uppercase tracking-wide text-white/45`}>Remake &amp; Original</T>
      {related.suggested_by_ai && (
        <View style={tw`flex-row items-center gap-1.5`}>
          <Icon d={SPARKLE} size={13} color={colors.accent} />
          <T style={tw`flex-1 text-xs text-white/55`}>
            Suggested by AI, as Wikidata lists none. Each film was checked on TMDb, but may still be wrong.
          </T>
        </View>
      )}
      {related.originals.length > 0 && (
        <Row heading="Remake of" films={related.originals} onOpenFilm={onOpenFilm} posterWidth={posterWidth} />
      )}
      {related.remakes.length > 0 && (
        <Row
          heading={remadeHeading(related.remakes, originalLanguage)}
          films={related.remakes}
          onOpenFilm={onOpenFilm}
          posterWidth={posterWidth}
        />
      )}
    </View>
  )
}

function Row({
  heading,
  films,
  onOpenFilm,
  posterWidth,
}: {
  heading: string
  films: RelatedFilm[]
  onOpenFilm: (tmdbId: number) => void
  posterWidth: number
}) {
  return (
    <View>
      <T style={tw`text-sm text-white/45`}>{heading}</T>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tw`mt-2 gap-3 px-0.5 py-1`}>
        {films.map((r) => (
          <Tap
            key={r.tmdb_id}
            onPress={() => onOpenFilm(r.tmdb_id)}
            accessibilityLabel={`View ${r.title}`}
            style={{ ...tw`rounded-lg`, width: posterWidth }}
          >
            <Poster path={r.poster_path} title={r.title} />
            <T style={tw`mt-1 text-xs leading-tight text-white/85`} numberOfLines={2}>
              {r.title}
            </T>
            <T style={tw`text-[11px] text-white/45`} numberOfLines={2}>
              {[r.year, r.original_language && languageName(r.original_language)].filter(Boolean).join(' · ')}
            </T>
          </Tap>
        ))}
      </ScrollView>
    </View>
  )
}
