import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import { gallerySub, type Gallery } from '../galleries'
import type { Session } from '../session'
import type { UploadStatus } from '../upload/api'
import { WaveProgress } from './GalleryUpload'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const uploader: Session = {
  user: { id: '1', name: 'Sameer', email: 's@example.com', role: 'uploader', permissions: ['photos.upload'] },
  setupOpen: false,
}

const gallery: Gallery = {
  id: 'g1',
  name: 'Meher & Ishaan',
  eventType: 'wedding',
  eventDate: '2026-12-05',
  albumLimit: 300,
  expiryDays: 15,
  firstSharedAt: null,
  expiresAt: null,
  pin: false,
  allowMaybe: true,
  watermark: true,
  fullQuality: false,
  downloads: 'off',
  status: 'draft',
  state: 'draft',
  photos: 0,
  picks: 0,
  createdAt: '2026-12-10T10:00:00Z',
  submittedAt: null,
  new: false,
}

const status = (extra: Partial<UploadStatus> = {}): UploadStatus => ({
  gallery,
  functions: [],
  uploaded: [],
  sizes: [400, 1600],
  usedBytes: 3.2e9,
  limitGB: 0,
  blocked: '',
  ...extra,
})

const open = (s: UploadStatus) => {
  fetchMock.mockImplementation((url: string) => {
    if (url === '/api/galleries/g1/upload') return reply(200, s)
    throw new Error(`unexpected fetch ${url}`)
  })
  return render(<App config={FALLBACK_CONFIG} session={uploader} path="/galleries/g1/upload" />)
}

describe('Uploading', () => {
  it('asks for the event folder', async () => {
    const { container } = open(status())
    await screen.findByRole('heading', { name: 'Drop the event folder here' })
    expect(screen.getByRole('heading', { name: 'Meher & Ishaan' })).toBeInTheDocument()
    expect(screen.getByText('Wedding · 5 Dec 2026 · No photos yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeEnabled()
    expect(screen.getByText('3.2 GB')).toBeInTheDocument()
    expect(screen.getByText('Your storage provider bills you directly.')).toBeInTheDocument()
    expect(container.querySelector('input[type=file]')).toHaveAttribute('webkitdirectory')
  })

  it("doesn't say who bills when the server fixes the storage", async () => {
    fetchMock.mockImplementation(() => reply(200, status({ limitGB: 200 })))
    const fixed = { ...FALLBACK_CONFIG, features: { ...FALLBACK_CONFIG.features, storageSettingsEditable: false } }
    render(<App config={fixed} session={uploader} path="/galleries/g1/upload" />)
    expect((await screen.findByText('3.2 GB')).parentElement).toHaveTextContent('3.2 GB used of 200 GB')
    expect(screen.queryByText(/bills you/)).toBeNull()
  })

  it('says why uploads are paused, in words for every role', async () => {
    open(status({ blocked: "Uploads are paused: this gallery's storage isn't working. Ask the studio owner to check it, then drop the folder again." }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Ask the studio owner to check it')
    expect(screen.getByRole('button', { name: 'Choose folder' })).toBeDisabled()
  })

  it('skips a folder with no photos', async () => {
    const { container } = open(status())
    await screen.findByRole('button', { name: 'Choose folder' })
    const raw = new File(['x'], 'DSC_0001.CR3')
    Object.defineProperty(raw, 'webkitRelativePath', { value: 'Event/Haldi/DSC_0001.CR3' })
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [raw] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('There are no JPEG or HEIC photos in this folder.')
  })

  it('uploads nothing new when the folder is already in', async () => {
    const { container } = open(status({ uploaded: [{ function: 'Haldi', filename: 'DSC_0001.JPG', bytes: 1 }, { function: 'Haldi', filename: 'DSC_0002.JPG', bytes: 1 }] }))
    await screen.findByRole('button', { name: 'Choose folder' })
    const files = ['DSC_0001.JPG', 'DSC_0002.JPG'].map((name) => {
      const f = new File(['x'], name)
      Object.defineProperty(f, 'webkitRelativePath', { value: `Event/Haldi/${name}` })
      return f
    })
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files } })
    expect(await screen.findByText('Nothing new to upload: all 2 photos in this folder are already in the gallery.')).toBeInTheDocument()
    expect(screen.getByText('All done')).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('upload-links'))).toEqual([])
  })

  it('draws progress as a wave, then a flat track', () => {
    const { container, rerender } = render(<WaveProgress value={0.64} moving />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '64')
    expect(container.querySelector('line')).toHaveAttribute('x1', String(0.64 * 700 + 9))
    rerender(<WaveProgress value={1} moving={false} />)
    expect(container.querySelector('line')).toBeNull()
  })
})

describe('Dashboard row', () => {
  it('says when a gallery is uploading', () => {
    const now = new Date(2026, 11, 10)
    expect(gallerySub({ ...gallery, photos: 1880, uploading: true }, now)).toBe('Wedding · 5 Dec · 1,880 photos · uploading')
    expect(gallerySub({ ...gallery, photos: 1880 }, now)).toBe('Wedding · 5 Dec · 1,880 photos')
  })
})
