import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoardParts, LayerPart } from '../src/shared/design/render'
import {
  BLOCK, CELL, TILE, VIEW_BLOCK, areaSvg, boxTouches, boxesIn, cellPixels, cellsBox, cellsIn, comparePixels, dirtyAreas, headingTo, layersIn,
  nextCells, pixelsOver, tilePixels, tilesOver
} from '../src/renderer/src/design/bitmapBoard'

// Task 5d: a large artboard shows as bitmap tiles drawn from its parts. Pure: which tiles an area touches, where a
// tile's pixels are, which areas an edit changes, what a tile draws, and how two bitmaps are compared.

const leaf = (key: string, x: number, y = 0, w = 10, h = 10): LayerPart => ({
  key, html: `<path id="l-${key}" d="M${x} ${y}"/>`, box: { x, y, w, h }
})
/** A group as the renderer draws one: its own wrapper (`attrs` on it), and its layers last inside. */
function group(key: string, kids: LayerPart[], attrs = ''): LayerPart {
  const box = kids.reduce<LayerPart['box']>((b, k) => !b || !k.box ? null : {
    x: Math.min(b.x, k.box.x), y: Math.min(b.y, k.box.y),
    w: Math.max(b.x + b.w, k.box.x + k.box.w) - Math.min(b.x, k.box.x),
    h: Math.max(b.y + b.h, k.box.y + k.box.h) - Math.min(b.y, k.box.y)
  }, kids[0]?.box ?? null)
  return { key, box, children: kids, html: `<g id="l-${key}"${attrs}>${kids.map(k => k.html).join('')}</g>` }
}
const board = { width: 600, height: 400 }

test('the tiles an area touches, at a scale, inside the artboard', () => {
  // at scale 2 a tile of TILE device px covers TILE / 2 artboard units
  const t = TILE / 2
  assert.deepEqual(tilesOver({ x: 0, y: 0, w: 10, h: 10 }, 2, board), [[0, 0]])
  assert.deepEqual(tilesOver({ x: t - 1, y: 10, w: 2, h: 2 }, 2, board), [[0, 0], [1, 0]])
  // the artboard's last pixels belong to the last tile; nothing past the artboard is a tile
  assert.deepEqual(tilesOver({ x: 590, y: 390, w: 500, h: 500 }, 2, board), [[2, 1]])
  assert.deepEqual(tilesOver({ x: -50, y: -50, w: 20, h: 20 }, 2, board), [])
  assert.deepEqual(tilesOver({ x: 0, y: 0, w: 600, h: 400 }, 1, board), [[0, 0], [1, 0]])
})

test("a tile's pixels: TILE square, cut at the artboard's pixel edge", () => {
  assert.deepEqual(tilePixels(0, 0, 1, board), { x: 0, y: 0, w: TILE, h: 400 })
  assert.deepEqual(tilePixels(1, 0, 1, board), { x: TILE, y: 0, w: 600 - TILE, h: 400 })
  // a fractional artboard size in pixels takes the pixel it partly covers
  assert.deepEqual(tilePixels(1, 0, 1.25, board), { x: TILE, y: 0, w: 750 - TILE, h: 500 })
  assert.deepEqual(tilePixels(1, 0, 1.25, { width: 600.5, height: 400 }), { x: TILE, y: 0, w: 751 - TILE, h: 500 })
})

test('the whole pixels over an area, a pixel wider each way, inside a tile', () => {
  const tile = tilePixels(0, 0, 2, board)
  assert.deepEqual(pixelsOver({ x: 10.2, y: 5, w: 3, h: 4.1 }, 2, tile), { x: 19, y: 9, w: 9, h: 11 })
  assert.deepEqual(pixelsOver({ x: -5, y: -5, w: 6, h: 6 }, 2, tile), { x: 0, y: 0, w: 3, h: 3 })
  assert.equal(pixelsOver({ x: 400, y: 5, w: 3, h: 3 }, 2, tile), null)
})

test('an edit dirties the old and new boxes of the layers it changed, and nothing else', () => {
  const [a, b, c] = [leaf('a', 0), leaf('b', 50), leaf('c', 100)]
  assert.deepEqual(dirtyAreas([a, b, c], [a, b, c]), [])
  const b2 = leaf('b', 70)
  assert.deepEqual(dirtyAreas([a, b, c], [a, b2, c]), [b.box, b2.box])
  // added, removed
  const d = leaf('d', 200)
  assert.deepEqual(dirtyAreas([a, b, c], [a, b, c, d]), [d.box])
  assert.deepEqual(dirtyAreas([a, b, c], [a, c]), [b.box])
})

test('a change of stacking dirties the layer that moved in the stack, where it draws', () => {
  const [a, b, c] = [leaf('a', 0), leaf('b', 50), leaf('c', 100)]
  // c to the back: a and b keep their order, c moved
  assert.deepEqual(dirtyAreas([a, b, c], [c, a, b]), [c.box, c.box])
})

