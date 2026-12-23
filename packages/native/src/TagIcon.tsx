import { Children, cloneElement, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react'
import Svg, { Circle, Ellipse, Line, Path, Polygon, Polyline, Rect } from 'react-native-svg'

const TAG_ICONS: Record<string, ReactNode> = {
  // Positive / Highlights
  great_story: (
    <>
      <Path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1-2.5-2.5Z" />
      <Path d="M6 6h10" />
      <Path d="M6 10h10" />
    </>
  ),
  real_story: (
    <>
      <Path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z" />
      <Path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z" />
    </>
  ),
  remake: (
    <>
      <Path d="m17 2 4 4-4 4" />
      <Path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <Path d="m7 22-4-4 4-4" />
      <Path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </>
  ),
  great_acting: (
    <>
      <Path d="M2 10s3-3 5-3 5 3 5 3v2s-3 3-5 3-5-3-5-3v-2Z" />
      <Path d="M12 14s3-3 5-3 5 3 5 3v2s-3 3-5 3-5-3-5-3v-2Z" />
      <Circle cx="5" cy="10" r=".5" />
      <Circle cx="9" cy="10" r=".5" />
      <Circle cx="15" cy="14" r=".5" />
      <Circle cx="19" cy="14" r=".5" />
    </>
  ),
  great_direction: (
    <>
      <Rect width="20" height="20" x="2" y="2" rx="2.18" ry="2.18" />
      <Line x1="7" y1="2" x2="7" y2="22" />
      <Line x1="17" y1="2" x2="17" y2="22" />
      <Line x1="2" y1="12" x2="22" y2="12" />
      <Line x1="2" y1="7" x2="7" y2="7" />
      <Line x1="2" y1="17" x2="7" y2="17" />
      <Line x1="17" y1="17" x2="22" y2="17" />
      <Line x1="17" y1="7" x2="22" y2="7" />
    </>
  ),
  beautiful_visuals: (
    <>
      <Circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
      <Circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
      <Circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
      <Circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
      <Path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </>
  ),
  great_music: (
    <>
      <Path d="M9 18V5l12-2v13" />
      <Circle cx="6" cy="18" r="3" />
      <Circle cx="18" cy="16" r="3" />
    </>
  ),
  sharp_dialogue: (
    <>
      <Path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <Line x1="8" y1="9" x2="16" y2="9" />
      <Line x1="8" y1="13" x2="13" y2="13" />
    </>
  ),
  exciting: <Polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />,
  great_action: (
    <>
      <Polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5" />
      <Line x1="13" y1="19" x2="19" y2="13" />
      <Line x1="16" y1="16" x2="20" y2="20" />
      <Line x1="19" y1="21" x2="21" y2="19" />
      <Polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5" />
      <Line x1="5" y1="14" x2="9" y2="18" />
      <Line x1="7" y1="17" x2="4" y2="20" />
      <Line x1="3" y1="19" x2="5" y2="21" />
    </>
  ),
  unexpected_suspense: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Path d="m16.2 7.8-2 7.4-7.4 2 2-7.4z" />
    </>
  ),
  clever_twist: (
    <>
      <Path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22" />
      <Path d="m18 2 4 4-4 4" />
      <Path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2" />
      <Path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8" />
      <Path d="m18 14 4 4-4 4" />
    </>
  ),
  great_villain: (
    <>
      <Path d="m12.5 17-.5-1-.5 1h1z" />
      <Path d="M15 22a1 1 0 0 0 1-1v-1a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20v1a1 1 0 0 0 1 1z" />
      <Circle cx="9" cy="12" r="1.5" />
      <Circle cx="15" cy="12" r="1.5" />
    </>
  ),
  genuinely_scary: (
    <>
      <Path d="M9 10h.01" />
      <Path d="M15 10h.01" />
      <Path d="M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z" />
    </>
  ),
  made_me_laugh: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Path d="M8 14s1.5 2 4 2 4-2 4-2" />
      <Line x1="9" y1="9" x2="9.01" y2="9" />
      <Line x1="15" y1="9" x2="15.01" y2="9" />
    </>
  ),
  feel_good: (
    <>
      <Circle cx="12" cy="12" r="4" />
      <Path d="M12 2v2" />
      <Path d="M12 20v2" />
      <Path d="m4.93 4.93 1.41 1.41" />
      <Path d="m17.66 17.66 1.41 1.41" />
      <Path d="M2 12h2" />
      <Path d="M20 12h2" />
      <Path d="m6.34 17.66-1.41 1.41" />
      <Path d="m19.07 4.93-1.41 1.41" />
    </>
  ),
  moved_me: (
    <Path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
  ),
  lovely_romance: (
    <Path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
  ),
  relatable_characters: (
    <>
      <Path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <Circle cx="9" cy="7" r="4" />
      <Path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <Path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ),
  slice_of_life: (
    <>
      <Path d="M17 8h1a4 4 0 1 1 0 8h-1" />
      <Path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
      <Line x1="6" y1="2" x2="6" y2="4" />
      <Line x1="10" y1="2" x2="10" y2="4" />
      <Line x1="14" y1="2" x2="14" y2="4" />
    </>
  ),
  felt_real: (
    <>
      <Path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <Path d="m9 12 2 2 4-4" />
    </>
  ),
  thought_provoking: (
    <>
      <Path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" />
      <Path d="M9 18h6" />
      <Path d="M10 22h4" />
    </>
  ),
  mind_bending: (
    <Path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
  ),
  world_building: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Line x1="2" y1="12" x2="22" y2="12" />
      <Path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </>
  ),
  epic_scale: <Path d="m8 3 4 8 5-5 5 15H2L8 3z" />,
  great_with_family: (
    <>
      <Path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <Polyline points="9 22 9 12 15 12 15 22" />
    </>
  ),
  learned_something: (
    <>
      <Path d="M22 10v6M2 10l10-5 10 5-10 5z" />
      <Path d="M6 12v5c3 3 9 3 12 0v-5" />
    </>
  ),
  great_cinematography: (
    <>
      <Path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <Circle cx="12" cy="13" r="3" />
    </>
  ),
  great_pacing: (
    <>
      <Path d="m12 14 4-4" />
      <Path d="M3.34 19a10 10 0 1 1 17.32 0" />
    </>
  ),
  creative_original: (
    <>
      <Path d="m15 4-2 2" />
      <Path d="m15 9-2-2" />
      <Path d="m20 9-2-2" />
      <Path d="m20 4-2 2" />
      <Path d="m3 21 9-9" />
    </>
  ),
  great_chemistry: (
    <>
      <Circle cx="9" cy="12" r="5" />
      <Circle cx="15" cy="12" r="5" />
    </>
  ),
  atmospheric: (
    <>
      <Path d="M12 2v2" />
      <Path d="m4.93 4.93 1.41 1.41" />
      <Path d="M20 12h2" />
      <Path d="m19.07 4.93-1.41 1.41" />
      <Path d="M15.947 12.65a4 4 0 0 0-5.925-4.128A4 4 0 0 0 4 12c0 2.21 1.79 4 4 4h8a4 4 0 0 0 3.947-3.35Z" />
    </>
  ),
  cozy_comfort: (
    <Path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
  ),
  dark_intense: <Path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />,
  rewatchable: (
    <>
      <Path d="m17 2 4 4-4 4" />
      <Path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <Path d="m7 22-4-4 4-4" />
      <Path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </>
  ),

  // Negative / Critiques
  weak_story: (
    <>
      <Path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <Path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <Path d="m9.5 12.5 5 5" />
      <Path d="m14.5 12.5-5 5" />
    </>
  ),
  predictable: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Circle cx="12" cy="12" r="6" />
      <Circle cx="12" cy="12" r="2" />
    </>
  ),
  too_slow: (
    <Path d="M5 22h14M5 2h14M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
  ),
  too_long: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Polyline points="12 6 12 12 16 14" />
    </>
  ),
  unconvincing_acting: (
    <>
      <Path d="M2 10s3-3 5-3 5 3 5 3v2s-3 3-5 3-5-3-5-3v-2Z" />
      <Line x1="4" y1="8" x2="10" y2="14" />
      <Line x1="10" y1="8" x2="4" y2="14" />
    </>
  ),
  disappointing_ending: (
    <>
      <Polyline points="22 17 13.5 8.5 8.5 13.5 2 7" />
      <Polyline points="16 17 22 17 22 11" />
    </>
  ),
  cliched: (
    <>
      <Rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <Path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </>
  ),
  too_violent: <Path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />,
  not_funny: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Line x1="8" y1="15" x2="16" y2="15" />
      <Line x1="9" y1="9" x2="9.01" y2="9" />
      <Line x1="15" y1="9" x2="15.01" y2="9" />
    </>
  ),
  not_scary: (
    <>
      <Path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
      <Line x1="2" y1="2" x2="22" y2="22" />
    </>
  ),
  confusing: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <Line x1="12" y1="17" x2="12.01" y2="17" />
    </>
  ),
  overhyped: (
    <>
      <Path d="M18 6 6 18" />
      <Path d="m2 2 20 20" />
      <Path d="M11.6 16.8a3 3 0 1 1-5.8-1.6" />
    </>
  ),
  pacing_issues: <Polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />,
  flat_characters: (
    <>
      <Path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <Circle cx="9" cy="7" r="4" />
      <Line x1="16" y1="11" x2="22" y2="11" />
    </>
  ),
  plot_holes: (
    <>
      <Path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <Line x1="12" y1="9" x2="12" y2="13" />
      <Line x1="12" y1="17" x2="12.01" y2="17" />
    </>
  ),
  cringe_dialogue: (
    <>
      <Path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <Line x1="9" y1="10" x2="15" y2="10" />
    </>
  ),
  poor_cgi: (
    <>
      <Rect width="20" height="14" x="2" y="3" rx="2" />
      <Line x1="8" y1="21" x2="16" y2="21" />
      <Line x1="12" y1="17" x2="12" y2="21" />
      <Line x1="9" y1="8" x2="15" y2="12" />
      <Line x1="15" y1="8" x2="9" y2="12" />
    </>
  ),
  wasted_potential: (
    <>
      <Path d="m3 3 18 18" />
      <Path d="M12 2a10 10 0 0 0-7.07 17.07" />
      <Path d="M19.07 4.93A10 10 0 0 1 12 22" />
    </>
  ),
  boring: (
    <>
      <Circle cx="12" cy="12" r="10" />
      <Path d="M16 16s-1.5-2-4-2-4 2-4 2" />
      <Line x1="9" y1="9" x2="9.01" y2="9" />
      <Line x1="15" y1="9" x2="15.01" y2="9" />
    </>
  ),
  inconsistent_tone: (
    <>
      <Path d="M16 3h5v5" />
      <Path d="M4 20 21 3" />
      <Path d="M21 16v5h-5" />
      <Path d="M15 15l6 6" />
      <Path d="M4 4l5 5" />
    </>
  ),
}

