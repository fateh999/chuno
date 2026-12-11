// The Uploading page's Pause, Resume and Retry failed (#12). Resizing is faked: jsdom has no workers.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import type { Gallery } from '../galleries'
import type { Session } from '../session'
import type { UploadStatus } from '../upload/api'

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
const status: UploadStatus = { gallery, functions: [], uploaded: [], sizes: [400, 1600], usedBytes: 0, limitGB: 0, blocked: '' }

let bucketUp = true
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  bucketUp = true
  let n = 0
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/galleries/g1/upload') return reply(200, status)
    if (url === '/api/galleries/g1/upload-links') {
      const body = JSON.parse(String(init!.body)) as { photos: { id?: string; sizes: number[] }[] }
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
