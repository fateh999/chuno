// Photos removed by the automatic cleanup (#29): the gallery page and the
// family's sent screens say so instead of showing broken images.
import { IDBFactory } from 'fake-indexeddb'
import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { ClientView } from '../client'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import type { GalleryPage } from '../galleries'
import { nav, SIGNED_OUT, type Session } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const editor: Session = {
  user: { id: '1', name: 'Pooja', email: 'p@example.com', role: 'editor', permissions: ['galleries.manage', 'exports.read', 'photos.upload'] },
  setupOpen: false,
}
const config: AppConfig = { ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios', whatsapp: '+91 98765 43210' } }
const TOKEN = 'r7Kq2mAbCdEfGhIjKlMnOp'
const REMOVED = '2026-12-18T03:00:00Z'

const removed: GalleryPage = {
  id: 'g1',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  eventDate: '2026-12-05',
  albumLimit: 300,
  expiryDays: 15,
  firstSharedAt: '2026-11-30T10:00:00Z',
  expiresAt: '2026-12-15T10:00:00Z',
  pin: false,
  pinCode: '',
  allowMaybe: true,
  watermark: true,
  fullQuality: false,
  downloads: 'off',
  status: 'submitted',
  state: 'submitted',
  photos: 2400,
  picks: 2,
  createdAt: '2026-11-29T10:00:00Z',
  submittedAt: '2026-12-08T15:44:00Z',
  new: false,
  photosRemovedAt: REMOVED,
  submission: {
    seconds: 41 * 60,
    latest: [
      { id: 'p1', filename: 'DSC_0142.JPG', url: '', width: 400, height: 267 },
      { id: 'p2', filename: 'DSC_0007.JPG', url: '', width: 400, height: 267 },
    ],
  },
  progress: null,
  functions: [{ id: 'f1', name: 'Haldi', photos: 2400 }],
  link: `http://localhost:8080/s/${TOKEN}`,
  devices: 3,
}

const sentView = (byThisPhone: boolean): ClientView => ({
  state: 'submitted',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-17T10:00:00Z',
  daysLeft: 0,
  picks: 2,
  photosRemovedAt: REMOVED,
  submission: { at: '2026-12-08T15:44:00Z', byThisPhone, seen: 2400, seconds: 41 * 60 },
})

let view: ClientView
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/galleries/g1') return reply(200, removed)
      if (url === `/api/client/${TOKEN}/open`) return reply(200, view)
      // Thumbnails, swipe and review aren't asked for: there are no files.
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
  vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Gallery page after the cleanup', () => {
  it('says the photos were removed, keeps the picks by name, and offers nothing that needs the files', async () => {
    render(<App config={FALLBACK_CONFIG} session={editor} path="/galleries/g1" />)
    const notice = await screen.findByRole('status')
    expect(notice).toHaveTextContent(/^Photos removed · 18 Dec/)
    expect(notice).toHaveTextContent(
      'Photos are deleted 7 days after the family submits, or 14 days after the link expires. Selections and exports are kept.',
    )
    expect(screen.queryByRole('list', { name: 'Photos' })).not.toBeInTheDocument()
    expect(screen.queryByText('Add more photos')).not.toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Functions' })).getByText('Haldi · 2,400')).toBeInTheDocument()

    const card = screen.getByRole('region', { name: 'Selection' })
    expect(within(card).getByText('picked of 300').previousSibling).toHaveTextContent('2')
    const latest = within(card).getByRole('list', { name: 'Latest picks' })
    expect(within(latest).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['DSC_0142.JPG', 'DSC_0007.JPG'])
    expect(within(card).queryByRole('img')).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Reopen for changes' })).not.toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'Extend 7 days' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Send on WhatsApp' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Gallery settings' })).toBeInTheDocument()
  })
})

describe('Sent screens after the cleanup', () => {
  it('tells the phone that sent the picks they are saved, without a link to the photos', async () => {
    view = sentView(true)
    render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}`} />)
    expect(await screen.findByRole('heading', { name: 'Selection sent' })).toBeInTheDocument()
    expect(screen.getByText('Photos removed on 18 Dec. Your picks are saved with Friend Studios.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'View my selection' })).not.toBeInTheDocument()
    expect(screen.getByText('Friend Studios has your picks and will start designing the album.')).toBeInTheDocument()
  })

  it('tells the other phones the same, without asking to reopen', async () => {
    view = sentView(false)
    render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}`} />)
    expect(await screen.findByRole('heading', { name: 'Your family already submitted' })).toBeInTheDocument()
    expect(screen.getByText('Photos removed on 18 Dec. Your picks are saved with Friend Studios.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'View the selection' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Ask the studio to reopen/)).not.toBeInTheDocument()
  })
})
