import type { Me, OnboardingPick, Reaction } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { api, apiFetch, errorMessage } from './api'
import { languageName, regionName } from './intl'
import { usePlatform } from './platform'
import { useServer } from './server'
import { ProviderLogo } from './Streaming'
import { tw } from './tw'
import { AuthCard, Button, ErrorText, Field, Poster, Select, Spinner, T, Tap } from './ui'

const REGIONS = ['IN', 'US', 'GB', 'CA', 'AU', 'AE', 'SG', 'MY', 'DE', 'FR', 'JP', 'KR']
const LANGUAGES = ['ml', 'en', 'hi', 'ta', 'te', 'kn', 'bn', 'mr', 'ko', 'ja', 'fr', 'es', 'it', 'zh']
const TARGET_STARTER_RATINGS = 15

const QUICK_REACTIONS: { value: Reaction; label: string; short: string; activeStyle: ReturnType<typeof tw> }[] = [
  { value: 'loved', label: 'Loved', short: '♥ Loved', activeStyle: tw`border-rose-400/60 bg-rose-500/20` },
  { value: 'liked', label: 'Liked', short: '👍 Liked', activeStyle: tw`border-emerald-400/60 bg-emerald-500/20` },
  { value: 'okay', label: 'Okay', short: '👌 Okay', activeStyle: tw`border-amber-400/60 bg-amber-500/20` },
  { value: 'disliked', label: 'Didn’t like', short: '👎 Nope', activeStyle: tw`border-white/30 bg-white/15` },
]

/**
 * Passwordless standalone Local mode onboarding:
 * Step 1: Name, region, languages, and free TMDb API key
 * Step 2: Streaming services in your region
 * Step 3: Cold-start quick-rate 15 starter films (or skip to import IMDb/Letterboxd)
 */
