import type { Me } from '@iwanttowatch/api-client'
import { useState, type ReactNode } from 'react'
import { Platform, ScrollView, StyleSheet, TextInput, View, useWindowDimensions, type TextStyle } from 'react-native'
import Svg, { Circle, Defs, Line, LinearGradient, Path, Polyline, Rect, Stop } from 'react-native-svg'
import { useServerSettings } from '../api'
import { useNav } from '../nav'
import { colors, tw } from '../tw'
import { SegmentedCapsule, SegmentedTab, T, Tap } from '../ui'
import { SETTINGS_SECTIONS, buildSearchEntries, defaultPathForSection, visibleSubpages } from './settingsCatalog'

type IconProps = { size?: number; color?: string }

function Outline({ size = 16, color = colors.ink, children }: IconProps & { children: ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </Svg>
  )
}

export function UserIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
      <Circle cx="12" cy="7" r="4" />
    </Outline>
  )
}

export function ImportIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <Polyline points="7 10 12 15 17 10" />
      <Line x1="12" y1="15" x2="12" y2="3" />
    </Outline>
  )
}

export function TvIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Rect width="20" height="15" x="2" y="7" rx="2" ry="2" />
      <Polyline points="17 2 12 7 7 2" />
    </Outline>
  )
}

export function HouseholdIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <Circle cx="9" cy="7" r="4" />
      <Path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <Path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </Outline>
  )
}

export function PlugIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Path d="M12 22v-5" />
      <Path d="M9 8V2" />
      <Path d="M15 8V2" />
      <Path d="M18 8v5a6 6 0 0 1-12 0V8z" />
    </Outline>
  )
}

export function SparklesIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
      <Path d="M5 3v4" />
      <Path d="M3 5h4" />
    </Outline>
  )
}

export function ServerIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Rect width="20" height="8" x="2" y="2" rx="2" ry="2" />
      <Rect width="20" height="8" x="2" y="14" rx="2" ry="2" />
      <Line x1="6" x2="6.01" y1="6" y2="6" />
      <Line x1="6" x2="6.01" y1="18" y2="18" />
    </Outline>
  )
}

export function TrashIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Path d="M3 6h18" />
      <Path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <Path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      <Line x1="10" x2="10" y1="11" y2="17" />
      <Line x1="14" x2="14" y1="11" y2="17" />
    </Outline>
  )
}

export function SearchIcon(props: IconProps) {
  return (
    <Outline {...props}>
      <Circle cx="11" cy="11" r="8" />
      <Path d="m21 21-4.3-4.3" />
    </Outline>
  )
}

/** Monospace text, for the web's <code> and <pre>. */
export const mono: TextStyle = { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) }

/** The rounded "Connected" / "Not connected" pill the settings cards show in their headers. */
export function OnBadge({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <View style={[tw`rounded-full px-2.5 py-0.5`, on ? tw`bg-emerald-500/15` : tw`bg-white/10`]}>
      <T style={[tw`text-xs`, on ? tw`text-emerald-300` : tw`text-white/60`]}>{children}</T>
    </View>
  )
}

/** The web's pill switch (h-6 w-11 with a white knob), for a checkbox styled as a toggle. */
export function ToggleSwitch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  label?: string
}) {
  return (
    <Tap
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      ringRadius={12}
      style={[tw`h-6 w-11 shrink-0 justify-center rounded-full`, checked ? tw`bg-accent` : tw`bg-white/10`]}
    >
      <View style={[tw`absolute top-0.5 h-5 w-5 rounded-full bg-white`, { left: checked ? 22 : 2 }]} />
    </Tap>
  )
}

/** A diagonal fade (bg-gradient-to-br from-colour to-transparent) behind a card's content. */
export function GradientFill({ from, opacity }: { from: string; opacity: number }) {
  const id = `fade${from.replace(/[^a-z0-9]/gi, '')}${Math.round(opacity * 100)}`
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor={from} stopOpacity={opacity} />
            <Stop offset="100%" stopColor={from} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  )
}

