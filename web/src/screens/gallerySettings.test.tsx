import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import { expiryDaysFor, isoDay, type GalleryPage, type GallerySettings } from '../galleries'
import { nav, type Session } from '../session'
import { MSG_CLOSED, MSG_FULL_QUALITY_LATER } from './GallerySettings'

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
  photos: 0,
  picks: 0,
  createdAt: '2026-12-01T10:00:00Z',
  submittedAt: null,
  new: false,
  submission: null,
  progress: null,
  functions: [],
  link: 'http://localhost:8080/s/r7Kq2mAbCdEfGhIjKlMnOp',
  devices: 0,
}

interface Seen {
  method: string
  url: string
  body?: GallerySettings
}

/** A small fake of the gallery API: settings apply to the page it keeps. */
function serve(start: GalleryPage, refuse?: { field: string; error: string }) {
  let page = start
  const seen: Seen[] = []
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(init.body as string) as GallerySettings) : undefined
    if (method !== 'GET') seen.push({ method, url, body })
    if (method === 'GET' && url === '/api/galleries/g1') return reply(200, page)
    if (method === 'PUT' && url === '/api/galleries/g1/settings') {
      if (refuse) return reply(400, refuse)
      page = { ...page, ...body, pinCode: body?.pin && !page.pinCode ? '4821' : page.pinCode }
      return reply(200, page)
    }
    if (method === 'POST' && url === '/api/galleries/g1/pin') return reply(200, (page = { ...page, pinCode: '7305' }))
    if (method === 'POST' && url === '/api/galleries/g1/extend') return reply(200, (page = { ...page, expiryDays: page.expiryDays + 7 }))
    if (method === 'POST' && url === '/api/galleries/g1/close') return reply(200, (page = { ...page, status: 'closed', state: 'closed' }))
    if (method === 'DELETE' && url === '/api/galleries/g1') return reply(204)
    throw new Error(`unexpected ${method} ${url}`)
  })
  return seen
}

const open = (session = editor) => render(<App config={FALLBACK_CONFIG} session={session} path="/galleries/g1/settings" />)
const toggle = (name: string) => fireEvent.click(screen.getByRole('switch', { name }))

