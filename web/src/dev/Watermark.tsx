import type { CSSProperties } from 'react'
import { WatermarkedPhoto } from '../components/WatermarkedPhoto'
import { useConfig } from '../config'
import landscape from '../assets/sample-landscape.jpg'
import portrait from '../assets/sample-portrait.jpg'

// A gallery's worth of thumbnails until uploads (#11) and client pages (#17) land.
const PHOTOS = Array.from({ length: 12 }, (_, i) => ({ src: i % 3 === 1 ? portrait : landscape, name: `DSC_${4210 + i}` }))

const PAGE: CSSProperties = { maxWidth: 960, margin: '0 auto', padding: '24px 16px', display: 'flex', flexDirection: 'column', gap: 12 }
const GRID: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))', gap: 3 }
const THUMB: CSSProperties = { aspectRatio: '1' }

/**
 * A stand-in client page: thumbnails and one swipe-size photo, all through
 * WatermarkedPhoto with the saved watermark from /api/config. Dev only, like
 * the components page: production builds drop it.
 */
export default function WatermarkPreview() {
  const { watermark: wm, branding } = useConfig()
  return (
    <main style={PAGE}>
      <h1>Client photos · {branding.studioName}</h1>
      <p className="muted" data-testid="saved-watermark">
        Saved watermark: {wm.content}, {wm.repeat ? 'repeated' : wm.position}, {wm.size}, {wm.opacity}%, {wm.color}.
      </p>
      <section style={GRID} aria-label="Gallery with the watermark on">
        {PHOTOS.map((p) => (
          <WatermarkedPhoto key={p.name} src={p.src} alt={p.name} style={THUMB} />
        ))}
      </section>
      <h2>Swipe view</h2>
      <WatermarkedPhoto src={landscape} alt="DSC_4210 large" fit="contain" style={{ height: 'min(70vh, 560px)', background: '#000' }} />
      <h2>Gallery with the watermark off</h2>
      <section style={GRID} aria-label="Gallery with the watermark off">
        {PHOTOS.slice(0, 4).map((p) => (
          <WatermarkedPhoto key={p.name} src={p.src} alt={`${p.name} plain`} watermark={false} style={THUMB} />
        ))}
      </section>
    </main>
  )
}
