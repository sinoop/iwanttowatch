import { ITEM_TYPE_BADGES, type ItemType } from './api'
import { createContext, useContext, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native'
import Svg, { Path, SvgXml } from 'react-native-svg'
import { usePlatform } from './platform'
import { colors, tw } from './tw'

/**
 * Building blocks that mirror web/src/ui.tsx and the HTML elements the web app styles,
 * so ported screens look the same: text, buttons, inputs, selects, checkboxes, dialogs.
 */

/** Text in the web app's body colour and size. React Native text doesn't inherit colour. */
export function T({ style, ...props }: TextProps) {
  return <Text {...props} style={[tw`text-base text-ink`, style]} />
}

type TapProps = Omit<PressableProps, 'style' | 'children'> & {
  style?: StyleProp<ViewStyle>
  /** Style while pressed or focused, on top of style. */
  activeStyle?: StyleProp<ViewStyle>
  children?: ReactNode | ((state: { focused: boolean; pressed: boolean }) => ReactNode)
  /** Corner radius of the focus ring; defaults to the style's borderRadius. */
  ringRadius?: number
}

/**
 * A button. On TV the remote moves focus between these, so a focused one shows the
 * accent ring the web app shows on focus-visible.
 */
export function Tap({ style, activeStyle, children, ringRadius, disabled, onFocus, onBlur, ...props }: TapProps) {
  const [focused, setFocused] = useState(false)
  const flat = StyleSheet.flatten(style) ?? {}
  const radius = ringRadius ?? (typeof flat.borderRadius === 'number' ? flat.borderRadius : 8)
  return (
    <Pressable
      accessibilityRole="button"
      {...props}
      disabled={disabled}
      focusable={!disabled}
      onFocus={(e) => {
        setFocused(true)
        onFocus?.(e)
      }}
      onBlur={(e) => {
        setFocused(false)
        onBlur?.(e)
      }}
      style={({ pressed }) => [style, (pressed || focused) && activeStyle, pressed && tw`opacity-70`, disabled && tw`opacity-50`]}
    >
      {({ pressed }) => (
        <>
          {typeof children === 'function' ? children({ focused, pressed }) : children}
          {focused && (
            <View
              pointerEvents="none"
              style={[tw`absolute -inset-0.5 border-2 border-accent`, { borderRadius: radius + 2 }]}
            />
          )}
        </>
      )}
    </Pressable>
  )
}

export function Logo({ size = 32, showName = true }: { size?: number; showName?: boolean }) {
  return (
    <View style={tw`flex-row items-center gap-2.5`}>
      <SvgXml xml={LOGO_SVG} width={size} height={size} />
      {showName && <T style={tw`text-lg font-semibold tracking-tight`}>iWantToWatch</T>}
    </View>
  )
}

/** Centered card used by the first-run, connect, and sign-in screens. */
export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <ScrollView style={tw`flex-1 bg-page`} contentContainerStyle={tw`grow items-center justify-center px-4 py-12`} keyboardShouldPersistTaps="handled">
      <View style={tw`w-full max-w-md`}>
        <View style={tw`mb-8`}>
          <Logo />
        </View>
        <View style={tw`rounded-2xl border border-white/10 bg-white/3 p-6 sm:p-8`}>{children}</View>
      </View>
    </ScrollView>
  )
}

/** A text box styled like the web app's inputs. */
export function Input({ style, ...props }: TextInputProps) {
  const [focused, setFocused] = useState(false)
  return (
    <TextInput
      placeholderTextColor="rgba(255,255,255,0.3)"
      autoCapitalize="none"
      autoCorrect={false}
      {...props}
      onFocus={(e) => {
        setFocused(true)
        props.onFocus?.(e)
      }}
      onBlur={(e) => {
        setFocused(false)
        props.onBlur?.(e)
      }}
      style={[
        tw`w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-ink`,
        focused && tw`border-accent`,
        props.multiline && { textAlignVertical: 'top', minHeight: 80 },
        style,
      ]}
    />
  )
}

/** A labelled input, like the web Field. */
export function Field({ label, hint, style, ...input }: { label: string; hint?: string } & TextInputProps) {
  return (
    <View style={style as StyleProp<ViewStyle>}>
      <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>{label}</T>
      <Input accessibilityLabel={label} {...input} />
      {hint && <T style={tw`mt-1 text-xs text-white/45`}>{hint}</T>}
    </View>
  )
}

