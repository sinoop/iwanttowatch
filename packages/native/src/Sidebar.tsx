import type { Me } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { ScrollView, View } from 'react-native'
import { api, useCapabilities, useChildren, useServerSettings } from './api'
import { useNav } from './nav'
import { usePlatform } from './platform'
import { useServer } from './server'
import {
  HouseholdIcon,
  ImportIcon,
  PlugIcon,
  ServerIcon,
  SettingsSearch,
  SparklesIcon,
  TrashIcon,
  TvIcon,
  UserIcon,
  type IconProps,
} from './settings/SettingsLayout'
import { SETTINGS_SECTIONS, defaultPathForSection, isSectionVisible, visibleSubpages } from './settings/settingsCatalog'
import { TASTE_VIEWS } from './tasteViews'
import { colors, tw } from './tw'
import { Dialog, Icon, Logo, T, Tap } from './ui'

/**
 * The menu the sidebar shows: the app's pages, or one page's submenu. Settings
 * sections with subpages open one level deeper ("settings/profile").
 */
type Level = 'root' | 'taste' | 'settings' | `settings/${string}`

/** Whether the menu at `level` lists the page at `path`. */
function levelHolds(level: Level, path: string) {
  if (level === 'root') return path === '/' || path === '/together'
  if (level === 'taste') return path === '/taste' || path.startsWith('/taste/')
  return path === `/${level}` || path.startsWith(`/${level}/`)
}

function levelFor(path: string, settingsItems: SettingsNavItem[]): Level {
  if (path.startsWith('/taste')) return 'taste'
  const section = path.match(/^\/settings\/([^/]+)/)?.[1]
  if (section) return settingsItems.find((item) => item.id === section)?.subItems ? `settings/${section}` : 'settings'
  if (path.startsWith('/settings')) return 'settings'
  return 'root'
}

export const MENU_ICON = 'M4 6h16M4 12h16M4 18h16'
const MUTED = 'rgba(255,255,255,0.75)'

type RowIcon = (props: IconProps) => ReactNode
const pathIcon =
  (d: string[]): RowIcon =>
  ({ size, color }) => <Icon d={d} size={size} color={color} />

