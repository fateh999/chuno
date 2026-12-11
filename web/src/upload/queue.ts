// The upload queue. Each photo goes through:
//
//   waiting → resizing → ready → linked → uploading → uploaded → done
//
// resized in a worker, given signed PUT links in a batch, its copies PUT
// straight to the bucket a few at a time, then registered with the API in a
// batch. Any step can end in failed. Photo bytes never go to our server.
//
// Pause, resume and retry (#12) build on this: every photo's state is here,
// a photo's id comes with its links (so registering it again is harmless),
// and a blocked queue leaves the photos it didn't reach as waiting.
import type { ScannedPhoto } from './scan'
import type { ResizeFn, Resized } from './resizer'
import { ResizeError } from './resizer'
import { CONTENT_TYPE, type CopyFormat } from './sizes'

export type PhotoState = 'waiting' | 'resizing' | 'ready' | 'linked' | 'uploading' | 'uploaded' | 'registering' | 'done' | 'failed'

/** Why a photo failed: "file unreadable", "format not supported", "connection lost". */
export type FailReason = 'unreadable' | 'unsupported' | 'connection'

export const FAIL_TEXT: Record<FailReason, string> = {
  unreadable: 'file unreadable',
  unsupported: 'format not supported',
  connection: 'connection lost',
}

/**
 * How a new upload knows a photo is already in the gallery: same function,
 * filename and original size. Filenames alone repeat across cameras.
 */
export const matchKey = (fn: string, filename: string, bytes: number) => `${fn}\n${filename.trim()}\n${bytes}`

export const photoMatchKey = (p: ScannedPhoto) => matchKey(p.function, p.file.name, p.file.size)

export interface QueueItem {
  photo: ScannedPhoto
  state: PhotoState
  /** Already in the gallery (or twice in the folder): done without uploading. */
  skipped?: boolean
  reason?: FailReason
  resized?: Resized
  /** From the links: the photo's id and a PUT link per size. */
  id?: string
  urls?: Record<string, string>
  /** The next copy to PUT, and how many are not uploaded yet. */
  next?: number
  left?: number
  /** Total size of the copies. */
  bytes: number
}

/** One photo for POST /api/galleries/{id}/photos. */
export interface Registration {
  id: string
  function: string
  filename: string
  width: number
  height: number
  format: CopyFormat
  bytes: Record<number, number>
  /** The original file's size, for skipping it next time. */
  originalBytes: number
}

/** The API calls the queue makes. */
export interface UploadApi {
  links(photos: { format: CopyFormat; sizes: number[]; bytes: number }[]): Promise<{ id: string; urls: Record<string, string> }[]>
  put(url: string, blob: Blob, contentType: string): Promise<void>
  register(photos: Registration[], last: boolean): Promise<void>
}

/** The server refused to go on (storage paused, limit reached, gallery closed). Its message is for the photographer. */
export class BlockedError extends Error {}

export interface QueueOptions {
  sizes: number[]
  resize: ResizeFn
  api: UploadApi
  workers?: number
  /** PUTs at once. */
  parallel?: number
  /** Photos per links or register request (the API takes 25 at most). */
  batch?: number
  /** Resized photos waiting to upload, at most: they hold their copies in memory. */
  ahead?: number
  /** Register what's uploaded at least this often, so the counts move. */
  flushMs?: number
  /** Match keys of photos already in the gallery: they are skipped. */
  uploaded?: Iterable<string>
  onChange?: () => void
}

export interface FunctionProgress {
  name: string
  total: number
  done: number
  failed: number
}

export interface Progress {
  total: number
  done: number
  /** Done because they were already in the gallery. */
  skipped: number
  failed: { filename: string; reason: FailReason }[]
  functions: FunctionProgress[]
  /** Bytes of the copies uploaded and registered, and of the originals they came from. */
  uploadedBytes: number
  originalBytes: number
  /** Set when the server stopped the upload. */
  blocked: string
  finished: boolean
}

