// Makes the browser demo's sample photos (`make demo` serves them) from the
// Pexels photos credited in the README, and writes src/demo/photos.gen.ts.
//
//   node scripts/demo-photos.mjs <folder with chuno-pexels-<id>.jpg files>
//
// Needs cwebp (libwebp). Each photo gives three frames (the whole photo, a
// closer crop and a crop the other way round), copied at the app's sizes:
// 400 px for the grid and 1600 px for swiping, like the photographer's
// browser does (uploads.go). The copies are clean: no watermark.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const src = process.argv[2]
if (!src) {
  console.error('usage: node scripts/demo-photos.mjs <folder with chuno-pexels-<id>.jpg>')
  process.exit(2)
}
const web = path.resolve(import.meta.dirname, '..')
const out = path.join(web, 'demo-public/photos')

// The README's photo credits, by function.
const PHOTOS = [
  { id: 27960941, by: 'Kewal Nagda', function: 'Haldi' },
  { id: 35457633, by: 'Aalap Creation', function: 'Haldi' },
  { id: 7153785, by: 'Keyur Mali', function: 'Haldi' },
  { id: 8242700, by: 'Krishna Videotech', function: 'Mehendi' },
  { id: 25489380, by: 'Rahul Pandit', function: 'Mehendi' },
  { id: 10454182, by: 'Subhasish Baidya', function: 'Mehendi' },
  { id: 4128977, by: 'Rani Sahu', function: 'Wedding' },
  { id: 33417236, by: 'The Visionary Vows', function: 'Wedding' },
  { id: 38922738, by: 'STAR FILM PRODUCTION', function: 'Wedding' },
  { id: 19613670, by: 'Supriyo Raii', function: 'Reception' },
  { id: 35069916, by: 'Ankush Chaure', function: 'Reception' },
]
const FUNCTIONS = ['Haldi', 'Mehendi', 'Wedding', 'Reception']

/** A JPEG's size, from its SOF marker. */
function jpegSize(file) {
  const b = fs.readFileSync(file)
  for (let i = 2; i < b.length; ) {
    const marker = b[i + 1]
    const len = b.readUInt16BE(i + 2)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) }
    }
    i += 2 + len
  }
  throw new Error(`no size in ${file}`)
}

/** The three frames of a W×H photo: x, y, width, height. */
function frames(W, H) {
  const r = Math.round
  if (H > W) {
    return [
      [0, 0, W, H],
      [r(W * 0.1), r(H * 0.06), r(W * 0.8), r(H * 0.8)],
      [0, r(H * 0.16), W, r((W * 2) / 3)],
    ]
  }
  const pw = r((H * 2) / 3)
  return [
    [0, 0, W, H],
    [r(W * 0.125), r(H * 0.1), r(W * 0.75), r(H * 0.75)],
    [r((W - pw) / 2), 0, pw, H],
  ]
}

/** As copySize in gallerypage.go: the long edge at min(size, the original's). */
function copySize(w, h, size) {
  const long = Math.max(w, h)
  if (long <= size) return [w, h]
  return [Math.max(1, Math.floor((w * size + Math.floor(long / 2)) / long)), Math.max(1, Math.floor((h * size + Math.floor(long / 2)) / long))]
}

fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
const rows = []
for (const fn of FUNCTIONS) {
  const sources = PHOTOS.filter((p) => p.function === fn)
  let n = 0
  // Interleave, so the frames of one photo don't follow each other.
  for (let f = 0; f < 3; f++) {
    for (const p of sources) {
      const file = path.join(src, `chuno-pexels-${p.id}.jpg`)
      const { width: W, height: H } = jpegSize(file)
      const [x, y, w, h] = frames(W, H)[f]
      n++
      const name = `${fn.toLowerCase()}-${String(n).padStart(2, '0')}`
      const bytes = {}
      for (const [size, q] of [
        [400, 72],
        [1600, 80],
      ]) {
        const [cw, ch] = copySize(w, h, size)
        const dest = path.join(out, `${name}-${size}.webp`)
        execFileSync('cwebp', ['-quiet', '-q', String(q), '-metadata', 'none', '-crop', `${x}`, `${y}`, `${w}`, `${h}`, '-resize', `${cw}`, `${ch}`, file, '-o', dest])
        bytes[size] = fs.statSync(dest).size
      }
      rows.push({ name, function: fn, pexels: p.id, by: p.by, width: w, height: h, bytes400: bytes[400], bytes1600: bytes[1600] })
    }
  }
}

const ts = `// Made by scripts/demo-photos.mjs: don't edit. The browser demo's sample
// photos in demo-public/photos, free photos from Pexels (README → Photo credits).

export interface DemoPhoto {
  /** demo-public/photos/<name>-400.webp and -1600.webp */
  name: string
  function: string
  /** The photo's id on pexels.com. */
  pexels: number
  by: string
  /** This frame's size, as if it were the original. */
  width: number
  height: number
  bytes400: number
  bytes1600: number
}

export const DEMO_PHOTOS: DemoPhoto[] = ${JSON.stringify(rows, null, 2)}
`
fs.writeFileSync(path.join(web, 'src/demo/photos.gen.ts'), ts)
const total = rows.reduce((s, r) => s + r.bytes400 + r.bytes1600, 0)
console.log(`${rows.length} photos, ${(total / 1e6).toFixed(1)} MB`)
