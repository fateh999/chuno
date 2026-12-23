// Types and formatting for galleries (galleries.go).
import type { PickStatus } from './picks'
import { timeAgo } from './time'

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
  /** The family can park photos as Maybe. */
  allowMaybe: boolean
  watermark: boolean
  fullQuality: boolean
  downloads: Downloads
  status: 'draft' | 'shared' | 'submitted' | 'closed'
  state: GalleryState
  photos: number
  picks: number
  /** Photos are being uploaded to it right now. */
  uploading?: boolean
  /** When the family sent the selection; null until then. */
  submittedAt: string | null
  /** A sent selection no one on the team has opened yet. */
  new: boolean
  /**
   * When the automatic cleanup removed the photos from storage; null while
   * they are there. Selections and the CSV are kept, but there are no files
   * to show or download.
   */
  photosRemovedAt?: string | null
  createdAt: string
}

/** What GET /api/galleries returns. */
export interface GalleriesResponse {
  galleries: Gallery[]
  counts: { active: number; waiting: number; ready: number }
  usage: { bytes: number; photos: number; galleries: number }
  limitGB: number
  /** The longest a new link can be set to work. */
  maxExpiryDays: number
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
  expiryDays: (max: number) => `Enter a number of days from 1 to ${max}.`,
}

export interface GalleryForm {
  name: string
  eventDate: string
  albumLimit: string
  /** Only used with the Custom expiry. */
  customDays: string
  custom: boolean
  maxDays: number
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
  if (f.custom && !wholeIn(f.customDays, 1, f.maxDays)) errors.expiryDays = MSG.expiryDays(f.maxDays)
  return errors
}

type ChipTone = 'primary' | 'success' | 'neutral'

/** The status chip on the dashboard, for each state. */
export function chipFor(g: Pick<Gallery, 'state' | 'picks'>): { label: string; tone: ChipTone } {
  const picks = g.picks.toLocaleString('en')
  switch (g.state) {
    case 'draft':
      return { label: 'Draft', tone: 'neutral' }
    case 'not_started':
      return { label: 'Not started', tone: 'neutral' }
    case 'in_progress':
      return { label: `In progress · ${picks} picked`, tone: 'primary' }
    case 'submitted':
      return { label: `Submitted · ${picks} ${g.picks === 1 ? 'pick' : 'picks'}`, tone: 'success' }
    case 'expired':
      return { label: 'Expired', tone: 'neutral' }
    case 'closed':
      return { label: 'Closed', tone: 'neutral' }
  }
}

const DAY = 86_400_000

/** "22 Nov", with the year when it isn't this year. */
export function shortDate(ymd: string, now = new Date()): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(y !== now.getFullYear() ? { year: 'numeric' } : {}) })
}

/** The expiry column: "Not shared yet", "Expires in 6 days", "Link expired". */
export function expiryText(g: Pick<Gallery, 'state' | 'expiresAt'>, now = Date.now()): string {
  if (g.state === 'closed') return 'Closed'
  if (!g.expiresAt) return 'Not shared yet'
  const left = Date.parse(g.expiresAt) - now
  if (left <= 0) return 'Link expired'
  if (left < DAY) return 'Expires today'
  const days = Math.ceil(left / DAY)
  return `Expires in ${days} ${days === 1 ? 'day' : 'days'}`
}

/** "Wedding · 22 Nov · 2,400 photos", plus " · uploading" while it is. */
export function gallerySub(g: Pick<Gallery, 'eventType' | 'eventDate' | 'photos' | 'uploading'>, now = new Date()): string {
  const photos = g.photos ? `${g.photos.toLocaleString('en')} ${g.photos === 1 ? 'photo' : 'photos'}` : 'No photos yet'
  return `${eventLabel(g.eventType)} · ${shortDate(g.eventDate, now)} · ${photos}${g.uploading ? ' · uploading' : ''}`
}

/** Where a gallery's row goes: the upload screen while there is nothing else to see, else the gallery page. */
export const galleryHref = (g: Pick<Gallery, 'id' | 'state' | 'photos' | 'uploading'>) =>
  g.state === 'draft' && (!g.photos || g.uploading) ? `/galleries/${g.id}/upload` : `/galleries/${g.id}`

/** What GET /api/galleries/{id} returns (gallerypage.go). */
export interface GalleryPage extends Gallery {
  functions: { id: string; name: string; photos: number }[]
  /** The client link; empty for people who can't share it. */
  link: string
  /** Phones that opened the link. */
  devices: number
  /** The link's 4-digit PIN; empty for people who can't manage the gallery. */
  pinCode: string
  /** The sent selection; null until the family sends it. */
  submission: { seconds: number; latest: Thumbnail[] } | null
  /** How far the family has got, while the link is shared and nothing is sent; null otherwise. */
  progress: Progress | null
}

