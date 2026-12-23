import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import { clientLinkMessage, expiryLine, expiryValue, progressFoot, seenPercent, type GalleryPage, type PhotosPage } from '../galleries'
import { nav, type Session } from '../session'
import type { UploadStatus } from '../upload/api'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>
let go: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const editor: Session = {
  user: { id: '1', name: 'Pooja', email: 'p@example.com', role: 'editor', permissions: ['galleries.manage', 'exports.read', 'photos.upload'] },
  setupOpen: false,
}
const uploader: Session = {
  user: { id: '2', name: 'Sameer', email: 's@example.com', role: 'uploader', permissions: ['photos.upload'] },
  setupOpen: false,
}

const LINK = 'http://localhost:8080/s/r7Kq2mAbCdEfGhIjKlMnOp'

const draft: GalleryPage = {
  id: 'g1',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  eventDate: '2026-12-05',
  albumLimit: 300,
  expiryDays: 15,
  firstSharedAt: null,
  expiresAt: null,
  pin: false,
  pinCode: '',
  allowMaybe: true,
  watermark: true,
  fullQuality: false,
  downloads: 'off',
  status: 'draft',
  state: 'draft',
  photos: 2400,
  picks: 0,
  createdAt: '2026-12-10T10:00:00Z',
  submittedAt: null,
  new: false,
  submission: null,
  progress: null,
  functions: [
    { id: 'f1', name: 'Haldi', photos: 420 },
    { id: 'f2', name: 'Wedding', photos: 1980 },
  ],
  link: LINK,
  devices: 0,
}

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000 - 60_000).toISOString()
const shared: GalleryPage = { ...draft, status: 'shared', state: 'not_started', firstSharedAt: new Date().toISOString(), expiresAt: inDays(15) }

const thumbs = (prefix: string, count: number, next = 0): PhotosPage => ({
  photos: Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    filename: `${prefix}_${i + 1}.JPG`,
    url: `https://bucket.example/${prefix}${i}/400.webp?X-Amz-Signature=x`,
    width: 400,
    height: 267,
    full: { url: `https://bucket.example/${prefix}${i}/1600.webp?X-Amz-Signature=x`, width: 1600, height: 1067 },
    status: 'unseen' as const,
  })),
  total: count,
  next,
})

/** Answers the gallery page's requests; returns the POSTs it saw. */
function serve(page: GalleryPage, after: Partial<Record<'share' | 'extend' | 'reopen', GalleryPage>> = {}) {
  const posts: string[] = []
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const action = url.split('/').pop() as 'share' | 'extend' | 'reopen'
      posts.push(action)
      return reply(200, after[action] ?? page)
    }
    if (url === '/api/galleries/g1') return reply(200, page)
    if (url === '/api/galleries/g1/photos?function=f1&offset=0') return reply(200, thumbs('H', 3, 3))
    if (url === '/api/galleries/g1/photos?function=f1&offset=3') return reply(200, thumbs('H2', 2))
    if (url === '/api/galleries/g1/photos?function=f2&offset=0') return reply(200, thumbs('W', 1))
    throw new Error(`unexpected fetch ${url}`)
  })
  return posts
}

const open = (session: Session) => render(<App config={FALLBACK_CONFIG} session={session} path="/galleries/g1" />)

const submitted: GalleryPage = {
  ...shared,
  status: 'submitted',
  state: 'submitted',
  picks: 300,
  devices: 3,
  new: true,
  submittedAt: '2026-12-08T15:44:00Z',
  submission: { seconds: 41 * 60, latest: thumbs('P', 8).photos },
}

