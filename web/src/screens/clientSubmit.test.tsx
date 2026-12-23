import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { App } from '../App'
import { minutesLabel, type ClientView } from '../client'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import type { PickStatus, ReviewPage, ReviewPhoto } from '../picks'
import { idbPickQueue } from '../pickQueue'
import { nav, SIGNED_OUT } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const TOKEN = 'r7Kq2mAbCdEfGhIjKlMnOp'
const config: AppConfig = {
  ...FALLBACK_CONFIG,
  branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios', whatsapp: '+91 98765 43210', showMadeWith: true },
}

const open: ClientView = {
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
const sentView = (byThisPhone: boolean): ClientView => ({
  state: 'submitted',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-17T10:00:00Z',
  daysLeft: 6,
  picks: 2,
  submission: { at: '2026-12-08T15:44:00Z', byThisPhone, seen: 2400, seconds: 41 * 60 },
})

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
const picked: ReviewPage = { photos: [photo('H1', 'picked'), photo('H3', 'picked')], total: 2, next: 0, picks: 2, maybe: 1 }

let view: ClientView
let submitReply: () => Promise<Response>
let submits: number
let syncSubmitted: boolean
let go: MockInstance<(path: string) => void>
beforeEach(() => {
  view = open
  submits = 0
  syncSubmitted = false
  submitReply = () => reply(200, sentView(true))
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === `/api/client/${TOKEN}/open`) return reply(200, view)
      if (url.includes('/review?')) return reply(200, picked)
      if (url.includes('/picks?')) {
        return reply(200, { picks: 2, seen: {}, phones: 1, albumLimit: 300, changes: [], cursor: 'c', submitted: syncSubmitted })
      }
      if (url === `/api/client/${TOKEN}/picks`) return reply(200, { picks: 2, seen: {}, phones: 1, albumLimit: 300 })
      if (url === `/api/client/${TOKEN}/submit`) {
        submits++
        return submitReply()
      }
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const show = async (path: string) => {
  render(<App config={config} session={SIGNED_OUT} path={path} />)
}

describe('Submit selection', () => {
  it('asks first, says Maybe photos stay behind, then sends', async () => {
    await show(`/s/${TOKEN}/review`)
    await screen.findByRole('list', { name: 'Photos' })
    fireEvent.click(screen.getByRole('button', { name: 'Submit selection' }))
    const dialog = screen.getByRole('dialog', { name: 'Send 2 photos to Friend Studios?' })
    expect(within(dialog).getByText("After sending, you can't change your picks.")).toBeInTheDocument()
    expect(within(dialog).getByText("1 photo is still in Maybe and won't be sent.")).toBeInTheDocument()

    // Go back changes nothing.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(submits).toBe(0)

    fireEvent.click(screen.getByRole('button', { name: 'Submit selection' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send selection' }))
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/s/${TOKEN}`))
    expect(submits).toBe(1)
  })

  it('says why sending failed, and lets the family try again', async () => {
    submitReply = () => reply(409, { error: 'Selections for this gallery are closed.' })
    await show(`/s/${TOKEN}/review`)
    await screen.findByRole('list', { name: 'Photos' })
    fireEvent.click(screen.getByRole('button', { name: 'Submit selection' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send selection' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Selections for this gallery are closed.')
    expect(screen.getByRole('button', { name: 'Send selection' })).toBeEnabled()
    expect(go).not.toHaveBeenCalled()
  })

  it('goes to the link page when another phone sends', async () => {
    syncSubmitted = true
    await show(`/s/${TOKEN}/review`)
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/s/${TOKEN}`))
  })
})

describe('Selection sent', () => {
  it('shows the stats, the WhatsApp message and the selection', async () => {
    view = sentView(true)
    await show(`/s/${TOKEN}`)
    expect(await screen.findByRole('heading', { name: 'Selection sent' })).toBeInTheDocument()
    expect(screen.getByText('photos picked').nextSibling).toHaveTextContent('2')
    expect(screen.getByText('photos seen').nextSibling).toHaveTextContent('2,400')
    expect(screen.getByText('total time').nextSibling).toHaveTextContent('41 min')
    const tell = screen.getByRole('link', { name: 'Tell Friend Studios on WhatsApp' })
    const url = new URL(tell.getAttribute('href')!)
    expect(url.origin + url.pathname).toBe('https://wa.me/919876543210')
    expect(url.searchParams.get('text')).toBe("Hi Friend Studios, we've sent our photo selection for Riya & Kabir: 2 photos.")
    expect(screen.getByRole('link', { name: 'View my selection' })).toHaveAttribute('href', `/s/${TOKEN}/review`)
    expect(screen.getByText('Made with Chuno Photos')).toBeInTheDocument()
  })

  it('shows the other phones that the family already submitted', async () => {
    view = sentView(false)
    await show(`/s/${TOKEN}/pick`)
    expect(await screen.findByRole('heading', { name: 'Your family already submitted' })).toBeInTheDocument()
    expect(screen.getByText(/2 photos were sent to Friend Studios from another phone on 8 Dec\./)).toBeInTheDocument()
    expect(await screen.findByText(/Your picks on this phone were included\./)).toBeInTheDocument()
    expect(screen.getByText('Want to change something? Ask the studio to reopen the selection.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Message Friend Studios' })).toHaveAttribute('href', 'https://wa.me/919876543210')
    expect(screen.getByRole('link', { name: 'View the selection' })).toHaveAttribute('href', `/s/${TOKEN}/review`)
  })

  it('says which picks on this phone missed the selection, and how to add them', async () => {
    // Picked offline; another phone sent the selection before these synced.
    const queue = idbPickQueue(globalThis.indexedDB)
    await queue.put(TOKEN, { photoId: 'H4', status: 'picked', at: '2026-12-08T15:40:00Z', before: 'unseen' })
    await queue.put(TOKEN, { photoId: 'H5', status: 'picked', at: '2026-12-08T15:41:00Z', before: 'unseen' })
    view = sentView(false)
    await show(`/s/${TOKEN}`)
    expect(
      await screen.findByText(
        '2 picks on this phone hadn’t synced yet and weren’t included. Ask Friend Studios to reopen the selection, then open this link again to add them.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/were included\./)).not.toBeInTheDocument()
    expect(screen.queryByText(/Want to change something/)).not.toBeInTheDocument()
  })

  it('counts other changes as changes, and one as one', async () => {
    await idbPickQueue(globalThis.indexedDB).put(TOKEN, { photoId: 'H4', status: 'maybe', at: '2026-12-08T15:40:00Z', before: 'unseen' })
    view = sentView(false)
    await show(`/s/${TOKEN}`)
    expect(
      await screen.findByText(
        '1 change on this phone hadn’t synced yet and wasn’t included. Ask Friend Studios to reopen the selection, then open this link again to add it.',
      ),
    ).toBeInTheDocument()
  })

  it('shows the sent selection without changing it', async () => {
    view = sentView(false)
    await show(`/s/${TOKEN}/review`)
    const list = await screen.findByRole('list', { name: 'Photos' })
    expect(screen.getByRole('heading', { name: 'Your selection' })).toBeInTheDocument()
    // The photos still open big; nothing changes a pick.
    expect(within(list).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['View H1.JPG', 'View H3.JPG'])
    expect(within(list).getAllByRole('img', { name: /selected/ })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Submit selection' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', `/s/${TOKEN}`)
  })

  it('rounds the time spent', () => {
    expect([10, 90, 41 * 60, 65 * 60, 120 * 60].map(minutesLabel)).toEqual(['1 min', '2 min', '41 min', '1 h 5 min', '2 h'])
  })
})
