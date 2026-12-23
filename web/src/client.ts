// The family's side of a client link (client.go): types, the API and the
// phone's device ID.
import { useEffect } from 'react'
import { useConfig } from './config'
import { requestJSON, type ApiResult } from './session'
import { setFavicon } from './favicon'
import { applyTheme } from './theme'

export type ClientState = 'open' | 'pin' | 'expired' | 'closed' | 'submitted'

export interface ClientFunction {
  id: string
  name: string
  photos: number
  /** Photos the family has swiped, over every phone. */
  seen: number
}

/** What POST /api/client/<token>/open and /pin return. */
export interface ClientView {
  state: ClientState
  name: string
  eventType: 'wedding' | 'engagement' | 'pre_wedding' | 'other'
  albumLimit: number
  /** null before the link is first shared. */
  expiresAt: string | null
  daysLeft: number | null
  /** Picks over every phone. Missing before the PIN. */
  picks?: number
  /** When the studio's automatic cleanup removed the photos; missing while they are there. */
  photosRemovedAt?: string
  /** What the family may download, when the gallery allows it and the photos are there. */
  downloads?: 'picks' | 'all'
  // Only when state is 'open':
  watermark?: boolean
  /** The family can park photos as Maybe. */
  allowMaybe?: boolean
  photos?: number
  cover?: { url: string; width: number; height: number }
  functions?: ClientFunction[]
  /** This phone pressed Start selecting before: show Welcome back. */
  returning?: boolean
  /** "Preview as client": the studio is looking, and nothing is saved. */
  preview?: boolean
  /** Only when state is 'submitted': the sent selection. */
  submission?: Submission
}

/** The family sent their picks. */
export interface Submission {
  at: string
  /** This phone sent it: Selection sent. Other phones: already submitted. */
  byThisPhone: boolean
  /** Photos swiped, over every phone. */
  seen: number
  /** Time every phone spent picking. */
  seconds: number
}

const DEVICE_KEY = 'chuno.device'

/**
 * This phone's random ID, made once and kept, so the gallery page counts the
 * phone once however often it opens the link.
 */
export function deviceId(storage: Storage = localStorage): string {
  let id = ''
  try {
    id = storage.getItem(DEVICE_KEY) ?? ''
  } catch {
    // Private mode can refuse storage: the phone gets a new ID each visit.
  }
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    id = crypto.randomUUID()
    try {
      storage.setItem(DEVICE_KEY, id)
    } catch {
      // As above.
    }
  }
  return id
}

const api = (token: string, action: string) => `/api/client/${encodeURIComponent(token)}/${action}`

export const openLink = (token: string): Promise<ApiResult<ClientView>> =>
  requestJSON<ClientView>(api(token, 'open'), { deviceId: deviceId() })

export const enterPin = (token: string, pin: string): Promise<ApiResult<ClientView>> =>
  requestJSON<ClientView>(api(token, 'pin'), { deviceId: deviceId(), pin })

/** Marks this phone as started, so it gets Welcome back next time. */
export const startSelecting = (token: string): Promise<ApiResult<Partial<ClientView>>> =>
  requestJSON(api(token, 'start'), { deviceId: deviceId() })

/** Sends the selection. Sending twice is safe: the answer is the sent selection. */
export const submitSelection = (token: string): Promise<ApiResult<ClientView>> =>
  requestJSON<ClientView>(api(token, 'submit'), { deviceId: deviceId() })

/** The function to continue with: the first not seen to the end. */
export function currentFunction(fns: ClientFunction[]): ClientFunction | undefined {
  return fns.find((f) => f.seen < f.photos) ?? fns[0]
}

/** A chat with the studio's WhatsApp number, or null when Branding has none. */
export function studioChat(whatsapp: string, text?: string): string | null {
  const digits = whatsapp.replace(/\D/g, '')
  if (!digits) return null
  return `https://wa.me/${digits}` + (text ? `?text=${encodeURIComponent(text)}` : '')
}

const EVENT_ALBUM: Record<ClientView['eventType'], string> = {
  wedding: 'wedding album',
  engagement: 'engagement album',
  pre_wedding: 'pre-wedding album',
  other: 'album',
}

export const albumOf = (v: Pick<ClientView, 'eventType'>) => EVENT_ALBUM[v.eventType] ?? 'album'

const n = (x: number) => x.toLocaleString('en-IN')

export const photosLabel = (x: number) => `${n(x)} ${x === 1 ? 'photo' : 'photos'}`

export const daysLeftLabel = (days: number) => (days <= 1 ? 'Last day' : `${n(days)} days left`)

/** "14 Dec", for when the link ended. */
export const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

export { n as formatCount }

/** Where a client link goes after Start selecting, optionally at one function: swiping. */
export const pickPath = (token: string, functionId?: string, photoId?: string) =>
  `/s/${token}/pick` +
  (functionId ? `?function=${encodeURIComponent(functionId)}` : '') +
  (functionId && photoId ? `&photo=${encodeURIComponent(photoId)}` : '')

/** The review grid of a client link. */
export const reviewPath = (token: string) => `/s/${token}/review`

/** Client pages always wear the studio's branding, whatever the dashboard uses. */
export function useClientTheme(title: string) {
  const { branding } = useConfig()
  useEffect(() => {
    applyTheme(branding.primaryColor)
    setFavicon(branding.logoUrl, branding.primaryColor)
    document.title = title ? `${title} · ${branding.studioName}` : branding.studioName
  }, [branding.primaryColor, branding.logoUrl, branding.studioName, title])
}

/** The client link's own page: it shows the screen for the link's state. */
export const linkPath = (token: string) => `/s/${token}`

/** "41 min", "1 h 5 min": time spent picking. */
export function minutesLabel(seconds: number): string {
  const min = Math.max(1, Math.round(seconds / 60))
  if (min < 60) return `${min} min`
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`
}

/** The WhatsApp message telling the studio the picks are in. */
export const sentMessage = (studio: string, view: Pick<ClientView, 'name' | 'picks'>) =>
  `Hi ${studio}, we've sent our photo selection for ${view.name}: ${photosLabel(view.picks ?? 0)}.`
