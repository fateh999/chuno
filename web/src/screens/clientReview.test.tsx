import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { ClientView } from '../client'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import type { PickChange, PickStatus, ReviewPage, ReviewPhoto } from '../picks'
import { SIGNED_OUT } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const TOKEN = 'r7Kq2mAbCdEfGhIjKlMnOp'
const config: AppConfig = { ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios' } }

const view: ClientView = {
  state: 'open',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-17T10:00:00Z',
  daysLeft: 6,
  picks: 2,
  watermark: true,
  allowMaybe: true,
  photos: 5,
  functions: [{ id: 'f1', name: 'Haldi', photos: 5, seen: 4 }],
  returning: true,
}

const photo = (id: string, status: PickStatus): ReviewPhoto => ({
  id,
  filename: `${id}.JPG`,
  url: `https://bucket.example/${id}/1600.webp`,
  thumb: `https://bucket.example/${id}/400.webp`,
  width: 1600,
  height: 1067,
  status,
  functionId: 'f1',
})

const all = [photo('H1', 'picked'), photo('H2', 'maybe'), photo('H3', 'picked'), photo('H4', 'skipped'), photo('H5', 'unseen')]
const page = (filter: string, picks = 2): ReviewPage => {
  const photos = all.filter((p) => filter === 'all' || p.status === filter)
  return { photos, total: photos.length, next: 0, picks, maybe: 1 }
}

let sent: PickChange[]
let limitPicks: number
beforeEach(() => {
  sent = []
  limitPicks = 2
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url === `/api/client/${TOKEN}/open`) return reply(200, { ...view, picks: limitPicks })
      const review = /\/review\?filter=(\w+)&offset=0$/.exec(url)
      if (review) return reply(200, page(review[1], limitPicks))
      if (url.includes('/picks?')) return reply(200, { picks: limitPicks, seen: {}, phones: 1, albumLimit: 300, changes: [], cursor: 'c' })
      if (url === `/api/client/${TOKEN}/picks`) {
        sent.push(...(JSON.parse(init!.body as string) as { changes: PickChange[] }).changes)
        return reply(200, { picks: limitPicks, seen: {}, phones: 1, albumLimit: 300 })
      }
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const open = async () => {
  render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}/review`} />)
  await screen.findByRole('list', { name: 'Photos' })
}
/** Each photo's check mark, by its label. */
const cells = () =>
  within(screen.getByRole('list', { name: 'Photos' }))
    .getAllByRole('button')
    .map((b) => b.getAttribute('aria-label'))
    .filter((l) => !l?.startsWith('View '))
const filter = (name: RegExp) => screen.getByRole('button', { name })
const changes = () => sent.map((c) => `${c.photoId}:${c.status}`)

describe('Review your picks', () => {
  it('shows the picks, with the counts for each filter', async () => {
    await open()
    expect(screen.getByRole('heading', { name: 'Review your picks' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to swiping' })).toHaveAttribute('href', `/s/${TOKEN}/pick`)
    expect(cells()).toEqual(['H1.JPG, selected', 'H3.JPG, selected'])
    expect(filter(/^Selected · 2$/)).toHaveAttribute('aria-pressed', 'true')
    expect(filter(/^Maybe · 1$/)).toBeInTheDocument()
    expect(screen.getByText('Saved automatically')).toBeInTheDocument()
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('2 / 300 selected')
  })

  it('takes a photo out with a tap, and back in with another', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'H1.JPG, selected' }))
    // It stays listed, so a mistaken tap can be undone.
    expect(cells()).toEqual(['H1.JPG, not selected', 'H3.JPG, selected'])
    expect(filter(/^Selected · 1$/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'H1.JPG, not selected' }))
    expect(filter(/^Selected · 2$/)).toBeInTheDocument()
    await waitFor(() => expect(changes()).toContain('H1:picked'))
  })

  it('opens a photo big, with the swipes locked, and moves between photos', async () => {
    await open()
    fireEvent.click(filter(/^All$/))
    await waitFor(() => expect(cells()).toHaveLength(5))
    fireEvent.click(screen.getByRole('button', { name: 'View H1.JPG' }))
    let look = screen.getByRole('dialog', { name: 'H1.JPG, 1 of 5' })
    const card = () => within(screen.getByRole('dialog')).getByRole('button', { name: /^View .* full screen$/ })
    expect(card()).toHaveAccessibleName('View H1.JPG full screen')
    // The pick shows on the card, as when swiping; it changes in the grid.
    expect(within(look).getByText('Selected')).toBeInTheDocument()
    expect(within(look).queryByRole('button', { name: 'Select photo' })).toBeNull()
    expect(within(look).getByRole('button', { name: 'Previous' })).toBeDisabled()

    fireEvent.click(within(look).getByRole('button', { name: 'Next' }))
    look = screen.getByRole('dialog', { name: 'H2.JPG, 2 of 5' })
    expect(within(look).getByText('Maybe')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    look = screen.getByRole('dialog', { name: 'H4.JPG, 4 of 5' })
    expect(within(look).queryByText('Selected')).toBeNull()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(card()).toHaveAccessibleName('View H3.JPG full screen')

    // Tap the card for full screen, without Select, Maybe and Skip.
    fireEvent.keyDown(card(), { key: 'Enter' })
    const zoom = screen.getByRole('dialog', { name: 'H3.JPG, full screen' })
    expect(within(zoom).queryByRole('button', { name: 'Select photo' })).toBeNull()
    fireEvent.click(within(zoom).getByRole('button', { name: 'Next photo' }))
    expect(screen.getByRole('dialog', { name: 'H4.JPG, full screen' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(card()).toHaveAccessibleName('View H4.JPG full screen')

    fireEvent.click(screen.getByRole('button', { name: 'Back to your picks' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sent).toEqual([])
  })

  it('moves a Maybe to the picks', async () => {
    await open()
    fireEvent.click(filter(/^Maybe/))
    await waitFor(() => expect(cells()).toEqual(['H2.JPG, maybe']))
    fireEvent.click(screen.getByRole('button', { name: 'H2.JPG, maybe' }))
    expect(filter(/^Selected · 3$/)).toBeInTheDocument()
    expect(filter(/^Maybe · 0$/)).toBeInTheDocument()
    await waitFor(() => expect(changes()).toEqual(['H2:picked']))
  })

  it('shows every photo under All, the ones left out dimmed', async () => {
    await open()
    fireEvent.click(filter(/^All$/))
    await waitFor(() => expect(cells()).toHaveLength(5))
    expect(cells()).toEqual(['H1.JPG, selected', 'H2.JPG, maybe', 'H3.JPG, selected', 'H4.JPG, not selected', 'H5.JPG, not selected'])
  })

  it('says when the album is full instead of picking', async () => {
    limitPicks = 300
    await open()
    fireEvent.click(filter(/^All$/))
    await waitFor(() => expect(cells()).toHaveLength(5))
    fireEvent.click(screen.getByRole('button', { name: 'H4.JPG, not selected' }))
    const sheet = screen.getByRole('dialog', { name: 'Album is full' })
    expect(within(sheet).queryByRole('button', { name: 'Review picks and swap' })).toBeNull()
    fireEvent.click(within(sheet).getByRole('button', { name: 'OK' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(sent).toEqual([])
  })

  it('says when nothing is picked yet', async () => {
    limitPicks = 0
    all.forEach((p) => (p.status = p.status === 'picked' ? 'skipped' : p.status))
    try {
      render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}/review`} />)
      expect(await screen.findByText('Nothing selected yet. Swipe right on the photos you love.')).toBeInTheDocument()
      expect(screen.queryByRole('list', { name: 'Photos' })).toBeNull()
    } finally {
      all[0].status = 'picked'
      all[2].status = 'picked'
    }
  })
})
