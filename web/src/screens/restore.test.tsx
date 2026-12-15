import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { BackupFile, BackupStatus } from '../backups'
import { FALLBACK_CONFIG } from '../config'
import { nav, redirectFor, type Session } from '../session'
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
const editor: Session = {
  user: { id: '2', name: 'Pooja', email: 'p@example.com', role: 'editor', permissions: ['galleries.manage', 'exports.read', 'photos.upload'] },
  setupOpen: false,
}
const at = (daysAgo: number) => {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  d.setHours(2, 0, 0, 0)
  return d.toISOString()
}
const files: BackupFile[] = [
  { key: 'backups/chuno-backup-3.json.gz', createdAt: at(0), bytes: 4.8e6 },
  { key: 'backups/chuno-backup-2.json.gz', createdAt: at(1), bytes: 4.7e6 },
  { key: 'backups/chuno-backup-1.json.gz', createdAt: at(4), bytes: 4.6e6 },
]

const open = () => render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/storage/restore" />)

describe('Restore a backup', () => {
  it('has a Restore… button on the Backups card', async () => {
    const storage: StorageStatus = {
      connection: { source: 'install', test: { write: true, read: true, delete: true }, testedAt: new Date().toISOString(), failure: '', failingSince: null },
      editable: true,
      usage: { bytes: 0, photos: 0, galleries: 0 },
      limitGB: 0,
    }
    const status: BackupStatus = { on: true, lastBackupAt: at(0), lastBackupBytes: 4.8e6, running: false, error: '', failedAt: null }
    routes({ '/api/storage': [() => reply(200, storage)], '/api/backups': [() => reply(200, status)] })
    render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/storage" />)
    const card = within(await screen.findByRole('region', { name: 'Backups' }))
    expect(card.getByRole('link', { name: 'Restore…' })).toHaveAttribute('href', '/settings/storage/restore')
  })

  it('lists the backups and restores the one picked after RESTORE is typed', async () => {
    routes({ '/api/backups/files': [() => reply(200, { backups: files })], '/api/backups/restore': [() => reply(200, { ok: true })] })
    open()
    expect(screen.getByRole('heading', { name: 'Restore a backup', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('Puts galleries, selections, team and settings back to how they were at that time.')).toBeInTheDocument()
    const list = within(await screen.findByRole('radiogroup', { name: 'Backups' }))
    const rows = list.getAllByRole('radio')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('Today, 2:00 AM4.8 MB')
    expect(rows[1]).toHaveTextContent('Yesterday, 2:00 AM4.7 MB')
    expect(rows[0]).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('The last 14 nights are kept in your bucket.')).toBeInTheDocument()
    expect(screen.getByText('We save a backup of right now first, so you can undo.')).toBeInTheDocument()

    await userEvent.click(rows[1])
    expect(rows[1]).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Restore Yesterday, 2:00 AM' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Restore Yesterday, 2:00 AM?' }))
    expect(dialog.getByText('Changes made after this time will be lost. Everyone is logged out.')).toBeInTheDocument()
    const go = dialog.getByRole('button', { name: 'Restore' })
    expect(go).toBeDisabled()
    await userEvent.type(dialog.getByLabelText('Type RESTORE to confirm'), 'RESTORE')
    await userEvent.click(go)
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith('/login'))
    expect(JSON.parse(calls('/api/backups/restore')[0][1].body)).toEqual({ key: files[1].key, confirm: 'RESTORE' })
  })

  it('moves the pick with the arrow keys', async () => {
    routes({ '/api/backups/files': [() => reply(200, { backups: files })] })
    open()
    const rows = within(await screen.findByRole('radiogroup')).getAllByRole('radio')
    rows[0].focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(rows[1]).toHaveAttribute('aria-checked', 'true')
    expect(rows[1]).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    expect(rows[2]).toHaveAttribute('aria-checked', 'true')
  })

  it('says why a restore was refused and keeps the dialog open', async () => {
    const msg = 'This backup was made by a newer version of Chuno Photos (v9.0.0). Update this server, then restore.'
    routes({ '/api/backups/files': [() => reply(200, { backups: files })], '/api/backups/restore': [() => reply(409, { error: msg })] })
    open()
    await screen.findByRole('radiogroup')
    await userEvent.click(screen.getByRole('button', { name: 'Restore Today, 2:00 AM' }))
    const dialog = within(screen.getByRole('dialog'))
    await userEvent.type(dialog.getByLabelText('Type RESTORE to confirm'), 'RESTORE')
    await userEvent.click(dialog.getByRole('button', { name: 'Restore' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(msg)
    expect(nav.go).not.toHaveBeenCalled()
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says when the bucket has no backups', async () => {
    routes({ '/api/backups/files': [() => reply(200, { backups: [] })] })
    open()
    expect(await screen.findByText("There's no backup in this bucket yet.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restore' })).toBeDisabled()
  })

  it('is for the owner only', () => {
    expect(redirectFor('/settings/storage/restore', owner, true)).toBeNull()
    expect(redirectFor('/settings/storage/restore', owner, true, false)).toBe('/settings/account')
    expect(redirectFor('/settings/storage/restore', editor, true)).toBe('/settings/account')
    expect(redirectFor('/settings/storage/restore', { user: null, setupOpen: false }, true)).toBe('/login')
  })
})
