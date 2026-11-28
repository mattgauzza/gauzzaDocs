import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Artboard, LayoutGrid } from '../src/shared/design/types'
import { gridLines } from '../src/renderer/src/design/grid'
import { guideMoveAt, rulerTicks } from '../src/renderer/src/design/rulers'

// The layout grid's lines and the rulers' ticks: pure, the grid in artboard coordinates and the ticks on the screen.

const board = (width: number, height: number, grid?: LayoutGrid): Artboard => ({ id: 'ab', name: 'Board', width, height, background: null, layers: [], grid })

test('12 columns with a 20 px gutter and a 40 px margin on a 1080 wide artboard are 65 wide', () => {
  const g = gridLines(board(1080, 1080, { columns: { count: 12, gutter: 20, margin: 40 } }))
  assert.equal(g.bands.length, 12)
  for (const b of g.bands) {
    assert.ok(Math.abs(b.w - 65) < 1e-9, `a column ${b.w} wide`)
    assert.deepEqual([b.y, b.h], [0, 1080])
  }
  assert.deepEqual(g.xs.slice(0, 3), [40, 105, 125])
  assert.equal(g.xs.at(-1), 1040)
  assert.equal(g.xs.length, 24)
  assert.deepEqual(g.ys, [])
})

test('rows lay out down the artboard as columns do across it', () => {
  const g = gridLines(board(500, 1000, { rows: { count: 2, gutter: 0, margin: 100 } }))
  assert.deepEqual(g.ys, [100, 500, 900])
  assert.deepEqual(g.bands.map(b => [b.x, b.y, b.w, b.h]), [[0, 100, 500, 400], [0, 500, 500, 400]])
})

test('a square grid of 100 on 1000 x 1000 gives 11 lines each way from 0 to 1000', () => {
  const g = gridLines(board(1000, 1000, { size: 100 }))
  assert.equal(g.xs.length, 11)
  assert.equal(g.ys.length, 11)
  assert.deepEqual([g.xs[0], g.xs.at(-1), g.ys[0], g.ys.at(-1)], [0, 1000, 0, 1000])
  assert.deepEqual(g.bands, [])
})

test('no grid gives nothing, and columns that do not fit give no bands', () => {
  assert.deepEqual(gridLines(board(100, 100)), { xs: [], ys: [], bands: [] })
  assert.deepEqual(gridLines(board(100, 100, { columns: { count: 10, gutter: 20, margin: 0 } })).bands, [])
})

test('rulers mark a major tick every 50 px at 100%, every 200 at 25% and every 20 at 400%', () => {
  const majors = (zoom: number) => rulerTicks(zoom, 0, 0, 500).filter(t => t.major)
  const at1 = majors(1)
  assert.deepEqual(at1.slice(0, 3).map(t => t.value), [0, 50, 100])
  assert.deepEqual(at1.slice(0, 3).map(t => t.at), [0, 50, 100])
  assert.equal(at1.at(-1)!.value, 500)
  assert.deepEqual(majors(0.25).slice(0, 3).map(t => t.value), [0, 200, 400])
  assert.deepEqual(majors(4).slice(0, 3).map(t => t.value), [0, 20, 40])
  assert.deepEqual(majors(4).slice(0, 3).map(t => t.at), [0, 80, 160])
})

test('minor ticks split a major step in five when they are 8 px apart or more', () => {
  const t = rulerTicks(1, 0, 0, 100)
  assert.deepEqual(t.map(x => x.value), [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100])
  assert.deepEqual(t.filter(x => x.major).map(x => x.value), [0, 50, 100])
  // at 30% a major step of 200 is 60 px, and its fifths only 12 px apart: kept. At 17%, 500 is 85 px and 100 is 17 px.
  assert.ok(rulerTicks(0.3, 0, 0, 300).some(x => !x.major))
})

test('ticks follow the origin, so values count from the artboard and run negative before it', () => {
  const t = rulerTicks(2, 300, 0, 400).filter(x => x.major)
  // 2x zoom: a major step of 50 is 100 px; the artboard's 0 is 300 px along
  assert.deepEqual(t.map(x => [x.at, x.value]), [[0, -150], [100, -100], [200, -50], [300, 0], [400, 50]])
})

test('a press with 1 px of jitter on a guide at 100.37 changes nothing, and a 10 px drag gives 110.37', () => {
  assert.equal(guideMoveAt(100.37, 500, 501, 1, false), null)
  assert.equal(guideMoveAt(100.37, 500, 510, 10, false), 110.37)
  // once started, small moves count, by whole px
  assert.equal(guideMoveAt(100.37, 500, 501.4, 1, true), 101.37)
  assert.equal(guideMoveAt(100.37, 500, 500.2, 0.2, true), 100.37)
})
