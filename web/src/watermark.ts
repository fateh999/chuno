// The studio watermark (Settings → Watermark, watermark.go). It is drawn on
// screen by WatermarkedPhoto, never into the files.

export type WatermarkContent = 'both' | 'logo' | 'text'
export type WatermarkPosition =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'middle-left'
  | 'center'
  | 'middle-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right'
export type WatermarkSize = 'small' | 'medium' | 'large'
export type WatermarkColor = 'white' | 'black' | 'studio'

/** What GET /api/watermark and /api/config return, and what POST /api/watermark saves. */
export interface WatermarkSettings {
  content: WatermarkContent
  /** The text part. Unsaved, the studio name in capitals. */
  text: string
  position: WatermarkPosition
  /** Repeat it across the whole photo instead of one spot. */
  repeat: boolean
  size: WatermarkSize
  /** Percent, 10 to 100. */
  opacity: number
  color: WatermarkColor
}

/** The 3×3 grid, row by row from the top. */
export const POSITIONS: WatermarkPosition[] = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'center',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]

/** The design's defaults, as the migration sets them. */
export const DEFAULT_WATERMARK: WatermarkSettings = {
  content: 'both',
  text: 'CHUNO',
  position: 'bottom-right',
  repeat: false,
  size: 'medium',
  opacity: 70,
  color: 'white',
}
