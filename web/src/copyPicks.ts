// "Copy picks to a folder" (Chrome and Edge on a computer): the browser
// copies the picked originals from the photographer's event folder into a
// folder they choose. Nothing is uploaded. Copy only: nothing in either
// folder is ever moved, renamed, deleted or overwritten, and nothing is
// written into the event folder.

import { fileKind, functionName, isHidden } from './upload/scan'

// Only the parts of the File System Access API used here, so tests can pass
// a fake. Real handles from showDirectoryPicker fit these shapes.
export interface FileLike {
  readonly size: number
  stream(): ReadableStream<Uint8Array>
}
export interface FileHandle {
  readonly kind: 'file'
  readonly name: string
  getFile(): Promise<FileLike>
  createWritable(): Promise<WritableStream<Uint8Array>>
}
export interface DirHandle {
  readonly kind: 'directory'
  readonly name: string
  values(): AsyncIterable<FileHandle | DirHandle>
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>
  isSameEntry(other: FileHandle | DirHandle): Promise<boolean>
  resolve(other: FileHandle | DirHandle): Promise<string[] | null>
}

interface PickerOptions {
  id: string
  mode: 'read' | 'readwrite'
  startIn?: DirHandle
}
type Picker = (options: PickerOptions) => Promise<DirHandle>

