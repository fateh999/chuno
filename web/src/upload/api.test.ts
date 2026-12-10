import { describe, expect, it, vi } from 'vitest'
import { uploadApi } from './api'
import { BlockedError } from './queue'

describe('upload API', () => {
  it('turns refusals into a message, and PUTs straight to the bucket', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/upload-links')) return new Response(JSON.stringify({ error: 'Uploads are paused.' }), { status: 409 })
      if (String(url).endsWith('/photos')) return new Response(JSON.stringify({ error: 'Only the studio owner can do that.' }), { status: 403 })
      return new Response('', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const api = uploadApi('g1', fetchMock)
    await expect(api.links([{ format: 'webp', sizes: [400, 1600], bytes: 10 }])).rejects.toEqual(new BlockedError('Uploads are paused.'))
    await expect(api.register([], true)).rejects.toThrow('The upload went wrong. Reload the page and try again.')
    await api.put('https://bucket.example/x/400.webp?X-Amz-Signature=1', new Blob(['x']), 'image/webp')
    expect(fetchMock).toHaveBeenLastCalledWith('https://bucket.example/x/400.webp?X-Amz-Signature=1', expect.objectContaining({ method: 'PUT', credentials: 'omit', headers: { 'Content-Type': 'image/webp' } }))
    vi.unstubAllGlobals()
  })
})
