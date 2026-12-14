import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import { checkGallery, MSG, type GalleriesResponse, type Gallery } from '../galleries'
import { nav, redirectFor, type Permission, type Role, type Session } from '../session'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>
let go: ReturnType<typeof vi.spyOn>

/** Answers each API path with the next reply queued for it. */
function routes(table: Record<string, (() => Promise<Response>)[]>) {
  fetchMock.mockImplementation((url: string) => {
    const queue = table[url]
    if (!queue?.length) throw new Error(`unexpected fetch ${url}`)
    return queue.length > 1 ? queue.shift()!() : queue[0]()
  })
}

const posted = () => {
  const call = fetchMock.mock.calls.find(([url, init]) => url === '/api/galleries' && init?.method === 'POST')
  return call ? JSON.parse(call[1].body as string) : undefined
}

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const PERMS: Record<Role, Permission[]> = {
  owner: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage'],
  editor: ['galleries.manage', 'exports.read', 'photos.upload'],
  uploader: ['photos.upload'],
}
const as = (role: Role): Session => ({
  user: { id: '1', name: 'Pooja', email: 'p@example.com', role, permissions: PERMS[role] },
  setupOpen: false,
})

const ready: GalleriesResponse = {
  galleries: [],
  counts: { active: 0, waiting: 0, ready: 0 },
  usage: { bytes: 0, photos: 0, galleries: 0 },
  limitGB: 0,
  maxExpiryDays: 365,
  blocked: '',
  storageConnected: true,
}

const created: Gallery = {
  id: 'g1',
  name: 'Meher & Ishaan',
  eventType: 'wedding',
  eventDate: '2026-12-05',
  albumLimit: 300,
  expiryDays: 15,
  firstSharedAt: null,
  expiresAt: null,
  pin: false,
  allowMaybe: true,
  watermark: true,
  fullQuality: false,
  downloads: 'off',
  status: 'draft',
  state: 'draft',
  photos: 0,
  picks: 0,
  createdAt: '2026-12-10T10:00:00Z',
  submittedAt: null,
  new: false,
}

const open = (role: Role = 'owner') => render(<App config={FALLBACK_CONFIG} session={as(role)} path="/galleries/new" />)

