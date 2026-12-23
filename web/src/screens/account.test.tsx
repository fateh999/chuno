import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, redirectFor, type Session } from '../session'
import { timeAgo } from '../time'

// The server's messages (account.go).
const WRONG_PASSWORD = "That isn't your current password."
const WRONG_RECOVERY = "That code isn't right or has expired. Ask for a new one."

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

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const owner: Session = {
  user: { id: '1', name: 'Owner', email: 'owner@friendstudios.in', role: 'owner', permissions: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage', 'email.manage'] },
  setupOpen: false,
}
const signedOut: Session = { user: null, setupOpen: false }
const withFeatures = (patch: Partial<AppConfig['features']>): AppConfig => ({
  ...FALLBACK_CONFIG,
  features: { ...FALLBACK_CONFIG.features, ...patch },
})

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
const mac = { id: 'a', label: 'Chrome on Mac', city: 'Lucknow', lastSeen: minutesAgo(0), current: true }
const phone = { id: 'b', label: 'Safari on iPhone', lastSeen: minutesAgo(2 * 24 * 60), current: false }

const sentBody = (path: string) => {
  const call = fetchMock.mock.calls.find(([url]) => url === path)
  return call && JSON.parse(call[1].body)
}

describe('Settings', () => {
  it('shows the five tabs with Account selected', async () => {
    routes({ '/api/account/devices': [() => reply(200, { devices: [mac] })] })
    render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/account" />)
    const tabs = screen.getByRole('navigation', { name: 'Settings sections' })
    expect(within(tabs).getAllByRole('link').map((a) => a.textContent)).toEqual(['Branding', 'Watermark', 'Storage', 'Email', 'Account'])
    expect(within(tabs).getByRole('link', { name: 'Account' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('heading', { level: 1, name: 'Account' })).toBeInTheDocument()
    await screen.findByText('Chrome on Mac')
  })

  it('shows Storage when storage settings are off', () => {
    render(<App config={withFeatures({ storageSettingsEditable: false })} session={owner} path="/settings/branding" />)
    expect(screen.getByRole('link', { name: 'Storage' })).toBeInTheDocument()
  })

  it.each([
    ['/settings', '/settings/branding'],
    ['/settings/nope', '/settings/branding'],
    ['/settings/account/x', '/settings/branding'],
    ['/settings/storage', null],
    ['/settings/account', null],
  ] as const)('redirects %s', (path, want) => {
    expect(redirectFor(path, owner, true)).toBe(want)
  })
})

describe('Account', () => {
  const renderAccount = () => render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/account" />)

  it('lists devices with city and last seen', async () => {
    routes({ '/api/account/devices': [() => reply(200, { devices: [mac, phone] })] })
    renderAccount()
    expect(await screen.findByText('Lucknow · now')).toBeInTheDocument()
    expect(screen.getByText('2 days ago')).toBeInTheDocument()
    expect(screen.getByText('This device')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Log out Safari on iPhone' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Log out of all other devices' })).toBeInTheDocument()
  })

  it('saves name and email', async () => {
    routes({
      '/api/account/devices': [() => reply(200, { devices: [mac] })],
      '/api/account/profile': [() => reply(200, { name: 'Asha', email: 'asha@example.com' })],
    })
    renderAccount()
    expect(screen.getByLabelText('Name')).toHaveValue('Owner')
    expect(screen.getByLabelText('Email')).toHaveValue('owner@friendstudios.in')
    await userEvent.clear(screen.getByLabelText('Name'))
    await userEvent.type(screen.getByLabelText('Name'), 'Asha')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(sentBody('/api/account/profile')).toEqual({ name: 'Asha', email: 'owner@friendstudios.in' })
  })

  it('changes the password and reloads the devices', async () => {
    routes({
      '/api/account/devices': [() => reply(200, { devices: [mac, phone] }), () => reply(200, { devices: [mac] })],
      '/api/account/password': [() => reply(200, { ok: true })],
    })
    renderAccount()
    await screen.findByText('Safari on iPhone')
    await userEvent.type(screen.getByLabelText('Current password'), 'a long password')
    await userEvent.type(screen.getByLabelText('New password'), 'another long one')
    await userEvent.click(screen.getByRole('button', { name: 'Update password' }))

    expect(await screen.findByText('Password updated. Your other devices are logged out.')).toBeInTheDocument()
    expect(sentBody('/api/account/password')).toEqual({ currentPassword: 'a long password', newPassword: 'another long one' })
    expect(screen.getByLabelText('Current password')).toHaveValue('')
    expect(await screen.findByText('Lucknow · now')).toBeInTheDocument()
    expect(screen.queryByText('Safari on iPhone')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Log out of all other devices' })).toBeNull()
  })

  it('turns an email notification off and on', async () => {
    routes({
      '/api/account/devices': [() => reply(200, { devices: [mac] })],
      '/api/account/notifications': [
        () => reply(200, { notifications: [{ kind: 'selection_sent', on: true }] }),
        () => reply(200, { notifications: [{ kind: 'selection_sent', on: false }] }),
        () => reply(500, { error: 'Something went wrong.' }),
      ],
    })
    render(<App config={withFeatures({ email: true })} session={owner} path="/settings/account" />)
    const card = screen.getByRole('heading', { name: 'Email notifications' }).parentElement!
    expect(within(card).getByText('Sent to owner@friendstudios.in.')).toBeInTheDocument()
    const sw = await within(card).findByRole('switch', { name: 'A family sends their picks' })
    expect(sw).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(sw)
    expect(sw).toHaveAttribute('aria-checked', 'false')
    const posted = fetchMock.mock.calls.filter(([url, init]) => url === '/api/account/notifications' && init?.body)
    expect(JSON.parse(posted[0][1].body)).toEqual({ kind: 'selection_sent', on: false })
    // A failed save puts the switch back.
    await userEvent.click(sw)
    expect(await within(card).findByRole('alert')).toHaveTextContent('Something went wrong.')
    expect(sw).toHaveAttribute('aria-checked', 'false')
  })

  it('says when email is off, and asks the server nothing', () => {
    routes({ '/api/account/devices': [() => reply(200, { devices: [mac] })] })
    render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/account" />)
    expect(screen.getByRole('link', { name: 'Settings → Email' })).toHaveAttribute('href', '/settings/email')
    expect(screen.queryByRole('switch')).toBeNull()
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain('/api/account/notifications')
  })

  it('has no email notifications for uploaders', () => {
    routes({ '/api/account/devices': [() => reply(200, { devices: [mac] })] })
    const uploader: Session = { user: { ...owner.user!, role: 'uploader', permissions: ['photos.upload'] }, setupOpen: false }
    render(<App config={withFeatures({ email: true })} session={uploader} path="/settings/account" />)
    expect(screen.queryByRole('heading', { name: 'Email notifications' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Email' })).toBeNull()
  })

  it('tells editors the owner sets email up', () => {
    routes({ '/api/account/devices': [() => reply(200, { devices: [mac] })] })
    const editor: Session = { user: { ...owner.user!, role: 'editor', permissions: ['galleries.manage', 'exports.read', 'photos.upload'] }, setupOpen: false }
    render(<App config={FALLBACK_CONFIG} session={editor} path="/settings/account" />)
    expect(screen.getByText('Email is off. The studio owner can set it up.')).toBeInTheDocument()
    expect(redirectFor('/settings/email', editor, true)).toBe('/settings/account')
    expect(redirectFor('/settings/email', owner, true)).toBeNull()
  })

  it('shows a wrong current password on its field', async () => {
    routes({
      '/api/account/devices': [() => reply(200, { devices: [mac] })],
      '/api/account/password': [() => reply(403, { error: WRONG_PASSWORD, field: 'currentPassword' })],
    })
    renderAccount()
    await userEvent.type(screen.getByLabelText('Current password'), 'wrong one!!')
    await userEvent.type(screen.getByLabelText('New password'), 'another long one')
    await userEvent.click(screen.getByRole('button', { name: 'Update password' }))
    const field = screen.getByLabelText('Current password')
    expect(await screen.findByText(WRONG_PASSWORD)).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('logs out one device', async () => {
    routes({
      '/api/account/devices': [() => reply(200, { devices: [mac, phone] }), () => reply(200, { devices: [mac] })],
      '/api/account/devices/b/logout': [() => reply(200, { ok: true, loggedOut: false })],
    })
    renderAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Log out Safari on iPhone' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/account/devices/b/logout')).toBe(true)
    await screen.findByText('Lucknow · now')
    expect(screen.queryByText('Safari on iPhone')).toBeNull()
  })

  it('logs out all other devices', async () => {
    routes({
      '/api/account/devices': [() => reply(200, { devices: [mac, phone] }), () => reply(200, { devices: [mac] })],
      '/api/account/devices/logout-others': [() => reply(200, { ok: true })],
    })
    renderAccount()
    await userEvent.click(await screen.findByRole('button', { name: 'Log out of all other devices' }))
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/account/devices/logout-others')).toBe(true)
  })

  it('goes to Login when this device was logged out elsewhere', async () => {
    routes({ '/api/account/devices': [() => reply(401, { error: "You're logged out. Log in again." })] })
    renderAccount()
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/login'))
  })
})

describe('Owner recovery', () => {
  it('is linked from Login', () => {
    render(<App config={FALLBACK_CONFIG} session={signedOut} path="/login" />)
    expect(screen.getByRole('link', { name: 'Owner? Recover with your setup code' })).toHaveAttribute('href', '/recover')
  })

  it('is hidden when SETUP_CODE_ENABLED is off', () => {
    const config = withFeatures({ setupCode: false })
    render(<App config={config} session={signedOut} path="/login" />)
    expect(screen.queryByRole('link', { name: /Recover with your setup code/ })).toBeNull()
    expect(redirectFor('/recover', signedOut, false)).toBe('/login')
  })

  it.each([
    ['/recover', signedOut, true, null],
    ['/recover', { user: null, setupOpen: true }, true, '/setup'],
    ['/recover', owner, true, '/'],
  ] as const)('redirects %s', (path, session, setupEnabled, want) => {
    expect(redirectFor(path, session, setupEnabled)).toBe(want)
  })

  it('prints a code, checks it, then sets the password', async () => {
    routes({
      '/api/recover/request': [() => reply(200, { ok: true })],
      '/api/recover/check': [() => reply(200, { ok: true })],
      '/api/recover': [() => reply(200, { ok: true })],
    })
    render(<App config={FALLBACK_CONFIG} session={signedOut} path="/recover" />)
    await userEvent.click(screen.getByRole('button', { name: 'Print a new setup code' }))

    expect(await screen.findByRole('heading', { name: 'Enter the setup code' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Setup code'), 'ABCD-EFGH-JKMN')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(sentBody('/api/recover/check')).toEqual({ code: 'ABCD-EFGH-JKMN' })

    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('New password'), 'a new long password')
    await userEvent.click(screen.getByRole('button', { name: 'Set password and log in' }))
    expect(sentBody('/api/recover')).toEqual({ code: 'ABCD-EFGH-JKMN', password: 'a new long password' })
    expect(go).toHaveBeenCalledWith('/')
  })

  it('shows a wrong or expired code on the code field', async () => {
    routes({ '/api/recover/check': [() => reply(403, { error: WRONG_RECOVERY, field: 'code' })] })
    render(<App config={FALLBACK_CONFIG} session={signedOut} path="/recover" />)
    await userEvent.click(screen.getByRole('button', { name: 'I already have a new code' }))
    await userEvent.type(screen.getByLabelText('Setup code'), 'WRONG')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByText(WRONG_RECOVERY)).toBeInTheDocument()
    expect(screen.getByLabelText('Setup code')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('heading', { name: 'Enter the setup code' })).toBeInTheDocument()
  })

  it('goes back to the code when it expired while typing the password', async () => {
    routes({
      '/api/recover/check': [() => reply(200, { ok: true })],
      '/api/recover': [() => reply(403, { error: WRONG_RECOVERY, field: 'code' })],
    })
    render(<App config={FALLBACK_CONFIG} session={signedOut} path="/recover" />)
    await userEvent.click(screen.getByRole('button', { name: 'I already have a new code' }))
    await userEvent.type(screen.getByLabelText('Setup code'), 'ABCD-EFGH-JKMN')
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await userEvent.type(await screen.findByLabelText('New password'), 'a new long password')
    await userEvent.click(screen.getByRole('button', { name: 'Set password and log in' }))
    expect(await screen.findByText(WRONG_RECOVERY)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Enter the setup code' })).toBeInTheDocument()
    expect(go).not.toHaveBeenCalled()
  })
})

describe('timeAgo', () => {
  const now = Date.parse('2026-12-10T12:00:00Z')
  it.each([
    ['2026-12-10T11:59:30Z', 'now'],
    ['2026-12-10T11:55:00Z', '5 minutes ago'],
    ['2026-12-10T09:00:00Z', '3 hours ago'],
    ['2026-12-09T11:00:00Z', 'yesterday'],
    ['2026-12-08T12:00:00Z', '2 days ago'],
    ['2026-11-20T12:00:00Z', '2 weeks ago'],
  ])('%s', (iso, want) => {
    expect(timeAgo(iso, now)).toBe(want)
  })
})