describe('Submitted selection', () => {
  it('shows the numbers and the latest picks', async () => {
    serve(submitted)
    open(editor)
    const card = await screen.findByRole('region', { name: 'Selection' })
    expect(within(card).getByText(/^Submitted · 8 Dec, \d{1,2}:\d\d [AP]M$/)).toBeInTheDocument()
    expect(within(card).getByText('picked of 300').previousSibling).toHaveTextContent('300')
    expect(within(card).getByText('devices joined').previousSibling).toHaveTextContent('3')
    expect(within(card).getByText('total time').previousSibling).toHaveTextContent('41 min')
    expect(within(within(card).getByRole('list', { name: 'Latest picks' })).getAllByRole('img')).toHaveLength(8)
    expect(screen.getByText('3 devices · submitted')).toBeInTheDocument()
  })

  it('reopens for changes', async () => {
    const posts = serve(submitted, { reopen: { ...submitted, status: 'shared', state: 'in_progress', submittedAt: null, submission: null, new: false } })
    open(editor)
    const card = await screen.findByRole('region', { name: 'Selection' })
    expect(within(card).getByText(/Reopening keeps their 300 picks and lets them edit again\. The link gets 3 more days\./)).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Reopen for changes' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument())
    expect(posts).toEqual(['reopen'])
  })

  it('shows uploaders the selection, without Reopen', async () => {
    serve({ ...submitted, link: '' })
    open(uploader)
    const card = await screen.findByRole('region', { name: 'Selection' })
    expect(within(card).queryByRole('button', { name: 'Reopen for changes' })).not.toBeInTheDocument()
  })
})

