import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPalette, dither, flatten, frameDelays, GifWriter } from '../src/shared/design/gif'

test('frame delays carry rounding in hundredths of a second', () => {
  assert.deepEqual(frameDelays(30, 3), [3, 4, 3])
  assert.deepEqual(frameDelays(25, 2), [4, 4])
  assert.deepEqual(frameDelays(50, 1), [2])
  assert.equal(frameDelays(30, 300).reduce((sum, delay) => sum + delay, 0), 1000)
})

test('flatten uses a binary alpha threshold and composites visible pixels against the matte', () => {
  const input = new Uint8ClampedArray([255, 0, 0, 127, 255, 0, 0, 128])
  const matte: [number, number, number] = [0, 0, 255]
  const transparent = flatten(input, matte, true)
  assert.deepEqual([...transparent], [0, 0, 0, 0, 128, 0, 127, 255])
  assert.deepEqual([...flatten(input, matte, false)], [127, 0, 128, 255, 128, 0, 127, 255])
  assert.deepEqual([...input], [255, 0, 0, 127, 255, 0, 0, 128])

  const palette = buildPalette([transparent], true)
  assert.equal(palette.length, 256 * 3)
  assert.deepEqual([...palette.slice(-3)], [0, 0, 0])
  assert.deepEqual([...dither(transparent, 2, 1, palette, 255)], [255, 0])
  assert.deepEqual([...dither(new Uint8ClampedArray([0, 0, 0, 255]), 1, 1, palette, 255)], [0])
  const empty = new Uint8ClampedArray(4)
  assert.deepEqual([...dither(empty, 1, 1, buildPalette([empty], true), 255)], [255])
})

test('palette sampling uses every fourth opaque pixel across sample boundaries beyond four million pixels', () => {
  const first = new Uint8ClampedArray([255, 0, 0, 255])
  const rest = new Uint8ClampedArray(4_000_000 * 4)
  for (let pixel = 0; pixel < 4_000_000; pixel++) {
    rest[pixel * 4 + (pixel % 4 === 3 ? 2 : 1)] = 255
    rest[pixel * 4 + 3] = 255
  }
  const palette = buildPalette([first, rest], false)
  assert.deepEqual([...dither(new Uint8ClampedArray([0, 0, 255, 255, 255, 0, 0, 255]), 2, 1, palette, null)]
    .map(index => [...palette.slice(index * 3, index * 3 + 3)]), [[0, 0, 255], [255, 0, 0]])
  assert.equal(palette.length, 6)
})

test('GIF streams full frames using one global palette and optional looping', () => {
  const red = new Uint8ClampedArray(Array.from({ length: 16 }, () => [255, 0, 0, 255]).flat())
  const blue = new Uint8ClampedArray(Array.from({ length: 16 }, () => [0, 0, 255, 255]).flat())
  const palette = buildPalette([red, blue], false)
  const indexes = dither(red, 4, 4, palette, null)
  const blueIndexes = dither(blue, 4, 4, palette, null)
  for (const loop of [true, false]) {
    const writer = new GifWriter(4, 4, palette, loop, null)
    writer.frame(indexes, 3)
    writer.frame(blueIndexes, 4)
    const bytes = Buffer.from(writer.finish())
    assert.equal(bytes.toString('ascii', 0, 6), 'GIF89a')
    assert.equal(bytes.readUInt16LE(6), 4)
    assert.equal(bytes.readUInt16LE(8), 4)
    assert.ok(bytes[10] & 0x80)
    assert.deepEqual([...bytes.subarray(13, 13 + palette.length)], [...palette])

    let position = 13 + 3 * (2 << (bytes[10] & 7))
    if (loop) {
      assert.equal(bytes.toString('ascii', position + 3, position + 14), 'NETSCAPE2.0')
      assert.equal(bytes.readUInt16LE(position + 16), 0)
      position += 19
    }
    for (const delay of [3, 4]) {
      assert.deepEqual([...bytes.subarray(position, position + 3)], [0x21, 0xf9, 4])
      assert.equal(bytes.readUInt16LE(position + 4), delay)
      position += 8
      assert.equal(bytes[position], 0x2c)
      assert.equal(bytes[position + 9] & 0x80, 0)
      position += 11
      while (bytes[position]) position += 1 + bytes[position]
      position++
    }
    assert.equal(bytes[position], 0x3b)
    assert.equal(bytes.length, position + 1)
  }
})

test('serpentine dithering improves the 8 by 8 block averages of a grayscale gradient', () => {
  const levels = [0, 36, 73, 109, 146, 182, 219, 255]
  const palette = Uint8Array.from(levels.flatMap(level => [level, level, level]))
  const rgba = new Uint8ClampedArray(64 * 64 * 4)
  for (let i = 0; i < 64 * 64; i++) {
    const level = Math.round((i % 64) * 255 / 63)
    rgba.set([level, level, level, 255], i * 4)
  }
  const nearest = Uint8Array.from({ length: 64 * 64 }, (_, i) => Math.round(rgba[i * 4] * 7 / 255))
  const dithered = dither(rgba, 64, 64, palette, null)
  function meanBlockError(indexes: Uint8Array): number {
    let error = 0
    for (let y = 0; y < 64; y += 8) {
      for (let x = 0; x < 64; x += 8) {
        let total = 0
        for (let dy = 0; dy < 8; dy++) {
          for (let dx = 0; dx < 8; dx++) {
            const i = (y + dy) * 64 + x + dx
            total += levels[indexes[i]] - rgba[i * 4]
          }
        }
        error += Math.abs(total) / 64
      }
    }
    return error / 64
  }
  assert.ok(meanBlockError(dithered) < meanBlockError(nearest))
})

test('a sparse opaque line outside the source stride still supplies its color to the palette', () => {
  const width = 2004
  const height = 2000
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    pixels.set([255, 0, 0, 255], (y * width + 1) * 4)
  }
  const palette = buildPalette([pixels], true)
  assert.deepEqual([...palette.subarray(0, 3)], [255, 0, 0])
  const row = dither(pixels.subarray(0, width * 4), width, 1, palette, 255)
  assert.deepEqual([...row.subarray(0, 3)], [255, 0, 255])
})
