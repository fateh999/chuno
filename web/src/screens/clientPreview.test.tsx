import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { ClientView } from '../client'
import * as photoCache from '../components/photoCache'
import { FALLBACK_CONFIG } from '../config'
import type { SwipePhoto } from '../picks'
import { nav, SIGNED_OUT } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))
const TOKEN = 'preview.AQIDBAUGBwgJCgsMDQ4PEAAAAABrSdKA.c2lnbmF0dXJl'
const view: ClientView = {
  state: 'open',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-17T10:00:00Z',
  daysLeft: 6,
  picks: 48,
  watermark: true,
  allowMaybe: true,
  photos: 3,
  functions: [{ id: 'f1', name: 'Haldi', photos: 3, seen: 0 }],
  preview: true,
}
const photo = (id: string): SwipePhoto => ({ id, filename: `${id}.JPG`, url: `https://bucket.example/${id}/1600.webp`, width: 1600, height: 1067, status: 'unseen' })

let writes: string[]
beforeEach(() => {
  writes = []
  sessionStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && !url.endsWith('/open')) writes.push(url)
      if (url.endsWith('/open')) return reply(200, view)
      if (url.includes('/photos?')) return reply(200, { photos: [photo('H1'), photo('H2'), photo('H3')], total: 3, next: 0 })
      if (url.includes('/picks?')) return reply(200, { picks: 48, seen: {}, phones: 1, changes: [], cursor: 'c1' })
      return reply(403, { error: "Preview: your swipes aren't saved." })
    }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(photoCache, 'preloadPhoto').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const show = (path: string) => {
  window.history.replaceState(null, '', path)
  render(<App config={FALLBACK_CONFIG} session={SIGNED_OUT} path={path} />)
}

describe('Preview as client', () => {
  it('says it is a preview, and Start selecting records nothing', async () => {
    const go = vi.spyOn(nav, 'go').mockImplementation(() => {})
    show(`/s/${TOKEN}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Start selecting' }))
    expect(screen.getByText("Preview: your swipes aren't saved")).toBeInTheDocument()
    expect(go).toHaveBeenCalledWith(`/s/${TOKEN}/pick`)
    expect(writes).toEqual([])
  })

  it('shows swipes on this tab only, and never sends them', async () => {
    show(`/s/${TOKEN}/pick`)
    await screen.findByRole('img', { name: 'H1.JPG' })
    expect(screen.getByText("Preview: your swipes aren't saved")).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maybe' }))
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('49 / 300 selected')
    // Kept in the tab, for the preview's other pages.
    await waitFor(() =>
      expect(JSON.parse(sessionStorage.getItem(`chuno.preview.${TOKEN}`) ?? '[]').map((c: { photoId: string; status: string }) => `${c.photoId}:${c.status}`)).toEqual([
        'H1:picked',
        'H2:maybe',
      ]),
    )
    await new Promise((r) => setTimeout(r, 50))
    expect(writes).toEqual([])
    expect(screen.queryByText(/^Saved|Saving/)).not.toBeInTheDocument()
    expect(screen.getByText('Not saved: preview')).toBeInTheDocument()
  })
})
