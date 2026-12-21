// Hermes, the engine the apps run on, lacks Intl.DisplayNames and Intl.RelativeTimeFormat,
// so these use them when present and fall back to built-in English names.

const LANGUAGES: Record<string, string> = {
  ar: 'Arabic', bn: 'Bangla', cn: 'Cantonese', cs: 'Czech', da: 'Danish', de: 'German', el: 'Greek',
  en: 'English', es: 'Spanish', fa: 'Persian', fi: 'Finnish', fr: 'French', gu: 'Gujarati', he: 'Hebrew',
  hi: 'Hindi', hu: 'Hungarian', id: 'Indonesian', is: 'Icelandic', it: 'Italian', ja: 'Japanese',
  kn: 'Kannada', ko: 'Korean', ml: 'Malayalam', mr: 'Marathi', ms: 'Malay', nb: 'Norwegian Bokmål',
  nl: 'Dutch', no: 'Norwegian', pa: 'Punjabi', pl: 'Polish', pt: 'Portuguese', ro: 'Romanian',
  ru: 'Russian', si: 'Sinhala', sr: 'Serbian', sv: 'Swedish', ta: 'Tamil', te: 'Telugu', th: 'Thai',
  tl: 'Tagalog', tr: 'Turkish', uk: 'Ukrainian', ur: 'Urdu', vi: 'Vietnamese', xx: 'No language',
  zh: 'Chinese',
}

const REGIONS: Record<string, string> = {
  AE: 'United Arab Emirates', AR: 'Argentina', AT: 'Austria', AU: 'Australia', BE: 'Belgium',
  BR: 'Brazil', CA: 'Canada', CH: 'Switzerland', CN: 'China', DE: 'Germany', DK: 'Denmark',
  ES: 'Spain', FI: 'Finland', FR: 'France', GB: 'United Kingdom', HK: 'Hong Kong', ID: 'Indonesia',
  IE: 'Ireland', IN: 'India', IT: 'Italy', JP: 'Japan', KR: 'South Korea', MX: 'Mexico',
  MY: 'Malaysia', NL: 'Netherlands', NO: 'Norway', NZ: 'New Zealand', PH: 'Philippines',
  PL: 'Poland', PT: 'Portugal', SA: 'Saudi Arabia', SE: 'Sweden', SG: 'Singapore', TH: 'Thailand',
  TR: 'Turkey', TW: 'Taiwan', US: 'United States', ZA: 'South Africa',
}

type DisplayNamesCtor = new (locales: string[], options: { type: 'language' | 'region' }) => {
  of(code: string): string | undefined
}
const DisplayNames = (Intl as unknown as { DisplayNames?: DisplayNamesCtor }).DisplayNames

function displayName(type: 'language' | 'region', code: string, table: Record<string, string>): string {
  if (DisplayNames) {
    try {
      const name = new DisplayNames(['en'], { type }).of(code)
      if (name) return name
    } catch {
      // Fall back to the table for codes the engine rejects.
    }
  }
  return table[code] ?? code.toUpperCase()
}

/** English name of an ISO 639-1 language code, such as "Malayalam" for "ml". */
export function languageName(code: string): string {
  return displayName('language', code, LANGUAGES)
}

/** English name of an ISO 3166-1 region code, such as "India" for "IN". */
export function regionName(code: string): string {
  return displayName('region', code, REGIONS)
}

/** "5 minutes ago", "yesterday", or "in 2 hours", like Intl.RelativeTimeFormat with numeric: 'auto'. */
export function relativeTime(value: number, unit: 'second' | 'minute' | 'hour' | 'day'): string {
  const Rtf = (Intl as unknown as { RelativeTimeFormat?: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat
  if (Rtf) return new Rtf('en', { numeric: 'auto' }).format(value, unit)
  if (unit === 'day' && value === -1) return 'yesterday'
  if (unit === 'day' && value === 1) return 'tomorrow'
  if (value === 0) return unit === 'day' ? 'today' : 'now'
  const n = Math.abs(value)
  const label = `${n} ${unit}${n === 1 ? '' : 's'}`
  return value < 0 ? `${label} ago` : `in ${label}`
}
