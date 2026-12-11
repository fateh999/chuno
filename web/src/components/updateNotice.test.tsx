import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, type Permission, type Role, type Session } from '../session'
import type { Update } from './UpdateNotice'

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
  owner: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage', 'updates.view'],
  editor: ['galleries.manage', 'exports.read', 'photos.upload'],
  uploader: ['photos.upload'],
}
const as = (role: Role): Session => ({
  user: { id: '1', name: 'Fateh', email: 'f@example.com', role, permissions: PERMS[role] },
  setupOpen: false,
  checklist: { studioCreated: true, brandingAdded: true, storageReady: true, teamInvited: true },
})

const UPDATE: Update = {
  version: '1.4.0',
  current: '1.3.2',
  tag: 'v1.4.0',
  url: 'https://github.com/fateh999/chuno/releases/tag/v1.4.0',
  image: 'ghcr.io/fateh999/chuno',
}

const EMPTY = { galleries: [], counts: { active: 0, waiting: 0, ready: 0 }, usage: { bytes: 0, photos: 0, galleries: 0 }, limitGB: 0, blocked: '', storageConnected: true }

function open(role: Role = 'owner', update: Update | null = UPDATE, updateCheck = true) {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/galleries') return reply(200, EMPTY)
    if (url === '/api/update') return reply(200, { update })
    if (url === '/api/update/dismiss') return reply(200, { update: null })
    return reply(404, {})
  })
  const config: AppConfig = { ...FALLBACK_CONFIG, features: { ...FALLBACK_CONFIG.features, updateCheck } }
  return render(<App config={config} session={as(role)} path="/" />)
}

const asked = (path: string) => fetchMock.mock.calls.filter(([url]) => url === path)

describe('Update notice', () => {
  it('tells the owner which version is out, with What’s new', async () => {
    open()
    const banner = await screen.findByText('Version 1.4.0 is available.')
    expect(banner.closest('[role="status"]')).toHaveTextContent("Version 1.4.0 is available. You're on 1.3.2.")
    const whatsNew = screen.getByRole('link', { name: "What's new" })
    expect(whatsNew).toHaveAttribute('href', UPDATE.url)
    expect(whatsNew).toHaveAttribute('target', '_blank')
    expect(whatsNew).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('shows How to update for Railway, DigitalOcean and a VPS', async () => {
    open()
    const howTo = await screen.findByRole('button', { name: 'How to update' })
    await userEvent.click(howTo)
    const dialog = screen.getByRole('dialog', { name: 'How to update to 1.4.0' })
    for (const host of ['Railway', 'DigitalOcean', 'VPS']) {
      expect(within(dialog).getByRole('heading', { name: host })).toBeInTheDocument()
    }
    expect(dialog).toHaveTextContent('docker compose pull && docker compose up -d')
    expect(dialog).toHaveTextContent('ghcr.io/fateh999/chuno:v1.4.0')
    expect(dialog).toHaveTextContent('Database updates run automatically when the new version starts.')
    expect(within(dialog).getByRole('button', { name: 'Close' })).toHaveFocus()
    // Esc closes it and puts focus back.
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(howTo).toHaveFocus()
    await userEvent.click(howTo)
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps Tab inside the dialog', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'How to update' }))
    const close = screen.getByRole('button', { name: 'Close' })
    await userEvent.tab({ shift: true })
    expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus()
    await userEvent.tab()
    expect(close).toHaveFocus()
  })

  it('closes for this version when dismissed', async () => {
    open()
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss update notice' }))
    expect(screen.queryByText('Version 1.4.0 is available.')).toBeNull()
    const [[, init]] = asked('/api/update/dismiss')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({ tag: 'v1.4.0' })
  })

  it('shows nothing when there is no newer version', async () => {
    open('owner', null)
    await screen.findByText('Create your first gallery')
    expect(asked('/api/update')).toHaveLength(1)
    expect(screen.queryByText(/is available/)).toBeNull()
  })

  it.each<Role>(['editor', 'uploader'])('never asks for it as an %s', async (role) => {
    open(role)
    await screen.findByText(/Create your first gallery|Nothing to upload to yet/)
    expect(asked('/api/update')).toHaveLength(0)
    expect(screen.queryByText(/is available/)).toBeNull()
  })

  it('never asks when UPDATE_CHECK is off', async () => {
    open('owner', UPDATE, false)
    await screen.findByText('Create your first gallery')
    expect(asked('/api/update')).toHaveLength(0)
    expect(screen.queryByText(/is available/)).toBeNull()
  })
})
