import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import type { Session } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(JSON.stringify(body ?? {}), { status }))

const owner: Session = {
  user: { id: '1', name: 'Asha', email: 'asha@marigold.studio', role: 'owner', permissions: ['galleries.manage', 'photos.upload', 'storage.manage', 'branding.manage', 'email.manage'] },
  setupOpen: false,
}
const off = { source: '', editable: true, api: 'https://api.resend.com' }
const saved = { source: 'app', editable: true, from: 'Marigold <photos@marigold.studio>', api: 'https://api.resend.com', keyHint: '1234' }

let calls: { url: string; method: string; body?: unknown }[]
function serve(answers: Record<string, () => Promise<Response>>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined })
      const answer = answers[`${method} ${url}`]
      if (!answer) throw new Error(`unexpected ${method} ${url}`)
      return answer()
    }),
  )
}

beforeEach(() => {
  calls = []
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Settings → Email', () => {
  it('saves the service, then sends a test email', async () => {
    let status: unknown = off
    serve({
      'GET /api/email': () => reply(200, status),
      'POST /api/email': () => {
        status = saved
        return reply(200, saved)
      },
      'POST /api/email/test': () => reply(200, { sentTo: 'asha@marigold.studio' }),
    })
    render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/email" />)
    expect(await screen.findByRole('heading', { name: 'Set up email' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send test email' })).toBeNull()
    await userEvent.type(screen.getByLabelText('Send from'), 'Marigold <photos@marigold.studio>')
    await userEvent.type(screen.getByLabelText('API key'), 're_secret_1234')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('heading', { name: 'Email is on' })).toBeInTheDocument()
    expect(calls.find((c) => c.method === 'POST' && c.url === '/api/email')?.body).toEqual({
      from: 'Marigold <photos@marigold.studio>',
      apiKey: 're_secret_1234',
      api: 'https://api.resend.com',
    })
    // The key never comes back: only its end.
    expect(screen.getByLabelText('API key')).toHaveValue('')
    expect(screen.getByText('Saved key ends in 1234. Leave empty to keep it.')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Send test email' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Test email sent to asha@marigold.studio.')
  })

  it("shows the service's error on its field", async () => {
    serve({
      'GET /api/email': () => reply(200, off),
      'POST /api/email': () => reply(400, { error: 'Enter who the emails come from.', field: 'from' }),
    })
    render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/email" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Enter who the emails come from.')).toBeInTheDocument()
  })

  it('only shows what the server settings set', async () => {
    serve({ 'GET /api/email': () => reply(200, { source: 'server', editable: false, from: 'Chuno Photos <notify@chuno.photos>', api: 'https://api.resend.com' }) })
    render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/email" />)
    expect(await screen.findByText(/Notifications come from Chuno Photos <notify@chuno.photos>/)).toBeInTheDocument()
    expect(screen.queryByLabelText('API key')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send test email' })).toBeInTheDocument()
  })
})
