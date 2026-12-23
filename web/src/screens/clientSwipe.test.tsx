import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { ClientView } from '../client'
import * as photoCache from '../components/photoCache'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { firstUnseen, pickDelta, queueChange, type PickChange, type SwipePhoto, type SwipePhotos } from '../picks'
import { SIGNED_OUT } from '../session'
import { idbPickQueue } from '../pickQueue'
import { POLL_MS } from '../usePickSync'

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
  picks: 48,
  watermark: true,
  allowMaybe: true,
  photos: 8,
  functions: [
    { id: 'f1', name: 'Haldi', photos: 5, seen: 1 },
    { id: 'f2', name: 'Mehendi', photos: 3, seen: 0 },
  ],
  returning: true,
}

const photo = (id: string, status: SwipePhoto['status'] = 'unseen'): SwipePhoto => ({
  id,
  filename: `${id}.JPG`,
  url: `https://bucket.example/${id}/1600.webp?X-Amz-Signature=x`,
  width: 1600,
  height: 1067,
  status,
})

const pages: Record<string, SwipePhotos> = {
  f1: { photos: [photo('H1', 'picked'), photo('H2'), photo('H3'), photo('H4'), photo('H5')], total: 5, next: 0 },
  f2: { photos: [photo('M1'), photo('M2'), photo('M3')], total: 3, next: 0 },
}

