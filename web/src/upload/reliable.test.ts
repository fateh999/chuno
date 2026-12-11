// Pause, resume, retry and expired links (#12).
import { describe, expect, it, vi } from 'vitest'
import { uploadApi } from './api'
import { photoMatchKey, type Registration, RequestError, type UploadApi, UploadQueue } from './queue'
import type { Resized } from './resizer'
import { scanFiles } from './scan'

const photos = (n: number, fn = 'Haldi') =>
  scanFiles(
    Array.from({ length: n }, (_, i) => {
      const file = new File([new Uint8Array(1)], `DSC_${String(i).padStart(4, '0')}.JPG`)
      Object.defineProperty(file, 'size', { value: 1000 + i })
      return { file, path: `E/${fn}/${file.name}` }
    }),
  ).photos

const resized = (sizes: number[]): Resized => ({
  id: 0,
  ok: true,
  format: 'webp',
  width: 6000,
  height: 4000,
  copies: sizes.map((size) => ({ size, blob: new Blob([new Uint8Array(size / 100)]) })),
})

/** A fake bucket and API whose connection can be cut, and whose links can be refused. */
function flakyApi(onLinks?: () => void, onPut?: (n: number) => void) {
  const net = { offline: false, failNextPuts: 0, refuseNext: 0 }
  const sent = { linkIds: [] as (string | undefined)[], puts: [] as string[], registered: [] as Registration[] }
  let n = 0
  const api: UploadApi = {
    async links(photos) {
      if (net.offline) throw new RequestError(0)
      onLinks?.()
      return photos.map((p) => {
        sent.linkIds.push(p.id)
        const id = p.id ?? `p${n++}`
        return { id, urls: Object.fromEntries(p.sizes.map((s) => [s, `https://bucket/${id}/${s}?v=${n++}`])) }
      })
    },
    async put(url) {
      await new Promise((r) => setTimeout(r, 1))
      if (net.offline) throw new RequestError(0)
      if (net.failNextPuts > 0) {
        net.failNextPuts--
        throw new RequestError(503)
      }
      if (net.refuseNext > 0) {
        net.refuseNext--
        throw new RequestError(403)
      }
      sent.puts.push(url.split('?')[0])
      onPut?.(sent.puts.length)
    },
    async register(photos) {
      if (net.offline) throw new RequestError(0)
      sent.registered.push(...photos)
    },
  }
  return { api, net, sent }
}

const quick = { sizes: [400, 1600], resize: async (_f: File, s: number[]) => resized(s), batch: 5, flushMs: 5, retryMs: [1, 1] }

