import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { idbPickQueue } from './pickQueue'

describe('pick queue', () => {
  it('keeps one change per photo and link, and removes only what was sent', async () => {
    const q = idbPickQueue(new IDBFactory())
    await q.put('link1', { photoId: 'a', status: 'picked', at: '2026-12-11T10:00:00.000Z', before: 'unseen' })
    await q.put('link1', { photoId: 'b', status: 'skipped', at: '2026-12-11T10:00:01.000Z', before: 'unseen' })
    await q.put('link2', { photoId: 'a', status: 'maybe', at: '2026-12-11T10:00:02.000Z', before: 'unseen' })
    // A newer change to a replaces the older one.
    await q.put('link1', { photoId: 'a', status: 'unseen', at: '2026-12-11T10:00:03.000Z', before: 'unseen' })
    expect((await q.load('link1')).map((c) => `${c.photoId}:${c.status}`)).toEqual(['b:skipped', 'a:unseen'])

    // Sent: b, and an older change to a. The newer change to a stays.
    await q.remove('link1', [
      { photoId: 'b', status: 'skipped', at: '2026-12-11T10:00:01.000Z' },
      { photoId: 'a', status: 'picked', at: '2026-12-11T10:00:00.000Z' },
    ])
    expect((await q.load('link1')).map((c) => c.photoId)).toEqual(['a'])
    expect(await q.load('link2')).toHaveLength(1)
  })

  it('keeps nothing without IndexedDB, without failing', async () => {
    const q = idbPickQueue(undefined)
    await q.put('link1', { photoId: 'a', status: 'picked', at: 'x', before: 'unseen' })
    expect(await q.load('link1')).toEqual([])
  })
})
