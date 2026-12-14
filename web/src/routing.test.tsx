import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { FALLBACK_CONFIG } from './config'
import { areaOf } from './routing'
import { nav, type Session } from './session'

const OWNER: Session = {
  setupOpen: false,
  user: {
    id: '1',
    name: 'Asha',
    email: 'asha@example.com',
    role: 'owner',
    permissions: ['galleries.manage', 'team.manage', 'storage.manage', 'branding.manage'],
  },
}
const CONFIG = { ...FALLBACK_CONFIG, version: '1' }

let answers: Record<string, () => Promise<Response>>
const json = (body: unknown) => async () => new Response(JSON.stringify(body))
const load = vi.fn<(path: string) => void>()
/** Stops links the app leaves alone: jsdom can't load pages. */
let left: string[]
const stopLoads = (e: MouseEvent) => {
  if (e.defaultPrevented) return
  left.push((e.target as Element).closest('a')!.getAttribute('href')!)
  e.preventDefault()
}

beforeEach(() => {
  answers = { '/api/config': json(CONFIG), '/api/session': json(OWNER), '/api/galleries': json({ galleries: [] }) }
  vi.stubGlobal('fetch', vi.fn((path: string) => (answers[path] ?? (async () => new Response('{}', { status: 500 })))()))
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  load.mockClear()
  vi.spyOn(nav, 'go').mockImplementation(load)
  left = []
  window.addEventListener('click', stopLoads)
})
afterEach(() => {
  window.removeEventListener('click', stopLoads)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(path: string) {
  window.history.replaceState(null, '', path)
  render(<App config={CONFIG} session={OWNER} />)
  await act(async () => {})
}
const link = (name: string) => screen.getByRole('link', { name })

describe('areaOf', () => {
  it.each([
    ['/', 'studio'],
    ['/galleries/new', 'studio'],
    ['/settings', 'studio'],
    ['/s/abc', 's/abc'],
    ['/s/abc/pick', 's/abc'],
    ['/login', null],
    ['/setup/restore', null],
    ['/join/abc', null],
    ['/api/galleries/1/export.csv', null],
    ['/teammates', null],
  ])('%s → %s', (path, area) => expect(areaOf(path)).toBe(area))
})

describe('moving around the app', () => {
  it('opens a page without a page load, and Back returns', async () => {
    await open('/')
    await userEvent.click(link('Settings'))
    expect(screen.getByRole('heading', { name: 'Branding' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/settings/branding')
    await userEvent.click(link('Account'))
    expect(screen.getByRole('heading', { name: 'Account' })).toBeInTheDocument()
    act(() => window.history.back())
    expect(await screen.findByRole('heading', { name: 'Branding' })).toBeInTheDocument()
    expect(left).toEqual([])
    expect(load).not.toHaveBeenCalled()
  })

  it('moves the same way from code, and loads the page for another area', async () => {
    await open('/')
    act(() => nav.go('/team'))
    expect(window.location.pathname).toBe('/team')
    expect(load).not.toHaveBeenCalled()
    act(() => nav.go('/login'))
    expect(load).toHaveBeenCalledWith('/login')
    expect(window.location.pathname).toBe('/team')
  })

  it('leaves new tabs to the browser', async () => {
    await open('/')
    fireEvent.click(link('Team'), { metaKey: true })
    expect(left).toEqual(['/team'])
    expect(window.location.pathname).toBe('/')
  })

  it('lets the browser ask first while a page has work running', async () => {
    await open('/team')
    await userEvent.click(link('Galleries'))
    const warn = (e: Event) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    try {
      await userEvent.click(link('Team'))
      expect(left).toEqual(['/team'])
      act(() => window.history.back())
      await waitFor(() => expect(load).toHaveBeenCalledWith(expect.stringMatching(/\/team$/)))
      // Staying keeps the page's own address.
      expect(window.location.pathname).toBe('/')
    } finally {
      window.removeEventListener('beforeunload', warn)
    }
  })

  it('asks for the session again, and shows Login when it has ended', async () => {
    await open('/')
    answers['/api/session'] = json({ user: null, setupOpen: false })
    await userEvent.click(link('Team'))
    expect(await screen.findByRole('button', { name: 'Log in' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
  })

  it('stays logged in when the server cannot be reached', async () => {
    await open('/')
    answers['/api/session'] = answers['/api/config'] = () => Promise.reject(new Error('offline'))
    await userEvent.click(link('Team'))
    await act(async () => {})
    expect(screen.getByRole('heading', { name: 'Team' })).toBeInTheDocument()
  })

  it('loads the page once the server has a newer version', async () => {
    await open('/')
    answers['/api/config'] = json({ ...CONFIG, version: '2' })
    await userEvent.click(link('Team'))
    expect(left).toEqual([])
    await userEvent.click(link('Settings'))
    expect(left).toEqual(['/settings'])
  })
})
