// The browser demo's "database": the rows the Go server keeps in Postgres
// (migrations/), held in memory for one page load. Times are milliseconds.
import type { Downloads, EventType, Gallery } from '../galleries'
import type { PickStatus } from '../picks'
import type { Role } from '../session'
import type { CopyFormat } from '../upload/sizes'
import type { WatermarkSettings } from '../watermark'

export interface GalleryRow {
  id: string
  name: string
  eventType: EventType
  eventDate: string
  albumLimit: number
  expiryDays: number
  firstSharedAt: number | null
  pinEnabled: boolean
  pin: string | null
  allowMaybe: boolean
  watermark: boolean
  fullQuality: boolean
  downloads: Downloads
  status: Gallery['status']
  linkToken: string
  submittedAt: number | null
  submittedDeviceId: string | null
  submissionSeenAt: number | null
  lastUploadAt: number | null
  createdAt: number
}

export interface FunctionRow {
  id: string
  galleryId: string
  name: string
  position: number
}

export interface PhotoRow {
  id: string
  galleryId: string
  functionId: string
  filename: string
  width: number
  height: number
  format: CopyFormat
  key400: string
  bytes400: number
  key1600: string
  bytes1600: number
  key3000: string | null
  bytes3000: number | null
  originalBytes: number | null
}

export interface PickRow {
  photoId: string
  galleryId: string
  status: PickStatus
  /** When the phone made the change. */
  setAt: number
  deviceId: string
  /** When it was saved. */
  updatedAt: number
}

export interface DeviceRow {
  galleryId: string
  deviceId: string
  startedAt: number | null
  lastSeenAt: number
  activeSeconds: number
}

export interface StudioRow {
  name: string
  primaryColor: string
  logoKey: string
  whatsapp: string
  showMadeWith: boolean
  dashboardTheme: boolean
  brandingSaved: boolean
  /** text '' means the studio name in capitals, as in watermark.go. */
  watermark: WatermarkSettings
}

export interface UserRow {
  id: string
  name: string
  email: string
  role: Role
  lastSeenAt: number | null
}

export interface InviteRow {
  id: string
  name: string
  email: string
  role: Role
  expiresAt: number
}

export class DemoDb {
  galleries: GalleryRow[] = []
  functions: FunctionRow[] = []
  photos: PhotoRow[] = []
  picks = new Map<string, PickRow>()
  devices: DeviceRow[] = []
  /** photo_views: the photos any phone swiped, by gallery. */
  views = new Map<string, Set<string>>()
  studio!: StudioRow
  users: UserRow[] = []
  invites: InviteRow[] = []
  /** The signed-in user. */
  me = ''
  /** Galleries whose PIN this browser entered (the PIN cookie). */
  unlocked = new Set<string>()
  now: () => number = Date.now

  gallery = (id: string) => this.galleries.find((g) => g.id === id)
  galleryPhotos = (id: string) => this.photos.filter((p) => p.galleryId === id)
  galleryPicks = (id: string) => [...this.picks.values()].filter((k) => k.galleryId === id)
  countPicks = (id: string) => this.galleryPicks(id).filter((k) => k.status === 'picked').length
  countMaybe = (id: string) => this.galleryPicks(id).filter((k) => k.status === 'maybe').length
  statusOf = (photoId: string): PickStatus => this.picks.get(photoId)?.status ?? 'unseen'
  seen = (id: string) => this.views.get(id)?.size ?? 0
  galleryDevices = (id: string) => this.devices.filter((d) => d.galleryId === id)
  device = (galleryId: string, deviceId: string) => this.devices.find((d) => d.galleryId === galleryId && d.deviceId === deviceId)

  /** GalleryFunctions: in gallery order, with their photo counts. */
  galleryFunctions(id: string) {
    return this.functions
      .filter((f) => f.galleryId === id)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))
      .map((f) => ({ ...f, photos: this.photos.filter((p) => p.functionId === f.id).length }))
  }

  /** UpsertGalleryFunction: a function by name, made at the end of the list on first use. */
  upsertFunction(galleryId: string, name: string): string {
    const found = this.functions.find((f) => f.galleryId === galleryId && f.name === name)
    if (found) return found.id
    const position = Math.max(0, ...this.functions.filter((f) => f.galleryId === galleryId).map((f) => f.position)) + 1
    const id = crypto.randomUUID()
    this.functions.push({ id, galleryId, name, position })
    return id
  }

  /** AddPhotoView */
  addView(galleryId: string, photoId: string) {
    let set = this.views.get(galleryId)
    if (!set) this.views.set(galleryId, (set = new Set()))
    set.add(photoId)
  }

  /** OpenClientDevice: records the phone; whether it started selecting before. */
  openDevice(galleryId: string, deviceId: string): boolean {
    const d = this.device(galleryId, deviceId)
    if (d) {
      d.lastSeenAt = this.now()
      return d.startedAt !== null
    }
    this.devices.push({ galleryId, deviceId, startedAt: null, lastSeenAt: this.now(), activeSeconds: 0 })
    return false
  }

  /** StorageUsage */
  usage() {
    const live = this.galleries.filter((g) => g.status !== 'closed')
    const bytes = this.photos.reduce((s, p) => s + p.bytes400 + p.bytes1600 + (p.bytes3000 ?? 0), 0)
    return { bytes, photos: this.photos.length, galleries: live.length }
  }
}
