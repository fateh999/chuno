import { Contrast, Hct, TonalPalette, argbFromHex, hexFromArgb } from '@material/material-color-utilities'

/** The design's theme colour. Its tokens are written out in tokens.css. */
export const DEFAULT_PRIMARY = '#9C2B5C'

/** The Branding page's presets, from the design. */
export const PRESETS = [
  { name: 'Rose', color: '#9C2B5C' },
  { name: 'Indigo', color: '#4355B9' },
  { name: 'Teal', color: '#006A6A' },
  { name: 'Marigold', color: '#845400' },
  { name: 'Forest', color: '#2E6B3A' },
]

export type Theme = Record<string, string>

const HEX = /^#[0-9a-f]{6}$/i

export const isColor = (c: string) => HEX.test(c)

/** WCAG AA for normal text. */
export const MIN_CONTRAST = 4.5

/** Below this chroma a colour reads as grey (white, black, greys): keep the theme grey too. */
const GREY_CHROMA = 12

/** The tone of --md-surface. */
const SURFACE_TONE = 98

const toneOf = (hex: string) => Hct.fromInt(argbFromHex(hex)).tone

/** The contrast ratio of two colours, 1 to 21. */
export const contrast = (a: string, b: string) => Contrast.ratioOfTones(toneOf(a), toneOf(b))

/**
 * The primary colour to use for a picked colour. Buttons and chips put white
 * text on the primary, so a colour too light for that (pure yellow, white,
 * neon green) is darkened just enough to reach MIN_CONTRAST, keeping its hue.
 * Other colours are used exactly as picked.
 */
export function readablePrimary(color: string): string {
  if (!isColor(color)) throw new Error(`not a #RRGGBB colour: ${color}`)
  const seed = Hct.fromInt(argbFromHex(color))
  // Links are primary text on the surface (tone 98), a little darker than white.
  const readable = (tone: number) => Contrast.ratioOfTones(tone, SURFACE_TONE) >= MIN_CONTRAST
  if (readable(seed.tone)) return color.toLowerCase()
  // The tone that just reaches the ratio; step down if rounding to sRGB misses it.
  for (let tone = Contrast.darker(SURFACE_TONE, MIN_CONTRAST); tone >= 0; tone -= 0.5) {
    const hex = hexFromArgb(Hct.from(seed.hue, seed.chroma, tone).toInt())
    if (readable(toneOf(hex))) return hex
  }
  return '#000000'
}

/**
 * Builds the colour tokens from one primary colour, using Material 3 tonal
 * palettes: containers are tone 90, text on them tone 10, surfaces come from
 * a near-grey palette with the same hue. Text on every pair stays readable:
 * the primary goes through readablePrimary, and the tone 10/90 and 10/98
 * pairs are far apart for any hue.
 */
export function buildTheme(primary: string): Theme {
  const main = readablePrimary(primary)
  const seed = Hct.fromInt(argbFromHex(primary))
  // A grey pick (white, black) has no real hue: don't invent colour for it.
  const grey = seed.chroma < GREY_CHROMA
  const chroma = (c: number) => (grey ? Math.min(c, seed.chroma) : c)
  const p = TonalPalette.fromHueAndChroma(seed.hue, grey ? seed.chroma : Math.max(seed.chroma, 48))
  const s = TonalPalette.fromHueAndChroma(seed.hue, chroma(16))
  const t = TonalPalette.fromHueAndChroma(seed.hue + 60, chroma(24))
  const n = TonalPalette.fromHueAndChroma(seed.hue, chroma(6))
  const nv = TonalPalette.fromHueAndChroma(seed.hue, chroma(8))
  const hex = (pal: TonalPalette, tone: number) => hexFromArgb(pal.tone(tone))

  return {
    '--md-primary': main,
    '--md-primary-container': hex(p, 90),
    '--md-on-primary-container': hex(p, 10),
    '--md-secondary-container': hex(s, 90),
    '--md-on-secondary-container': hex(s, 10),
    '--md-tertiary': hex(t, 40),
    '--md-tertiary-container': hex(t, 90),
    '--md-on-tertiary-container': hex(t, 10),
    '--md-surface': hex(n, 98),
    '--md-surface-low': hex(n, 96),
    '--md-surface-high': hex(n, 92),
    '--md-surface-highest': hex(n, 90),
    '--md-on-surface': hex(n, 10),
    '--md-on-surface-variant': hex(nv, 30),
    '--md-outline': hex(nv, 50),
    '--md-outline-variant': hex(nv, 80),
  }
}

/**
 * Re-themes the whole app. The default colour uses the design's hand-tuned
 * tokens from tokens.css; any other colour is built with buildTheme.
 * An invalid colour falls back to the default.
 */
export function applyTheme(primary: string, root: HTMLElement = document.documentElement): void {
  for (const name of Object.keys(buildTheme(DEFAULT_PRIMARY))) root.style.removeProperty(name)
  if (!isColor(primary) || primary.toLowerCase() === DEFAULT_PRIMARY.toLowerCase()) return
  for (const [name, value] of Object.entries(buildTheme(primary))) root.style.setProperty(name, value)
}
