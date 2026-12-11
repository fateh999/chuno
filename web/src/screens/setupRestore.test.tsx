import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { backupSummary, type SetupBackups } from '../backups'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, redirectFor, type Session } from '../session'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>

function routes(table: Record<string, (() => Promise<Response>)[]>) {
  fetchMock.mockImplementation((url: string) => {
    const queue = table[url]
    if (!queue?.length) throw new Error(`unexpected fetch ${url}`)
    return queue.length > 1 ? queue.shift()!() : queue[0]()
  })
}

const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => url === path)
const sent = (path: string, i = 0) => JSON.parse(calls(path)[i][1].body)

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const fresh: Session = { user: null, setupOpen: true }
const at = (daysAgo: number) => {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  d.setHours(2, 0, 0, 0)
  return d.toISOString()
}
const found: SetupBackups = {
  bucket: 'friendstudios-photos',
  backups: [
    { key: 'backups/chuno-backup-b.json.gz', createdAt: at(0), bytes: 4.8e6 },
    { key: 'backups/chuno-backup-a.json.gz', createdAt: at(1), bytes: 4.7e6 },
  ],
  latest: { studioName: 'Friend Studios', galleries: 4, members: 3 },
}
const bucket = {
  code: 'ABCD-EFGH-JKMN',
  endpoint: 'https://acc.r2.cloudflarestorage.com',
  bucket: 'friendstudios-photos',
  accessKeyId: 'AKID',
  secretAccessKey: 'secret',
}

const open = (config: AppConfig = FALLBACK_CONFIG) => render(<App config={config} session={fresh} path="/setup/restore" />)

async function fill() {
  await userEvent.type(screen.getByLabelText('Setup code'), bucket.code)
  await userEvent.type(screen.getByLabelText('Bucket endpoint'), bucket.endpoint)
  await userEvent.type(screen.getByLabelText('Bucket'), bucket.bucket)
  await userEvent.type(screen.getByLabelText('Access key ID'), bucket.accessKeyId)
  await userEvent.type(screen.getByLabelText('Secret key'), bucket.secretAccessKey)
}

describe('Restore your studio', () => {
  it('finds the backups, then restores the latest', async () => {
    routes({ '/api/setup/backups': [() => reply(200, found)], '/api/setup/restore': [() => reply(200, { ok: true })] })
    open()
    expect(screen.getByRole('heading', { name: 'Restore your studio' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to setup' })).toHaveAttribute('href', '/setup')
    expect(screen.getByText('After restoring, log in with your old email and password.')).toBeInTheDocument()
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Find backups' }))

    const card = within(await screen.findByRole('region', { name: 'Backups found' }))
    expect(card.getByText('Found 2 backups')).toBeInTheDocument()
    expect(card.getByText('friendstudios-photos')).toBeInTheDocument()
    expect(card.getByText('Latest: today, 2:00 AM')).toBeInTheDocument()
    expect(card.getByText('Friend Studios · 4 galleries · 3 team members')).toBeInTheDocument()
    expect(sent('/api/setup/backups')).toEqual(bucket)

    await userEvent.click(screen.getByRole('button', { name: 'Restore latest backup' }))
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith('/login'))
    expect(sent('/api/setup/restore')).toEqual({ ...bucket, key: found.backups[0].key })
  })

  it('can restore an older backup', async () => {
    routes({ '/api/setup/backups': [() => reply(200, found)], '/api/setup/restore': [() => reply(200, { ok: true })] })
    open()
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Find backups' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Pick another backup' }))
    await userEvent.click(screen.getAllByRole('radio')[1])
    await userEvent.click(screen.getByRole('button', { name: 'Restore Yesterday, 2:00 AM' }))
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith('/login'))
    expect(sent('/api/setup/restore').key).toBe(found.backups[1].key)
  })

  it('shows the server’s errors by their fields', async () => {
    routes({
      '/api/setup/backups': [
        () => reply(403, { error: "That setup code isn't right. Use the latest one from the server logs.", field: 'code' }),
        () => reply(502, { error: "Couldn't list backups in this bucket. Check the endpoint, bucket and keys." }),
      ],
    })
    open()
    await fill()
    await userEvent.click(screen.getByRole('button', { name: 'Find backups' }))
    expect(await screen.findByText("That setup code isn't right. Use the latest one from the server logs.")).toBeInTheDocument()
    expect(screen.getByLabelText('Setup code')).toHaveAttribute('aria-invalid', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Find backups' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't list backups in this bucket.")
  })

  it('asks only for the code when the install sets the storage', async () => {
    routes({ '/api/setup/backups': [() => reply(200, { ...found, bucket: '' })], '/api/setup/restore': [() => reply(200, { ok: true })] })
    open({ ...FALLBACK_CONFIG, features: { ...FALLBACK_CONFIG.features, installStorage: true } })
    expect(screen.queryByLabelText('Bucket endpoint')).toBeNull()
    expect(screen.getByText('Your backups are read from the storage set up during install.')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Setup code'), bucket.code)
    await userEvent.click(screen.getByRole('button', { name: 'Find backups' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Restore latest backup' }))
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith('/login'))
    expect(sent('/api/setup/backups')).toEqual({ code: bucket.code })
  })

  it('is only there while setup is open', () => {
    expect(redirectFor('/setup/restore', fresh, true)).toBeNull()
    expect(redirectFor('/setup/restore', fresh, false)).toBe('/login')
    expect(redirectFor('/setup/restore', { user: null, setupOpen: false }, true)).toBe('/login')
  })

  it('sums up a backup', () => {
    expect(backupSummary({ studioName: 'Friend Studios', galleries: 1, members: 1 })).toBe('Friend Studios · 1 gallery · 1 team member')
    expect(backupSummary({ studioName: '', galleries: 1200, members: 2 })).toBe('1,200 galleries · 2 team members')
  })
})
