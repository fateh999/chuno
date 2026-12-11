import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { matchKey, type UploadApi, UploadQueue } from './queue'
import type { Resized } from './resizer'
import { idbStore, savedIds, snapshot } from './saved'
import { scanFiles } from './scan'

const folder = () =>
  scanFiles(
    ['DSC_0001.JPG', 'DSC_0002.JPG', 'DSC_0003.JPG'].map((name, i) => {
      const file = new File([new Uint8Array(1)], name)
      Object.defineProperty(file, 'size', { value: 100 + i })
      return { file, path: `Meher & Ishaan/Haldi/${name}` }
    }),
  ).photos

const resized = (sizes: number[]): Resized => ({ id: 0, ok: true, format: 'webp', width: 60, height: 40, copies: sizes.map((size) => ({ size, blob: new Blob(['x']) })) })

describe('saved uploads', () => {
  it('keeps an upload per gallery in IndexedDB', async () => {
    const store = idbStore(new IDBFactory())
    expect(await store.load('g1')).toBeUndefined()
    const up = { galleryId: 'g1', folder: 'Meher & Ishaan', total: 3, done: 1, savedAt: 1, photos: [{ key: 'k', state: 'todo' as const, id: 'p1' }] }
    await store.save(up)
    await store.save({ ...up, galleryId: 'g2' })
    expect(await store.load('g1')).toEqual(up)
    await store.clear('g1')
    expect(await store.load('g1')).toBeUndefined()
    expect(await store.load('g2')).toMatchObject({ galleryId: 'g2' })
  })

  it('keeps nothing, quietly, without IndexedDB', async () => {
    const store = idbStore(undefined)
    await store.save({ galleryId: 'g1', folder: 'x', total: 0, done: 0, savedAt: 0, photos: [] })
    expect(await store.load('g1')).toBeUndefined()
  })

  it('saves where the queue stands and gives the ids back to the next one', async () => {
    const photos = folder()
    let n = 0
    const linked: (string | undefined)[] = []
    const api: UploadApi = {
      links: async (ps) => ps.map((p) => (linked.push(p.id), { id: p.id ?? `p${n++}`, urls: { 400: 'u', 1600: 'u' } })),
      put: async () => {},
      register: async () => {},
    }
    const first = new UploadQueue(photos, { sizes: [400, 1600], resize: async (_f, s) => resized(s), api, uploaded: [matchKey('Haldi', 'DSC_0001.JPG', 100)] })
    // The tab closed with DSC_0002 linked but not uploaded.
    Object.assign(first.items[1], { state: 'uploading', id: 'p-cut' })
    Object.assign(first.items[2], { state: 'failed', reason: 'connection' })
    const saved = snapshot('g1', 'Meher & Ishaan', first)
    expect(saved).toMatchObject({ galleryId: 'g1', folder: 'Meher & Ishaan', total: 3, done: 1 })
    expect(saved.photos.map((p) => p.state)).toEqual(['done', 'todo', 'failed'])
    expect(savedIds(saved)).toEqual(new Map([[matchKey('Haldi', 'DSC_0002.JPG', 101), 'p-cut']]))

    const next = new UploadQueue(folder(), { sizes: [400, 1600], resize: async (_f, s) => resized(s), api, flushMs: 1, uploaded: [matchKey('Haldi', 'DSC_0001.JPG', 100)], ids: savedIds(saved) })
    await next.run()
    expect(next.progress()).toMatchObject({ done: 3, skipped: 1, finished: true })
    expect(linked.sort()).toEqual(['p-cut', undefined])
  })
})
