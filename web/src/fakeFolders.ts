// For tests only: a fake File System Access API over an in-memory tree, for
// "Copy picks to a folder" (copyPicks.ts). Like Chrome, a writable only
// replaces the file's content when it closes, and making a file handle with
// create: true makes an empty file. Every change is logged in `ops`, so
// tests can check what was (never) done.

import type { DirHandle, FileHandle } from './copyPicks'

/** "mkdir /Album/Haldi", "create …", "open …", "write …", "abort …"; "remove …" and "move …" must never appear. */
export const ops: string[] = []

/** Hands out a file's bytes 4 at a time; `hold` pauses after the first chunk until it resolves. */
class FakeFile {
  hold: Promise<void> | null = null
  readonly data: Uint8Array
  constructor(data: Uint8Array) {
    this.data = data
  }
  get size() {
    return this.data.length
  }
  stream() {
    const data = this.data
    const hold = this.hold
    let at = 0
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        if (at >= data.length) return c.close()
        if (at > 0 && hold) await hold
        const end = Math.min(data.length, at + 4)
        c.enqueue(data.slice(at, end))
        at = end
      },
    })
  }
}

export class FakeFileHandle implements FileHandle {
  readonly kind = 'file'
  hold: Promise<void> | null = null
  readonly name: string
  readonly parent: FakeDir
  data: Uint8Array
  constructor(name: string, parent: FakeDir, data: Uint8Array) {
    this.name = name
    this.parent = parent
    this.data = data
  }
  get path() {
    return `${this.parent.path}/${this.name}`
  }
  async getFile() {
    const f = new FakeFile(this.data)
    f.hold = this.hold
    return f
  }
  async createWritable() {
    const chunks: Uint8Array[] = []
    ops.push(`open ${this.path}`)
    return new WritableStream<Uint8Array>({
      write: (c) => {
        chunks.push(c)
      },
      close: () => {
        const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
        let at = 0
        for (const c of chunks) {
          out.set(c, at)
          at += c.length
        }
        this.data = out
        ops.push(`write ${this.path}`)
      },
      abort: () => {
        ops.push(`abort ${this.path}`)
      },
    })
  }
  // Never to be called: copy only.
  async remove() {
    ops.push(`remove ${this.path}`)
  }
  async move() {
    ops.push(`move ${this.path}`)
  }
}

const err = (name: string) => new DOMException(name, name)

export class FakeDir implements DirHandle {
  readonly kind = 'directory'
  children = new Map<string, FakeDir | FakeFileHandle>()
  readonly name: string
  readonly parent: FakeDir | null
  constructor(name: string, parent: FakeDir | null = null) {
    this.name = name
    this.parent = parent
  }
  get path(): string {
    return this.parent ? `${this.parent.path}/${this.name}` : ''
  }
  async *values() {
    yield* this.children.values()
  }
  async getDirectoryHandle(name: string, o?: { create?: boolean }) {
    const c = this.children.get(name)
    if (c instanceof FakeDir) return c
    if (c) throw err('TypeMismatchError')
    if (!o?.create) throw err('NotFoundError')
    const d = new FakeDir(name, this)
    this.children.set(name, d)
    ops.push(`mkdir ${d.path}`)
    return d
  }
  async getFileHandle(name: string, o?: { create?: boolean }) {
    const c = this.children.get(name)
    if (c instanceof FakeFileHandle) return c
    if (c) throw err('TypeMismatchError')
    if (!o?.create) throw err('NotFoundError')
    const f = new FakeFileHandle(name, this, new Uint8Array())
    this.children.set(name, f)
    ops.push(`create ${f.path}`)
    return f
  }
  async isSameEntry(o: FakeDir | FakeFileHandle) {
    return o === this
  }
  async resolve(o: FakeDir | FakeFileHandle) {
    const path: string[] = []
    for (let at: FakeDir | FakeFileHandle | null = o; at; at = at.parent) {
      if (at === this) return path
      path.unshift(at.name)
    }
    return null
  }
  // Never to be called: copy only.
  async removeEntry(name: string) {
    ops.push(`remove ${this.path}/${name}`)
  }
  dir(path: string): FakeDir {
    return path.split('/').reduce<FakeDir>((d, p) => d.children.get(p) as FakeDir, this)
  }
  file(path: string): FakeFileHandle | undefined {
    const parts = path.split('/')
    const name = parts.pop()!
    return (parts.length ? this.dir(parts.join('/')) : this)?.children.get(name) as FakeFileHandle | undefined
  }
  text(path: string) {
    const f = this.file(path)
    return f && new TextDecoder().decode(f.data)
  }
  /** Every file under it, path → text. */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const c of this.children.values()) {
      if (c instanceof FakeDir) for (const [k, v] of Object.entries(c.snapshot())) out[`${c.name}/${k}`] = v
      else out[c.name] = new TextDecoder().decode(c.data)
    }
    return out
  }
}

/** A disk from files by path, e.g. "Shoots/Event/02_Haldi/DSC 0001.jpg": "bytes"; a path ending in "/" is an empty folder. Clears `ops`. */
export function disk(files: Record<string, string>): FakeDir {
  const root = new FakeDir('')
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/')
    const name = parts.pop()!
    let d = root
    for (const p of parts) {
      if (!d.children.has(p)) d.children.set(p, new FakeDir(p, d))
      d = d.children.get(p) as FakeDir
    }
    if (name) d.children.set(name, new FakeFileHandle(name, d, new TextEncoder().encode(text)))
  }
  ops.length = 0
  return root
}