describe('Selection progress', () => {
  const picking: GalleryPage = {
    ...shared,
    state: 'in_progress',
    picks: 212,
    devices: 3,
    progress: { maybe: 18, seen: 1536, lastActivityAt: new Date(Date.now() - 2 * 3_600_000 - 60_000).toISOString(), latest: thumbs('P', 16).photos },
  }

  it('shows picked of the limit, Maybe, the share seen, the latest picks and the last activity', async () => {
    serve(picking)
    open(editor)
    const card = await screen.findByRole('region', { name: 'Selection' })
    expect(within(card).getByText('In progress')).toBeInTheDocument()
    expect(within(card).getByText('picked of 300').previousSibling).toHaveTextContent('212')
    expect(within(card).getByText('in Maybe').previousSibling).toHaveTextContent('18')
    expect(within(card).getByText('of photos seen').previousSibling).toHaveTextContent('64%')
    expect(within(within(card).getByRole('list', { name: 'Latest picks' })).getAllByRole('img')).toHaveLength(16)
    expect(within(card).getByText('Latest picks · last activity 2 hours ago')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Reopen for changes' })).not.toBeInTheDocument()
  })

  it('says Not started until the family picks', async () => {
    serve({ ...shared, progress: { maybe: 0, seen: 0, lastActivityAt: null, latest: [] } })
    open(editor)
    const card = await screen.findByRole('region', { name: 'Selection' })
    expect(within(card).getByText('Not started')).toBeInTheDocument()
    expect(within(card).getByText('of photos seen').previousSibling).toHaveTextContent('0%')
    expect(within(card).queryByRole('list', { name: 'Latest picks' })).not.toBeInTheDocument()
    expect(within(card).getByText('No one has opened the link yet.')).toBeInTheDocument()
  })
})

describe('Progress wording', () => {
  it('rounds the share seen down, so 100% means every photo', () => {
    expect(seenPercent(0, 0)).toBe(0)
    expect(seenPercent(2399, 2400)).toBe(99)
    expect(seenPercent(2400, 2400)).toBe(100)
    expect(seenPercent(1, 3)).toBe(33)
  })

  it('says when a phone was last on the link', () => {
    const now = Date.parse('2026-12-12T12:00:00Z')
    const at = (min: number) => new Date(now - min * 60_000).toISOString()
    expect(progressFoot({ maybe: 0, seen: 0, lastActivityAt: null, latest: [] }, now)).toBe('No one has opened the link yet.')
    expect(progressFoot({ maybe: 0, seen: 4, lastActivityAt: at(5), latest: [] }, now)).toBe('No picks yet · last activity 5 minutes ago')
    expect(progressFoot({ maybe: 0, seen: 4, lastActivityAt: at(0), latest: thumbs('P', 1).photos }, now)).toBe('Latest picks · last activity now')
  })
})

describe('Export for album design', () => {
  it('downloads the CSV and copies the AI instructions for the computer chosen', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve())
    vi.stubGlobal('navigator', { ...navigator, userAgent: 'Mozilla/5.0 (Macintosh)', clipboard: { writeText } })
    serve(submitted)
    open(editor)
    const card = await screen.findByRole('region', { name: 'Export for album design' })
    expect(within(card).getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', '/api/galleries/g1/export.csv')
    expect(within(card).queryByText(/hasn't sent their selection yet/)).not.toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Instructions for Mac. Switch to Windows' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Copy AI instructions' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce())
    expect(writeText.mock.calls[0][0]).toContain('PowerShell on my Windows computer')
    expect(writeText.mock.calls[0][0]).toContain('"Riya & Kabir - album picks"')
    expect(await within(card).findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('says when the family has not sent yet, and when there is nothing to export', async () => {
    serve({ ...shared, state: 'in_progress', picks: 212 })
    open(editor)
    const card = await screen.findByRole('region', { name: 'Export for album design' })
    expect(within(card).getByText("The family hasn't sent their selection yet. The export has their 212 picks so far.")).toBeInTheDocument()
    cleanup()
    serve(shared)
    open(editor)
    const empty = await screen.findByRole('region', { name: 'Export for album design' })
    expect(within(empty).getByText('No picks yet. The export fills up as the family picks.')).toBeInTheDocument()
    expect(within(empty).getByRole('button', { name: 'Download CSV' })).toBeDisabled()
  })

  it('is hidden on drafts and from people who cannot export', async () => {
    serve(draft)
    open(editor)
    await screen.findByRole('heading', { name: 'Riya & Kabir' })
    expect(screen.queryByRole('region', { name: 'Export for album design' })).not.toBeInTheDocument()
    cleanup()
    serve({ ...submitted, link: '' })
    open(uploader)
    await screen.findByRole('region', { name: 'Selection' })
    expect(screen.queryByRole('region', { name: 'Export for album design' })).not.toBeInTheDocument()
  })

  it('offers Copy picks to a folder in Chrome and Edge', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn())
    serve(submitted)
    open(editor)
    const card = await screen.findByRole('region', { name: 'Export for album design' })
    expect(within(card).getByRole('link', { name: 'Copy picks to a folder' })).toHaveAttribute('href', '/galleries/g1/copy')
    expect(within(card).getByText(/right here in the browser\. Nothing is uploaded and your originals are never changed\.$/)).toBeInTheDocument()
    expect(within(card).getByText(/^Copying to a folder works in Chrome and Edge on a computer\./)).toBeInTheDocument()
    cleanup()
    serve(shared)
    open(editor)
    const empty = await screen.findByRole('region', { name: 'Export for album design' })
    expect(within(empty).getByRole('button', { name: 'Copy picks to a folder' })).toBeDisabled()
  })

  it('hides the button in other browsers, with a note', async () => {
    serve(submitted)
    open(editor)
    const card = await screen.findByRole('region', { name: 'Export for album design' })
    expect(within(card).queryByText('Copy picks to a folder')).not.toBeInTheDocument()
    expect(within(card).getByText('Open this page in Chrome or Edge on a computer to copy picks automatically.')).toBeInTheDocument()
    expect(within(card).getByText(/^Download the picks as a CSV/)).toBeInTheDocument()
  })
})

describe('Gallery page', () => {
  it('shows the header and each function with its thumbnails', async () => {
    serve(draft)
    open(editor)
    expect(await screen.findByRole('heading', { name: 'Riya & Kabir' })).toBeInTheDocument()
    expect(screen.getByText('Wedding · 2,400 photos · Album limit 300 · Link expires 15 days after you share it')).toBeInTheDocument()
    const fns = screen.getByRole('group', { name: 'Functions' })
    expect(within(fns).getAllByRole('button').map((b) => b.textContent)).toEqual(['Haldi · 420', 'Wedding · 1,980'])
    expect(within(fns).getByRole('button', { name: 'Haldi · 420' })).toHaveAttribute('aria-pressed', 'true')

    const grid = screen.getByRole('list', { name: 'Photos' })
    await waitFor(() => expect(within(grid).getAllByRole('img')).toHaveLength(3))
    expect(within(grid).getByAltText('H_1.JPG')).toHaveAttribute('src', 'https://bucket.example/H0/400.webp?X-Amz-Signature=x')

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await waitFor(() => expect(within(grid).getAllByRole('img')).toHaveLength(5))
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()

    fireEvent.click(within(fns).getByRole('button', { name: 'Wedding · 1,980' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Photos' })).getAllByRole('img')).toHaveLength(1))
    expect(screen.getByAltText('W_1.JPG')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Choose folder' })).toHaveAttribute('href', '/galleries/g1/upload')
    expect(screen.getByRole('link', { name: 'Gallery settings' })).toHaveAttribute('href', '/galleries/g1/settings')
  })

  it('marks the picks and opens the photos in the locked selection screen', async () => {
    const page = (prefix: string, count: number, next: number): PhotosPage => ({ ...thumbs(prefix, count, next), total: 4 })
    const first = page('H', 3, 3)
    first.photos[0].status = 'picked'
    first.photos[1].status = 'maybe'
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/galleries/g1') return reply(200, draft)
      if (url === '/api/galleries/g1/photos?function=f1&offset=0') return reply(200, first)
      if (url === '/api/galleries/g1/photos?function=f1&offset=3') return reply(200, page('J', 1, 0))
      throw new Error(`unexpected fetch ${url}`)
    })
    open(editor)
    const grid = await screen.findByRole('list', { name: 'Photos' })
    await waitFor(() => expect(within(grid).getAllByRole('button')).toHaveLength(3))
    expect(within(grid).getAllByRole('button').map((b) => b.textContent)).toEqual([', picked', 'Maybe', ''])

    fireEvent.click(within(grid).getByAltText('H_1.JPG'))
    const look = screen.getByRole('dialog', { name: 'Riya & Kabir, Haldi' })
    const card = () => within(look).getByRole('button', { name: /^View .* full screen$/ })
    expect(card()).toHaveAccessibleName('View H_1.JPG full screen')
    expect(within(look).getByText('Haldi · 1 of 4')).toBeInTheDocument()
    // The family's pick shows; the photographer can't change it.
    expect(within(look).getByText('Selected')).toBeInTheDocument()
    expect(within(look).queryByRole('button', { name: 'Select photo' })).toBeNull()
    expect(within(look).queryByRole('button', { name: 'Skip photo' })).toBeNull()
    expect(within(look).getByRole('button', { name: 'Previous' })).toBeDisabled()

    fireEvent.click(within(look).getByRole('button', { name: 'Next' }))
    expect(card()).toHaveAccessibleName('View H_2.JPG full screen')
    expect(within(look).getByText('Maybe')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(card()).toHaveAccessibleName('View H_3.JPG full screen')
    // Past the last loaded photo, the next page loads.
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    await waitFor(() => expect(card()).toHaveAccessibleName('View J_1.JPG full screen'))
    expect(within(look).getByText('Haldi · 4 of 4')).toBeInTheDocument()
    expect(within(look).getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(card()).toHaveAccessibleName('View H_3.JPG full screen')

    // Tap the card for full screen; Esc closes it, then the selection screen.
    fireEvent.keyDown(card(), { key: 'Enter' })
    expect(screen.getByRole('dialog', { name: 'H_3.JPG, full screen' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'H_3.JPG, full screen' })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shares the link on Copy, which starts the expiry clock', async () => {
    const posts = serve(draft, { share: shared })
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    open(editor)
    await screen.findByRole('heading', { name: 'Client link' })
    expect(screen.getByText('localhost:8080/s/r7Kq2m…')).toBeInTheDocument()
    expect(screen.getByText('15 days after sharing')).toBeInTheDocument()
    expect(screen.getByText('Off')).toBeInTheDocument()
    expect(screen.getByText('Not yet')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith(LINK)
    await screen.findByRole('button', { name: 'Copied' })
    await waitFor(() => expect(posts).toEqual(['share']))
    expect(await screen.findByText(/· 15 days$/)).toBeInTheDocument()
    expect(screen.getByText(/Link expires .* \(15 days\)$/)).toBeInTheDocument()
  })

  it('sends the link on WhatsApp with a ready message', async () => {
    const posts = serve(draft)
    open(editor)
    const send = await screen.findByRole('link', { name: 'Send on WhatsApp' })
    const href = new URL(send.getAttribute('href')!)
    expect(href.origin + href.pathname).toBe('https://wa.me/')
    expect(href.searchParams.get('text')).toBe(clientLinkMessage(draft, FALLBACK_CONFIG.branding.studioName, LINK))
    expect(href.searchParams.get('text')).toContain(LINK)
    expect(send).toHaveAttribute('target', '_blank')
    fireEvent.click(send)
    await waitFor(() => expect(posts).toEqual(['share']))
  })

  it('extends the link by 7 days', async () => {
    const posts = serve(shared, { extend: { ...shared, expiryDays: 22, expiresAt: inDays(22) } })
    open(editor)
    fireEvent.click(await screen.findByRole('button', { name: 'Extend 7 days' }))
    expect(await screen.findByText(/Link expires .* \(22 days\)$/)).toBeInTheDocument()
    expect(posts).toEqual(['extend'])
  })

  it('shows uploaders the photos but not the link', async () => {
    serve({ ...draft, link: '' })
    open(uploader)
    await screen.findByRole('heading', { name: 'Riya & Kabir' })
    expect(screen.queryByRole('heading', { name: 'Client link' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Extend 7 days' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Gallery settings' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Choose folder' })).toBeInTheDocument()
  })

  it('says when the gallery is missing', async () => {
    fetchMock.mockImplementation(() => reply(404, { error: 'Not found.' }))
    open(editor)
    expect(await screen.findByRole('heading', { name: 'Gallery not found' })).toBeInTheDocument()
  })
})

describe('Expiry wording', () => {
  const now = Date.parse('2026-12-08T12:00:00Z')
  it('counts days left, and says when it ran out', () => {
    const g = { state: 'not_started' as const, expiryDays: 15, expiresAt: '2026-12-14T12:00:00Z' }
    expect(expiryLine(g, now)).toBe('Link expires 14 Dec (6 days)')
    expect(expiryValue(g, now)).toBe('14 Dec · 6 days')
    const old = { ...g, state: 'expired' as const, expiresAt: '2026-12-03T12:00:00Z' }
    expect(expiryLine(old, now)).toBe('Link expired 3 Dec')
    expect(expiryValue(old, now)).toBe('Expired 3 Dec')
    expect(expiryLine({ ...g, expiresAt: null, expiryDays: 1 }, now)).toBe('Link expires 1 day after you share it')
    expect(expiryValue({ ...g, state: 'closed' }, now)).toBe('Closed')
  })
})

describe('Share links on the upload page', () => {
  const upload = (photos: number): UploadStatus => ({
    gallery: { ...draft, photos },
    functions: [],
    uploaded: [],
    sizes: [400, 1600],
    usedBytes: 0,
    limitGB: 0,
    blocked: '',
  })

  it('is off until there are photos, then shares and opens the gallery page', async () => {
    let photos = 0
    const posts: string[] = []
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(url)
        return reply(200, shared)
      }
      return reply(200, upload(photos))
    })
    const { unmount } = render(<App config={FALLBACK_CONFIG} session={editor} path="/galleries/g1/upload" />)
    expect(await screen.findByRole('button', { name: 'Share links' })).toBeDisabled()
    unmount()

    photos = 2400
    render(<App config={FALLBACK_CONFIG} session={editor} path="/galleries/g1/upload" />)
    const share = await screen.findByRole('button', { name: 'Share links' })
    await waitFor(() => expect(share).toBeEnabled())
    fireEvent.click(share)
    await waitFor(() => expect(go).toHaveBeenCalledWith('/galleries/g1'))
    expect(posts).toEqual(['/api/galleries/g1/share'])
  })

  it('is hidden from uploaders', async () => {
    fetchMock.mockImplementation(() => reply(200, upload(10)))
    render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
    await screen.findByRole('heading', { name: 'Riya & Kabir' })
    expect(screen.queryByRole('button', { name: 'Share links' })).toBeNull()
  })
})

describe('Preview as client', () => {
  it('opens the client link in a new tab, through a short-lived preview token', async () => {
    serve(submitted)
    open(editor)
    const link = await screen.findByRole('link', { name: 'Preview as client' })
    expect(link).toHaveAttribute('href', '/api/galleries/g1/preview')
    expect(link).toHaveAttribute('target', '_blank')
    expect(screen.getByText("See exactly what the family sees. Your swipes aren't saved.")).toBeInTheDocument()
  })

  it('is gone once the photos are removed', async () => {
    serve({ ...submitted, photosRemovedAt: '2026-12-10T03:00:00Z' })
    open(editor)
    await screen.findByRole('region', { name: 'Selection' })
    expect(screen.queryByRole('link', { name: 'Preview as client' })).not.toBeInTheDocument()
  })
})
