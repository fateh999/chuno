// The Uploading page's Pause, Resume and Retry failed (#12). Resizing is faked: jsdom has no workers.
import 'fake-indexeddb/auto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import type { Gallery } from '../galleries'
import type { Session } from '../session'
import type { UploadStatus } from '../upload/api'
import { matchKey } from '../upload/queue'
import { idbStore } from '../upload/saved'

const resizeGate = vi.hoisted(() => ({ wait: Promise.resolve() }))
vi.mock('../upload/resizer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../upload/resizer')>()),
  canDecode: async () => true,
  resizerPool: () => ({
    resize: async (_f: File, sizes: number[]) => {
      await resizeGate.wait
      return { id: 0, ok: true, format: 'webp', width: 6000, height: 4000, copies: sizes.map((size) => ({ size, blob: new Blob(['x']) })) }
    },
    close: () => {},
  }),
}))

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const uploader: Session = { user: { id: '1', name: 'Sameer', email: 's@example.com', role: 'uploader', permissions: ['photos.upload'] }, setupOpen: false }
const gallery = { id: 'g1', name: 'Meher & Ishaan', eventType: 'wedding', eventDate: '2026-12-05', status: 'draft', state: 'draft', photos: 0 } as Gallery
let status: UploadStatus
const baseStatus: UploadStatus = { gallery, functions: [], uploaded: [], sizes: [400, 1600], usedBytes: 0, limitGB: 0, blocked: '' }

let bucketUp = true
let fetchMock: ReturnType<typeof vi.fn>
const links: { id?: string }[][] = []
beforeEach(async () => {
  bucketUp = true
  status = baseStatus
  links.length = 0
  await idbStore().clear('g1')
  let n = 0
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/galleries/g1/upload') return reply(200, status)
    if (url === '/api/galleries/g1/upload-links') {
      const body = JSON.parse(String(init!.body)) as { photos: { id?: string; sizes: number[] }[] }
      links.push(body.photos)
      return reply(200, { photos: body.photos.map((p) => ({ id: p.id ?? `p${n++}`, urls: Object.fromEntries(p.sizes.map((s) => [s, `https://bucket/${s}`])) })) })
    }
    if (url === '/api/galleries/g1/photos') return reply(200, { added: 1, photos: 1 })
    // The bucket: a 404 is not worth retrying, so the photo fails straight away.
    if (url.startsWith('https://bucket/')) return reply(bucketUp ? 200 : 404)
    throw new Error(`unexpected fetch ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function drop(container: HTMLElement, names: string[]) {
  const files = names.map((name) => {
    const f = new File(['x'], name)
    Object.defineProperty(f, 'webkitRelativePath', { value: `Event/Haldi/${name}` })
    return f
  })
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files } })
}

describe('Uploading: pause and retry', () => {
  it('pauses and resumes', async () => {
    let release = () => {}
    resizeGate.wait = new Promise((r) => (release = r))
    const { container } = render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
    await screen.findByRole('button', { name: 'Choose folder' })
    drop(container, ['DSC_0001.JPG', 'DSC_0002.JPG'])
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    release()
    expect(await screen.findByText('Paused')).toBeInTheDocument()
    expect(screen.getByText('Wedding · paused 2 photos')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    expect(await screen.findByText('All done')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull()
  })

  it('lists failed photos with the reason and retries them', async () => {
    resizeGate.wait = Promise.resolve()
    bucketUp = false
    const { container } = render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
    await screen.findByRole('button', { name: 'Choose folder' })
    drop(container, ['DSC_0001.JPG'])
    expect(await screen.findByRole('heading', { name: '1 photo failed' })).toBeInTheDocument()
    expect(screen.getByText('DSC_0001.JPG · connection lost')).toBeInTheDocument()
    bucketUp = true
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed' }))
    expect(await screen.findByText('All done')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '1 photo failed' })).toBeNull()
  })
})

describe('Uploading: after the tab closed', () => {
  it('asks for the same folder and continues where it stopped', async () => {
    resizeGate.wait = Promise.resolve()
    const key = (name: string) => matchKey('Haldi', name, 1)
    // DSC_0001 got in; DSC_0002 was cut off mid-upload with id p-cut.
    await idbStore().save({
      galleryId: 'g1',
      folder: 'Event',
      total: 2,
      done: 1,
      savedAt: 1,
      photos: [
        { key: key('DSC_0001.JPG'), state: 'done' },
        { key: key('DSC_0002.JPG'), state: 'todo', id: '6f0c1a52-0000-4000-8000-000000000001' },
      ],
    })
    status = { ...baseStatus, uploaded: [{ function: 'Haldi', filename: 'DSC_0001.JPG', bytes: 1 }] }
    const { container } = render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
    expect(await screen.findByRole('heading', { name: 'Pick up where you stopped' })).toBeInTheDocument()
    expect(screen.getByText('1 of 2 photos from “Event” are uploaded. Choose the same folder to upload the rest: photos already in the gallery are skipped.')).toBeInTheDocument()
    drop(container, ['DSC_0001.JPG', 'DSC_0002.JPG'])
    expect(await screen.findByText('All done')).toBeInTheDocument()
    expect(screen.getByText('Picked up where it stopped: 1 photo was already uploaded.')).toBeInTheDocument()
    expect(links).toEqual([[expect.objectContaining({ id: '6f0c1a52-0000-4000-8000-000000000001' })]])
    // Finished with nothing failed: forgotten.
    await waitFor(async () => expect(await idbStore().load('g1')).toBeUndefined())
  })

  it('can start over', async () => {
    await idbStore().save({ galleryId: 'g1', folder: 'Event', total: 2, done: 1, savedAt: 1, photos: [] })
    render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Start over' }))
    expect(screen.getByRole('heading', { name: 'Drop the event folder here' })).toBeInTheDocument()
    await waitFor(async () => expect(await idbStore().load('g1')).toBeUndefined())
  })

  it('saves a paused upload', async () => {
    let release = () => {}
    resizeGate.wait = new Promise((r) => (release = r))
    const { container } = render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
    await screen.findByRole('button', { name: 'Choose folder' })
    drop(container, ['DSC_0001.JPG', 'DSC_0002.JPG'])
    expect(await screen.findByText('If the tab closes, it picks up where it stopped.')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    release()
    await screen.findByText('Paused')
    await waitFor(async () => expect(await idbStore().load('g1')).toMatchObject({ folder: 'Event', total: 2 }))
  })
})
