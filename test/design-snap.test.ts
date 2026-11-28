import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Artboard, Layer } from '../src/shared/design/types'
import { dragGuides, gapLabel, movedBounds, snapBox, snapPoint, snapTargets, spacingGaps } from '../src/renderer/src/design/snap'

// Snapping to the artboard and to other layers: pure, in artboard coordinates.

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const rect = (id: string, x: number, y: number, w: number, h: number, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'rect', x, y, width: w, height: h, fill: { type: 'color', color: '#cccccc' }, ...more }) as Layer
const group = (id: string, children: Layer[], x: number, y: number, w: number, h: number, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'group', x, y, width: w, height: h, children, ...more }) as Layer
const board = (...layers: Layer[]): Artboard => ({ id: 'ab', name: 'Board', width: 1000, height: 600, background: null, layers })
const box = (x: number, y: number, w = 100, h = 100) => ({ x, y, w, h })

test('a box near the artboard center snaps its center to it, with a guide', () => {
  const t = snapTargets(board(), new Set())
  const s = snapBox(box(447, 20), t, 6) // center at 497
  assert.equal(s.dx, 3)
  assert.equal(s.dy, 0)
  assert.deepEqual(s.guides.map(g => [g.axis, g.at]), [['x', 500]])
})

test('a box snaps to another layer only within the tolerance', () => {
  const t = snapTargets(board(rect('other', 300, 200, 80, 80)), new Set())
  // the right edge at 292 is 8 from the other layer's left edge at 300
  assert.deepEqual(snapBox(box(192, 400), t, 6), { dx: 0, dy: 0, guides: [] })
  const near = snapBox(box(195, 400), t, 6) // 5 px
  assert.equal(near.dx, 5)
  assert.equal(near.guides[0].at, 300)
})

test('a layer inside a rotated group is a target by its rotated bounds', () => {
  // a 100 x 100 square centered at 200,200 inside a group turned 45 degrees: its bounds reach 70.7 either side
  const g = group('g', [rect('in', 150, 150, 100, 100)], 150, 150, 100, 100, { rotation: 45 })
  const t = snapTargets(board(g), new Set())
  const left = 200 - 100 / Math.SQRT2
  assert.ok(t.xs.some(x => Math.abs(x - left) < 1e-6))
  assert.ok(t.boxes.some(b => Math.abs(b.x - left) < 1e-6 && Math.abs(b.w - 100 * Math.SQRT2) < 1e-6))
})

test('skip leaves out the moving layer and its children, and the groups holding it', () => {
  const moving = group('moving', [rect('kid', 710, 10, 30, 30)], 700, 0, 100, 100)
  const outer = group('outer', [rect('leaf', 810, 10, 30, 30), moving], 700, 0, 150, 100)
  const t = snapTargets(board(outer, rect('stay', 400, 400, 50, 50)), new Set(['moving']))
  assert.deepEqual(t.boxes.map(b => b.x).sort((a, b) => a - b), [400, 810])
  assert.ok(!t.xs.includes(700) && !t.xs.includes(710))
})

test('hidden layers are not targets', () => {
  const t = snapTargets(board(rect('gone', 300, 200, 80, 80, { visible: false })), new Set())
  assert.equal(t.boxes.length, 0)
})

test('a box snaps on both axes at once and reports two guides spanning what shares the line', () => {
  const t = snapTargets(board(rect('other', 300, 200, 80, 80)), new Set())
  // right edge 303 to 300 (dx -3), bottom 283 to 280 (dy -3)
  const s = snapBox(box(203, 183), t, 6)
  assert.equal(s.dx, -3)
  assert.equal(s.dy, -3)
  assert.deepEqual(s.guides.map(g => g.axis).sort(), ['x', 'y'])
  const x = s.guides.find(g => g.axis === 'x')!
  // the snapped box runs y 180..280 and the other layer y 200..280
  assert.deepEqual([x.at, x.from, x.to], [300, 180, 280])
})

test('a point snapped with a span gets a guide along the whole shape', () => {
  const t = snapTargets(board(), new Set())
  const span = box(450, 100, 50, 80) // the shape being resized: its right edge is the handle, at 497
  const s = snapPoint([497, 140], t, 6, span)
  assert.equal(s.pt[0], 500)
  const x = s.guides.find(g => g.axis === 'x')!
  assert.deepEqual([x.at, x.from, x.to], [500, 100, 180])
})