export function Button({
  variant = 'primary',
  style,
  textStyle,
  children,
  ...props
}: {
  variant?: 'primary' | 'ghost'
  textStyle?: StyleProp<TextStyle>
  children: ReactNode
} & Omit<TapProps, 'children'>) {
  return (
    <Tap
      {...props}
      style={[tw`flex-row items-center justify-center gap-2 rounded-lg px-4 py-2`, variant === 'primary' && tw`bg-accent`, style]}
      activeStyle={variant === 'primary' ? tw`bg-accent-strong` : tw`bg-white/5`}
    >
      {typeof children === 'string' ? (
        <T style={[tw`text-sm font-semibold`, variant === 'primary' ? tw`text-black` : tw`text-white/70`, textStyle]}>{children}</T>
      ) : (
        children
      )}
    </Tap>
  )
}

export function ErrorText({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View accessibilityRole="alert" style={[tw`rounded-lg bg-red-500/10 px-3 py-2`, style]}>
      <T style={tw`text-sm text-red-300`}>{children}</T>
    </View>
  )
}

export function Spinner({ size = 'small', style }: { size?: 'small' | 'large'; style?: StyleProp<ViewStyle> }) {
  return <ActivityIndicator size={size} color={colors.accent} style={style} />
}

const IMAGE_BASE = 'https://image.tmdb.org/t/p/'

/** A 2:3 movie poster from TMDb, showing the title when there is no image or it fails to load. */
export function Poster({
  path,
  title,
  style,
  size = 'w185',
}: {
  path: string | null | undefined
  title: string
  style?: StyleProp<ViewStyle>
  size?: 'w92' | 'w154' | 'w185' | 'w342' | 'w500'
}) {
  const [failed, setFailed] = useState(false)
  return (
    <View style={[tw`w-full overflow-hidden rounded-lg bg-white/5`, { aspectRatio: 2 / 3 }, style]}>
      {path && !failed ? (
        <Image source={{ uri: IMAGE_BASE + size + path }} style={tw`h-full w-full`} resizeMode="cover" onError={() => setFailed(true)} />
      ) : (
        <View style={tw`h-full items-center justify-center p-2`}>
          <T style={tw`text-center text-xs text-white/40`}>{title}</T>
        </View>
      )}
    </View>
  )
}

/** A TMDb image URL, such as a profile photo or backdrop. */
export function tmdbImage(path: string, size = 'w185') {
  return IMAGE_BASE + size + path
}

/** Segmented capsule container for top menus, tab switches, and section navigators. */
export function SegmentedCapsule({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[tw`flex-row items-center gap-1.5 self-start rounded-2xl border border-white/10 bg-white/4 p-1.5`, style]}>
      {children}
    </View>
  )
}

/** One tab in a SegmentedCapsule, like segmentedTabClass in web/src/tabs.ts. */
export function SegmentedTab({
  active,
  size = 'md',
  onPress,
  children,
  style,
  accessibilityLabel,
}: {
  active: boolean
  size?: 'xs' | 'sm' | 'md'
  onPress: () => void
  children: ReactNode
  style?: StyleProp<ViewStyle>
  accessibilityLabel?: string
}) {
  const pad = size === 'md' ? tw`px-4 py-2` : size === 'sm' ? tw`px-3.5 py-1.5` : tw`px-3 py-1.5`
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: active }}
      style={[
        tw`flex-row items-center gap-1.5 rounded-xl border`,
        pad,
        active ? tw`border-white/15 bg-white/15` : tw`border-transparent`,
        style,
      ]}
    >
      {typeof children === 'string' ? (
        <T style={[tw`font-semibold`, size === 'md' ? tw`text-sm` : tw`text-xs sm:text-sm`, active ? tw`text-white` : tw`text-white/60`]}>
          {children}
        </T>
      ) : (
        children
      )}
    </Tap>
  )
}

/** Count badge inside a tab, like segmentedBadgeClass in web/src/tabs.ts. */
export function SegmentedBadge({
  active,
  variant = 'default',
  children,
}: {
  active: boolean
  variant?: 'default' | 'accent' | 'danger'
  children: ReactNode
}) {
  const box =
    variant === 'accent'
      ? active
        ? tw`border border-accent/50 bg-accent/25`
        : tw`border border-accent/30 bg-accent/15`
      : variant === 'danger'
        ? active
          ? tw`border border-red-500/50 bg-red-500/25`
          : tw`border border-red-500/30 bg-red-500/15`
        : active
          ? tw`bg-accent`
          : tw`bg-white/10`
  const text =
    variant === 'accent'
      ? active
        ? tw`text-accent-strong`
        : tw`text-accent`
      : variant === 'danger'
        ? active
          ? tw`text-red-300`
          : tw`text-red-400`
        : active
          ? tw`text-black`
          : tw`text-white/60`
  return (
    <View style={[tw`rounded-full px-2 py-0.5`, box]}>
      <T style={[tw`text-[11px] font-bold`, { lineHeight: 13 }, text]}>{children}</T>
    </View>
  )
}

