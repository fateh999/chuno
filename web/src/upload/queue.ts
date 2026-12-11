// The upload queue. Each photo goes through:
//
//   waiting → resizing → ready → linked → uploading → uploaded → done
//
// resized in a worker, given signed PUT links in a batch, its copies PUT
// straight to the bucket a few at a time, then registered with the API in a
// batch. Any step can end in failed. Photo bytes never go to our server.
//
// Pausing stops new work and lets what's under way finish. A request that
// fails for a passing reason (no connection, the server busy) is tried again
// after 1, 4 and 15 seconds before the photo fails as "connection lost";
// Retry failed sends failed photos round again. When a request gets no
// answer even after that, the connection is down: every photo not uploaded
// yet fails as "connection lost" at once rather than each waiting its turn. Links last 15 minutes: older
// than 12, or refused by the bucket, they are asked for again with the same
// photo id, so the copies land in the same place.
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
  /** When the links were handed out, and how often they were asked for again after the bucket refused them. */
  linkedAt?: number
  relinks?: number
  /** The next copy to PUT, how many are not uploaded yet, and how many PUTs are under way. */
  next?: number
  left?: number
  inflight?: number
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
  links(photos: { id?: string; format: CopyFormat; sizes: number[]; bytes: number }[]): Promise<{ id: string; urls: Record<string, string> }[]>
  put(url: string, blob: Blob, contentType: string): Promise<void>
  register(photos: Registration[], last: boolean): Promise<void>
}

/** The server refused to go on (storage paused, limit reached, gallery closed). Its message is for the photographer. */
export class BlockedError extends Error {}

/** A request that failed: status 0 when there was no answer. */
export class RequestError extends Error {
  readonly status: number
  constructor(status: number, message = `request failed: ${status}`) {
    super(message)
    this.status = status
  }
}

/** Failures worth trying again: no answer, a timeout, too many requests, a server error. */
export const passing = (e: unknown) => !(e instanceof RequestError) || e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500

/** Default waits before each retry of a request. */
export const RETRY_MS = [1000, 4000, 15000]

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
  /** Waits before each retry of a failed request. */
  retryMs?: number[]
  /** Links older than this are asked for again (they last 15 minutes). */
  linkMs?: number
  /** Match keys of photos already in the gallery: they are skipped. */
  uploaded?: Iterable<string>
  /** Photo ids handed out before the tab closed, by match key: reused so the copies land in the same place. */
  ids?: Map<string, string>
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
  /** Paused: nothing new starts. */
  paused: boolean
  finished: boolean
}

export class UploadQueue {
  readonly items: QueueItem[]
  private readonly o: Required<Omit<QueueOptions, 'onChange' | 'uploaded' | 'ids'>> & Pick<QueueOptions, 'onChange'>
  private resizing = 0
  private linking = false
  private putting = 0
  private registering = false
  private flushTimer: ReturnType<typeof setTimeout> | undefined
  private firstUploadedAt = 0
  private blocked = ''
  private paused = false
  /** A request got no answer after its retries: nothing new starts until a retry. */
  private offline = false
  private settle: (() => void) | undefined

  constructor(photos: ScannedPhoto[], options: QueueOptions) {
    // Photos already in the gallery, and repeats inside the folder, are done from the start.
    const seen = new Set(options.uploaded)
    this.items = photos.map((photo) => {
      const key = photoMatchKey(photo)
      const skipped = seen.has(key)
      seen.add(key)
      return skipped ? { photo, state: 'done', skipped, bytes: 0 } : { photo, state: 'waiting', id: options.ids?.get(key), bytes: 0 }
    })
    const { uploaded: _, ids: __, ...rest } = options
    this.o = { workers: 2, parallel: 4, batch: 25, ahead: 40, flushMs: 2000, retryMs: RETRY_MS, linkMs: 12 * 60_000, ...rest }
  }

  /** Runs until every photo is done or failed, the server blocks the upload, or it is paused. */
  run(): Promise<void> {
    return new Promise((resolve) => {
      this.settle = resolve
      this.pump()
    })
  }

  /** Stops starting new work. run() settles once what's under way is done. */
  pause() {
    this.paused = true
    this.pump()
  }

  /** Goes on after a pause or a block. */
  resume(): Promise<void> {
    this.paused = false
    this.blocked = ''
    this.offline = false
    return this.run()
  }

