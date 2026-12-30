import type { Me, TogetherOptions } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, copyToClipboard, errorMessage, serverUrl, useCapabilities } from '../api'
import { downloadAndShare } from '../files'
import { languageName } from '../intl'
import { JellyfinAccount } from '../JellyfinSettings'
import { Link } from '../nav'
import { colors, tw } from '../tw'
import { Button, ErrorText, Field, Input, Select, T, Tap } from '../ui'
import { GradientFill, ToggleSwitch, mono } from './SettingsLayout'

const THIS_YEAR = new Date().getFullYear()
const COMMON_LANGUAGES = ['ml', 'en', 'hi', 'ta', 'te', 'kn', 'bn', 'mr', 'ko', 'ja', 'fr', 'es', 'it', 'de', 'zh', 'ar', 'pt', 'ru']

function displayLanguage(code: string): string {
  try {
    return languageName(code) ?? code.toUpperCase()
  } catch {
    return code.toUpperCase()
  }
}

export function ProfileSettings({ me, subsection = 'languages' }: { me: Me; subsection?: string }) {
  const capabilities = useCapabilities().data
  if (subsection === 'default-feed') {
    return (
      <View style={tw`gap-6`}>
        <DefaultContentFilter me={me} />
        <RecentlyAddedDays me={me} />
        {capabilities?.jellyfin !== false && <ContinueWatchingPreference me={me} />}
      </View>
    )
  }
  if (subsection === 'birth-year') {
    return <BirthYear me={me} />
  }
  if (subsection === 'jellyfin-account') {
    return <JellyfinAccount />
  }
  if (subsection === 'taste-profile' && !me.is_child) {
    return <TastePersonaCard />
  }
  if (subsection === 'share-taste' && !me.is_child) {
    return <ShareTasteSection />
  }
  return <LanguagePreferences me={me} />
}

