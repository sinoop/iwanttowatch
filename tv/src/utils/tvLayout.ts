import { useMemo } from 'react'
import { useWindowDimensions } from 'react-native'

export interface TvGridLayout {
  numColumns: number
  cardWidth: number
  cardMargin: number
  horizontalPadding: number
}

/**
 * Computes responsive poster grid metrics for Android TV / Google TV viewports.
 *
 * Standard Android TV renders 1920x1080 at density 320 (xhdpi, scale = 2.0),
 * meaning React Native's logical window size is 960x540 dp (not 1920x1080 dp).
 * Sizing 7 columns across ~960 dp produces ~121x177 dp posters so two rows of
 * 7 posters fit comfortably on a 10-foot screen.
 */
export function useTvGridLayout(): TvGridLayout {
  const { width } = useWindowDimensions()

  return useMemo(() => {
    const safeWidth = width > 0 ? width : 960
    const horizontalPadding = 18
    const cardMargin = 5

    let numColumns = 7
    if (safeWidth >= 1400) {
      numColumns = 9
    } else if (safeWidth >= 1150) {
      numColumns = 8
    } else if (safeWidth < 760) {
      numColumns = 5
    }

    const usableWidth = safeWidth - horizontalPadding * 2
    const slotWidth = Math.floor(usableWidth / numColumns)
    const cardWidth = Math.max(96, slotWidth - cardMargin * 2)

    return {
      numColumns,
      cardWidth,
      cardMargin,
      horizontalPadding,
    }
  }, [width])
}
