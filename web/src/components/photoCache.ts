// Loaded photos for WatermarkedPhoto, outside React so any screen can
// preload them.

// Decoded images by link, shared by every photo on the page. Links stay the
// same for hours, so going back to a grid draws at once.
const images = new Map<string, Promise<HTMLImageElement>>()
const MAX_IMAGES = 300

/** Loads an image without putting an <img> in the page. */
export function loadImage(url: string): Promise<HTMLImageElement> {
  let p = images.get(url)
  if (!p) {
    p = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      // No crossOrigin: the canvas may become "tainted", which only stops
      // reading its pixels back. WatermarkedPhoto never does.
      img.decoding = 'async'
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image failed to load'))
      img.src = url
    })
    p.catch(() => images.delete(url))
    images.set(url, p)
    if (images.size > MAX_IMAGES) images.delete(images.keys().next().value!)
  }
  return p
}

/**
 * Starts loading a photo so a WatermarkedPhoto showing it later draws at
 * once (the swipe screen preloads the next few).
 */
export function preloadPhoto(url: string) {
  void loadImage(url).catch(() => {})
}

/** Loads a photo; resolves once it can be drawn at once. */
export const loadPhoto = (url: string) => loadImage(url).then(() => undefined)
