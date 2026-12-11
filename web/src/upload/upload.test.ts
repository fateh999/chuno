import { describe, expect, it, vi } from 'vitest'
import { BlockedError, matchKey, photoMatchKey, type Registration, type UploadApi, UploadQueue } from './queue'
import { ResizeError, type Resized, workerCount } from './resizer'
import { fileKind, functionName, scanFiles, type PathFile } from './scan'
import { fitLongEdge, sizeText, timeLeft } from './sizes'

const file = (path: string, size = 5_000_000) => {
  const name = path.split('/').pop()!
  const f = new File([new Uint8Array(1)], name)
  Object.defineProperty(f, 'size', { value: size })
  return { file: f, path } satisfies PathFile
}

describe('folder scan', () => {
  it('sorts files by kind', () => {
    expect(['a.JPG', 'b.jpeg', 'c.HEIC', 'd.heif', 'e.CR3', 'f.NEF', 'g.arw', 'h.dng', 'i.mp4', 'j.png', 'noext', '.jpg'].map(fileKind)).toEqual([
      'jpeg', 'jpeg', 'heic', 'heic', 'raw', 'raw', 'raw', 'raw', 'other', 'other', 'other', 'other',
    ])
  })

  it('names functions after folders', () => {
    expect(functionName('Haldi')).toBe('Haldi')
    expect(functionName('01 Haldi')).toBe('Haldi')
    expect(functionName('02. Mehendi')).toBe('Mehendi')
    expect(functionName('03_Sangeet_Night')).toBe('Sangeet Night')
    expect(functionName('4-Wedding')).toBe('Wedding')
    expect(functionName('2026 Reception')).toBe('2026 Reception')
    expect(functionName('01')).toBe('01')
    expect(functionName('  ')).toBe('Photos')
  })

  it('makes each subfolder a function and counts the folder check', () => {
    const r = scanFiles([
      file('Meher & Ishaan/03 Wedding/DSC_0010.JPG'),
      file('Meher & Ishaan/01 Haldi/DSC_0002.JPG'),
      file('Meher & Ishaan/01 Haldi/DSC_0010.JPG'),
      file('Meher & Ishaan/01 Haldi/DSC_0002.CR3'),
      file('Meher & Ishaan/02 Mehendi/phone/IMG_1.HEIC'),
      file('Meher & Ishaan/02 Mehendi/notes.pdf'),
      file('Meher & Ishaan/cover.jpg'),
      file('Meher & Ishaan/.DS_Store'),
      file('Meher & Ishaan/01 Haldi/._DSC_0002.JPG'),
    ])
    expect(r.check).toEqual({ jpeg: 4, heic: 1, raw: 1, other: 1 })
    expect(r.functions).toEqual(['Haldi', 'Mehendi', 'Wedding', 'Meher & Ishaan'])
    expect(r.photos.map((p) => `${p.function}:${p.file.name}`)).toEqual([
      'Haldi:DSC_0002.JPG',
      'Haldi:DSC_0010.JPG',
      'Mehendi:IMG_1.HEIC',
      'Wedding:DSC_0010.JPG',
      'Meher & Ishaan:cover.jpg',
    ])
  })

  it('takes a folder of loose photos, or loose files', () => {
    expect(scanFiles([file('Haldi/a.jpg')]).functions).toEqual(['Haldi'])
    expect(scanFiles([file('a.jpg')]).functions).toEqual(['Photos'])
  })
})