describe('Gallery settings', () => {
  it('shows the gallery’s settings as designed', async () => {
    serve(draft)
    open()
    expect(await screen.findByText('Riya & Kabir')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Gallery settings' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to gallery' })).toHaveAttribute('href', '/galleries/g1')
    expect(screen.getByLabelText('Album limit')).toHaveValue(300)
    // Before the first share there is no date yet: the link works for days.
    expect(screen.getByLabelText('Link works for (days)')).toHaveValue(15)
    expect(screen.getByRole('switch', { name: 'Allow “Maybe”' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('switch', { name: 'Ask for a PIN' })).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryByLabelText('PIN')).toBeNull()
    expect(screen.getByRole('link', { name: 'Edit watermark' })).toHaveAttribute('href', '/settings/watermark')
    expect(screen.getByText(/It discourages screenshots and saving; it can't stop someone with technical skills\./)).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'They can download' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Danger zone' })).toBeInTheDocument()
  })

  it('saves each switch at once, with the other settings unchanged', async () => {
    const seen = serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    toggle('Allow “Maybe”')
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Allow “Maybe”' })).toHaveAttribute('aria-checked', 'false'))
    expect(seen).toEqual([
      {
        method: 'PUT',
        url: '/api/galleries/g1/settings',
        body: { albumLimit: 300, allowMaybe: false, expiryDays: 15, pin: false, watermark: true, fullQuality: false, downloads: 'off' },
      },
    ])
    expect(screen.getByText('Saved')).toBeInTheDocument()
  })

  it('turns the PIN on, shows the code and makes a new one', async () => {
    const seen = serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    toggle('Ask for a PIN')
    expect(await screen.findByLabelText('PIN')).toHaveValue('4821')
    expect(screen.getByLabelText('PIN')).toHaveAttribute('readonly')
    fireEvent.click(screen.getByRole('button', { name: 'New PIN' }))
    await waitFor(() => expect(screen.getByLabelText('PIN')).toHaveValue('7305'))
    expect(seen.map((s) => `${s.method} ${s.url.split('/').pop()}`)).toEqual(['PUT settings', 'POST pin'])
  })

  it('saves typed numbers when the field is left, and shows the server’s message', async () => {
    const seen = serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    fireEvent.change(screen.getByLabelText('Album limit'), { target: { value: '250' } })
    expect(seen).toEqual([])
    fireEvent.blur(screen.getByLabelText('Album limit'))
    await waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0].body).toMatchObject({ albumLimit: 250, expiryDays: 15 })

    fireEvent.click(screen.getByRole('button', { name: '+7 days' }))
    await waitFor(() => expect(screen.getByLabelText('Link works for (days)')).toHaveValue(22))
  })

  it('shows a refused field under the field', async () => {
    serve(draft, { field: 'albumLimit', error: 'Enter a number from 1 to 10,000.' })
    open()
    await screen.findByText('Riya & Kabir')
    fireEvent.change(screen.getByLabelText('Album limit'), { target: { value: '0' } })
    fireEvent.blur(screen.getByLabelText('Album limit'))
    expect(await screen.findByText('Enter a number from 1 to 10,000.')).toBeInTheDocument()
    expect(screen.getByLabelText('Album limit')).toHaveAttribute('aria-invalid', 'true')
  })

  it('picks a date once the link is shared, and saves it as days', async () => {
    const sharedAt = new Date(2026, 11, 1, 18, 30)
    const seen = serve({
      ...draft,
      status: 'shared',
      state: 'not_started',
      firstSharedAt: sharedAt.toISOString(),
      expiresAt: new Date(2026, 11, 16, 18, 30).toISOString(),
    })
    open()
    await screen.findByText('Riya & Kabir')
    const date = screen.getByLabelText('Link expires on')
    expect(date).toHaveValue('2026-12-16')
    fireEvent.change(date, { target: { value: '2026-12-21' } })
    fireEvent.blur(date)
    await waitFor(() => expect(seen).toHaveLength(1))
    expect(seen[0].body?.expiryDays).toBe(20)
  })

  it('says full quality only applies to new uploads when photos are already in', async () => {
    serve({ ...draft, photos: 2400 })
    open()
    await screen.findByText('Riya & Kabir')
    toggle('Full-quality view')
    expect(await screen.findByText(MSG_FULL_QUALITY_LATER)).toBeInTheDocument()
    toggle('Full-quality view')
    await waitFor(() => expect(screen.queryByText(MSG_FULL_QUALITY_LATER)).toBeNull())
  })

  it('has no note when there are no photos yet', async () => {
    serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    toggle('Full-quality view')
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Full-quality view' })).toHaveAttribute('aria-checked', 'true'))
    expect(screen.queryByText(MSG_FULL_QUALITY_LATER)).toBeNull()
  })

  it('allows downloads of their picks, then of all photos', async () => {
    const seen = serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    toggle('Allow downloads')
    const group = await screen.findByRole('radiogroup', { name: 'They can download' })
    expect(within(group).getByRole('radio', { name: 'Their picks' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(group).getByRole('radio', { name: 'All photos' }))
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'All photos' })).toHaveAttribute('aria-checked', 'true'))
    expect(seen.map((s) => s.body?.downloads)).toEqual(['picks', 'all'])
  })

  it('closes selections after asking, then locks the settings', async () => {
    const seen = serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    fireEvent.click(screen.getByRole('button', { name: 'Close selections' }))
    const ask = screen.getByRole('group', { name: 'Close selections now' })
    expect(within(ask).getByText('Close selections for the family now?')).toBeInTheDocument()
    fireEvent.click(within(ask).getByRole('button', { name: 'Close selections' }))
    expect(await screen.findByText(MSG_CLOSED)).toBeInTheDocument()
    expect(seen.map((s) => s.url)).toEqual(['/api/galleries/g1/close'])
    expect(screen.getByLabelText('Album limit')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Close selections' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete gallery' })).toBeEnabled()
  })

  it('deletes the gallery after asking, then goes to the galleries', async () => {
    const seen = serve(draft)
    open()
    await screen.findByText('Riya & Kabir')
    fireEvent.click(screen.getByRole('button', { name: 'Delete gallery' }))
    const ask = screen.getByRole('group', { name: 'Delete gallery' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(seen).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Delete gallery' }))
    expect(screen.getByText('Delete Riya & Kabir? This can\'t be undone.')).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('group', { name: 'Delete gallery' })).getByRole('button', { name: 'Delete gallery' }))
    await waitFor(() => expect(go).toHaveBeenCalledWith('/'))
    expect(seen).toEqual([{ method: 'DELETE', url: '/api/galleries/g1', body: undefined }])
  })

  it('tells uploaders they can’t change settings', () => {
    serve(draft)
    open(uploader)
    expect(screen.getByRole('alert')).toHaveTextContent('Only the studio owner and editors can change gallery settings.')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('expiryDaysFor', () => {
  it('counts calendar days from the day of the first share', () => {
    const shared = new Date(2026, 11, 1, 23, 50).toISOString()
    expect(expiryDaysFor(shared, '2026-12-16')).toBe(15)
    expect(expiryDaysFor(shared, isoDay(shared))).toBe(0)
    // Across a month and a year.
    expect(expiryDaysFor(shared, '2027-01-05')).toBe(35)
  })
})