/** The Selection card while the family picks (gallerypage.go). The picks are the gallery's picks. */
export interface Progress {
  maybe: number
  /** Photos any phone swiped. */
  seen: number
  /** When a phone on the link was last heard from; null before any opened it. */
  lastActivityAt: string | null
  /** The newest picks, newest first. */
  latest: Thumbnail[]
}

/** How much of the gallery the family has seen, rounded down so 100% means every photo. */
export const seenPercent = (seen: number, photos: number) => (photos > 0 ? Math.min(100, Math.floor((seen / photos) * 100)) : 0)

/** "Latest picks · last activity 2 hours ago" under the progress card. */
export function progressFoot(g: Progress, now = Date.now()): string {
  if (!g.lastActivityAt) return 'No one has opened the link yet.'
  const last = `last activity ${timeAgo(g.lastActivityAt, now)}`
  return g.latest.length > 0 ? `Latest picks · ${last}` : `No picks yet · ${last}`
}

/** A 400 px copy, from GET /api/galleries/{id}/photos. */
export interface Thumbnail {
  id: string
  filename: string
  /** Empty once the photos were removed. */
  url: string
  width: number
  height: number
}

/** A photo in the gallery page's grid, with what the full screen view needs. */
export interface GalleryPhoto extends Thumbnail {
  /** Signed link to the 1600 px copy, and its size. */
  full: { url: string; width: number; height: number }
  /** Signed link to the 3000 px copy, when there is one. */
  hdUrl?: string
  /** The family's pick. */
  status: PickStatus
}

export interface PhotosPage {
  photos: GalleryPhoto[]
  total: number
  /** Offset of the next page; 0 when this is the last. */
  next: number
}

const daysLeft = (expiresAt: string, now: number) => Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / DAY))
export const isoDay = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dayCount = (days: number) => `${days} ${days === 1 ? 'day' : 'days'}`

/** The header's expiry: "Link expires 14 Dec (6 days)". */
export function expiryLine(g: Pick<Gallery, 'state' | 'expiresAt' | 'expiryDays'>, now = Date.now()): string {
  if (g.state === 'closed') return 'Closed'
  if (!g.expiresAt) return `Link expires ${dayCount(g.expiryDays)} after you share it`
  const date = shortDate(isoDay(g.expiresAt), new Date(now))
  if (Date.parse(g.expiresAt) <= now) return `Link expired ${date}`
  return `Link expires ${date} (${dayCount(daysLeft(g.expiresAt, now))})`
}

/** The client link card's Expires row: "14 Dec · 6 days". */
export function expiryValue(g: Pick<Gallery, 'state' | 'expiresAt' | 'expiryDays'>, now = Date.now()): string {
  if (g.state === 'closed') return 'Closed'
  if (!g.expiresAt) return `${dayCount(g.expiryDays)} after sharing`
  const date = shortDate(isoDay(g.expiresAt), new Date(now))
  if (Date.parse(g.expiresAt) <= now) return `Expired ${date}`
  return `${date} · ${dayCount(daysLeft(g.expiresAt, now))}`
}

/** The ready message for "Send on WhatsApp". *…* is bold in WhatsApp. */
export function clientLinkMessage(g: Pick<Gallery, 'name' | 'albumLimit'>, studio: string, link: string) {
  return [
    `Hi! Your photos from *${studio}* are ready: ${g.name}.`,
    `Swipe through them on your phone and keep your favourites for the album, up to ${g.albumLimit.toLocaleString('en')} photos.`,
    'Everyone in the family can open the same link and pick together:',
    link,
  ].join('\n')
}

export type GalleryFilter = 'all' | 'waiting' | 'ready'

/** The galleries a dashboard filter shows. */
export function filterGalleries(list: Gallery[], filter: GalleryFilter): Gallery[] {
  if (filter === 'waiting') return list.filter((g) => g.state === 'not_started' || g.state === 'in_progress')
  if (filter === 'ready') return list.filter((g) => g.state === 'submitted')
  return list
}

/** What PUT /api/galleries/{id}/settings takes (gallerysettings.go). */
export interface GallerySettings {
  albumLimit: number
  allowMaybe: boolean
  expiryDays: number
  pin: boolean
  watermark: boolean
  fullQuality: boolean
  downloads: Downloads
}

export const settingsOf = (g: Gallery): GallerySettings => ({
  albumLimit: g.albumLimit,
  allowMaybe: g.allowMaybe,
  expiryDays: g.expiryDays,
  pin: g.pin,
  watermark: g.watermark,
  fullQuality: g.fullQuality,
  downloads: g.downloads,
})

/**
 * The expiry in days that ends the link on the local date ymd (YYYY-MM-DD):
 * the link expires that many days after the first share, at the time of day
 * it was shared.
 */
export function expiryDaysFor(firstSharedAt: string, ymd: string): number {
  const shared = new Date(firstSharedAt)
  const [y, m, d] = ymd.split('-').map(Number)
  const from = Date.UTC(shared.getFullYear(), shared.getMonth(), shared.getDate())
  return Math.round((Date.UTC(y, m - 1, d) - from) / DAY)
}
