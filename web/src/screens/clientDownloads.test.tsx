import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientView } from '../client'
import type { SwipePhoto } from '../picks'
import { ClientDone, ClientSentOther } from './ClientSent'
import { ClientZoom } from './ClientZoom'

const TOKEN = 'tok'
const sent = (over: Partial<ClientView> = {}): ClientView => ({
  state: 'submitted',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: null,
  daysLeft: null,
  picks: 2,
  submission: { at: '2026-12-11T10:00:00Z', byThisPhone: true, seen: 40, seconds: 600 },
  ...over,
})
const reply = (status: number, body: unknown) => Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))

let saved: { href: string; download: string }[]
beforeEach(() => {
  saved = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ href: this.href, download: this.download })
  })
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:zip', revokeObjectURL: () => {} }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Download my photos', () => {
  it('is not there when the gallery has downloads off', () => {
    render(<ClientDone token={TOKEN} view={sent()} />)
    expect(screen.queryByRole('button', { name: /download/i })).toBeNull()
  })

  it('zips the picks on the phone and saves them', async () => {
    const fetch = vi.fn((url: string) => {
      if (url === `/api/client/${TOKEN}/downloads`)
        return reply(200, {
          files: [
            { id: 'a', name: 'DSC 1.webp', function: 'Haldi', url: 'https://bucket/a', bytes: 3 },
            { id: 'b', name: 'शादी.jpg', function: 'Wedding', url: 'https://bucket/b', bytes: 2 },
          ],
          bytes: 5,
        })
      return reply(200, url.endsWith('/a') ? 'abc' : 'de')
    })
    vi.stubGlobal('fetch', fetch)
    render(<ClientDone token={TOKEN} view={sent({ downloads: 'picks' })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Download my 2 photos' }))
    await screen.findByText('Saved 2 photos as a zip. Look in your Downloads or Files.')
    expect(saved).toEqual([{ href: 'blob:zip', download: 'Riya & Kabir - photos.zip' }])
    expect(fetch).toHaveBeenCalledWith('https://bucket/a', expect.anything())
    expect(screen.getByRole('button', { name: 'Download again' })).toBeTruthy()
  })

  it('says what went wrong when the server refuses', async () => {
    vi.stubGlobal('fetch', vi.fn(() => reply(403, { error: "This gallery doesn't allow downloads." })))
    render(<ClientDone token={TOKEN} view={sent({ downloads: 'all' })} />)
    fireEvent.click(screen.getByRole('button', { name: 'Download all photos' }))
    expect((await screen.findByRole('alert')).textContent).toBe("This gallery doesn't allow downloads.")
    expect(saved).toEqual([])
  })

  it('is on the other phones too', () => {
    render(<ClientSentOther token={TOKEN} view={sent({ downloads: 'picks', submission: { ...sent().submission!, byThisPhone: false } })} />)
    expect(screen.getByRole('button', { name: 'Download my 2 photos' })).toBeTruthy()
  })
})

describe('Download from full screen', () => {
  const photo: SwipePhoto = { id: 'p1', filename: 'DSC 1.JPG', url: 'https://bucket/p1', width: 1600, height: 1067, status: 'picked' }
  const zoom = (onDownload?: () => Promise<string | null>) =>
    render(<ClientZoom photo={photo} caption="Haldi · 1 of 2" watermark allowMaybe onDecide={() => {}} onClose={() => {}} onDownload={onDownload} />)

  beforeEach(() => vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null))

  it('has no download button unless allowed', () => {
    zoom()
    expect(screen.queryByRole('button', { name: 'Download this photo' })).toBeNull()
  })

  it('saves the photo and says so', async () => {
    const download = vi.fn(() => Promise.resolve(null))
    zoom(download)
    fireEvent.click(screen.getByRole('button', { name: 'Download this photo' }))
    await screen.findByText('Saved to your downloads')
    expect(download).toHaveBeenCalledOnce()
  })

  it('shows why a download was refused', async () => {
    zoom(() => Promise.resolve('Only selected photos can be downloaded from this gallery.'))
    fireEvent.click(screen.getByRole('button', { name: 'Download this photo' }))
    await waitFor(() => expect(screen.getByText('Only selected photos can be downloaded from this gallery.')).toBeTruthy())
  })
})
