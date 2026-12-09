import { decompressFrame, parseGIF } from 'gifuct-js'

export interface GifPlayback {
  canvas: HTMLCanvasElement
  duration: number
  readonly frameIndex: number
  paint: (elapsedMs: number) => void
  preview: (now: number) => void
}

export async function decodeGif(file: File): Promise<GifPlayback> {
  const bytes = await file.arrayBuffer()
  const signature = new TextDecoder().decode(bytes.slice(0, 6))
  if (signature !== 'GIF87a' && signature !== 'GIF89a') throw new Error('Invalid GIF')

  const gif = parseGIF(bytes)
  const { width, height } = gif.lsd
  const frames = gif.frames.filter((frame) => 'image' in frame)
  if (!width || !height || !frames.length) throw new Error('Invalid GIF')
  // Bound the decoded surface before allocating it, not just the compressed upload size.
  if (width > 4096 || height > 4096) throw new Error('GIF exceeds 4096 pixels per side')

  let duration = 0
  const ends = frames.map(({ image, gce }) => {
    const { left, top, width: w, height: h } = image.descriptor
    if (!w || !h || left + w > width || top + h > height) throw new Error('Invalid GIF frame bounds')
    const { minCodeSize } = image.data
    if (!(minCodeSize >= 1 && minCodeSize <= 8)) throw new Error('Invalid GIF code size')
    const delay = gce?.delay ?? 0
    duration += delay < 2 ? 100 : delay * 10
    return duration
  })

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  const patch = document.createElement('canvas')
  const patchCtx = patch.getContext('2d')
  if (!ctx || !patchCtx) throw new Error('Could not create GIF drawing surface')

  let current = -1
  let pixels: ImageData | undefined
  let previous: ImageData | undefined
  let previewStart: number | undefined
  const paint = (elapsedMs: number) => {
    const time = Math.max(0, elapsedMs) % duration
    const target = ends.findIndex((end) => time < end)
    if (target < current) {
      ctx.clearRect(0, 0, width, height)
      current = -1
      previous = undefined
    }
    while (current < target) {
      const outgoing = frames[current]
      if (outgoing) {
        const { left, top, width: w, height: h } = outgoing.image.descriptor
        const disposal = outgoing.gce?.extras.disposal
        if (disposal === 2) ctx.clearRect(left, top, w, h)
        if (disposal === 3 && previous) ctx.putImageData(previous, left, top)
      }

      const incoming = frames[++current]
      const decoded = decompressFrame(incoming, gif.gct, true)
      const { left, top, width: w, height: h } = decoded.dims
      previous = incoming.gce?.extras.disposal === 3 ? ctx.getImageData(left, top, w, h) : undefined
      if (!pixels || pixels.width !== w || pixels.height !== h) {
        patch.width = w
        patch.height = h
        pixels = patchCtx.createImageData(w, h)
      }
      pixels.data.set(decoded.patch)
      patchCtx.putImageData(pixels, 0, 0)
      // A transparent patch pixel leaves the composed canvas underneath unchanged.
      ctx.drawImage(patch, left, top)
    }
  }

  paint(0)
  return {
    canvas,
    duration: frames.length > 1 ? duration / 1000 : 0,
    get frameIndex() { return current },
    paint,
    preview(now) {
      previewStart ??= now
      paint(now - previewStart)
    },
  }
}