const TAG_ICON_ALIASES: Record<string, string> = {
  satisfying_ending: 'disappointing_ending',
  tight_plotting: 'plot_holes',
  tight_runtime: 'too_long',
  underdeveloped_world: 'world_building',
  weak_chemistry: 'great_chemistry',
  weak_villain: 'great_villain',
  forgettable_music: 'great_music',
  weak_action: 'great_action',
  flat_cinematography: 'great_cinematography',
  lifeless_atmosphere: 'atmospheric',
  small_scale: 'epic_scale',
  no_tension: 'unexpected_suspense',
  emotionally_flat: 'moved_me',
  forced_romance: 'lovely_romance',
  bleak_heavy: 'feel_good',
  felt_contrived: 'felt_real',
  not_for_family: 'great_with_family',
  stressful_watch: 'cozy_comfort',
  aimless: 'slice_of_life',
  shallow_take: 'learned_something',
}

export function TagIcon({
  tagId,
  size = 14,
  color = 'currentColor',
}: {
  tagId: string
  size?: number
  color?: string
}) {
  const content = TAG_ICONS[TAG_ICON_ALIASES[tagId] ?? tagId]
  return (
    <Svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paint(content || <Circle cx="12" cy="12" r="8" />, color)}
    </Svg>
  )
}

function paint(node: ReactNode, color: string): ReactNode {
  return Children.map(node, (child) => {
    if (!isValidElement(child)) return child
    const el = child as ReactElement<{ children?: ReactNode; stroke?: string; fill?: string }>
    if (el.type === Fragment) return paint(el.props.children, color)
    return cloneElement(el, {
      stroke: el.props.stroke ?? color,
      fill: el.props.fill ?? 'none',
    })
  })
}
