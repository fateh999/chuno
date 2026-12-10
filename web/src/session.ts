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
}

/** POSTs JSON. The API only takes JSON: that is part of its CSRF defence. */
export async function postJSON(path: string, body: unknown = {}): Promise<ApiError | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.ok) return null
    const data = (await res.json().catch(() => ({}))) as Partial<ApiError>
    return { error: data.error || 'Something went wrong. Try again.', field: data.field }
  } catch {
    return { error: "Can't reach the server. Check your connection and try again." }
  }
}

/** Where a path should go for this session, or null to stay. */
export function redirectFor(path: string, session: Session, setupEnabled: boolean): string | null {
  const setupOpen = setupEnabled && session.setupOpen
  if (session.user) return path === '/login' || path === '/setup' ? '/' : null
  if (path === '/setup') return setupOpen ? null : '/login'
  if (path === '/login') return setupOpen ? '/setup' : null
  return setupOpen ? '/setup' : '/login'
}

/** Full-page navigation, so the app reloads with the new session. Tests replace it. */
export const nav = { go: (path: string) => window.location.assign(path) }
