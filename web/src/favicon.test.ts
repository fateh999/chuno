import { afterEach, describe, expect, it } from 'vitest'
import staticFavicon from '../public/favicon.svg?raw'
import { markSvg, setFavicon } from './favicon'
import { DEFAULT_PRIMARY, readablePrimary } from './theme'

const icon = () => document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')
const svgOf = (href: string) => decodeURIComponent(href.replace('data:image/svg+xml,', ''))

afterEach(() => icon().forEach((l) => l.remove()))

describe('setFavicon', () => {
  it('uses the studio logo when there is one', () => {
    setFavicon('https://bucket.example/logo.png?X-Amz-Signature=abc', '#1E88E5')
    expect(icon()).toHaveLength(1)
    expect(icon()[0].href).toBe('https://bucket.example/logo.png?X-Amz-Signature=abc')
    expect(icon()[0].getAttribute('type')).toBeNull()
  })

  it('draws the default mark in the theme colour without a logo', () => {
    setFavicon('', '#1E88E5')
    const link = icon()[0]
    expect(link.type).toBe('image/svg+xml')
    expect(link.href.startsWith('data:image/svg+xml,')).toBe(true)
    expect(svgOf(link.href)).toContain(`fill="${readablePrimary('#1E88E5')}"`)
  })

  it('reuses the page link, so there is only ever one icon', () => {
    const link = document.createElement('link')
    link.rel = 'icon'
    link.href = '/favicon.svg'
    document.head.appendChild(link)
    setFavicon('', DEFAULT_PRIMARY)
    setFavicon('https://bucket.example/logo.png', DEFAULT_PRIMARY)
    expect(icon()).toHaveLength(1)
    expect(icon()[0]).toBe(link)
    expect(link.href).toBe('https://bucket.example/logo.png')
  })
})

describe('markSvg', () => {
  it('falls back to the default colour for a bad colour', () => {
    expect(markSvg('not a colour')).toContain(`fill="${readablePrimary(DEFAULT_PRIMARY)}"`)
  })

  it('matches the static favicon for the default colour', () => {
    expect(staticFavicon.trim()).toBe(markSvg(DEFAULT_PRIMARY))
  })
})
