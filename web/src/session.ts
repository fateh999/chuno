import { createContext, useContext } from 'react'

/** Permission names from the API (internal/auth/roles.go). */
export type Permission =
  | 'galleries.manage'
  | 'exports.read'
  | 'photos.upload'
  | 'team.manage'
  | 'storage.manage'
  | 'branding.manage'
  | 'updates.view'
  | 'email.manage'

export type Role = 'owner' | 'editor' | 'uploader'

export interface User {
  id: string
  name: string
  email: string
  role: Role
  /** What this user's role may do. The API checks again on every request. */
  permissions: Permission[]
}

/** What GET /api/session returns. */
export interface Session {
  user: User | null
  /** First-run setup can still create the owner. */
  setupOpen: boolean
  checklist?: Checklist
}

export interface Checklist {
  studioCreated: boolean
  brandingAdded: boolean
  storageReady: boolean
  teamInvited: boolean
}

export const SIGNED_OUT: Session = { user: null, setupOpen: false }

/** GET /api/session; without an answer, the fallback. */
export async function loadSession(fetchFn: typeof fetch = fetch, fallback = SIGNED_OUT): Promise<Session> {
  try {
    const res = await fetchFn('/api/session', { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`GET /api/session: ${res.status}`)
    return (await res.json()) as Session
  } catch (err) {
    console.error(err)
    return fallback
  }
}

/** Whether the signed-in user may do something. */
export const can = (session: Session, permission: Permission) => !!session.user?.permissions.includes(permission)

export const SessionContext = createContext<Session>(SIGNED_OUT)

export const useSession = () => useContext(SessionContext)

/** Whether the signed-in user may do something, for showing or hiding UI. */
export const useCan = (permission: Permission) => can(useSession(), permission)

export interface ApiError {
  error: string
  field?: string
  /** The HTTP status; 401 means this device was logged out. */
  status?: number
  /** The whole answer, for errors that carry more (like a storage test's steps). */
  details?: Record<string, unknown>
}

const OFFLINE: ApiError = { error: "Can't reach the server. Check your connection and try again." }

async function errorOf(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as Partial<ApiError> & Record<string, unknown>
  return { error: data.error || 'Something went wrong. Try again.', field: data.field, status: res.status, details: data }
}

/** POSTs JSON. The API only takes JSON: that is part of its CSRF defence. */
export async function postJSON(path: string, body: unknown = {}): Promise<ApiError | null> {
  const res = await requestJSON(path, body)
  return res.error ?? null
}

export type ApiResult<T> = { data: T; error?: undefined; status: number } | { data?: undefined; error: ApiError; status: number }

/** POSTs JSON (or GETs, without a body) and reads the JSON answer. */
export async function requestJSON<T = unknown>(
  path: string,
  body?: unknown,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'POST',
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      ...(method === 'POST' || method === 'PUT' ? { body: JSON.stringify(body ?? {}) } : {}),
    })
    if (!res.ok) return { error: await errorOf(res), status: res.status }
    return { data: (await res.json().catch(() => ({}))) as T, status: res.status }
  } catch {
    return { error: OFFLINE, status: 0 }
  }
}

/** GETs JSON: the data, or an error. */
export async function getJSON<T>(path: string): Promise<{ data: T } | { error: ApiError }> {
  try {
    const res = await fetch(path, { headers: { Accept: 'application/json' } })
    if (!res.ok) return { error: await errorOf(res) }
    return { data: (await res.json()) as T }
  } catch {
    return { error: OFFLINE }
  }
}

const SETTINGS_TABS = ['branding', 'watermark', 'storage', 'email', 'account']

/** Where a path should go for this session, or null to stay. */
export function redirectFor(path: string, session: Session, setupEnabled: boolean): string | null {
  const setupOpen = setupEnabled && session.setupOpen
  // Invite, reset and client links work signed in or out.
  if (path.startsWith('/join/') || path.startsWith('/reset/') || path.startsWith('/s/')) return null
  if (session.user) {
    if (path === '/login' || path === '/setup' || path === '/setup/restore' || path === '/recover') return '/'
    if ((path === '/team' || path.startsWith('/team/')) && !can(session, 'team.manage')) return '/'
    if (path === '/galleries/new' && !can(session, 'galleries.manage')) return '/'
    if (path === '/settings' || path.startsWith('/settings/')) {
      const tab = path.split('/')[2]
      // Storage is for the owner only.
      const storageOK = can(session, 'storage.manage')
      // Branding is for the owner only.
      const brandingOK = can(session, 'branding.manage')
      // Restore is part of the Storage page.
      if (path === '/settings/storage/restore') return storageOK ? null : '/settings/account'
      const ok =
        SETTINGS_TABS.includes(tab) &&
        (tab !== 'storage' || storageOK) &&
        (tab !== 'branding' || brandingOK) &&
        // Email is for the owner only.
        (tab !== 'email' || can(session, 'email.manage')) &&
        path.split('/').length === 3
      return ok ? null : brandingOK ? '/settings/branding' : '/settings/account'
    }
    return null
  }
  if (path === '/setup' || path === '/setup/restore') return setupOpen ? null : '/login'
  if (path === '/login') return setupOpen ? '/setup' : null
  // Owner recovery needs an owner, and the setup code feature.
  if (path === '/recover') return setupOpen ? '/setup' : setupEnabled ? null : '/login'
  return setupOpen ? '/setup' : '/login'
}

/** Goes to a page. A page load, until startRouting makes moves within an area instant. Tests replace it. */
export const nav = { go: (path: string) => window.location.assign(path) }
