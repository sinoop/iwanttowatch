import React from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { TvFocusable } from './TvFocusable'

export type TvTab = 'discover' | 'shortlist' | 'together' | 'settings'

interface TopNavProps {
  activeTab: TvTab
  onSelectTab: (tab: TvTab) => void
  userName?: string | null
}

const NAV_ITEMS: Array<{
  key: TvTab
  label: string
  icon: React.ComponentProps<typeof Ionicons>['name']
}> = [
  { key: 'discover', label: 'Discover', icon: 'sparkles' },
  { key: 'shortlist', label: 'Shortlist', icon: 'bookmark' },
  { key: 'together', label: 'Watch Together', icon: 'people' },
  { key: 'settings', label: 'Settings', icon: 'settings' },
]

export function TopNav({ activeTab, onSelectTab, userName }: TopNavProps) {
  return (
    <View style={styles.bar}>
      <View style={styles.brand}>
        <Ionicons name="tv" size={18} color="#818cf8" />
        <Text style={styles.brandText}>iWantToWatch</Text>
      </View>

      <View style={styles.tabs}>
        {NAV_ITEMS.map((item) => {
          const active = activeTab === item.key
          return (
            <TvFocusable
              key={item.key}
              onPress={() => onSelectTab(item.key)}
              borderRadius={8}
              focusScale={1.05}
              style={[styles.tab, active && styles.tabActive]}
            >
              <Ionicons
                name={item.icon}
                size={14}
                color={active ? '#ffffff' : '#94a3b8'}
              />
              <Text style={[styles.tabText, active && styles.tabTextActive]}>
                {item.label}
              </Text>
            </TvFocusable>
          )
        })}
      </View>

      <View style={styles.userPill}>
        <Ionicons name="person-circle-outline" size={16} color="#cbd5e1" />
        <Text style={styles.userText}>{userName || 'Guest'}</Text>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingVertical: 9,
    backgroundColor: '#0b1120',
    borderBottomWidth: 1,
    borderBottomColor: '#1e293b',
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  brandText: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  tabs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    backgroundColor: '#111827',
    borderWidth: 1.5,
    borderColor: '#1f2937',
  },
  tabActive: {
    backgroundColor: '#4f46e5',
    borderColor: '#6366f1',
  },
  tabText: {
    color: '#94a3b8',
    fontSize: 12.5,
    fontWeight: '600',
  },
  tabTextActive: {
    color: '#ffffff',
    fontWeight: '700',
  },
  userPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#111827',
    borderWidth: 1,
    borderColor: '#1f2937',
  },
  userText: {
    color: '#e2e8f0',
    fontSize: 12,
    fontWeight: '600',
  },
})
