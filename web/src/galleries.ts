// Types and formatting for galleries (galleries.go).

export type EventType = 'wedding' | 'engagement' | 'pre_wedding' | 'other'

export type Downloads = 'off' | 'picks' | 'all'

/** The dashboard state the API works out (galleryState in galleries.go). */
export type GalleryState = 'draft' | 'not_started' | 'in_progress' | 'submitted' | 'expired' | 'closed'

export interface Gallery {
  id: string
  name: string
  eventType: EventType
  /** YYYY-MM-DD */
  eventDate: string
  albumLimit: number
  expiryDays: number
  firstSharedAt: string | null
  expiresAt: string | null
  pin: boolean
  watermark: boolean
  fullQuality: boolean
  downloads: Downloads
  status: 'draft' | 'shared' | 'submitted' | 'closed'
  state: GalleryState
  photos: number
  picks: number
  createdAt: string
}

/** What GET /api/galleries returns. */
export interface GalleriesResponse {
  galleries: Gallery[]
  counts: { active: number; waiting: number; ready: number }
  usage: { bytes: number; photos: number; galleries: number }
  limitGB: number
  /** Why a new gallery can't be made now; empty when it can. */
  blocked: string
  storageConnected: boolean
}

/** What POST /api/galleries takes. */
export interface NewGalleryRequest {
  name: string
  eventType: EventType
  eventDate: string
  albumLimit: number
  expiryDays: number
  pin: boolean
  watermark: boolean
  fullQuality: boolean
  downloads: Downloads
}

export const EVENT_TYPES: { value: EventType; label: string }[] = [
  { value: 'wedding', label: 'Wedding' },
  { value: 'engagement', label: 'Engagement' },
  { value: 'pre_wedding', label: 'Pre-wedding' },
  { value: 'other', label: 'Other' },
]

export const eventLabel = (t: EventType) => EVENT_TYPES.find((e) => e.value === t)?.label ?? 'Other'

// The server's messages (galleries.go), checked here first so every problem shows at once.
export const MSG = {
  name: 'Enter the couple or gallery name.',
  nameLong: 'Keep the name under 100 characters.',
  eventDate: 'Pick the event date.',
  albumLimit: 'Enter a number from 1 to 10,000.',
  expiryDays: 'Enter a number of days from 1 to 365.',
}

export interface GalleryForm {
  name: string
  eventDate: string
  albumLimit: string
  /** Only used with the Custom expiry. */
  customDays: string
  custom: boolean
}

export type FormErrors = Partial<Record<'name' | 'eventDate' | 'albumLimit' | 'expiryDays', string>>

const wholeIn = (s: string, min: number, max: number) => /^\d+$/.test(s.trim()) && +s >= min && +s <= max

/** Every problem with the form, by field. Empty when it can be sent. */
export function checkGallery(f: GalleryForm): FormErrors {
  const errors: FormErrors = {}
  const name = f.name.trim()
  if (!name) errors.name = MSG.name
  else if ([...name].length > 100) errors.name = MSG.nameLong
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.eventDate)) errors.eventDate = MSG.eventDate
  if (!wholeIn(f.albumLimit, 1, 10000)) errors.albumLimit = MSG.albumLimit
  if (f.custom && !wholeIn(f.customDays, 1, 365)) errors.expiryDays = MSG.expiryDays
  return errors
}
