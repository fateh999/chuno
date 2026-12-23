import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClientView } from '../client'
import type { AppConfig } from '../config'
import type { GalleriesResponse, Gallery, GalleryPage } from '../galleries'
import type { ReviewPage, Selection, SelectionSync, SwipePhotos } from '../picks'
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
const post = <T>(path: string, body: unknown = {}) => call<T>('POST', path, body)

const PHONE_A = '11111111-1111-4111-8111-111111111111'
const PHONE_B = '22222222-2222-4222-8222-222222222222'
const link = (action: string) => `/api/client/${SEED.shared.token}/${action}`

async function swipePhotos(fn: number): Promise<SwipePhotos> {
  const page = (await get<GalleryPage>(`/api/galleries/${SEED.shared.id}`)).data
  return (await get<SwipePhotos>(`${link('photos')}?function=${page.functions[fn].id}`)).data
}

const change = (photoId: string, status: string, at = new Date(now).toISOString()) => ({ photoId, status, at })

describe('the seed', () => {
  it('signs in the owner and turns off what needs a server', async () => {
    const config = (await get<AppConfig>('/api/config')).data
    expect(config.siteNotice).toBe('Demo: nothing is saved. Reload to start over.')
    expect(config.features).toEqual({ storageSettingsEditable: false, updateCheck: false, backups: false, setupCode: false, installStorage: true, email: false })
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
    const photos = await swipePhotos(0)
    expect(photos.total).toBe(9)
    expect(photos.photos[0]).toMatchObject({ filename: 'DSC_1040.JPG', status: 'picked', url: '/chuno/photos/haldi-01-1600.webp' })
  })
})

