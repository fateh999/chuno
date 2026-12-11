import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, redirectFor, type Session } from '../session'

// The server's messages (auth.go).
const WRONG_CODE = "That setup code isn't right. Use the latest one from the server logs."
const WRONG_LOGIN = 'Wrong email or password.'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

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

const fresh: Session = { user: null, setupOpen: true }
const signedOut: Session = { user: null, setupOpen: false }
const owner: Session = {
  user: {
    id: '1',
    name: '',
    email: 'owner@example.com',
    role: 'owner',
    permissions: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage'],
  },
  setupOpen: false,
  checklist: { studioCreated: true, brandingAdded: false, storageReady: false, teamInvited: false },
}
const withFeatures = (patch: Partial<AppConfig['features']>): AppConfig => ({
  ...FALLBACK_CONFIG,
  features: { ...FALLBACK_CONFIG.features, ...patch },
})

async function fillSetup(code: string) {
  await userEvent.type(screen.getByLabelText('Setup code'), code)
  await userEvent.type(screen.getByLabelText('Studio name'), 'Friend Studios')
  await userEvent.type(screen.getByLabelText('Email'), 'owner@example.com')
  await userEvent.type(screen.getByLabelText('Password'), 'a long password')
  await userEvent.click(screen.getByRole('button', { name: 'Create studio' }))
}

describe('Setup', () => {
  it('creates the studio and goes to the dashboard', async () => {
    fetchMock.mockReturnValue(reply(200, { ok: true }))
    render(<App config={FALLBACK_CONFIG} session={fresh} path="/setup" />)
    expect(screen.getByRole('heading', { name: 'Set up your studio' })).toBeInTheDocument()
    await fillSetup('ABCD-EFGH-JKMN')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('/api/setup')
    expect(init.headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(init.body)).toEqual({
      code: 'ABCD-EFGH-JKMN',
      studioName: 'Friend Studios',
      email: 'owner@example.com',
      password: 'a long password',
    })
    expect(go).toHaveBeenCalledWith('/')
  })

  it('shows the wrong setup code error on the code field', async () => {
    fetchMock.mockReturnValue(reply(403, { error: WRONG_CODE, field: 'code' }))
    render(<App config={FALLBACK_CONFIG} session={fresh} path="/setup" />)
    await fillSetup('WRONG')
    const code = screen.getByLabelText('Setup code')
    expect(await screen.findByText(WRONG_CODE)).toBeInTheDocument()
    expect(code).toHaveAttribute('aria-invalid', 'true')
    expect(code).toHaveAccessibleDescription(WRONG_CODE)
    expect(go).not.toHaveBeenCalled()
  })

  it('links to Restore from a backup', () => {
    render(<App config={FALLBACK_CONFIG} session={fresh} path="/setup" />)
    expect(screen.getByRole('link', { name: 'Moving or recovering? Restore from a backup' })).toHaveAttribute('href', '/setup/restore')
  })

  it('hides storage and restore when those features are off', () => {
    render(<App config={withFeatures({ storageSettingsEditable: false, backups: false })} session={fresh} path="/setup" />)
    expect(screen.queryByText('Check your storage')).toBeNull()
    expect(screen.queryByRole('link', { name: /Restore from a backup/ })).toBeNull()
  })

  it('is hidden when SETUP_CODE_ENABLED is off', () => {
    render(<App config={withFeatures({ setupCode: false })} session={fresh} path="/setup" />)
    expect(screen.queryByRole('heading', { name: 'Set up your studio' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument()
  })
})

describe('Login', () => {
  async function logIn() {
    await userEvent.type(screen.getByLabelText('Email'), 'owner@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'some password')
    await userEvent.click(screen.getByRole('button', { name: 'Log in' }))
  }

  it('shows the wrong password error', async () => {
    fetchMock.mockReturnValue(reply(401, { error: WRONG_LOGIN }))
    render(<App config={FALLBACK_CONFIG} session={signedOut} path="/login" />)
    await logIn()
    expect(await screen.findByRole('alert')).toHaveTextContent(WRONG_LOGIN)
    expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled()
    expect(go).not.toHaveBeenCalled()
  })

  it('logs in and goes to the dashboard', async () => {
    fetchMock.mockReturnValue(reply(200, { ok: true }))
    render(<App config={FALLBACK_CONFIG} session={signedOut} path="/login" />)
    await logIn()
    expect(fetchMock.mock.calls[0][0]).toBe('/api/login')
    expect(go).toHaveBeenCalledWith('/')
  })

  it('shows the studio name', () => {
    const config = { ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios' } }
    render(<App config={config} session={signedOut} path="/login" />)
    expect(screen.getByText('Friend Studios')).toBeInTheDocument()
  })
})

const noGalleries = {
  galleries: [],
  counts: { active: 0, waiting: 0, ready: 0 },
  usage: { bytes: 0, photos: 0, galleries: 0 },
  limitGB: 0,
  blocked: '',
  storageConnected: false,
}

describe('Dashboard', () => {
  beforeEach(() => fetchMock.mockImplementation(() => reply(200, noGalleries)))

  it('shows the getting set up checklist from the session', async () => {
    render(<App config={FALLBACK_CONFIG} session={owner} path="/" />)
    expect(screen.getByRole('heading', { name: 'Galleries' })).toBeInTheDocument()
    expect(await screen.findByText('1 of 4 done')).toBeInTheDocument()
    expect(screen.getByText('Studio created').tagName).toBe('S')
    expect(screen.getByRole('link', { name: 'Add branding' })).toHaveAttribute('href', '/settings/branding')
    expect(screen.getByRole('link', { name: 'Check storage' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Invite your team' })).toBeInTheDocument()
  })

  it('leaves storage out when storage settings are off', async () => {
    render(<App config={withFeatures({ storageSettingsEditable: false })} session={owner} path="/" />)
    expect(await screen.findByText('1 of 3 done')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Check storage' })).toBeNull()
  })

  it('logs out', async () => {
    render(<App config={FALLBACK_CONFIG} session={owner} path="/" />)
    await screen.findByText('No galleries yet')
    fetchMock.mockReturnValue(reply(204))
    await userEvent.click(screen.getByRole('button', { name: 'Log out' }))
    expect(fetchMock.mock.calls.at(-1)![0]).toBe('/api/logout')
    expect(go).toHaveBeenCalledWith('/login')
  })
})

describe('redirectFor', () => {
  it.each([
    ['/', signedOut, true, '/login'],
    ['/galleries', signedOut, true, '/login'],
    ['/', fresh, true, '/setup'],
    ['/login', fresh, true, '/setup'],
    ['/', fresh, false, '/login'],
    ['/setup', fresh, false, '/login'],
    ['/setup', signedOut, true, '/login'],
    ['/setup', fresh, true, null],
    ['/login', signedOut, true, null],
    ['/', owner, true, null],
    ['/login', owner, true, '/'],
    ['/setup', owner, true, '/'],
  ] as const)('%s', (path, session, setupEnabled, want) => {
    expect(redirectFor(path, session, setupEnabled)).toBe(want)
  })
})
