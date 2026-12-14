// The demo studio every page load starts from: three galleries of real
// sample photos, one of them shared with picks under way.
import { DEFAULT_WATERMARK } from '../watermark'
import { DemoDb, type GalleryRow, type PickRow } from './db'
import { DEMO_PHOTOS, type DemoPhoto } from './photos.gen'

const DAY = 86_400_000
const HOUR = 3_600_000

/** Fixed ids, so links into the demo keep working. */
export const SEED = {
  owner: '0d3e5c1a-1b2c-4d5e-8f60-000000000001',
  shared: { id: '9b6f3a1e-2c4d-4e5f-8a6b-000000000001', token: 'Rk7Qm2xV9pLw' },
  submitted: { id: '9b6f3a1e-2c4d-4e5f-8a6b-000000000002', token: 'An4Dv8Tq2Hs6' },
  draft: { id: '9b6f3a1e-2c4d-4e5f-8a6b-000000000003', token: 'Sn3Im5Yx7Kc1' },
  /** Phones that picked before the visitor came. */
  sisterPhone: '6c1f9e2a-7b3d-4c5e-9f80-00000000a001',
  ananyaPhone: '6c1f9e2a-7b3d-4c5e-9f80-00000000a002',
}

const FIRST_FILE: Record<string, number> = { Haldi: 1040, Mehendi: 2210, Wedding: 3480, Reception: 4620 }

const photoId = (gallery: number, n: number) => `5e7a0c2b-0000-4000-8000-${String(gallery).padStart(4, '0')}${String(n).padStart(8, '0')}`

function gallery(row: Partial<GalleryRow> & Pick<GalleryRow, 'id' | 'name' | 'linkToken' | 'createdAt'>): GalleryRow {
  return {
    eventType: 'wedding',
    eventDate: '',
    albumLimit: 300,
    expiryDays: 15,
    firstSharedAt: null,
    pinEnabled: false,
    pin: null,
    allowMaybe: true,
    watermark: true,
    fullQuality: false,
    downloads: 'off',
    status: 'draft',
    submittedAt: null,
    submittedDeviceId: null,
    submissionSeenAt: null,
    lastUploadAt: null,
    ...row,
  }
}

/** "YYYY-MM-DD", days from now, in local time. */
function ymd(now: number, days: number) {
  const d = new Date(now + days * DAY)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Adds sample photos to a gallery, under function names of its own. Returns their ids in order. */
function addPhotos(db: DemoDb, galleryId: string, index: number, groups: { name: string; photos: DemoPhoto[] }[]) {
  const ids: string[] = []
  for (const group of groups) {
    const functionId = db.upsertFunction(galleryId, group.name)
    group.photos.forEach((p, i) => {
      const id = photoId(index, ids.length + 1)
      ids.push(id)
      db.photos.push({
        id,
        galleryId,
        functionId,
        filename: `DSC_${FIRST_FILE[p.function] + i * 3}.JPG`,
        width: p.width,
        height: p.height,
        format: 'webp',
        key400: `photos/${p.name}-400.webp`,
        bytes400: p.bytes400,
        key1600: `photos/${p.name}-1600.webp`,
        bytes1600: p.bytes1600,
        key3000: null,
        bytes3000: null,
        originalBytes: null,
      })
    })
  }
  return ids
}

const ofFunction = (name: string) => DEMO_PHOTOS.filter((p) => p.function === name)

function pick(db: DemoDb, galleryId: string, deviceId: string, photoId: string, status: PickRow['status'], at: number) {
  db.picks.set(photoId, { photoId, galleryId, status, setAt: at, deviceId, updatedAt: at })
  db.addView(galleryId, photoId)
}

export function seed(now = Date.now()): DemoDb {
  const db = new DemoDb()
  db.studio = {
    name: 'Marigold Studio',
    primaryColor: '#9C2B5C',
    logoKey: '',
    whatsapp: '',
    showMadeWith: true,
    dashboardTheme: true,
    brandingSaved: true,
    watermark: { ...DEFAULT_WATERMARK, text: '' },
  }
  db.users = [
    { id: SEED.owner, name: 'Pooja', email: 'pooja@marigold.example', role: 'owner', lastSeenAt: now },
    { id: '0d3e5c1a-1b2c-4d5e-8f60-000000000002', name: 'Rahul', email: 'rahul@marigold.example', role: 'editor', lastSeenAt: now - DAY },
    { id: '0d3e5c1a-1b2c-4d5e-8f60-000000000003', name: 'Imran', email: 'imran@marigold.example', role: 'uploader', lastSeenAt: now - 4 * DAY },
  ]
  db.me = SEED.owner

  // Riya & Kabir: shared three days ago. A sister's phone has started picking.
  const shared = gallery({
    id: SEED.shared.id,
    name: 'Riya & Kabir',
    linkToken: SEED.shared.token,
    eventDate: ymd(now, -12),
    albumLimit: 25,
    firstSharedAt: now - 3 * DAY,
    status: 'shared',
    downloads: 'picks',
    createdAt: now - 5 * DAY,
  })
  const ids = addPhotos(db, shared.id, 1, ['Haldi', 'Mehendi', 'Wedding', 'Reception'].map((name) => ({ name, photos: ofFunction(name) })))
  const at = now - 2 * HOUR
  ;[
    ['picked', 0],
    ['skipped', 1],
    ['picked', 2],
    ['picked', 3],
    ['maybe', 4],
    ['skipped', 5],
    ['picked', 6],
  ].forEach(([status, i], n) => pick(db, shared.id, SEED.sisterPhone, ids[i as number], status as PickRow['status'], at + n * 40_000))
  db.devices.push({ galleryId: shared.id, deviceId: SEED.sisterPhone, startedAt: at, lastSeenAt: at + 300_000, activeSeconds: 300 })

  // Ananya & Dev: the family sent their picks yesterday. Nobody has opened it since: New.
  const submitted = gallery({
    id: SEED.submitted.id,
    name: 'Ananya & Dev',
    eventType: 'engagement',
    linkToken: SEED.submitted.token,
    eventDate: ymd(now, -24),
    albumLimit: 12,
    expiryDays: 30,
    firstSharedAt: now - 20 * DAY,
    status: 'submitted',
    submittedAt: now - DAY,
    submittedDeviceId: SEED.ananyaPhone,
    downloads: 'all',
    createdAt: now - 22 * DAY,
  })
  const ids2 = addPhotos(db, submitted.id, 2, [
    { name: 'Ring ceremony', photos: ofFunction('Wedding') },
    { name: 'Party', photos: ofFunction('Reception') },
  ])
  const sent = now - DAY - 3 * HOUR
  ids2.forEach((id, i) => pick(db, submitted.id, SEED.ananyaPhone, id, i % 3 === 2 ? 'skipped' : i === 4 ? 'maybe' : 'picked', sent + i * 60_000))
  db.devices.push({ galleryId: submitted.id, deviceId: SEED.ananyaPhone, startedAt: sent, lastSeenAt: now - DAY, activeSeconds: 1460 })

  // Sana & Imran: uploaded, not shared yet.
  const draft = gallery({
    id: SEED.draft.id,
    name: 'Sana & Imran',
    eventType: 'pre_wedding',
    linkToken: SEED.draft.token,
    eventDate: ymd(now, -2),
    albumLimit: 40,
    createdAt: now - DAY,
  })
  addPhotos(db, draft.id, 3, [{ name: 'Old city', photos: ofFunction('Mehendi') }])

  db.galleries = [shared, submitted, draft]
  return db
}
