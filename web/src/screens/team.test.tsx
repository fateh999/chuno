import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, redirectFor, type Permission, type Role, type Session } from '../session'
import { hoursLeft, inviteMessage, lastActive, shortLink, whatsAppURL, type Team } from '../team'

const config: AppConfig = { ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios' } }

const PERMS: Record<Role, Permission[]> = {
  owner: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage'],
  editor: ['galleries.manage', 'exports.read', 'photos.upload'],
  uploader: ['photos.upload'],
}
const as = (role: Role, name = 'Pooja'): Session => ({
  user: { id: role, name, email: `${role}@example.com`, role, permissions: PERMS[role] },
  setupOpen: false,
  checklist: { studioCreated: true, brandingAdded: false, storageReady: false, teamInvited: false },
})

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000 - 60_000).toISOString()

const TEAM: Team = {
  members: [
    { id: 'o', name: '', email: 'owner@friendstudios.in', role: 'owner', lastActiveAt: new Date().toISOString(), you: true },
    { id: 'r', name: 'Rohit', email: 'rohit@gmail.com', role: 'editor', lastActiveAt: new Date().toISOString(), you: false },
  ],
  invites: [{ id: 'i1', name: 'Pooja', email: 'pooja@gmail.com', role: 'editor', expiresAt: inHours(31) }],
}

const TOKEN = 'k3J9xQ7mPq2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const LINK = `https://photos.friendstudios.in/join/${TOKEN}`

const json = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>
let go: ReturnType<typeof vi.spyOn>
/** Replies by path; records every call. */
function serve(routes: Record<string, (body: Record<string, unknown>) => Promise<Response>>) {
  fetchMock.mockImplementation((path: string, init?: RequestInit) => {
    const route = routes[path]
    if (!route) return json(404, { error: 'not found' })
    return route(init?.body ? JSON.parse(String(init.body)) : {})
  })
}
const calls = () => fetchMock.mock.calls.map(([path, init]) => [path, init?.body ? JSON.parse(String(init.body)) : undefined])

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Team', () => {
  it('lists members with role and status, and pending invites', async () => {
    serve({ '/api/team': () => json(200, TEAM) })
    render(<App config={config} session={as('owner', '')} path="/team" />)
    expect(screen.getByRole('heading', { name: 'Team' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Team members' })
    expect(await within(list).findByText('Rohit')).toBeInTheDocument()
    expect(within(list).getByText('You')).toBeInTheDocument()
    expect(within(list).getByText('owner@friendstudios.in')).toBeInTheDocument()
    expect(within(list).getByText('rohit@gmail.com · last active today')).toBeInTheDocument()
    expect(within(list).getByText('Invite sent · expires in 31 hours')).toBeInTheDocument()
    expect(within(list).getByText('Editor · invited')).toBeInTheDocument()
    expect(within(list).getByRole('combobox', { name: 'Role for Rohit' })).toHaveValue('editor')
    // The owner can't be changed or removed.
    expect(within(list).queryByRole('button', { name: 'Remove You' })).toBeNull()
    expect(within(list).queryByRole('combobox', { name: 'Role for You' })).toBeNull()
  })

  it('creates an invite link and offers Copy and WhatsApp', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    let team = { ...TEAM, invites: [] as Team['invites'] }
    serve({
      '/api/team': () => json(200, team),
      '/api/invites': (body) => {
        const invite = { id: 'i2', name: body.name, email: body.email, role: body.role, expiresAt: inHours(48) }
        team = { ...team, invites: [invite as Team['invites'][0]] }
        return json(200, { invite, link: LINK })
      },
    })
    render(<App config={config} session={as('owner', '')} path="/team" />)
    await userEvent.type(screen.getByLabelText('Name'), 'Pooja')
    await userEvent.type(screen.getByLabelText('Email'), 'pooja@gmail.com')
    await userEvent.click(screen.getByRole('radio', { name: 'Uploader' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create invite link' }))

    expect(calls()).toContainEqual(['/api/invites', { name: 'Pooja', email: 'pooja@gmail.com', role: 'uploader' }])
    expect(await screen.findByText('photos.friendstudios.in/join/k3J9xQ…')).toBeInTheDocument()
    expect(screen.getByText('Works once · expires in 48 hours')).toBeInTheDocument()
    expect(screen.getByText('Send it privately: anyone with this link can join.')).toBeInTheDocument()
    const wa = screen.getByRole('link', { name: 'WhatsApp' })
    expect(wa).toHaveAttribute('href', whatsAppURL(inviteMessage('Pooja', 'Friend Studios', 'uploader', LINK)))
    expect(wa).toHaveAttribute('rel', 'noopener noreferrer')
    await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith(LINK)
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    // The list now shows the pending invite.
    expect(await screen.findByText('Uploader · invited')).toBeInTheDocument()
  })

  it('shows invite errors on the field', async () => {
    serve({
      '/api/team': () => json(200, TEAM),
      '/api/invites': () => json(409, { error: 'Someone on the team already uses this email.', field: 'email' }),
    })
    render(<App config={config} session={as('owner', '')} path="/team" />)
    await userEvent.type(screen.getByLabelText('Name'), 'Rohit')
    await userEvent.type(screen.getByLabelText('Email'), 'rohit@gmail.com')
    await userEvent.click(screen.getByRole('button', { name: 'Create invite link' }))
    expect(await screen.findByText('Someone on the team already uses this email.')).toBeInTheDocument()
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
  })

  it('revokes invites, changes roles and removes members', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    serve({
      '/api/team': () => json(200, TEAM),
      '/api/invites/i1/revoke': () => json(204),
      '/api/team/r/role': () => json(204),
      '/api/team/r/remove': () => json(204),
    })
    render(<App config={config} session={as('owner', '')} path="/team" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke invite for Pooja' }))
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Role for Rohit' }), 'uploader')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Rohit' }))
    await waitFor(() => expect(calls().map(([p]) => p)).toContain('/api/team/r/remove'))
    expect(calls()).toContainEqual(['/api/invites/i1/revoke', {}])
    expect(calls()).toContainEqual(['/api/team/r/role', { role: 'uploader' }])
    expect(window.confirm).toHaveBeenCalledWith("Remove Rohit? They'll be logged out on every device.")
  })

  it('leaves storage out of the role legend when storage settings are off', async () => {
    serve({ '/api/team': () => json(200, TEAM) })
    const noStorage = { ...config, features: { ...config.features, storageSettingsEditable: false } }
    render(<App config={noStorage} session={as('owner', '')} path="/team" />)
    expect(screen.getByText(/everything, incl\. team$/)).toBeInTheDocument()
  })

  it('is only for the owner', () => {
    expect(redirectFor('/team', as('editor'), true)).toBe('/')
    expect(redirectFor('/team/invite', as('uploader'), true)).toBe('/')
    expect(redirectFor('/team', as('owner'), true)).toBeNull()
    expect(redirectFor(`/join/${TOKEN}`, { user: null, setupOpen: false }, true)).toBeNull()
  })
})

