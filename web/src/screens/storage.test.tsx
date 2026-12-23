import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import { nav, type Session } from '../session'
import { gigabytes, shortDateTime, type StorageStatus } from '../storage'

// The server's message (storage.go).
const DENIED = 'The bucket refused these keys. Check that the key can read and write this bucket.'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>

/** Answers each API path with the next reply queued for it. */
function routes(table: Record<string, (() => Promise<Response>)[]>) {
  fetchMock.mockImplementation((url: string) => {
    const queue = table[url]
    if (!queue?.length) throw new Error(`unexpected fetch ${url}`)
    return queue.length > 1 ? queue.shift()!() : queue[0]()
  })
}

const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => url === path)

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const owner: Session = {
  user: { id: '1', name: 'Owner', email: 'o@example.com', role: 'owner', permissions: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage'] },
  setupOpen: false,
}

const now = () => new Date().toISOString()
const passed = { write: true, read: true, delete: true }
const usage = { bytes: 3.2e9, photos: 9640, galleries: 4 }

const notConnected: StorageStatus = { connection: null, editable: true, usage: { bytes: 0, photos: 0, galleries: 0 }, limitGB: 0 }
const install: StorageStatus = {
  connection: { source: 'install', test: passed, testedAt: now(), failure: '', failingSince: null },
  editable: true,
  usage,
  limitGB: 0,
}
const own: StorageStatus = {
  connection: { source: 'app', provider: 'r2', endpoint: 'https://acct.r2.cloudflarestorage.com', bucket: 'friend-photos', test: passed, testedAt: now(), failure: '', failingSince: null },
  editable: true,
  usage,
  limitGB: 0,
}
const failing: StorageStatus = {
  ...own,
  connection: { ...own.connection!, failure: 'access_denied', failingSince: '2026-12-09T06:10:00Z', test: { write: false, read: true, delete: false } },
}

// The Backups card has its own tests (backups.test.tsx).
const noBackups = { ...FALLBACK_CONFIG, features: { ...FALLBACK_CONFIG.features, backups: false } }
const open = () => render(<App config={noBackups} session={owner} path="/settings/storage" />)

describe('Storage', () => {
  it('asks to connect a bucket on first run', async () => {
    routes({ '/api/storage': [() => reply(200, notConnected)] })
    open()
    expect(await screen.findByText('Connect a bucket to start uploading')).toBeInTheDocument()
    expect(screen.getByText('Not connected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect storage' })).toBeInTheDocument()
    // Nothing to test yet.
    expect(calls('/api/storage/test')).toHaveLength(0)
  })

  it('shows install storage with usage, and tests it', async () => {
    routes({ '/api/storage': [() => reply(200, install)], '/api/storage/test': [() => reply(200, install)] })
    open()
    expect(await screen.findByText('Connected')).toBeInTheDocument()
    expect(screen.getByText(/Your bucket/)).toHaveTextContent('Your bucket · set up during install')
    expect(screen.getByText('3.2 GB')).toBeInTheDocument()
    expect(screen.getByText('9,640')).toBeInTheDocument()
    expect(screen.getByText('photos · 4 galleries')).toBeInTheDocument()
    expect(screen.getByText('No limit. Your storage provider bills you directly.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Change bucket' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    const steps = await screen.findByLabelText('Connection test')
    expect(within(steps).getAllByText(/✓/).map((c) => c.textContent)).toEqual(['Write ✓', 'Read ✓', 'Delete ✓'])
  })

  it('shows usage and the limit, but no bucket form, when storage settings are off', async () => {
    const fixed = { ...install, editable: false, limitGB: 200 }
    routes({ '/api/storage': [() => reply(200, fixed)] })
    open()
    expect(await screen.findByText('Connected')).toBeInTheDocument()
    expect(screen.getByText(/Your bucket/)).toHaveTextContent('Your bucket · set up for you')
    expect(screen.getByText('3.2 GB')).toBeInTheDocument()
    expect(screen.getByText('Limit: 200 GB.')).toBeInTheDocument()
    expect(screen.queryByText(/bills you directly/)).toBeNull()
    expect(screen.queryByText(/New galleries use the new storage/)).toBeNull()
    expect(screen.queryByLabelText('Endpoint')).toBeNull()
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument()
  })

  it('tests a connection on open when the last test is old', async () => {
    const old = { ...own, connection: { ...own.connection!, testedAt: '2026-01-01T00:00:00Z' } }
    routes({ '/api/storage': [() => reply(200, old)], '/api/storage/test': [() => reply(200, failing)] })
    open()
    expect(await screen.findByText("Can't connect")).toBeInTheDocument()
    expect(calls('/api/storage/test')).toHaveLength(1)
  })

  it("shows what failed and since when when it can't connect", async () => {
    routes({ '/api/storage': [() => reply(200, failing)] })
    open()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(`Access denied since ${shortDateTime('2026-12-09T06:10:00Z')}. The access key may have been deleted`)
    expect(screen.getByText(/· friend-photos/).parentElement).toHaveTextContent(/^Cloudflare R2 · friend-photos$/)
    expect(within(screen.getByLabelText('Connection test')).getAllByText(/[✓✗]/).map((c) => c.textContent)).toEqual(['Write ✗', 'Read ✓', 'Delete ✗'])

    // Update keys fills in the bucket; only the keys are left to enter.
    await userEvent.click(screen.getByRole('button', { name: 'Update keys' }))
    expect(screen.getByLabelText('Endpoint')).toHaveValue('https://acct.r2.cloudflarestorage.com')
    expect(screen.getByLabelText('Bucket')).toHaveValue('friend-photos')
    expect(screen.getByLabelText('Secret access key')).toHaveValue('')
    expect(screen.getByRole('radio', { name: 'Cloudflare R2' })).toHaveAttribute('aria-checked', 'true')
  })

  it('tests and saves a bucket, and shows each step when the test fails', async () => {
    routes({
      '/api/storage': [
        () => reply(200, notConnected),
        () => reply(422, { error: DENIED, test: { write: false, read: false, delete: false } }),
        () => reply(200, own),
      ],
    })
    open()
    await screen.findByText('Not connected')
    expect(screen.queryByText(/public/i)).toBeNull() // no public-URL option
    await userEvent.click(screen.getByRole('radio', { name: 'Other S3' }))
    expect(screen.getByLabelText('Endpoint')).toHaveAttribute('placeholder', 'https://s3.example.com')
    await userEvent.type(screen.getByLabelText('Endpoint'), 'http://localhost:9000')
    await userEvent.type(screen.getByLabelText('Bucket'), 'chuno-dev')
    await userEvent.type(screen.getByLabelText('Access key ID'), 'chuno')
    await userEvent.type(screen.getByLabelText('Secret access key'), 'wrong')
    await userEvent.click(screen.getByRole('button', { name: 'Test & save' }))

    expect(await screen.findByText(DENIED)).toBeInTheDocument()
    expect(within(screen.getByLabelText('Connection test')).getAllByText(/✗/)).toHaveLength(3)
    const [, init] = calls('/api/storage')[1]
    expect(JSON.parse(init.body)).toEqual({ provider: 'other', endpoint: 'http://localhost:9000', bucket: 'chuno-dev', accessKeyId: 'chuno', secretAccessKey: 'wrong' })

    await userEvent.click(screen.getByRole('button', { name: 'Test & save' }))
    expect(await screen.findByText('Connected. New galleries use this bucket.')).toBeInTheDocument()
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(screen.getByText(/friend-photos/)).toHaveTextContent('· friend-photos · private')
    // The keys are cleared from the form.
    expect(screen.getByLabelText('Secret access key')).toHaveValue('')
    expect(screen.getByLabelText('Access key ID')).toHaveValue('')
  })

  it('shows field errors from the server', async () => {
    routes({
      '/api/storage': [() => reply(200, notConnected), () => reply(400, { error: 'Enter the secret access key.', field: 'secretAccessKey' })],
    })
    open()
    await screen.findByText('Not connected')
    await userEvent.click(screen.getByRole('button', { name: 'Test & save' }))
    expect(await screen.findByText('Enter the secret access key.')).toBeInTheDocument()
    expect(screen.getByLabelText('Secret access key')).toHaveAttribute('aria-invalid', 'true')
  })

  it('formats sizes', () => {
    expect(gigabytes(0)).toBe('0 GB')
    expect(gigabytes(5e7)).toBe('< 0.1 GB')
    expect(gigabytes(3.24e9)).toBe('3.2 GB')
    expect(gigabytes(1234e9)).toBe('1,234 GB')
  })
})