test('with a target layer the span guide covers the shape and the target', () => {
  const t = snapTargets(board(rect('other', 300, 300, 80, 80)), new Set())
  const s = snapPoint([302, 140], t, 6, box(150, 100, 150, 80))
  const x = s.guides.find(g => g.axis === 'x')!
  assert.deepEqual([x.at, x.from, x.to], [300, 100, 380])
})

test('the tolerance is inclusive at exactly 6 and off just past it', () => {
  const t = snapTargets(board(), new Set())
  assert.equal(snapPoint([494, 50], t, 6).pt[0], 500)
  assert.equal(snapPoint([493.99, 50], t, 6).pt[0], 493.99)
  assert.equal(snapBox(box(394, 20), t, 6).dx, 6)
  assert.equal(snapBox(box(393.99, 20), t, 6).dx, 0)
})

test('a resize guide comes from the dragged edge, not a fixed edge on a line', () => {
  const t = snapTargets(board(), new Set())
  // left edge fixed at 0 (on the artboard's left line), the east handle dragged onto the right edge at 1000
  const drawn = box(0, 100, 1000, 80)
  const gs = dragGuides([1000, 140], { x: true, y: false }, drawn, t)
  assert.deepEqual(gs.map(g => [g.axis, g.at, g.from, g.to]), [['x', 1000, 100, 180]])
  // a dragged handle off every line draws nothing, even with a fixed edge on one
  assert.deepEqual(dragGuides([950, 140], { x: true, y: false }, drawn, t), [])
})

test('a resize guide on y respects the tolerance, and a side handle checks only its axis', () => {
  const t = snapTargets(board(), new Set())
  const drawn = box(100, 0, 80, 300)
  assert.equal(dragGuides([140, 300.005], { x: false, y: true }, drawn, t)[0].at, 300)
  assert.deepEqual(dragGuides([140, 300.02], { x: false, y: true }, drawn, t), [])
  // x is on the center line 500 but the handle only moves on y
  assert.deepEqual(dragGuides([500, 250], { x: false, y: true }, drawn, t), [])
})

test('a point snaps to the nearest line on each axis', () => {
  const t = snapTargets(board(rect('other', 300, 200, 80, 80)), new Set())
  const s = snapPoint([302, 100], t, 6)
  assert.deepEqual(s.pt, [300, 100])
  assert.equal(s.guides.length, 1)
  assert.deepEqual(snapPoint([310, 100], t, 6).pt, [310, 100])
})

test('a box catches on a guide when guides are shown, and not when they are hidden', () => {
  const b: Artboard = { ...board(), guides: [{ axis: 'x', at: 100 }, { axis: 'y', at: 333 }] }
  // x 98: 2 px from the guide at 100 (and far from the artboard's lines)
  const shown = snapBox(box(98, 330), snapTargets(b, new Set(), { guides: true }), 6)
  assert.equal(shown.dx, 2)
  assert.equal(shown.dy, 3)
  assert.deepEqual(shown.guides.map(g => [g.axis, g.at]), [['x', 100], ['y', 333]])
  const hidden = snapBox(box(98, 330), snapTargets(b, new Set(), { guides: false }), 6)
  assert.deepEqual([hidden.dx, hidden.dy], [0, 0])
  assert.equal(snapBox(box(98, 330), snapTargets(b, new Set()), 6).dx, 0, 'left out unless asked for')
})

test('a box edge 3 px from a layout grid column edge snaps to it when the grid is shown', () => {
  // 4 columns, 20 gutter, 40 margin on 1000: columns 215 wide, edges at 40, 255, 275, 490, 510, 725, 745, 960
  const b: Artboard = { ...board(), grid: { columns: { count: 4, gutter: 20, margin: 40 } } }
  const s = snapBox(box(258, 200, 50, 50), snapTargets(b, new Set(), { grid: true }), 6)
  assert.equal(s.dx, -3)
  assert.equal(s.guides[0].at, 255)
  assert.equal(snapBox(box(258, 200, 50, 50), snapTargets(b, new Set(), { grid: false }), 6).dx, 0)
  // a square grid's lines catch too
  const sq: Artboard = { ...board(), grid: { size: 64 } }
  assert.deepEqual(snapPoint([130, 7], snapTargets(sq, new Set(), { grid: true }), 6).pt, [128, 7])
})