test("inside a group, only the changed layers' boxes are dirty, at any depth", () => {
  const [a, b] = [leaf('a', 0), leaf('b', 300, 300)]
  const inner = group('in', [leaf('x', 20), b])
  const g = group('g', [a, inner])
  const b2 = leaf('b', 310, 300)
  const inner2 = group('in', [inner.children![0], b2])
  const g2 = group('g', [a, inner2])
  assert.deepEqual(dirtyAreas([g], [g2]), [b.box, b2.box])
})

test("a group whose own drawing changed, or that filters its layers, is dirty where it draws, old and new", () => {
  const [a, b] = [leaf('a', 0), leaf('b', 50)]
  const g = group('g', [a, b])
  const g2 = group('g', [a, b], ' opacity="0.5"')
  assert.deepEqual(dirtyAreas([g], [g2]), [g.box, g2.box])
  // a blur or shadow on the group spreads a layer's change past its box: the group's box is dirty
  const f = group('g', [a, b], ' filter="url(#f)"')
  const b2 = leaf('b', 60)
  const f2 = group('g', [a, b2], ' filter="url(#f)"')
  assert.deepEqual(dirtyAreas([f], [f2]), [f.box, f2.box])
})

test('a changed layer with no known box dirties everything', () => {
  const a = leaf('a', 0)
  const b = { ...leaf('b', 5), box: null }
  assert.equal(dirtyAreas([a], [a, b]), null)
})

test('a tile draws only the layers in its area, every one of them whole', () => {
  const [a, b, c] = [leaf('a', 0), leaf('b', 300), leaf('c', 20)]
  const g = group('g', [leaf('x', 5), leaf('y', 500)])
  assert.equal(layersIn([a, b, g, c], { x: 0, y: 0, w: 50, h: 50 }), a.html + '<g id="l-g"><path id="l-x" d="M5 0"/></g>' + c.html)
  assert.equal(layersIn([a, b], { x: 1000, y: 0, w: 5, h: 5 }), '')
  // several areas at once (an edit's rectangles in one tile): a layer in any of them, once, in order
  assert.equal(layersIn([a, b, c], [{ x: 299, y: 0, w: 2, h: 2 }, { x: 0, y: 0, w: 1, h: 1 }, { x: 1, y: 1, w: 1, h: 1 }]), a.html + b.html)
})

test('a group that filters its layers is drawn whole in any area it touches: its shadow reaches past their boxes', () => {
  const [x, y] = [leaf('x', 0), leaf('y', 300)]
  // the group's box holds its shadow's reach; its layers' boxes don't
  const g = { ...group('g', [x, y], ' filter="url(#s)"'), box: { x: -20, y: -20, w: 350, h: 50 } }
  assert.equal(layersIn([g], { x: 290, y: 0, w: 5, h: 5 }), g.html)
  assert.equal(layersIn([g], { x: 315, y: 0, w: 5, h: 5 }), g.html)
  assert.equal(layersIn([g], { x: 1000, y: 0, w: 5, h: 5 }), '')
})

test("an area's picture: its pixels at the scale, the board's definitions and background, then the layers", () => {
  const parts: BoardParts = {
    open: '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="600" height="400" viewBox="0 0 600 400"><defs><g id="d"/></defs>',
    background: '<rect width="600" height="400" fill="#fff"/>',
    layers: [],
    close: '</svg>'
  }
  const svg = areaSvg(parts, '<path/>', { x: 10, y: 20, w: 30, h: 40 }, 2)
  assert.equal(svg,
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="30" height="40" ' +
    'viewBox="5 10 15 20" preserveAspectRatio="none"><defs><g id="d"/></defs><rect width="600" height="400" fill="#fff"/><path/></svg>')
  // without the background: what lies above a drag, see-through around its layers
  assert.ok(!areaSvg(parts, '<path/>', { x: 0, y: 0, w: 1, h: 1 }, 1, false).includes('#fff'))
})

test('two bitmaps compared: pixels past the tolerance on any channel, and the worst difference', () => {
  const a = new Uint8ClampedArray([0, 0, 0, 255, 10, 10, 10, 255, 200, 0, 0, 255])
  const b = new Uint8ClampedArray([0, 0, 1, 255, 10, 30, 10, 255, 200, 0, 0, 255])
  assert.deepEqual(comparePixels(a, b, 2), { differing: 1, worst: 20 })
  assert.deepEqual(comparePixels(a, a, 0), { differing: 0, worst: 0 })
})

// Task 5d fix round 2: a drag's pictures, drawn where the moving layers are first, kept in cells.