describe('client links', () => {
  it('shares one selection between two phones', async () => {
    const photos = (await swipePhotos(1)).photos
    for (const phone of [PHONE_A, PHONE_B]) {
      const view = (await post<ClientView>(link('open'), { deviceId: phone })).data
      expect(view).toMatchObject({ state: 'open', picks: 4 })
      expect(view.returning).toBeUndefined()
      expect((await post(link('start'), { deviceId: phone })).status).toBe(204)
    }
    const cursor = (await get<SelectionSync>(`${link('picks')}?device=${PHONE_B}&since=`)).data.cursor

    now += 5000
    const a = await post<Selection>(link('picks'), { deviceId: PHONE_A, changes: [change(photos[0].id, 'picked'), change(photos[1].id, 'maybe')], seconds: 30 })
    expect(a.data).toMatchObject({ picks: 5, phones: 2, albumLimit: 25 })

    now += 5000
    const b = (await get<SelectionSync>(`${link('picks')}?device=${PHONE_B}&since=${encodeURIComponent(cursor)}`)).data
    expect(b.picks).toBe(5)
    expect(b.changes).toEqual(expect.arrayContaining([{ photoId: photos[0].id, status: 'picked' }, { photoId: photos[1].id, status: 'maybe' }]))
    expect((await post<ClientView>(link('open'), { deviceId: PHONE_B })).data).toMatchObject({ picks: 5, returning: true })
    expect((await get<GalleryPage>(`/api/galleries/${SEED.shared.id}`)).data.devices).toBe(3)
  })

  it('keeps the newest change to a photo, whichever phone made it', async () => {
    const [p] = (await swipePhotos(1)).photos
    await post(link('picks'), { deviceId: PHONE_A, changes: [change(p.id, 'picked', new Date(now - 1000).toISOString())] })
    await post(link('picks'), { deviceId: PHONE_B, changes: [change(p.id, 'skipped', new Date(now - 5000).toISOString())] })
    expect((await swipePhotos(1)).photos[0].status).toBe('picked')
  })

  it('counts every phone against the album limit', async () => {
    await call('PUT', `/api/galleries/${SEED.shared.id}/settings`, {
      albumLimit: 5,
      allowMaybe: true,
      expiryDays: 15,
      pin: false,
      watermark: true,
      fullQuality: false,
      downloads: 'picks',
    })
    const [p1, p2] = (await swipePhotos(2)).photos
    const res = await post<Selection>(link('picks'), { deviceId: PHONE_A, changes: [change(p1.id, 'picked'), change(p2.id, 'picked')] })
    expect(res.data).toMatchObject({ picks: 5, albumLimit: 5, refused: [p2.id] })
  })

  it('sends the selection, and the studio reopens it', async () => {
    const sent = await post<ClientView>(link('submit'), { deviceId: PHONE_A })
    expect(sent.data).toMatchObject({ state: 'submitted', picks: 4, submission: { byThisPhone: true, seen: 7 } })
    expect((await post<ClientView>(link('open'), { deviceId: PHONE_B })).data.submission?.byThisPhone).toBe(false)
    expect((await post(link('picks'), { deviceId: PHONE_A, changes: [] })).status).toBe(409)

    const list = async () => (await get<GalleriesResponse>('/api/galleries')).data.galleries.find((g) => g.id === SEED.shared.id)!
    expect(await list()).toMatchObject({ state: 'submitted', new: true })
    const page = (await get<GalleryPage>(`/api/galleries/${SEED.shared.id}`)).data
    expect(page).toMatchObject({ new: true, progress: null, submission: { seconds: 300 } })
    expect(await list()).toMatchObject({ new: false })

    const reopened = (await post<GalleryPage>(`/api/galleries/${SEED.shared.id}/reopen`)).data
    expect(reopened).toMatchObject({ status: 'shared', state: 'in_progress', submittedAt: null, expiryDays: 18 })
    expect((await post<ClientView>(link('open'), { deviceId: PHONE_A })).data.state).toBe('open')
  })

  it('refuses to send nothing, and saves nothing in a preview', async () => {
    const id = SEED.draft.id
    await post(`/api/galleries/${id}/share`)
    expect((await post(`/api/client/${SEED.draft.token}/submit`, { deviceId: PHONE_A })).data).toEqual({ error: 'Select at least one photo before sending.' })

    const res = await server.handle('GET', `/api/galleries/${SEED.shared.id}/preview`)
    expect(res.status).toBe(303)
    const token = res.headers.get('Location')!.split('/s/')[1]
    expect((await post<ClientView>(`/api/client/${token}/open`, { deviceId: PHONE_A })).data).toMatchObject({ state: 'open', preview: true })
    expect((await post(`/api/client/${token}/picks`, { deviceId: PHONE_A, changes: [] })).status).toBe(403)
  })

  it('reviews picks across functions', async () => {
    const page = (await get<ReviewPage>(`${link('review')}?filter=picked&offset=0`)).data
    expect(page).toMatchObject({ total: 4, picks: 4, maybe: 1 })
    expect(page.photos[0].thumb).toBe('/chuno/photos/haldi-01-400.webp')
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

  it('makes a gallery and keeps its upload in memory', async () => {
    let n = 0
    // jsdom has no blob: URLs.
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => `blob:http://localhost/${++n}`, revokeObjectURL: () => {} }))
    const created = await post<Gallery>('/api/galleries', {
      name: 'Meera & Arjun',
      eventType: 'wedding',
      eventDate: '2026-12-01',
      albumLimit: 50,
      expiryDays: 15,
      pin: true,
      watermark: true,
      fullQuality: false,
      downloads: 'off',
    })
    expect(created.status).toBe(201)
    const id = created.data.id
    const links = (await post<{ photos: { id: string; urls: Record<string, string> }[] }>(`/api/galleries/${id}/upload-links`, {
      photos: [{ format: 'webp', sizes: [400, 1600], bytes: 900 }],
    })).data.photos
    expect(links[0].urls[400]).toMatch(/^demo-bucket:\/\/put\//)
    for (const url of Object.values(links[0].urls)) {
      const put = await server.fetch(url, { method: 'PUT', body: new Blob(['x'], { type: 'image/webp' }), headers: { 'Content-Type': 'image/webp' } })
      expect(put.status).toBe(200)
    }
    const reg = await post(`/api/galleries/${id}/photos`, {
      photos: [{ id: links[0].id, function: '  Wedding  day ', filename: 'IMG_1.jpg', width: 3000, height: 2000, format: 'webp', bytes: { 400: 100, 1600: 800 }, originalBytes: 4_000_000 }],
      last: true,
    })
    expect(reg.data).toEqual({ added: 1, photos: 1 })
    const page = (await post<GalleryPage>(`/api/galleries/${id}/share`)).data
    expect(page).toMatchObject({ state: 'not_started', pin: true, functions: [{ name: 'Wedding day', photos: 1 }] })
    expect(page.pinCode).toMatch(/^\d{4}$/)
    const photos = (await get<{ photos: { url: string; width: number }[] }>(`/api/galleries/${id}/photos?function=${page.functions[0].id}`)).data
    expect(photos.photos[0]).toEqual(expect.objectContaining({ url: 'blob:http://localhost/1', width: 400 }))
    const status = (await get<{ uploaded: unknown[] }>(`/api/galleries/${id}/upload`)).data
    expect(status.uploaded).toEqual([{ function: 'Wedding day', filename: 'IMG_1.jpg', bytes: 4_000_000 }])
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
