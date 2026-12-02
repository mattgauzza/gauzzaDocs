import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoardParts, LayerPart } from '../src/shared/design/render'
import {
  TILE, areaSvg, comparePixels, dirtyAreas, layersIn, pixelsOver, tilePixels, tilesOver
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
