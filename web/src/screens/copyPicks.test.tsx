import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { FALLBACK_CONFIG } from '../config'
import type { ExportPick } from '../copyPicks'
import { disk, ops, type FakeDir } from '../fakeFolders'
import type { GalleryPage } from '../galleries'
import type { Session } from '../session'

const reply = (status: number, body?: unknown) => Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))

const editor: Session = {
  user: { id: '1', name: 'Pooja', email: 'p@example.com', role: 'editor', permissions: ['galleries.manage', 'exports.read', 'photos.upload'] },
  setupOpen: false,
}

const page = {
  id: 'g1',
  name: 'Riya & Kabir',
  state: 'submitted',
  status: 'submitted',
  picks: 3,
  functions: [
    { id: 'f1', name: 'Haldi', photos: 2 },
    { id: 'f2', name: 'Wedding', photos: 2 },
  ],
} as GalleryPage

const rows: ExportPick[] = [
  { function: 'Haldi', filename: 'DSC 0001.jpg', status: 'picked', originalBytes: 9 },
  { function: 'Haldi', filename: 'DSC_0412.JPG', status: 'picked', originalBytes: 7 },
  { function: 'Wedding', filename: 'DSC 0001.jpg', status: 'picked', originalBytes: 11 },
  { function: 'Wedding', filename: 'DSC 0009.jpg', status: 'maybe', originalBytes: 5 },
]

let picker: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url === '/api/galleries/g1') return reply(200, page)
      if (url === '/api/galleries/g1/export.json') return reply(200, { picks: rows })
      throw new Error(`unexpected fetch ${url}`)
    }),
  )
  picker = vi.fn()
  vi.stubGlobal('showDirectoryPicker', picker)
})
afterEach(() => {
  vi.unstubAllGlobals()
  expect(ops.filter((o) => /^(remove|move) /.test(o) || o.includes('/Event'))).toEqual([])
})

const open = () => render(<App config={FALLBACK_CONFIG} session={editor} path="/galleries/g1/copy" />)

/** The picker answers with these folders, in turn. */
const choose = (...dirs: FakeDir[]) => dirs.forEach((d) => picker.mockResolvedValueOnce(d))

describe('Copy picks to a folder', () => {
  it('copies the picked originals, lists the ones not found, and skips them all the second time', async () => {
    const d = disk({
      'Event/01_Haldi/DSC 0001.jpg': 'haldi one',
      'Event/01_Haldi/DSC 0002.jpg': 'haldi two',
      'Event/02_Wedding/DSC 0001.jpg': 'wedding one',
      'Event/02_Wedding/DSC 0009.jpg': 'maybe',
      'Album/': '',
    })
    open()
    expect(await screen.findByText('Riya & Kabir · Submitted · 3 picks')).toBeInTheDocument()
    const step1 = screen.getByRole('region', { name: 'Choose folders' })
    const go = within(step1).getByRole('button', { name: 'Copy 3 picks' })
    expect(go).toBeDisabled()

    choose(d.dir('Event'), d.dir('Album'))
    fireEvent.click(within(step1).getByRole('button', { name: /Choose the event folder/ }))
    expect(await within(step1).findByText('2 functions · 4 photos found')).toBeInTheDocument()
    expect(picker).toHaveBeenLastCalledWith({ id: 'chuno-event-folder', mode: 'read' })
    fireEvent.click(within(step1).getByRole('button', { name: /Choose a folder/ }))
    expect(await within(step1).findByText('Empty folder')).toBeInTheDocument()
    expect(picker).toHaveBeenLastCalledWith({ id: 'chuno-album-picks', mode: 'readwrite', startIn: d.dir('Event') })
    expect(within(step1).getByText('Haldi/, Wedding/')).toBeInTheDocument()

    fireEvent.click(go)
    const done = screen.getByRole('region', { name: 'Done' })
    await waitFor(() => expect(within(done).getByText('copied').previousSibling).toHaveTextContent('2'))
    expect(within(done).getByText('not found').previousSibling).toHaveTextContent('1')
    expect(within(done).getByRole('list')).toHaveTextContent('HaldiDSC_0412.JPG')
    expect(within(screen.getByRole('region', { name: 'Copying' })).getByText('of 3').parentElement).toHaveTextContent('3 of 3')
    expect(d.dir('Album').snapshot()).toEqual({ 'Haldi/DSC 0001.jpg': 'haldi one', 'Wedding/DSC 0001.jpg': 'wedding one' })

    // Again: nothing is written, the copies are already there.
    ops.length = 0
    fireEvent.click(go)
    await waitFor(() => expect(within(done).getByText('already there').previousSibling).toHaveTextContent('2'))
    expect(ops).toEqual([])
    expect(d.dir('Album').snapshot()).toEqual({ 'Haldi/DSC 0001.jpg': 'haldi one', 'Wedding/DSC 0001.jpg': 'wedding one' })
  })

  it('refuses a destination inside the event folder', async () => {
    const d = disk({ 'Event/01_Haldi/DSC 0001.jpg': 'haldi one', 'Event/picks/': '' })
    open()
    const step1 = await screen.findByRole('region', { name: 'Choose folders' })
    choose(d.dir('Event'), d.dir('Event/picks'))
    fireEvent.click(within(step1).getByRole('button', { name: /Choose the event folder/ }))
    await within(step1).findByText('1 function · 1 photo found')
    fireEvent.click(within(step1).getByRole('button', { name: /Choose a folder/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That folder is inside the event folder.')
    expect(within(step1).getByRole('button', { name: 'Copy 3 picks' })).toBeDisabled()
  })

  it('says to use Chrome or Edge in other browsers', async () => {
    vi.stubGlobal('showDirectoryPicker', undefined)
    open()
    expect(await screen.findByText('Open this page in Chrome or Edge on a computer to copy picks automatically.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Copy/ })).not.toBeInTheDocument()
  })
})
