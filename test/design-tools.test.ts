import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TOOL_KEYS, TOOL_LABELS, type Tool, shapeFromDrag } from '../src/renderer/src/design/tools'
import { apply, invert } from '../src/renderer/src/design/selection'

// The drawing tools' pure part: which key picks which tool, and the shape a drag (or a click) draws.

const same = (p: [number, number]) => p
const none = { shift: false, alt: false }
const box = (s: { props: Record<string, unknown> }) => [s.props.x, s.props.y, s.props.width, s.props.height]

test('a rectangle drag draws the box between its corners, with the default fill', () => {
  const s = shapeFromDrag('rect', [10, 10], [110, 60], none, same)
  assert.equal(s.type, 'rect')
  assert.deepEqual(box(s), [10, 10, 100, 50])
  assert.equal(s.props.fill, '#d9d9d9')
})

test('dragging up and to the left still draws from the upper left corner', () => {
  assert.deepEqual(box(shapeFromDrag('rect', [110, 60], [10, 10], none, same)), [10, 10, 100, 50])
})

test('Shift keeps a rectangle square, growing toward the pointer', () => {
  assert.deepEqual(box(shapeFromDrag('rect', [10, 10], [110, 60], { shift: true, alt: false }, same)), [10, 10, 100, 100])
  assert.deepEqual(box(shapeFromDrag('rect', [110, 60], [10, 10], { shift: true, alt: false }, same)), [10, -40, 100, 100])
})

test('Alt draws from the center', () => {
  assert.deepEqual(box(shapeFromDrag('rect', [100, 100], [150, 120], { shift: false, alt: true }, same)), [50, 80, 100, 40])
})

test('Shift and Alt together draw a square from the center', () => {
  assert.deepEqual(box(shapeFromDrag('ellipse', [100, 100], [150, 120], { shift: true, alt: true }, same)), [50, 50, 100, 100])
})

test('a click with no drag makes a 100 x 100 shape centered on it', () => {
  const s = shapeFromDrag('ellipse', [200, 200], [200, 200], none, same)
  assert.equal(s.type, 'ellipse')
  assert.deepEqual(box(s), [150, 150, 100, 100])
  assert.equal(s.props.fill, '#d9d9d9')
})

test('a line drag runs corner to corner of its box, black and 2 wide', () => {
  const s = shapeFromDrag('line', [0, 0], [100, 40], none, same)
  assert.equal(s.type, 'line')
  assert.deepEqual(box(s), [0, 0, 100, 40])
  assert.equal(s.props.stroke, '#000000')
  assert.equal(s.props.strokeWidth, 2)
  assert.equal(s.props.scaleY, undefined)
})

test('a line drawn up and to the right is a down-right box flipped', () => {
  const s = shapeFromDrag('line', [0, 40], [100, 0], none, same)
  assert.deepEqual(box(s), [0, 0, 100, 40])
  assert.equal(s.props.scaleY, -1)
})

test('a line drawn up and to the left is the same line as down and to the right', () => {
  const s = shapeFromDrag('line', [100, 40], [0, 0], none, same)
  assert.deepEqual(box(s), [0, 0, 100, 40])
  assert.equal(s.props.scaleY, undefined)
})

test('Shift turns a line to the nearest 45 degrees, keeping its length', () => {
  // 38.7 degrees is nearer 45 than 0
  const d = shapeFromDrag('line', [0, 0], [100, 80], { shift: true, alt: false }, same)
  const side = Math.round((Math.hypot(100, 80) / Math.SQRT2) * 100) / 100
  assert.deepEqual(box(d), [0, 0, side, side])
  // 21.8 degrees is nearer 0
  const h = shapeFromDrag('line', [0, 0], [100, 40], { shift: true, alt: false }, same)
  assert.deepEqual(box(h), [0, 0, Math.round(Math.hypot(100, 40) * 100) / 100, 0])
  // 80 degrees is nearer 90
  const v = shapeFromDrag('line', [0, 0], [20, 110], { shift: true, alt: false }, same)
  assert.equal(v.props.width, 0)
})

test('Alt draws a line out from its start both ways', () => {
  assert.deepEqual(box(shapeFromDrag('line', [50, 50], [80, 60], { shift: false, alt: true }, same)), [20, 40, 60, 20])
})

test('a click makes a line 100 long to the right', () => {
  assert.deepEqual(box(shapeFromDrag('line', [30, 70], [30, 70], none, same)), [30, 70, 100, 0])
})

test('coordinates are rounded to 0.01', () => {
  const s = shapeFromDrag('rect', [10.123456, 10.987654], [110.5551, 60.4449], none, same)
  assert.deepEqual(box(s), [10.12, 10.99, 100.43, 49.46])
})

test('inside a group turned 90 degrees the box is in the group space', () => {
  // a group turned a quarter about its center (50,50): its outer matrix is that rotation
  const r = (90 * Math.PI) / 180
  const [cos, sin] = [Math.cos(r), Math.sin(r)]
  const m: [number, number, number, number, number, number] = [cos, sin, -sin, cos, 50 - (cos * 50 - sin * 50), 50 - (sin * 50 + cos * 50)]
  const inv = invert(m)!
  // on screen a 40 wide, 20 tall drag; in the group's space that is 20 wide and 40 tall
  const s = shapeFromDrag('rect', [30, 40], [70, 60], none, p => apply(inv, p))
  assert.deepEqual(box(s).map(v => Math.round((v as number) * 100) / 100), [40, 30, 20, 40])
})

test('the keys and labels', () => {
  assert.equal(TOOL_KEYS.r, 'rect')
  const keys: Record<string, Tool> = { v: 'select', o: 'ellipse', l: 'line', p: 'pen', t: 'text', x: 'connector', i: 'eyedropper', h: 'hand' }
  for (const [k, t] of Object.entries(keys)) assert.equal(TOOL_KEYS[k], t)
  assert.equal(TOOL_LABELS.rect, 'Rectangle (R)')
  assert.equal(TOOL_LABELS.image, 'Picture (Ctrl+Shift+K)')
  assert.equal(Object.keys(TOOL_LABELS).length, 10)
})
