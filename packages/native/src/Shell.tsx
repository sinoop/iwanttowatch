import type { Me } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { ScrollView, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { api, useChildren, useServerSettings } from './api'
import { useNav } from './nav'
import { usePlatform } from './platform'
import HeaderSearch from './Search'
import { useServer } from './server'
import { JustWatchCredit } from './Streaming'
import { colors, tw } from './tw'
import { Button, CHEVRON_DOWN, Dialog, Icon, Logo, SegmentedCapsule, SegmentedTab, T, Tap } from './ui'

const NAV = [
  { to: '/', label: 'Discover' },
  { to: '/together', label: 'Watch together' },
  { to: '/taste', label: 'My taste' },
  { to: '/settings', label: 'Settings' },
]

/** The web app's Shell: header with navigation and profile menu, the page, and the credits footer. */
export default function Shell({ me, children }: { me: Me; children: ReactNode }) {
  const { path, navigate } = useNav()
  const isDiscover = path === '/'
  const queryClient = useQueryClient()
  const settings = useServerSettings()
  const server = useServer()
  const { openUrl } = usePlatform()
  const insets = useSafeAreaInsets()
  const isChild = me.is_child
  const children_ = useChildren()
  const [menuOpen, setMenuOpen] = useState(false)

  const refreshProfile = (next: Me | undefined) => {
    setMenuOpen(false)
    if (next) queryClient.setQueryData(['me'], next)
    for (const key of ['feed', 'ratings', 'persona', 'together', 'title']) {
      queryClient.invalidateQueries({ queryKey: [key] })
    }
  }
  const switchChild = useMutation({
    mutationFn: async (childId: number) =>
      (await api.POST('/api/v1/children/{child_id}/switch', { params: { path: { child_id: childId } } })).data,
    onSuccess: refreshProfile,
  })
  const exitChild = useMutation({
    mutationFn: async () => (await api.POST('/api/v1/children/exit')).data,
    onSuccess: refreshProfile,
  })
  const logout = useMutation({
    mutationFn: () => api.POST('/api/v1/auth/logout'),
    onSuccess: () => queryClient.setQueryData(['me'], null),
  })
  const navItems = isChild ? NAV.filter((item) => item.to !== '/settings') : NAV
  const kids = children_.data ?? []
  const canSwitch = kids.length > 0 || isChild
  const isActive = (to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`))
  const wide = useWindowDimensions().width >= 640
  const nav = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={tw`pb-1 sm:pb-0`}>
      <SegmentedCapsule>
        {navItems.map((item) => (
          <SegmentedTab key={item.to} size="sm" active={isActive(item.to)} onPress={() => navigate(item.to)}>
            {item.label}
          </SegmentedTab>
        ))}
      </SegmentedCapsule>
    </ScrollView>
  )

  return (
    <View style={[tw`flex-1 bg-page`, { paddingTop: insets.top }]}>
      <View style={tw`flex-row flex-wrap items-center gap-x-6 gap-y-2 border-b border-white/10 px-4 py-3 sm:px-6`}>
        <Tap onPress={() => navigate('/')} accessibilityLabel="Discover" style={tw`rounded-lg`}>
          <Logo />
        </Tap>
        {wide && nav}
        {wide && !isDiscover && (
          <View style={tw`min-w-48 flex-1`}>
            <HeaderSearch />
          </View>
        )}
        <View style={tw`ml-auto flex-row items-center gap-2 sm:gap-3`}>
          {canSwitch ? (
            <Tap
              accessibilityLabel="Switch profile"
              onPress={() => setMenuOpen(true)}
              style={tw`flex-row items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5`}
            >
              <T style={tw`text-sm text-white/85`}>{me.display_name}</T>
              {me.max_certificate && (
                <View style={tw`rounded bg-accent/15 px-1.5 py-0.5`}>
                  <T style={tw`text-xs font-medium text-accent-strong`}>{me.max_certificate}</T>
                </View>
              )}
              <Icon d={CHEVRON_DOWN} size={14} color="rgba(255,255,255,0.5)" />
            </Tap>
          ) : (
            <T style={tw`text-sm text-white/75`}>{me.display_name}</T>
          )}
          <Button variant="ghost" onPress={() => logout.mutate()}>
            Sign out
          </Button>
        </View>
        {!wide && !isDiscover && (
          <View style={tw`w-full`}>
            <HeaderSearch />
          </View>
        )}
        {!wide && <View style={tw`w-full`}>{nav}</View>}
      </View>
      <ScrollView style={tw`flex-1`} contentContainerStyle={tw`grow`} keyboardShouldPersistTaps="handled">
        <View style={tw`w-full max-w-5xl self-center px-4 py-10 sm:px-6`}>
          {children}
        </View>
        <View style={[tw`w-full max-w-5xl self-center px-4 pb-8 sm:px-6`, { paddingBottom: 32 + insets.bottom }]}>
          {settings.data && (
            <T style={tw`mb-2 text-xs text-white/35`} onPress={() => void openUrl('https://github.com/sinoop/iwanttowatch/releases')}>
              iWantToWatch v{settings.data.version}
            </T>
          )}
          <T style={tw`text-xs text-white/35`}>
            This product uses the TMDB API but is not endorsed or certified by TMDB. <JustWatchCredit />
            {settings.data?.imdb.enabled && ' Ratings: information courtesy of IMDb. Used with permission.'}
          </T>
          <T style={tw`mt-2 text-xs text-white/35`}>
            Connected to {server.url}.{' '}
            <T style={tw`text-xs text-white/50 underline`} onPress={() => void server.disconnect()}>
              Change server
            </T>
          </T>
        </View>
      </ScrollView>

      <Dialog visible={menuOpen} onClose={() => setMenuOpen(false)} maxWidth={360} label="Switch profile">
        <View style={tw`p-1.5`}>
          {isChild && (
            <Tap
              disabled={exitChild.isPending}
              onPress={() => exitChild.mutate()}
              style={tw`flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-3`}
              activeStyle={tw`bg-white/10`}
            >
              <T style={tw`text-sm font-medium text-accent-strong`}>Back to adult profile</T>
              <T style={tw`text-sm text-accent-strong`}>↩</T>
            </Tap>
          )}
          {kids.length > 0 && (
            <T style={tw`px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-wide text-white/40 uppercase`}>Child profiles</T>
          )}
          {kids.map((child) => {
            const active = isChild && me.id === child.id
            return (
              <Tap
                key={child.id}
                disabled={active || switchChild.isPending}
                onPress={() => switchChild.mutate(child.id)}
                style={[tw`flex-row items-center justify-between gap-2 rounded-lg px-2.5 py-3`, active && tw`bg-accent/15`]}
                activeStyle={tw`bg-white/10`}
              >
                <T numberOfLines={1} style={[tw`text-sm font-medium`, active ? tw`text-accent-strong` : tw`text-white/80`]}>
                  {child.name}
                </T>
                <View style={tw`flex-row items-center gap-1.5`}>
                  {child.max_certificate && (
                    <View style={tw`rounded bg-white/10 px-1.5 py-0.5`}>
                      <T style={tw`text-[10px] text-white/65`}>{child.max_certificate}</T>
                    </View>
                  )}
                  {active && <Icon d="M5 12.5l4.5 4.5L19 7.5" size={14} color={colors.accentStrong} />}
                </View>
              </Tap>
            )
          })}
        </View>
      </Dialog>
    </View>
  )
}
