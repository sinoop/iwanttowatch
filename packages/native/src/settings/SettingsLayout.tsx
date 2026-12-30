import type { Me } from '@iwanttowatch/api-client'
import { useState, type ReactNode } from 'react'
import { Platform, ScrollView, StyleSheet, TextInput, View, type TextStyle } from 'react-native'
import Svg, { Circle, Defs, Line, LinearGradient, Path, Polyline, Rect, Stop } from 'react-native-svg'
import { useCapabilities } from '../api'
import { useNav } from '../nav'
import { colors, tw } from '../tw'
import { T, Tap } from '../ui'
import { buildSearchEntries } from './settingsCatalog'

export type IconProps = { size?: number; color?: string }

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

/** Search box over every settings page, shown at the top of the Settings menu. */
export function SettingsSearch({ me, onPick }: { me: Me; onPick: (to: string) => void }) {
  const { path } = useNav()
  const capabilities = useCapabilities().data
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const opts = { isAdmin: me.is_admin, isChild: me.is_child, capabilities }
  const normalizedQuery = searchQuery.trim().toLowerCase()
  const searchResults = normalizedQuery
    ? buildSearchEntries(opts).filter((entry) => normalizedQuery.split(/\s+/).every((token) => entry.searchText.includes(token)))
    : []

  const jumpTo = (to: string) => {
    setSearchQuery('')
    onPick(to)
  }

  return (
    <View style={tw`gap-2`}>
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
      {normalizedQuery !== '' && (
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
      )}
    </View>
  )
}

/** A settings page: its heading over the content. The app sidebar holds the Settings menu. */
export function SettingsLayout({
  parentTitle,
  title,
  description,
  children,
}: {
  parentTitle?: string
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <View style={tw`w-full max-w-4xl`}>
      <View style={tw`mb-6`}>
        {parentTitle && <T style={tw`mb-1 text-xs font-medium tracking-wider text-white/45 uppercase`}>{parentTitle}</T>}
        <T accessibilityRole="header" style={tw`text-2xl font-semibold tracking-tight text-white`}>
          {title}
        </T>
        {description && <T style={tw`mt-1 text-sm text-white/60`}>{description}</T>}
      </View>
      {children}
    </View>
  )
}
