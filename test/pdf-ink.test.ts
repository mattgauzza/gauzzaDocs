import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inkColor } from '../src/renderer/src/pdf/markup'

type Px = [number, number, number]
const white: Px = [255, 255, 255]
const dist = (p: Px) => Math.hypot(p[0] - white[0], p[1] - white[1], p[2] - white[2])
const many = (p: Px, n: number): Px[] => Array.from({ length: n }, () => p)

test("small black text's soft grey edges don't make it lighter", () => {
  // a few dark-grey cores, many blended edge pixels
  const pixels = [...many([40, 40, 40], 30), ...many([120, 120, 120], 60), ...many([200, 200, 200], 80)]
  assert.equal(inkColor(pixels, dist), '#000000')
})

test('a colored rule through the line does not tint the text', () => {
  const pixels = [...many([30, 30, 30], 120), ...many([230, 30, 30], 40), ...many([150, 150, 150], 60)]
  assert.equal(inkColor(pixels, dist), '#000000')
})

test('colored text keeps its color', () => {
  const pixels = [...many([20, 60, 200], 100), ...many([140, 160, 230], 80)]
  const c = inkColor(pixels, dist)
  const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))
  assert.ok(b > 150 && r < 80, c)
})

test('an empty box is black', () => {
  assert.equal(inkColor(many([250, 250, 250], 10), dist), '#000000')
})
