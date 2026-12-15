import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { dayAndTime, fileSize, type BackupStatus } from '../backups'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, type Session } from '../session'
import type { StorageStatus } from '../storage'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>

/** Answers each API path with the next reply queued for it (the last one repeats). */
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
const storage: StorageStatus = {
  connection: { source: 'install', test: { write: true, read: true, delete: true }, testedAt: new Date().toISOString(), failure: '', failingSince: null },
  editable: true,
  usage: { bytes: 0, photos: 0, galleries: 0 },
  limitGB: 0,
}
const at2AM = (() => {
  const d = new Date()
  d.setHours(2, 0, 0, 0)
  return d.toISOString()
})()
const none: BackupStatus = { on: true, lastBackupAt: null, lastBackupBytes: 0, running: false, error: '', failedAt: null }
const done: BackupStatus = { ...none, lastBackupAt: at2AM, lastBackupBytes: 4.8e6 }

const open = (config: AppConfig = FALLBACK_CONFIG) => render(<App config={config} session={owner} path="/settings/storage" />)
const card = async () => screen.findByRole('region', { name: 'Backups' })

describe('Backups card', () => {
  it('shows the last backup and its size', async () => {
    routes({ '/api/storage': [() => reply(200, storage)], '/api/backups': [() => reply(200, done)] })
    open()
    const c = within(await card())
    expect(c.getByText('On')).toBeInTheDocument()
    expect(c.getByText('Every night your galleries, selections and settings are saved to your bucket. The last 14 are kept.')).toBeInTheDocument()
    expect(c.getByText('Last backup').parentElement).toHaveTextContent('Last backupToday, 2:00 AM')
    expect(c.getByText('Size').parentElement).toHaveTextContent('Size4.8 MB')
    expect(c.getByRole('switch', { name: 'Back up every night' })).toHaveAttribute('aria-checked', 'true')
    expect(c.queryByRole('alert')).toBeNull()
  })

  it('backs up now and waits until it is done', async () => {
    routes({
      '/api/storage': [() => reply(200, storage)],
      '/api/backups': [() => reply(200, none), () => reply(200, { ...none, running: true }), () => reply(200, done)],
      '/api/backups/run': [() => reply(200, { ...none, running: true })],
    })
    open()
    const c = within(await card())
    expect(c.getByText('Last backup').parentElement).toHaveTextContent('None yet')
    expect(c.getByRole('button', { name: 'Download latest' })).toBeDisabled()
    await userEvent.click(c.getByRole('button', { name: 'Back up now' }))
    expect(await c.findByRole('button', { name: 'Backing up…' })).toBeDisabled()
    expect(calls('/api/backups/run')[0][1].method).toBe('POST')
    // It checks again until the backup is done.
    expect(await c.findByText('4.8 MB', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(c.getByRole('button', { name: 'Back up now' })).toBeEnabled()
  })

  it('downloads the latest backup from a signed link', async () => {
    const link = 'http://bucket.example/backups/chuno-backup-x.json.gz?X-Amz-Signature=abc'
    routes({
      '/api/storage': [() => reply(200, storage)],
      '/api/backups': [() => reply(200, done)],
      '/api/backups/latest': [() => reply(200, { url: link, fileName: 'chuno-backup-x.json.gz', bytes: 4.8e6 })],
    })
    open()
    const c = within(await card())
    await userEvent.click(c.getByRole('button', { name: 'Download latest' }))
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith(link))
  })

  it('turns the nightly backup off', async () => {
    routes({
      '/api/storage': [() => reply(200, storage)],
      '/api/backups': [() => reply(200, done), () => reply(200, { ...done, on: false })],
    })
    open()
    const c = within(await card())
    await userEvent.click(c.getByRole('switch', { name: 'Back up every night' }))
    expect(await c.findByText('Off')).toBeInTheDocument()
    expect(c.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
    const [, init] = calls('/api/backups')[1]
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body)).toEqual({ on: false })
  })

  it('says why the last backup failed', async () => {
    const failedAt = '2026-12-09T20:30:00Z'
    routes({
      '/api/storage': [() => reply(200, storage)],
      '/api/backups': [() => reply(200, { ...done, error: "Storage isn't connected.", failedAt })],
    })
    open()
    const c = within(await card())
    expect(c.getByText('Failing')).toBeInTheDocument()
    expect(c.getByRole('alert')).toHaveTextContent(`Backup failed (${dayAndTime(failedAt)}). Storage isn't connected. Chuno Photos will try again.`)
  })

  it('is hidden when backups are off for the install', async () => {
    routes({ '/api/storage': [() => reply(200, storage)] })
    open({ ...FALLBACK_CONFIG, features: { ...FALLBACK_CONFIG.features, backups: false } })
    expect(await screen.findByText('Current storage')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Backups' })).toBeNull()
    expect(calls('/api/backups')).toHaveLength(0)
  })

  it('formats times and sizes', () => {
    const now = new Date(2026, 11, 11, 15, 0)
    expect(dayAndTime(new Date(2026, 11, 11, 2, 0).toISOString(), now)).toBe('Today, 2:00 AM')
    expect(dayAndTime(new Date(2026, 11, 10, 2, 0).toISOString(), now)).toBe('Yesterday, 2:00 AM')
    expect(dayAndTime(new Date(2026, 11, 2, 14, 5).toISOString(), now)).toBe('2 Dec, 2:05 PM')
    expect(dayAndTime(new Date(2025, 11, 31, 2, 0).toISOString(), now)).toBe('31 Dec 2025, 2:00 AM')
    expect(fileSize(512)).toBe('512 B')
    expect(fileSize(320_400)).toBe('320 KB')
    expect(fileSize(4_812_000)).toBe('4.8 MB')
    expect(fileSize(2.25e9)).toBe('2.3 GB')
  })
})