/** A checkbox with its label, like <label><input type="checkbox"> label</label>. */
export function Checkbox({
  checked,
  onChange,
  label,
  disabled,
  style,
  labelStyle,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  disabled?: boolean
  style?: StyleProp<ViewStyle>
  labelStyle?: StyleProp<TextStyle>
}) {
  return (
    <Tap
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      style={[tw`flex-row items-center gap-2 rounded-md`, style]}
    >
      <View style={[tw`size-4 items-center justify-center rounded border`, checked ? tw`border-accent bg-accent` : tw`border-white/30 bg-black/30`]}>
        {checked && <Icon d="M5 12.5l4.5 4.5L19 7.5" size={12} color="#000" strokeWidth={3} />}
      </View>
      {typeof label === 'string' ? <T style={[tw`text-sm text-white/80`, labelStyle]}>{label}</T> : label}
    </Tap>
  )
}

/** A 24×24 outline icon from one SVG path, drawn like the web app's inline icons. */
export function Icon({
  d,
  size = 16,
  color = colors.ink,
  strokeWidth = 2,
  fill,
  viewBox = '0 0 24 24',
}: {
  d: string | string[]
  size?: number
  color?: string
  strokeWidth?: number
  /** Fill the path with this colour instead of stroking it. */
  fill?: string
  viewBox?: string
}) {
  return (
    <Svg width={size} height={size} viewBox={viewBox}>
      {(Array.isArray(d) ? d : [d]).map((path) => (
        <Path
          key={path}
          d={path}
          fill={fill ?? 'none'}
          stroke={fill ? 'none' : color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </Svg>
  )
}

export const CHEVRON_DOWN = 'm6 9 6 6 6-6'

/**
 * A modal sheet: centered like the web <dialog> on wide screens and TV, and full width
 * at the bottom on phones. Back and tapping outside close it.
 */
export function Dialog({
  visible,
  onClose,
  children,
  maxWidth = 672,
  scroll = true,
  label,
}: {
  visible: boolean
  onClose: () => void
  children: ReactNode
  /** Widest the dialog gets, in points; the web dialogs use 32rem to 42rem. */
  maxWidth?: number
  /** Wrap the content in a ScrollView. Turn off when the content scrolls itself. */
  scroll?: boolean
  label?: string
}) {
  const { width, height } = useWindowDimensions()
  const wide = width >= 640
  return (
    <Modal visible={visible} transparent animationType={wide ? 'fade' : 'slide'} onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={[tw`flex-1 bg-black/75`, wide ? tw`items-center justify-center p-4` : tw`justify-end`]}>
        <Pressable accessibilityLabel="Close" focusable={false} style={tw`absolute inset-0`} onPress={onClose} />
        <View
          accessibilityViewIsModal
          accessibilityLabel={label}
          style={[
            tw`w-full overflow-hidden border border-white/10 bg-dialog`,
            wide ? tw`rounded-2xl` : tw`rounded-t-2xl`,
            { maxWidth: wide ? maxWidth : undefined, maxHeight: height - (wide ? 32 : 24) },
          ]}
        >
          {scroll ? (
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={tw`pb-2`}>
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </View>
      </View>
    </Modal>
  )
}

/** The × button in a dialog's top-right corner. */
export function CloseButton({ onPress, style }: { onPress: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <Tap
      onPress={onPress}
      accessibilityLabel="Close"
      style={[tw`size-9 items-center justify-center rounded-full bg-black/40`, style]}
      activeStyle={tw`bg-white/10`}
    >
      <Icon d="M18 6 6 18M6 6l12 12" size={18} color="rgba(255,255,255,0.8)" />
    </Tap>
  )
}

export interface Option<V extends string | number> {
  value: V
  label: string
}

/** A dropdown, like the web app's <select>: a pill that opens a list to pick from. */
export function Select<V extends string | number>({
  value,
  options,
  onChange,
  label,
  placeholder = 'Choose…',
  style,
  textStyle,
  disabled,
}: {
  value: V | null | undefined
  options: Option<V>[]
  onChange: (value: V) => void
  /** Accessibility label and the list's heading. */
  label: string
  placeholder?: string
  style?: StyleProp<ViewStyle>
  textStyle?: StyleProp<TextStyle>
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)
  return (
    <>
      <Tap
        accessibilityLabel={label}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={[tw`flex-row items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-3 py-2`, style]}
      >
        <T numberOfLines={1} style={[tw`shrink text-sm`, current ? tw`text-ink` : tw`text-white/40`, textStyle]}>
          {current?.label ?? placeholder}
        </T>
        <Icon d={CHEVRON_DOWN} size={14} color="rgba(255,255,255,0.5)" />
      </Tap>
      <Dialog visible={open} onClose={() => setOpen(false)} maxWidth={420} label={label}>
        <T style={tw`px-5 pt-5 pb-2 text-xs font-medium tracking-wide text-white/40 uppercase`}>{label}</T>
        <View style={tw`px-2 pb-3`}>
          {options.map((option) => {
            const selected = option.value === value
            return (
              <Tap
                key={String(option.value)}
                hasTVPreferredFocus={selected}
                accessibilityState={{ selected }}
                onPress={() => {
                  setOpen(false)
                  onChange(option.value)
                }}
                style={[tw`flex-row items-center justify-between rounded-lg px-3 py-3`, selected && tw`bg-accent/15`]}
                activeStyle={tw`bg-white/10`}
              >
                <T style={[tw`text-sm`, selected ? tw`font-medium text-accent-strong` : tw`text-white/80`]}>{option.label}</T>
                {selected && <Icon d="M5 12.5l4.5 4.5L19 7.5" size={16} color={colors.accentStrong} />}
              </Tap>
            )
          })}
        </View>
      </Dialog>
    </>
  )
}

/** A disclosure section, like <details><summary>. */
export function Details({
  summary,
  children,
  defaultOpen = false,
  style,
  summaryStyle,
}: {
  summary: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  style?: StyleProp<ViewStyle>
  summaryStyle?: StyleProp<TextStyle>
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <View style={style}>
      <Tap accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={tw`flex-row items-center gap-1.5 self-start rounded-md py-1`}>
        <View style={{ transform: [{ rotate: open ? '0deg' : '-90deg' }] }}>
          <Icon d={CHEVRON_DOWN} size={14} color="rgba(255,255,255,0.5)" />
        </View>
        {typeof summary === 'string' ? <T style={[tw`text-sm text-white/70`, summaryStyle]}>{summary}</T> : summary}
      </Tap>
      {open && children}
    </View>
  )
}

/**
 * Columns of equal width with gaps, for the web app's CSS grids. cols takes the web's
 * breakpoints: { base: 2, sm: 3, lg: 4 } for grid-cols-2 sm:grid-cols-3 lg:grid-cols-4.
 */
/** Width the app sidebar takes beside the page, so grids count columns from the space the page has. */
export const SidebarWidth = createContext(0)

export function Grid({
  cols,
  gap = 16,
  rowGap,
  children,
  style,
}: {
  cols: number | { base: number; sm?: number; md?: number; lg?: number }
  gap?: number
  rowGap?: number
  children: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  const [width, setWidth] = useState(0)
  const screenWidth = useWindowDimensions().width
  const isTv = usePlatform().isTv
  // A 1080p TV is 960 points wide, just under the web's lg breakpoint; compare full
  // screen width on TV (like CSS media queries on web) so the sidebar rail doesn't
  // drop TV grids down to mobile column counts.
  const window = isTv ? screenWidth : screenWidth - useContext(SidebarWidth)
  const lg = isTv ? 960 : 1024
  const n =
    typeof cols === 'number'
      ? cols
      : window >= lg && cols.lg
        ? cols.lg
        : window >= 768 && cols.md
          ? cols.md
          : window >= 640 && cols.sm
            ? cols.sm
            : cols.base
  const itemWidth = width > 0 ? Math.floor((width - gap * (n - 1)) / n) : 0
  const items = (Array.isArray(children) ? children.flat() : [children]).filter((c) => c !== null && c !== undefined && c !== false)
  return (
    <View style={[tw`flex-row flex-wrap`, { columnGap: gap, rowGap: rowGap ?? gap }, style]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && items.map((child, i) => <View key={(child as { key?: string }).key ?? i} style={{ width: itemWidth }}>{child}</View>)}
    </View>
  )
}

/** A small rounded label, like the web app's status pills. */
export function Pill({ children, style, textStyle }: { children: ReactNode; style?: StyleProp<ViewStyle>; textStyle?: StyleProp<TextStyle> }) {
  return (
    <View style={[tw`self-start rounded-full bg-white/10 px-2 py-0.5`, style]}>
      <T style={[tw`text-xs text-white/70`, textStyle]}>{children}</T>
    </View>
  )
}

// web/public/favicon.svg
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="goldRim" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#fde047"/>
      <stop offset="50%" stop-color="#f5a524"/>
      <stop offset="100%" stop-color="#d97706"/>
    </linearGradient>
    <linearGradient id="slateGrad" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#141c2c"/>
      <stop offset="100%" stop-color="#0a0f18"/>
    </linearGradient>
    <clipPath id="topStickClip">
      <rect x="9" y="14" width="46" height="8.5" rx="3"/>
    </clipPath>
    <clipPath id="midStickClip">
      <rect x="9" y="24.5" width="46" height="8" rx="2.5"/>
    </clipPath>
  </defs>

  <!-- Lower Slate with FULL GOLDEN BORDER (3px) -->
  <rect x="9" y="33" width="46" height="24" rx="4" fill="url(#slateGrad)" stroke="url(#goldRim)" stroke-width="3"/>

  <!-- Production Lines in Gold -->
  <line x1="14" y1="38" x2="25" y2="38" stroke="#f5a524" stroke-opacity="0.75" stroke-width="1.4" stroke-linecap="round"/>
  <line x1="14" y1="43" x2="23" y2="43" stroke="#f5a524" stroke-opacity="0.75" stroke-width="1.4" stroke-linecap="round"/>
  <line x1="14" y1="48" x2="26" y2="48" stroke="#f5a524" stroke-opacity="0.75" stroke-width="1.4" stroke-linecap="round"/>

  <!-- Glowing Play Button -->
  <circle cx="39" cy="45" r="9" fill="#0b1120" stroke="url(#goldRim)" stroke-width="2"/>
  <path d="M 37 41 L 43.5 45 L 37 49 Z" fill="url(#goldRim)"/>

  <!-- Star -->
  <path d="M 48 37.5 L 48.8 39.2 L 50.7 39.4 L 49.3 40.7 L 49.7 42.5 L 48 41.5 L 46.3 42.5 L 46.7 40.7 L 45.3 39.4 L 47.2 39.2 Z" fill="#fde047"/>

  <!-- Mid Stick with Full Gold Border -->
  <g clip-path="url(#midStickClip)">
    <rect x="9" y="24.5" width="46" height="8" fill="#0b1120"/>
    <polygon points="9,24.5 15,24.5 7,33 1,33" fill="#f5a524"/>
    <polygon points="20,24.5 26,24.5 18,33 12,33" fill="#f5a524"/>
    <polygon points="31,24.5 37,24.5 29,33 23,33" fill="#f5a524"/>
    <polygon points="42,24.5 48,24.5 40,33 34,33" fill="#f5a524"/>
    <polygon points="53,24.5 55,24.5 51,33 45,33" fill="#f5a524"/>
  </g>
  <rect x="9" y="24.5" width="46" height="8" rx="2.5" fill="none" stroke="url(#goldRim)" stroke-width="2.6"/>

  <!-- Top Angled Stick with Full Gold Border -->
  <g transform="rotate(-15 10 24.5)">
    <g clip-path="url(#topStickClip)">
      <rect x="9" y="14" width="46" height="8.5" fill="#0b1120"/>
      <polygon points="12,14 18,14 10,23 4,23" fill="#f5a524"/>
      <polygon points="23,14 29,14 21,23 15,23" fill="#f5a524"/>
      <polygon points="34,14 40,14 32,23 26,23" fill="#f5a524"/>
      <polygon points="45,14 51,14 43,23 37,23" fill="#f5a524"/>
    </g>
    <rect x="9" y="14" width="46" height="8.5" rx="3" fill="none" stroke="url(#goldRim)" stroke-width="2.8"/>
  </g>

  <!-- Hinge Pin -->
  <circle cx="11.5" cy="24.5" r="2.8" fill="#fde047" stroke="#0b1120" stroke-width="1"/>
</svg>`

export function TypeBadge({ type, style }: { type: ItemType | null | undefined; style?: StyleProp<ViewStyle> }) {
  const badge = ITEM_TYPE_BADGES[type ?? 'movie']
  return (
    <View style={[tw`rounded-md border px-1.5 py-0.5 ${badge.bg} ${badge.border}`, style]}>
      <T style={tw`text-[10px] font-semibold uppercase tracking-wide ${badge.text}`}>{badge.label}</T>
    </View>
  )
}