describe('sizes', () => {
  it('fits the long edge and never enlarges', () => {
    expect(fitLongEdge(6000, 4000, 1600)).toEqual({ width: 1600, height: 1067 })
    expect(fitLongEdge(4000, 6000, 400)).toEqual({ width: 267, height: 400 })
    expect(fitLongEdge(1200, 800, 1600)).toEqual({ width: 1200, height: 800 })
    expect(fitLongEdge(10000, 10, 400)).toEqual({ width: 400, height: 1 })
  })

  it('writes sizes and time left', () => {
    expect(sizeText(48_200_000)).toBe('48 MB')
    expect(sizeText(4_820_000)).toBe('4.8 MB')
    expect(sizeText(600_000_000)).toBe('600 MB')
    expect(sizeText(38_000_000_000)).toBe('38 GB')
    expect(sizeText(1_240_000_000)).toBe('1.2 GB')
    expect(timeLeft(10, 10, 5000)).toBe('')
    expect(timeLeft(1, 10, 5000)).toBe('Working out time left')
    expect(timeLeft(1610, 2400, 12 * 60_000)).toBe('About 6 min left')
    expect(timeLeft(90, 100, 60_000)).toBe('Less than a minute left')
    expect(timeLeft(100, 2400, 10 * 60_000)).toBe('About 4 hours left')
  })

  it('leaves a core for the page', () => {
    expect([1, 2, 4, 16].map(workerCount)).toEqual([1, 1, 3, 4])
  })
})

/** A fake API that records what the queue sent. */
function fakeApi(opts: { blockLinksAfter?: number; failPut?: (url: string) => boolean; registerTwice?: boolean } = {}) {
  const sent = { links: [] as number[], puts: [] as string[], registered: [] as Registration[], lasts: [] as boolean[], types: new Set<string>() }
  let n = 0
  const api: UploadApi = {
    async links(photos) {
      if (opts.blockLinksAfter !== undefined && sent.links.length >= opts.blockLinksAfter) throw new BlockedError('Uploads are paused.')
      sent.links.push(photos.length)
      return photos.map((p) => {
        const id = `p${n++}`
        return { id, urls: Object.fromEntries(p.sizes.map((s) => [s, `https://bucket/${id}/${s}`])) }
      })
    },
    async put(url, _blob, type) {
      await new Promise((r) => setTimeout(r, 1))
      sent.types.add(type)
      if (opts.failPut?.(url)) throw new Error('offline')
      sent.puts.push(url)
    },
    async register(photos, last) {
      sent.registered.push(...photos)
      sent.lasts.push(last)
    },
  }
  return { api, sent }
}

const resized = (sizes: number[]): Resized => ({
  id: 0,
  ok: true,
  format: 'webp',
  width: 6000,
  height: 4000,
  copies: sizes.map((size) => ({ size, blob: new Blob([new Uint8Array(size / 100)]) })),
})

const photos = (n: number, fn = 'Haldi') =>
  scanFiles(Array.from({ length: n }, (_, i) => file(`E/${fn}/DSC_${String(i).padStart(4, '0')}.JPG`))).photos

