import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppConfig } from '../config'
import type { GalleriesResponse, GalleryPage } from '../galleries'
import type { Session } from '../session'
import { seed, SEED } from './seed'
import { createDemoServer, type DemoServer } from './server'

let server: DemoServer
let now: number

beforeEach(() => {
  now = Date.parse('2026-12-14T10:00:00Z')
  const db = seed(now)
  db.now = () => now
  server = createDemoServer({
    baseURL: 'http://localhost/chuno',
    assets: '/chuno/',
    realFetch: () => Promise.reject(new Error('no network in the demo')),
    db,
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await server.handle(method, path, body)
  const text = await res.text()
  return { status: res.status, data: (text ? JSON.parse(text) : undefined) as T }
}

const get = <T>(path: string) => call<T>('GET', path)

describe('the seed', () => {
  it('signs in the owner and turns off what needs a server', async () => {
    const config = (await get<AppConfig>('/api/config')).data
    expect(config.siteNotice).toBe('Demo: nothing is saved. Reload to start over.')
    expect(config.features).toEqual({ storageSettingsEditable: false, updateCheck: false, backups: false, setupCode: false, installStorage: true })
    expect(config.branding.studioName).toBe('Marigold Studio')
    expect(config.watermark.text).toBe('MARIGOLD STUDIO')
    const session = (await get<Session>('/api/session')).data
    expect(session.user?.role).toBe('owner')
    expect(session.user?.permissions).toContain('branding.manage')
  })

  it('has a draft, a shared gallery with picks under way, and a sent selection', async () => {
    const { data } = await get<GalleriesResponse>('/api/galleries')
    expect(data.galleries.map((g) => [g.name, g.state, g.picks, g.new])).toEqual([
      ['Sana & Imran', 'draft', 0, false],
      ['Riya & Kabir', 'in_progress', 4, false],
      ['Ananya & Dev', 'submitted', 9, true],
    ])
    expect(data.counts).toEqual({ active: 3, waiting: 1, ready: 1 })
    expect(data.usage.photos).toBe(57)
    expect(data.blocked).toBe('')
  })

  it('shares Riya & Kabir with photos in four functions', async () => {
    const { data } = await get<GalleryPage>(`/api/galleries/${SEED.shared.id}`)
    expect(data.functions.map((f) => `${f.name} ${f.photos}`)).toEqual(['Haldi 9', 'Mehendi 9', 'Wedding 9', 'Reception 6'])
    expect(data.link).toBe(`http://localhost/chuno/s/${SEED.shared.token}`)
    expect(data.progress).toMatchObject({ maybe: 1, seen: 7 })
    expect(data.progress?.latest).toHaveLength(4)
    expect(data.progress?.latest[0].url).toMatch(/^\/chuno\/photos\/haldi-\d\d-400\.webp$/)
  })
})

describe('the gallery page', () => {
  it('exports the picks as a CSV and for Copy picks', async () => {
    const res = await server.handle('GET', `/api/galleries/${SEED.shared.id}/export.csv`)
    expect(res.headers.get('Content-Disposition')).toContain(encodeURIComponent('Riya & Kabir - picks.csv'))
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const lines = new TextDecoder().decode(bytes).trim().split('\n')
    expect(lines[0]).toBe('function,filename,status,picked_at')
    expect(lines.slice(1).map((l) => l.split(',').slice(0, 3).join(','))).toEqual([
      'Haldi,DSC_1040.JPG,picked',
      'Haldi,DSC_1046.JPG,picked',
      'Haldi,DSC_1049.JPG,picked',
      'Haldi,DSC_1052.JPG,maybe',
      'Haldi,DSC_1058.JPG,picked',
    ])
    const json = (await get<{ picks: { status: string }[] }>(`/api/galleries/${SEED.shared.id}/export.json`)).data
    expect(json.picks).toHaveLength(5)
  })

})

describe('the fetch seam', () => {
  it('answers /api from memory and passes everything else on', async () => {
    const real = vi.fn(() => Promise.resolve(new Response('static')))
    const s = createDemoServer({ baseURL: 'http://localhost', assets: '/', realFetch: real })
    expect((await s.fetch('/api/session')).status).toBe(200)
    expect(await (await s.fetch('/photos/a.webp')).text()).toBe('static')
    expect((await s.fetch('/api/nothing')).status).toBe(404)
    expect(real).toHaveBeenCalledTimes(1)
  })
})
