import { createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigContext, FALLBACK_CONFIG } from '../config'
import { DEFAULT_WATERMARK, type WatermarkSettings } from '../watermark'
import { WatermarkedPhoto } from './WatermarkedPhoto'

// jsdom has no canvas and loads no images: record the drawing calls instead.
let calls: { fn: string; args: unknown[] }[] = []
function fakeContext() {
  return new Proxy(
    { measureText: (t: string) => ({ width: t.length * 6 }) },
    {
      get(target, prop: string) {
        if (prop in target) return target[prop as keyof typeof target]
        return (...args: unknown[]) => void calls.push({ fn: prop, args })
      },
      set: () => true,
    },
  )
}

class FakeImage {
  naturalWidth = 1200
  naturalHeight = 800
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  decoding = ''
  set src(_: string) {
    queueMicrotask(() => this.onload?.())
  }
}

beforeEach(() => {
  calls = []
  vi.stubGlobal('Image', FakeImage)
  vi.stubGlobal('Path2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext() as never)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const wm = (patch: Partial<WatermarkSettings> = {}): WatermarkSettings => ({ ...DEFAULT_WATERMARK, text: 'FRIEND STUDIOS', ...patch })

let n = 0
// A new link per test, so the shared image cache doesn't carry over.
const photo = () => `https://bucket.example/photo-${++n}.jpg`

describe('WatermarkedPhoto', () => {
  it('draws on a canvas and never renders an <img>', async () => {
    const { container } = render(<WatermarkedPhoto src={photo()} alt="Haldi 0042" lazy={false} settings={wm()} />)
    const box = screen.getByRole('img', { name: 'Haldi 0042' })
    expect(box.tagName).toBe('DIV')
    expect(box).toHaveClass('wm-photo')
    expect(container.querySelector('canvas')).toBeInTheDocument()
    await waitFor(() => expect(box).toHaveAttribute('data-loaded', 'true'))
    expect(container.querySelector('img')).toBeNull()
    expect(container.innerHTML).not.toContain('photo-')
    // The photo, then the mark and the text on top.
    await waitFor(() => expect(calls.some((c) => c.fn === 'fillText')).toBe(true))
    expect(calls.find((c) => c.fn === 'fillText')!.args[0]).toBe('FRIEND STUDIOS')
    expect(calls.findIndex((c) => c.fn === 'drawImage')).toBeLessThan(calls.findIndex((c) => c.fn === 'fillText'))
  })

  it('blocks the context menu (right-click, Android long-press) and dragging', () => {
    render(<WatermarkedPhoto src={photo()} alt="Photo" lazy={false} settings={wm()} />)
    const box = screen.getByRole('img', { name: 'Photo' })
    expect(box.style.userSelect).toBe('none')
    for (const ev of [createEvent.contextMenu(box), createEvent.dragStart(box)]) {
      fireEvent(box, ev)
      expect(ev.defaultPrevented).toBe(true)
    }
  })

  it('draws no watermark when the gallery has it off', async () => {
    const { getByRole } = render(<WatermarkedPhoto src={photo()} alt="Photo" lazy={false} watermark={false} settings={wm()} />)
    await waitFor(() => expect(getByRole('img')).toHaveAttribute('data-loaded', 'true'))
    await waitFor(() => expect(calls.filter((c) => c.fn === 'drawImage')).toHaveLength(1))
    expect(calls.some((c) => c.fn === 'fillText')).toBe(false)
  })

  it('repeats the watermark across the photo', async () => {
    render(<WatermarkedPhoto src={photo()} alt="Photo" lazy={false} settings={wm({ repeat: true, content: 'text' })} />)
    await waitFor(() => expect(calls.filter((c) => c.fn === 'fillText')).toHaveLength(16))
    expect(calls.filter((c) => c.fn === 'rotate')).toHaveLength(16)
  })

  it('uses the saved watermark from /api/config by default', async () => {
    const config = { ...FALLBACK_CONFIG, watermark: wm({ text: 'FROM CONFIG', content: 'text' }) }
    render(
      <ConfigContext.Provider value={config}>
        <WatermarkedPhoto src={photo()} alt="Photo" lazy={false} />
      </ConfigContext.Provider>,
    )
    await waitFor(() => expect(calls.find((c) => c.fn === 'fillText')?.args[0]).toBe('FROM CONFIG'))
  })

  it('waits until it is near the screen when lazy', async () => {
    let seen: ((e: { isIntersecting: boolean }[]) => void) | undefined
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
          seen = cb
        }
        observe() {}
        disconnect() {}
      },
    )
    const { getByRole } = render(<WatermarkedPhoto src={photo()} alt="Photo" settings={wm()} />)
    await Promise.resolve()
    expect(getByRole('img')).not.toHaveAttribute('data-loaded')
    seen!([{ isIntersecting: true }])
    await waitFor(() => expect(getByRole('img')).toHaveAttribute('data-loaded', 'true'))
  })
})
