import { afterEach, describe, expect, it } from 'vitest'
import { copyJobs, CopyError, matchPicks, missingCSV, picksToCopy, planJobs, safeName, scanSource, type DirHandle, type ExportPick, type Summary } from './copyPicks'
import { disk, ops } from './fakeFolders'

const pick = (fn: string, filename: string, originalBytes = 0, status: 'picked' | 'maybe' = 'picked'): ExportPick => ({
  function: fn,
  filename,
  status,
  originalBytes,
})

/** Scan, match, plan and copy, like the page does. */
async function run(
  source: DirHandle,
  dest: DirHandle,
  picks: ExportPick[],
  o: { keepFunctions?: boolean; raw?: boolean; signal?: AbortSignal; taken?: Set<string> } = {},
) {
  const { matches, missing } = await matchPicks(picks, await scanSource(source), { raw: !!o.raw })
  const keepFunctions = o.keepFunctions ?? true
  return copyJobs(planJobs(matches, keepFunctions, o.taken), missing, source, dest, { signal: o.signal ?? new AbortController().signal, keepFunctions })
}

async function waitUntil(ok: () => boolean) {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 1))
  expect(ok()).toBe(true)
}

// Whatever a test does: nothing is removed or moved, and nothing is written,
// made or opened for writing inside an event folder ("Shoots/Event" in every test).
afterEach(() => {
  expect(ops.filter((o) => /^(remove|move) /.test(o))).toEqual([])
  expect(ops.filter((o) => / \/Shoots\/Event(\/|$)/.test(o))).toEqual([])
})

const summary = (s: Partial<Summary>): Summary => ({ copied: 0, skipped: 0, rawCopied: 0, missing: [], failed: [], moved: 0, stopped: false, ...s })

describe('picks', () => {
  it('copies Keep photos only, like the AI instructions', () => {
    expect(picksToCopy([pick('Haldi', 'a.jpg'), pick('Haldi', 'b.jpg', 0, 'maybe')])).toEqual([pick('Haldi', 'a.jpg')])
  })
})

describe('scanSource', () => {
  it('finds functions by the uploader’s rule and skips hidden files', async () => {
    const d = disk({
      'Shoots/Event/02_Haldi/DSC 0001.jpg': 'h1',
      'Shoots/Event/02_Haldi/.DS_Store': 'x',
      'Shoots/Event/03_Wedding/Second shooter/IMG 2045.jpg': 'w',
      'Shoots/Event/03_Wedding/notes.pdf': 'pdf',
      'Shoots/Event/loose.jpg': 'l',
    })
    const s = await scanSource(d.dir('Shoots/Event'))
    expect(s.files.map((f) => [f.dirs.join('/'), f.handle.name, f.fn])).toEqual([
      ['02_Haldi', 'DSC 0001.jpg', 'Haldi'],
      ['03_Wedding/Second shooter', 'IMG 2045.jpg', 'Wedding'],
      ['03_Wedding', 'notes.pdf', 'Wedding'],
      ['', 'loose.jpg', 'Event'],
    ])
    expect([s.photos, s.functions]).toEqual([3, 3])
  })
})