function StatusBadge({ status, variant = 'neutral' }: { status: string; variant?: 'green' | 'amber' | 'neutral' }) {
  const box = variant === 'green' ? tw`bg-emerald-500/15` : variant === 'amber' ? tw`bg-amber-500/15` : tw`bg-white/10`
  const text = variant === 'green' ? tw`text-emerald-300` : variant === 'amber' ? tw`text-amber-300` : tw`text-white/50`
  return (
    <View style={[tw`rounded-full px-2 py-0.5`, box]}>
      <T style={[tw`text-[10px] font-medium`, { lineHeight: 12 }, text]}>{status}</T>
    </View>
  )
}

interface SubMenuItem {
  id: string
  label: string
  to: string
  badge?: ReactNode
}

interface NavSectionItem {
  id: string
  sectionPath: string
  to: string
  label: string
  Icon: (props: IconProps) => ReactNode
  badge?: ReactNode
  subItems?: SubMenuItem[]
}

const SECTION_ICONS: Record<string, (props: IconProps) => ReactNode> = {
  profile: UserIcon,
  imports: ImportIcon,
  streaming: TvIcon,
  household: HouseholdIcon,
  integrations: PlugIcon,
  ai: SparklesIcon,
  declutter: TrashIcon,
  system: ServerIcon,
}

