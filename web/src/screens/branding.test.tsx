import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import type { BrandingData } from '../branding'
import { nav, type Session } from '../session'

const reply = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>

/** Answers each URL with the next reply queued for it. */
function routes(table: Record<string, (() => Promise<Response>)[]>) {
  fetchMock.mockImplementation((url: string) => {
    const queue = table[url]
    if (!queue?.length) throw new Error(`unexpected fetch ${url}`)
    return queue.length > 1 ? queue.shift()!() : queue[0]()
  })
}

const calls = (path: string) => fetchMock.mock.calls.filter(([url]) => url === path)
const bodyOf = (path: string, i = 0) => JSON.parse(calls(path)[i][1].body as string)

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(nav, 'go').mockImplementation(() => {})
  URL.createObjectURL = vi.fn(() => 'blob:logo')
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const owner: Session = {
  user: {
    id: '1',
    name: 'Owner',
    email: 'o@example.com',
    role: 'owner',
    permissions: ['galleries.manage', 'exports.read', 'photos.upload', 'team.manage', 'storage.manage', 'branding.manage'],
  },
  setupOpen: false,
}

const saved: BrandingData = {
  studioName: 'Friend Studios',
  primaryColor: '#9C2B5C',
  logoKey: '',
  whatsapp: '',
  showMadeWith: true,
  dashboardTheme: true,
  logoUrl: '',
  linkAddress: 'photos.friendstudios.in',
  storageReady: true,
}

const open = () => render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/branding" />)
const preview = () => screen.getByTestId('preview')
const previewPrimary = () => preview().style.getPropertyValue('--md-primary')

describe('Branding', () => {
  it('shows the page with the link address from the server', async () => {
    routes({ '/api/branding': [() => reply(200, saved)] })
    open()
    expect(await screen.findByLabelText('Studio name')).toHaveValue('Friend Studios')
    expect(screen.getByRole('heading', { level: 1, name: 'Branding' })).toBeInTheDocument()
    expect(screen.getByLabelText('Link address')).toHaveAttribute('readonly')
    expect(screen.getByLabelText('Link address')).toHaveValue('photos.friendstudios.in')
    expect(screen.getByText('Set on the server with BASE_URL.')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Rose' })).toBeChecked()
    expect(within(preview()).getByText('Made with Chuno Photos')).toBeInTheDocument()
  })

  it('updates the preview live as the colour, name and toggles change', async () => {
    routes({ '/api/branding': [() => reply(200, saved)] })
    open()
    await screen.findByLabelText('Studio name')
    expect(previewPrimary()).toBe('#9c2b5c')

    await userEvent.click(screen.getByRole('radio', { name: 'Indigo' }))
    expect(previewPrimary()).toBe('#4355b9')
    expect(preview().style.getPropertyValue('--md-primary-container')).toBe('#dee0ff')

    await userEvent.clear(screen.getByLabelText('Studio name'))
    await userEvent.type(screen.getByLabelText('Studio name'), 'Lens & Light')
    expect(within(preview()).getByText('Lens & Light')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('switch', { name: 'Show “Made with Chuno Photos”' }))
    expect(within(preview()).queryByText('Made with Chuno Photos')).toBeNull()
  })

  it('darkens a custom colour too light for white text, and says so', async () => {
    routes({ '/api/branding': [() => reply(200, saved)] })
    open()
    await screen.findByLabelText('Studio name')
    await userEvent.type(screen.getByLabelText('Custom'), '#FFFF00')
    expect(screen.getByRole('radio', { name: 'Rose' })).not.toBeChecked()
    expect(previewPrimary()).not.toBe('#ffff00')
    expect(screen.getByText(/#FFFF00 is too light for white text/)).toBeInTheDocument()
  })

  it('uploads a logo straight to the bucket, then saves and re-themes', async () => {
    const after: BrandingData = { ...saved, primaryColor: '#006A6A', logoKey: 'branding/logo-1.png', logoUrl: 'https://bucket/logo.png' }
    routes({
      '/api/branding': [() => reply(200, saved), () => reply(200, after)],
      '/api/branding/logo': [() => reply(200, { key: 'branding/logo-1.png', uploadUrl: 'https://bucket/put', contentType: 'image/png' })],
      'https://bucket/put': [() => reply(200)],
      '/api/config': [() => reply(200, { ...FALLBACK_CONFIG, branding: { ...FALLBACK_CONFIG.branding, primaryColor: '#006A6A' } })],
    })
    open()
    await screen.findByLabelText('Studio name')
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'logo.png', { type: 'image/png' })
    await userEvent.upload(screen.getByLabelText('Logo file'), file)
    expect(bodyOf('/api/branding/logo')).toEqual({ contentType: 'image/png', size: 4 })
    const [, put] = calls('https://bucket/put')[0]
    expect(put.method).toBe('PUT')
    expect(put.headers).toEqual({ 'Content-Type': 'image/png' })
    expect(put.body).toBe(file)
    // The picked file shows at once, always as an <img>.
    expect(within(preview()).getByRole('img', { name: 'Friend Studios logo' })).toHaveAttribute('src', 'blob:logo')

    await userEvent.click(screen.getByRole('radio', { name: 'Teal' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save branding' }))
    expect(await screen.findByText('Branding saved.')).toBeInTheDocument()
    expect(bodyOf('/api/branding', 1)).toMatchObject({ logoKey: 'branding/logo-1.png', primaryColor: '#006A6A' })
    expect(calls('/api/config')).toHaveLength(1)
    expect(document.documentElement.style.getPropertyValue('--md-primary')).toBe('#006a6a')
  })

  it('refuses other file types before uploading', async () => {
    routes({ '/api/branding': [() => reply(200, saved)] })
    open()
    await screen.findByLabelText('Studio name')
    const file = new File(['x'], 'logo.jpg', { type: 'image/jpeg' })
    await userEvent.upload(screen.getByLabelText('Logo file'), file, { applyAccept: false })
    expect(screen.getByRole('alert')).toHaveTextContent('Use a PNG or SVG file.')
    expect(calls('/api/branding/logo')).toHaveLength(0)
  })

  it('says a logo needs storage, and still saves the rest', async () => {
    routes({ '/api/branding': [() => reply(200, { ...saved, storageReady: false }), () => reply(200, saved)], '/api/config': [() => reply(200, FALLBACK_CONFIG)] })
    open()
    await screen.findByLabelText('Studio name')
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Connect storage' })).toHaveAttribute('href', '/settings/storage')
    await userEvent.click(screen.getByRole('button', { name: 'Save branding' }))
    expect(await screen.findByText('Branding saved.')).toBeInTheDocument()
  })

  it('shows the server’s message on the WhatsApp field, and Reset puts back what is saved', async () => {
    const msg = 'Enter the number with + and the country code, like +91 98765 43210.'
    routes({ '/api/branding': [() => reply(200, saved), () => reply(400, { error: msg, field: 'whatsapp' })] })
    open()
    const wa = await screen.findByLabelText('WhatsApp number for “Message studio”')
    await userEvent.type(wa, '98765 43210')
    await userEvent.click(screen.getByRole('button', { name: 'Save branding' }))
    expect(await screen.findByText(msg)).toBeInTheDocument()
    expect(wa).toHaveAttribute('aria-invalid', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(wa).toHaveValue('')
    expect(screen.queryByText(msg)).toBeNull()
  })
})
