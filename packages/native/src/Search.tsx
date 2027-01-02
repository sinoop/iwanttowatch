import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState, type ComponentRef } from 'react'
import { Image, ScrollView, TextInput, View } from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { api, errorMessage, fetchTitleDetail, titleQueryKey, type MediaType, type TitlePreview, useDebouncedSearch, useServerSettings } from './api'
import { languageName } from './intl'
import PersonDialog from './PersonDialog'
import TitleDialog from './TitleDialog'
import { colors, tw } from './tw'
import { Button, ErrorText, Icon, Input, Poster, Spinner, T, Tap, TypeBadge, tmdbImage } from './ui'

const EXAMPLE_REQUEST = 'a light Malayalam comedy under 2 hours'
const SPARKLE = 'M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z'

/** Search TMDb for films and pick one. */
export function FilmSearch({
  placeholder,
  label,
  prompt,
  onPick,
  autoFocus = false,
}: {
  placeholder: string
  label: string
  // Shown above the results, such as "Pick the film to rate".
  prompt: string
  onPick: (tmdbId: number) => void
  autoFocus?: boolean
}) {
  const settings = useServerSettings()
  const [query, setQuery] = useState('')
  const [debouncedQuery, flushQuery, resetQuery] = useDebouncedSearch(query, 300)
  const search = useQuery({
    queryKey: ['catalog-search', debouncedQuery],
    enabled: Boolean(settings.data?.tmdb_configured) && debouncedQuery.length >= 1,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/v1/catalog/search', {
        params: { query: { query: debouncedQuery } },
        signal,
      })
      if (error) throw new Error(errorMessage(error))
      return data.slice(0, 8)
    },
  })
  if (!settings.data?.tmdb_configured) return null
  const submit = () => {
    if (query.trim()) flushQuery()
  }

  return (
    <View>
      <View style={tw`max-w-md flex-row gap-2`} accessibilityRole="search">
        <Input
          value={query}
          onChangeText={setQuery}
          placeholder={placeholder}
          accessibilityLabel={label}
          autoFocus={autoFocus}
          onSubmitEditing={submit}
          returnKeyType="search"
          style={tw`min-w-0 flex-1`}
        />
        <Button variant="ghost" onPress={submit} disabled={search.isFetching}>
          {search.isFetching ? 'Searching…' : 'Search'}
        </Button>
      </View>
      {search.error && <ErrorText style={tw`mt-2 max-w-md`}>{search.error.message}</ErrorText>}
      {debouncedQuery !== '' && search.data && (
        <View style={tw`mt-3 rounded-xl border border-white/10 bg-white/2 p-3`}>
          <View style={tw`mb-2 flex-row items-center justify-between gap-3`}>
            <T style={tw`shrink text-sm text-white/60`}>{search.data.length ? prompt : 'No films found.'}</T>
            <Button
              variant="ghost"
              style={tw`px-2 py-1`}
              onPress={() => {
                setQuery('')
                resetQuery()
              }}
            >
              Clear
            </Button>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={tw`gap-3 pb-1`}
            accessibilityLabel="Search results"
          >
            {search.data.map((c) => (
              <Tap key={c.tmdb_id} onPress={() => onPick(c.tmdb_id)} style={tw`w-24 shrink-0 rounded-lg`}>
                <Poster path={c.poster_path} title={c.title} />
                <T numberOfLines={1} style={tw`mt-1 text-xs font-medium`}>
                  {c.title}
                </T>
                <T numberOfLines={1} style={tw`text-xs text-white/45`}>
                  {[c.year, languageName(c.original_language)].filter(Boolean).join(' · ')}
                </T>
              </Tap>
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  )
}

/** The unified search and Ask AI box. */
export default function HeaderSearch() {
  const settings = useServerSettings()
  const queryClient = useQueryClient()
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null)
  const [focused, setFocused] = useState(false)

  const prefetchFilm = (tmdbId: number, mediaType: MediaType = 'movie') => {
    void queryClient.prefetchQuery({
      queryKey: titleQueryKey(tmdbId, mediaType),
      queryFn: () => fetchTitleDetail(tmdbId, mediaType),
      staleTime: 60_000,
    })
  }

  const [mode, setMode] = useState<'search' | 'ask'>('search')
  const [text, setText] = useState('')
  const [debouncedText, flushText, resetDebouncedText] = useDebouncedSearch(text, 300)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [openTitle, setOpenTitle] = useState<{ tmdbId: number; mediaType: MediaType } | null>(null)
  const [openPerson, setOpenPerson] = useState<number | null>(null)

  const llmConfigured =
    (settings.data?.llm.order.length ?? 0) > 0 &&
    !(settings.data?.llm.disabled_purposes ?? []).includes('ask')

  const search = useQuery({
    queryKey: ['catalog-search-all', debouncedText],
    enabled:
      Boolean(settings.data?.tmdb_configured) &&
      mode === 'search' &&
      dropdownOpen &&
      debouncedText.length >= 1,
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const { data, error } = await api.GET('/api/v1/catalog/search-all', {
        params: { query: { query: debouncedText } },
        signal,
      })
      if (error) throw new Error(errorMessage(error))
      return {
        movies: data.movies.slice(0, 10),
        people: data.people.slice(0, 6),
      }
    },
  })

  const ask = useMutation({
    mutationFn: async (queryText?: string) => {
      const q = (queryText ?? text).trim()
      const { data, error } = await api.POST('/api/v1/catalog/search-ai', {
        body: { query: q },
      })
      if (error) throw new Error(errorMessage(error))
      return {
        movies: data.movies.slice(0, 10),
        people: data.people.slice(0, 6),
      }
    },
  })

  const isSearchPending =
    mode === 'search' &&
    dropdownOpen &&
    (search.isFetching || (text.trim().length >= 2 && text.trim() !== debouncedText))
  const active =
    mode === 'ask'
      ? { isPending: ask.isPending, error: ask.error, data: ask.data }
      : { isPending: isSearchPending, error: search.error, data: search.data }

  const handleClose = () => {
    setDropdownOpen(false)
    resetDebouncedText()
    ask.reset()
  }

  const handleSearchSubmit = (queryText?: string) => {
    const q = (queryText ?? text).trim()
    if (!q) return
    setMode('search')
    setDropdownOpen(true)
    ask.reset()
    flushText()
  }

  const handleAskSubmit = (queryText?: string) => {
    const q = (queryText ?? text).trim()
    if (!q || !llmConfigured || ask.isPending) return
    setMode('ask')
    setDropdownOpen(true)
    ask.mutate(q)
  }

  if (!settings.data?.tmdb_configured) return null

  const handleSubmit = () => {
    if (mode === 'search') {
      handleSearchSubmit()
    } else {
      handleAskSubmit()
    }
  }

  const handleSearchClick = () => {
    setMode('search')
    if (text.trim()) {
      handleSearchSubmit()
    } else {
      setDropdownOpen(false)
      inputRef.current?.focus()
    }
  }

  const handleAskClick = () => {
    if (!llmConfigured) return
    setMode('ask')
    if (text.trim()) {
      handleAskSubmit()
    } else {
      setDropdownOpen(false)
      inputRef.current?.focus()
    }
  }

  const toggleStyle = (on: boolean) => [tw`rounded px-2.5 py-1`, on && tw`bg-accent`]
  const toggleText = (on: boolean) => [tw`text-xs font-semibold`, on ? tw`text-black` : tw`text-white/60`]

  return (
    <View style={tw`w-full`}>
      <View style={tw`relative flex-row items-center`} accessibilityRole="search">
        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={(next) => {
            setText(next)
            if (mode === 'search') {
              setDropdownOpen(next.trim().length >= 2)
            }
          }}
          onSubmitEditing={handleSubmit}
          returnKeyType={mode === 'search' ? 'search' : 'send'}
          accessibilityLabel={mode === 'search' ? 'Search films, actors, or directors' : 'Ask AI for recommendations'}
          placeholder={mode === 'search' ? 'Search films, actors…' : `Ask AI: e.g. “${EXAMPLE_REQUEST}”…`}
          placeholderTextColor="rgba(255,255,255,0.35)"
          autoCapitalize="none"
          autoCorrect={false}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={[
            tw`w-full rounded-lg border border-white/10 bg-black/40 py-1.5 pr-36 pl-9 text-sm text-white`,
            focused && tw`border-accent`,
          ]}
        />
        <View pointerEvents="none" style={tw`absolute left-2.5`}>
          {mode === 'search' ? (
            <Svg width={16} height={16} viewBox="0 0 20 20" fill="none">
              <Circle cx="8.5" cy="8.5" r="5.5" stroke="rgba(255,255,255,0.4)" strokeWidth={1.8} />
              <Path d="m13 13 4.5 4.5" stroke="rgba(255,255,255,0.4)" strokeWidth={1.8} strokeLinecap="round" />
            </Svg>
          ) : (
            <Icon d={SPARKLE} size={16} fill={colors.accent} />
          )}
        </View>
        <View style={tw`absolute right-1 flex-row items-center rounded-md border border-white/10 bg-white/4 p-0.5`}>
          <Tap
            onPress={handleSearchClick}
            accessibilityLabel="Search films and actors"
            accessibilityState={{ selected: mode === 'search' }}
            style={toggleStyle(mode === 'search')}
            activeStyle={mode === 'search' ? undefined : tw`bg-white/10`}
          >
            <T style={toggleText(mode === 'search')}>{isSearchPending ? 'Searching…' : 'Search'}</T>
          </Tap>
          <Tap
            disabled={!llmConfigured || ask.isPending}
            onPress={handleAskClick}
            accessibilityLabel={
              !llmConfigured
                ? 'Configure an AI provider in Settings to use Ask AI'
                : ask.isPending
                  ? 'Asking AI…'
                  : 'Ask AI'
            }
            accessibilityState={{ selected: mode === 'ask', disabled: !llmConfigured || ask.isPending }}
            style={[toggleStyle(mode === 'ask'), (!llmConfigured || ask.isPending) && tw`opacity-40`]}
            activeStyle={mode === 'ask' ? undefined : tw`bg-white/10`}
          >
            <T style={toggleText(mode === 'ask')}>{ask.isPending ? 'Asking…' : 'Ask AI'}</T>
          </Tap>
        </View>
      </View>

      {dropdownOpen && (
        <View style={tw`mt-2 rounded-xl border border-white/15 bg-[#11141b] p-3`}>
          {active.isPending && (
            <View style={tw`flex-row items-center gap-2 py-3`}>
              <Spinner />
              <T style={tw`text-xs text-white/60`}>
                {mode === 'ask' ? 'Asking AI to find movies & people…' : 'Searching TMDb…'}
              </T>
            </View>
          )}
          {active.error && <ErrorText style={tw`my-2`}>{active.error.message}</ErrorText>}
          {active.data && !active.isPending && (() => {
            const hasPeople = active.data.people.length > 0
            const hasMovies = active.data.movies.length > 0
            const hasResults = hasPeople || hasMovies

            return (
              <View>
                <View style={tw`mb-2.5 flex-row items-center justify-between gap-3`}>
                  <View style={tw`min-w-0 shrink flex-row items-center gap-1.5`}>
                    {mode === 'ask' ? (
                      hasResults ? (
                        <>
                          <View style={tw`shrink-0 flex-row items-center gap-1 rounded bg-accent/15 px-1.5 py-0.5`}>
                            <Icon d={SPARKLE} size={12} fill={colors.accent} />
                            <T style={tw`text-[11px] font-medium text-accent`}>AI picks</T>
                          </View>
                          <T numberOfLines={1} style={tw`shrink text-xs text-white/60`}>
                            for “{text.trim()}”
                          </T>
                        </>
                      ) : (
                        <T style={tw`text-xs text-white/60`}>No films or people found by the AI.</T>
                      )
                    ) : (
                      <T style={tw`text-xs text-white/60`}>
                        {hasResults
                          ? hasPeople && hasMovies
                            ? 'Pick a person or film to view details'
                            : hasPeople
                              ? 'Pick a person to view filmography'
                              : 'Pick a film to see your match'
                          : 'No films or people found.'}
                      </T>
                    )}
                  </View>
                  <Button
                    variant="ghost"
                    style={tw`shrink-0 px-2 py-0.5`}
                    textStyle={tw`text-xs text-white/50`}
                    onPress={handleClose}
                  >
                    Close
                  </Button>
                </View>

                {hasPeople && (
                  <View style={tw`mb-3`}>
                    <T style={tw`mb-1.5 text-[11px] font-semibold tracking-wider text-white/50 uppercase`}>
                      Actors &amp; Crew
                    </T>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={tw`gap-3 pb-1`}
                      accessibilityLabel="People search results"
                    >
                      {active.data.people.map((p) => (
                        <Tap
                          key={p.id}
                          onPress={() => {
                            setDropdownOpen(false)
                            setOpenPerson(p.id)
                          }}
                          style={tw`w-24 shrink-0 items-center rounded-lg`}
                        >
                          <View style={tw`size-14 overflow-hidden rounded-full border border-white/10 bg-white/5`}>
                            {p.profile_path ? (
                              <Image
                                source={{ uri: tmdbImage(p.profile_path) }}
                                accessibilityLabel={p.name}
                                style={tw`h-full w-full`}
                                resizeMode="cover"
                              />
                            ) : (
                              <View style={tw`h-full w-full items-center justify-center`}>
                                <T style={tw`text-xs font-semibold text-white/30`}>{p.name.slice(0, 2).toUpperCase()}</T>
                              </View>
                            )}
                          </View>
                          <T numberOfLines={1} style={tw`mt-1.5 text-center text-xs font-medium text-white`}>
                            {p.name}
                          </T>
                          <T numberOfLines={2} style={tw`text-center text-[10px] text-white/45`}>
                            {p.why || (p.known_for_department === 'Acting'
                              ? 'Actor'
                              : p.known_for_department === 'Directing'
                                ? 'Director'
                                : p.known_for_department || 'Artist')}
                          </T>
                        </Tap>
                      ))}
                    </ScrollView>
                  </View>
                )}

                {hasMovies && (
                  <View>
                    {hasPeople && (
                      <T style={tw`mb-1.5 text-[11px] font-semibold tracking-wider text-white/50 uppercase`}>Films</T>
                    )}
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={tw`gap-3 pb-1`}
                      accessibilityLabel="Movie search results"
                    >
                      {active.data.movies.map((c) => (
                        <Tap
                          key={`${c.media_type ?? 'movie'}:${c.tmdb_id}`}
                          onFocus={() => prefetchFilm(c.tmdb_id, c.media_type ?? 'movie')}
                          onPress={() => {
                            prefetchFilm(c.tmdb_id, c.media_type ?? 'movie')
                            queryClient.setQueryData<TitlePreview>(['title-preview', c.tmdb_id], {
                              title: c.title,
                              year: c.year,
                              poster_path: c.poster_path,
                            })
                            setDropdownOpen(false)
                            setOpenTitle({ tmdbId: c.tmdb_id, mediaType: c.media_type ?? 'movie' })
                          }}
                          style={tw`w-28 shrink-0 rounded-lg`}
                        >
                          <View style={tw`relative`}>
                            <Poster path={c.poster_path} title={c.title} />
                            {c.media_type === 'tv' && (
                              <View pointerEvents="none" style={tw`absolute top-1 right-1`}>
                                <TypeBadge type="web_series" />
                              </View>
                            )}
                          </View>
                          <T numberOfLines={1} style={tw`mt-1 text-xs font-medium`}>
                            {c.title}
                          </T>
                          <T numberOfLines={1} style={tw`text-xs text-white/45`}>
                            {[c.year, languageName(c.original_language)].filter(Boolean).join(' · ')}
                          </T>
                          {c.why && (
                            <T numberOfLines={2} style={tw`mt-0.5 text-[10px] leading-tight text-accent/80 italic`}>
                              {c.why}
                            </T>
                          )}
                        </Tap>
                      ))}
                    </ScrollView>
                  </View>
                )}
              </View>
            )
          })()}
        </View>
      )}

      <TitleDialog tmdbId={openTitle?.tmdbId ?? null} mediaType={openTitle?.mediaType} onClose={() => setOpenTitle(null)} />
      <PersonDialog
        personId={openPerson}
        onClose={() => setOpenPerson(null)}
        onSelectFilm={(tmdbId, mediaType = 'movie') => {
          setOpenPerson(null)
          setOpenTitle({ tmdbId, mediaType })
        }}
      />
    </View>
  )
}
