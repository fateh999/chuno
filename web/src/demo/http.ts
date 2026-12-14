// A small router for the demo's in-memory API: the same paths, statuses and
// JSON as the Go handlers.
import type { DemoBucket } from './bucket'
import type { DemoDb } from './db'

export interface Ctx {
  db: DemoDb
  bucket: DemoBucket
  /** The demo's address up to the app's paths, like BASE_URL: "https://x.github.io/chuno". */
  baseURL: string
  method: string
  url: URL
  params: Record<string, string>
  body: unknown
}

export type Handler = (c: Ctx) => Response | Promise<Response>

export type Route = [method: string, pattern: string, handler: Handler]

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export const ok = (body: unknown) => json(200, body)

export const noContent = () => new Response(null, { status: 204 })

/** apiError in Go: {error, field}. */
export const fail = (status: number, error: string, field?: string) => json(status, field ? { error, field } : { error })

export const notFound = () => fail(404, 'Not found.')

/** Matches "/api/galleries/:id/share" against a path; the params, or null. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split('/')
  const got = path.split('/')
  if (want.length !== got.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < want.length; i++) {
    if (want[i].startsWith(':')) params[want[i].slice(1)] = decodeURIComponent(got[i])
    else if (want[i] !== got[i]) return null
  }
  return params
}

/** A random 4-digit PIN, like newPIN in galleries.go. */
export const newPIN = () => String(Math.floor(Math.random() * 10000)).padStart(4, '0')

/** As naturalCompare in gallerypage.go: DSC_2 before DSC_10, case ignored. */
export function naturalCompare(a: string, b: string): number {
  const re = /(\d+)|(\D+)/g
  const pa = a.toLowerCase().match(re) ?? []
  const pb = b.toLowerCase().match(re) ?? []
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i]
    const y = pb[i]
    if (/^\d/.test(x) && /^\d/.test(y)) {
      const nx = x.replace(/^0+/, '')
      const ny = y.replace(/^0+/, '')
      if (nx.length !== ny.length) return nx.length - ny.length
      if (nx !== ny) return nx < ny ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return pa.length - pb.length || (a < b ? -1 : a > b ? 1 : 0)
}

/** As copySize in gallerypage.go: the long edge at min(size, the original's). */
export function copySize(width: number, height: number, size: number): [number, number] {
  const long = Math.max(width, height)
  if (long <= size) return [width, height]
  const half = Math.floor(long / 2)
  return [Math.max(1, Math.floor((width * size + half) / long)), Math.max(1, Math.floor((height * size + half) / long))]
}

export const iso = (ms: number) => new Date(ms).toISOString()

export const DAY = 86_400_000

/** A page of rows from offset, and the next page's offset (0 for none). */
export function page<T>(rows: T[], offset: number, size: number) {
  const end = Math.min(offset + size, rows.length)
  return { rows: rows.slice(Math.min(offset, end), end), next: end < rows.length ? end : 0 }
}

export const offsetOf = (url: URL) => {
  const n = Number.parseInt(url.searchParams.get('offset') ?? '', 10)
  return Number.isFinite(n) && n >= 0 ? n : 0
}
