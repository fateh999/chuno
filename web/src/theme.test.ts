import { describe, expect, it } from 'vitest'
import { argbFromHex, Hct } from '@material/material-color-utilities'
import { applyTheme, buildTheme, contrast, DEFAULT_PRIMARY, MIN_CONTRAST, readablePrimary } from './theme'

describe('buildTheme', () => {
  it('builds tokens close to the hand-tuned design tokens for the default colour', () => {
    const t = buildTheme(DEFAULT_PRIMARY)
    expect(t['--md-primary']).toBe('#9c2b5c')
    expect(t['--md-tertiary-container']).toBe('#ffdcc2')
    expect(t['--md-surface']).toBe('#fff8f8')
    expect(t['--md-on-surface-variant']).toBe('#514347')
  })

  it('matches the design swatch for Indigo', () => {
    const t = buildTheme('#4355B9')
    expect(t['--md-primary']).toBe('#4355b9')
    expect(t['--md-primary-container']).toBe('#dee0ff')
    expect(t['--md-secondary-container']).toBe('#e0e1f9')
  })

  it('darkens a colour too light for white text', () => {
    expect(buildTheme('#FFEB3B')['--md-primary']).not.toBe('#ffeb3b')
  })

  // Text on its background, for every pair the app draws.
  const PAIRS: [text: string, background: string][] = [
    ['#ffffff', '--md-primary'],
    ['--md-primary', '--md-surface'],
    ['--md-on-primary-container', '--md-primary-container'],
    ['--md-on-secondary-container', '--md-secondary-container'],
    ['--md-on-tertiary-container', '--md-tertiary-container'],
    ['--md-on-surface', '--md-surface'],
    ['--md-on-surface', '--md-surface-high'],
    ['--md-on-surface-variant', '--md-surface'],
  ]
  const EXTREMES = { yellow: '#FFFF00', white: '#FFFFFF', black: '#000000', neonGreen: '#39FF14', cyan: '#00FFFF', grey: '#808080' }

  it.each(Object.entries(EXTREMES))('keeps text readable on %s', (_, color) => {
    const t = buildTheme(color)
    for (const [fg, bg] of PAIRS) {
      const ratio = contrast(t[fg] ?? fg, t[bg])
      expect(ratio, `${fg} on ${bg} for ${color}`).toBeGreaterThanOrEqual(MIN_CONTRAST)
    }
  })

  it('darkens only as much as needed, keeping the hue', () => {
    const yellow = readablePrimary('#FFFF00')
    expect(contrast(yellow, '#ffffff')).toBeGreaterThanOrEqual(MIN_CONTRAST)
    expect(contrast(yellow, '#ffffff')).toBeLessThan(MIN_CONTRAST + 0.6)
    expect(Math.abs(Hct.fromInt(argbFromHex(yellow)).hue - Hct.fromInt(argbFromHex('#FFFF00')).hue)).toBeLessThan(10)
    expect(readablePrimary('#000000')).toBe('#000000')
    expect(readablePrimary('#4355B9')).toBe('#4355b9')
  })

  it('keeps a grey pick grey', () => {
    const t = buildTheme('#FFFFFF')
    expect(Hct.fromInt(argbFromHex(t['--md-primary'])).chroma).toBeLessThan(4)
    expect(Hct.fromInt(argbFromHex(t['--md-primary-container'])).chroma).toBeLessThan(4)
  })

  it('rejects a bad colour', () => {
    expect(() => buildTheme('red')).toThrow()
  })
})

describe('applyTheme', () => {
  it('overrides tokens for another colour and clears them for the default', () => {
    const root = document.createElement('div')
    applyTheme('#006A6A', root)
    expect(root.style.getPropertyValue('--md-primary')).toBe('#006a6a')
    expect(root.style.getPropertyValue('--md-surface-low')).not.toBe('')

    applyTheme(DEFAULT_PRIMARY, root)
    expect(root.style.getPropertyValue('--md-primary')).toBe('')
  })

  it('ignores an invalid colour', () => {
    const root = document.createElement('div')
    applyTheme('nope', root)
    expect(root.style.length).toBe(0)
  })
})
