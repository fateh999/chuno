import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { ClientView } from '../client'
import * as photoCache from '../components/photoCache'
import { FALLBACK_CONFIG } from '../config'
import type { PickChange, SwipePhoto } from '../picks'
import { SIGNED_OUT } from '../session'
import { clampZoom, MAX_ZOOM, zoomAt } from '../zoom'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))
const TOKEN = 'r7Kq2mAbCdEfGhIjKlMnOp'

const view: ClientView = {
  state: 'open',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-17T10:00:00Z',
  daysLeft: 6,
  picks: 0,
  watermark: true,
  allowMaybe: true,
  photos: 2,
  functions: [{ id: 'f1', name: 'Haldi', photos: 2, seen: 0 }],
  returning: true,
}

const photo = (id: string, hd: boolean): SwipePhoto => ({
  id,
  filename: `${id}.JPG`,
  url: `https://bucket.example/${id}/1600.webp`,
  hdUrl: hd ? `https://bucket.example/${id}/3000.webp` : undefined,
  width: 1600,
  height: 1067,
  status: 'unseen',
})

let photos: SwipePhoto[]
let sent: PickChange[]
beforeEach(() => {
  photos = [photo('H1', true), photo('H2', false)]
  sent = []
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/open')) return reply(200, view)
      if (url.includes('/photos?')) return reply(200, { photos, total: photos.length, next: 0 })
      if (url.includes('/picks?')) return reply(200, { picks: 0, seen: {}, phones: 1, albumLimit: 300, changes: [], cursor: 'c' })
      sent.push(...(JSON.parse(init!.body as string) as { changes: PickChange[] }).changes)
      return reply(200, { picks: 1, seen: {}, phones: 1, albumLimit: 300 })
    }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const openZoom = async () => {
  render(<App config={FALLBACK_CONFIG} session={SIGNED_OUT} path={`/s/${TOKEN}/pick`} />)
  const card = await screen.findByRole('button', { name: 'View H1.JPG full screen' })
  // A tap: down and up in the same place.
  fireEvent.pointerDown(card, { clientX: 100, pointerId: 1 })
  fireEvent.pointerUp(card, { clientX: 101, pointerId: 1 })
  return screen.getByRole('dialog', { name: 'H1.JPG, full screen' })
}

describe('Full screen', () => {
  it('opens on a tap, with the filename and where the photo is', async () => {
    const zoom = await openZoom()
    expect(within(zoom).getByText('Haldi · 1 of 2')).toBeInTheDocument()
    expect(within(zoom).getByText('Pinch to zoom')).toBeInTheDocument()
    expect(within(zoom).getByRole('img', { name: 'H1.JPG' })).toBeInTheDocument()
    fireEvent.click(within(zoom).getByRole('button', { name: 'Close full screen' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('loads the 3000 px copy on View full quality', async () => {
    let done!: () => void
    const load = vi.spyOn(photoCache, 'loadPhoto').mockImplementation(() => new Promise<undefined>((ok) => (done = () => ok(undefined))))
    const zoom = await openZoom()
    fireEvent.click(within(zoom).getByRole('button', { name: /View full quality/ }))
    expect(load).toHaveBeenCalledWith('https://bucket.example/H1/3000.webp')
    expect(within(zoom).getByRole('button', { name: /Loading full quality/ })).toBeDisabled()
    await act(async () => done())
    expect(within(zoom).getByRole('button', { name: /Full quality$/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('has no full-quality button when the gallery has it off', async () => {
    photos = [photo('H1', false), photo('H2', false)]
    const zoom = await openZoom()
    expect(within(zoom).queryByRole('button', { name: /full quality/ })).toBeNull()
  })

  it('picks from full screen and moves on', async () => {
    const zoom = await openZoom()
    fireEvent.click(within(zoom).getByRole('button', { name: 'Maybe' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(sent.map((c) => `${c.photoId}:${c.status}`)).toEqual(['H1:maybe']))
    expect(screen.getByRole('button', { name: 'View H2.JPG full screen' })).toBeInTheDocument()
  })

  it('closes with Escape, and opens with Enter', async () => {
    await openZoom()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: 'View H1.JPG full screen' }), { key: 'Enter' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('zoom', () => {
  const photo3x2 = { width: 1500, height: 1000 }
  const box = { width: 300, height: 600 }
  it('stays between 1× and the most, and keeps the photo on screen', () => {
    expect(clampZoom({ scale: 0.5, x: 40, y: 0 }, photo3x2, box)).toEqual({ scale: 1, x: 0, y: 0 })
    expect(clampZoom({ scale: 9, x: 0, y: 0 }, photo3x2, box).scale).toBe(MAX_ZOOM)
    // At 2×, the 300×200 photo is 600×400: 150 px to each side, none up or down.
    expect(clampZoom({ scale: 2, x: 500, y: 80 }, photo3x2, box)).toEqual({ scale: 2, x: 150, y: 0 })
    expect(clampZoom({ scale: 2, x: -500, y: 0 }, photo3x2, box).x).toBe(-150)
  })

  it('zooms in on the point under the finger', () => {
    // A point 60 px left of the middle stays put: the photo moves right.
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 2, { x: -60, y: 0 })).toEqual({ scale: 2, x: 60, y: 0 })
    expect(zoomAt({ scale: 2, x: 60, y: 0 }, 1, { x: -60, y: 0 })).toEqual({ scale: 1, x: 0, y: 0 })
  })
})
