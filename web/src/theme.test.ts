import { describe, expect, it } from 'vitest'
import { applyTheme, buildTheme, DEFAULT_PRIMARY } from './theme'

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
