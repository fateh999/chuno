// The real screens against the demo's API, to catch drift between the two.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { loadConfig } from '../config'
import { loadSession, nav } from '../session'
import { SEED } from './seed'
import { createDemoServer } from './server'

beforeEach(() => {
  const server = createDemoServer({ baseURL: 'http://localhost/chuno', assets: '/chuno/', realFetch: () => Promise.reject(new Error('offline')) })
  vi.stubGlobal('fetch', server.fetch)
  vi.spyOn(nav, 'go').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function show(path: string) {
  const [config, session] = await Promise.all([loadConfig(), loadSession()])
  render(<App config={config} session={session} path={path} />)
}

describe('the demo', () => {
  it('opens on the dashboard, signed in, with the notice', async () => {
    await show('/')
    expect(screen.getByRole('status')).toHaveTextContent('Demo: nothing is saved. Reload to start over.')
    expect(await screen.findByText('Riya & Kabir')).toBeInTheDocument()
    expect(screen.getByText('Submitted · 9 picks')).toBeInTheDocument()
    expect(screen.getByText('In progress · 4 picked')).toBeInTheDocument()
  })

  it('shows the shared gallery with its link and progress', async () => {
    await show(`/galleries/${SEED.shared.id}`)
    expect(await screen.findByRole('heading', { name: 'Riya & Kabir' })).toBeInTheDocument()
    expect(screen.getByText(/localhost\/chuno\/s\/Rk7Qm2/)).toBeInTheDocument()
    expect(screen.getByText('Haldi · 9')).toBeInTheDocument()
    expect(screen.getByText('picked of 25')).toBeInTheDocument()
  })

  it('reopens a sent selection', async () => {
    await show(`/galleries/${SEED.submitted.id}`)
    await userEvent.click(await screen.findByRole('button', { name: /Reopen/ }))
    expect(await screen.findByText('picked of 12')).toBeInTheDocument()
  })

  it('welcomes the family on the client link', async () => {
    await show(`/s/${SEED.shared.token}`)
    expect(await screen.findByRole('heading', { name: 'Riya & Kabir' })).toBeInTheDocument()
    const chips = screen.getByText('33 photos').parentElement!
    expect(within(chips).getByText('Pick up to 25')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start selecting' })).toBeInTheDocument()
  })
})
