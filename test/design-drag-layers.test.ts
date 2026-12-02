import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LayerPart } from '../src/shared/design/render'
import type { Artboard, Layer } from '../src/shared/design/types'
import { splitForDrag } from '../src/renderer/src/design/dragLayers'

// Task 5b: while layers are dragged, the board keeps what's below them still, the moving layers draw on their own, and
// what's above them draws over those. Pure: which parts go where, at any depth.

const leaf = (key: string): LayerPart => ({ key, html: `<path id="l-${key}" d="M0 0"/>`, box: { x: 0, y: 0, w: 1, h: 1 } })
/** A group as the renderer draws one: its own wrapper (a clip here), with `before` (a soft mask's layer) apart. */
function group(key: string, kids: LayerPart[], before: LayerPart[] = []): LayerPart {
  const mask = before.length ? `<mask id="m-${key}">${before.map(k => k.html).join('')}</mask>` : ''
  return {
    key, box: { x: 0, y: 0, w: 1, h: 1 }, children: [...before, ...kids],
    html: `<g id="l-${key}" clip-path="url(#c-${key})"><defs><clipPath id="c-${key}"/>${mask}</defs><g mask="url(#m-${key})">${kids.map(k => k.html).join('')}</g></g>`
  }
}
const keys = (ps: LayerPart[]) => ps.map(p => p.key)
const html = (ps: LayerPart[]) => ps.map(p => p.html).join('')

test('top-level layers: those before the first moving one stay below, the rest go above', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(leaf)
  const s = splitForDrag([a, b, c, d], new Set(['c']))
  assert.deepEqual([keys(s.below), keys(s.moving), keys(s.above)], [['a', 'b'], ['c'], ['d']])
  // untouched parts come back as the same objects
  assert.equal(s.below[0], a)
  assert.equal(s.moving[0], c)
  assert.equal(s.above[0], d)
  assert.deepEqual(s.lifted, ['c', 'd'])
})

test('several moving layers draw together; what lies between them goes above', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(leaf)
  const s = splitForDrag([a, b, c, d], new Set(['a', 'c']))
  assert.deepEqual([keys(s.below), keys(s.moving), keys(s.above)], [[], ['a', 'c'], ['b', 'd']])
  assert.deepEqual(s.lifted, ['a', 'b', 'c', 'd'])
})

test('nothing moving: everything stays below as it is', () => {
  const parts = [leaf('a'), group('G', [leaf('x')])]
  const s = splitForDrag(parts, new Set(['nope']))
  assert.deepEqual([s.below, s.moving, s.above, s.lifted], [parts, [], [], []])
})

test('a moving group goes whole', () => {
  const g = group('G', [leaf('x'), leaf('y')])
  const s = splitForDrag([leaf('a'), g, leaf('b')], new Set(['G']))
  assert.deepEqual([keys(s.below), s.moving, keys(s.above)], [['a'], [g], ['b']])
  assert.deepEqual(s.lifted, ['G', 'b'])
})

test('a layer inside a group: the group is drawn in pieces, each in its own wrapper, keeping the order', () => {
  const [x, y, z] = ['x', 'y', 'z'].map(leaf)
  const g = group('G', [x, y, z])
  const s = splitForDrag([leaf('a'), g, leaf('b')], new Set(['y']))
  assert.deepEqual([keys(s.below), keys(s.moving), keys(s.above)], [['a', 'G'], ['G'], ['G', 'b']])
  assert.equal(s.below[1].html, group('G', [x]).html)
  assert.equal(s.moving[0].html, group('G', [y]).html)
  assert.equal(s.above[0].html, group('G', [z]).html)
  assert.deepEqual(keys(s.moving[0].children!), ['y'])
  // only the layers that leave the board: the group itself stays, holding x
  assert.deepEqual(s.lifted, ['y', 'z', 'b'])
  // joined in order, the pieces hold every layer once
  assert.equal(html([...s.below, ...s.moving, ...s.above]).match(/<path/g)?.length, 5)
})

test('at any depth: a layer two groups down', () => {
  const [w, x, y, z] = ['w', 'x', 'y', 'z'].map(leaf)
  const inner = group('H', [x, y])
  const outer = group('G', [w, inner, z])
  const s = splitForDrag([outer], new Set(['y']))
  assert.equal(html(s.below), group('G', [w, group('H', [x])]).html)
  assert.equal(html(s.moving), group('G', [group('H', [y])]).html)
  assert.equal(html(s.above), group('G', [z]).html)
  assert.deepEqual(s.lifted, ['y', 'z'])
})

test('the first layer of a group moving leaves no empty piece below', () => {
  const [x, y] = ['x', 'y'].map(leaf)
  const s = splitForDrag([group('G', [x, y])], new Set(['x']))
  assert.deepEqual([s.below.length, html(s.moving), html(s.above)], [0, group('G', [x]).html, group('G', [y]).html])
})

test("a soft mask's layer stays in every piece's wrapper", () => {
  const m = leaf('m')
  const [x, y] = ['x', 'y'].map(leaf)
  const g = group('G', [x, y], [m])
  const s = splitForDrag([g], new Set(['y']))
  assert.equal(html(s.below), group('G', [x], [m]).html)
  assert.equal(html(s.moving), group('G', [y], [m]).html)
  assert.deepEqual(keys(s.moving[0].children!), ['m', 'y'])
})

test("a group whose layers can't be found in its markup moves whole", () => {
  const odd: LayerPart = { key: 'G', html: '<g id="l-G">changed</g>', box: null, children: [leaf('x'), leaf('y')] }
  const s = splitForDrag([leaf('a'), odd, leaf('b')], new Set(['y']))
  assert.deepEqual([keys(s.below), keys(s.moving), keys(s.above)], [['a'], ['G'], ['b']])
  assert.deepEqual(s.lifted, ['G', 'b'])
})

test("a preview's artboard places just the layers asked for, as placing all of it would", async () => {
  const { placedOn, placedVia } = await import('../src/renderer/src/design/selection')
  const base = { visible: true, locked: false, opacity: 1, blend: 'normal', rotation: 0, scaleX: 1, scaleY: 1 } as const
  const rect = (id: string, x: number, more = {}) => ({ ...base, id, name: id, type: 'rect', x, y: 5, width: 10, height: 20, fill: null, ...more }) as Layer
  const group = (id: string, children: Layer[], more = {}) => ({ ...base, id, name: id, type: 'group', x: 0, y: 0, width: 50, height: 50, children, ...more }) as Layer
  const board = (dx: number): Artboard => ({
    id: 'a', name: 'A', width: 100, height: 100, background: null,
    layers: [rect('r', 1), group('G', [rect('x', 2), group('H', [rect('y', 3 + dx, { rotation: 30 })], { rotation: 15, scaleX: 2, locked: true })], { visible: false })]
  })
  const before = board(0)
  const after = board(7)
  for (const id of ['r', 'G', 'x', 'H', 'y']) assert.deepEqual(placedVia(after, id, placedOn(before).get(id)), placedOn(after).get(id), id)
  // a layer moved to another group is found by placing the whole artboard
  const moved: Artboard = { ...after, layers: [after.layers[0], { ...after.layers[1], children: [] } as unknown as Layer, rect('y', 9)] }
  assert.deepEqual(placedVia(moved, 'y', placedOn(before).get('y')), placedOn(moved).get('y'))
})
