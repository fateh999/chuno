// Where WatermarkedPhoto draws the watermark, as plain numbers so it can be
// tested without a canvas. All sizes are CSS pixels of the shown photo.
import type { WatermarkContent, WatermarkPosition, WatermarkSettings, WatermarkSize } from '../watermark'

export interface Box {
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** The mark's side as a part of the photo's shorter side. */
export const MARK_SCALE: Record<WatermarkSize, number> = { small: 0.075, medium: 0.13, large: 0.2 }

/** A repeated mark is smaller than a single one, as in the design. */
export const REPEAT_SCALE = 0.7

/** Space from the photo's edge: a part of its width (left, right) and height (top, bottom). */
export const MARGIN_X = 0.04
export const MARGIN_Y = 0.05

/** The repeated marks: a 4 × 4 grid over 140% of the photo, turned this many degrees. */
export const TILE_COLUMNS = 4
export const TILE_ROWS = 4
export const TILE_SPREAD = 1.4
export const TILE_ANGLE = -24

export interface WatermarkSizes {
  /** The logo's side. */
  mark: number
  /** The text's font size. */
  font: number
  letterSpacing: number
  /** Between the logo and the text below it. */
  gap: number
}

/** The sizes of one watermark on a photo of this size. */
export function watermarkSizes(photo: Box, s: Pick<WatermarkSettings, 'size' | 'repeat'>): WatermarkSizes {
  const mark = Math.min(photo.width, photo.height) * MARK_SCALE[s.size] * (s.repeat ? REPEAT_SCALE : 1)
  return {
    mark,
    // The design's text is about a quarter of the mark, spaced wide.
    font: Math.max(6, mark * 0.24),
    letterSpacing: Math.max(0.5, mark * 0.05),
    gap: mark * (s.repeat ? 0.07 : 0.11),
  }
}

/** One watermark's box: the logo above the text, both centred. */
export function blockSize(sizes: WatermarkSizes, content: WatermarkContent, textWidth: number): Box {
  if (content === 'logo') return { width: sizes.mark, height: sizes.mark }
  if (content === 'text') return { width: textWidth, height: sizes.font }
  return { width: Math.max(sizes.mark, textWidth), height: sizes.mark + sizes.gap + sizes.font }
}

/** The top-left corner of a single watermark at one of the 9 spots. */
export function placeBlock(position: WatermarkPosition, photo: Box, block: Box): Point {
  const [row, col] = position === 'center' ? ['middle', 'center'] : position.split('-')
  const x =
    col === 'left'
      ? photo.width * MARGIN_X
      : col === 'right'
        ? photo.width * (1 - MARGIN_X) - block.width
        : (photo.width - block.width) / 2
  const y =
    row === 'top'
      ? photo.height * MARGIN_Y
      : row === 'bottom'
        ? photo.height * (1 - MARGIN_Y) - block.height
        : (photo.height - block.height) / 2
  return { x, y }
}

/**
 * The centres of the repeated watermarks: a grid over 140% of the photo,
 * turned TILE_ANGLE degrees around the photo's centre, so the marks reach
 * every corner. Each mark is drawn turned by the same angle.
 */
export function tileCentres(photo: Box): Point[] {
  const cx = photo.width / 2
  const cy = photo.height / 2
  const w = photo.width * TILE_SPREAD
  const h = photo.height * TILE_SPREAD
  const a = (TILE_ANGLE * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const out: Point[] = []
  for (let r = 0; r < TILE_ROWS; r++) {
    for (let c = 0; c < TILE_COLUMNS; c++) {
      const dx = -w / 2 + ((c + 0.5) * w) / TILE_COLUMNS
      const dy = -h / 2 + ((r + 0.5) * h) / TILE_ROWS
      out.push({ x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos })
    }
  }
  return out
}

/**
 * The part of the shown photo a single watermark is placed in: the shown
 * area (from `top`, in a box `boxHeight` tall) without the last `clearBottom`
 * pixels of the box, where something like a caption sits over the photo.
 * When too little would be left, the whole shown area.
 */
export function placementArea(area: Box, top: number, boxHeight: number, clearBottom: number): Box {
  const height = Math.min(area.height, boxHeight - clearBottom - top)
  return height >= area.height / 2 ? { width: area.width, height } : area
}

/** Where a photo of natural size `image` is drawn in `frame`: filling it (cover) or whole (contain). */
export function fitPhoto(image: Box, frame: Box, fit: 'cover' | 'contain'): Box & Point {
  const scale =
    fit === 'cover'
      ? Math.max(frame.width / image.width, frame.height / image.height)
      : Math.min(frame.width / image.width, frame.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height }
}