  /**
   * Puts failed photos back in line, keeping their ids. Photos the server
   * now has (by match key) are done instead. Returns how many go round again.
   */
  retry(uploaded: Iterable<string> = []): number {
    this.offline = false
    const there = new Set(uploaded)
    let n = 0
    for (const i of this.items) {
      if (i.state !== 'failed') continue
      if (there.has(photoMatchKey(i.photo))) Object.assign(i, { state: 'done', skipped: true, reason: undefined })
      else {
        Object.assign(i, { state: 'waiting', reason: undefined, urls: undefined, relinks: 0, bytes: 0 })
        n++
      }
    }
    this.pump()
    return n
  }

  /** fn, tried again after each of retryMs while it fails for a passing reason. */
  private async again<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn()
      } catch (e) {
        if (e instanceof BlockedError || !passing(e) || attempt >= this.o.retryMs.length) throw e
        await new Promise((r) => setTimeout(r, this.o.retryMs[attempt]))
      }
    }
  }

  /** Sends a photo back for new links, keeping its id and copies. */
  private relink(item: QueueItem) {
    Object.assign(item, { state: 'ready', urls: undefined, next: 0, left: undefined, linkedAt: undefined })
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

  /** The connection is down: photos not under way fail now, the rest fail as their requests do. */
  private lost(e: unknown) {
    if (!(e instanceof RequestError) || e.status !== 0) return
    this.offline = true
    for (const i of this.items) {
      if (i.state === 'waiting' || i.state === 'ready' || ((i.state === 'linked' || i.state === 'uploading') && !i.inflight)) this.fail(i, 'connection')
    }
  }

  private block(message: string) {
    this.blocked = message
    // Resized photos without links wait to be resized again: their copies hold memory.
    for (const i of this.items) if (i.state === 'ready') Object.assign(i, { state: 'waiting', resized: undefined, bytes: 0 })
  }

  /** Starts whatever work can start, and finishes when nothing is left. */
  private pump = () => {
    const o = this.o
    const go = !this.blocked && !this.paused && !this.offline
    // Links that are about to expire are asked for again before their copies go up.
    for (const i of this.items) {
      if ((i.state === 'linked' || i.state === 'uploading') && !i.inflight && i.linkedAt && Date.now() - i.linkedAt > o.linkMs) this.relink(i)
    }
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
    // PUT copies, a few at a time, in order. Photos with links finish even after a block (they were let in), not after a pause.
    while (!this.paused && !this.offline && this.putting < o.parallel) {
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
          if (this.offline) return this.fail(item, 'connection')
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
    this.again(() => this.o.api.links(batch.map((i) => ({ ...(i.id ? { id: i.id } : {}), format: i.resized!.format, sizes: this.o.sizes, bytes: i.bytes }))))
      .then(
        (links) =>
          batch.forEach((item, n) => {
            item.id = links[n].id
            item.urls = links[n].urls
            item.linkedAt = Date.now()
            item.next = 0
            item.left = item.resized!.copies.length
          }),
        (e: unknown) => {
          if (e instanceof BlockedError) {
            // Not these photos' fault: they wait with the others.
            for (const i of batch) i.state = 'ready'
            this.block(e.message)
          } else {
            for (const i of batch) this.fail(i, 'connection')
            this.lost(e)
          }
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
    const urls = item.urls!
    this.putting++
    item.inflight = (item.inflight ?? 0) + 1
    this.again(() => this.o.api.put(urls[copy.size], copy.blob, CONTENT_TYPE[item.resized!.format]))
      .then(
        () => {
          // Links asked for again while this was under way: the copy goes up again with the new ones.
          if (item.state !== 'uploading' || item.urls !== urls) return
          item.left!--
          if (item.left === 0) {
            item.state = 'uploaded'
            if (this.count('uploaded') === 1) this.firstUploadedAt = Date.now()
          }
        },
        (e: unknown) => {
          if (item.state !== 'uploading' || item.urls !== urls) return
          // The bucket refused the link (most likely expired): ask for new ones once.
          if (e instanceof RequestError && e.status === 403 && !item.relinks) {
            item.relinks = 1
            this.relink(item)
          } else {
            this.fail(item, 'connection')
            this.lost(e)
          }
        },
      )
      .finally(() => {
        this.putting--
        item.inflight!--
        this.pump()
      })
    return true
  }

  private register(batch: QueueItem[]) {
    this.registering = true
    for (const i of batch) i.state = 'registering'
    const last = this.count('waiting', 'resizing', 'ready', 'linked', 'uploading', 'uploaded') === 0
    this.again(() =>
      this.o.api.register(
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
      ),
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
          this.lost(e)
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
    const p: Progress = { total: this.items.length, done: 0, skipped: 0, failed: [], functions: [], uploadedBytes: 0, originalBytes: 0, blocked: this.blocked, paused: this.paused, finished: false }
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