test("a drag's cells: those a pixel rectangle touches, inside the artboard, each one's pixels cut at its edge, and their box", () => {
  const whole = { x: 0, y: 0, w: 100, h: 50 }
  assert.deepEqual(cellsIn({ x: 20, y: 10, w: 20, h: 30 }, whole), [[0, 0], [1, 0], [0, 1], [1, 1]])
  assert.deepEqual(cellsIn({ x: -50, y: -50, w: 60, h: 60 }, whole), [[0, 0]])
  assert.deepEqual(cellsIn({ x: 700, y: 0, w: 10, h: 10 }, whole), [])
  assert.deepEqual(cellsIn(null, whole), [])
  assert.deepEqual(cellPixels(3, 1, whole), { x: 3 * CELL, y: CELL, w: 100 - 3 * CELL, h: 50 - CELL })
  assert.deepEqual(cellsBox([[0, 0], [3, 1]], whole), { x: 0, y: 0, w: 100, h: 50 })
})

test('the next cells: under the moving layers now, then ahead of them, around them, where they started, then the view, nearest them first', () => {
  const n = BLOCK / CELL
  const vn = VIEW_BLOCK / CELL
  const whole = { x: 0, y: 0, w: 8 * BLOCK, h: 8 * BLOCK }
  const at = (i: number, j: number, w = 1, h = 1) => ({ x: i * CELL + 1, y: j * CELL + 1, w: w * CELL - 2, h: h * CELL - 2 })
  const aims = { now: at(40, 40, 2, 2), ahead: at(42, 40, 3), near: at(39, 39, 4, 4), start: at(10, 10), view: at(0, 0, 8 * n, 8 * n) }
  const done = new Set<string>()
  const take = () => {
    const c = nextCells(aims, done, whole)
    for (const [i, j] of c ?? []) done.add(`${i},${j}`)
    return c
  }
  // in one picture: all the cells under the layers now
  assert.deepEqual(take(), [[40, 40], [41, 40], [40, 41], [41, 41]])
  // then ahead (at most VIEW_BLOCK around the nearest), then around them, then where they started
  assert.deepEqual(take(), [[42, 40], [43, 40]])
  assert.deepEqual(take(), [[44, 40]])
  const before: number[][] = []
  for (let c = take(); c && !c.some(([i, j]) => i === 10 && j === 10); c = take()) before.push(...c)
  assert.equal(before.length, 16 - 4 - 1, 'the ring left of the 4 x 4 cells around them, before where they started')
  assert.ok(before.every(([i, j]) => i >= 39 && i <= 42 && j >= 39 && j <= 42))
  assert.ok(done.has('10,10'))
  // then the view, an aligned BLOCK square at a time, the one holding the cell nearest the layers first
  const v = take()!
  const [bi, bj] = [Math.floor(v[0][0] / vn), Math.floor(v[0][1] / vn)]
  assert.ok(v.every(([i, j]) => Math.floor(i / vn) === bi && Math.floor(j / vn) === bj))
  assert.ok(v.some(([i, j]) => i >= 38 && i <= 43 && j >= 38 && j <= 43), 'next to the layers')
  // the layers move on: where they are now comes before anything left of the view
  aims.now = at(60, 60)
  assert.deepEqual(nextCells(aims, done, whole), [[60, 60]])
  // a wide moving layer: what's within BLOCK around its nearest cell first
  aims.now = at(0, 30, 8 * n, 1)
  const wide = nextCells(aims, done, whole)!
  assert.ok(wide.length <= n && wide.length > 0)
  // all done: none
  assert.equal(nextCells({ now: at(0, 0), ahead: null, near: null, start: null, view: null }, new Set(['0,0']), whole), null)
})

test('where moving layers are heading: their box stretched by more steps like the last, at most so far', () => {
  const now = { x: 100, y: 100, w: 10, h: 10 }
  assert.equal(headingTo(null, now, 10, 300), null)
  assert.equal(headingTo(now, now, 10, 300), null)
  assert.deepEqual(headingTo({ x: 95, y: 102, w: 10, h: 10 }, now, 10, 300), { x: 100, y: 80, w: 60, h: 30 })
  assert.deepEqual(headingTo({ x: 0, y: 100, w: 10, h: 10 }, now, 10, 300), { x: 100, y: 100, w: 310, h: 10 })
})

test("the boxes of the layers drawing in an area: a group's layers one by one, a filtered group whole, an unknown one everywhere", () => {
  const g = group('g', [leaf('a', 0), leaf('b', 100)])
  assert.deepEqual(boxesIn([g], { x: 40, y: 0, w: 10, h: 10 }), [])
  assert.deepEqual(boxesIn([g], { x: 95, y: 0, w: 10, h: 10 }), [{ x: 100, y: 0, w: 10, h: 10 }])
  const f = group('f', [leaf('a', 0), leaf('b', 100)], ' filter="url(#s)"')
  assert.deepEqual(boxesIn([f], { x: 40, y: 0, w: 10, h: 10 }), [f.box])
  const u = boxesIn([{ key: 'u', html: '<path/>', box: null }], { x: 0, y: 0, w: 1, h: 1 })
  assert.equal(u.length, 1)
  assert.ok(boxTouches(u[0], { x: 5000, y: 5000, w: 1, h: 1 }))
})