const picker = (): Picker | undefined => (typeof window === 'undefined' ? undefined : (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker)

/** Chrome and Edge on a computer can write to a folder; Safari, Firefox and phones can't. */
export const canCopyToFolder = () => typeof picker() === 'function'

/** Asks for a folder; null when the photographer closes the picker. */
export async function chooseFolder(options: PickerOptions): Promise<DirHandle | null> {
  try {
    return await picker()!(options)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') return null
    throw e
  }
}

/** One row of GET /api/galleries/{id}/export.json: the CSV's row, with the original's size (0 when unknown). */
export interface ExportPick {
  function: string
  filename: string
  status: 'picked' | 'maybe'
  originalBytes: number
}

/** Like the CSV's AI instructions, only "picked" photos are copied: Maybe isn't a pick. */
export const picksToCopy = (rows: ExportPick[]) => rows.filter((r) => r.status === 'picked')

/** A file in the event folder. */
export interface SourceFile {
  handle: FileHandle
  /** Folders between the event folder and the file. */
  dirs: string[]
  /** Its function, by the uploader's rule (upload/scan.ts): the top subfolder, or the event folder for loose files. */
  fn: string
}

export interface SourceScan {
  root: DirHandle
  files: SourceFile[]
  /** JPEG and HEIC files, and how many functions they make, for "4 functions · 2,400 photos found". */
  photos: number
  functions: number
}

/** Every file in the event folder, read only. */
export async function scanSource(root: DirHandle): Promise<SourceScan> {
  const files: SourceFile[] = []
  async function walk(dir: DirHandle, dirs: string[]) {
    for await (const h of dir.values()) {
      if (isHidden(h.name)) continue
      if (h.kind === 'directory') await walk(h, [...dirs, h.name])
      else files.push({ handle: h, dirs, fn: functionName(dirs[0] ?? root.name) })
    }
  }
  await walk(root, [])
  const photos = files.filter((f) => ['jpeg', 'heic'].includes(fileKind(f.handle.name)))
  return { root, files, photos: photos.length, functions: new Set(photos.map((f) => f.fn)).size }
}

const nfc = (s: string) => s.normalize('NFC')
const natural = new Intl.Collator('en', { numeric: true })
const stem = (name: string) => nfc(name.replace(/\.[^.]*$/, '')).toLowerCase()
const dirKey = (dirs: string[]) => dirs.map(nfc).join('/')

export interface Match {
  pick: ExportPick
  file: SourceFile
  src: FileLike
  /** RAW files next to it with the same name, when asked for. */
  raws: { file: SourceFile; src: FileLike }[]
}

/**
 * Finds each pick's original. A photo is its function and filename (and
 * original size), as the uploader saw them: the filename must match exactly,
 * and the file must be in its function's folder ("02_Haldi" for Haldi), or in
 * a folder of that name deeper down. The size picks between same-named
 * files (two cameras in one function) and finds a photo whose function
 * folder was renamed, when only one file anywhere has that name and size.
 * Each file is used once. Renamed files can't be found: they're missing.
 */
export async function matchPicks(picks: ExportPick[], scan: SourceScan, opts: { raw: boolean }): Promise<{ matches: Match[]; missing: ExportPick[] }> {
  const wanted = new Set(picks.map((p) => nfc(p.filename)))
  const byName = new Map<string, SourceFile[]>()
  for (const f of scan.files) {
    const k = nfc(f.handle.name)
    if (wanted.has(k)) byName.set(k, [...(byName.get(k) ?? []), f])
  }
  const files = new Map<SourceFile, FileLike>()
  for (const list of byName.values()) for (const f of list) files.set(f, await f.handle.getFile())

  const used = new Set<SourceFile>()
  const found = new Map<ExportPick, SourceFile>()
  const inFunction = (f: SourceFile, fn: string) => nfc(f.fn) === fn
  const underFunction = (f: SourceFile, fn: string) => [scan.root.name, ...f.dirs].some((d) => nfc(functionName(d)) === fn)
  const sized = (p: ExportPick) => (f: SourceFile) => p.originalBytes > 0 && files.get(f)!.size === p.originalBytes
  // Strongest first, over every pick, so a weak guess never takes a file
  // another pick matches exactly.
  const levels: ((p: ExportPick, f: SourceFile) => boolean)[] = [
    (p, f) => inFunction(f, nfc(p.function)) && sized(p)(f),
    (p, f) => underFunction(f, nfc(p.function)) && sized(p)(f),
    (p, f) => inFunction(f, nfc(p.function)),
    (p, f) => underFunction(f, nfc(p.function)),
  ]
  for (const level of levels) {
    for (const p of picks) {
      if (found.has(p)) continue
      const f = (byName.get(nfc(p.filename)) ?? []).find((f) => !used.has(f) && level(p, f))
      if (f) {
        found.set(p, f)
        used.add(f)
      }
    }
  }
  // A renamed function folder: the only unused file anywhere with the name and size.
  for (const p of picks) {
    if (found.has(p)) continue
    const all = (byName.get(nfc(p.filename)) ?? []).filter((f) => !used.has(f) && sized(p)(f))
    if (all.length === 1) {
      found.set(p, all[0])
      used.add(all[0])
    }
  }

  const byDir = new Map<string, SourceFile[]>()
  if (opts.raw) {
    for (const f of scan.files) {
      if (fileKind(f.handle.name) !== 'raw') continue
      byDir.set(dirKey(f.dirs), [...(byDir.get(dirKey(f.dirs)) ?? []), f])
    }
  }
  const matches: Match[] = []
  const missing: ExportPick[] = []
  for (const p of picks) {
    const f = found.get(p)
    if (!f) {
      missing.push(p)
      continue
    }
    const raws = []
    for (const r of byDir.get(dirKey(f.dirs)) ?? []) {
      if (stem(r.handle.name) !== stem(f.handle.name) || used.has(r)) continue
      raws.push({ file: r, src: await r.handle.getFile() })
      used.add(r)
    }
    matches.push({ pick: p, file: f, src: files.get(f)!, raws })
  }
  return { matches, missing }
}

/** A folder or file name the photographer's computer accepts. */
export function safeName(name: string): string {
  const s = [...name]
    .map((c) => ('/\\:*?"<>|'.includes(c) || c < ' ' ? '-' : c))
    .join('')
    .trim()
    .replace(/[. ]+$/, '')
  return s && s !== '.' && s !== '..' ? s : 'Photos'
}

/** One file to copy, and where it goes in the destination. */
export interface Job {
  pick: ExportPick
  src: FileLike
  /** Folders inside the destination. */
  dirs: string[]
  name: string
  /** A RAW file copied with its pick. */
  raw: boolean
  /** Put in a subfolder because another pick has the same name. */
  moved: boolean
}

/**
 * Where each file goes: "<function>/<filename>" with function folders kept,
 * like the AI instructions, or "<filename>" without. Names never change. When
 * two picks would land on the same name (two cameras, or one name in two
 * functions without function folders), the later one goes into a subfolder
 * named after where it was: its function, then the folders inside it.
 * `taken` carries the names planned by an earlier run into the same folder
 * ("Copy missing"), so a pick found later can't take another pick's name.
 */
export function planJobs(matches: Match[], keepFunctions: boolean, taken = new Set<string>()): Job[] {
  const key = (dirs: string[], name: string) => nfc([...dirs, name].join('/')).toLowerCase()
  // Picks that want the same name go together, in the same order every
  // time (the CSV doesn't order them): by function, then by where the file
  // is. So a second run gives each file the name it got the first time.
  const clash = (m: Match) => key(keepFunctions ? [safeName(m.pick.function)] : [], m.file.handle.name)
  const first = new Map<string, number>()
  const fnAt = new Map<string, number>()
  matches.forEach((m, i) => {
    if (!first.has(clash(m))) first.set(clash(m), i)
    if (!fnAt.has(m.pick.function)) fnAt.set(m.pick.function, i)
  })
  const ordered = matches
    .map((m, i) => ({ m, i }))
    .sort(
      (a, b) =>
        first.get(clash(a.m))! - first.get(clash(b.m))! ||
        fnAt.get(a.m.pick.function)! - fnAt.get(b.m.pick.function)! ||
        a.m.file.dirs.length - b.m.file.dirs.length ||
        natural.compare(a.m.file.dirs.join('/'), b.m.file.dirs.join('/')) ||
        a.i - b.i,
    )
    .map((x) => x.m)
  const jobs: Job[] = []
  for (const m of ordered) {
    const fn = safeName(m.pick.function)
    const inner = m.file.dirs.slice(1).map(safeName)
    const options = [keepFunctions ? [fn] : [], [fn], [fn, ...inner], [fn, ...m.file.dirs.map(safeName)]]
    const name = m.file.handle.name
    const dirs = options.find((d) => !taken.has(key(d, name))) ?? options[options.length - 1]
    const moved = dirs !== options[0]
    taken.add(key(dirs, name))
    jobs.push({ pick: m.pick, src: m.src, dirs, name, raw: false, moved })
    for (const r of m.raws) {
      taken.add(key(dirs, r.file.handle.name))
      jobs.push({ pick: m.pick, src: r.src, dirs, name: r.file.handle.name, raw: true, moved })
    }
  }
  return jobs
}

export type CopyErrorCode = 'same' | 'inside'

/** The destination is the event folder, or inside it. */
export class CopyError extends Error {
  code: CopyErrorCode
  constructor(code: CopyErrorCode) {
    super(code === 'same' ? 'That is the event folder. Choose another folder for the copies.' : 'That folder is inside the event folder. Choose a folder outside it, so your originals stay as they are.')
    this.code = code
  }
}

/** Throws a CopyError when writing into dir would write into the event folder. */
export async function checkOutside(source: DirHandle, dir: DirHandle): Promise<void> {
  if (await source.isSameEntry(dir)) throw new CopyError('same')
  if ((await source.resolve(dir)) !== null) throw new CopyError('inside')
}

/** Whether a folder has anything in it. */
export async function isEmpty(dir: DirHandle): Promise<boolean> {
  for await (const h of dir.values()) if (!isHidden(h.name)) return false
  return true
}

const errName = (e: unknown) => (e instanceof DOMException || e instanceof Error ? e.name : '')

export interface Progress {
  /** Picks done (copied, already there or failed) of all picks, missing ones included. */
  done: number
  total: number
  bytesDone: number
  bytesTotal: number
  /** The last few copied, newest last. */
  recent: { function: string; filename: string }[]
}

export interface Summary {
  copied: number
  /** Already in the destination: left as they are. */
  skipped: number
  rawCopied: number
  missing: ExportPick[]
  failed: { pick: ExportPick; name: string; error: string }[]
  /** In a subfolder because another pick has the same name. */
  moved: number
  stopped: boolean
}

/**
 * Copies one file: streamed, never read into memory. A file already in the
 * destination is left alone, unless it is empty and the original isn't
 * (what a stopped copy leaves: the browser makes the file before writing
 * it). A stopped or failed write is aborted, so no half-written file is kept.
 */
async function copyOne(job: Job, dir: DirHandle, signal: AbortSignal): Promise<'copied' | 'skipped'> {
  let existing: FileHandle | null = null
  try {
    existing = await dir.getFileHandle(job.name)
  } catch (e) {
    if (errName(e) !== 'NotFoundError') throw e
  }
  if (existing && ((await existing.getFile()).size > 0 || job.src.size === 0)) return 'skipped'
  const handle = existing ?? (await dir.getFileHandle(job.name, { create: true }))
  const out = await handle.createWritable()
  try {
    await job.src.stream().pipeTo(out, { signal })
  } catch (e) {
    await out.abort(e).catch(() => {})
    throw e
  }
  return 'copied'
}

/**
 * Whether a pick not found in the event folder was copied before ("Copy
 * missing" from another folder): its name and original size are already in
 * the destination. Looks only; makes nothing.
 */
async function copiedBefore(dest: DirHandle, p: ExportPick, keepFunctions: boolean): Promise<boolean> {
  if (!p.originalBytes) return false
  // Where planJobs puts it: "<function>/" or the top, or "<function>/" when the top name was taken.
  for (const inFunction of keepFunctions ? [true] : [false, true]) {
    try {
      const dir = inFunction ? await dest.getDirectoryHandle(safeName(p.function)) : dest
      if ((await (await dir.getFileHandle(p.filename)).getFile()).size === p.originalBytes) return true
    } catch {
      // Not there.
    }
  }
  return false
}

/**
 * Copies the jobs into dest, in order. Stops between files, or mid-file, when
 * signal aborts. Missing picks are reported, never guessed.
 */
export async function copyJobs(
  jobs: Job[],
  missing: ExportPick[],
  source: DirHandle,
  dest: DirHandle,
  opts: { signal: AbortSignal; onProgress?: (p: Progress) => void; keepFunctions?: boolean },
): Promise<Summary> {
  await checkOutside(source, dest)
  const summary: Summary = { copied: 0, skipped: 0, rawCopied: 0, missing: [], failed: [], moved: 0, stopped: false }
  for (const p of missing) {
    if (await copiedBefore(dest, p, opts.keepFunctions ?? true)) summary.skipped++
    else summary.missing.push(p)
  }
  const picks = new Set(jobs.map((j) => j.pick))
  const progress: Progress = { done: 0, total: picks.size + missing.length, bytesDone: 0, bytesTotal: jobs.reduce((s, j) => s + j.src.size, 0), recent: [] }
  const dirs = new Map<string, DirHandle>([['', dest]])
  /** The destination's subfolder, made if needed, after checking it isn't (in) the event folder. */
  async function folder(path: string[]): Promise<DirHandle> {
    let dir = dest
    for (let i = 0; i < path.length; i++) {
      const k = path.slice(0, i + 1).join('/')
      let next = dirs.get(k)
      if (!next) {
        try {
          next = await dir.getDirectoryHandle(path[i])
          await checkOutside(source, next)
        } catch (e) {
          if (errName(e) !== 'NotFoundError') throw e
          next = await dir.getDirectoryHandle(path[i], { create: true })
        }
        dirs.set(k, next)
      }
      dir = next
    }
    return dir
  }
  const failedPicks = new Set<ExportPick>()
  opts.onProgress?.({ ...progress })
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]
    if (opts.signal.aborted) break
    // A pick that couldn't be copied: its RAW files aren't either.
    if (!failedPicks.has(job.pick)) {
      try {
        const result = await copyOne(job, await folder(job.dirs), opts.signal)
        if (result === 'skipped') summary.skipped += job.raw ? 0 : 1
        else if (job.raw) summary.rawCopied++
        else summary.copied++
        if (!job.raw && job.moved) summary.moved++
        if (!job.raw && result === 'copied') progress.recent = [...progress.recent, { function: job.pick.function, filename: job.name }].slice(-3)
      } catch (e) {
        if (e instanceof CopyError) throw e
        if (opts.signal.aborted) break
        if (errName(e) === 'NotFoundError') summary.missing.push(job.pick)
        else summary.failed.push({ pick: job.pick, name: job.name, error: e instanceof Error ? e.message : String(e) })
        if (!job.raw) failedPicks.add(job.pick)
      }
    }
    progress.bytesDone += job.src.size
    // A pick is done once its RAW files are too.
    if (jobs[i + 1]?.pick !== job.pick) progress.done++
    opts.onProgress?.({ ...progress })
  }
  summary.stopped = opts.signal.aborted
  if (!summary.stopped) opts.onProgress?.({ ...progress, done: progress.total })
  return summary
}

/** The not-found picks as a CSV, for "Download list". */
export function missingCSV(missing: ExportPick[]): string {
  const q = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  return '﻿' + ['function,filename', ...missing.map((m) => `${q(m.function)},${q(m.filename)}`)].join('\r\n') + '\r\n'
}