export class UploadQueue {
  readonly items: QueueItem[]
  private readonly o: Required<Omit<QueueOptions, 'onChange' | 'uploaded'>> & Pick<QueueOptions, 'onChange'>
  private resizing = 0
  private linking = false
  private putting = 0
  private registering = false
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private firstUploadedAt = 0
  private blocked = ''
  private settle: (() => void) | undefined

  constructor(photos: ScannedPhoto[], options: QueueOptions) {
    // Photos already in the gallery, and repeats inside the folder, are done from the start.
    const seen = new Set(options.uploaded)
    this.items = photos.map((photo) => {
      const key = photoMatchKey(photo)
      const skipped = seen.has(key)
      seen.add(key)
      return skipped ? { photo, state: 'done', skipped, bytes: 0 } : { photo, state: 'waiting', bytes: 0 }
    })
    const { uploaded: _, ...rest } = options
    this.o = { workers: 2, parallel: 4, batch: 25, ahead: 40, flushMs: 2000, ...rest }
  }

  /** Runs until every photo is done or failed, or the server blocks the upload. */
  run(): Promise<void> {
    return new Promise((resolve) => {
      this.settle = resolve
      this.pump()
    })
  }

  private count(...states: PhotoState[]) {
    return this.items.reduce((n, i) => n + (states.includes(i.state) ? 1 : 0), 0)
  }

  private take(state: PhotoState, n: number) {
    const out: QueueItem[] = []
    for (const i of this.items) {
      if (out.length >= n) break
      if (i.state === state) out.push(i)
    }
    return out
  }

  private fail(item: QueueItem, reason: FailReason) {
    item.state = 'failed'
    item.reason = reason
    item.resized = undefined
  }

  private block(message: string) {
    this.blocked = message
    // Resized photos without links wait to be resized again: their copies hold memory.
    for (const i of this.items) if (i.state === 'ready') Object.assign(i, { state: 'waiting', resized: undefined, bytes: 0 })
  }

