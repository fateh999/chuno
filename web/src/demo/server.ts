// The demo's one seam: a fetch that answers /api/... from memory and takes
// PUTs to DemoBucket's upload links. Every other request goes to the real
// fetch: only the demo's own static files are ever asked for.
import { DemoBucket } from './bucket'
import { clientRoutes } from './clientApi'
import type { DemoDb } from './db'
import { galleryRoutes } from './galleriesApi'
import { fail, match, type Ctx, type Route } from './http'
import { seed } from './seed'
import { studioRoutes } from './studioApi'
import { uploadRoutes } from './uploadsApi'

const ROUTES: Route[] = [...studioRoutes, ...galleryRoutes, ...uploadRoutes, ...clientRoutes]

export interface DemoServer {
  db: DemoDb
  bucket: DemoBucket
  /** Answers one API request, as the Go server would. */
  handle(method: string, path: string, body?: unknown): Promise<Response>
  /** A fetch for the page: the API and upload links from memory, the rest from the network. */
  fetch: typeof fetch
  /** Calls fn after each change (a request other than GET); returns a stop function. */
  subscribe(fn: () => void): () => void
  /** Bumped by each change. */
  version(): number
}

export interface DemoOptions {
  /** Like BASE_URL: the demo's address up to the app's paths, e.g. https://x.github.io/chuno */
  baseURL: string
  /** Where the static sample photos are, e.g. /chuno/ */
  assets: string
  realFetch?: typeof fetch
  db?: DemoDb
}

/** Whether a request is one the demo answers: the API (an app path) or an upload link. */
export const isApi = (path: string) => path === '/api' || path.startsWith('/api/')

export function createDemoServer({ baseURL, assets, realFetch = globalThis.fetch.bind(globalThis), db = seed() }: DemoOptions): DemoServer {
  const bucket = new DemoBucket(assets)
  const listeners = new Set<() => void>()
  let version = 0

  async function handle(method: string, path: string, body?: unknown): Promise<Response> {
    const url = new URL(path, 'http://demo.invalid')
    for (const [m, pattern, handler] of ROUTES) {
      const params = m === method ? match(pattern, url.pathname) : null
      if (!params) continue
      const c: Ctx = { db, bucket, baseURL, method, url, params, body }
      try {
        return await handler(c)
      } catch (err) {
        console.error(err)
        return fail(500, 'Something went wrong. Try again.')
      }
    }
    return fail(404, 'Not found.')
  }

  const demoFetch: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : null
    const raw = req ? req.url : String(input)
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase()
    const key = bucket.keyOf(raw)
    if (key !== null) {
      if (method !== 'PUT') return new Response(null, { status: 405 })
      const data = init?.body ?? (req ? await req.blob() : null)
      const type = new Headers(init?.headers ?? req?.headers).get('Content-Type') ?? ''
      bucket.put(key, data instanceof Blob ? data : new Blob(data ? [data as BlobPart] : [], { type }))
      return new Response(null, { status: 200 })
    }
    // Paths the app asks for, like /api/session: relative to the site, not the demo's base.
    if (raw.startsWith('/') && !raw.startsWith('//') && isApi(raw.split(/[?#]/)[0])) {
      const text = init?.body ?? (req ? await req.text() : undefined)
      let body: unknown
      try {
        body = typeof text === 'string' && text ? JSON.parse(text) : undefined
      } catch {
        return fail(400, 'Bad request.')
      }
      const res = await handle(method, raw, body)
      if (method !== 'GET') {
        version++
        listeners.forEach((fn) => fn())
      }
      return res
    }
    return realFetch(input, init)
  }

  return {
    db,
    bucket,
    handle,
    fetch: demoFetch,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    version: () => version,
  }
}