export default function LocalOnboarding({ onComplete }: { onComplete: (me: Me) => void }) {
  const server = useServer()
  const { openUrl } = usePlatform()
  const queryClient = useQueryClient()

  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [displayName, setDisplayName] = useState('')
  const [region, setRegion] = useState('IN')
  const [languages, setLanguages] = useState<string[]>(['en'])
  const [tmdbKey, setTmdbKey] = useState('')
  const [createdMe, setCreatedMe] = useState<Me | null>(null)
  const [hasTmdb, setHasTmdb] = useState(false)
  const [selectedProviders, setSelectedProviders] = useState<number[]>([])

  const toggleLanguage = (code: string) =>
    setLanguages((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
    )

  const toggleProvider = (id: number) =>
    setSelectedProviders((current) =>
      current.includes(id) ? current.filter((p) => p !== id) : [...current, id],
    )

  const createProfile = useMutation({
    mutationFn: async () => {
      const cleanedKey = tmdbKey.trim()
      const resp = await apiFetch('/api/v1/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          display_name: displayName.trim() || 'Me',
          username: 'local',
          region,
          languages,
          tmdb_api_key: cleanedKey || null,
        }),
      })
      const payload = await resp.json().catch(() => null)
      if (!resp.ok) throw new Error(errorMessage(payload))
      return { me: payload as Me, tmdbSaved: cleanedKey.length > 0 }
    },
    onSuccess: ({ me, tmdbSaved }) => {
      setCreatedMe(me)
      setHasTmdb(tmdbSaved)
      queryClient.setQueryData(['me'], me)
      if (tmdbSaved) {
        setStep(2)
      } else {
        queryClient.setQueryData(['setup'], { complete: true, jellyfin_login: false })
        onComplete(me)
      }
    },
  })

  const providersQuery = useQuery({
    queryKey: ['onboarding', 'providers', region],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/streaming/providers', {
        params: { query: { region } },
      })
      if (error) throw new Error(errorMessage(error))
      return data ?? []
    },
    enabled: step === 2 && hasTmdb,
  })

  const saveStreaming = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/me/streaming', {
        body: { region, subscriptions: selectedProviders, show_rent_buy: false },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (updated) => {
      setCreatedMe((prev) => (prev ? { ...prev, ...updated } : prev))
      queryClient.setQueryData<Me | null>(['me'], (prev) => (prev ? { ...prev, ...updated } : prev))
      setStep(3)
    },
  })

  const finishOnboarding = async () => {
    if (hasTmdb) {
      await api.POST('/api/v1/feed/refresh').catch(() => null)
    }
    queryClient.setQueryData(['setup'], { complete: true, jellyfin_login: false })
    queryClient.invalidateQueries({ queryKey: ['feed'] })
    queryClient.invalidateQueries({ queryKey: ['ratings'] })
    if (createdMe) onComplete(createdMe)
  }

  if (step === 3 && createdMe) {
    return (
      <ScrollView style={tw`flex-1 bg-page`} contentContainerStyle={tw`mx-auto w-full max-w-3xl px-4 py-8`}>
        <T style={tw`text-xs font-medium tracking-wide text-accent uppercase`}>Step 3 of 3</T>
        <T accessibilityRole="header" style={tw`mt-1 text-2xl font-semibold text-white`}>
          Rate a few films you’ve seen
        </T>
        <T style={tw`mt-1 text-sm text-white/60`}>
          Tap reactions on {TARGET_STARTER_RATINGS} films so your local taste engine can build a personalised feed
          right away — or skip and import from IMDb, Letterboxd, or Netflix in Settings.
        </T>
        <ColdStartQuickRate
          languages={languages}
          onDone={() => void finishOnboarding()}
          doneLabel="Build my Discover feed"
        />
      </ScrollView>
    )
  }

  return (
    <AuthCard>
      <T style={tw`text-xs font-medium tracking-wide text-accent uppercase`}>
        Step {step} of {tmdbKey.trim() || hasTmdb ? 3 : 1}
      </T>

      {step === 1 ? (
        <View style={tw`mt-2 gap-4`}>
          <View>
            <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
              Set up on this device
            </T>
            <T style={tw`mt-1 text-sm text-white/55`}>
              Everything stays in a private database on your phone — no server or password needed.
            </T>
          </View>

          <Field
            label="Your name (optional)"
            placeholder="Me"
            autoCapitalize="words"
            value={displayName}
            onChangeText={setDisplayName}
          />

          <View>
            <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Region</T>
            <Select
              label="Region"
              value={region}
              options={REGIONS.map((code) => ({ value: code, label: regionName(code) }))}
              onChange={setRegion}
            />
          </View>

          <View>
            <T style={tw`mb-2 text-sm font-medium text-white/80`}>Languages you watch</T>
            <View style={tw`flex-row flex-wrap gap-2`}>
              {LANGUAGES.map((code) => {
                const selected = languages.includes(code)
                return (
                  <Tap
                    key={code}
                    accessibilityState={{ selected }}
                    onPress={() => toggleLanguage(code)}
                    style={[
                      tw`rounded-full border px-3 py-1`,
                      selected ? tw`border-accent bg-accent/15` : tw`border-white/10`,
                    ]}
                  >
                    <T style={[tw`text-sm`, selected ? tw`text-accent-strong` : tw`text-white/65`]}>
                      {languageName(code)}
                    </T>
                  </Tap>
                )
              })}
            </View>
          </View>

          <View style={tw`gap-1`}>
            <Field
              label="Free TMDb API key"
              placeholder="Paste TMDb API key or Read Access Token"
              secureTextEntry
              autoComplete="off"
              value={tmdbKey}
              onChangeText={setTmdbKey}
            />
            <T style={tw`text-xs text-white/50`}>
              Used for movie details and streaming availability. Get a free key at{' '}
              <T
                accessibilityRole="link"
                style={tw`text-xs text-accent underline`}
                onPress={() => void openUrl('https://www.themoviedb.org/settings/api')}
              >
                themoviedb.org/settings/api
              </T>
              . You can also add it later in Settings.
            </T>
          </View>

          {createProfile.error && <ErrorText>{createProfile.error.message}</ErrorText>}
          <Button
            style={tw`w-full`}
            disabled={createProfile.isPending}
            onPress={() => createProfile.mutate()}
          >
            {createProfile.isPending
              ? tmdbKey.trim()
                ? 'Checking TMDb key…'
                : 'Setting up…'
              : tmdbKey.trim()
                ? 'Continue'
                : 'Start without TMDb key'}
          </Button>
        </View>
      ) : (
        <View style={tw`mt-2 gap-5`}>
          <View>
            <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
              Pick your streaming services
            </T>
            <T style={tw`mt-1 text-sm text-white/55`}>
              Discover will highlight films you can actually stream in {regionName(region)}.
            </T>
          </View>

          {providersQuery.isPending ? (
            <View style={tw`items-center py-6`}>
              <Spinner />
            </View>
          ) : providersQuery.error ? (
            <ErrorText>{providersQuery.error.message}</ErrorText>
          ) : (
            <View style={tw`flex-row flex-wrap gap-2`}>
              {(providersQuery.data ?? []).slice(0, 24).map((provider) => {
                const selected = selectedProviders.includes(provider.provider_id)
                return (
                  <Tap
                    key={provider.provider_id}
                    accessibilityState={{ selected }}
                    onPress={() => toggleProvider(provider.provider_id)}
                    style={[
                      tw`flex-row items-center gap-2 rounded-full border px-3 py-1.5`,
                      selected ? tw`border-accent bg-accent/15` : tw`border-white/10 bg-white/5`,
                    ]}
                  >
                    <ProviderLogo path={provider.logo_path} name={provider.name} size={18} />
                    <T style={[tw`text-xs font-medium`, selected ? tw`text-accent-strong` : tw`text-white/80`]}>
                      {provider.name}
                    </T>
                  </Tap>
                )
              })}
            </View>
          )}

          {saveStreaming.error && <ErrorText>{saveStreaming.error.message}</ErrorText>}
          <View style={tw`flex-row gap-2`}>
            <Button variant="ghost" onPress={() => setStep(3)}>
              Skip
            </Button>
            <Button style={tw`flex-1`} disabled={saveStreaming.isPending} onPress={() => saveStreaming.mutate()}>
              {saveStreaming.isPending ? 'Saving…' : 'Continue to starter ratings'}
            </Button>
          </View>
        </View>
      )}

      <T style={tw`mt-6 text-center text-xs text-white/40`}>
        Want to connect to an existing server instead?{' '}
        <T style={tw`text-xs text-accent`} onPress={() => void server.disconnect()}>
          Connect to server
        </T>
      </T>
    </AuthCard>
  )
}

