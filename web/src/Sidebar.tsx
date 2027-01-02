import type { Me } from '@iwanttowatch/api-client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { api, useChildren, useServerSettings } from './api'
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
} from './settings/SettingsLayout'
import { SETTINGS_SECTIONS, defaultPathForSection, visibleSubpages } from './settings/settingsCatalog'
import { TASTE_VIEWS } from './tasteViews'
import { Logo } from './ui'

function StatusBadge({
  status,
  variant = 'neutral',
}: {
  status: string
  variant?: 'green' | 'amber' | 'neutral'
}) {
  const color =
    variant === 'green'
      ? 'bg-emerald-500/15 text-emerald-300'
      : variant === 'amber'
        ? 'bg-amber-500/15 text-amber-300'
        : 'bg-white/10 text-white/50'

  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium leading-none ${color}`}>{status}</span>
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
  icon: ReactNode
  badge?: ReactNode
  subItems?: SettingsSubItem[]
}

const SECTION_ICONS: Record<string, ReactNode> = {
  profile: <UserIcon />,
  imports: <ImportIcon />,
  streaming: <TvIcon />,
  household: <HouseholdIcon />,
  integrations: <PlugIcon />,
  ai: <SparklesIcon />,
  declutter: <TrashIcon />,
  system: <ServerIcon />,
}

/** The Settings sections for the app sidebar, grouped as on the server, with status badges. */
function useSettingsMenu(me: Me): { personal: SettingsNavItem[]; admin: SettingsNavItem[] } {
  const settings = useServerSettings()

  const tmdbConfigured = settings.data?.tmdb_configured ?? false
  const watchmodeConfigured = settings.data?.watchmode_configured ?? false
  const jellyfinConnected = settings.data?.jellyfin.url !== null && settings.data?.jellyfin.url !== undefined
  const radarrConnected =
    Boolean(settings.data?.radarr.configured) &&
    settings.data?.radarr.url !== null &&
    settings.data?.radarr.url !== undefined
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
      return <span className="size-2 rounded-full bg-amber-400" title="TMDb API key required" />
    }
    if (sectionId === 'ai') {
      return <StatusBadge status={llmActive ? 'On' : 'Off'} variant={llmActive ? 'green' : 'neutral'} />
    }
    return undefined
  }

  const opts = { isAdmin: me.is_admin, isChild: me.is_child }

  const toNavItem = (section: (typeof SETTINGS_SECTIONS)[number]): SettingsNavItem => {
    const subs = visibleSubpages(section, opts)
    return {
      id: section.id,
      sectionPath: `/settings/${section.id}`,
      to: defaultPathForSection(section, opts),
      label: section.title,
      summary: subs.length > 0 ? subs.map((sub) => sub.label).join(', ') : section.description,
      icon: SECTION_ICONS[section.id] ?? <ServerIcon />,
      badge: sectionBadge(section.id),
      subItems:
        subs.length > 0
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
    personal: SETTINGS_SECTIONS.filter((s) => s.group === 'personal').map(toNavItem),
    admin: me.is_admin ? SETTINGS_SECTIONS.filter((s) => s.group === 'admin').map(toNavItem) : [],
  }
}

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

function Svg({ children, className = 'size-[17px]' }: { children: ReactNode; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  )
}

export function MenuIcon({ className = 'size-[18px]' }: { className?: string }) {
  return (
    <Svg className={className}>
      <path d="M4 6h16M4 12h16M4 18h16" />
    </Svg>
  )
}

const ICONS = {
  compass: (
    <Svg>
      <circle cx="12" cy="12" r="10" />
      <path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z" />
    </Svg>
  ),
  heart: (
    <Svg>
      <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
    </Svg>
  ),
  gear: (
    <Svg>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  ),
  star: (
    <Svg>
      <path d="M11.5 2.3a.5.5 0 0 1 1 0l2.3 4.7 5.2.8a.5.5 0 0 1 .3.9l-3.8 3.6.9 5.2a.5.5 0 0 1-.8.5L12 15.6l-4.6 2.4a.5.5 0 0 1-.8-.5l.9-5.2L3.7 8.7a.5.5 0 0 1 .3-.9l5.2-.8z" />
    </Svg>
  ),
  zap: (
    <Svg>
      <path d="M4 14a1 1 0 0 1-.8-1.6l9.9-10.2a.5.5 0 0 1 .9.5l-1.9 6a1 1 0 0 0 .9 1.3h7a1 1 0 0 1 .8 1.6l-9.9 10.2a.5.5 0 0 1-.9-.5l1.9-6a1 1 0 0 0-.9-1.3z" />
    </Svg>
  ),
  film: (
    <Svg>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18M17 7.5h4M17 16.5h4" />
    </Svg>
  ),
}
const TASTE_ICONS = { all: ICONS.star, divergent: ICONS.zap, people: ICONS.film }

function Row({
  icon,
  label,
  summary,
  badge,
  active,
  drills,
  onClick,
}: {
  icon?: ReactNode
  label: string
  summary?: string
  badge?: ReactNode
  active: boolean
  drills?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none ${
        active ? 'bg-accent/15' : 'hover:bg-white/5'
      }`}
    >
      {icon && (
        <span
          className={`grid size-[34px] shrink-0 place-items-center rounded-full [&>svg]:size-4 ${
            active ? 'bg-accent/20 text-accent-strong' : 'bg-white/[0.07] text-white/75'
          }`}
        >
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-medium ${active ? 'text-accent-strong' : 'text-white/90'}`}>{label}</span>
        {summary && <span className="block truncate text-xs text-white/55">{summary}</span>}
      </span>
      {badge}
      {drills && (
        <Svg className="size-4 shrink-0 text-white/40">
          <path d="m9 18 6-6-6-6" />
        </Svg>
      )}
    </button>
  )
}

function Group({ label }: { label: string }) {
  return <p className="px-3 pt-3 pb-1.5 text-[11px] font-medium tracking-wider text-white/40 uppercase">{label}</p>
}

/**
 * The app's navigation, Android Settings style: one vertical list of pages, where
 * My taste and Settings open their submenus in the same list behind a back arrow.
 * The wide-screen rail and the phone drawer both render it.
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
  const path = useLocation().pathname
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
        <Row icon={ICONS.compass} label="Discover" summary="Films picked for you" active={path === '/'} onClick={() => open('/')} />
        <Row
          icon={<HouseholdIcon />}
          label="Watch together"
          summary="Picks everyone will enjoy"
          active={isAt('/together')}
          onClick={() => open('/together')}
        />
        <Row
          icon={ICONS.heart}
          label="My taste"
          summary={TASTE_VIEWS.map((view) => view.label).join(', ')}
          active={isAt('/taste')}
          drills
          onClick={() => open(TASTE_VIEWS[0].to, 'taste')}
        />
        {!me.is_child && (
          <Row
            icon={ICONS.gear}
            label="Settings"
            summary="Profile, imports, streaming, household…"
            active={isAt('/settings')}
            drills
            onClick={() => open(settingsItems[0].to, 'settings')}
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
        onClick={() => open(view.to)}
      />
    ))
  } else if (section?.subItems) {
    header = <BackHeader parent="Settings" title={section.label} onBack={() => setLevel('settings')} />
    list = section.subItems.map((sub) => (
      <Row key={sub.id} label={sub.label} badge={sub.badge} active={isAt(sub.to)} onClick={() => open(sub.to)} />
    ))
  } else {
    const sectionRows = (items: SettingsNavItem[]) =>
      items.map((item) => (
        <Row
          key={item.id}
          icon={item.icon}
          label={item.label}
          summary={item.summary}
          badge={item.badge}
          active={isAt(item.sectionPath)}
          drills={!!item.subItems}
          onClick={() => open(item.to, item.subItems ? `settings/${item.id}` : undefined)}
        />
      ))
    header = (
      <>
        <BackHeader parent="Menu" title="Settings" onBack={() => setLevel('root')} />
        <div className="px-1 pb-1">
          <SettingsSearch me={me} onPick={(to) => open(to)} />
        </div>
      </>
    )
    list = (
      <>
        <Group label="Personal" />
        {sectionRows(settingsMenu.personal)}
        {settingsMenu.admin.length > 0 && (
          <>
            <Group label="Server admin" />
            {sectionRows(settingsMenu.admin)}
          </>
        )}
      </>
    )
  }

  return (
    <nav aria-label="Main navigation" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
        <div className="min-w-0">
          <button
            type="button"
            onClick={goHome}
            aria-label="iWantToWatch — Go to Discover"
            className="cursor-pointer rounded-lg text-left transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <Logo />
          </button>
          {version && (
            <div className="mt-0.5 ml-[42px] flex flex-wrap items-center gap-1.5 text-[11px]">
              <a
                href="https://github.com/sinoop/iwanttowatch/releases"
                target="_blank"
                rel="noreferrer"
                className="text-white/40 underline-offset-2 hover:text-white/70 hover:underline"
              >
                v{version}
              </a>
              {updateAvailable && latestVersion && (
                <a
                  href={latestReleaseUrl}
                  target="_blank"
                  rel="noreferrer"
                  title={`New version v${latestVersion} available on GitHub`}
                  className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent transition-colors hover:bg-accent/25"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                  v{latestVersion} available
                </a>
              )}
            </div>
          )}
        </div>
        {headerAction}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {header && <div className="mb-1.5 space-y-2 border-b border-white/10 pb-2.5">{header}</div>}
        <div key={level} className="animate-[sidebar-in_.18s_ease-out] space-y-0.5">
          {list}
        </div>
      </div>
      <ProfileFooter me={me} />
    </nav>
  )
}

function BackHeader({ parent, title, onBack }: { parent: string; title: string; onBack: () => void }) {
  return (
    <div className="flex items-center gap-2.5 px-1 pt-1">
      <button
        type="button"
        onClick={onBack}
        aria-label={`Back to ${parent}`}
        className="grid size-[34px] shrink-0 place-items-center rounded-full bg-white/[0.07] text-white transition-colors hover:bg-white/[0.12] focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
      >
        <Svg className="size-[18px]">
          <path d="M19 12H5" />
          <path d="m12 19-7-7 7-7" />
        </Svg>
      </button>
      <div className="min-w-0">
        <p className="text-[11px] text-white/40">{parent}</p>
        <p className="truncate text-base font-semibold text-white">{title}</p>
      </div>
    </div>
  )
}

/** Who is signed in, the child profile switcher, and Sign out. */
function ProfileFooter({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const children = useChildren()
  const isChild = me.is_child
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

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
      <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent/20 text-sm font-semibold text-accent-strong">
        {me.display_name.charAt(0).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-white/90">{me.display_name}</span>
          {me.max_certificate && (
            <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent-strong">{me.max_certificate}</span>
          )}
        </span>
        {canSwitch && <span className="block text-xs text-white/55">Switch profile</span>}
      </span>
    </>
  )

  return (
    <div className="flex items-center gap-2 border-t border-white/10 px-3 py-2.5">
      {canSwitch ? (
        <div ref={menuRef} className="relative min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            onClick={() => setMenuOpen(!menuOpen)}
            className="flex w-full items-center gap-2.5 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            {who}
          </button>
          {menuOpen && (
            <div
              role="menu"
              aria-label="Switch profile"
              className="absolute bottom-full left-0 z-20 mb-1.5 min-w-52 rounded-xl border border-white/10 bg-[#151922] p-1.5 shadow-2xl shadow-black/70"
            >
              {isChild && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={exitChild.isPending}
                  onClick={() => exitChild.mutate()}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-accent-strong hover:bg-white/10"
                >
                  <span>Back to adult profile</span>
                  <span aria-hidden>↩</span>
                </button>
              )}
              {kids.length > 0 && (
                <p className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-white/40 uppercase">Child profiles</p>
              )}
              {kids.map((child) => {
                const active = isChild && me.id === child.id
                return (
                  <button
                    key={child.id}
                    type="button"
                    role="menuitem"
                    disabled={active || switchChild.isPending}
                    onClick={() => switchChild.mutate(child.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      active ? 'bg-accent/15 text-accent-strong' : 'text-white/80 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <span className="truncate font-medium">{child.name}</span>
                    <span className="flex items-center gap-1.5">
                      {child.max_certificate && (
                        <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/65">{child.max_certificate}</span>
                      )}
                      {active && <span aria-hidden>✓</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-1">{who}</div>
      )}
      <button
        type="button"
        onClick={() => logout.mutate()}
        className="shrink-0 rounded-lg px-2 py-1.5 text-xs text-white/60 transition-colors hover:bg-white/5 hover:text-white focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
      >
        Sign out
      </button>
    </div>
  )
}
