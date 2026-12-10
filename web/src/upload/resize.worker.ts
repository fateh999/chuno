// Resizes one photo per message, off the page's thread. The photo is decoded
// with its EXIF orientation applied, then each copy is drawn from the next
// bigger one (3000 → 1600 → 400), which keeps the small copies sharp. Copies
// are clean: nothing is drawn on them.
import { CONTENT_TYPE, type CopyFormat, fitLongEdge, quality } from './sizes'

export interface ResizeRequest {
  id: number
  file: File
  /** Long edges, any order. */
  sizes: number[]
}

export interface ResizedCopy {
  size: number
  blob: Blob
}

export type ResizeResponse =
  | { id: number; ok: true; format: CopyFormat; width: number; height: number; copies: ResizedCopy[] }
  | { id: number; ok: false; error: 'unreadable' | 'unsupported' }

// Safari draws WebP but can't encode it: it hands back PNG. Then use JPEG.
let format: CopyFormat | null = null

async function encode(canvas: OffscreenCanvas, size: number): Promise<Blob> {
  if (format !== 'jpeg') {
    const blob = await canvas.convertToBlob({ type: CONTENT_TYPE.webp, quality: quality(size) })
    if (blob.type === CONTENT_TYPE.webp) {
      format = 'webp'
      return blob
    }
    format = 'jpeg'
  }
  return canvas.convertToBlob({ type: CONTENT_TYPE.jpeg, quality: 0.85 })
}

async function resize({ id, file, sizes }: ResizeRequest): Promise<ResizeResponse> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    // HEIC opens in Safari only; elsewhere decoding fails.
    return { id, ok: false, error: /\.(heic|heif|hif)$/i.test(file.name) ? 'unsupported' : 'unreadable' }
  }
  try {
    const { width, height } = bitmap
    const copies: ResizedCopy[] = []
    let source: CanvasImageSource = bitmap
    for (const size of [...sizes].sort((a, b) => b - a)) {
      const fit = fitLongEdge(width, height, size)
      const canvas = new OffscreenCanvas(fit.width, fit.height)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no 2d context')
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(source, 0, 0, fit.width, fit.height)
      copies.push({ size, blob: await encode(canvas, size) })
      source = canvas
    }
    return { id, ok: true, format: format ?? 'webp', width, height, copies: copies.reverse() }
  } catch {
    return { id, ok: false, error: 'unreadable' }
  } finally {
    bitmap.close()
  }
}

// The app's types are for pages; this is the worker's own scope.
const scope = self as unknown as {
  onmessage: (e: MessageEvent<ResizeRequest>) => void
  postMessage: (m: ResizeResponse) => void
}
scope.onmessage = (e) => void resize(e.data).then((res) => scope.postMessage(res))