function LanguagePreferences({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [languages, setLanguages] = useState<string[]>(me.languages ?? [])
  const [customCode, setCustomCode] = useState('')
  const [codeError, setCodeError] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: async (nextLanguages: string[]) => {
      const { data, error } = await api.PUT('/api/v1/me/profile', {
        body: { languages: nextLanguages },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data)
      setLanguages(data.languages ?? [])
      for (const key of ['feed', 'together']) queryClient.invalidateQueries({ queryKey: [key] })
    },
  })

  const dirty = JSON.stringify(languages) !== JSON.stringify(me.languages ?? [])
  const availableQuickAdd = COMMON_LANGUAGES.filter((code) => !languages.includes(code))

  const addLanguage = (code: string) => {
    const normalized = code.trim().toLowerCase()
    if (!/^[a-z]{2,3}$/.test(normalized)) {
      setCodeError('Enter a 2- or 3-letter ISO language code (e.g. ml, en, ja).')
      return
    }
    setCodeError(null)
    if (!languages.includes(normalized)) {
      setLanguages((current) => [...current, normalized])
    }
    setCustomCode('')
  }

  const removeLanguage = (code: string) => {
    setLanguages((current) => current.filter((c) => c !== code))
  }

  const moveLanguage = (index: number, delta: -1 | 1) => {
    setLanguages((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  const addDisabled = !customCode.trim() || save.isPending || languages.length >= 20

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Languages
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Order the languages you watch by preference. These languages are included in your recommendations and in “In
        Theatres” discovery so regional cinema isn’t drowned out by global popularity.
      </T>

      {languages.length > 0 ? (
        <View accessibilityLabel="Preferred languages" style={tw`mt-4 gap-2`}>
          {languages.map((code, index) => {
            const label = displayLanguage(code)
            return (
              <View
                key={code}
                style={tw`flex-row items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/30 px-3 py-2`}
              >
                <View style={tw`min-w-0 shrink flex-row items-center gap-2.5`}>
                  <T style={tw`w-5 text-xs font-medium text-white/40`}>{index + 1}.</T>
                  <T numberOfLines={1} style={tw`shrink text-sm font-medium text-white`}>
                    {label}
                  </T>
                  <View style={tw`rounded bg-white/10 px-1.5 py-0.5`}>
                    <T style={[tw`text-xs text-white/60`, mono]}>{code}</T>
                  </View>
                </View>
                <View style={tw`flex-row items-center gap-1`}>
                  <Button
                    variant="ghost"
                    style={tw`px-2 py-1`}
                    textStyle={tw`text-xs`}
                    onPress={() => moveLanguage(index, -1)}
                    disabled={index === 0 || save.isPending}
                    accessibilityLabel={`Move ${label} up`}
                  >
                    ↑
                  </Button>
                  <Button
                    variant="ghost"
                    style={tw`px-2 py-1`}
                    textStyle={tw`text-xs`}
                    onPress={() => moveLanguage(index, 1)}
                    disabled={index === languages.length - 1 || save.isPending}
                    accessibilityLabel={`Move ${label} down`}
                  >
                    ↓
                  </Button>
                  <Button
                    variant="ghost"
                    style={tw`px-2 py-1`}
                    textStyle={tw`text-xs text-white/60`}
                    onPress={() => removeLanguage(code)}
                    disabled={save.isPending}
                    accessibilityLabel={`Remove ${label}`}
                  >
                    Remove
                  </Button>
                </View>
              </View>
            )
          })}
        </View>
      ) : (
        <T style={tw`mt-4 text-sm text-white/50`}>
          No preferred languages selected yet. Add languages below to include them in your feeds.
        </T>
      )}

      {availableQuickAdd.length > 0 && (
        <View style={tw`mt-4`}>
          <T style={tw`mb-2 text-xs font-medium text-white/60`}>Quick add</T>
          <View style={tw`flex-row flex-wrap gap-2`}>
            {availableQuickAdd.map((code) => {
              const disabled = save.isPending || languages.length >= 20
              return (
                <Tap
                  key={code}
                  onPress={() => addLanguage(code)}
                  disabled={disabled}
                  style={[tw`rounded-full border border-white/10 px-3 py-1`, disabled && tw`opacity-40`]}
                  activeStyle={tw`border-accent/60`}
                >
                  <T style={tw`text-xs text-white/75`}>+ {displayLanguage(code)}</T>
                </Tap>
              )
            })}
          </View>
        </View>
      )}

      <View style={tw`mt-4 flex-row flex-wrap items-end gap-2`}>
        <Field
          style={tw`w-44`}
          label="Add by ISO code"
          placeholder="e.g. pa, gu, tr"
          maxLength={3}
          value={customCode}
          onChangeText={(v) => {
            setCustomCode(v)
            if (codeError) setCodeError(null)
          }}
          onSubmitEditing={() => !addDisabled && addLanguage(customCode)}
          returnKeyType="done"
        />
        <Button variant="ghost" disabled={addDisabled} onPress={() => addLanguage(customCode)}>
          Add
        </Button>
      </View>
      {codeError && <ErrorText style={tw`mt-2`}>{codeError}</ErrorText>}

      <View style={tw`mt-4 flex-row flex-wrap items-center gap-3`}>
        <Button onPress={() => save.mutate(languages)} disabled={!dirty || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
        {dirty && (
          <Button variant="ghost" onPress={() => setLanguages(me.languages ?? [])} disabled={save.isPending}>
            Reset
          </Button>
        )}
        {save.isSuccess && !dirty && (
          <T accessibilityLiveRegion="polite" style={tw`text-sm text-emerald-300`}>
            Saved. Your feeds will refresh with your updated languages.
          </T>
        )}
      </View>
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
    </View>
  )
}

const CONTENT_TYPES = [
  { value: 'movies', label: 'Movies only (exclude stand-up, concerts, shorts)' },
  { value: 'standup', label: 'Stand-up comedy' },
  { value: 'concerts', label: 'Concerts & Live' },
  { value: 'all', label: 'All content' },
]

function DefaultContentFilter({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [contentType, setContentType] = useState(me.default_content_type ?? 'movies')
  const save = useMutation({
    mutationFn: async (default_content_type: string) => {
      const { data, error } = await api.PUT('/api/v1/me/profile', { body: { default_content_type } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data)
      setContentType(data.default_content_type ?? 'movies')
      for (const key of ['feed', 'together']) queryClient.invalidateQueries({ queryKey: [key] })
    },
  })

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Default feed content
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Choose what category Discover displays by default. “Movies only” excludes stand-up comedy specials, concerts,
        making-of featurettes, and short films. You can still switch categories at any time using the Discover filter bar.
      </T>
      <View style={tw`mt-4 flex-row flex-wrap items-center gap-3`}>
        <Select
          label="Default feed content"
          value={contentType}
          options={CONTENT_TYPES}
          onChange={(val) => {
            setContentType(val)
            save.mutate(val)
          }}
          disabled={save.isPending}
          style={tw`py-1.5`}
        />
        {save.isPending && <T style={tw`text-xs text-white/50`}>Saving…</T>}
        {save.isSuccess && <T style={tw`text-xs text-emerald-300`}>Saved.</T>}
      </View>
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
    </View>
  )
}

function BirthYear({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [year, setYear] = useState(me.birth_year?.toString() ?? '')
  const save = useMutation({
    mutationFn: async (birth_year: number | null) => {
      const { data, error } = await api.PUT('/api/v1/me/profile', { body: { birth_year } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data)
      setYear(data.birth_year?.toString() ?? '')
      for (const key of ['feed', 'together']) queryClient.invalidateQueries({ queryKey: [key] })
    },
  })
  const parsed = Number(year)
  const valid = year === '' || (Number.isInteger(parsed) && parsed >= 1900 && parsed <= THIS_YEAR)
  const unchanged = year === (me.birth_year?.toString() ?? '')
  const submit = () => {
    if (!valid || save.isPending || unchanged) return
    save.mutate(year ? Number(year) : null)
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Birth year
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Optional. Films from before you were born get a slightly lower match, more the older they are, unless you’ve
        liked films that old. It stays on this server: it isn’t sent to the AI or included in shared taste links.
      </T>
      <View style={tw`mt-4 flex-row items-end gap-3`}>
        <Field
          style={tw`w-36`}
          label="Year"
          keyboardType="number-pad"
          maxLength={4}
          placeholder="e.g. 1985"
          value={year}
          onChangeText={(v) => setYear(v.replace(/[^0-9]/g, ''))}
          onSubmitEditing={submit}
        />
        <Button onPress={submit} disabled={save.isPending || unchanged || !valid}>
          Save
        </Button>
        {me.birth_year != null && (
          <Button variant="ghost" onPress={() => save.mutate(null)} disabled={save.isPending}>
            Remove
          </Button>
        )}
      </View>
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
      {save.isSuccess && (
        <T accessibilityLiveRegion="polite" style={tw`mt-3 text-sm text-emerald-300`}>
          {save.data.birth_year ? 'Saved.' : 'Removed.'} Your feed will re-rank in a few seconds.
        </T>
      )}
    </View>
  )
}

function TastePersonaCard() {
  const queryClient = useQueryClient()
  const persona = useQuery({
    queryKey: ['persona'],
    queryFn: async () => (await api.GET('/api/v1/me/persona')).data ?? null,
    refetchInterval: (query) => (query.state.data?.refreshing ? 2000 : false),
  })
  const write = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/me/persona')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => queryClient.setQueryData(['persona'], data),
  })
  const p = persona.data
  if (persona.isPending) {
    return (
      <View style={tw`rounded-xl border border-white/10 p-5`}>
        <T style={tw`text-sm text-white/60`}>Loading taste profile…</T>
      </View>
    )
  }
  if (!p) return null
  const writing = write.isPending || p.refreshing
  const enough = p.current_ratings >= p.min_ratings
  const newRatings = p.current_ratings - p.based_on_ratings

  if (!p.text && p.refreshing) {
    return (
      <View style={tw`rounded-xl border border-dashed border-white/15 p-5`}>
        <T style={tw`text-sm text-white/60`}>Summing up your taste…</T>
      </View>
    )
  }

  if (!p.text) {
    return (
      <View style={tw`rounded-xl border border-dashed border-white/15 p-5`}>
        <T accessibilityRole="header" style={tw`mb-2 font-semibold text-white`}>
          Taste profile
        </T>
        {!p.llm_configured ? (
          <T style={tw`text-sm text-white/60`}>
            Connect Ollama or Gemini in{' '}
            <Link to="/settings/ai" style={tw`text-sm text-accent`}>
              AI &amp; LLM
            </Link>{' '}
            to get a short AI-written summary of your taste.
          </T>
        ) : !enough ? (
          <T style={tw`text-sm text-white/60`}>Rate at least {p.min_ratings} movies and iWantToWatch will sum up your taste.</T>
        ) : (
          <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
            <T style={tw`text-sm text-white/60`}>Ready to sum up your taste.</T>
            <Button onPress={() => write.mutate()} disabled={write.isPending}>
              {write.isPending ? 'Writing…' : 'Sum up my taste'}
            </Button>
          </View>
        )}
        {write.error && <ErrorText style={tw`mt-3`}>{write.error.message}</ErrorText>}
      </View>
    )
  }

  return (
    <View style={tw`overflow-hidden rounded-xl border border-accent/25 p-5 sm:p-6`}>
      <GradientFill from={colors.accent} opacity={0.1} />
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T style={tw`text-xs font-medium tracking-wide text-accent uppercase`}>Your taste in brief</T>
        <View style={tw`rounded-full bg-accent/20 px-2.5 py-0.5`}>
          <T style={tw`text-xs font-medium text-accent-strong`}>AI Summary</T>
        </View>
      </View>
      <T style={[tw`mt-3 max-w-2xl text-lg leading-relaxed`, writing && tw`opacity-50`]}>{p.text}</T>
      <View style={tw`mt-4 flex-row flex-wrap items-center gap-x-4 gap-y-2`}>
        <T style={tw`text-sm text-white/50`}>
          Based on {p.based_on_ratings} ratings
          {newRatings > 0 && ` · ${newRatings} new since`}
        </T>
        {p.llm_configured && (
          <Button variant="ghost" onPress={() => write.mutate()} disabled={writing}>
            {writing ? 'Writing… a local model can take a minute' : 'Write a new one'}
          </Button>
        )}
      </View>
      {write.error && <ErrorText style={tw`mt-3`}>{write.error.message}</ErrorText>}
    </View>
  )
}

function ShareTasteSection() {
  const options = useQuery({
    queryKey: ['together', 'options'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/together')
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const share = options.data?.share
  if (!share) return null

  return <ShareTaste share={share} />
}

function ShareTaste({ share }: { share: TogetherOptions['share'] }) {
  const queryClient = useQueryClient()
  const capabilities = useCapabilities().data
  const canShareLink = capabilities?.guest_vote_links !== false
  const [copied, setCopied] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const done = () => {
    setCopied(false)
    queryClient.invalidateQueries({ queryKey: ['together', 'options'] })
  }
  const create = useMutation({ mutationFn: () => api.POST('/api/v1/me/share'), onSettled: done })
  const revoke = useMutation({ mutationFn: () => api.DELETE('/api/v1/me/share'), onSettled: done })
  const link = share.token ? `${serverUrl()}/api/v1/shared/${share.token}` : null

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Share your taste
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Friends on other iWantToWatch servers can add you to their group picks. This shares only which films you’ve
        seen and how much you liked them, not your name or account.
      </T>

      <T style={tw`mt-5 text-sm font-medium text-white/80`}>Taste card</T>
      <T style={tw`mt-1 text-sm text-white/60`}>
        A small file to send by WhatsApp or email. Works from any home network; send a new one when you’ve rated more.
        Once sent, it can’t be revoked.
      </T>
      <Button
        style={tw`mt-3 self-start`}
        onPress={() => {
          setDownloadError(null)
          downloadAndShare('/api/v1/me/taste-card', 'taste-card.json').catch((e: Error) => setDownloadError(e.message))
        }}
      >
        Download taste card
      </Button>
      {downloadError && <ErrorText style={tw`mt-3`}>{downloadError}</ErrorText>}

      {canShareLink && (
        <>
          <T style={tw`mt-6 text-sm font-medium text-white/80`}>Share link</T>
          <T style={tw`mt-1 text-sm text-white/60`}>
            Stays up to date and can be revoked any time, but your friend’s server must be able to reach this one, such as
            through a domain or Tailscale.
          </T>
          {link ? (
            <>
              <View style={tw`mt-3 flex-row gap-2`}>
                <Input
                  editable={false}
                  selectTextOnFocus
                  value={link}
                  accessibilityLabel="Your share link"
                  style={tw`min-w-0 flex-1 text-white/80`}
                />
                <Button
                  onPress={() => {
                    void copyToClipboard(link).then((ok) => {
                      if (ok) setCopied(true)
                    })
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </View>
              <View style={tw`mt-2 flex-row gap-2`}>
                <Button variant="ghost" style={tw`px-2`} textStyle={tw`text-xs`} onPress={() => create.mutate()} disabled={create.isPending}>
                  New link
                </Button>
                <Button
                  variant="ghost"
                  style={tw`px-2`}
                  textStyle={tw`text-xs text-white/60`}
                  onPress={() => revoke.mutate()}
                  disabled={revoke.isPending}
                >
                  Revoke
                </Button>
              </View>
            </>
          ) : (
            <View style={tw`mt-3 flex-row`}>
              <Button onPress={() => create.mutate()} disabled={create.isPending}>
                {create.isPending ? 'Creating…' : 'Create share link'}
              </Button>
            </View>
          )}
        </>
      )}
    </View>
  )
}

function ContinueWatchingPreference({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [enabled, setEnabled] = useState(me.show_continue_watching)
  const save = useMutation({
    mutationFn: async (show_continue_watching: boolean) => {
      const { data, error } = await api.PUT('/api/v1/me/profile', { body: { show_continue_watching } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data)
      setEnabled(data.show_continue_watching)
      queryClient.invalidateQueries({ queryKey: ['jellyfin', 'in-progress'] })
    },
  })

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <View style={tw`shrink`}>
          <T accessibilityRole="header" style={tw`font-semibold text-white`}>
            Continue Watching shelf
          </T>
          <T style={tw`mt-1 text-sm text-white/60`}>
            Show movies you are currently watching on Jellyfin in a dedicated shelf on the Discover page.
          </T>
        </View>
        <ToggleSwitch
          label="Continue Watching shelf"
          checked={enabled}
          onChange={(val) => {
            setEnabled(val)
            save.mutate(val)
          }}
          disabled={save.isPending}
        />
      </View>
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
    </View>
  )
}

const RECENT_DAYS = [
  { value: 3, label: 'Past 3 days' },
  { value: 7, label: 'Past 7 days (default)' },
  { value: 14, label: 'Past 14 days' },
  { value: 30, label: 'Past 30 days' },
]

function RecentlyAddedDays({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [days, setDays] = useState(me.recently_added_days ?? 7)
  const save = useMutation({
    mutationFn: async (recently_added_days: number) => {
      const { data, error } = await api.PUT('/api/v1/me/profile', { body: { recently_added_days } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['me'], data)
      setDays(data.recently_added_days ?? 7)
      queryClient.invalidateQueries({ queryKey: ['feed'] })
    },
  })

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Recently added to streaming window
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        How many days back the “Recently added to streaming” filter on Discover looks for new digital releases. Refresh that
        filter on Discover after changing this to rebuild the list.
      </T>
      <View style={tw`mt-4 flex-row flex-wrap items-center gap-3`}>
        <Select
          label="Recently added to streaming window"
          value={days}
          options={RECENT_DAYS}
          onChange={(val) => {
            setDays(val)
            save.mutate(val)
          }}
          disabled={save.isPending}
          style={tw`py-1.5`}
        />
        {save.isPending && <T style={tw`text-xs text-white/50`}>Saving…</T>}
        {save.isSuccess && <T style={tw`text-xs text-emerald-300`}>Saved.</T>}
      </View>
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
    </View>
  )
}