describe('Invite flow (phones)', () => {
  it('makes the link and shows it once, with pending invites', async () => {
    serve({
      '/api/invites': (body) => json(200, { invite: { id: 'i1', name: body.name, email: body.email, role: body.role, expiresAt: inHours(48) }, link: LINK }),
      '/api/team': () => json(200, { members: [], invites: [{ ...TEAM.invites[0], expiresAt: inHours(48) }] }),
    })
    render(<App config={config} session={as('owner', '')} path="/team/invite" />)
    expect(screen.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/team')
    await userEvent.type(screen.getByLabelText('Name'), 'Pooja')
    await userEvent.type(screen.getByLabelText('Email'), 'pooja@gmail.com')
    expect(screen.getByRole('radio', { name: /Editor/ })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Create invite link' }))

    expect(await screen.findByRole('heading', { name: 'Invite link ready' })).toBeInTheDocument()
    expect(screen.getByText('For Pooja · Editor')).toBeInTheDocument()
    expect(screen.getByText('photos.friendstudios.in/join/k3J9xQ7mPq2…')).toBeInTheDocument()
    expect(screen.getByText('Works once · expires in 48 hours · shown only now')).toBeInTheDocument()
    expect(
      screen.getByText('Send it to Pooja directly, not in a group. Anyone with this link can join Friend Studios as an Editor.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Send on WhatsApp' })).toHaveAttribute(
      'href',
      whatsAppURL(inviteMessage('Pooja', 'Friend Studios', 'editor', LINK)),
    )
    expect(await screen.findByText('Pooja · Editor')).toBeInTheDocument()
    expect(screen.getByText('Expires in 48 hours')).toBeInTheDocument()

    // Going back drops the link: it is never shown again.
    await userEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByText(/k3J9xQ/)).toBeNull()
  })
})

