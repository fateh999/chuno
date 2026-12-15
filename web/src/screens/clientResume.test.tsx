import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { currentFunction, type ClientView } from '../client'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, SIGNED_OUT } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const TOKEN = 'r7Kq2mAbCdEfGhIjKlMnOp'
const config: AppConfig = {
  ...FALLBACK_CONFIG,
  branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios', whatsapp: '+91 98765 43210' },
}

const returning: ClientView = {
  state: 'open',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-14T10:00:00Z',
  daysLeft: 5,
  picks: 0,
  watermark: true,
  photos: 2400,
  functions: [
    { id: 'f1', name: 'Haldi', photos: 420, seen: 0 },
    { id: 'f2', name: 'Mehendi', photos: 510, seen: 0 },
  ],
  returning: true,
}

let go: ReturnType<typeof vi.spyOn>
let actions: string[]
beforeEach(() => {
  actions = []
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const action = url.split('/').pop()!
      if (init?.method !== 'POST') throw new Error(`unexpected fetch ${url}`)
      actions.push(action)
      return action === 'open' ? reply(200, returning) : reply(204)
    }),
  )
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Welcome back', () => {
  it('shows picks so far and each function, and continues where the phone stopped', async () => {
    render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}`} />)
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument()
    expect(screen.getByText('5 days left')).toBeInTheDocument()
    expect(screen.getByText('picked', { exact: false })).toHaveTextContent('0 of 300 picked')
    const fns = within(screen.getByRole('list', { name: 'Functions' })).getAllByRole('listitem')
    expect(fns.map((li) => li.textContent)).toEqual(['Haldi0 of 420 seenContinue', 'Mehendi0 of 510 seenNot started'])

    fireEvent.click(screen.getByRole('button', { name: 'Continue with Haldi' }))
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/s/${TOKEN}/pick?function=f1`))
    expect(actions).toEqual(['open', 'start'])
  })

  it('picks the first function not seen to the end', () => {
    const fns = returning.functions!
    expect(currentFunction(fns)?.name).toBe('Haldi')
    expect(currentFunction([{ ...fns[0], seen: 420 }, { ...fns[1], seen: 120 }])?.name).toBe('Mehendi')
    expect(currentFunction([{ ...fns[0], seen: 420 }])?.name).toBe('Haldi')
    expect(currentFunction([])).toBeUndefined()
  })
})

describe('Privacy page', () => {
  it('says what is kept, and links back to the photos', () => {
    render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}/privacy`} />)
    expect(screen.getByRole('heading', { name: 'Privacy' })).toBeInTheDocument()
    expect(screen.getByText(/a random ID for this phone/)).toBeInTheDocument()
    expect(screen.getByText(/never used for face recognition or to train AI/)).toBeInTheDocument()
    expect(screen.getByText(/runs on Chuno Photos/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to the photos' })).toHaveAttribute('href', `/s/${TOKEN}`)
  })

  it('leaves Chuno Photos out when "Made with Chuno Photos" is off', () => {
    render(<App config={{ ...config, branding: { ...config.branding, showMadeWith: false } }} session={SIGNED_OUT} path={`/s/${TOKEN}/privacy`} />)
    expect(screen.queryByText(/Chuno/)).toBeNull()
  })

  it('is linked from the welcome', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => reply(200, { ...returning, returning: false })),
    )
    render(<App config={config} session={SIGNED_OUT} path={`/s/${TOKEN}`} />)
    expect(await screen.findByRole('link', { name: 'Privacy' })).toHaveAttribute('href', `/s/${TOKEN}/privacy`)
  })
})
