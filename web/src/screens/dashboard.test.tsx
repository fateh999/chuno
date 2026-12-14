import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import {
  chipFor,
  expiryText,
  filterGalleries,
  galleryHref,
  gallerySub,
  shortDate,
  type GalleriesResponse,
  type Gallery,
  type GalleryState,
} from '../galleries'
import { nav, type Permission, type Role, type Session } from '../session'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(nav, 'go').mockImplementation(() => {})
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
  checklist: { studioCreated: true, brandingAdded: false, storageReady: true, teamInvited: false },
})

const DAY = 86_400_000
const inDays = (n: number) => new Date(Date.now() + n * DAY - 60_000).toISOString()

function gallery(id: string, name: string, state: GalleryState, extra: Partial<Gallery> = {}): Gallery {
  return {
    id,
    name,
    eventType: 'wedding',
    eventDate: '2026-11-22',
    albumLimit: 300,
    expiryDays: 15,
    firstSharedAt: state === 'draft' ? null : '2026-11-30T10:00:00Z',
    expiresAt: state === 'draft' ? null : inDays(6),
    pin: false,
    allowMaybe: true,
    watermark: true,
    fullQuality: false,
    downloads: 'off',
    status: state === 'draft' ? 'draft' : state === 'submitted' ? 'submitted' : 'shared',
    state,
    photos: 0,
    picks: 0,
    submittedAt: state === 'submitted' ? '2026-12-08T15:44:00Z' : null,
    new: false,
    createdAt: '2026-12-01T10:00:00Z',
    ...extra,
  }
}

const list: GalleriesResponse = {
  galleries: [
    gallery('a', 'Riya & Kabir', 'in_progress', { picks: 212, photos: 2400 }),
    gallery('b', 'Ananya & Dev', 'submitted', { picks: 300, expiresAt: inDays(11), new: true }),
    gallery('c', 'Sana & Arjun', 'not_started', { eventType: 'engagement', expiresAt: inDays(14) }),
    gallery('d', 'Meher & Ishaan', 'draft', { eventDate: '2026-12-05' }),
  ],
  counts: { active: 4, waiting: 2, ready: 1 },
  usage: { bytes: 3.2e9, photos: 9640, galleries: 4 },
  limitGB: 0,
  maxExpiryDays: 365,
  blocked: '',
  storageConnected: true,
}

