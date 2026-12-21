import { useState } from 'react'
import { View, type StyleProp, type ViewStyle } from 'react-native'
import { tw } from './tw'
import { Input, Select, T, type Option } from './ui'

function parseYear(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^\d{4}$/.test(trimmed)) return null
  const num = Number(trimmed)
  return num >= 1880 && num <= 2100 ? num : null
}

/** Shared decade + custom year-range filter control for Discover and My Taste. */
export function YearFilter({
  decades,
  decade,
  yearMin,
  yearMax,
  onDecade,
  onYearRange,
  allLabel = 'All decades',
  ariaLabel = 'Decade',
  selectStyle,
}: {
  decades: number[]
  decade: number | null
  yearMin: number | null
  yearMax: number | null
  onDecade: (value: number | null) => void
  onYearRange: (min: number | null, max: number | null) => void
  allLabel?: string
  ariaLabel?: string
  selectStyle?: (active: boolean) => StyleProp<ViewStyle>
}) {
  const hasRange = yearMin !== null || yearMax !== null
  const [customMode, setCustomMode] = useState(hasRange)
  const [prevBounds, setPrevBounds] = useState({ yearMin, yearMax })
  const [fromText, setFromText] = useState(yearMin !== null ? String(yearMin) : '')
  const [toText, setToText] = useState(yearMax !== null ? String(yearMax) : '')

  if (prevBounds.yearMin !== yearMin || prevBounds.yearMax !== yearMax) {
    setPrevBounds({ yearMin, yearMax })
    if (hasRange) setCustomMode(true)
    setFromText(yearMin !== null ? String(yearMin) : '')
    setToText(yearMax !== null ? String(yearMax) : '')
  }

  const pageDecades =
    decade !== null && !decades.includes(decade)
      ? [...decades, decade].sort((a, b) => b - a)
      : decades

  const commitRange = (nextFrom: string, nextTo: string) => {
    const min = parseYear(nextFrom)
    const max = parseYear(nextTo)
    if (min !== yearMin || max !== yearMax) {
      onYearRange(min, max)
    }
  }

  const selectValue = customMode ? 'custom' : decade !== null ? String(decade) : ''
  const isActive = decade !== null || hasRange || customMode

  if (pageDecades.length === 0 && !isActive) return null

  const options: Option<string>[] = [
    { value: '', label: allLabel },
    ...pageDecades.map((d) => ({ value: String(d), label: `${d}s` })),
    { value: 'custom', label: 'Between years…' },
  ]

  return (
    <View style={tw`flex-row flex-wrap items-center gap-1.5`}>
      <Select
        value={selectValue}
        options={options}
        label={ariaLabel}
        style={selectStyle ? selectStyle(isActive) : undefined}
        onChange={(val) => {
          if (val === 'custom') {
            onDecade(null)
            setCustomMode(true)
          } else if (val === '') {
            setCustomMode(false)
            setFromText('')
            setToText('')
            onDecade(null)
            if (hasRange) onYearRange(null, null)
          } else {
            setCustomMode(false)
            setFromText('')
            setToText('')
            if (hasRange) onYearRange(null, null)
            onDecade(Number(val))
          }
        }}
      />

      {customMode && (
        <View style={tw`flex-row items-center gap-1`}>
          <Input
            keyboardType="number-pad"
            maxLength={4}
            value={fromText}
            onChangeText={(raw) => {
              const v = raw.replace(/\D/g, '').slice(0, 4)
              setFromText(v)
              if (v === '' || v.length === 4) commitRange(v, toText)
            }}
            onBlur={() => commitRange(fromText, toText)}
            placeholder="From"
            accessibilityLabel="From year"
            style={tw`w-16 px-2 py-1.5 text-center`}
          />
          <T style={tw`text-xs text-white/40`}>–</T>
          <Input
            keyboardType="number-pad"
            maxLength={4}
            value={toText}
            onChangeText={(raw) => {
              const v = raw.replace(/\D/g, '').slice(0, 4)
              setToText(v)
              if (v === '' || v.length === 4) commitRange(fromText, v)
            }}
            onBlur={() => commitRange(fromText, toText)}
            placeholder="To"
            accessibilityLabel="To year"
            style={tw`w-16 px-2 py-1.5 text-center`}
          />
        </View>
      )}
    </View>
  )
}
