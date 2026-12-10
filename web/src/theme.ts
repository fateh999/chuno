import { Contrast, Hct, TonalPalette, argbFromHex, hexFromArgb } from '@material/material-color-utilities'

/** The design's theme colour. Its tokens are written out in tokens.css. */
export const DEFAULT_PRIMARY = '#9C2B5C'

export type Theme = Record<string, string>

const HEX = /^#[0-9a-f]{6}$/i

/**
 * Builds the colour tokens from one primary colour, using Material 3 tonal
 * palettes: containers are tone 90, text on them tone 10, surfaces come from
 * a near-grey palette with the same hue. The primary stays the exact colour
 * picked, unless white text on it would be hard to read.
 */
export function buildTheme(primary: string): Theme {
  if (!HEX.test(primary)) throw new Error(`not a #RRGGBB colour: ${primary}`)
  const seed = Hct.fromInt(argbFromHex(primary))
  const p = TonalPalette.fromHueAndChroma(seed.hue, Math.max(seed.chroma, 48))
  const s = TonalPalette.fromHueAndChroma(seed.hue, 16)
  const t = TonalPalette.fromHueAndChroma(seed.hue + 60, 24)
  const n = TonalPalette.fromHueAndChroma(seed.hue, 6)
  const nv = TonalPalette.fromHueAndChroma(seed.hue, 8)
  const hex = (pal: TonalPalette, tone: number) => hexFromArgb(pal.tone(tone))
  const readable = Contrast.ratioOfTones(seed.tone, 100) >= 4.5

  return {
    '--md-primary': readable ? primary.toLowerCase() : hex(p, 40),
    '--md-primary-container': hex(p, 90),
    '--md-on-primary-container': hex(p, 10),
    '--md-secondary-container': hex(s, 90),
    '--md-on-secondary-container': hex(s, 10),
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
  if (!HEX.test(primary) || primary.toLowerCase() === DEFAULT_PRIMARY.toLowerCase()) return
  for (const [name, value] of Object.entries(buildTheme(primary))) root.style.setProperty(name, value)
}
