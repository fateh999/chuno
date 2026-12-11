// Swiping to pick (clientpicks.go): the photos to swipe, the family's
// changes and how they are sent.
import { deviceId } from './client'
import { getJSON, requestJSON, type ApiResult } from './session'

export type PickStatus = 'picked' | 'maybe' | 'skipped' | 'unseen'

/** A photo to swipe, from GET /api/client/<token>/photos. */
export interface SwipePhoto {
  id: string
  filename: string
  /** Signed link to the 1600 px copy. */
  url: string
  width: number
  height: number
  /** Signed link to the 3000 px copy, only when the gallery has full-quality view on and the copy exists. */
  hdUrl?: string
  status: PickStatus
}

export interface SwipePhotos {
  photos: SwipePhoto[]
  total: number
  /** Offset of the next page; 0 when this is the last. */
  next: number
}

/** One swipe or undo, as the phone made it. */
export interface PickChange {
  photoId: string
  status: PickStatus
  /** When the phone made it (ISO). The newest change to a photo wins. */
  at: string
}

/** What POST /api/client/<token>/picks answers: the shared selection. */
export interface Selection {
  picks: number
  /** Photos swiped per function id. */
  seen: Record<string, number>
  /** Phones picking now, this one included. */
  phones: number
  /** The album limit now: the photographer can change it while the family picks. */
  albumLimit: number
  /** Photos not picked because the album was full. */
  refused?: string[]
  /** The family sent the selection: picking stopped. */
  submitted?: boolean
}

/** What GET /api/client/<token>/picks answers: the selection and what other phones changed. */
export interface SelectionSync extends Selection {
  changes: { photoId: string; status: PickStatus }[]
  /** Goes back with the next ask. */
  cursor: string
}

const api = (token: string, action: string) => `/api/client/${encodeURIComponent(token)}/${action}`

export type ReviewFilter = 'picked' | 'maybe' | 'all'

/** A photo in the review grid, from GET /api/client/<token>/review. */
export interface ReviewPhoto extends SwipePhoto {
  functionId: string
  /** Signed link to the 400 px copy, for the grid. */
  thumb: string
}

export interface ReviewPage {
  photos: ReviewPhoto[]
  total: number
  /** Offset of the next page; 0 when this is the last. */
  next: number
  picks: number
  maybe: number
}

export const fetchReview = (token: string, filter: ReviewFilter, offset: number) =>
  getJSON<ReviewPage>(`${api(token, 'review')}?filter=${filter}&offset=${offset}`)

export const fetchSwipePhotos = (token: string, functionId: string, offset: number) =>
  getJSON<SwipePhotos>(`${api(token, 'photos')}?function=${encodeURIComponent(functionId)}&offset=${offset}`)

export const sendPicks = (token: string, changes: PickChange[], seconds: number): Promise<ApiResult<Selection>> =>
  requestJSON<Selection>(api(token, 'picks'), { deviceId: deviceId(), changes, seconds })

export const fetchSelection = (token: string, since: string) =>
  requestJSON<SelectionSync>(`${api(token, 'picks')}?device=${deviceId()}&since=${encodeURIComponent(since)}`, undefined, 'GET')

/** The most changes one request carries (maxPickChanges in clientpicks.go). */
export const MAX_CHANGES = 200

/** How a status changes the picks count. */
export const pickDelta = (before: PickStatus, after: PickStatus) => (after === 'picked' ? 1 : 0) - (before === 'picked' ? 1 : 0)

/** Where to start in a function: its first photo nobody has swiped yet. -1 when all are swiped. */
export const firstUnseen = (photos: SwipePhoto[]) => photos.findIndex((p) => p.status === 'unseen')

/**
 * Changes waiting to be sent. Only the newest change per photo matters
 * (the server keeps the newest anyway), so a photo picked and then undone
 * before the request went out sends one change.
 */
export function queueChange<C extends PickChange>(queue: C[], change: C): C[] {
  return [...queue.filter((c) => c.photoId !== change.photoId), change]
}

/** The swipe stamp's label for a status, or '' for none. */
export const stampOf = (status: PickStatus) => ({ picked: 'Selected', maybe: 'Maybe', skipped: 'Skipped', unseen: '' })[status]
