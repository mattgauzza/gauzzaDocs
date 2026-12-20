import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { Design } from '../src/shared/design/types'
import { GAP, PAD, fitBoards, gridCells, placeBoards } from '../src/renderer/src/design/boardGrid'

const sized = (...sizes: [number, number][]): Design => {
  const d = newDesign('instagram')
  d.artboards = sizes.map(([width, height], i) => ({ ...d.artboards[0], id: `b${i}`, name: `B${i}`, width, height }))
  return d
}
const icons = (n: number) => sized(...Array.from({ length: n }, (): [number, number] => [1024, 1024]))

const referenced = (d: Design, i: number) => {
  d.artboards[i] = { ...d.artboards[i], reference: { asset: 'x.png', placement: 'beside', opacity: 1 } }
}
const fitsIn = (d: Design, w: number, h: number) => {
  const f = fitBoards(d, w, h)
  const all = placeBoards(d.artboards, f.starts, f.zoom)
  assert.ok(all.width + 2 * PAD <= w && all.height + 2 * PAD <= h, JSON.stringify(f))
  return f
}

test('many icons make a block, several times larger than a row of them', () => {
  const f = fitsIn(icons(12), 1080, 900)
  assert.deepEqual(f.starts, [0, 4, 8])
  assert.ok(f.zoom > 0.18, String(f.zoom))
  // a wide canvas has room for 5 across at the same size: still an even block
  assert.deepEqual(fitsIn(icons(12), 1300, 900).starts, [0, 4, 8])
})

test('a few stay in a row where that fits best; tall canvases and wide artboards stack', () => {
  assert.deepEqual(fitsIn(icons(2), 1400, 800).starts, [0])
  assert.deepEqual(fitsIn(sized([100, 100], [100, 100], [100, 100]), 1400, 800), { starts: [0], zoom: 1 })
  assert.deepEqual(fitsIn(icons(3), 500, 1400).starts, [0, 1, 2])
  assert.deepEqual(fitsIn(sized([3000, 300], [3000, 300]), 1400, 800).starts, [0, 1])
})

test('one, none and very many artboards', () => {
  assert.deepEqual(fitsIn(icons(1), 1080, 900).starts, [0])
  assert.deepEqual(fitBoards(sized(), 1080, 900), { starts: [], zoom: 1 })
  const many = fitBoards(icons(5000), 1080, 900)
  assert.equal(many.zoom, 0.02)
  assert.ok(many.starts.length > 100)
})

test('references stay beside their artboards and leave no holes in the other rows', () => {
  const d = icons(10)
  referenced(d, 1)
  referenced(d, 2)
  assert.equal(gridCells(d), 12)
  const f = fitsIn(d, 1078, 898)
  const { at } = placeBoards(d.artboards, f.starts, f.zoom)
  for (let i = 1; i < at.length; i++) {
    if (f.starts.includes(i)) assert.equal(at[i].x, 0)
    else assert.ok(Math.abs(at[i].x - at[i - 1].x - (i === 2 || i === 3 ? 2 : 1) * (1024 * f.zoom + GAP)) < 1e-6)
  }
})

test('rows hold when artboards come and go before they are chosen again; shorter ones sit in the middle', () => {
  assert.equal(placeBoards(icons(2).artboards, [0, 4, 8], 0.1).at.length, 2)
  assert.equal(placeBoards(icons(6).artboards, [], 0.1).at.length, 6)
  assert.deepEqual(placeBoards(sized([100, 100], [100, 300]).artboards, [0], 1).at.map(p => p.y), [100, 0])
})