const open = (role: Role = 'owner', data: GalleriesResponse = list) => {
  fetchMock.mockImplementation((url: string) => (url === '/api/galleries' ? reply(200, data) : reply(404, {})))
  return render(<App config={{ ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios' } }} session={as(role)} path="/" />)
}

const names = () => within(screen.getByRole('list', { name: 'Galleries' })).getAllByRole('listitem').map((li) => li.querySelector('.gallery-name')!.textContent)

describe('Galleries list', () => {
  it('shows each gallery with its chip and expiry, and the header counts', async () => {
    open()
    const rows = await screen.findAllByRole('listitem')
    expect(screen.getByText('Friend Studios', { selector: '.page-eyebrow' })).toBeInTheDocument()
    expect(screen.getByText('4 active · 2 waiting on clients')).toBeInTheDocument()
    expect(screen.getByText('3.2 GB')).toBeInTheDocument()
    expect(screen.getByText('9,640 photos in your bucket · no limit')).toBeInTheDocument()
    expect(rows.map((r) => r.textContent)).toEqual([
      'Riya & KabirWedding · 22 Nov · 2,400 photosIn progress · 212 pickedExpires in 6 days',
      'Ananya & DevWedding · 22 Nov · No photos yetNewSubmitted · 300 picksExpires in 11 days',
      'Sana & ArjunEngagement · 22 Nov · No photos yetNot startedExpires in 14 days',
      'Meher & IshaanWedding · 5 Dec · No photos yetDraftNot shared yet',
    ])
    expect(screen.getByRole('link', { name: 'Meher & Ishaan' })).toHaveAttribute('href', '/galleries/d/upload')
    expect(screen.getByRole('link', { name: 'Open Riya & Kabir' })).toHaveAttribute('href', '/galleries/a')
    expect(screen.getAllByRole('link', { name: /New gallery/ })).toHaveLength(2)
    expect(screen.queryByText('Getting set up')).toBeNull()
  })

  it('filters by waiting on clients and ready for album', async () => {
    open()
    await screen.findAllByRole('listitem')
    const waiting = screen.getByRole('button', { name: /^2\s*waiting on clients$/ })
    await userEvent.click(waiting)
    expect(waiting).toHaveAttribute('aria-pressed', 'true')
    expect(names()).toEqual(['Riya & Kabir', 'Sana & Arjun'])
    await userEvent.click(screen.getByRole('button', { name: /^1\s*ready for album$/ }))
    expect(names()).toEqual(['Ananya & Dev'])
    expect(waiting).toHaveAttribute('aria-pressed', 'false')
    // A second click shows everything again.
    await userEvent.click(screen.getByRole('button', { name: /^1\s*ready for album$/ }))
    expect(names()).toHaveLength(4)
  })

  it('says when a filter has nothing', async () => {
    open('owner', { ...list, galleries: [list.galleries[3]], counts: { active: 1, waiting: 0, ready: 0 } })
    await screen.findAllByRole('listitem')
    await userEvent.click(screen.getByRole('button', { name: /^0\s*ready for album$/ }))
    expect(screen.getByText('No galleries are ready for the album yet.')).toBeInTheDocument()
  })

  it('gives an Uploader the list without New gallery', async () => {
    open('uploader')
    await screen.findAllByRole('listitem')
    expect(screen.queryByRole('link', { name: /New gallery/ })).toBeNull()
  })

  it('shows an Editor one New gallery button besides the rail', async () => {
    open('editor', { ...list, limitGB: 50 })
    await screen.findAllByRole('listitem')
    expect(screen.getAllByRole('link', { name: /New gallery/ })).toHaveLength(2)
    expect(screen.getByText('9,640 photos in your bucket · limit 50 GB')).toBeInTheDocument()
  })

  it('shows an error it gets', async () => {
    fetchMock.mockImplementation(() => reply(500, { error: 'Something went wrong. Try again.' }))
    render(<App config={FALLBACK_CONFIG} session={as('owner')} path="/" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Try again.')
  })
})

describe('gallery helpers', () => {
  it('picks a chip for every state', () => {
    const chip = (state: GalleryState, picks = 0) => chipFor({ state, picks })
    expect(chip('draft')).toEqual({ label: 'Draft', tone: 'neutral' })
    expect(chip('not_started')).toEqual({ label: 'Not started', tone: 'neutral' })
    expect(chip('in_progress', 1212)).toEqual({ label: 'In progress · 1,212 picked', tone: 'primary' })
    expect(chip('submitted', 300)).toEqual({ label: 'Submitted · 300 picks', tone: 'success' })
    expect(chip('submitted', 1)).toEqual({ label: 'Submitted · 1 pick', tone: 'success' })
    expect(chip('expired')).toEqual({ label: 'Expired', tone: 'neutral' })
    expect(chip('closed')).toEqual({ label: 'Closed', tone: 'neutral' })
  })

  it('words the expiry', () => {
    const now = Date.parse('2026-12-10T12:00:00Z')
    const at = (h: number) => new Date(now + h * 3_600_000).toISOString()
    expect(expiryText({ state: 'draft', expiresAt: null }, now)).toBe('Not shared yet')
    expect(expiryText({ state: 'not_started', expiresAt: at(6 * 24) }, now)).toBe('Expires in 6 days')
    expect(expiryText({ state: 'not_started', expiresAt: at(25) }, now)).toBe('Expires in 2 days')
    expect(expiryText({ state: 'in_progress', expiresAt: at(24) }, now)).toBe('Expires in 1 day')
    expect(expiryText({ state: 'in_progress', expiresAt: at(3) }, now)).toBe('Expires today')
    expect(expiryText({ state: 'expired', expiresAt: at(-1) }, now)).toBe('Link expired')
    expect(expiryText({ state: 'closed', expiresAt: at(5) }, now)).toBe('Closed')
  })

  it('formats the row', () => {
    const now = new Date(2026, 11, 10)
    expect(shortDate('2026-11-22', now)).toBe('22 Nov')
    expect(shortDate('2025-11-22', now)).toBe('22 Nov 2025')
    expect(gallerySub({ eventType: 'pre_wedding', eventDate: '2026-12-05', photos: 1 }, now)).toBe('Pre-wedding · 5 Dec · 1 photo')
    expect(galleryHref({ id: 'x', state: 'draft', photos: 0 })).toBe('/galleries/x/upload')
    expect(galleryHref({ id: 'x', state: 'draft', photos: 40, uploading: true })).toBe('/galleries/x/upload')
    expect(galleryHref({ id: 'x', state: 'draft', photos: 40 })).toBe('/galleries/x')
    expect(galleryHref({ id: 'x', state: 'submitted', photos: 40 })).toBe('/galleries/x')
    expect(filterGalleries(list.galleries, 'all')).toHaveLength(4)
    expect(filterGalleries([gallery('e', 'E', 'expired')], 'waiting')).toHaveLength(0)
  })
})
