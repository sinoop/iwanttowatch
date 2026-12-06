import React from 'react'
import { Image, StyleSheet, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import type { FeedItem, GroupItem } from '@iwanttowatch/api-client'
import { TvFocusable } from './TvFocusable'
import { getProviderBrand } from '../utils/tvLaunching'

export type TvMovieItem = FeedItem | GroupItem

interface TvMovieCardProps {
  item: TvMovieItem
  onSelect: (item: TvMovieItem) => void
  hasTVPreferredFocus?: boolean
  cardWidth?: number
  cardMargin?: number
}

export function TvMovieCard({
  item,
  onSelect,
  hasTVPreferredFocus = false,
  cardWidth = 121,
  cardMargin = 5,
}: TvMovieCardProps) {
  const posterUrl = item.poster_path
    ? `https://image.tmdb.org/t/p/w342${item.poster_path}`
    : null

  const seenProviders = new Set<string>()
  const badges: Array<{ label: string; color: string }> = []

  if (item.availability.on_jellyfin) {
    badges.push({ label: 'Jellyfin', color: '#7c3aed' })
  }
  for (const offer of item.availability.offers) {
    const brand = getProviderBrand(offer.name)
    if (!seenProviders.has(brand.shortLabel) && badges.length < 2) {
      seenProviders.add(brand.shortLabel)
      badges.push({ label: brand.shortLabel, color: brand.color })
    }
  }

  const posterHeight = Math.round(cardWidth * 1.45)

  return (
    <TvFocusable
      onPress={() => onSelect(item)}
      hasTVPreferredFocus={hasTVPreferredFocus}
      borderRadius={10}
      focusScale={1.05}
      style={[styles.card, { width: cardWidth, margin: cardMargin }]}
    >
      <View style={[styles.posterWrap, { height: posterHeight }]}>
        {posterUrl ? (
          <Image source={{ uri: posterUrl }} style={styles.poster} resizeMode="cover" />
        ) : (
          <View style={styles.posterPlaceholder}>
            <Ionicons name="film-outline" size={28} color="#475569" />
          </View>
        )}

        <View style={styles.matchBadge}>
          <Text style={styles.matchText}>{item.match}%</Text>
        </View>

        {'shortlisted' in item && item.shortlisted ? (
          <View style={styles.shortlistBadge}>
            <Ionicons name="bookmark" size={11} color="#fef08a" />
          </View>
        ) : null}

        {item.imdb?.rating ? (
          <View style={styles.imdbBadge}>
            <Text style={styles.imdbText}>★ {item.imdb.rating.toFixed(1)}</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.meta}>
        <Text style={styles.title} numberOfLines={1}>
          {item.title}
        </Text>
        <Text style={styles.subtitle} numberOfLines={1}>
          {item.year ?? '—'}
          {item.runtime ? ` • ${item.runtime}m` : ''}
        </Text>

        {badges.length > 0 ? (
          <View style={styles.badgeRow}>
            {badges.map((b) => (
              <View key={b.label} style={[styles.providerPill, { backgroundColor: b.color }]}>
                <Text style={styles.providerText} numberOfLines={1}>
                  {b.label}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </TvFocusable>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#111827',
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#1f2937',
    overflow: 'hidden',
  },
  posterWrap: {
    width: '100%',
    backgroundColor: '#0f172a',
    position: 'relative',
  },
  poster: {
    width: '100%',
    height: '100%',
  },
  posterPlaceholder: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  matchBadge: {
    position: 'absolute',
    top: 6,
    left: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderWidth: 1,
    borderColor: '#4f46e5',
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 2,
  },
  matchText: {
    color: '#c7d2fe',
    fontSize: 10,
    fontWeight: '800',
  },
  shortlistBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.9)',
    borderRadius: 5,
    padding: 3,
  },
  imdbBadge: {
    position: 'absolute',
    bottom: 5,
    right: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
  },
  imdbText: {
    color: '#fbbf24',
    fontSize: 9.5,
    fontWeight: '700',
  },
  meta: {
    paddingHorizontal: 7,
    paddingVertical: 6,
    gap: 2,
  },
  title: {
    color: '#f8fafc',
    fontSize: 11.5,
    fontWeight: '700',
  },
  subtitle: {
    color: '#94a3b8',
    fontSize: 9.5,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    gap: 3,
    marginTop: 3,
    overflow: 'hidden',
  },
  providerPill: {
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    flexShrink: 1,
  },
  providerText: {
    color: '#ffffff',
    fontSize: 8.5,
    fontWeight: '700',
  },
})
