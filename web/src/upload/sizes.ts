// Size maths for the copies the browser makes (CLAUDE.md, Photo sizes).

/** The copy's size: its long edge at `long` px, never bigger than the photo. */
export function fitLongEdge(width: number, height: number, long: number): { width: number; height: number } {
  const scale = Math.min(1, long / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** WebP quality per copy: the grid copy is small on screen. */
export const quality = (size: number) => (size <= 400 ? 0.78 : 0.82)

export type CopyFormat = 'webp' | 'jpeg'

export const CONTENT_TYPE: Record<CopyFormat, string> = { webp: 'image/webp', jpeg: 'image/jpeg' }

/** "48 MB", "1.2 GB": the size of an upload. */
export function sizeText(bytes: number): string {
  if (bytes < 1e9) {
    const mb = bytes / 1e6
    return `${mb < 10 ? mb.toLocaleString('en', { maximumFractionDigits: 1 }) : Math.round(mb).toLocaleString('en')} MB`
  }
  const gb = bytes / 1e9
  return `${gb.toLocaleString('en', { maximumFractionDigits: gb < 10 ? 1 : 0 })} GB`
}

/** "About 6 min left", from how fast photos have been finishing. Empty until there's enough to go on. */
export function timeLeft(done: number, total: number, elapsedMs: number): string {
  if (done >= total) return ''
  if (done < 3 || elapsedMs < 3000) return 'Working out time left'
  const ms = ((total - done) * elapsedMs) / done
  const min = Math.round(ms / 60_000)
  if (min < 1) return 'Less than a minute left'
  if (min < 90) return `About ${min} min left`
  const h = Math.round((min / 60) * 2) / 2
  return `About ${h.toLocaleString('en')} hours left`
}
