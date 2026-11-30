import * as gifenc from 'gifenc'

// Load this module with import() from the look window when exporting a GIF.
const entry = gifenc.default
const { GIFEncoder, quantize } = typeof entry === 'function'
  ? { GIFEncoder: gifenc.GIFEncoder, quantize: gifenc.quantize }
  : entry

export function frameDelays(fps: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => Math.round((i + 1) * 100 / fps) - Math.round(i * 100 / fps))
}

export function flatten(
  rgba: Uint8ClampedArray, matte: [number, number, number], transparent: boolean
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(rgba.length)
  for (let i = 0; i < rgba.length; i += 4) {
    if (transparent && rgba[i + 3] < 128) continue
    const alpha = rgba[i + 3] / 255
    for (let channel = 0; channel < 3; channel++) {
      pixels[i + channel] = Math.round(rgba[i + channel] * alpha + matte[channel] * (1 - alpha))
    }
    pixels[i + 3] = 255
  }
  return pixels
}

export function buildPalette(samples: Uint8ClampedArray[], transparent: boolean): Uint8Array {
  const pixelCount = samples.reduce((total, sample) => total + sample.length / 4, 0)
  const stride = pixelCount > 4_000_000 ? 4 : 1
  const pixels = new Uint8Array(Math.ceil(pixelCount / stride) * 4)
  let opaqueCount = 0
  let written = 0
  for (const sample of samples) {
    for (let i = 0; i < sample.length; i += 4) {
      if (sample[i + 3] !== 255) continue
      // Count only opaque pixels to avoid skipping thin artwork between source columns.
      const position = opaqueCount++
      if (position % stride !== 0) continue
      pixels[written++] = sample[i]
      pixels[written++] = sample[i + 1]
      pixels[written++] = sample[i + 2]
      pixels[written++] = 255
    }
  }

  // gifenc reads the whole backing buffer, so a subarray would include unused pixels.
  const opaque = written === pixels.length ? pixels : pixels.slice(0, written)
  const colors = written ? quantize(opaque, 255) : [[0, 0, 0]]
  const palette = new Uint8Array((transparent ? 256 : colors.length) * 3)
  // Duplicate an existing color in unused slots and leave the last index black.
  for (let i = 0; i < palette.length / 3 - Number(transparent); i++) {
    palette.set(colors[i] ?? colors[0], i * 3)
  }
  return palette
}

function nearestColor(r: number, g: number, b: number, palette: Uint8Array, transparentIndex: number | null): number {
  let nearest = 0
  let distance = Infinity
  for (let i = 0; i < palette.length / 3; i++) {
    if (i === transparentIndex) continue
    const red = r - palette[i * 3]
    const green = g - palette[i * 3 + 1]
    const blue = b - palette[i * 3 + 2]
    const squared = red * red + green * green + blue * blue
    if (squared < distance) {
      nearest = i
      distance = squared
      if (distance === 0) break
    }
  }
  return nearest
}

function channelValue(value: number): number {
  return Math.round(Math.max(0, Math.min(255, value)))
}

export function dither(
  rgba: Uint8ClampedArray, width: number, height: number, palette: Uint8Array, transparentIndex: number | null
): Uint8Array {
  const indexes = new Uint8Array(width * height)
  const cachedRgb = new Int32Array(1 << 15).fill(-1)
  const cachedIndex = new Uint8Array(1 << 15)
  // The padding absorbs error falling off the left and right edges.
  let row = new Float32Array((width + 2) * 3)
  let nextRow = new Float32Array(row.length)
  const corrected = new Uint8Array(3)

  for (let y = 0; y < height; y++) {
    const direction = y % 2 === 0 ? 1 : -1
    for (let column = 0; column < width; column++) {
      const x = direction === 1 ? column : width - 1 - column
      const pixel = y * width + x
      if (transparentIndex !== null && rgba[pixel * 4 + 3] < 128) {
        indexes[pixel] = transparentIndex
        continue
      }

      const slot = (x + 1) * 3
      for (let channel = 0; channel < 3; channel++) {
        corrected[channel] = channelValue(rgba[pixel * 4 + channel] + row[slot + channel])
      }
      const [red, green, blue] = corrected
      const key = ((red >> 3) << 10) | ((green >> 3) << 5) | (blue >> 3)
      const rgb = (red << 16) | (green << 8) | blue
      // Distinct RGB values in the same 5-bit bucket can have different nearest colors.
      if (cachedRgb[key] !== rgb) {
        cachedRgb[key] = rgb
        cachedIndex[key] = nearestColor(red, green, blue, palette, transparentIndex)
      }
      const index = cachedIndex[key]
      indexes[pixel] = index

      const step = direction * 3
      for (let channel = 0; channel < 3; channel++) {
        const error = (corrected[channel] - palette[index * 3 + channel]) / 16
        const pos = slot + channel
        row[pos + step] += error * 7
        nextRow[pos - step] += error * 3
        nextRow[pos] += error * 5
        nextRow[pos + step] += error
      }
    }
    const previousRow = row
    row = nextRow
    nextRow = previousRow
    nextRow.fill(0)
  }
  return indexes
}

export class GifWriter {
  private readonly encoder = GIFEncoder()
  private globalPalette: number[][] | undefined

  constructor(
    private readonly width: number, private readonly height: number, palette: Uint8Array,
    private readonly loop: boolean, private readonly transparentIndex: number | null
  ) {
    this.globalPalette = Array.from({ length: palette.length / 3 }, (_, i) => Array.from(palette.subarray(i * 3, i * 3 + 3)))
  }

  frame(indexes: Uint8Array, delay: number): void {
    this.encoder.writeFrame(indexes, this.width, this.height, {
      palette: this.globalPalette,
      repeat: this.loop ? 0 : -1,
      transparent: this.transparentIndex !== null,
      transparentIndex: this.transparentIndex ?? 0,
      delay: delay * 10
    })
    this.globalPalette = undefined
  }

  finish(): Uint8Array {
    this.encoder.finish()
    return this.encoder.bytes()
  }
}
