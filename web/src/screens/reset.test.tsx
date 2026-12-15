import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, redirectFor, type Session } from '../session'
import { resetMessage, shortLink, whatsAppURL, type Team } from '../team'

const config: AppConfig = { ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios' } }

const owner: Session = {
  user: {
    id: 'o',
    name: '',
    email: 'owner@friendstudios.in',
    role: 'owner',
    permissions: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage'],
  },
  setupOpen: false,
  checklist: { studioCreated: true, brandingAdded: false, storageReady: false, teamInvited: true },
}
const editor: Session = {
  user: { id: 'r', name: 'Rohit', email: 'rohit@gmail.com', role: 'editor', permissions: ['galleries.manage', 'exports.read', 'photos.upload'] },
  setupOpen: false,
}

const now = new Date().toISOString()
const TEAM: Team = {
  members: [
    { id: 'o', name: '', email: 'owner@friendstudios.in', role: 'owner', lastActiveAt: now, you: true },
    { id: 'r', name: 'Rohit', email: 'rohit@gmail.com', role: 'editor', lastActiveAt: now, you: false },
    { id: 's', name: 'Sameer', email: 'sameer@gmail.com', role: 'uploader', lastActiveAt: now, you: false },
  ],
  invites: [],
}

const TOKEN = 'Zq81mPx0Lw2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const LINK = `https://photos.friendstudios.in/reset/${TOKEN}`
const in48h = new Date(Date.now() + 48 * 3_600_000 - 60_000).toISOString()

const json = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>
let go: ReturnType<typeof vi.spyOn>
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

describe('Team: reset links', () => {
  it('sends a reset link for a member and shows it once, with Copy and WhatsApp', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    serve({
      '/api/team': () => json(200, TEAM),
      '/api/team/r/reset-link': () => json(200, { name: 'Rohit', link: LINK, expiresAt: in48h }),
    })
    render(<App config={config} session={owner} path="/team" />)
    const list = screen.getByRole('list', { name: 'Team members' })
    await within(list).findByText('Rohit')
    // Every member gets the button; the owner doesn't.
    expect(within(list).getByRole('button', { name: 'Send reset link to Sameer' })).toBeInTheDocument()
    expect(within(list).queryByRole('button', { name: 'Send reset link to You' })).toBeNull()
    expect(within(list).getAllByRole('button', { name: /^Send reset link/ })).toHaveLength(2)

    await userEvent.click(within(list).getByRole('button', { name: 'Send reset link to Rohit' }))
    expect(calls()).toContainEqual(['/api/team/r/reset-link', {}])
    const row = within(list).getByText('Rohit').closest('li') as HTMLElement
    expect(await within(row).findByText('photos.friendstudios.in/reset/Zq81mP…')).toBeInTheDocument()
    expect(within(row).getByText('Reset link for Rohit · works once · expires in 48 hours')).toBeInTheDocument()
    expect(within(row).getByText("Send it privately: anyone with this link can set Rohit's password.")).toBeInTheDocument()
    const wa = within(row).getByRole('link', { name: 'WhatsApp' })
    expect(wa).toHaveAttribute('href', whatsAppURL(resetMessage('Rohit', 'Friend Studios', LINK)))
    expect(wa).toHaveAttribute('rel', 'noopener noreferrer')
    await userEvent.click(within(row).getByRole('button', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith(LINK)
  })

  it('shows the error when the member is gone', async () => {
    serve({ '/api/team': () => json(200, TEAM), '/api/team/s/reset-link': () => json(404, { error: 'Not found.' }) })
    render(<App config={config} session={owner} path="/team" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Send reset link to Sameer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not found.')
    expect(screen.queryByRole('link', { name: 'WhatsApp' })).toBeNull()
  })
})

describe('Reset page', () => {
  const info = { name: 'Rohit', email: 'rohit@gmail.com', expiresAt: in48h }

  it('sets a new password and signs in', async () => {
    serve({ '/api/reset/check': () => json(200, info), '/api/reset': () => json(200, { ok: true }) })
    render(<App config={config} path={`/reset/${TOKEN}`} />)
    expect(await screen.findByLabelText('Email')).toHaveValue('rohit@gmail.com')
    expect(screen.getByLabelText('Email')).toHaveAttribute('readonly')
    expect(screen.getByRole('heading', { name: 'Set a new password' })).toBeInTheDocument()
    expect(screen.getByText("Friend Studios sent you this reset link. You'll be logged out on your other devices.")).toBeInTheDocument()
    expect(screen.getByLabelText('New password')).toHaveAttribute('placeholder', 'At least 10 characters')

    await userEvent.type(screen.getByLabelText('New password'), 'a long password')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'a long password')
    await userEvent.click(screen.getByRole('button', { name: 'Save and log in' }))
    expect(calls()).toEqual([
      ['/api/reset/check', { token: TOKEN }],
      ['/api/reset', { token: TOKEN, password: 'a long password' }],
    ])
    expect(go).toHaveBeenCalledWith('/password-saved')
  })

  it("doesn't send passwords that don't match", async () => {
    serve({ '/api/reset/check': () => json(200, info) })
    render(<App config={config} path={`/reset/${TOKEN}`} />)
    await userEvent.type(await screen.findByLabelText('New password'), 'a long password')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'a long passwort')
    await userEvent.click(screen.getByRole('button', { name: 'Save and log in' }))
    expect(await screen.findByText("The passwords don't match.")).toBeInTheDocument()
    expect(screen.getByLabelText('Repeat password')).toHaveAttribute('aria-invalid', 'true')
    expect(calls().map(([p]) => p)).not.toContain('/api/reset')
  })

  it('shows a short password error on the field', async () => {
    serve({ '/api/reset/check': () => json(200, info), '/api/reset': () => json(400, { error: 'Use at least 10 characters.', field: 'password' }) })
    render(<App config={config} path={`/reset/${TOKEN}`} />)
    await userEvent.type(await screen.findByLabelText('New password'), 'short')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'short')
    await userEvent.click(screen.getByRole('button', { name: 'Save and log in' }))
    expect(await screen.findByText('Use at least 10 characters.')).toBeInTheDocument()
    expect(screen.getByLabelText('New password')).toHaveAttribute('aria-invalid', 'true')
    expect(go).not.toHaveBeenCalled()
  })

  it('shows the invalid page for a used, expired or replaced link', async () => {
    serve({ '/api/reset/check': () => json(404, { error: "This link isn't valid anymore." }) })
    render(<App config={config} path={`/reset/${TOKEN}`} />)
    expect(await screen.findByRole('heading', { name: "This link isn't valid anymore" })).toBeInTheDocument()
    expect(
      screen.getByText('Ask your studio owner to send you a new reset link. Links work once and expire after 48 hours.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to log in' })).toHaveAttribute('href', '/login')
  })

  it('shows the invalid page when the link is used while the form is open', async () => {
    serve({ '/api/reset/check': () => json(200, info), '/api/reset': () => json(404, { error: "This link isn't valid anymore." }) })
    render(<App config={config} path={`/reset/${TOKEN}`} />)
    await userEvent.type(await screen.findByLabelText('New password'), 'a long password')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'a long password')
    await userEvent.click(screen.getByRole('button', { name: 'Save and log in' }))
    expect(await screen.findByRole('heading', { name: "This link isn't valid anymore" })).toBeInTheDocument()
  })

  it('works signed in or out, and says so after saving', async () => {
    expect(redirectFor(`/reset/${TOKEN}`, { user: null, setupOpen: false }, true)).toBeNull()
    expect(redirectFor(`/reset/${TOKEN}`, editor, true)).toBeNull()
    render(<App config={config} session={editor} path="/password-saved" />)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent("Password savedYou're logged in. Your other devices were logged out."))
    expect(screen.getByRole('heading', { name: 'Galleries' })).toBeInTheDocument()
  })
})

describe('Login', () => {
  it('tells members to ask the owner for a reset link', () => {
    render(<App config={config} path="/login" />)
    expect(screen.getByText(/Ask your studio owner to send you a reset link\./)).toHaveTextContent(
      'Forgot your password? Ask your studio owner to send you a reset link.',
    )
  })
})

describe('reset helpers', () => {
  it('builds the WhatsApp message and short link', () => {
    expect(resetMessage('Rohit', 'Friend Studios', LINK)).toBe(
      `Hi Rohit! Here's a link to set a new password for *Friend Studios* on Chuno Photos.\nIt works once and is valid for 48 hrs:\n${LINK}`,
    )
    expect(shortLink(LINK, 6)).toBe('photos.friendstudios.in/reset/Zq81mP…')
  })
})