/**
 * Reusable cold-start quick-rate grid: rate 15–20 well-known films across your chosen languages
 * to seed your taste profile right away (used in LocalOnboarding and Discover's low-ratings banner).
 */
export function ColdStartQuickRate({
  languages,
  onDone,
  doneLabel = 'Done',
}: {
  languages?: string[]
  onDone: () => void
  doneLabel?: string
}) {
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [ratedMap, setRatedMap] = useState<Record<number, Reaction>>({})
  const [skippedIds, setSkippedIds] = useState<Set<number>>(new Set())

  const langParam = languages && languages.length > 0 ? languages.join(',') : undefined
  const picksQuery = useQuery({
    queryKey: ['onboarding', 'picks', langParam, page],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/onboarding/picks', {
        params: { query: { languages: langParam, limit: 24, page } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })

  const rateMutation = useMutation({
    mutationFn: async ({ tmdbId, reaction }: { tmdbId: number; reaction: Reaction }) => {
      const { error } = await api.PUT('/api/v1/titles/{tmdb_id}/reaction', {
        params: { path: { tmdb_id: tmdbId } },
        body: { reaction, watched: true, tags: [], note: '' },
      })
      if (error) throw new Error(errorMessage(error))
      return { tmdbId, reaction }
    },
    onMutate: ({ tmdbId, reaction }) => {
      setRatedMap((prev) => ({ ...prev, [tmdbId]: reaction }))
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['ratings'] })
    },
  })

  const localRatedCount = Object.keys(ratedMap).length
  const totalRated = Math.max(picksQuery.data?.rated_count ?? 0, localRatedCount)
  const progressPct = Math.min(100, Math.round((totalRated / TARGET_STARTER_RATINGS) * 100))
  const visibleItems: OnboardingPick[] = (picksQuery.data?.items ?? []).filter(
    (item) => !skippedIds.has(item.tmdb_id),
  )

  return (
    <View style={tw`mt-5 gap-5`}>
      <View style={tw`rounded-xl border border-white/10 bg-white/3 p-4`}>
        <View style={tw`flex-row items-center justify-between gap-3`}>
          <T style={tw`text-sm font-medium text-white`}>
            {totalRated >= TARGET_STARTER_RATINGS
              ? `${totalRated} films rated — ready to personalise!`
              : `${totalRated} of ${TARGET_STARTER_RATINGS} starter ratings`}
          </T>
          <Button onPress={onDone}>
            {totalRated > 0 ? doneLabel : 'Skip for now'}
          </Button>
        </View>
        <View style={tw`mt-3 h-2 w-full overflow-hidden rounded-full bg-white/10`}>
          <View
            style={[
              tw`h-full rounded-full`,
              totalRated >= TARGET_STARTER_RATINGS ? tw`bg-emerald-400` : tw`bg-accent`,
              { width: `${progressPct}%` },
            ]}
          />
        </View>
      </View>

      {picksQuery.isPending ? (
        <View style={tw`items-center py-12`}>
          <Spinner size="large" />
          <T style={tw`mt-3 text-sm text-white/55`}>Finding well-known films in your languages…</T>
        </View>
      ) : picksQuery.error ? (
        <ErrorText>{picksQuery.error.message}</ErrorText>
      ) : (
        <View style={tw`gap-3`}>
          {visibleItems.map((film) => {
            const chosen = ratedMap[film.tmdb_id]
            return (
              <View
                key={film.tmdb_id}
                style={[
                  tw`flex-row gap-3.5 rounded-xl border p-3`,
                  chosen ? tw`border-accent/40 bg-accent/5` : tw`border-white/10 bg-white/3`,
                ]}
              >
                <Poster path={film.poster_path} title={film.title} style={tw`w-16 rounded-lg`} />
                <View style={tw`min-w-0 flex-1 justify-between gap-2`}>
                  <View>
                    <View style={tw`flex-row items-start justify-between gap-2`}>
                      <T numberOfLines={1} style={tw`flex-1 text-sm font-semibold text-white`}>
                        {film.title}
                      </T>
                      {!chosen && (
                        <Tap
                          onPress={() => setSkippedIds((prev) => new Set([...prev, film.tmdb_id]))}
                          style={tw`px-1.5 py-0.5`}
                        >
                          <T style={tw`text-xs text-white/40`}>Unseen</T>
                        </Tap>
                      )}
                    </View>
                    <T style={tw`text-xs text-white/50`}>
                      {[film.year, languageName(film.original_language), film.vote_average ? `★ ${film.vote_average.toFixed(1)}` : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </T>
                  </View>
                  <View style={tw`flex-row flex-wrap gap-1.5`}>
                    {QUICK_REACTIONS.map((rx) => {
                      const active = chosen === rx.value
                      return (
                        <Tap
                          key={rx.value}
                          onPress={() => rateMutation.mutate({ tmdbId: film.tmdb_id, reaction: rx.value })}
                          style={[
                            tw`rounded-lg border px-2.5 py-1`,
                            active ? rx.activeStyle : tw`border-white/10 bg-white/5`,
                          ]}
                        >
                          <T style={[tw`text-xs`, active ? tw`font-semibold text-white` : tw`text-white/75`]}>
                            {rx.short}
                          </T>
                        </Tap>
                      )
                    })}
                  </View>
                </View>
              </View>
            )
          })}
        </View>
      )}

      <View style={tw`flex-row items-center justify-between gap-3 pb-8`}>
        <Button
          variant="ghost"
          style={tw`border border-white/10`}
          disabled={picksQuery.isFetching || page >= 5}
          onPress={() => setPage((p) => Math.min(5, p + 1))}
        >
          {picksQuery.isFetching ? 'Loading…' : page >= 5 ? 'No more pages' : 'Show more films'}
        </Button>
        <Button onPress={onDone}>{totalRated > 0 ? doneLabel : 'Skip for now'}</Button>
      </View>
    </View>
  )
}