describe('pause, resume and retry', () => {
  it('pauses, lets what is under way finish, and resumes', async () => {
    let q: UploadQueue | undefined
    const { api, sent } = flakyApi(undefined, (n) => n === 10 && q!.pause())
    q = new UploadQueue(photos(30), { ...quick, api })
    await q.run()
    const p = q.progress()
    expect(p).toMatchObject({ paused: true, finished: false })
    expect(p.done).toBeLessThan(30)
    // Nothing moves while paused.
    const puts = sent.puts.length
    await new Promise((r) => setTimeout(r, 20))
    expect(sent.puts.length).toBe(puts)
    await q.resume()
    expect(q.progress()).toMatchObject({ done: 30, finished: true, paused: false })
    expect(sent.registered).toHaveLength(30)
    expect(new Set(sent.registered.map((r) => r.id)).size).toBe(30)
    expect(new Set(sent.puts).size).toBe(sent.puts.length)
  })

  it('tries a failed PUT again after a wait before giving up', async () => {
    const { api, net, sent } = flakyApi()
    net.failNextPuts = 2
    const q = new UploadQueue(photos(3), { ...quick, api, parallel: 1 })
    await q.run()
    expect(q.progress()).toMatchObject({ done: 3, failed: [] })
    expect(sent.puts).toHaveLength(6)
  })

  it('fails photos as connection lost when offline; Retry failed finishes them with the same ids', async () => {
    const { api, net, sent } = flakyApi(undefined, (n) => {
      if (n === 6) net.offline = true
    })
    const q = new UploadQueue(photos(12), { ...quick, api })
    await q.run()
    const p = q.progress()
    expect(p.failed.length).toBeGreaterThan(0)
    expect(p.failed.every((f) => f.reason === 'connection')).toBe(true)
    expect(p.done + p.failed.length).toBe(12)
    const linked = q.items.filter((i) => i.state === 'failed' && i.id).map((i) => i.id)
    net.offline = false
    expect(q.retry()).toBe(p.failed.length)
    await q.resume()
    expect(q.progress()).toMatchObject({ done: 12, failed: [], finished: true })
    // Photos that had links get them again for the same id: nothing is left behind in the bucket.
    for (const id of linked) expect(sent.linkIds).toContain(id)
    expect(sent.registered).toHaveLength(12)
    expect(new Set(sent.registered.map((r) => r.id)).size).toBe(12)
  })

  it('fails everything left at once when the connection is down', async () => {
    const { api, net } = flakyApi()
    net.offline = true
    const links = vi.spyOn(api, 'links')
    const q = new UploadQueue(photos(30), { ...quick, api })
    await q.run()
    expect(q.progress().failed).toHaveLength(30)
    // One batch tried three times, not every batch in turn.
    expect(links).toHaveBeenCalledTimes(3)
  })

  it('counts failed photos the server already has as done on retry', async () => {
    const { api, net } = flakyApi()
    net.offline = true
    const folder = photos(2)
    const q = new UploadQueue(folder, { ...quick, api })
    await q.run()
    expect(q.progress().failed).toHaveLength(2)
    expect(q.retry([photoMatchKey(folder[0])])).toBe(1)
    expect(q.progress()).toMatchObject({ done: 1, skipped: 1 })
  })

  it('asks for new links with the same id after a long pause', async () => {
    let q: UploadQueue | undefined
    // Pause as the first links come back, so they go stale before any PUT.
    let first = true
    const { api, sent } = flakyApi(() => {
      if (first) q!.pause()
      first = false
    })
    q = new UploadQueue(photos(3), { ...quick, api, linkMs: 30 })
    await q.run()
    const ids = q.items.map((i) => i.id).filter(Boolean)
    expect(ids.length).toBeGreaterThan(0)
    expect(sent.puts).toEqual([])
    await new Promise((r) => setTimeout(r, 40))
    await q.resume()
    expect(q.progress()).toMatchObject({ done: 3, failed: [] })
    // Each photo got links once without an id, and the ones that went stale again with theirs.
    expect(sent.linkIds.filter((x) => x === undefined)).toHaveLength(3)
    const again = sent.linkIds.filter(Boolean)
    expect(again.length).toBeGreaterThan(0)
    expect(new Set(again).size).toBe(again.length)
    for (const id of again) expect(ids).toContain(id)
    for (const id of ids) expect(again).toContain(id)
    expect(sent.registered.map((r) => r.id).sort()).toEqual(q.items.map((i) => i.id).sort())
  })

  it('asks for new links once when the bucket refuses them', async () => {
    const { api, net, sent } = flakyApi()
    net.refuseNext = 1
    const q = new UploadQueue(photos(1), { ...quick, api, parallel: 1 })
    await q.run()
    expect(q.progress()).toMatchObject({ done: 1, failed: [] })
    const id = q.items[0].id
    expect(sent.linkIds).toEqual([undefined, id])
    // Refused again with the new links: that is a real failure.
    const { api: api2, net: net2 } = flakyApi()
    net2.refuseNext = 2
    const q2 = new UploadQueue(photos(1), { ...quick, api: api2, parallel: 1 })
    await q2.run()
    expect(q2.progress().failed).toEqual([{ filename: 'DSC_0000.JPG', reason: 'connection' }])
  })
})

describe('upload API errors', () => {
  it('says whether a PUT got no answer or a refusal', async () => {
    const offline = uploadApi('g1', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))
    await expect(offline.put('https://bucket/x', new Blob(['x']), 'image/webp')).rejects.toMatchObject({ status: 0 })
    const stalled = uploadApi('g1', (_url, init) => new Promise((_ok, fail) => init!.signal!.addEventListener('abort', () => fail(new DOMException('timeout')))), 5)
    await expect(stalled.put('https://bucket/x', new Blob(['x']), 'image/webp')).rejects.toMatchObject({ status: 0 })
    const refused = uploadApi('g1', vi.fn(async () => new Response('', { status: 403 })))
    await expect(refused.put('https://bucket/x', new Blob(['x']), 'image/webp')).rejects.toMatchObject({ status: 403 })
  })
})
