import type { Me } from '@iwanttowatch/api-client'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect, useState, type ReactNode } from 'react'
import { BackHandler, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useServerSettings } from './api'
import { useNav } from './nav'
import HeaderSearch from './Search'
import { useServer } from './server'
import Sidebar, { MENU_ICON } from './Sidebar'
import { JustWatchCredit } from './Streaming'
import { tw } from './tw'
import { Icon, Logo, SidebarWidth, T, Tap } from './ui'

const COLLAPSED_KEY = 'iwanttowatch.sidebar-collapsed'
const RAIL_WIDTH = 272

/**
 * The web app's Shell: the sidebar (a rail on wide screens and TV, unless collapsed to
 * ☰; a drawer on phones), the page, and the credits footer.
 */
export default function Shell({
  me,
  offlineMessage,
  onRetryConnection,
  children,
}: {
  me: Me
  offlineMessage?: string | null
  onRetryConnection?: () => void
  children: ReactNode
}) {
  const { path, navigate } = useNav()
  const isDiscover = path === '/'
  const settings = useServerSettings()
  const server = useServer()
  const insets = useSafeAreaInsets()
  const wide = useWindowDimensions().width >= 768
  const [collapsed, setCollapsed] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)

  useEffect(() => {
    void AsyncStorage.getItem(COLLAPSED_KEY).then((value) => setCollapsed(value === '1'))
  }, [])
  const setRail = (next: boolean) => {
    setCollapsed(next)
    void AsyncStorage.setItem(COLLAPSED_KEY, next ? '1' : '0')
  }

  // Android's back button closes the drawer before it walks back through pages.
  useEffect(() => {
    if (!drawerOpen) return
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setDrawerOpen(false)
      return true
    })
    return () => sub.remove()
  }, [drawerOpen])

  const iconButton = [tw`size-[34px] items-center justify-center rounded-full`, { backgroundColor: 'rgba(255,255,255,0.07)' }]
  const showRail = wide && !collapsed
  const showBar = !showRail || !isDiscover

  return (
    <View style={tw`flex-1 flex-row bg-page`}>
      {showRail && (
        <View style={[tw`border-r border-white/10`, { width: RAIL_WIDTH, paddingTop: insets.top, paddingBottom: insets.bottom }]}>
          <Sidebar
            me={me}
            onNavigate={navigate}
            headerAction={
              <Tap onPress={() => setRail(true)} accessibilityLabel="Collapse menu" style={iconButton} activeStyle={{ backgroundColor: 'rgba(255,255,255,0.12)' }}>
                <Icon d={MENU_ICON} size={18} />
              </Tap>
            }
          />
        </View>
      )}
      <SidebarWidth.Provider value={showRail ? RAIL_WIDTH : 0}>
        <View style={[tw`flex-1`, { paddingTop: insets.top }]}>
          {offlineMessage && (
            <View style={tw`flex-row items-center justify-between gap-3 border-b border-amber-400/20 bg-amber-500/15 px-4 py-2`}>
              <T style={tw`flex-1 text-xs text-amber-200`}>{offlineMessage}</T>
              {onRetryConnection && (
                <Tap onPress={onRetryConnection} style={tw`rounded-lg bg-amber-400/20 px-2.5 py-1`}>
                  <T style={tw`text-xs font-medium text-amber-100`}>Retry</T>
                </Tap>
              )}
            </View>
          )}
          {showBar && (
            <View style={tw`flex-row flex-wrap items-center gap-3 px-4 pt-4 sm:px-6`}>
              {!showRail && (
                <>
                  <Tap
                    onPress={() => (wide ? setRail(false) : setDrawerOpen(true))}
                    accessibilityLabel="Open menu"
                    style={iconButton}
                    activeStyle={{ backgroundColor: 'rgba(255,255,255,0.12)' }}
                  >
                    <Icon d={MENU_ICON} size={18} />
                  </Tap>
                  <Tap onPress={() => navigate('/')} accessibilityLabel="Discover" style={tw`rounded-lg`}>
                    <Logo />
                  </Tap>
                </>
              )}
              {!isDiscover && (
                <View style={wide ? tw`ml-auto w-80 lg:w-96` : tw`w-full`}>
                  <HeaderSearch />
                </View>
              )}
            </View>
          )}
          <ScrollView style={tw`flex-1`} contentContainerStyle={tw`grow`} keyboardShouldPersistTaps="handled">
            <View style={tw`w-full max-w-5xl self-center px-4 py-8 sm:px-6`}>
              {children}
            </View>
            <View style={[tw`w-full max-w-5xl self-center px-4 pb-8 sm:px-6`, { paddingBottom: 32 + insets.bottom }]}>
              <T style={tw`text-xs text-white/35`}>
                This product uses the TMDB API but is not endorsed or certified by TMDB. <JustWatchCredit />
                {settings.data?.imdb.enabled && ' Ratings: information courtesy of IMDb. Used with permission.'}
              </T>
              <T style={tw`mt-2 text-xs text-white/35`}>
                {server.isLocal ? 'Running locally on this device (no server).' : `Connected to ${server.url}.`}{' '}
                <T style={tw`text-xs text-white/50 underline`} onPress={() => void server.disconnect()}>
                  {server.isLocal ? 'Switch to a server' : 'Change server'}
                </T>
              </T>
            </View>
          </ScrollView>
        </View>
      </SidebarWidth.Provider>

      {drawerOpen && !wide && (
        <View style={StyleSheet.absoluteFill}>
          <Pressable style={[StyleSheet.absoluteFill, tw`bg-black/60`]} onPress={() => setDrawerOpen(false)} accessibilityLabel="Close menu" />
          <View
            style={[
              tw`h-full w-full max-w-sm border-r border-white/10 bg-page`,
              { paddingTop: insets.top, paddingBottom: insets.bottom },
            ]}
          >
            <Sidebar
              me={me}
              onNavigate={(to) => {
                setDrawerOpen(false)
                navigate(to)
              }}
              drillOpensPage={false}
              headerAction={
                <Tap onPress={() => setDrawerOpen(false)} accessibilityLabel="Close menu" style={iconButton} activeStyle={{ backgroundColor: 'rgba(255,255,255,0.12)' }}>
                  <T style={tw`text-base text-white`}>✕</T>
                </Tap>
              }
            />
          </View>
        </View>
      )}
    </View>
  )
}
