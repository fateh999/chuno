import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { deviceId, type ClientView } from '../client'
import { FALLBACK_CONFIG, type AppConfig } from '../config'
import { nav, redirectFor, SIGNED_OUT } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const TOKEN = 'r7Kq2mAbCdEfGhIjKlMnOp'
const config: AppConfig = {
  ...FALLBACK_CONFIG,
  branding: { ...FALLBACK_CONFIG.branding, studioName: 'Friend Studios', whatsapp: '+91 98765 43210', primaryColor: '#4355B9' },
}

const open: ClientView = {
  state: 'open',
  name: 'Riya & Kabir',
  eventType: 'wedding',
  albumLimit: 300,
  expiresAt: '2026-12-14T10:00:00Z',
  daysLeft: 6,
  picks: 0,
  watermark: true,
  photos: 2400,
  cover: { url: 'https://bucket.example/p1/1600.webp?X-Amz-Signature=x', width: 1600, height: 1067 },
  functions: [
    { id: 'f1', name: 'Haldi', photos: 420, seen: 0 },
    { id: 'f2', name: 'Wedding', photos: 1980, seen: 0 },
  ],
}
const locked: ClientView = { state: 'pin', name: 'Riya & Kabir', eventType: 'wedding', albumLimit: 300, expiresAt: open.expiresAt, daysLeft: 6 }

let fetchMock: ReturnType<typeof vi.fn>
let go: ReturnType<typeof vi.spyOn>
let posts: { action: string; body: Record<string, string> }[]
beforeEach(() => {
  localStorage.clear()
  posts = []
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
  go = vi.spyOn(nav, 'go').mockImplementation(() => {})
  // jsdom has no canvas.
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Answers the client API: action → [status, body]. */
function serve(answers: Record<string, (body: Record<string, string>) => [number, unknown?]>) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const prefix = `/api/client/${TOKEN}/`
    if (!url.startsWith(prefix) || init?.method !== 'POST') throw new Error(`unexpected fetch ${url}`)
    const action = url.slice(prefix.length)
    const body = JSON.parse(String(init.body)) as Record<string, string>
    posts.push({ action, body })
    const [status, data] = answers[action](body)
    return reply(status, data)
  })
}

const show = (path = `/s/${TOKEN}`, cfg = config) => render(<App config={cfg} session={SIGNED_OUT} path={path} />)