describe('Join', () => {
  const info = { name: 'Pooja', email: 'pooja@gmail.com', role: 'editor', expiresAt: inHours(31) }

  it('shows the invite, then joins and goes to the welcome page', async () => {
    serve({ '/api/join/check': () => json(200, info), '/api/join': () => json(200, { ok: true }) })
    render(<App config={config} path={`/join/${TOKEN}`} />)
    expect(await screen.findByLabelText('Email')).toHaveValue('pooja@gmail.com')
    expect(screen.getByRole('heading', { name: 'Join Friend Studios' })).toBeInTheDocument()
    expect(screen.getByText(/You've been invited as an/)).toHaveTextContent(
      "You've been invited as an Editor: you can create galleries, share client links and export selections.",
    )
    expect(screen.getByLabelText('Email')).toHaveAttribute('readonly')
    expect(screen.getByLabelText('Your name')).toHaveValue('Pooja')
    expect(screen.getByText('This link works once and expires in 31 hours.')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Choose a password'), 'a long password')
    await userEvent.click(screen.getByRole('button', { name: 'Join studio' }))
    expect(calls()).toEqual([
      ['/api/join/check', { token: TOKEN }],
      ['/api/join', { token: TOKEN, name: 'Pooja', password: 'a long password' }],
    ])
    expect(go).toHaveBeenCalledWith('/welcome')
  })

  it('shows a short password error on the field', async () => {
    serve({ '/api/join/check': () => json(200, info), '/api/join': () => json(400, { error: 'Use at least 10 characters.', field: 'password' }) })
    render(<App config={config} path={`/join/${TOKEN}`} />)
    await userEvent.type(await screen.findByLabelText('Choose a password'), 'short')
    await userEvent.click(screen.getByRole('button', { name: 'Join studio' }))
    expect(await screen.findByText('Use at least 10 characters.')).toBeInTheDocument()
    expect(go).not.toHaveBeenCalled()
  })

  it('shows the invalid page for a used, expired or revoked link', async () => {
    serve({ '/api/join/check': () => json(404, { error: "This link isn't valid anymore." }) })
    render(<App config={config} path={`/join/${TOKEN}`} />)
    expect(await screen.findByRole('heading', { name: "This link isn't valid anymore" })).toBeInTheDocument()
    expect(screen.getByText('Ask the studio to send you a new invite. Links work once and expire after 48 hours.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Already joined? Log in' })).toHaveAttribute('href', '/login')
  })

  it('shows the invalid page when the link is used while the form is open', async () => {
    serve({ '/api/join/check': () => json(200, info), '/api/join': () => json(404, { error: "This link isn't valid anymore." }) })
    render(<App config={config} path={`/join/${TOKEN}`} />)
    await userEvent.type(await screen.findByLabelText('Choose a password'), 'a long password')
    await userEvent.click(screen.getByRole('button', { name: 'Join studio' }))
    expect(await screen.findByRole('heading', { name: "This link isn't valid anymore" })).toBeInTheDocument()
  })
})

describe('Roles in the app', () => {
  const noGalleries = { galleries: [], counts: { active: 0, waiting: 0, ready: 0 }, usage: { bytes: 0, photos: 0, galleries: 0 }, limitGB: 0, blocked: '', storageConnected: true }
  beforeEach(() => serve({ '/api/galleries': () => json(200, noGalleries) }))

  it('welcomes a new Editor to galleries without Team or Storage', async () => {
    render(<App config={config} session={as('editor')} path="/welcome" />)
    expect(screen.getByRole('status')).toHaveTextContent("Welcome, PoojaYou're an Editor at Friend Studios.")
    expect(screen.getByRole('heading', { name: 'Galleries' })).toBeInTheDocument()
    await screen.findByRole('heading', { name: 'Create your first gallery' })
    expect(screen.getAllByRole('link', { name: 'New gallery' })).toHaveLength(2)
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull()
    expect(screen.queryByText('Getting set up')).toBeNull()
    expect(screen.queryByText(/storage/i)).toBeNull()
  })

  it('gives an Uploader no gallery creation', async () => {
    render(<App config={config} session={as('uploader')} path="/" />)
    expect(await screen.findByRole('heading', { name: 'Nothing to upload to yet' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /New gallery/ })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull()
  })

  it('shows Team to the owner', async () => {
    render(<App config={config} session={as('owner')} path="/" />)
    expect(screen.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/team')
    await screen.findByText('No galleries yet')
  })
})

describe('invite helpers', () => {
  it('builds the design message', () => {
    expect(inviteMessage('Pooja', 'Friend Studios', 'editor', LINK)).toBe(
      `Hi Pooja! You're invited to join *Friend Studios* on Chuno Photos as an Editor.\nSet up your account here (works once, valid 48 hrs):\n${LINK}`,
    )
    expect(whatsAppURL('a b&c')).toBe('https://wa.me/?text=a%20b%26c')
  })

  it('formats times', () => {
    const now = Date.parse('2026-12-10T12:00:00Z')
    expect(hoursLeft('2026-12-12T12:00:00Z', now)).toBe('48 hours')
    expect(hoursLeft('2026-12-10T12:20:00Z', now)).toBe('1 hour')
    expect(hoursLeft('2026-12-10T11:00:00Z', now)).toBe('1 hour')
    const today = new Date(2026, 11, 10, 18)
    expect(lastActive(new Date(2026, 11, 10, 9).toISOString(), today)).toBe('today')
    expect(lastActive(new Date(2026, 11, 9, 23).toISOString(), today)).toBe('yesterday')
    expect(lastActive(new Date(2026, 11, 8, 9).toISOString(), today)).toBe('2 days ago')
    expect(shortLink(LINK, 6)).toBe('photos.friendstudios.in/join/k3J9xQ…')
  })
})