  /** Starts whatever work can start, and finishes when nothing is left. */
  private pump = () => {
    const o = this.o
    const go = !this.blocked
    // Resize ahead of the uploads, but not too far.
    while (go && this.resizing < o.workers && this.count('ready', 'linked', 'uploading', 'uploaded') + this.resizing < o.ahead) {
      const [item] = this.take('waiting', 1)
      if (!item) break
      this.resize(item)
    }
    // Ask for links once a batch is ready, or for what's ready when uploads would otherwise sit idle.
    const ready = this.count('ready')
    const more = this.count('waiting', 'resizing') > 0
    if (go && !this.linking && ready > 0 && (ready >= o.batch || this.putting === 0 || !more)) this.link(this.take('ready', o.batch))
    // PUT copies, a few at a time, in order. Photos with links finish even after a block: they were let in.
    while (this.putting < o.parallel) {
      if (!this.putNext()) break
    }
    // Register a full batch, the rest at the end, and whatever is uploaded every flushMs.
    const uploaded = this.count('uploaded')
    const pending = this.count('waiting', 'resizing', 'ready', 'linked', 'uploading')
    const stale = uploaded > 0 && Date.now() - this.firstUploadedAt >= o.flushMs
    if (!this.registering && uploaded > 0 && (uploaded >= o.batch || pending === 0 || !go || stale)) {
      this.register(this.take('uploaded', o.batch))
    } else if (uploaded > 0 && !this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined
        this.pump()
      }, o.flushMs)
    }
    this.o.onChange?.()
    const busy = this.resizing > 0 || this.linking || this.putting > 0 || this.registering
    if (!busy && (pending === 0 || !go) && this.count('uploaded') === 0) {
      clearTimeout(this.flushTimer)
      this.settle?.()
    }
  }

  private resize(item: QueueItem) {
    item.state = 'resizing'
    this.resizing++
    this.o
      .resize(item.photo.file, this.o.sizes)
      .then(
        (r) => {
          if (this.blocked) {
            item.state = 'waiting'
            return
          }
          item.resized = r
          item.bytes = r.copies.reduce((n, c) => n + c.blob.size, 0)
          item.state = 'ready'
        },
        (e: unknown) => this.fail(item, e instanceof ResizeError ? e.reason : 'unreadable'),
      )
      .finally(() => {
        this.resizing--
        this.pump()
      })
  }

  private link(batch: QueueItem[]) {
    this.linking = true
    for (const i of batch) i.state = 'linked'
    this.o.api
      .links(batch.map((i) => ({ format: i.resized!.format, sizes: this.o.sizes, bytes: i.bytes })))
      .then(
        (links) =>
          batch.forEach((item, n) => {
            item.id = links[n].id
            item.urls = links[n].urls
            item.next = 0
            item.left = item.resized!.copies.length
          }),
        (e: unknown) => {
          if (e instanceof BlockedError) {
            // Not these photos' fault: they wait with the others.
            for (const i of batch) i.state = 'ready'
            this.block(e.message)
          } else for (const i of batch) this.fail(i, 'connection')
        },
      )
      .finally(() => {
        this.linking = false
        this.pump()
      })
  }

  /** Starts the next copy's PUT. False when there is none to start. */
  private putNext(): boolean {
    const item = this.items.find((i) => (i.state === 'linked' || i.state === 'uploading') && i.urls && i.next! < i.resized!.copies.length)
    if (!item) return false
    item.state = 'uploading'
    const copy = item.resized!.copies[item.next!++]
    this.putting++
    this.o.api
      .put(item.urls![copy.size], copy.blob, CONTENT_TYPE[item.resized!.format])
      .then(
        () => {
          if (item.state !== 'uploading') return
          item.left!--
          if (item.left === 0) {
            item.state = 'uploaded'
            if (this.count('uploaded') === 1) this.firstUploadedAt = Date.now()
          }
        },
        () => this.fail(item, 'connection'),
      )
      .finally(() => {
        this.putting--
        this.pump()
      })
    return true
  }

  private register(batch: QueueItem[]) {
    this.registering = true
    for (const i of batch) i.state = 'registering'
    const last = this.count('waiting', 'resizing', 'ready', 'linked', 'uploading', 'uploaded') === 0
    this.o.api
      .register(
        batch.map((i) => ({
          id: i.id!,
          function: i.photo.function,
          filename: i.photo.file.name,
          width: i.resized!.width,
          height: i.resized!.height,
          format: i.resized!.format,
          bytes: Object.fromEntries(i.resized!.copies.map((c) => [c.size, c.blob.size])),
          originalBytes: i.photo.file.size,
        })),
        last,
      )
      .then(
        () => {
          for (const i of batch) {
            i.state = 'done'
            // The copies are in the bucket: let their memory go.
            i.resized = { ...i.resized!, copies: [] }
          }
        },
        (e: unknown) => {
          if (e instanceof BlockedError) this.block(e.message)
          for (const i of batch) this.fail(i, 'connection')
        },
      )
      .finally(() => {
        this.registering = false
        this.firstUploadedAt = Date.now()
        this.pump()
      })
  }

  progress(): Progress {
    const fns = new Map<string, FunctionProgress>()
    const p: Progress = { total: this.items.length, done: 0, skipped: 0, failed: [], functions: [], uploadedBytes: 0, originalBytes: 0, blocked: this.blocked, finished: false }
    for (const i of this.items) {
      const name = i.photo.function
      const f = fns.get(name) ?? { name, total: 0, done: 0, failed: 0 }
      fns.set(name, f)
      f.total++
      if (i.state === 'done') {
        f.done++
        p.done++
        if (i.skipped) {
          p.skipped++
          continue
        }
        p.uploadedBytes += i.bytes
        p.originalBytes += i.photo.file.size
      } else if (i.state === 'failed') {
        f.failed++
        p.failed.push({ filename: i.photo.file.name, reason: i.reason! })
      }
    }
    p.functions = [...fns.values()]
    p.finished = p.done + p.failed.length === p.total
    return p
  }
}
