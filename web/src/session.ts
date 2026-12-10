/** What GET /api/session returns. */
export interface Session {
  user: { id: string; name: string; email: string; role: string } | null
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

export async function loadSession(fetchFn: typeof fetch = fetch): Promise<Session> {
  try {
    const res = await fetchFn('/api/session', { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(`GET /api/session: ${res.status}`)
    return (await res.json()) as Session
  } catch (err) {
    console.error(err)
    return SIGNED_OUT
  }
}

export interface ApiError {
  error: string
  field?: string
  /** The HTTP status; 401 means this device was logged out. */
  status?: number
}

const OFFLINE: ApiError = { error: "Can't reach the server. Check your connection and try again." }

async function errorOf(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as Partial<ApiError>
  return { error: data.error || 'Something went wrong. Try again.', field: data.field, status: res.status }
}

/** POSTs JSON. The API only takes JSON: that is part of its CSRF defence. */
export async function postJSON(path: string, body: unknown = {}): Promise<ApiError | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    })
    return res.ok ? null : await errorOf(res)
  } catch {
    return OFFLINE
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

const SETTINGS_TABS = ['branding', 'watermark', 'storage', 'account']

/** Where a path should go for this session, or null to stay. */
export function redirectFor(path: string, session: Session, setupEnabled: boolean, storageEditable = true): string | null {
  const setupOpen = setupEnabled && session.setupOpen
  if (session.user) {
    if (path === '/login' || path === '/setup' || path === '/recover') return '/'
    if (path === '/settings' || path.startsWith('/settings/')) {
      const tab = path.split('/')[2]
      const ok = SETTINGS_TABS.includes(tab) && (tab !== 'storage' || storageEditable) && path.split('/').length === 3
      return ok ? null : '/settings/branding'
    }
    return null
  }
  if (path === '/setup') return setupOpen ? null : '/login'
  if (path === '/login') return setupOpen ? '/setup' : null
  // Owner recovery needs an owner, and the setup code feature.
  if (path === '/recover') return setupOpen ? '/setup' : setupEnabled ? null : '/login'
  return setupOpen ? '/setup' : '/login'
}

/** Full-page navigation, so the app reloads with the new session. Tests replace it. */
export const nav = { go: (path: string) => window.location.assign(path) }