describe('matching originals', () => {
  it('tells the same filename apart by function', async () => {
    const d = disk({
      'Shoots/Event/01_हल्दी/DSC 0001.jpg': 'haldi',
      'Shoots/Event/02_Wedding/DSC 0001.jpg': 'wedding',
    })
    // Shoots holds the event folder: making "Wedding/" next to it is fine.
    const s = await run(d.dir('Shoots/Event'), d.dir('Shoots'), [pick('Wedding', 'DSC 0001.jpg'), pick('हल्दी', 'DSC 0001.jpg')])
    expect(s).toEqual(summary({ copied: 2 }))
    expect(d.text('Shoots/Wedding/DSC 0001.jpg')).toBe('wedding')
    expect(d.text('Shoots/हल्दी/DSC 0001.jpg')).toBe('haldi')
  })

  it('uses the original size for two cameras in one function, and deeper folders', async () => {
    const d = disk({
      'Shoots/Event/Wedding/Cam A/DSC_0001.JPG': 'aaaa',
      'Shoots/Event/Wedding/Cam B/DSC_0001.JPG': 'bbbbbbbb',
      'Shoots/Event/Wedding/Second shooter/IMG 2045.jpg': 'img',
      'Album/': '',
    })
    const picks = [pick('Wedding', 'DSC_0001.JPG', 8), pick('Wedding', 'DSC_0001.JPG', 4), pick('Wedding', 'IMG 2045.jpg', 3)]
    const s = await run(d.dir('Shoots/Event'), d.dir('Album'), picks)
    expect(s).toEqual(summary({ copied: 3, moved: 1 }))
    // Cam A's keeps the plain name; Cam B's can't take it, so it goes into
    // its camera's folder. Names never change.
    const copied = { 'Wedding/DSC_0001.JPG': 'aaaa', 'Wedding/Cam B/DSC_0001.JPG': 'bbbbbbbb', 'Wedding/IMG 2045.jpg': 'img' }
    expect(d.dir('Album').snapshot()).toEqual(copied)
    // The same every time, whatever order the picks come in.
    ops.length = 0
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), picks.reverse())).toEqual(summary({ skipped: 3, moved: 1 }))
    expect(ops).toEqual([])
    expect(d.dir('Album').snapshot()).toEqual(copied)
  })

  it('finds a photo whose function folder was renamed, by size, but never guesses by name alone', async () => {
    const d = disk({
      'Shoots/Event/Haldi ceremony/DSC_0412.JPG': '12345',
      'Shoots/Event/Wedding/DSC_0500.JPG': 'other',
      'Album/': '',
    })
    const s = await run(d.dir('Shoots/Event'), d.dir('Album'), [
      pick('Haldi', 'DSC_0412.JPG', 5),
      pick('Haldi', 'DSC_0500.JPG', 9), // the same name in another function, another size
      pick('Reception', 'DSC_2207.JPG', 4), // renamed or deleted on disk
    ])
    expect(s.copied).toBe(1)
    expect(s.missing.map((m) => m.filename)).toEqual(['DSC_0500.JPG', 'DSC_2207.JPG'])
    expect(d.dir('Album').snapshot()).toEqual({ 'Haldi/DSC_0412.JPG': '12345' })
  })

  it('matches photos from before sizes were kept by function and name', async () => {
    const d = disk({ 'Shoots/Event/02_Haldi/a.jpg': 'a', 'Album/': '' })
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), [pick('Haldi', 'a.jpg')])).toEqual(summary({ copied: 1 }))
  })

  it('matches names whatever their Unicode form', async () => {
    const d = disk({ ['Shoots/Event/Haldi/' + 'शादी_01.jpg'.normalize('NFD')]: 's', 'Album/': '' })
    expect((await run(d.dir('Shoots/Event'), d.dir('Album'), [pick('Haldi', 'शादी_01.jpg'.normalize('NFC'))])).copied).toBe(1)
  })
})

