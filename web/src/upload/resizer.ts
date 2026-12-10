// A pool of resize workers. Each photo goes to the least busy worker.
import type { ResizeRequest, ResizeResponse } from './resize.worker'

export type Resized = Extract<ResizeResponse, { ok: true }>

export class ResizeError extends Error {
  readonly reason: 'unreadable' | 'unsupported'
  constructor(reason: 'unreadable' | 'unsupported') {
    super(reason)
    this.reason = reason
  }
}

export type ResizeFn = (file: File, sizes: number[]) => Promise<Resized>

/** Workers to run: leave a core for the page, and keep memory in check (a decoded 24 MP photo is ~100 MB). */
export const workerCount = (cores = navigator.hardwareConcurrency || 2) => Math.max(1, Math.min(4, cores - 1))

export function resizerPool(count = workerCount()): { resize: ResizeFn; close: () => void } {
  const workers = Array.from({ length: count }, () => ({
    worker: new Worker(new URL('./resize.worker.ts', import.meta.url), { type: 'module' }),
    busy: 0,
  }))
  const waiting = new Map<number, { ok: (r: Resized) => void; fail: (e: Error) => void }>()
  let next = 0
  for (const w of workers) {
    w.worker.onmessage = (e: MessageEvent<ResizeResponse>) => {
      w.busy--
      const p = waiting.get(e.data.id)
      waiting.delete(e.data.id)
      if (e.data.ok) p?.ok(e.data)
      else p?.fail(new ResizeError(e.data.error))
    }
  }
  return {
    resize(file, sizes) {
      const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a))
      const id = next++
      w.busy++
      return new Promise((ok, fail) => {
        waiting.set(id, { ok, fail })
        w.worker.postMessage({ id, file, sizes } satisfies ResizeRequest)
      })
    },
    close() {
      for (const w of workers) w.worker.terminate()
    },
  }
}

/** Whether this browser can open the file: Safari opens HEIC, most others can't. */
export async function canDecode(file: File): Promise<boolean> {
  try {
    const bitmap = await createImageBitmap(file)
    bitmap.close()
    return true
  } catch {
    return false
  }
}