describe('upload queue', () => {
  it('resizes, uploads every copy and registers each photo once', async () => {
    const { api, sent } = fakeApi()
    const resize = vi.fn(async (_f: File, sizes: number[]) => resized(sizes))
    const changes = vi.fn()
    const q = new UploadQueue([...photos(30), ...photos(12, 'Wedding')], { sizes: [400, 1600], resize, api, batch: 10, flushMs: 5, onChange: changes })
    await q.run()
    const p = q.progress()
    expect(p).toMatchObject({ total: 42, done: 42, failed: [], finished: true, blocked: '' })
    expect(p.functions).toEqual([
      { name: 'Haldi', total: 30, done: 30, failed: 0 },
      { name: 'Wedding', total: 12, done: 12, failed: 0 },
    ])
    expect(resize).toHaveBeenCalledTimes(42)
    expect(sent.puts).toHaveLength(84)
    expect(new Set(sent.puts).size).toBe(84)
    expect(sent.types).toEqual(new Set(['image/webp']))
    expect(new Set(sent.registered.map((r) => r.id)).size).toBe(42)
    expect(sent.registered[0]).toMatchObject({ function: 'Haldi', filename: 'DSC_0000.JPG', width: 6000, height: 4000, format: 'webp', bytes: { 400: 4, 1600: 16 } })
    expect(Math.max(...sent.links)).toBeLessThanOrEqual(10)
    expect(sent.lasts.at(-1)).toBe(true)
    expect(sent.lasts.filter(Boolean)).toHaveLength(1)
    expect(p.uploadedBytes).toBe(42 * 20)
    expect(p.originalBytes).toBe(42 * 5_000_000)
    expect(changes).toHaveBeenCalled()
  })

  it('marks photos that fail and carries on', async () => {
    const { api, sent } = fakeApi({ failPut: (url) => url.startsWith('https://bucket/p1/') })
    const resize = async (f: File, sizes: number[]) => {
      if (f.name === 'DSC_0003.JPG') throw new ResizeError('unreadable')
      if (f.name === 'DSC_0004.JPG') throw new ResizeError('unsupported')
      return resized(sizes)
    }
    const q = new UploadQueue(photos(6), { sizes: [400, 1600, 3000], resize, api, batch: 25, flushMs: 5, retryMs: [1] })
    await q.run()
    const p = q.progress()
    expect(p.done).toBe(3)
    expect(p.finished).toBe(true)
    expect(p.failed.map((f) => `${f.filename} · ${f.reason}`).sort()).toEqual(['DSC_0001.JPG · connection', 'DSC_0003.JPG · unreadable', 'DSC_0004.JPG · unsupported'])
    expect(sent.registered.map((r) => r.filename).sort()).toEqual(['DSC_0000.JPG', 'DSC_0002.JPG', 'DSC_0005.JPG'])
    expect(sent.registered[0].bytes).toEqual({ 400: 4, 1600: 16, 3000: 30 })
  })

  it('skips photos already in the gallery by function, filename and size', async () => {
    const { api, sent } = fakeApi()
    const resize = vi.fn(async (_f: File, sizes: number[]) => resized(sizes))
    const folder = scanFiles([
      file('E/Haldi/DSC_0001.JPG', 100),
      file('E/Haldi/DSC_0002.JPG', 200),
      file('E/Wedding/DSC_0001.JPG', 100), // same name and size, other function
      file('E/Haldi/DSC_0003.JPG', 300),
      file('E/Haldi/more/DSC_0003.JPG', 300), // twice in the folder
    ]).photos
    const uploaded = [matchKey('Haldi', 'DSC_0001.JPG', 100), matchKey('Haldi', 'DSC_0002.JPG', 999)]
    const q = new UploadQueue(folder, { sizes: [400, 1600], resize, api, flushMs: 5, uploaded })
    expect(q.progress()).toMatchObject({ total: 5, done: 2, skipped: 2 })
    await q.run()
    expect(q.progress()).toMatchObject({ total: 5, done: 5, skipped: 2, finished: true, originalBytes: 600 })
    expect(sent.registered.map((r) => `${r.function}/${r.filename}/${r.originalBytes}`).sort()).toEqual([
      'Haldi/DSC_0002.JPG/200',
      'Haldi/DSC_0003.JPG/300',
      'Wedding/DSC_0001.JPG/100',
    ])
    expect(resize).toHaveBeenCalledTimes(3)
  })

  it('uploads nothing when every photo is already in', async () => {
    const { api, sent } = fakeApi()
    const folder = photos(3)
    const q = new UploadQueue(folder, { sizes: [400, 1600], resize: async (_f, s) => resized(s), api, uploaded: folder.map(photoMatchKey) })
    await q.run()
    expect(q.progress()).toMatchObject({ total: 3, done: 3, skipped: 3, finished: true })
    expect(sent.links).toEqual([])
    expect(sent.registered).toEqual([])
  })

  it('stops when the server blocks the upload, keeping the rest waiting', async () => {
    const { api, sent } = fakeApi({ blockLinksAfter: 2 })
    const q = new UploadQueue(photos(40), { sizes: [400, 1600], resize: async (_f, s) => resized(s), api, batch: 5, flushMs: 5 })
    await q.run()
    const p = q.progress()
    expect(p.blocked).toBe('Uploads are paused.')
    expect(p.finished).toBe(false)
    expect(p.failed).toEqual([])
    expect(p.done).toBe(sent.registered.length)
    expect(p.done).toBeGreaterThan(0)
    expect(q.items.filter((i) => i.state === 'waiting').length).toBe(40 - p.done)
  })
})