describe('copying', () => {
  const event = {
    'Shoots/Event/01_Haldi/DSC 0001.jpg': 'haldi one',
    'Shoots/Event/01_Haldi/DSC 0001.CR3': 'raw one',
    'Shoots/Event/01_Haldi/DSC 0002.jpg': 'haldi two',
    'Shoots/Event/02_Wedding/DSC 0001.jpg': 'wedding one',
  }
  const picks = [pick('Haldi', 'DSC 0001.jpg'), pick('Haldi', 'DSC 0002.jpg'), pick('Wedding', 'DSC 0001.jpg')]

  it('copies byte for byte into function folders, and a second run skips them all', async () => {
    const d = disk({ ...event, 'Album/': '' })
    const before = d.dir('Shoots/Event').snapshot()
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), picks)).toEqual(summary({ copied: 3 }))
    const after = d.dir('Album').snapshot()
    expect(after).toEqual({ 'Haldi/DSC 0001.jpg': 'haldi one', 'Haldi/DSC 0002.jpg': 'haldi two', 'Wedding/DSC 0001.jpg': 'wedding one' })
    ops.length = 0
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), picks)).toEqual(summary({ skipped: 3 }))
    expect(ops).toEqual([])
    expect(d.dir('Album').snapshot()).toEqual(after)
    expect(d.dir('Shoots/Event').snapshot()).toEqual(before)
  })

  it('never overwrites a file that is already in the destination', async () => {
    const d = disk({ ...event, 'Album/Haldi/DSC 0001.jpg': 'the photographer’s own edit' })
    const s = await run(d.dir('Shoots/Event'), d.dir('Album'), picks)
    expect(s).toEqual(summary({ copied: 2, skipped: 1 }))
    expect(d.text('Album/Haldi/DSC 0001.jpg')).toBe('the photographer’s own edit')
    expect(ops.filter((o) => o.includes('Album/Haldi/DSC 0001.jpg'))).toEqual([])
  })

  it('puts same-named picks from two functions side by side without function folders', async () => {
    const d = disk({ ...event, 'Album/': '' })
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), picks, { keepFunctions: false })).toEqual(summary({ copied: 3, moved: 1 }))
    expect(d.dir('Album').snapshot()).toEqual({ 'DSC 0001.jpg': 'haldi one', 'DSC 0002.jpg': 'haldi two', 'Wedding/DSC 0001.jpg': 'wedding one' })
  })

  it('keeps a pick found later ("Copy missing") off another pick’s name', async () => {
    const d = disk({ 'Shoots/Event/01_Haldi/DSC 0001.jpg': 'haldi one', 'Shoots/Moved/DSC 0001.jpg': 'wedding one', 'Album/': '' })
    const taken = new Set<string>()
    const first = await run(d.dir('Shoots/Event'), d.dir('Album'), [pick('Haldi', 'DSC 0001.jpg', 9), pick('Wedding', 'DSC 0001.jpg', 11)], { keepFunctions: false, taken })
    expect(first.missing).toHaveLength(1)
    // The photographer picks the folder the Wedding photo was moved to.
    const again = await run(d.dir('Shoots/Moved'), d.dir('Album'), first.missing, { keepFunctions: false, taken })
    expect(again).toEqual(summary({ copied: 1, moved: 1 }))
    expect(d.dir('Album').snapshot()).toEqual({ 'DSC 0001.jpg': 'haldi one', 'Wedding/DSC 0001.jpg': 'wedding one' })
    // Copying from the event folder again: it is still not there, but its copy is.
    ops.length = 0
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), [pick('Haldi', 'DSC 0001.jpg', 9), pick('Wedding', 'DSC 0001.jpg', 11)], { keepFunctions: false })).toEqual(
      summary({ skipped: 2 }),
    )
    expect(ops).toEqual([])
  })

  it('copies RAW files with the same name when asked', async () => {
    const d = disk({ ...event, 'Album/': '' })
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), picks.slice(0, 1), { raw: true })).toEqual(summary({ copied: 1, rawCopied: 1 }))
    expect(d.dir('Album').snapshot()).toEqual({ 'Haldi/DSC 0001.jpg': 'haldi one', 'Haldi/DSC 0001.CR3': 'raw one' })
  })

  it('refuses the event folder, and folders inside it, before writing anything', async () => {
    const d = disk({ ...event, 'Shoots/Event/01_Haldi/picks/': '' })
    for (const [dest, code] of [
      ['Shoots/Event', 'same'],
      ['Shoots/Event/01_Haldi/picks', 'inside'],
    ] as const) {
      const e = await run(d.dir('Shoots/Event'), d.dir(dest), picks).catch((e: unknown) => e)
      expect(e).toBeInstanceOf(CopyError)
      expect((e as CopyError).code).toBe(code)
    }
    expect(ops).toEqual([])
  })

  it('refuses a function folder that would be the event folder itself', async () => {
    // Loose photos in the event folder belong to its own name, "Event", so
    // copying into "Shoots" with function folders would write into "Shoots/Event/".
    const d = disk({ 'Shoots/Event/DSC 0001.jpg': 'one' })
    const e = await run(d.dir('Shoots/Event'), d.dir('Shoots'), [pick('Event', 'DSC 0001.jpg')]).catch((e: unknown) => e)
    expect(e).toBeInstanceOf(CopyError)
    expect(ops).toEqual([])
  })

  it('aborts a file stopped mid-copy, so it is never half-written, and finishes it next time', async () => {
    const d = disk({ ...event, 'Album/': '' })
    let release = () => {}
    const big = d.file('Shoots/Event/01_Haldi/DSC 0002.jpg')!
    big.hold = new Promise((r) => (release = r))
    const stop = new AbortController()
    const copying = run(d.dir('Shoots/Event'), d.dir('Album'), picks, { signal: stop.signal })
    // Stop once the second file is part-way through.
    await waitUntil(() => ops.includes('open /Album/Haldi/DSC 0002.jpg'))
    stop.abort()
    release()
    expect(await copying).toEqual(summary({ copied: 1, stopped: true }))
    expect(ops).toContain('abort /Album/Haldi/DSC 0002.jpg')
    expect(ops).not.toContain('write /Album/Haldi/DSC 0002.jpg')
    // The browser makes the file before writing it: it is left empty, never half-written.
    expect(d.text('Album/Haldi/DSC 0002.jpg')).toBe('')
    expect(d.file('Album/Wedding/DSC 0001.jpg')).toBeUndefined()

    big.hold = null
    expect(await run(d.dir('Shoots/Event'), d.dir('Album'), picks)).toEqual(summary({ copied: 2, skipped: 1 }))
    expect(d.text('Album/Haldi/DSC 0002.jpg')).toBe('haldi two')
  })

  it('reports progress as n of N, with the not-found picks counted', async () => {
    const d = disk({ ...event, 'Album/': '' })
    const seen: string[] = []
    const { matches, missing } = await matchPicks([...picks, pick('Haldi', 'gone.jpg')], await scanSource(d.dir('Shoots/Event')), { raw: false })
    await copyJobs(planJobs(matches, true), missing, d.dir('Shoots/Event'), d.dir('Album'), {
      signal: new AbortController().signal,
      onProgress: (p) => seen.push(`${p.done}/${p.total} ${p.bytesDone}/${p.bytesTotal}`),
    })
    expect(seen).toEqual(['0/4 0/29', '1/4 9/29', '2/4 18/29', '3/4 29/29', '4/4 29/29'])
  })
})

describe('names and lists', () => {
  it('makes folder names the computer accepts', () => {
    expect(['Haldi', 'Haldi / Mehendi', ' x. ', '..', 'a:b'].map(safeName)).toEqual(['Haldi', 'Haldi - Mehendi', 'x', 'Photos', 'a-b'])
  })

  it('downloads the not-found list as a CSV', () => {
    expect(missingCSV([pick('Haldi', 'DSC_0412.JPG'), pick('Reception', 'a, "b".jpg')])).toBe('﻿function,filename\r\nHaldi,DSC_0412.JPG\r\nReception,"a, ""b"".jpg"\r\n')
  })
})