let sent: { changes: PickChange[]; seconds: number }[]
let picksReply: () => Promise<Response>
let syncReply: () => Promise<Response>
let preload: ReturnType<typeof vi.spyOn>
/** Fails every request to the picks API, as with no internet. */
let noInternet: boolean
beforeEach(() => {
  sent = []
  noInternet = false
  picksReply = () => reply(200, { picks: 49, seen: {}, phones: 1 })
  syncReply = () => reply(200, { picks: 48, seen: {}, phones: 1, changes: [], cursor: 'c1' })
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url === `/api/client/${TOKEN}/open`) return reply(200, view)
      const photos = /\/photos\?function=(\w+)&offset=0$/.exec(url)
      if (photos) return reply(200, pages[photos[1]])
      if (url.startsWith(`/api/client/${TOKEN}/picks`) && noInternet) return Promise.reject(new TypeError('Failed to fetch'))
      if (url.startsWith(`/api/client/${TOKEN}/picks?`)) return syncReply()
      if (url === `/api/client/${TOKEN}/picks`) {
        sent.push(JSON.parse(init!.body as string))
        return picksReply()
      }
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  preload = vi.spyOn(photoCache, 'preloadPhoto').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const open = async (path = `/s/${TOKEN}/pick`) => {
  window.history.replaceState(null, '', path)
  render(<App config={config} session={SIGNED_OUT} path={path.split('?')[0]} />)
  await screen.findByRole('img', { name: /\.JPG$/ })
}
const shown = () => screen.getAllByRole('img', { name: /\.JPG$/ })[0].getAttribute('aria-label')
const changes = () => sent.flatMap((s) => s.changes.map((c) => `${c.photoId}:${c.status}`))
/** Each photo's last sent status. */
const final = () => Object.fromEntries(sent.flatMap((s) => s.changes.map((c) => [c.photoId, c.status])))

describe('Swipe to pick', () => {
  it('starts at the first photo nobody has swiped, with the picks so far', async () => {
    await open()
    expect(screen.getByRole('link', { name: 'Review picks' })).toHaveAttribute('href', `/s/${TOKEN}/review`)
    expect(shown()).toBe('H2.JPG')
    expect(screen.getByText('Riya & Kabir')).toBeInTheDocument()
    expect(screen.getByText('6 days left')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Haldi' })).toHaveAttribute('aria-selected', 'true')
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('48 / 300 selected')
    expect(screen.getByText('Photo 2 of 8')).toBeInTheDocument()
    expect(screen.getByText('Haldi', { selector: '.swipe-caption span' })).toBeInTheDocument()
    // The next three load while this one is on screen.
    await waitFor(() => expect(preload.mock.calls.map((c: unknown[]) => c[0])).toEqual([pages.f1.photos[2].url, pages.f1.photos[3].url, pages.f1.photos[4].url]))
  })

  it('selects, skips and parks as Maybe, saving each at once', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    expect(shown()).toBe('H3.JPG')
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('49 / 300 selected')
    fireEvent.click(screen.getByRole('button', { name: 'Skip photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maybe' }))
    expect(shown()).toBe('H5.JPG')
    await waitFor(() => expect(changes()).toEqual(['H2:picked', 'H3:skipped', 'H4:maybe']))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
  })

  it('undoes the last swipe and shows that photo again', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(shown()).toBe('H2.JPG')
    await waitFor(() => expect(changes()).toEqual(['H2:picked', 'H2:unseen']))
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
  })

  it('swipes right to select and left to skip; a short drag does nothing', async () => {
    await open()
    const card = () => document.querySelector('.swipe-card:not(.swipe-leave)')!
    const drag = (dx: number) => {
      fireEvent.pointerDown(card(), { clientX: 200, pointerId: 1 })
      fireEvent.pointerMove(card(), { clientX: 200 + dx, pointerId: 1 })
      fireEvent.pointerUp(card(), { clientX: 200 + dx, pointerId: 1 })
    }
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, value: 350 })
    drag(40)
    expect(shown()).toBe('H2.JPG')
    drag(140)
    expect(shown()).toBe('H3.JPG')
    drag(-140)
    expect(shown()).toBe('H4.JPG')
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    await waitFor(() => expect(changes()).toEqual(['H2:picked', 'H3:skipped']))
  })

  it('takes arrow keys on a computer', async () => {
    await open()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    // Picked and undone before it was sent: only the undo goes.
    await waitFor(() => expect(final()).toEqual({ H2: 'skipped', H3: 'maybe', H4: 'unseen' }))
    expect(shown()).toBe('H4.JPG')
  })

  it('moves with the arrows without picking', async () => {
    await open()
    expect(shown()).toBe('H2.JPG')
    fireEvent.click(screen.getByRole('button', { name: 'Previous photo' }))
    expect(shown()).toBe('H1.JPG')
    expect(screen.queryByRole('button', { name: 'Previous photo' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Next photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next photo' }))
    expect(shown()).toBe('H5.JPG')
    expect(screen.queryByRole('button', { name: 'Next photo' })).toBeNull()
    // Picking still works where the arrows led.
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    await waitFor(() => expect(final()).toEqual({ H5: 'picked' }))
  })

  it('opens at the photo Review picks asks for', async () => {
    await open(`/s/${TOKEN}/pick?function=f1&photo=H4`)
    expect(shown()).toBe('H4.JPG')
    expect(screen.getByRole('tab', { name: 'Haldi' })).toHaveAttribute('aria-selected', 'true')
  })

  it('moves on to the next function at the end of one', async () => {
    await open()
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: 'Skip photo' }))
    expect(screen.getByText('You’ve seen every photo in Haldi.')).toBeInTheDocument()
    expect(screen.getByText('Photo 5 of 8')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Next: Mehendi' }))
    await waitFor(() => expect(shown()).toBe('M1.JPG'))
    expect(screen.getByRole('tab', { name: 'Mehendi' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Photo 6 of 8')).toBeInTheDocument()
  })

  it('opens at the function the link asks for', async () => {
    await open(`/s/${TOKEN}/pick?function=f2`)
    expect(shown()).toBe('M1.JPG')
  })

  it('hides Maybe when the gallery turned it off', async () => {
    view.allowMaybe = false
    try {
      await open()
      expect(screen.queryByRole('button', { name: 'Maybe' })).toBeNull()
      fireEvent.keyDown(window, { key: 'ArrowUp' })
      expect(shown()).toBe('H2.JPG')
    } finally {
      view.allowMaybe = true
    }
  })

  it('says when a change isn’t saved yet, and when it was refused', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      picksReply = () => reply(503, { error: 'Something went wrong.' })
      await open()
      fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
      expect(await screen.findByText('Not saved yet. Trying again…')).toBeInTheDocument()
      picksReply = () => reply(200, { picks: 49, seen: {}, phones: 1 })
      await act(() => vi.advanceTimersByTimeAsync(5000))
      expect(await screen.findByText('Saved')).toBeInTheDocument()
      expect(changes()).toEqual(['H2:picked', 'H2:picked'])

      picksReply = () => reply(409, { error: 'Selections for this gallery are closed.' })
      fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('Selections for this gallery are closed.')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Picks the server refused', () => {
  it('keeps them on the phone, to send if the studio reopens the selection', async () => {
    picksReply = () => reply(409, { error: 'Your family already sent the selection. Ask the studio to reopen it to make changes.' })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your family already sent the selection.')
    // Give a delete time to finish, if one was started.
    await new Promise((r) => setTimeout(r, 50))
    const kept = await idbPickQueue(globalThis.indexedDB).load(TOKEN)
    expect(kept.map((c) => `${c.photoId}:${c.status}`)).toEqual(['H2:picked'])
  })
})

describe('Picking together and offline', () => {
  it('keeps picking with no internet, and sends the picks when back online', async () => {
    noInternet = true
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Skip photo' }))
    expect(await screen.findByText('No internet. Keep picking.')).toBeInTheDocument()
    expect(screen.getByText('2 picks saved on this phone. They’ll sync when you’re back online.')).toBeInTheDocument()
    expect(await screen.findByText('Saved on this phone')).toBeInTheDocument()
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('49 / 300 selected')

    noInternet = false
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(changes()).toEqual(['H2:picked', 'H3:skipped']))
    await waitFor(() => expect(screen.queryByText('No internet. Keep picking.')).toBeNull())
    expect(screen.getByText('Saved')).toBeInTheDocument()
  })

  it('keeps unsent picks on the phone through a reload', async () => {
    noInternet = true
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    await screen.findByText('2 picks saved on this phone. They’ll sync when you’re back online.')
    cleanup()

    // Reopened, still offline: the two picks show, and it goes on from H4.
    await open()
    expect(shown()).toBe('H4.JPG')
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('50 / 300 selected')
    noInternet = false
    act(() => void window.dispatchEvent(new Event('online')))
    await waitFor(() => expect(final()).toEqual({ H2: 'picked', H3: 'picked' }))
  })

  it('shows what other phones pick, and how many are picking', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const asks: string[] = []
      syncReply = () => {
        asks.push('ask')
        // The first ask only has the selection; later ones what changed since.
        return asks.length === 1
          ? reply(200, { picks: 48, seen: {}, phones: 1, changes: [], cursor: 'c1' })
          : reply(200, { picks: 50, seen: {}, phones: 3, changes: [{ photoId: 'H3', status: 'picked' }], cursor: 'c2' })
      }
      await open()
      expect(screen.queryByText('phones picking together', { exact: false })).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(POLL_MS))
      expect(await screen.findByText('3 phones picking together')).toBeInTheDocument()
      expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('50 / 300 selected')
      expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/picks\?device=[\w-]+&since=c1$/), expect.anything())
      fireEvent.click(screen.getByRole('button', { name: 'Skip photo' }))
      // H3 was picked on another phone.
      expect(shown()).toBe('H3.JPG')
      expect(screen.getByText('Selected', { selector: '.swipe-stamp' })).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops at the album limit, counting every phone, and allows skipping', async () => {
    const limit = { ...view, picks: 300 }
    vi.mocked(fetch).mockImplementation(((url: string, init?: RequestInit) => {
      if (url === `/api/client/${TOKEN}/open`) return reply(200, limit)
      if (url.includes('/photos?')) return reply(200, pages.f1)
      if (url.includes('/picks?')) return reply(200, { picks: 300, seen: {}, phones: 2, changes: [], cursor: 'c' })
      sent.push(JSON.parse(init!.body as string))
      return reply(200, { picks: 300, seen: {}, phones: 2 })
    }) as typeof fetch)
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    const sheet = screen.getByRole('dialog', { name: 'Album is full' })
    expect(sheet).toHaveTextContent('Your family has picked 300 of 300, across all phones.')
    expect(sheet).toBeVisible()
    expect(shown()).toBe('H2.JPG')
    expect(within(sheet).getByRole('button', { name: 'Review picks and swap' })).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Keep looking (skip only)' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Skip photo' }))
    expect(shown()).toBe('H3.JPG')
    await waitFor(() => expect(changes()).toEqual(['H2:skipped']))
  })

  it('puts a photo back when another phone took the last place first', async () => {
    // The photographer also lowered the limit meanwhile.
    picksReply = () => reply(200, { picks: 250, seen: {}, phones: 2, albumLimit: 250, refused: ['H2'] })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Select photo' }))
    expect(await screen.findByRole('dialog', { name: 'Album is full' })).toBeInTheDocument()
    expect(document.querySelector('.swipe-counts > span')).toHaveTextContent('250 / 250 selected')
    expect(screen.getByRole('dialog')).toHaveTextContent('Your family has picked 250 of 250')
    // H2 is back on screen, unseen, as the server kept it.
    expect(shown()).toBe('H2.JPG')
    expect(document.querySelector('.swipe-card:not(.swipe-leave) .swipe-stamp')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keep looking (skip only)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Skip photo' }))
    expect(shown()).toBe('H3.JPG')
  })
})

describe('picks helpers', () => {
  it('counts picks, finds the start and keeps one queued change per photo', () => {
    expect(pickDelta('unseen', 'picked')).toBe(1)
    expect(pickDelta('picked', 'unseen')).toBe(-1)
    expect(pickDelta('maybe', 'skipped')).toBe(0)
    expect(firstUnseen([photo('a', 'picked'), photo('b')])).toBe(1)
    expect(firstUnseen([photo('a', 'picked')])).toBe(-1)
    const q = queueChange(queueChange<PickChange>([], { photoId: 'a', status: 'picked', at: '1' }), { photoId: 'b', status: 'skipped', at: '2' })
    expect(queueChange(q, { photoId: 'a', status: 'unseen', at: '3' }).map((c) => `${c.photoId}:${c.status}`)).toEqual(['b:skipped', 'a:unseen'])
  })
})