describe('Client link', () => {
  it('welcomes the family with the studio branding and starts selecting', async () => {
    serve({ open: () => [200, open], start: () => [204] })
    const { container } = show()
    expect(await screen.findByRole('heading', { name: 'Riya & Kabir' })).toBeInTheDocument()
    expect(screen.getByText('Pick your favourite photos for the wedding album.')).toBeInTheDocument()
    for (const tag of ['2,400 photos', 'Pick up to 300', '6 days left']) expect(screen.getByText(tag)).toBeInTheDocument()
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1Swipe right to keep, left to skip',
      '2Not sure? Tap Maybe',
      "3Review and submit when you're done",
    ])
    expect(screen.getByRole('link', { name: 'Questions? Message Friend Studios' })).toHaveAttribute('href', 'https://wa.me/919876543210')
    expect(screen.getByText(/Chuno Photos hosts this gallery for them and saves only your picks/)).toBeInTheDocument()
    expect(screen.getByText('Made with Chuno Photos')).toBeInTheDocument()
    // The cover goes through WatermarkedPhoto: a canvas, never an <img>.
    expect(container.querySelector('.client-cover canvas')).toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()
    // Client pages wear the studio colour, and the phone keeps its ID.
    expect(document.documentElement.style.getPropertyValue('--md-primary')).toBe('#4355b9')
    const id = posts[0].body.deviceId
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(localStorage.getItem('chuno.device')).toBe(id)

    fireEvent.click(screen.getByRole('button', { name: 'Start selecting' }))
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/s/${TOKEN}/pick`))
    expect(posts.map((p) => p.action)).toEqual(['open', 'start'])
    expect(posts[1].body.deviceId).toBe(id)
  })

  it('leaves Chuno Photos out when the studio turned "Made with Chuno Photos" off', async () => {
    serve({ open: () => [200, open] })
    show(`/s/${TOKEN}`, { ...config, branding: { ...config.branding, showMadeWith: false, whatsapp: '' } })
    await screen.findByRole('heading', { name: 'Riya & Kabir' })
    expect(screen.queryByText('Made with Chuno Photos')).toBeNull()
    expect(screen.queryByText(/Chuno/)).toBeNull()
    expect(screen.getByText(/This gallery saves only your picks/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Message/ })).toBeNull()
  })

  it('keeps every digit typed before the screen catches up', async () => {
    serve({ open: () => [200, locked], pin: () => [200, open], start: () => [204] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Start selecting' }))
    await screen.findByText('Enter the 4-digit PIN Friend Studios sent you')
    // Four keys in one go, as a fast typist or a pasted PIN does: no render in between.
    act(() => {
      for (const key of ['4', '8', '2', '1']) window.dispatchEvent(new KeyboardEvent('keydown', { key }))
    })
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/s/${TOKEN}/pick`))
    expect(posts.find((p) => p.action === 'pin')?.body.pin).toBe('4821')
  })

  it('asks for the PIN, shows a wrong one, then lets the phone in', async () => {
    serve({
      open: () => [200, locked],
      pin: (b) => (b.pin === '4821' ? [200, open] : [403, { error: "That PIN isn't right. Try again.", field: 'pin' }]),
      start: () => [204],
    })
    const { container } = show()
    await screen.findByRole('heading', { name: 'Riya & Kabir' })
    // Nothing about the photos before the PIN.
    expect(screen.queryByText(/photos$/)).toBeNull()
    expect(container.querySelector('canvas')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start selecting' }))
    expect(await screen.findByText('Enter the 4-digit PIN Friend Studios sent you')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: "Don't have the PIN? Ask the studio" })).toHaveAttribute('href', 'https://wa.me/919876543210')
    for (const k of ['1', '2', '9']) fireEvent.click(screen.getByRole('button', { name: k }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByRole('status')).toHaveAccessibleName('2 of 4 digits entered')
    for (const k of ['3', '4']) fireEvent.click(screen.getByRole('button', { name: k }))
    expect(await screen.findByRole('alert')).toHaveTextContent("That PIN isn't right. Try again.")
    expect(posts.at(-1)?.body.pin).toBe('1234')
    expect(screen.getByRole('status')).toHaveAccessibleName('0 of 4 digits entered')

    // A keyboard works as well as the keypad.
    for (const key of ['4', '8', '2', '1']) fireEvent.keyDown(window, { key })
    // Three requests in a row: give a busy CI machine more than the default second.
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/s/${TOKEN}/pick`), { timeout: 5000 })
    expect(posts.map((p) => p.action)).toEqual(['open', 'pin', 'pin', 'start'])
  })

  it('shows too many tries', async () => {
    serve({ open: () => [200, locked], pin: () => [429, { error: 'Too many tries. Try again in 15 minutes.' }] })
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Start selecting' }))
    for (const k of ['1', '1', '1', '1']) fireEvent.click(screen.getByRole('button', { name: k }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many tries. Try again in 15 minutes.')
  })

  it('shows the expired screen with picks kept and Message studio', async () => {
    serve({ open: () => [200, { ...locked, state: 'expired', daysLeft: 0, picks: 143 }] })
    const { container } = show()
    expect(await screen.findByRole('heading', { name: 'This selection link has expired' })).toBeInTheDocument()
    expect(screen.getByText('It ended on 14 Dec. Your 143 picks are saved. Ask Friend Studios to extend the link.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Message Friend Studios' })).toHaveAttribute('href', 'https://wa.me/919876543210')
    expect(container.querySelector('canvas')).toBeNull()
  })

  it('says picks are saved without counting them before the PIN', async () => {
    serve({ open: () => [200, { ...locked, state: 'expired', daysLeft: 0 }] })
    show()
    expect(await screen.findByText('It ended on 14 Dec. Your picks are saved. Ask Friend Studios to extend the link.')).toBeInTheDocument()
  })

  it('shows closed and unknown links', async () => {
    serve({ open: () => [200, { ...locked, state: 'closed' }] })
    show()
    expect(await screen.findByRole('heading', { name: 'Selections are closed' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Message Friend Studios' })).toBeInTheDocument()
  })

  it('shows a link that is not valid', async () => {
    serve({ open: () => [404, { error: 'Not found.' }] })
    show()
    expect(await screen.findByRole('heading', { name: "This link isn't valid" })).toBeInTheDocument()
  })

  it('opens signed out, without sending anyone to Login', () => {
    expect(redirectFor(`/s/${TOKEN}`, SIGNED_OUT, true)).toBeNull()
    expect(redirectFor(`/s/${TOKEN}/pick`, SIGNED_OUT, true)).toBeNull()
  })
})

describe('deviceId', () => {
  it('is made once and kept', () => {
    localStorage.clear()
    const id = deviceId()
    expect(deviceId()).toBe(id)
    localStorage.setItem('chuno.device', 'garbage')
    expect(deviceId()).not.toBe('garbage')
  })
})