describe('New gallery', () => {
  it('matches the design, with its defaults', async () => {
    routes({ '/api/galleries': [() => reply(200, ready)] })
    open()
    expect(screen.getByRole('heading', { name: 'New gallery' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'All galleries' })).toHaveAttribute('href', '/')
    expect(screen.getByLabelText('Couple or gallery name')).toHaveAttribute('placeholder', 'Meher & Ishaan')
    expect(screen.getByRole('radio', { name: 'Wedding' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '15 days' })).toBeChecked()
    expect(screen.getByLabelText('Album limit')).toHaveValue(300)
    expect(screen.getByText('How many photos the family can pick')).toBeInTheDocument()
    expect(screen.getByText('Counted from when you first share a link')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Ask for a PIN' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: 'Watermark' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Full-quality view' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: 'Allow downloads' })).not.toBeChecked()
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/')
    expect(screen.getByRole('heading', { name: 'What happens next' })).toBeInTheDocument()
    expect(screen.getByText('Drop the event folder. Each subfolder becomes a function.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Create & add photos' })).toBeEnabled()
  })

  it('shows every problem at once and sends nothing', async () => {
    routes({ '/api/galleries': [() => reply(200, ready)] })
    open()
    fireEvent.change(screen.getByLabelText('Event date'), { target: { value: '' } })
    await userEvent.clear(screen.getByLabelText('Album limit'))
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    await userEvent.type(screen.getByLabelText('Days'), '400')
    await userEvent.click(screen.getByRole('button', { name: 'Create & add photos' }))
    expect(screen.getByLabelText('Couple or gallery name')).toHaveAccessibleDescription(MSG.name)
    expect(screen.getByLabelText('Event date')).toHaveAccessibleDescription(MSG.eventDate)
    expect(screen.getByLabelText('Album limit')).toHaveAccessibleDescription(MSG.albumLimit)
    expect(screen.getByLabelText('Days')).toHaveAccessibleDescription(MSG.expiryDays(365))
    expect(screen.getByLabelText('Album limit')).toHaveAttribute('aria-invalid', 'true')
    expect(posted()).toBeUndefined()
  })

  it('offers only expiries the server takes', async () => {
    routes({ '/api/galleries': [() => reply(200, { ...ready, maxExpiryDays: 10 })] })
    open()
    expect(await screen.findByRole('radio', { name: '7 days' })).toBeChecked()
    expect(screen.queryByRole('radio', { name: '15 days' })).toBeNull()
    expect(screen.queryByRole('radio', { name: '30 days' })).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    expect(screen.getByText('From 1 to 10 days')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Days'), '11')
    await userEvent.click(screen.getByRole('button', { name: 'Create & add photos' }))
    expect(screen.getByLabelText('Days')).toHaveAccessibleDescription(MSG.expiryDays(10))
    expect(posted()).toBeUndefined()
  })

  it('creates the gallery and goes to add photos', async () => {
    routes({ '/api/galleries': [() => reply(200, ready), () => reply(201, created)] })
    open('editor')
    await userEvent.type(screen.getByLabelText('Couple or gallery name'), '  Meher & Ishaan ')
    fireEvent.change(screen.getByLabelText('Event date'), { target: { value: '2026-12-05' } })
    await userEvent.click(screen.getByRole('radio', { name: 'Pre-wedding' }))
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }))
    await userEvent.type(screen.getByLabelText('Days'), '45')
    await userEvent.click(screen.getByRole('switch', { name: 'Ask for a PIN' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Watermark' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Full-quality view' }))
    await userEvent.click(screen.getByRole('switch', { name: 'Allow downloads' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create & add photos' }))
    expect(posted()).toEqual({
      name: 'Meher & Ishaan',
      eventType: 'pre_wedding',
      eventDate: '2026-12-05',
      albumLimit: 300,
      expiryDays: 45,
      pin: true,
      watermark: false,
      fullQuality: true,
      downloads: 'picks',
    })
    expect(go).toHaveBeenCalledWith('/galleries/g1/upload')
  })

  it("shows the server's message on its field", async () => {
    routes({ '/api/galleries': [() => reply(200, ready), () => reply(400, { error: 'Keep the name under 100 characters.', field: 'name' })] })
    open()
    await userEvent.type(screen.getByLabelText('Couple or gallery name'), 'Riya & Kabir')
    await userEvent.click(screen.getByRole('button', { name: 'Create & add photos' }))
    expect(await screen.findByText('Keep the name under 100 characters.')).toBeInTheDocument()
    expect(go).not.toHaveBeenCalled()
  })

  it('asks the owner to connect storage first', async () => {
    routes({ '/api/galleries': [() => reply(200, { ...ready, blocked: 'Connect storage before making a gallery.', storageConnected: false })] })
    open()
    expect(await screen.findByRole('alert')).toHaveTextContent('Connect storage before making a gallery.')
    expect(screen.getByRole('link', { name: 'Connect storage' })).toHaveAttribute('href', '/settings/storage')
    expect(screen.getByRole('button', { name: 'Create & add photos' })).toBeDisabled()
  })

  it('tells an Editor to ask the owner, without a Storage link', async () => {
    const ask = "Storage isn't connected yet. Ask the studio owner to connect it."
    routes({ '/api/galleries': [() => reply(200, { ...ready, blocked: ask, storageConnected: false })] })
    open('editor')
    expect(await screen.findByRole('alert')).toHaveTextContent(ask)
    expect(screen.queryByRole('link', { name: 'Connect storage' })).toBeNull()
  })

  it('shows the limit when the server refuses', async () => {
    const full = 'This studio can have 2 open galleries at a time. Close one to make a new gallery.'
    routes({ '/api/galleries': [() => reply(200, ready), () => reply(409, { error: full })] })
    open()
    await userEvent.type(screen.getByLabelText('Couple or gallery name'), 'Riya & Kabir')
    await userEvent.click(screen.getByRole('button', { name: 'Create & add photos' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(full)
    expect(screen.getByRole('button', { name: 'Create & add photos' })).toBeDisabled()
  })

  it('keeps Uploaders out', () => {
    expect(redirectFor('/galleries/new', as('uploader'), true)).toBe('/')
    expect(redirectFor('/galleries/new', as('editor'), true)).toBeNull()
  })

  it('checks the form like the server', () => {
    const ok = { name: 'A', eventDate: '2026-12-05', albumLimit: '1', customDays: '', custom: false, maxDays: 365 }
    expect(checkGallery(ok)).toEqual({})
    expect(checkGallery({ ...ok, name: 'é'.repeat(101) })).toEqual({ name: MSG.nameLong })
    expect(checkGallery({ ...ok, albumLimit: '10001' })).toEqual({ albumLimit: MSG.albumLimit })
    expect(checkGallery({ ...ok, albumLimit: '2.5' })).toEqual({ albumLimit: MSG.albumLimit })
    expect(checkGallery({ ...ok, custom: true, customDays: '365' })).toEqual({})
    expect(checkGallery({ ...ok, custom: true, customDays: '0' })).toEqual({ expiryDays: MSG.expiryDays(365) })
  })
})
