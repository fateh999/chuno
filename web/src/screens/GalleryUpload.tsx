import { useEffect, useState } from 'react'
import { AppShell } from '../components/navigation'
import { Card, EmptyState } from '../components/ui'
import { eventLabel, type Gallery } from '../galleries'
import { getJSON } from '../session'
import { GalleryHead } from './NewGallery'

/** "5 Dec 2026" */
const longDate = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * /galleries/<id>/upload, where "Create & add photos" lands. A stand-in: the
 * upload screen (#11) replaces it.
 */
export function GalleryUpload({ id, onLogout }: { id: string; onLogout: () => void }) {
  const [gallery, setGallery] = useState<Gallery | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    void getJSON<Gallery>(`/api/galleries/${encodeURIComponent(id)}`).then((res) => {
      if (!live) return
      if ('data' in res) setGallery(res.data)
      else setError(res.error.error)
    })
    return () => {
      live = false
    }
  }, [id])

  return (
    <AppShell active="galleries" onLogout={onLogout}>
      <GalleryHead
        title={gallery?.name ?? (error ? 'Gallery not found' : '')}
        sub={gallery ? `${eventLabel(gallery.eventType)} · ${longDate(gallery.eventDate)} · Draft` : undefined}
      />
      {gallery && (
        <Card>
          <EmptyState icon="upload" title="Add photos">
            The gallery is saved as a draft. Uploading photos from a folder comes in the next update.
          </EmptyState>
        </Card>
      )}
    </AppShell>
  )
}
