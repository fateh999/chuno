import { describe, expect, it } from 'vitest'
import { POSITIONS } from '../watermark'
import { blockSize, fitPhoto, placeBlock, placementArea, tileCentres, watermarkSizes } from './watermarkLayout'

const LAND = { width: 600, height: 400 }
const PORT = { width: 400, height: 600 }
const BLOCK = { width: 100, height: 50 }

describe('placeBlock', () => {
  // [position, x, y] for a 100×50 watermark on a 600×400 photo: 4% from the
  // sides (24 px), 5% from the top and bottom (20 px), or centred.
  const want: [string, number, number][] = [
    ['top-left', 24, 20],
    ['top-center', 250, 20],
    ['top-right', 476, 20],
    ['middle-left', 24, 175],
    ['center', 250, 175],
    ['middle-right', 476, 175],
    ['bottom-left', 24, 330],
    ['bottom-center', 250, 330],
    ['bottom-right', 476, 330],
  ]
  it('covers all 9 spots', () => {
    expect(want.map(([p]) => p)).toEqual(POSITIONS)
  })
  it.each(want)('%s', (position, x, y) => {
    const at = placeBlock(position as (typeof POSITIONS)[number], LAND, BLOCK)
    expect(at.x).toBeCloseTo(x)
    expect(at.y).toBeCloseTo(y)
    // Always fully on the photo.
    expect(at.x).toBeGreaterThanOrEqual(0)
    expect(at.y).toBeGreaterThanOrEqual(0)
    expect(at.x + BLOCK.width).toBeLessThanOrEqual(LAND.width)
    expect(at.y + BLOCK.height).toBeLessThanOrEqual(LAND.height)
  })
  it.each(POSITIONS)('%s on a portrait photo keeps the same margins', (position) => {
    const at = placeBlock(position, PORT, BLOCK)
    const gaps = [at.x, PORT.width - at.x - BLOCK.width, at.y, PORT.height - at.y - BLOCK.height]
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(Math.min(PORT.width * 0.04, PORT.height * 0.05) - 1e-9)
  })
})

describe('watermarkSizes', () => {
  it('scales with the shorter side, so landscape and portrait match', () => {
    expect(watermarkSizes(LAND, { size: 'medium', repeat: false })).toEqual(watermarkSizes(PORT, { size: 'medium', repeat: false }))
    const [s, m, l] = (['small', 'medium', 'large'] as const).map((size) => watermarkSizes(LAND, { size, repeat: false }).mark)
    expect(s).toBeLessThan(m)
    expect(m).toBeLessThan(l)
    expect(m).toBeCloseTo(52)
  })
  it('makes repeated marks smaller', () => {
    expect(watermarkSizes(LAND, { size: 'medium', repeat: true }).mark).toBeCloseTo(52 * 0.7)
  })
  it('keeps text readable on a small thumbnail', () => {
    expect(watermarkSizes({ width: 100, height: 100 }, { size: 'small', repeat: false }).font).toBe(6)
  })
})

describe('blockSize', () => {
  const sizes = { mark: 50, font: 12, letterSpacing: 2, gap: 5 }
  it('stacks the logo over the text', () => {
    expect(blockSize(sizes, 'both', 120)).toEqual({ width: 120, height: 67 })
    expect(blockSize(sizes, 'both', 30)).toEqual({ width: 50, height: 67 })
    expect(blockSize(sizes, 'logo', 120)).toEqual({ width: 50, height: 50 })
    expect(blockSize(sizes, 'text', 120)).toEqual({ width: 120, height: 12 })
  })
})

describe('tileCentres (repeat across photo)', () => {
  it.each([LAND, PORT])('places 16 marks around the centre, reaching every corner of %o', (photo) => {
    const c = tileCentres(photo)
    expect(c).toHaveLength(16)
    const mean = c.reduce((a, p) => ({ x: a.x + p.x / 16, y: a.y + p.y / 16 }), { x: 0, y: 0 })
    expect(mean.x).toBeCloseTo(photo.width / 2)
    expect(mean.y).toBeCloseTo(photo.height / 2)
    // Every quarter of the photo has marks on it.
    for (const [qx, qy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ]) {
      const inQuarter = c.filter(
        (p) =>
          p.x >= (qx * photo.width) / 2 &&
          p.x < ((qx + 1) * photo.width) / 2 &&
          p.y >= (qy * photo.height) / 2 &&
          p.y < ((qy + 1) * photo.height) / 2,
      )
      expect(inQuarter.length).toBeGreaterThan(0)
    }
  })
  it('turns the grid by -24°', () => {
    const [a, b] = tileCentres(LAND)
    // Neighbours in a row climb to the right.
    expect((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI).toBeCloseTo(-24)
  })
})

describe('fitPhoto', () => {
  it('cover fills the box and crops', () => {
    expect(fitPhoto({ width: 1200, height: 800 }, { width: 100, height: 100 }, 'cover')).toEqual({
      x: -25,
      y: 0,
      width: 150,
      height: 100,
    })
  })
  it('contain shows the whole photo', () => {
    const at = fitPhoto({ width: 1200, height: 800 }, { width: 100, height: 100 }, 'contain')
    expect([at.x, at.y, at.width, at.height].map((v) => +v.toFixed(3))).toEqual([0, 16.667, 100, 66.667])
  })
})

describe('placementArea (keep clear of a caption)', () => {
  it('ends a tall photo above the caption', () => {
    // A portrait photo fills a 700 px card; the caption takes its last 60 px.
    expect(placementArea({ width: 400, height: 700 }, 0, 700, 60)).toEqual({ width: 400, height: 640 })
  })
  it('leaves a photo that ends above the caption alone', () => {
    // A landscape photo letterboxed in the middle of the card.
    expect(placementArea({ width: 400, height: 260 }, 220, 700, 60)).toEqual({ width: 400, height: 260 })
  })
  it('trims only the part under the caption', () => {
    expect(placementArea({ width: 400, height: 500 }, 200, 700, 60)).toEqual({ width: 400, height: 440 })
  })
  it('uses the whole photo when too little would be left', () => {
    expect(placementArea({ width: 400, height: 100 }, 600, 700, 60)).toEqual({ width: 400, height: 100 })
  })
  it('changes nothing with no caption', () => {
    expect(placementArea({ width: 400, height: 700 }, 0, 700, 0)).toEqual({ width: 400, height: 700 })
  })
  it('lifts a bottom watermark above the caption', () => {
    const y = placeBlock('bottom-right', placementArea({ width: 400, height: 700 }, 0, 700, 60), BLOCK).y
    expect(y + BLOCK.height).toBeLessThanOrEqual(640)
  })
})
