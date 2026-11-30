import type { VideoOptions, VideoResult } from '../../../core/design/export'
import { frameTimes, noAnimation } from '../../../shared/design/animate'
import { fontsFor, type FontSource } from '../../../shared/design/fonts'
import { designToSvg } from '../../../shared/design/render'
import { parseColor } from '../../../shared/design/svgStyle'
import type { NoH264 } from '../../../shared/design/videoExport'
import type { DesignFile } from '../../../shared/design/types'
import { api } from '../lib'
import { drawSvg } from './raster'

export interface VideoJob extends VideoOptions { file: DesignFile }

/** Keep a bounded palette sample, striding over opaque pixels so thin artwork still contributes. */
function paletteSample(rgba: Uint8ClampedArray, capacity: number): Uint8ClampedArray {
  if (rgba.length <= capacity * 4) return rgba
  let count = 0
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 255) count++
  const stride = Math.max(1, Math.ceil(count / capacity))
  const sample = new Uint8ClampedArray(Math.ceil(count / stride) * 4)
  let seen = 0
  let written = 0
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3] !== 255 || seen++ % stride !== 0) continue
    sample.set(rgba.subarray(i, i + 4), written)
    written += 4
  }
  return sample
}

export function videoFonts(file: DesignFile): Promise<FontSource> {
  return api.designFallbackFont().then(fallback =>
    fontsFor(file.design, file.assets, ref => api.designFontBytes(ref).catch(() => null), fallback)
  )
}

async function videoPlan(job: VideoJob) {
  const { file } = job
  const board = file.design.artboards.find(a => a.id === job.artboard)
  if (!board) throw new Error(`There is no artboard ${job.artboard}.`)
  const animation = board.animation
  if (!animation) throw new Error(noAnimation(board))

  const gif = job.format === 'gif'
  const requestedWidth = job.width ?? board.width
  const requestedHeight = requestedWidth * board.height / board.width
  const mp4 = gif ? null : await import('../../../shared/design/mp4')
  const size = mp4?.videoSize(requestedWidth, requestedHeight) ?? {
    width: Math.max(1, Math.round(requestedWidth)), height: Math.max(1, Math.round(requestedHeight)), scaled: false
  }
  const { width, height } = size
  if (gif && Math.max(width, height) > 4096) throw new Error('A GIF can be at most 4096 px per side. Try a smaller --width.')

  const fps = gif ? job.fps ?? 25 : animation.fps
  const times = frameTimes(animation.duration, fps)
  const notes: string[] = []
  if (mp4) {
    if (!board.background) notes.push('MP4 is drawn over white where the artboard has no background.')
    if (size.scaled) notes.push('The video was made smaller to fit 3840 px.')
  }
  return { board, animation, gif, fps, times, size, mp4, notes }
}

function videoDrawing(file: DesignFile, plan: Awaited<ReturnType<typeof videoPlan>>, fonts: FontSource) {
  const { width, height } = plan.size
  const { board, gif, times, size } = plan
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', gif ? { willReadFrequently: true } : undefined)
  if (!context) {
    canvas.width = 0
    canvas.height = 0
    throw new Error(`There isn't enough memory to draw a ${width} x ${height} px image. Try a smaller size.`)
  }
  const draw = async (index: number) => {
    const svg = designToSvg(file.design, board.id, {
      fonts, assets: file.assets, mode: 'raster', size, seconds: times[index]
    })
    context.clearRect(0, 0, width, height)
    await drawSvg(svg, context, width, height)
    if (!gif) {
      context.globalCompositeOperation = 'destination-over'
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, width, height)
      context.globalCompositeOperation = 'source-over'
    }
    return canvas
  }

  const close = () => {
    canvas.width = 0
    canvas.height = 0
  }
  return { draw, close, context }
}

export async function renderFrames(job: VideoJob, fonts: FontSource) {
  const plan = await videoPlan(job)
  const { size, fps, times, notes } = plan
  async function* pngs() {
    const { draw, close } = videoDrawing(job.file, plan, fonts)
    try {
      for (let i = 0; i < times.length; i++) {
        const canvas = await draw(i)
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
          png => png ? resolve(png) : reject(new Error("Couldn't make a PNG frame.")), 'image/png'
        ))
        yield new Uint8Array(await blob.arrayBuffer())
      }
    } finally {
      close()
    }
  }
  return { size, fps, notes, frames: pngs() }
}

export async function renderVideo(job: VideoJob, preparedFonts?: FontSource): Promise<VideoResult | NoH264> {
  const plan = await videoPlan(job)
  const { board, animation, size, fps, times, mp4, notes } = plan
  const { width, height } = size
  const fonts = preparedFonts ?? await videoFonts(job.file)
  const { draw, close, context } = videoDrawing(job.file, plan, fonts)
  try {
    if (mp4) {
      const bytes = await mp4.encodeMp4(size, fps, times.length, draw)
      if (!bytes) return { noH264: true }
      return { bytes, notes }
    }

    const { GifWriter, buildPalette, dither, flatten, frameDelays } = await import('../../../shared/design/gif')
    const [r, g, b] = parseColor(job.matte ?? '#ffffff') ?? [255, 255, 255]
    const transparent = !board.background
    const transparentIndex = transparent ? 255 : null
    const readPixels = () => flatten(context.getImageData(0, 0, width, height).data, [r, g, b], transparent)

    // Sample the first and last frames and evenly spaced times between them.
    const count = Math.min(8, times.length)
    const samples: Uint8ClampedArray[] = []
    for (let i = 0; i < count; i++) {
      await draw(count === 1 ? 0 : Math.round(i * (times.length - 1) / (count - 1)))
      samples.push(paletteSample(readPixels(), Math.floor(4_000_000 / count)))
    }
    const palette = buildPalette(samples, transparent)
    samples.length = 0
    const writer = new GifWriter(width, height, palette, animation.loop, transparentIndex)
    const delays = frameDelays(fps, times.length)
    for (const [index, delay] of delays.entries()) {
      await draw(index)
      writer.frame(dither(readPixels(), width, height, palette, transparentIndex), delay)
    }
    notes.push('The GIF uses one palette of 256 colors, so gradients are dithered.')
    if (transparent) notes.push('Transparency in a GIF is on or off.')
    return { bytes: writer.finish(), notes }
  } finally {
    close()
  }
}
