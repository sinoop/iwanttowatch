import { create } from 'twrnc'

/**
 * Tailwind for React Native, with the web app's theme (web/src/index.css), so screens
 * ported from the web keep its class names: tw`rounded-2xl border border-white/10`.
 * Breakpoints (sm:, md:, lg:) follow the window width once the app calls useDeviceContext(tw).
 *
 * Differences from the web: no grid, hover, ring, line-clamp, or aspect-[2/3] utilities
 * (use Grid, Tap's focus ring, numberOfLines, and style={{ aspectRatio }}), and opacity
 * written with brackets such as bg-white/[0.03] must be written bg-white/3.
 */
export const tw = create({
  theme: {
    extend: {
      colors: {
        accent: '#f5a524',
        'accent-strong': '#ffb84d',
        page: '#0b0d12',
        ink: '#e7e9ee',
        dialog: '#11141b',
        menu: '#151922',
      },
    },
  },
})

/** The web app's colours, for props that take a colour rather than a style. */
export const colors = {
  page: '#0b0d12',
  ink: '#e7e9ee',
  accent: '#f5a524',
  accentStrong: '#ffb84d',
  dialog: '#11141b',
  menu: '#151922',
  border: 'rgba(255,255,255,0.1)',
  muted: 'rgba(255,255,255,0.6)',
  faint: 'rgba(255,255,255,0.4)',
  danger: '#fca5a5',
}
