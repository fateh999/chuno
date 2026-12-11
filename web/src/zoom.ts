// Zooming a photo full screen (ClientZoom).
import type { Zoom } from './components/WatermarkedPhoto'
import { fitPhoto } from './components/watermarkLayout'

/** How far the photo zooms in. */
export const MAX_ZOOM = 4
/** A double tap zooms to this. */
export const DOUBLE_TAP_ZOOM = 2.5
export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 }

/** Keeps the zoomed photo covering the box: it can't be dragged off screen. */
export function clampZoom(z: Zoom, photo: { width: number; height: number }, box: { width: number; height: number }): Zoom {
  const scale = Math.min(MAX_ZOOM, Math.max(1, z.scale))
  if (scale === 1) return NO_ZOOM
  const fitted = fitPhoto(photo, box, 'contain')
  const maxX = Math.max(0, (fitted.width * scale - box.width) / 2)
  const maxY = Math.max(0, (fitted.height * scale - box.height) / 2)
  return { scale, x: Math.min(maxX, Math.max(-maxX, z.x)), y: Math.min(maxY, Math.max(-maxY, z.y)) }
}

/**
 * Zooms to a new scale keeping one point still: the point under the finger
 * or the cursor, given from the box's centre in CSS pixels.
 */
export function zoomAt(z: Zoom, scale: number, point: { x: number; y: number }): Zoom {
  const k = scale / z.scale
  return { scale, x: point.x - (point.x - z.x) * k, y: point.y - (point.y - z.y) * k }
}
