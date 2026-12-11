import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildZip, canDownload, downloadAllLabel, pickZipFile, sizeLabel, zipName, type DownloadFile } from './downloads'

/** The names and sizes in a zip's central directory. */
async function zipEntries(blob: Blob) {
  const b = new DataView(await blob.arrayBuffer())
  const out: { name: string; size: number; version: number }[] = []
  for (let i = 0; i + 46 <= b.byteLength; i++) {
    if (b.getUint32(i, true) !== 0x02014b50) continue
    const nameLen = b.getUint16(i + 28, true)
    const name = new TextDecoder().decode(new Uint8Array(b.buffer, i + 46, nameLen))
    out.push({ name, size: b.getUint32(i + 24, true), version: b.getUint16(i + 6, true) })
    i += 45 + nameLen
  }
  return out
}

const file = (name: string, fn: string, bytes: number): DownloadFile => ({ id: name, name, function: fn, url: `https://bucket/${fn}/${name}`, bytes })

afterEach(() => vi.unstubAllGlobals())

describe('downloads', () => {
  it('labels the button and names the zip', () => {
    expect(downloadAllLabel({ downloads: 'picks', picks: 300 })).toBe('Download my 300 photos')
    expect(downloadAllLabel({ downloads: 'picks', picks: 1 })).toBe('Download my 1 photo')
    expect(downloadAllLabel({ downloads: 'all', picks: 3 })).toBe('Download all photos')
    expect(zipName('Riya & Kabir')).toBe('Riya & Kabir - photos.zip')
    expect(zipName('A/B: "x"')).toBe('A-B- -x- - photos.zip')
    expect(zipName('  ')).toBe('Photos - photos.zip')
    expect(sizeLabel(820_400_000)).toBe('820 MB')
    expect(sizeLabel(2_340_000_000)).toBe('2.3 GB')
    expect(sizeLabel(388_832)).toBe('0.4 MB')
    expect(sizeLabel(1000)).toBe('0.1 MB')
  })

  it('lets only picked photos download from full screen with picks-only downloads', () => {
    expect(canDownload({ downloads: 'picks' }, 'picked')).toBe(true)
    expect(canDownload({ downloads: 'picks' }, 'maybe')).toBe(false)
    expect(canDownload({ downloads: 'all' }, 'skipped')).toBe(true)
    expect(canDownload({}, 'picked')).toBe(false)
  })

  it('zips every file in a folder per function, counting progress', async () => {
    const body: Record<string, string> = {}
    const files = [file('DSC 0001.webp', 'हल्दी', 5), file('DSC 0001.webp', 'Wedding', 3), file('शादी_01.jpg', 'Wedding', 4)]
    files.forEach((f, i) => (body[f.url] = 'abcdef'.slice(0, f.bytes).padEnd(f.bytes, String(i))))
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        // The first try at the second file fails, as on a bad connection.
        if (url === files[1].url && calls++ === 0) throw new TypeError('network')
        return new Response(body[url])
      }),
    )
    const progress: number[] = []
    const blob = await buildZip(files, { kind: 'memory' }, (done, total) => {
      expect(total).toBe(12)
      progress.push(done)
    })
    expect(progress.at(-1)).toBe(12)
    const entries = await zipEntries(blob!)
    expect(entries.map((e) => `${e.name}:${e.size}`)).toEqual(['हल्दी/DSC 0001.webp:5', 'Wedding/DSC 0001.webp:3', 'Wedding/शादी_01.jpg:4'])
    // Known sizes: plain ZIP 2.0 entries that every computer opens.
    expect(entries.every((e) => e.version === 20)).toBe(true)
  })

  it('stops when a photo is not the size the server said', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('abc')))
    await expect(buildZip([file('a.webp', 'Haldi', 5)], { kind: 'memory' }, () => {})).rejects.toThrow()
  })

  it('writes straight to a picked file where the browser can', async () => {
    const chunks: Uint8Array[] = []
    const writable = new WritableStream<Uint8Array>({ write: (c) => void chunks.push(c) })
    const showSaveFilePicker = vi.fn(async () => ({ createWritable: async () => writable }))
    const target = await pickZipFile('x.zip', { showSaveFilePicker } as unknown as Window)
    expect(showSaveFilePicker).toHaveBeenCalledWith(expect.objectContaining({ suggestedName: 'x.zip' }))
    expect(target.kind).toBe('file')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('abc')))
    expect(await buildZip([file('a.webp', 'Haldi', 3)], target, () => {})).toBeNull()
    expect((await zipEntries(new Blob(chunks as BlobPart[]))).map((e) => e.name)).toEqual(['Haldi/a.webp'])
    expect((await pickZipFile('x.zip', {} as Window)).kind).toBe('memory')
  })
})
