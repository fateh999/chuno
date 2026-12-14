// Uploads (uploads.go) and the logo upload (branding.go) in memory. The
// photographer's browser resizes as usual; the "signed" PUT links go to
// DemoBucket, which keeps the copies as Blobs.
import type { UploadStatus } from '../upload/api'
import type { Registration } from '../upload/queue'
import type { GalleryRow } from './db'
import { toGallery } from './galleriesApi'
import { fail, notFound, ok, type Ctx, type Route } from './http'

const MSG = {
  closed: "This gallery is closed, so photos can't be added.",
  bad: 'The upload went wrong. Reload the page and try again.',
  function: 'Folder names must be 1 to 100 characters.',
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** photoSizes: 3000 px only with full-quality view. */
const sizesFor = (g: GalleryRow) => (g.fullQuality ? [400, 1600, 3000] : [400, 1600])

/** photoKey: galleries/<gallery>/<photo>/<size>.<ext> */
const photoKey = (g: string, p: string, size: number, format: string) => `galleries/${g}/${p}/${size}.${format === 'jpeg' ? 'jpg' : 'webp'}`

const tidyFunction = (name: string) => name.split(/\s+/).filter(Boolean).join(' ')

/** A batch of 1 to 25, as decodeUpload checks. */
function batch<T>(c: Ctx): T[] | null {
  const photos = (c.body as { photos?: T[] } | undefined)?.photos
  return Array.isArray(photos) && photos.length > 0 && photos.length <= 25 ? photos : null
}

function status(c: Ctx) {
  const g = c.db.gallery(c.params.id)
  if (!g) return notFound()
  const fns = c.db.galleryFunctions(g.id)
  const body: UploadStatus = {
    gallery: toGallery(c.db, g, 0),
    functions: fns.map((f) => ({ name: f.name, photos: f.photos })),
    uploaded: c.db
      .galleryPhotos(g.id)
      .filter((p) => p.originalBytes !== null)
      .map((p) => ({ function: fns.find((f) => f.id === p.functionId)!.name, filename: p.filename, bytes: p.originalBytes! })),
    sizes: sizesFor(g),
    usedBytes: c.db.usage().bytes,
    limitGB: 0,
    blocked: g.status === 'closed' ? MSG.closed : '',
  }
  return ok(body)
}

function links(c: Ctx) {
  const g = c.db.gallery(c.params.id)
  if (!g) return notFound()
  const req = batch<{ id?: string; format: string; sizes: number[]; bytes: number }>(c)
  if (!req) return fail(400, MSG.bad)
  if (g.status === 'closed') return fail(409, MSG.closed)
  const want = sizesFor(g).join()
  const seen = new Set<string>()
  const out = []
  for (const p of req) {
    if (!['webp', 'jpeg'].includes(p.format) || p.sizes?.join() !== want || !(p.bytes > 0 && p.bytes <= 200 << 20)) return fail(400, MSG.bad)
    let id: string = crypto.randomUUID()
    if (p.id) {
      if (!UUID.test(p.id) || seen.has(p.id)) return fail(400, MSG.bad)
      seen.add(p.id)
      // A photo id already taken gets a new one; a retried batch keeps its own.
      if (!c.db.photos.some((x) => x.id === p.id)) id = p.id
    }
    out.push({ id, urls: Object.fromEntries(p.sizes.map((s) => [s, c.bucket.putURL(photoKey(g.id, id, s, p.format))])) })
  }
  g.lastUploadAt = c.db.now()
  return ok({ photos: out })
}

function register(c: Ctx) {
  const g = c.db.gallery(c.params.id)
  if (!g) return notFound()
  const req = batch<Registration>(c)
  if (!req) return fail(400, MSG.bad)
  if (g.status === 'closed') return fail(409, MSG.closed)
  const sizes = sizesFor(g)
  let added = 0
  for (const p of req) {
    const filename = (p.filename ?? '').trim()
    const fn = tidyFunction(p.function ?? '')
    if (!UUID.test(p.id) || !filename || !(p.width > 0 && p.height > 0) || !['webp', 'jpeg'].includes(p.format)) return fail(400, MSG.bad)
    if (!fn || [...fn].length > 100) return fail(409, MSG.function)
    if (Object.keys(p.bytes ?? {}).length !== sizes.length || sizes.some((s) => !(p.bytes[s] > 0))) return fail(400, MSG.bad)
    if (c.db.photos.some((x) => x.id === p.id)) continue
    const key = (s: number) => photoKey(g.id, p.id, s, p.format)
    c.db.photos.push({
      id: p.id,
      galleryId: g.id,
      functionId: c.db.upsertFunction(g.id, fn),
      filename,
      width: p.width,
      height: p.height,
      format: p.format,
      key400: key(400),
      bytes400: p.bytes[400],
      key1600: key(1600),
      bytes1600: p.bytes[1600],
      key3000: g.fullQuality ? key(3000) : null,
      bytes3000: g.fullQuality ? p.bytes[3000] : null,
      originalBytes: p.originalBytes > 0 ? p.originalBytes : null,
    })
    added++
  }
  if ((c.body as { last?: boolean }).last) g.lastUploadAt = null
  return ok({ added, photos: c.db.galleryPhotos(g.id).length })
}

const LOGO_EXT: Record<string, string> = { 'image/png': '.png', 'image/svg+xml': '.svg' }

/** A PUT link for a new logo; Save branding then checks it arrived. */
function logo(c: Ctx) {
  const req = c.body as { contentType?: string; size?: number }
  const ext = LOGO_EXT[req.contentType ?? '']
  if (!ext) return fail(400, 'Use a PNG or SVG file.', 'logo')
  if (!(req.size! > 0 && req.size! <= 1 << 20)) return fail(400, 'Use a logo file under 1 MB.', 'logo')
  const key = `branding/logo-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}${ext}`
  return ok({ key, uploadUrl: c.bucket.putURL(key), contentType: req.contentType })
}

export const uploadRoutes: Route[] = [
  ['GET', '/api/galleries/:id/upload', status],
  ['POST', '/api/galleries/:id/upload-links', links],
  ['POST', '/api/galleries/:id/photos', register],
  ['POST', '/api/branding/logo', logo],
]
