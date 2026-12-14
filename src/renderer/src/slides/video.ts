import type { NoH264 } from '../../../shared/design/videoExport'
import { frameAt, gifFrames, mp4FrameCount, type SlideFrame, type SlideVideoPlan } from '../../../shared/slides/video'

/**
 * Encodes a deck's slide pictures (PNG, one per slide, captured in the look window at the plan's size) as a GIF or an
 * MP4, fading one slide into the next. Runs in the look window: it has a canvas and, where the PC has H.264, WebCodecs.
 */
export async function encodeSlideVideo(
  pngs: Uint8Array[], plan: SlideVideoPlan, noH264 = false
): Promise<{ bytes: Uint8Array; notes: string[] } | NoH264> {
  if (pngs.length !== plan.slides.length) throw new Error('A slide picture is missing.')
  const { width, height } = plan
  const pictures = await Promise.all(pngs.map(png => createImageBitmap(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }))))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const gif = plan.format === 'gif'
  const context = canvas.getContext('2d', gif ? { willReadFrequently: true } : undefined)
  const close = () => {
    for (const p of pictures) p.close()
    canvas.width = 0
    canvas.height = 0
  }
  if (!context) {
    close()
    throw new Error(`There isn't enough memory to draw a ${width} x ${height} px video. Try a smaller width.`)
  }
  const draw = (frame: SlideFrame) => {
    context.globalAlpha = 1
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(pictures[frame.a], 0, 0, width, height)
    if (frame.b !== undefined && frame.t > 0) {
      context.globalAlpha = frame.t
      context.drawImage(pictures[frame.b], 0, 0, width, height)
      context.globalAlpha = 1
    }
    return canvas
  }
  try {
    if (!gif) {
      if (noH264) return { noH264: true }
      const { encodeMp4 } = await import('../../../shared/design/mp4')
      const count = mp4FrameCount(plan)
      const bytes = await encodeMp4({ width, height }, plan.fps, count, index => draw(frameAt(plan, index / plan.fps)))
      return bytes ? { bytes, notes: [] } : { noH264: true }
    }

    const { GifWriter, buildPalette, dither } = await import('../../../shared/design/gif')
    const pixels = () => context.getImageData(0, 0, width, height).data
    // One palette for the whole GIF, from every slide (fades blend colors the slides already have).
    const budget = Math.floor(4_000_000 / pictures.length)
    const samples = pictures.map((_, a) => {
      draw({ a, t: 0 })
      return sample(pixels(), budget)
    })
    function sample(rgba: Uint8ClampedArray, capacity: number) {
      if (rgba.length <= capacity * 4) return rgba.slice()
      const stride = Math.ceil(rgba.length / 4 / capacity)
      const out = new Uint8ClampedArray(Math.ceil(rgba.length / 4 / stride) * 4)
      for (let i = 0, o = 0; i < rgba.length; i += stride * 4, o += 4) out.set(rgba.subarray(i, i + 4), o)
      return out
    }
    const palette = buildPalette(samples, false)
    samples.length = 0
    const writer = new GifWriter(width, height, palette, true, null)
    for (const frame of gifFrames(plan)) {
      draw(frame)
      writer.frame(dither(pixels(), width, height, palette, null), frame.delay)
    }
    return { bytes: writer.finish(), notes: ['The GIF uses one palette of 256 colors, so photos and gradients are dithered.'] }
  } finally {
    close()
  }
}