// ---------- spacing labels (R26) ----------

const mv = { x: 100, y: 0, w: 100, h: 100 }

test('a box to the right gives one x gap, measured at the middle of the overlap', () => {
  assert.deepEqual(spacingGaps(mv, [{ x: 224, y: 50, w: 76, h: 100 }]), [{ axis: 'x', from: 200, to: 224, at: 75, px: 24 }])
})

test('with two boxes on one side the nearer one gives the gap', () => {
  const g = spacingGaps(mv, [{ x: 400, y: 0, w: 10, h: 10 }, { x: 230, y: 20, w: 10, h: 10 }])
  assert.deepEqual(g, [{ axis: 'x', from: 200, to: 230, at: 25, px: 30 }])
})

test('a box that does not overlap on the other axis, or overlaps the moving box, gives nothing', () => {
  assert.deepEqual(spacingGaps(mv, [{ x: 300, y: -60, w: 50, h: 50 }]), [])
  assert.deepEqual(spacingGaps(mv, [{ x: 150, y: 50, w: 100, h: 100 }]), [])
  // touching on the other axis only at a corner is no overlap
  assert.deepEqual(spacingGaps(mv, [{ x: 250, y: 100, w: 10, h: 10 }]), [])
})

test('boxes on all four sides give four gaps', () => {
  const g = spacingGaps(mv, [
    { x: 20, y: 10, w: 40, h: 20 }, // left, gap 40
    { x: 230, y: 10, w: 40, h: 20 }, // right, gap 30
    { x: 120, y: -50, w: 20, h: 30 }, // above, gap 20
    { x: 120, y: 110, w: 20, h: 30 } // below, gap 10
  ])
  assert.equal(g.length, 4)
  assert.deepEqual(g.map(x => [x.axis, x.px]).sort(), [['x', 30], ['x', 40], ['y', 10], ['y', 20]])
  assert.deepEqual(g.find(x => x.axis === 'y' && x.px === 20), { axis: 'y', from: -20, to: 0, at: 130, px: 20 })
})

test('gapLabel rounds to 0.01 and drops trailing zeros', () => {
  assert.equal(gapLabel(24), '24 px')
  assert.equal(gapLabel(12.345), '12.35 px')
  assert.equal(gapLabel(12.5), '12.5 px')
})

test('a gap that would read 0 px is not shown', () => {
  assert.deepEqual(spacingGaps(mv, [{ x: 200.004, y: 0, w: 10, h: 10 }]), [])
  assert.equal(spacingGaps(mv, [{ x: 200.02, y: 0, w: 10, h: 10 }]).length, 1)
})

test('a nearer box listed second replaces the farther one', () => {
  const g = spacingGaps(mv, [{ x: 230, y: 20, w: 10, h: 10 }, { x: 210, y: 20, w: 10, h: 10 }])
  assert.deepEqual(g, [{ axis: 'x', from: 200, to: 210, at: 25, px: 10 }])
})

test('movedBounds shifts each part by the delta that was applied, so the gap matches the drawing', () => {
  const part = { pts: [[100, 0], [200, 0], [200, 100], [100, 100]] as [number, number][], outer: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number], d: [24, 0] as [number, number] }
  // the pointer moved 24.37 but the layer moved a whole 24: the gap is measured from where it was drawn
  const m = movedBounds([part])
  assert.deepEqual(m, { x: 124, y: 0, w: 100, h: 100 })
  assert.equal(spacingGaps(m, [{ x: 300, y: 0, w: 10, h: 10 }])[0].px, 76)
  // through a group turned 90 degrees, a move of 10 along its own x is a move of 10 down the board
  const turned = movedBounds([{ ...part, outer: [0, 1, -1, 0, 0, 0], d: [10, 0] }])
  assert.deepEqual(turned, { x: 100, y: 10, w: 100, h: 100 })
  // two parts: the box covers both
  const two = movedBounds([part, { pts: [[0, 0], [10, 0], [10, 10], [0, 10]], outer: part.outer, d: [0, 5] }])
  assert.deepEqual(two, { x: 0, y: 0, w: 224, h: 100 })
})