export function SettingsLayout({
  me,
  parentTitle,
  title,
  description,
  children,
}: {
  me: Me
  parentTitle?: string
  title: string
  description?: string
  children: ReactNode
}) {
  const settings = useServerSettings()
  const { path, navigate } = useNav()
  const wide = useWindowDimensions().width >= 768
  const large = useWindowDimensions().width >= 1024
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)

  const tmdbConfigured = settings.data?.tmdb_configured ?? false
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
    if (sectionId === 'ai' && subId === 'ai-writing') {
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
      return (
        <View style={[tw`rounded-full px-2 py-0.5`, llmActive ? tw`bg-emerald-500/15` : tw`bg-white/10`]}>
          <T style={[tw`text-[10px] font-medium`, llmActive ? tw`text-emerald-300` : tw`text-white/50`]}>{llmActive ? 'On' : 'Off'}</T>
        </View>
      )
    }
    return undefined
  }

  const opts = { isAdmin: me.is_admin, isChild: me.is_child }

  const toNavItem = (section: (typeof SETTINGS_SECTIONS)[number]): NavSectionItem => {
    const subs = visibleSubpages(section, opts)
    return {
      id: section.id,
      sectionPath: `/settings/${section.id}`,
      to: defaultPathForSection(section, opts),
      label: section.title,
      Icon: SECTION_ICONS[section.id] ?? ServerIcon,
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

  const personalItems = SETTINGS_SECTIONS.filter((s) => s.group === 'personal').map(toNavItem)
  const adminItems = SETTINGS_SECTIONS.filter((s) => s.group === 'admin').map(toNavItem)
  const allVisibleItems = me.is_admin ? [...personalItems, ...adminItems] : personalItems

  const isPathInSection = (sectionPath: string) => path === sectionPath || path.startsWith(`${sectionPath}/`)

  const currentActiveItem = allVisibleItems.find((item) => isPathInSection(item.sectionPath))

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const searchResults = normalizedQuery
    ? buildSearchEntries(opts).filter((entry) => normalizedQuery.split(/\s+/).every((token) => entry.searchText.includes(token)))
    : []

  const jumpTo = (to: string) => {
    navigate(to)
    setSearchQuery('')
  }

  const searchBox = (
    <View style={tw`relative justify-center`}>
      <View pointerEvents="none" style={tw`absolute left-3 z-10`}>
        <SearchIcon size={14} color="rgba(255,255,255,0.4)" />
      </View>
      <TextInput
        value={searchQuery}
        onChangeText={setSearchQuery}
        onSubmitEditing={() => {
          if (searchResults.length > 0) jumpTo(searchResults[0].to)
        }}
        onFocus={() => setSearchFocused(true)}
        onBlur={() => setSearchFocused(false)}
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="Search settings…"
        placeholderTextColor="rgba(255,255,255,0.4)"
        accessibilityLabel="Search settings"
        style={[
          tw`w-full rounded-lg border border-white/10 bg-black/30 py-2 pr-8 pl-8 text-xs text-white`,
          searchFocused && tw`border-accent`,
        ]}
      />
      {searchQuery !== '' && (
        <Tap onPress={() => setSearchQuery('')} accessibilityLabel="Clear settings search" style={tw`absolute right-2 rounded px-1`}>
          <T style={tw`text-xs text-white/45`}>✕</T>
        </Tap>
      )}
    </View>
  )

  const searchResultsList = normalizedQuery ? (
    <View style={tw`rounded-xl border border-white/10 bg-[#10141d] p-1.5`}>
      {searchResults.length === 0 ? (
        <T style={tw`px-2.5 py-3 text-xs text-white/50`}>No matching settings found.</T>
      ) : (
        <ScrollView style={tw`max-h-72`} nestedScrollEnabled keyboardShouldPersistTaps="handled" contentContainerStyle={tw`gap-1`}>
          {searchResults.map((entry) => {
            const active = path === entry.to
            return (
              <Tap
                key={entry.to}
                onPress={() => jumpTo(entry.to)}
                style={[tw`w-full rounded-lg px-2.5 py-2`, active && tw`bg-accent/15`]}
                activeStyle={!active && tw`bg-white/5`}
              >
                <T style={tw`text-[10px] font-medium tracking-wider text-white/45 uppercase`}>{entry.sectionTitle}</T>
                <T style={[tw`text-xs font-semibold`, active ? tw`text-accent-strong` : tw`text-white/80`]}>{entry.title}</T>
                <T numberOfLines={1} style={tw`mt-0.5 text-[11px] text-white/50`}>
                  {entry.description}
                </T>
              </Tap>
            )
          })}
        </ScrollView>
      )}
    </View>
  ) : null

  const sidebarGroup = (items: NavSectionItem[], admin: boolean) => (
    <View style={tw`gap-1`}>
      {items.map((item) => {
        const isSectionActive = isPathInSection(item.sectionPath)
        const showSubItems = item.subItems && (isSectionActive || (admin && item.id === 'integrations'))
        return (
          <View key={item.id}>
            <Tap
              onPress={() => navigate(item.to)}
              accessibilityState={{ selected: isSectionActive }}
              style={[
                tw`flex-row items-center justify-between gap-3 rounded-lg px-3 py-2`,
                isSectionActive && tw`border-l-2 border-accent bg-accent/15 pl-2.5`,
              ]}
              activeStyle={!isSectionActive && tw`bg-white/5`}
            >
              <View style={tw`min-w-0 shrink flex-row items-center gap-2.5`}>
                <item.Icon size={16} color={isSectionActive ? colors.accentStrong : 'rgba(255,255,255,0.7)'} />
                <T numberOfLines={1} style={[tw`shrink text-sm`, isSectionActive ? tw`font-semibold text-accent-strong` : tw`font-medium text-white/70`]}>
                  {item.label}
                </T>
              </View>
              {item.badge}
            </Tap>
            {showSubItems && item.subItems && (
              <View style={tw`mt-1 ml-5 gap-0.5 border-l border-white/10 pl-2.5`}>
                {item.subItems.map((sub) => {
                  const active = isSectionActive && path === sub.to
                  return (
                    <Tap
                      key={sub.id}
                      onPress={() => navigate(sub.to)}
                      accessibilityState={{ selected: active }}
                      style={[tw`flex-row items-center justify-between gap-2 rounded-md px-2 py-1.5`, active && tw`bg-accent/10`]}
                      activeStyle={!active && tw`bg-white/5`}
                    >
                      <T numberOfLines={1} style={[tw`shrink text-xs`, active ? tw`font-semibold text-accent` : tw`text-white/60`]}>
                        {sub.label}
                      </T>
                      {sub.badge}
                    </Tap>
                  )
                })}
              </View>
            )}
          </View>
        )
      })}
    </View>
  )

  const header = (
    <View style={tw`mb-6`}>
      {parentTitle && <T style={tw`mb-1 text-xs font-medium tracking-wider text-white/45 uppercase`}>{parentTitle}</T>}
      <T accessibilityRole="header" style={tw`text-2xl font-semibold tracking-tight text-white`}>
        {title}
      </T>
      {description && <T style={tw`mt-1 text-sm text-white/60`}>{description}</T>}
    </View>
  )

  if (!wide) {
    return (
      <View>
        {/* Mobile search bar */}
        <View style={tw`mb-3 gap-2`}>
          {searchBox}
          {searchResultsList}
        </View>

        {/* Mobile horizontal tab rail */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={tw`-mx-4 mb-4`} contentContainerStyle={tw`px-4 pb-2`}>
          <SegmentedCapsule>
            {allVisibleItems.map((item) => {
              const active = isPathInSection(item.sectionPath)
              return (
                <SegmentedTab key={item.id} active={active} size="xs" onPress={() => navigate(item.to)} style={tw`shrink-0`}>
                  <item.Icon size={16} color={active ? '#ffffff' : 'rgba(255,255,255,0.6)'} />
                  <T style={[tw`text-xs font-semibold`, active ? tw`text-white` : tw`text-white/60`]}>{item.label}</T>
                  {item.badge}
                </SegmentedTab>
              )
            })}
          </SegmentedCapsule>
        </ScrollView>

        {/* Mobile secondary sub-menu pill rail */}
        {currentActiveItem?.subItems && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={tw`-mx-4 -mt-2 mb-6 border-b border-white/5`}
            contentContainerStyle={tw`gap-2 px-4 pb-2.5`}
          >
            {currentActiveItem.subItems.map((sub) => {
              const isActive = path === sub.to
              return (
                <Tap
                  key={sub.id}
                  onPress={() => navigate(sub.to)}
                  accessibilityState={{ selected: isActive }}
                  style={[
                    tw`shrink-0 flex-row items-center gap-1.5 rounded-full border px-2.5 py-1`,
                    isActive ? tw`border-accent bg-accent/15` : tw`border-white/10 bg-white/3`,
                  ]}
                  activeStyle={!isActive && tw`border-white/20`}
                >
                  <T style={[tw`text-xs`, isActive ? tw`font-medium text-accent-strong` : tw`text-white/75`]}>{sub.label}</T>
                  {sub.badge}
                </Tap>
              )
            })}
          </ScrollView>
        )}

        <View style={tw`min-w-0`}>
          {header}
          {children}
        </View>
      </View>
    )
  }

  return (
    <View style={[tw`flex-row items-start`, large ? tw`gap-10` : tw`gap-8`]}>
      {/* Left sidebar */}
      <View style={[tw`shrink-0 gap-5`, large ? tw`w-64` : tw`w-60`]}>
        {searchBox}
        {searchResultsList}

        {!normalizedQuery && (
          <>
            <View>
              <T style={tw`mb-2 px-3 text-xs font-semibold tracking-wider text-white/40 uppercase`}>Personal</T>
              {sidebarGroup(personalItems, false)}
            </View>

            {me.is_admin && (
              <View style={tw`border-t border-white/10 pt-4`}>
                <T style={tw`mb-2 px-3 text-xs font-semibold tracking-wider text-white/40 uppercase`}>Server Admin</T>
                {sidebarGroup(adminItems, true)}
              </View>
            )}
          </>
        )}
      </View>

      {/* Main settings content panel */}
      <View style={tw`min-w-0 max-w-4xl flex-1`}>
        {header}
        {children}
      </View>
    </View>
  )
}
