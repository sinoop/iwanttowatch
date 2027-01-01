import type { Me, PlatformCount, TitleAvailability } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Image, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg'
import { api, errorMessage, type WatchOn } from './api'
import { usePlatform } from './platform'
import { colors, tw } from './tw'
import { Button, Checkbox, CHEVRON_DOWN, Dialog, ErrorText, Icon, Input, Select, T, Tap } from './ui'

const LOGO_BASE = 'https://image.tmdb.org/t/p/w92'
const SHOWN_AT_FIRST = 18

export function JustWatchCredit({ style }: { style?: StyleProp<TextStyle> }) {
  const { openUrl } = usePlatform()
  return (
    <T style={[tw`text-xs text-white/35`, style]}>
      Streaming availability data from{' '}
      <T style={[tw`text-xs text-white/50 underline`, style]} onPress={() => void openUrl('https://www.justwatch.com')}>
        JustWatch
      </T>
      .
    </T>
  )
}

/** Each person's region and the streaming services they pay for. */
export function StreamingSettings({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const [showAll, setShowAll] = useState(false)
  const [filter, setFilter] = useState('')
  const regions = useQuery({
    queryKey: ['streaming-regions'],
    queryFn: async () => (await api.GET('/api/v1/streaming/regions')).data ?? [],
    staleTime: Infinity,
  })
  const providers = useQuery({
    queryKey: ['streaming-providers', me.region],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/streaming/providers', {
        params: { query: { region: me.region } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    staleTime: Infinity,
  })
  const save = useMutation({
    mutationFn: async (body: { region: string; subscriptions: number[]; show_rent_buy?: boolean }) => {
      const { data, error } = await api.PUT('/api/v1/me/streaming', {
        body: { show_rent_buy: me.show_rent_buy, ...body },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onMutate: (body) => queryClient.setQueryData(['me'], { ...me, ...body }),
    onSuccess: (data) => queryClient.setQueryData(['me'], data),
    onError: () => queryClient.setQueryData(['me'], me),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['availability'] }),
  })
  const toggle = (id: number) =>
    save.mutate({
      region: me.region,
      subscriptions: me.subscriptions.includes(id)
        ? me.subscriptions.filter((s) => s !== id)
        : [...me.subscriptions, id],
      show_rent_buy: me.show_rent_buy,
    })

  const all = providers.data ?? []
  const query = filter.trim().toLowerCase()
  const shown = showAll
    ? all.filter((p) => p.name.toLowerCase().includes(query))
    : all.filter((p, i) => i < SHOWN_AT_FIRST || me.subscriptions.includes(p.provider_id))

  const regionOptions = [
    ...(!regions.data?.some((r) => r.code === me.region) ? [{ value: me.region, label: me.region }] : []),
    ...(regions.data ?? []).map((r) => ({ value: r.code, label: r.name })),
  ]

  return (
    <View style={tw`mt-6 max-w-xl rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T style={tw`font-semibold`}>Your streaming services</T>
        <View style={tw`rounded-full bg-white/10 px-2.5 py-0.5`}>
          <T style={tw`text-xs text-white/60`}>{me.subscriptions.length} selected</T>
        </View>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Pick the services you pay for. Films on them or on your Jellyfin server count as available to watch.
        Free services show only when you pick one in the feed’s filter. Renting and buying don’t count.
      </T>
      <View style={tw`mt-4`}>
        <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Country</T>
        <Select
          label="Country"
          value={me.region}
          options={regionOptions}
          onChange={(region) =>
            save.mutate({ region, subscriptions: me.subscriptions, show_rent_buy: me.show_rent_buy })
          }
        />
      </View>
      <Checkbox
        checked={me.show_rent_buy}
        onChange={(show_rent_buy) =>
          save.mutate({ region: me.region, subscriptions: me.subscriptions, show_rent_buy })
        }
        label="Show Buy and Rent options in film details"
        style={tw`mt-4`}
      />
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
      {providers.error && <ErrorText style={tw`mt-3`}>{providers.error.message}</ErrorText>}
      {showAll && (
        <Input
          value={filter}
          onChangeText={setFilter}
          placeholder="Find a service…"
          accessibilityLabel="Find a streaming service"
          style={tw`mt-4`}
        />
      )}
      <View style={tw`mt-4 flex-row flex-wrap gap-2`}>
        {shown.map((p) => {
          const on = me.subscriptions.includes(p.provider_id)
          return (
            <Tap
              key={p.provider_id}
              accessibilityState={{ selected: on }}
              onPress={() => toggle(p.provider_id)}
              style={[
                tw`flex-row items-center gap-2 rounded-full border py-1 pr-3 pl-1`,
                on ? tw`border-accent bg-accent/15` : tw`border-white/10`,
              ]}
            >
              <ProviderLogo path={p.logo_path} name={p.name} size={24} />
              <T style={[tw`text-sm`, on ? tw`text-accent-strong` : tw`text-white/65`]}>{p.name}</T>
            </Tap>
          )
        })}
      </View>
      {all.length > SHOWN_AT_FIRST && (
        <Button variant="ghost" style={tw`mt-3 self-start px-2`} onPress={() => setShowAll(!showAll)}>
          {showAll ? 'Show fewer' : `Show all ${all.length}`}
        </Button>
      )}
      <JustWatchCredit style={tw`mt-4 text-white/40`} />
    </View>
  )
}

export function StreamingAlertsCard() {
  const { alerts } = usePlatform()
  const [enabled, setEnabled] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [lastChecked, setLastChecked] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!alerts) return
    let active = true
    Promise.all([alerts.isEnabled(), alerts.getLastCheckedAt()])
      .then(([on, checkedAt]) => {
        if (!active) return
        setEnabled(on)
        setLastChecked(checkedAt)
        setLoaded(true)
      })
      .catch(() => {
        if (active) setLoaded(true)
      })
    return () => {
      active = false
    }
  }, [alerts])

  if (!alerts) return null

  const toggleAlerts = async (next: boolean) => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const res = await alerts.setEnabled(next)
      setEnabled(res.enabled)
      if (res.permissionDenied) {
        setError('Notification permission was denied. Enable notifications in your phone settings.')
      } else if (res.enabled) {
        setMessage('Alerts enabled — we will notify you when a shortlisted film becomes streamable.')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const checkNow = async () => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await alerts.checkNow()
      setLastChecked(new Date().toISOString())
      if (result.alerts.length > 0) {
        setMessage(
          `Found ${result.alerts.length} newly streamable film${result.alerts.length === 1 ? '' : 's'}: ${result.alerts
            .map((a) => `${a.title} (${a.newProviders.join(', ')})`)
            .join('; ')}`,
        )
      } else {
        setMessage(`Checked ${result.checked} shortlisted film${result.checked === 1 ? '' : 's'} — no new streaming arrivals yet.`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={tw`mt-6 max-w-xl rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Streaming availability alerts
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Get a local notification on this phone when a film on your shortlist arrives on one of your subscribed streaming
        services.
      </T>
      <Checkbox
        checked={enabled}
        disabled={!loaded || busy}
        onChange={(next) => void toggleAlerts(next)}
        label="Notify when a shortlisted film becomes streamable"
        style={tw`mt-4`}
      />
      {lastChecked && (
        <T style={tw`mt-2 text-xs text-white/45`}>
          Last checked: {new Date(lastChecked).toLocaleString()}
        </T>
      )}
      <View style={tw`mt-4 flex-row flex-wrap items-center gap-3`}>
        <Button
          variant="ghost"
          style={tw`border border-white/10`}
          disabled={busy}
          onPress={() => void checkNow()}
        >
          {busy ? 'Checking…' : 'Check shortlist now'}
        </Button>
      </View>
      {error && <ErrorText style={tw`mt-3`}>{error}</ErrorText>}
      {message && <T style={tw`mt-3 text-sm text-emerald-300`}>{message}</T>}
    </View>
  )
}

export function ProviderLogo({
  path,
  name,
  size = 20,
  rounded,
  style,
}: {
  path: string | null
  name: string
  size?: number
  rounded?: number
  style?: StyleProp<ViewStyle>
}) {
  const [failed, setFailed] = useState(false)
  const radius = rounded ?? 6
  return path && !failed ? (
    <Image
      source={{ uri: LOGO_BASE + path }}
      accessibilityLabel={name}
      onError={() => setFailed(true)}
      style={[{ width: size, height: size, borderRadius: radius }, style as StyleProp<any>]}
    />
  ) : (
    <View
      style={[
        tw`items-center justify-center bg-white/15`,
        { width: size, height: size, borderRadius: radius },
        style,
      ]}
    >
      <T style={tw`text-[10px] font-semibold text-white/80`}>{name.slice(0, 1)}</T>
    </View>
  )
}

const JELLYFIN_PATH =
  'M12 .002C8.826.002-1.398 18.537.16 21.666c1.56 3.129 22.14 3.094 23.682 0S15.177 0 12 0zm7.76 18.949c-1.008 2.028-14.493 2.05-15.514 0C3.224 16.9 9.92 4.755 12.003 4.755c2.081 0 8.77 12.166 7.759 14.196zM12 9.198c-1.054 0-4.446 6.15-3.93 7.189c.518 1.04 7.348 1.027 7.86 0c.511-1.027-2.874-7.19-3.93-7.19z'

/** Official Jellyfin brand logo badge. */
export function JellyfinLogo({ size = 20, rounded = 6 }: { size?: number; rounded?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: rounded, overflow: 'hidden' }}>
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Defs>
          <LinearGradient id="jfGrad" x1="0%" y1="100%" x2="100%" y2="0%">
            <Stop offset="0%" stopColor="#00a4dc" />
            <Stop offset="100%" stopColor="#aa5cc3" />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="24" height="24" rx="4" fill="url(#jfGrad)" />
        <Path d={JELLYFIN_PATH} fill="#fff" transform="translate(3.6 3.6) scale(0.7)" />
      </Svg>
    </View>
  )
}

/** "On Jellyfin" and the logos of services the user can play a title on. */
export function WatchBadges({ availability }: { availability: TitleAvailability | undefined }) {
  if (!availability) return null
  if (availability.in_theaters) {
    return (
      <View style={tw`mt-1.5 flex-row items-center gap-1`}>
        <View style={tw`flex-row items-center gap-1 rounded border border-amber-400/30 bg-amber-400/15 px-1.5 py-0.5`}>
          <T style={tw`text-[11px]`}>🎬</T>
          <T style={tw`text-[11px] font-semibold text-amber-300`}>In Theatres</T>
        </View>
      </View>
    )
  }
  if (!availability.on_jellyfin && availability.offers.length === 0) return null
  return (
    <View style={tw`mt-1.5 flex-row flex-wrap items-center gap-1`}>
      {availability.on_jellyfin && <JellyfinLogo size={20} />}
      {availability.offers.map((offer) => (
        <ProviderLogo
          key={offer.provider_id}
          path={offer.logo_path}
          name={offer.name}
          size={20}
          style={availability.stale ? tw`opacity-50` : undefined}
        />
      ))}
    </View>
  )
}

function PlatformStackIcon({ item }: { item: { key: string; name: string; logo_path: string | null } }) {
  return (
    <View style={[tw`rounded-full border-2 border-[#0c0e13] bg-[#0c0e13]`]}>
      {item.key === 'jellyfin' ? (
        <JellyfinLogo size={18} rounded={9} />
      ) : (
        <ProviderLogo path={item.logo_path} name={item.name} size={18} rounded={9} />
      )}
    </View>
  )
}

/** Picker modal for Jellyfin and each service the listed films can be played on, with stacked icons. */
export function PlatformFilter({
  platforms,
  value,
  onChange,
}: {
  platforms: PlatformCount[]
  value: WatchOn
  onChange: (value: WatchOn) => void
}) {
  const [open, setOpen] = useState(false)
  const [showFree, setShowFree] = useState(false)

  const chosen = Array.isArray(value) ? value : []
  const free = platforms.filter((p) => p.free)
  const shown = [
    ...platforms.filter((p) => !p.free || showFree || chosen.includes(p.key)),
    ...chosen
      .filter((key) => !platforms.some((p) => p.key === key))
      .map((key) => ({ key, name: key === 'jellyfin' ? 'Jellyfin' : 'Service', logo_path: null, count: 0, free: false })),
  ]
  const toggle = (key: string) => {
    const next = chosen.includes(key) ? chosen.filter((k) => k !== key) : [...chosen, key]
    onChange(next.length ? next : 'anywhere')
  }

  const byKey = new Map(shown.map((p) => [p.key, p]))
  const activePlatforms = Array.isArray(value)
    ? chosen.map((k) => byKey.get(k) ?? { key: k, name: k === 'jellyfin' ? 'Jellyfin' : 'Service', logo_path: null, count: 0, free: false })
    : value === 'anywhere'
      ? platforms.filter((p) => !p.free)
      : []

  const label =
    value === 'anywhere'
      ? 'Available to me'
      : value === 'theatrical'
        ? 'In Theatres'
        : value === 'recently_added'
          ? 'Recently added to streaming'
          : value === 'unavailable'
            ? 'Only unavailable to me'
            : value === 'everything'
              ? 'Include unavailable'
              : activePlatforms.length === 1
                ? activePlatforms[0].name
                : `${activePlatforms.length} platforms`

  const active =
    Array.isArray(value) ||
    value === 'everything' ||
    value === 'unavailable' ||
    value === 'theatrical' ||
    value === 'recently_added'

  const presetRow = (key: Exclude<WatchOn, string[]>, text: string, icon?: string) => {
    const selected = value === key
    return (
      <Tap
        key={key}
        accessibilityState={{ selected }}
        onPress={() => {
          onChange(key)
          setOpen(false)
        }}
        style={[tw`flex-row items-center justify-between rounded-lg px-3 py-2.5`, selected && tw`bg-accent/15`]}
        activeStyle={tw`bg-white/5`}
      >
        <View style={tw`flex-row items-center gap-2`}>
          {icon && <T style={tw`text-sm`}>{icon}</T>}
          <T style={[tw`text-sm`, selected ? tw`text-accent-strong font-medium` : tw`text-white/75`]}>{text}</T>
        </View>
        {selected && <Icon d="M5 12.5l4.5 4.5L19 7.5" size={14} color={colors.accentStrong} />}
      </Tap>
    )
  }

  return (
    <>
      <Tap
        accessibilityLabel={`Where to watch: ${label}`}
        onPress={() => setOpen(true)}
        style={[
          tw`flex-row items-center gap-2 rounded-lg border px-3 py-1.5`,
          active ? tw`border-accent/60 bg-accent/10` : tw`border-white/10 bg-black/30`,
        ]}
      >
        {activePlatforms.length > 0 && (
          <View style={tw`flex-row items-center`}>
            {activePlatforms.slice(0, 4).map((p, idx) => (
              <View key={p.key} style={idx > 0 ? { marginLeft: -6 } : undefined}>
                <PlatformStackIcon item={p} />
              </View>
            ))}
            {activePlatforms.length > 4 && (
              <View style={[tw`size-5 items-center justify-center rounded-full border-2 border-[#0c0e13] bg-white/15`, { marginLeft: -6 }]}>
                <T style={tw`text-[9px] font-medium text-white/85`}>+{activePlatforms.length - 4}</T>
              </View>
            )}
          </View>
        )}
        {value === 'theatrical' && <T style={tw`text-sm`}>🎬</T>}
        {value === 'recently_added' && <T style={tw`text-sm`}>✨</T>}
        <T style={[tw`text-sm`, active ? tw`text-accent-strong` : tw`text-white/80`]}>{label}</T>
        <Icon d={CHEVRON_DOWN} size={14} color="rgba(255,255,255,0.5)" />
      </Tap>

      <Dialog visible={open} onClose={() => setOpen(false)} maxWidth={380} label="Where to watch">
        <View style={tw`p-2`}>
          <T style={tw`px-3 pt-2 pb-1 text-[11px] font-medium tracking-wide text-white/40 uppercase`}>
            Where to watch
          </T>
          {presetRow('anywhere', 'Available to me')}
          {presetRow('theatrical', 'In Theatres', '🎬')}
          {presetRow('recently_added', 'Recently added to streaming', '✨')}
          {presetRow('unavailable', 'Only unavailable to me')}
          {presetRow('everything', 'Include unavailable')}
          {(shown.length > 0 || free.length > 0) && <View style={tw`my-1.5 border-t border-white/10`} />}
          {shown.map((p) => {
            const on = chosen.includes(p.key)
            return (
              <Tap
                key={p.key}
                accessibilityState={{ selected: on }}
                onPress={() => toggle(p.key)}
                style={[tw`flex-row items-center gap-2.5 rounded-lg px-3 py-2.5`, on && tw`bg-accent/15`]}
                activeStyle={tw`bg-white/5`}
              >
                {p.key === 'jellyfin' ? (
                  <JellyfinLogo size={18} rounded={4} />
                ) : (
                  <ProviderLogo path={p.logo_path} name={p.name} size={18} rounded={4} />
                )}
                <T numberOfLines={1} style={[tw`flex-1 text-sm`, on ? tw`text-accent-strong font-medium` : tw`text-white/75`]}>
                  {p.name}
                </T>
                <T style={tw`text-xs text-white/50`}>{p.count}</T>
                {on && <Icon d="M5 12.5l4.5 4.5L19 7.5" size={14} color={colors.accentStrong} />}
              </Tap>
            )
          })}
          {free.length > 0 && (
            <Tap
              onPress={() => setShowFree(!showFree)}
              style={tw`mt-1 rounded-lg border border-dashed border-white/15 px-3 py-2`}
            >
              <T style={tw`text-xs text-white/60`}>
                {showFree ? 'Hide free services' : `Show free services (${free.length})`}
              </T>
            </Tap>
          )}
        </View>
      </Dialog>
    </>
  )
}
