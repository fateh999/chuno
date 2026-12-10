import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import { nav, type Session } from '../session'
import { POSITIONS, type WatermarkSettings } from '../watermark'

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
  // jsdom has no canvas: the preview stays blank, which these tests don't look at.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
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

const saved: WatermarkSettings = {
  content: 'both',
  text: 'FRIEND STUDIOS',
  position: 'bottom-right',
  repeat: false,
  size: 'medium',
  opacity: 70,
  color: 'white',
}

const open = () => render(<App config={FALLBACK_CONFIG} session={owner} path="/settings/watermark" />)
const cell = (name: string) => screen.getByRole('button', { name })
const pressed = () =>
  within(screen.getByRole('group', { name: 'Position' }))
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.getAttribute('aria-label'))

describe('Watermark', () => {
  it('shows the saved watermark, the preview and the honest note', async () => {
    routes({ '/api/watermark': [() => reply(200, saved)] })
    const { container } = open()
    expect(await screen.findByLabelText('Text')).toHaveValue('FRIEND STUDIOS')
    expect(screen.getByRole('heading', { level: 1, name: 'Watermark' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Logo + text' })).toBeChecked()
    expect(pressed()).toEqual(['Bottom right'])
    expect(within(screen.getByRole('group', { name: 'Position' })).getAllByRole('button')).toHaveLength(POSITIONS.length)
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked()
    expect(screen.getByRole('radio', { name: '70%' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'White' })).toBeChecked()
    expect(screen.getByRole('img', { name: 'Preview: landscape photo with the watermark' })).toBeInTheDocument()
    expect(screen.getByText(/It discourages copying\. It can't stop someone with technical skills\./)).toBeInTheDocument()
    expect(within(screen.getByText(/The mark is your logo from/)).getByRole('link', { name: 'Branding' })).toHaveAttribute(
      'href',
      '/settings/branding',
    )
    // The preview is drawn, never an <img>.
    expect(container.querySelector('img')).toBeNull()
  })

  it('switches the preview between landscape and portrait', async () => {
    routes({ '/api/watermark': [() => reply(200, saved)] })
    open()
    await screen.findByLabelText('Text')
    await userEvent.click(screen.getByRole('radio', { name: 'Portrait' }))
    expect(screen.getByRole('img', { name: 'Preview: portrait photo with the watermark' })).toBeInTheDocument()
  })

  it('picks a spot, or repeats it across the photo', async () => {
    routes({ '/api/watermark': [() => reply(200, saved)] })
    open()
    await screen.findByLabelText('Text')
    await userEvent.click(cell('Top left'))
    expect(pressed()).toEqual(['Top left'])
    await userEvent.click(screen.getByRole('switch', { name: 'Repeat across photo' }))
    expect(pressed()).toEqual([])
    // Picking a spot turns repeating off again.
    await userEvent.click(cell('Centre'))
    expect(pressed()).toEqual(['Centre'])
    expect(screen.getByRole('switch', { name: 'Repeat across photo' })).toHaveAttribute('aria-checked', 'false')
  })

  it('saves every choice and reloads the config, so all galleries use it', async () => {
    const after: WatermarkSettings = { ...saved, content: 'text', text: '© FRIEND', position: 'top-left', size: 'large', opacity: 30, color: 'studio' }
    routes({
      '/api/watermark': [() => reply(200, saved), () => reply(200, after)],
      '/api/config': [() => reply(200, { ...FALLBACK_CONFIG, watermark: after })],
    })
    open()
    const text = await screen.findByLabelText('Text')
    await userEvent.click(screen.getByRole('radio', { name: 'Text' }))
    await userEvent.clear(text)
    await userEvent.type(text, '© FRIEND')
    await userEvent.click(cell('Top left'))
    await userEvent.click(screen.getByRole('radio', { name: 'Large' }))
    await userEvent.click(screen.getByRole('radio', { name: '30%' }))
    await userEvent.click(screen.getByRole('radio', { name: 'Studio colour' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save watermark' }))
    expect(await screen.findByText('Watermark saved.')).toBeInTheDocument()
    expect(bodyOf('/api/watermark', 1)).toEqual(after)
    expect(calls('/api/config')).toHaveLength(1)
  })

  it('turns the text field off for a logo-only watermark', async () => {
    routes({ '/api/watermark': [() => reply(200, saved)] })
    open()
    await screen.findByLabelText('Text')
    await userEvent.click(screen.getByRole('radio', { name: 'Logo' }))
    expect(screen.getByLabelText('Text')).toBeDisabled()
  })

  it('shows the server’s message on the text field, and Reset puts back what is saved', async () => {
    const msg = 'Enter the watermark text, up to 40 characters.'
    routes({ '/api/watermark': [() => reply(200, saved), () => reply(400, { error: msg, field: 'text' })] })
    open()
    const text = await screen.findByLabelText('Text')
    await userEvent.clear(text)
    await userEvent.click(cell('Centre'))
    await userEvent.click(screen.getByRole('button', { name: 'Save watermark' }))
    expect(await screen.findByText(msg)).toBeInTheDocument()
    expect(text).toHaveAttribute('aria-invalid', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(text).toHaveValue('FRIEND STUDIOS')
    expect(pressed()).toEqual(['Bottom right'])
    expect(screen.queryByText(msg)).toBeNull()
  })
})