const ICONS = {
  compass: pathIcon(['M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z', 'm16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z']),
  heart: pathIcon([
    'M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z',
  ]),
  gear: pathIcon([
    'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
    'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  ]),
  star: pathIcon([
    'M11.5 2.3a.5.5 0 0 1 1 0l2.3 4.7 5.2.8a.5.5 0 0 1 .3.9l-3.8 3.6.9 5.2a.5.5 0 0 1-.8.5L12 15.6l-4.6 2.4a.5.5 0 0 1-.8-.5l.9-5.2L3.7 8.7a.5.5 0 0 1 .3-.9l5.2-.8z',
  ]),
  zap: pathIcon([
    'M4 14a1 1 0 0 1-.8-1.6l9.9-10.2a.5.5 0 0 1 .9.5l-1.9 6a1 1 0 0 0 .9 1.3h7a1 1 0 0 1 .8 1.6l-9.9 10.2a.5.5 0 0 1-.9-.5l1.9-6a1 1 0 0 0-.9-1.3z',
  ]),
  film: pathIcon([
    'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
    'M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4',
  ]),
}
const TASTE_ICONS: Record<(typeof TASTE_VIEWS)[number]['id'], RowIcon> = { all: ICONS.star, divergent: ICONS.zap, people: ICONS.film }

function StatusBadge({ status, variant = 'neutral' }: { status: string; variant?: 'green' | 'amber' | 'neutral' }) {
  const box = variant === 'green' ? tw`bg-emerald-500/15` : variant === 'amber' ? tw`bg-amber-500/15` : tw`bg-white/10`
  const text = variant === 'green' ? tw`text-emerald-300` : variant === 'amber' ? tw`text-amber-300` : tw`text-white/50`
  return (
    <View style={[tw`rounded-full px-2 py-0.5`, box]}>
      <T style={[tw`text-[10px] font-medium`, { lineHeight: 12 }, text]}>{status}</T>
    </View>
  )
}

interface SettingsSubItem {
  id: string
  label: string
  to: string
  badge?: ReactNode
}

interface SettingsNavItem {
  id: string
  sectionPath: string
  to: string
  label: string
  /** One line under the label: the subpage names, or the section's description. */
  summary: string
  Icon: RowIcon
  badge?: ReactNode
  subItems?: SettingsSubItem[]
}

const SECTION_ICONS: Record<string, RowIcon> = {
  profile: UserIcon,
  imports: ImportIcon,
  streaming: TvIcon,
  household: HouseholdIcon,
  integrations: PlugIcon,
  ai: SparklesIcon,
  declutter: TrashIcon,
  system: ServerIcon,
}

/** The Settings sections for the sidebar, grouped as on the server, with status badges. */
function useSettingsMenu(me: Me): { personal: SettingsNavItem[]; admin: SettingsNavItem[] } {
  const settings = useServerSettings()
  const capabilities = useCapabilities().data

  const tmdbConfigured = settings.data?.tmdb_configured ?? false
  const watchmodeConfigured = settings.data?.watchmode_configured ?? false
  const jellyfinConnected = settings.data?.jellyfin.url !== null && settings.data?.jellyfin.url !== undefined
  const radarrConnected =
    Boolean(settings.data?.radarr.configured) && settings.data?.radarr.url !== null && settings.data?.radarr.url !== undefined
  const imdbEnabled = settings.data?.imdb.enabled ?? false
  const llmActive = (settings.data?.llm.order.length ?? 0) > 0
  const mcpEnabled = settings.data?.mcp_enabled ?? false
  const homeAssistantEnabled = settings.data?.home_assistant_enabled ?? false

  const subBadge = (sectionId: string, subId: string): ReactNode | undefined => {
    if (sectionId === 'integrations') {
      if (subId === 'tmdb') {
        return <StatusBadge status={tmdbConfigured ? 'Connected' : 'Missing'} variant={tmdbConfigured ? 'green' : 'amber'} />
      }
      if (subId === 'watchmode') {
        return <StatusBadge status={watchmodeConfigured ? 'Connected' : 'Optional'} variant={watchmodeConfigured ? 'green' : 'neutral'} />
      }
      if (subId === 'jellyfin') {
        return <StatusBadge status={jellyfinConnected ? 'Connected' : 'Not connected'} variant={jellyfinConnected ? 'green' : 'neutral'} />
      }
      if (subId === 'radarr') {
        return <StatusBadge status={radarrConnected ? 'Connected' : 'Not connected'} variant={radarrConnected ? 'green' : 'neutral'} />
      }
      if (subId === 'imdb') {
        return <StatusBadge status={imdbEnabled ? 'On' : 'Off'} variant={imdbEnabled ? 'green' : 'neutral'} />
      }
      if (subId === 'home-assistant') {
        return <StatusBadge status={homeAssistantEnabled ? 'On' : 'Off'} variant={homeAssistantEnabled ? 'green' : 'neutral'} />
      }
    }
    if (sectionId === 'ai' && subId === 'models') {
      return <StatusBadge status={llmActive ? 'On' : 'Off'} variant={llmActive ? 'green' : 'neutral'} />
    }
    if (sectionId === 'system' && subId === 'mcp') {
      return <StatusBadge status={mcpEnabled ? 'On' : 'Off'} variant={mcpEnabled ? 'green' : 'neutral'} />
    }
    return undefined
  }

  const sectionBadge = (sectionId: string): ReactNode | undefined => {
    if (sectionId === 'integrations' && !tmdbConfigured) {
      return <View accessibilityLabel="TMDb API key required" style={tw`size-2 rounded-full bg-amber-400`} />
    }
    if (sectionId === 'ai') {
      return <StatusBadge status={llmActive ? 'On' : 'Off'} variant={llmActive ? 'green' : 'neutral'} />
    }
    return undefined
  }

  const opts = { isAdmin: me.is_admin, isChild: me.is_child, capabilities }

  const toNavItem = (section: (typeof SETTINGS_SECTIONS)[number]): SettingsNavItem => {
    const subs = visibleSubpages(section, opts)
    return {
      id: section.id,
      sectionPath: `/settings/${section.id}`,
      to: defaultPathForSection(section, opts),
      label: section.title,
      summary: subs.length > 0 ? subs.map((sub) => sub.label).join(', ') : section.description,
      Icon: SECTION_ICONS[section.id] ?? ServerIcon,
      badge: sectionBadge(section.id),
      subItems:
        subs.length > 1
          ? subs.map((sub) => ({
              id: sub.id,
              label: sub.label,
              to: `/settings/${section.id}/${sub.id}`,
              badge: subBadge(section.id, sub.id),
            }))
          : undefined,
    }
  }

  return {
    personal: SETTINGS_SECTIONS.filter((s) => s.group === 'personal' && isSectionVisible(s, opts)).map(toNavItem),
    admin: SETTINGS_SECTIONS.filter((s) => s.group === 'admin' && isSectionVisible(s, opts)).map(toNavItem),
  }
}

function Row({
  icon: RowIconComponent,
  label,
  summary,
  badge,
  active,
  drills,
  onPress,
}: {
  icon?: RowIcon
  label: string
  summary?: string
  badge?: ReactNode
  active: boolean
  drills?: boolean
  onPress: () => void
}) {
  return (
    <Tap
      onPress={onPress}
      accessibilityState={{ selected: active }}
      style={[tw`flex-row items-center gap-3 rounded-2xl px-3 py-2.5`, active && tw`bg-accent/15`]}
      activeStyle={!active && tw`bg-white/5`}
    >
      {RowIconComponent && (
        <View style={[tw`size-[34px] items-center justify-center rounded-full`, active ? tw`bg-accent/20` : { backgroundColor: 'rgba(255,255,255,0.07)' }]}>
          <RowIconComponent size={16} color={active ? colors.accentStrong : MUTED} />
        </View>
      )}
      <View style={tw`min-w-0 flex-1`}>
        <T style={[tw`text-sm font-medium`, active ? tw`text-accent-strong` : tw`text-white/90`]}>{label}</T>
        {summary && (
          <T numberOfLines={1} style={tw`text-xs text-white/55`}>
            {summary}
          </T>
        )}
      </View>
      {badge}
      {drills && <Icon d="m9 18 6-6-6-6" size={16} color="rgba(255,255,255,0.4)" />}
    </Tap>
  )
}

function Group({ label }: { label: string }) {
  return <T style={tw`px-3 pt-3 pb-1.5 text-[11px] font-medium tracking-wider text-white/40 uppercase`}>{label}</T>
}

function BackHeader({ parent, title, onBack }: { parent: string; title: string; onBack: () => void }) {
  return (
    <View style={tw`flex-row items-center gap-2.5 px-1 pt-1`}>
      <Tap
        onPress={onBack}
        accessibilityLabel={`Back to ${parent}`}
        style={[tw`size-[34px] items-center justify-center rounded-full`, { backgroundColor: 'rgba(255,255,255,0.07)' }]}
        activeStyle={{ backgroundColor: 'rgba(255,255,255,0.12)' }}
      >
        <Icon d={['M19 12H5', 'm12 19-7-7 7-7']} size={18} />
      </Tap>
      <View style={tw`min-w-0 flex-1`}>
        <T style={tw`text-[11px] text-white/40`}>{parent}</T>
        <T numberOfLines={1} style={tw`text-base font-semibold text-white`}>
          {title}
        </T>
      </View>
    </View>
  )
}

/**
 * The web app's sidebar (web/src/Sidebar.tsx): one vertical list of pages, where
 * My taste and Settings open their submenus in the same list behind a back arrow.
 * The wide-screen and TV rail and the phone drawer both render it.
 */
export default function Sidebar({
  me,
  onNavigate,
  drillOpensPage = true,
  headerAction,
}: {
  me: Me
  /** Opens a page; the phone drawer also closes. */
  onNavigate: (to: string) => void
  /** Whether opening a submenu also opens its first page, as on wide screens. The phone drawer only drills in. */
  drillOpensPage?: boolean
  /** The ☰ (collapse) or ✕ (close) button beside the logo. */
  headerAction: ReactNode
}) {
  const { path } = useNav()
  const { openUrl } = usePlatform()
  const server = useServer()
  const serverSettings = useServerSettings().data
  const version = serverSettings?.version
  const updateAvailable = Boolean(serverSettings?.update_available && serverSettings?.latest_version)
  const latestVersion = serverSettings?.latest_version
  const latestReleaseUrl = serverSettings?.latest_release_url ?? 'https://github.com/sinoop/iwanttowatch/releases'
  const settingsMenu = useSettingsMenu(me)
  const settingsItems = [...settingsMenu.personal, ...settingsMenu.admin]
  const [menu, setMenu] = useState<{ level: Level; path: string }>(() => ({ level: levelFor(path, settingsItems), path }))
  // A link in a page (say, Discover's "Import ratings") opens that page's submenu.
  // Going back up a level leaves the page where it is, so only a new path moves the menu.
  let level = menu.level
  if (menu.path !== path) {
    if (!levelHolds(level, path)) level = levelFor(path, settingsItems)
    setMenu({ level, path })
  }
  const setLevel = (next: Level) => setMenu({ level: next, path })

  const open = (to: string, next?: Level) => {
    if (next) setLevel(next)
    if (!next || drillOpensPage) onNavigate(to)
  }
  const goHome = () => {
    setLevel('root')
    onNavigate('/')
  }
  const isAt = (to: string) => path === to || (to !== '/' && path.startsWith(`${to}/`))
  const section = level.startsWith('settings/') ? settingsItems.find((item) => `settings/${item.id}` === level) : undefined

  let header: ReactNode = null
  let list: ReactNode
  if (level === 'root') {
    list = (
      <>
        <Row icon={ICONS.compass} label="Discover" summary="Films picked for you" active={path === '/'} onPress={() => open('/')} />
        <Row
          icon={HouseholdIcon}
          label="Watch together"
          summary="Picks everyone will enjoy"
          active={isAt('/together')}
          onPress={() => open('/together')}
        />
        <Row
          icon={ICONS.heart}
          label="My taste"
          summary={TASTE_VIEWS.map((view) => view.label).join(', ')}
          active={isAt('/taste')}
          drills
          onPress={() => open(TASTE_VIEWS[0].to, 'taste')}
        />
        {!me.is_child && (
          <Row
            icon={ICONS.gear}
            label="Settings"
            summary="Profile, imports, streaming, household…"
            active={isAt('/settings')}
            drills
            onPress={() => open(settingsItems[0].to, 'settings')}
          />
        )}
      </>
    )
  } else if (level === 'taste') {
    header = <BackHeader parent="Menu" title="My taste" onBack={() => setLevel('root')} />
    list = TASTE_VIEWS.map((view) => (
      <Row
        key={view.id}
        icon={TASTE_ICONS[view.id]}
        label={view.label}
        summary={view.summary}
        active={view.id === 'all' ? path === '/taste' : isAt(view.to)}
        onPress={() => open(view.to)}
      />
    ))
  } else if (section?.subItems) {
    header = <BackHeader parent="Settings" title={section.label} onBack={() => setLevel('settings')} />
    list = section.subItems.map((sub) => (
      <Row key={sub.id} label={sub.label} badge={sub.badge} active={isAt(sub.to)} onPress={() => open(sub.to)} />
    ))
  } else {
    const sectionRows = (items: SettingsNavItem[]) =>
      items.map((item) => (
        <Row
          key={item.id}
          icon={item.Icon}
          label={item.label}
          summary={item.summary}
          badge={item.badge}
          active={isAt(item.sectionPath)}
          drills={!!item.subItems}
          onPress={() => open(item.to, item.subItems ? `settings/${item.id}` : undefined)}
        />
      ))
    header = (
      <>
        <BackHeader parent="Menu" title="Settings" onBack={() => setLevel('root')} />
        <View style={tw`px-1 pb-1`}>
          <SettingsSearch me={me} onPick={(to) => open(to)} />
        </View>
      </>
    )
    list = (
      <>
        <Group label="Personal" />
        {sectionRows(settingsMenu.personal)}
        {settingsMenu.admin.length > 0 && (
          <>
            <Group label={server.isLocal ? 'App & AI' : 'Server admin'} />
            {sectionRows(settingsMenu.admin)}
          </>
        )}
      </>
    )
  }

  return (
    <View accessibilityRole="menu" accessibilityLabel="Main navigation" style={tw`flex-1`}>
      <View style={tw`flex-row items-center justify-between gap-2 px-4 pt-4 pb-3`}>
        <View style={tw`min-w-0`}>
          <Tap onPress={goHome} accessibilityLabel="Discover" style={tw`rounded-lg`}>
            <Logo />
          </Tap>
          {version && (
            <View style={tw`mt-0.5 ml-[42px] flex-row flex-wrap items-center gap-1.5`}>
              <T
                accessibilityRole="link"
                onPress={() => void openUrl('https://github.com/sinoop/iwanttowatch/releases')}
                style={tw`text-[11px] text-white/40`}
              >
                v{version}
              </T>
              {server.isLocal && (
                <View style={tw`rounded-full bg-accent/15 px-1.5 py-0.5`}>
                  <T style={tw`text-[10px] font-medium text-accent-strong`}>On-device</T>
                </View>
              )}
              {updateAvailable && latestVersion && (
                <Tap
                  accessibilityRole="link"
                  accessibilityLabel={`New version v${latestVersion} available on GitHub`}
                  onPress={() => void openUrl(latestReleaseUrl)}
                  style={tw`flex-row items-center gap-1 rounded-full bg-accent/15 px-1.5 py-0.5`}
                >
                  <View style={tw`h-1.5 w-1.5 rounded-full bg-accent`} />
                  <T style={tw`text-[10px] font-medium text-accent`}>v{latestVersion} available</T>
                </Tap>
              )}
            </View>
          )}
        </View>
        {headerAction}
      </View>
      <ScrollView style={tw`flex-1`} contentContainerStyle={tw`px-2 pb-2`} keyboardShouldPersistTaps="handled">
        {header && <View style={tw`mb-1.5 gap-2 border-b border-white/10 pb-2.5`}>{header}</View>}
        <View key={level} style={tw`gap-0.5`}>
          {list}
        </View>
      </ScrollView>
      <ProfileFooter me={me} />
    </View>
  )
}

/** Who is signed in, the child profile switcher, and Sign out. */
function ProfileFooter({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const server = useServer()
  const children = useChildren()
  const isChild = me.is_child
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
  const kids = children.data ?? []
  const canSwitch = kids.length > 0 || isChild

  const who = (
    <>
      <View style={tw`size-8 items-center justify-center rounded-full bg-accent/20`}>
        <T style={tw`text-sm font-semibold text-accent-strong`}>{me.display_name.charAt(0).toUpperCase()}</T>
      </View>
      <View style={tw`min-w-0 flex-1`}>
        <View style={tw`flex-row items-center gap-1.5`}>
          <T numberOfLines={1} style={tw`shrink text-[13px] font-medium text-white/90`}>
            {me.display_name}
          </T>
          {me.max_certificate && (
            <View style={tw`rounded bg-accent/15 px-1.5 py-0.5`}>
              <T style={tw`text-[10px] font-medium text-accent-strong`}>{me.max_certificate}</T>
            </View>
          )}
        </View>
        {canSwitch && <T style={tw`text-xs text-white/55`}>Switch profile</T>}
      </View>
    </>
  )

  return (
    <View style={tw`flex-row items-center gap-2 border-t border-white/10 px-3 py-2.5`}>
      {canSwitch ? (
        <Tap
          accessibilityLabel="Switch profile"
          onPress={() => setMenuOpen(true)}
          style={tw`min-w-0 flex-1 flex-row items-center gap-2.5 rounded-xl px-1.5 py-1`}
          activeStyle={tw`bg-white/5`}
        >
          {who}
        </Tap>
      ) : (
        <View style={tw`min-w-0 flex-1 flex-row items-center gap-2.5 px-1.5 py-1`}>{who}</View>
      )}
      {!server.isLocal && (
        <Tap onPress={() => logout.mutate()} style={tw`rounded-lg px-2 py-1.5`} activeStyle={tw`bg-white/5`}>
          <T style={tw`text-xs text-white/60`}>Sign out</T>
        </Tap>
      )}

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
