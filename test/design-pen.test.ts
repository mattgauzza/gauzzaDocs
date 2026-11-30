import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Point } from '../src/shared/design/geometry'
import { parsePath, pathMeasure, pathToString, transformPath, translate } from '../src/shared/design/path'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import {
  type Anchor, type Sub, EDIT_POINTS_HINT, anchorsOf, deleteAnchor, insertAnchor, isSmooth, isSmoothAt, layerPathKeeping, layerPathOf, moveAnchor, moveHandle, nearestSegment, nodeMatrix, nodePathProps, penPress, pointPress, segmentAt, selectedPointOn, toggleSmooth,
  toLayerPath
} from '../src/renderer/src/design/pen'
import { fitPencilPath } from '../src/renderer/src/design/tools'
import { apply, ownMatrix, placeAll } from '../src/renderer/src/design/selection'
import { TextSessions } from '../src/renderer/src/design/textSession'

// The pen's pure part: anchors with handles to path data in a layer's own box, and back; and the edits made to them.

type PathLayer = Extract<Layer, { type: 'path' }>
const near = (a: number, b: number, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`)
const samePoint = (a: Point | undefined, b: Point | undefined) => {
  assert.ok(a && b, `${a} vs ${b}`)
  near(a![0], b![0])
  near(a![1], b![1])
}
const sameAnchors = (a: Anchor[], b: Anchor[]) => {
  assert.equal(a.length, b.length)
  a.forEach((p, i) => {
    near(p.x, b[i].x)
    near(p.y, b[i].y)
    for (const k of ['in', 'out'] as const) {
      assert.equal(!!p[k], !!b[i][k], `${k} of anchor ${i}`)
      if (p[k]) samePoint(p[k], b[i][k])
    }
  })
}
const boxOf = (l: { x: number; y: number; width: number; height: number }) => ({ x: l.x, y: l.y, w: l.width, h: l.height })

test('two corner anchors make a line in a box 100 wide and flat', () => {
  const r = toLayerPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], false)
  assert.equal(r.d, 'M0 0L100 0')
  assert.deepEqual([r.x, r.y, r.width, r.height], [0, 0, 100, 0])
})

test('the box is the path\'s own bounds, and d is in the box\'s coordinates', () => {
  const r = toLayerPath([{ x: 50, y: 70 }, { x: 150, y: 120 }], false)
  assert.deepEqual([r.x, r.y, r.width, r.height], [50, 70, 100, 50])
  assert.equal(r.d, 'M0 0L100 50')
})

test('a dragged second anchor gives a curve, and the box takes in its bulge', () => {
  const r = toLayerPath([{ x: 0, y: 0 }, { x: 100, y: 0, in: [60, -80] }], false)
  assert.match(r.d, /C/)
  assert.ok(r.y < -20, `the box starts above the anchors (${r.y})`)
  assert.ok(r.height > 20)
  // the curve's highest point (not the control point) sets the box
  assert.ok(r.y > -80)
})

test('a closed path ends in Z, and a closing curve is written out', () => {
  const r = toLayerPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], true)
  assert.equal(r.d, 'M0 0L100 0L100 100Z')
  const c = toLayerPath([{ x: 0, y: 0, in: [-20, 50] }, { x: 100, y: 0 }, { x: 100, y: 100, out: [50, 150] }], true)
  assert.match(c.d, /C[^Z]*Z$/)
})

test('anchors come back from the path data they made (open)', () => {
  const a: Anchor[] = [{ x: 10, y: 20, out: [40, -10] }, { x: 100, y: 60, in: [80, 0], out: [120, 120] }, { x: 20, y: 90 }]
  const r = toLayerPath(a, false)
  const back = anchorsOf(r.d, boxOf(r))
  assert.equal(back?.length, 1)
  assert.equal(back![0].closed, false)
  sameAnchors(back![0].anchors, a)
})

test('anchors come back from closed path data, including a closing curve', () => {
  const a: Anchor[] = [{ x: 0, y: 0, in: [-30, 40] }, { x: 100, y: 0, out: [140, 20] }, { x: 100, y: 100 }]
  const r = toLayerPath(a, true)
  const back = anchorsOf(r.d, boxOf(r))
  assert.equal(back?.length, 1)
  assert.equal(back![0].closed, true)
  sameAnchors(back![0].anchors, a)
})

test('two subpaths, one open and one closed, round trip', () => {
  const subs: Sub[] = [
    { anchors: [{ x: 0, y: 0 }, { x: 50, y: 10, in: [30, 40] }], closed: false },
    { anchors: [{ x: 100, y: 100 }, { x: 160, y: 100, in: [140, 70] }, { x: 160, y: 160 }], closed: true }
  ]
  const r = layerPathOf(subs)
  const back = anchorsOf(r.d, boxOf(r))!
  assert.equal(back.length, 2)
  subs.forEach((s, i) => {
    assert.equal(back[i].closed, s.closed)
    sameAnchors(back[i].anchors, s.anchors)
  })
})

test('data written by hand: quadratics become cubics, arcs convert, and a line back to the start closes', () => {
  const q = anchorsOf('M0 0Q50 100 100 0', { x: 0, y: 0 })!
  assert.equal(q[0].anchors.length, 2)
  samePoint(q[0].anchors[0].out, [100 / 3, 200 / 3])
  samePoint(q[0].anchors[1].in, [200 / 3, 200 / 3])
  const arc = anchorsOf('M0 0A50 50 0 0 1 100 0', { x: 0, y: 0 })!
  assert.ok(arc[0].anchors.length >= 2)
  assert.ok(arc[0].anchors.some(p => p.out || p.in), 'an arc has handles')
  const sq = anchorsOf('M0 0L10 0L10 10L0 0Z', { x: 0, y: 0 })!
  assert.equal(sq[0].closed, true)
  assert.equal(sq[0].anchors.length, 3)
})

test('the box\'s corner is added back to the anchors', () => {
  const b = anchorsOf('M0 0L10 5', { x: 30, y: 40 })!
  assert.deepEqual(b[0].anchors.map(p => [p.x, p.y]), [[30, 40], [40, 45]])
})

test('data it can\'t edit gives null', () => {
  assert.equal(anchorsOf('', { x: 0, y: 0 }), null)
  assert.equal(anchorsOf('M5 5', { x: 0, y: 0 }), null)
  assert.equal(anchorsOf('nonsense', { x: 0, y: 0 }), null)
})

test('moving an anchor takes its handles along', () => {
  const a: Anchor[] = [{ x: 0, y: 0 }, { x: 50, y: 50, in: [40, 50], out: [60, 50] }, { x: 100, y: 0 }]
  const m = moveAnchor(a, 1, [70, 80])
  assert.deepEqual([m[1].x, m[1].y], [70, 80])
  assert.deepEqual(m[1].in, [60, 80])
  assert.deepEqual(m[1].out, [80, 80])
  assert.deepEqual(a[1], { x: 50, y: 50, in: [40, 50], out: [60, 50] }, 'the input is left alone')
})

test('a mirrored handle keeps the other one opposite, at its own length, on the line through the anchor', () => {
  const a: Anchor[] = [{ x: 50, y: 50, in: [30, 50], out: [80, 50] }]
  const m = moveHandle(a, 0, 'out', [50, 120], true)
  assert.deepEqual(m[0].out, [50, 120])
  const inn = m[0].in!
  // the other handle was 20 long and now points straight up from the anchor
  near(inn[0], 50)
  near(inn[1], 30)
  // on the line through the anchor and the dragged handle
  const cross = (m[0].out![0] - 50) * (inn[1] - 50) - (m[0].out![1] - 50) * (inn[0] - 50)
  near(cross, 0)
})

test('a mirrored handle with no partner makes one as long as itself', () => {
  const m = moveHandle([{ x: 10, y: 10 }], 0, 'out', [40, 50], true)
  samePoint(m[0].in, [-20, -30])
})

test('without the mirror the other handle stays', () => {
  const a: Anchor[] = [{ x: 50, y: 50, in: [30, 50], out: [80, 50] }]
  const m = moveHandle(a, 0, 'in', [50, 0], false)
  assert.deepEqual(m[0].in, [50, 0])
  assert.deepEqual(m[0].out, [80, 50])
  const none = moveHandle([{ x: 0, y: 0 }], 0, 'out', [30, 30], false)
  assert.equal(none[0].in, undefined)
})

test('a handle dragged onto its anchor is gone', () => {
  const m = moveHandle([{ x: 5, y: 5, out: [9, 9] }], 0, 'out', [5, 5], false)
  assert.equal(m[0].out, undefined)
})

test('smooth anchors are the ones whose handles are opposite', () => {
  assert.equal(isSmooth({ x: 0, y: 0, in: [-10, 0], out: [30, 0] }), true)
  assert.equal(isSmooth({ x: 0, y: 0, in: [-10, 0], out: [0, 30] }), false)
  assert.equal(isSmooth({ x: 0, y: 0, out: [30, 0] }), false)
  assert.equal(isSmooth({ x: 0, y: 0 }), false)
})

test('deleting the middle of three anchors leaves two', () => {
  const a: Anchor[] = [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }]
  const d = deleteAnchor(a, 1)
  assert.deepEqual(d.map(p => [p.x, p.y]), [[0, 0], [100, 0]])
  assert.equal(a.length, 3)
})

test('editing a turned path keeps the anchors you did not touch where they were drawn', () => {
  const layer = { x: 100, y: 50, width: 200, height: 100, rotation: 30, scaleX: 1.5, scaleY: 1 }
  const old = ownMatrix({ ...layer } as unknown as PathLayer)
  const subs = anchorsOf('M0 0L200 0L200 100L0 100Z', { x: layer.x, y: layer.y })!
  const before = subs[0].anchors
  const moved = moveAnchor(before, 2, [340, 190])
  const cx = layer.x + layer.width / 2
  const cy = layer.y + layer.height / 2
  const r = layerPathKeeping([{ anchors: moved, closed: true }], [old[0], old[1], old[2], old[3]], [cx, cy])
  const after = ownMatrix({ ...layer, x: r.x, y: r.y, width: r.width, height: r.height } as unknown as PathLayer)
  const back = anchorsOf(r.d, boxOf(r))![0].anchors
  for (const i of [0, 1, 3]) {
    const was = apply(old, [before[i].x, before[i].y])
    const now = apply(after, [back[i].x, back[i].y])
    near(now[0], was[0], 0.05)
    near(now[1], was[1], 0.05)
  }
})

test('an unturned path needs no such shift', () => {
  const r = layerPathKeeping([{ anchors: [{ x: 10, y: 10 }, { x: 60, y: 40 }], closed: false }], [1, 0, 0, 1], [30, 30])
  assert.deepEqual([r.x, r.y], [10, 10])
})

// ----- through the ops: what the canvas applies -----

const fresh = (): { file: DesignFile; board: string } => {
  const design = newDesign('instagram')
  return { file: { design, assets: {} } as DesignFile, board: design.artboards[0].id }
}
const services = {}

test('a pen path is one add with the stroke and no fill, and its box is the path\'s', async () => {
  const { file, board } = fresh()
  const p = toLayerPath([{ x: 40, y: 60 }, { x: 140, y: 60, out: [160, 100] }, { x: 90, y: 160 }], false)
  const r = await applyDesignOp(file, { op: 'add', artboard: board, type: 'path', props: { d: p.d, x: p.x, y: p.y, stroke: '#000000', strokeWidth: 2, fill: 'none' } }, services)
  const l = r.file!.design.artboards[0].layers[0] as PathLayer
  assert.equal(l.type, 'path')
  assert.equal(l.fill, null)
  assert.equal(l.strokeWidth, 2)
  assert.deepEqual([l.x, l.y], [p.x, p.y])
  assert.equal(l.d, p.d)
  near(l.width, p.width)
  near(l.height, p.height)
})

test('a node edit is one set of d with the new box, and the data is kept as given', async () => {
  const { file, board } = fresh()
  const first = toLayerPath([{ x: 40, y: 60 }, { x: 140, y: 60 }, { x: 90, y: 160 }], true)
  const added = await applyDesignOp(file, { op: 'add', artboard: board, type: 'path', props: { d: first.d, x: first.x, y: first.y } }, services)
  const id = (added.result as { ids: string[] }).ids[0]
  const l0 = added.file!.design.artboards[0].layers[0] as PathLayer
  const subs = anchorsOf(l0.d, { x: l0.x, y: l0.y })!
  // pull the lower anchor out to the right: the box grows both ways
  const next = moveAnchor(subs[0].anchors, 2, [300, 220])
  const p = toLayerPath(next, true)
  const r = await applyDesignOp(added.file!, { op: 'set', artboard: board, layer: id, props: { d: p.d, x: p.x, y: p.y, width: p.width, height: p.height } }, services)
  const l = r.file!.design.artboards[0].layers[0] as PathLayer
  assert.equal(l.d, p.d, 'not scaled to the new box')
  assert.deepEqual([l.x, l.y], [p.x, p.y])
  near(l.width, p.width)
  near(l.height, p.height)
  assert.equal(r.file!.design.artboards[0].layers.length, 1)
})

test('a node edit of a path whose data sits off its origin (an import) keeps the shape where it was', async () => {
  const { file, board } = fresh()
  const added = await applyDesignOp(file, { op: 'add', artboard: board, type: 'path', props: { d: 'M20 20L120 20L120 80Z', x: 10, y: 10 } }, services)
  const id = (added.result as { ids: string[] }).ids[0]
  const l0 = added.file!.design.artboards[0].layers[0] as PathLayer
  const subs = anchorsOf(l0.d, { x: l0.x, y: l0.y })!
  const p = toLayerPath(moveAnchor(subs[0].anchors, 1, [140, 30]), true)
  const r = await applyDesignOp(added.file!, { op: 'set', artboard: board, layer: id, props: { d: p.d, x: p.x, y: p.y, width: p.width, height: p.height } }, services)
  const l = r.file!.design.artboards[0].layers[0] as PathLayer
  const back = anchorsOf(l.d, { x: l.x, y: l.y })![0].anchors
  samePoint([back[0].x, back[0].y], [30, 30])
  samePoint([back[1].x, back[1].y], [140, 30])
  samePoint([back[2].x, back[2].y], [130, 90])
})

test('setting d with a size that does not fit it still scales, as before', async () => {
  const { file, board } = fresh()
  const added = await applyDesignOp(file, { op: 'add', artboard: board, type: 'path', props: { name: 'P', d: 'M0 0L10 10' } }, services)
  // new data 10 wide given with a width of 20: it doesn't fill that width, so it's scaled to it
  const r = await applyDesignOp(added.file!, { op: 'set', artboard: board, layer: 'P', props: { d: 'M0 0L10 10', width: 20 } }, services)
  assert.equal((r.file!.design.artboards[0].layers[0] as PathLayer).d, 'M0 0L20 10')
})

// ----- the text session's end takes the pen and node sessions with it -----

test('ending the text sessions ends the other canvas sessions too, and a listener can be removed', async () => {
  const host = { runsOf: () => null, apply: async () => null, changed() {}, say() {}, added() {}, doneDrawing() {} }
  const texts = new TextSessions(host)
  let ended = 0
  const off = texts.onEnd(() => void ended++)
  await texts.end()
  assert.equal(ended, 1)
  await texts.flush()
  assert.equal(ended, 2)
  off()
  await texts.end()
  assert.equal(ended, 2)
})

test('a pen press on another artboard finishes the path under way and starts a new one there', () => {
  assert.equal(penPress(null, 'a'), 'start')
  assert.equal(penPress({ board: 'a' }, 'a'), 'add')
  assert.equal(penPress({ board: 'a' }, 'b'), 'switch')
})

const cubicAt = (p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point => {
  const u = 1 - t
  return [0, 1].map(k => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]) as Point
}

test('nearestSegment finds the closest point on a segment within the tolerance', () => {
  const subs = anchorsOf('M0 0L100 0', { x: 0, y: 0 })!
  const hit = nearestSegment(subs, [50, 4], 6)
  assert.ok(hit)
  assert.equal(hit!.sub, 0)
  assert.equal(hit!.seg, 0)
  near(hit!.t, 0.5)
  near(hit!.dist, 4)
  assert.equal(nearestSegment(subs, [50, 10], 6), null)
})

test('insertAnchor splits a cubic without changing the curve', () => {
  const sub = anchorsOf('M0 0C0 50 100 50 100 0', { x: 0, y: 0 })![0]
  const next = insertAnchor(sub, 0, 0.5)
  assert.equal(next.anchors.length, 3)
  near(next.anchors[1].x, 50)
  near(next.anchors[1].y, 37.5)
  const [a, b, c] = next.anchors
  for (let k = 0; k <= 20; k++) {
    const t = k / 20
    samePoint(cubicAt([a.x, a.y], a.out!, b.in!, [b.x, b.y], t), cubicAt([0, 0], [0, 50], [100, 50], [100, 0], t / 2))
    samePoint(cubicAt([b.x, b.y], b.out!, c.in!, [c.x, c.y], t), cubicAt([0, 0], [0, 50], [100, 50], [100, 0], 0.5 + t / 2))
  }
})

test('insertAnchor on the closing segment of a closed triangle keeps it closed on the same lines', () => {
  const sub = anchorsOf('M0 0L100 0L50 100Z', { x: 0, y: 0 })![0]
  assert.equal(sub.anchors.length, 3)
  const next = insertAnchor(sub, 2, 0.5)
  assert.equal(next.closed, true)
  assert.equal(next.anchors.length, 4)
  samePoint([next.anchors[3].x, next.anchors[3].y], [25, 50])
  for (const a of next.anchors) assert.ok(!a.in && !a.out)
})

test('toggleSmooth makes a corner smooth along its neighbours and back to a corner', () => {
  const sub: Sub = { closed: false, anchors: [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 0 }] }
  const smooth = toggleSmooth(sub, 1)
  samePoint(smooth.anchors[1].in, [33.33, 50])
  samePoint(smooth.anchors[1].out, [66.67, 50])
  assert.equal(isSmooth(smooth.anchors[1]), true)
  const back = toggleSmooth(smooth, 1)
  assert.ok(!back.anchors[1].in && !back.anchors[1].out)
  const lone = toggleSmooth({ closed: false, anchors: [{ x: 0, y: 0, out: [5, 5] }, { x: 9, y: 9 }] }, 0)
  assert.ok(!lone.anchors[0].out)
})

test('insertAnchor at t=0.3 on an asymmetric cubic, and on a closing cubic, traces the original', () => {
  const sub: Sub = { closed: false, anchors: [{ x: 0, y: 0, out: [10, 80] }, { x: 100, y: 20, in: [60, -30] }] }
  const orig: Point[] = [[0, 0], [10, 80], [60, -30], [100, 20]]
  const next = insertAnchor(sub, 0, 0.3)
  const [a, b, c] = next.anchors
  for (let k = 0; k <= 10; k++) {
    const t = k / 10
    samePoint(cubicAt([a.x, a.y], a.out!, b.in!, [b.x, b.y], t), cubicAt(orig[0], orig[1], orig[2], orig[3], t * 0.3))
    samePoint(cubicAt([b.x, b.y], b.out!, c.in!, [c.x, c.y], t), cubicAt(orig[0], orig[1], orig[2], orig[3], 0.3 + t * 0.7))
  }
  const closed: Sub = { closed: true, anchors: [{ x: 0, y: 0, in: [-30, 40] }, { x: 100, y: 0 }, { x: 50, y: 60, out: [90, 90] }] }
  const split = insertAnchor(closed, 2, 0.4)
  assert.equal(split.anchors.length, 4)
  assert.equal(split.closed, true)
  const [s, m, e] = [split.anchors[2], split.anchors[3], split.anchors[0]]
  for (let k = 0; k <= 10; k++) {
    const t = k / 10
    samePoint(cubicAt([s.x, s.y], s.out!, m.in!, [m.x, m.y], t), cubicAt([50, 60], [90, 90], [-30, 40], [0, 0], t * 0.4))
    samePoint(cubicAt([m.x, m.y], m.out!, e.in!, [e.x, e.y], t), cubicAt([50, 60], [90, 90], [-30, 40], [0, 0], 0.4 + t * 0.6))
  }
})

test('insertAnchor ignores t at the ends and a segment out of range', () => {
  const sub = anchorsOf('M0 0L100 0', { x: 0, y: 0 })![0]
  for (const t of [0, 1, -0.2, 1.5, NaN]) assert.equal(insertAnchor(sub, 0, t), sub)
  assert.equal(insertAnchor(sub, 1, 0.5), sub)
  assert.equal(insertAnchor(sub, -1, 0.5), sub)
})

test('nearestSegment on a curve, a closing segment and a second sub', () => {
  const curve = anchorsOf('M0 0C0 50 100 50 100 0', { x: 0, y: 0 })!
  const top = nearestSegment(curve, [50, 40], 5)
  assert.ok(top)
  near(top!.t, 0.5)
  near(top!.dist, 2.5)
  const tri = anchorsOf('M0 0L100 0L50 100Z', { x: 0, y: 0 })!
  const closing = nearestSegment(tri, [20, 41], 3)
  assert.ok(closing)
  assert.equal(closing!.seg, 2)
  const two = anchorsOf('M0 0L10 0M200 200L300 200', { x: 0, y: 0 })!
  const second = nearestSegment(two, [250, 203], 5)
  assert.ok(second)
  assert.equal(second!.sub, 1)
  assert.equal(second!.seg, 0)
  near(second!.t, 0.5)
})

test('toggleSmooth handles are never empty, and follow uneven neighbours', () => {
  const tri: Sub = { closed: true, anchors: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 50 }] }
  const s = toggleSmooth(tri, 1).anchors[1]
  assert.ok(s.in && s.out)
  assert.ok(Math.hypot(s.in![0] - 100, s.in![1]) > 1)
  assert.ok(Math.hypot(s.out![0] - 100, s.out![1]) > 1)
  assert.equal(isSmooth(s), true)
  const uneven: Sub = { closed: false, anchors: [{ x: 0, y: 0 }, { x: 30, y: 30 }, { x: 130, y: 0 }] }
  const u = toggleSmooth(uneven, 1).anchors[1]
  assert.equal(isSmooth(u), true)
  assert.ok(Math.hypot(u.out![0] - 30, u.out![1] - 30) > Math.hypot(u.in![0] - 30, u.in![1] - 30))
})

test('toggleSmooth on the end of an open sub keeps the one handle that draws, and on a closed wrap uses both neighbours', () => {
  const open: Sub = { closed: false, anchors: [{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 90 }] }
  const first = toggleSmooth(open, 0).anchors[0]
  assert.ok(!first.in)
  samePoint(first.out, [30, 0])
  const last = toggleSmooth(open, 2).anchors[2]
  assert.ok(!last.out)
  samePoint(last.in, [90, 60])
  assert.ok(toLayerPath(toggleSmooth(open, 0).anchors, false).d.includes('C'))
  const ring: Sub = { closed: true, anchors: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }
  const w = toggleSmooth(ring, 0).anchors[0]
  assert.equal(isSmooth(w), true)
  samePoint(w.out, [16.67, -16.67])
  samePoint(w.in, [-16.67, 16.67])
})

test('point presses prefer anchors and handles over nearby segments', () => {
  assert.equal(pointPress(true, false, false, true, false), 'toggle')
  assert.equal(pointPress(true, false, false, false, true), 'toggle')
  assert.equal(pointPress(true, false, false, false, false), 'drag')
  assert.equal(pointPress(true, false, true, false, false), 'drag')
  assert.equal(pointPress(false, true, false, false, false), 'drag')
  assert.equal(pointPress(false, false, true, false, false), 'insert')
  assert.equal(pointPress(false, false, false, false, false), 'none')
})

test('the point editing hint uses ASCII punctuation', () => {
  assert.doesNotMatch(EDIT_POINTS_HINT, /\u2014/)
})

test('an open endpoint is smooth when it has its drawn handle', () => {
  const open: Sub = { closed: false, anchors: [{ x: 0, y: 0 }, { x: 9, y: 0 }] }
  const smoothStart = toggleSmooth(open, 0)
  const smoothBoth = toggleSmooth(smoothStart, 1)
  assert.equal(isSmoothAt(smoothBoth, 0), true)
  assert.equal(isSmoothAt(smoothBoth, 1), true)
  assert.equal(isSmoothAt(toggleSmooth(smoothBoth, 0), 0), false)
  assert.equal(isSmoothAt({ ...smoothBoth, closed: true }, 0), false)
})

test('segment presses use screen pixels under rotation, nonuniform scale and zoom', () => {
  const subs: Sub[] = [{ closed: false, anchors: [{ x: 0, y: 0 }, { x: 20, y: 0 }] }]
  // The layer's line is vertical at x=10 in artboard coordinates. At 2x zoom its reach is 3 board units.
  const matrix: [number, number, number, number, number, number] = [0, 2, -0.25, 0, 10, 20]
  const hit = segmentAt(subs, [12.9, 40], 2, matrix)
  assert.ok(hit)
  assert.equal(hit.seg, 0)
  near(hit.t, 0.5)
  assert.equal(segmentAt(subs, [13.1, 40], 2, matrix), null)
})

test('a subsequent segment press finds its segment in the latest anchors', () => {
  let subs: Sub[] = [{ closed: false, anchors: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }]
  const matrix: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0]
  for (const x of [25, 75]) {
    const hit = segmentAt(subs, [x, 0], 1, matrix)
    assert.ok(hit)
    subs = [insertAnchor(subs[0], hit.seg, hit.t)]
  }
  assert.equal(subs[0].anchors.length, 4)
  near(subs[0].anchors[1].x, 25, 0.05)
  near(subs[0].anchors[2].x, 75, 0.05)
})

test('undoing an insertion clears the selected index before it can target an endpoint', () => {
  const before = 'M0 0L100 0'
  const after = 'M0 0L50 0L100 0'
  const selected = { s: 0, i: 1, d: after }
  assert.deepEqual(selectedPointOn(selected, after), selected)
  const undone = selectedPointOn(selected, before)
  assert.equal(undone, null)
  assert.equal(selectedPointOn(undone, after), null)
})

test('splitting and moving points on a magnified Pencil path preserves local precision through set', async () => {
  const design = newDesign('instagram')
  const board = design.artboards[0]
  let file: DesignFile = { design, assets: {} }
  const grouped = await applyDesignOp(file, { op: 'add', type: 'group', props: { name: 'Magnified', scaleX: 10000, scaleY: 10000 } }, {})
  file = grouped.file!
  const parent = file.design.artboards[0].layers[0].id
  const start = { x: 201.3, y: 307.3 }
  const end = { x: 221.3, y: 307.3 }
  const fitted = fitPencilPath([start, end], 2.5, [0.0001, 0, 0, 0.0001, 0, 0])!
  const added = await applyDesignOp(file, { op: 'add', type: 'path', parent, props: fitted }, {})
  file = added.file!
  const placedPath = () => placeAll(file.design.artboards[0].layers, board).find(q => q.layer.type === 'path')!
  const getSubs = (q: ReturnType<typeof placedPath>) => anchorsOf((q.layer as PathLayer).d, q.box)!
  const measure = (q: ReturnType<typeof placedPath>) => {
    const local = transformPath(parsePath((q.layer as PathLayer).d), translate(q.box.x, q.box.y))
    return pathMeasure(pathToString(transformPath(local, nodeMatrix(q))))!
  }
  const before = placedPath()
  const split = insertAnchor(getSubs(before)[0], 0, 0.5)
  const edited = await applyDesignOp(file, { op: 'set', layer: before.layer.id, props: nodePathProps(before, [split], true) }, {})
  file = edited.file!
  const after = placedPath()
  assert.deepEqual(after.box, before.box)
  assert.equal(getSubs(after)[0].anchors.length, 3)
  const curve = measure(after)
  near(curve.length, 20)
  near(curve.at(0).x, start.x)
  near(curve.at(0).y, start.y)
  near(curve.at(curve.length).x, end.x)
  near(curve.at(curve.length).y, end.y)

  const sub = getSubs(after)[0]
  const moved = moveAnchor(sub.anchors, 1, [0.02113, 0.03114])
  const changed = await applyDesignOp(file, { op: 'set', layer: after.layer.id, props: nodePathProps(after, [{ ...sub, anchors: moved }]) }, {})
  file = changed.file!
  const movedCurve = measure(placedPath())
  near(movedCurve.at(0).x, start.x)
  near(movedCurve.at(0).y, start.y)
  near(movedCurve.at(movedCurve.length).x, end.x)
  near(movedCurve.at(movedCurve.length).y, end.y)
  const middle = getSubs(placedPath())[0].anchors[1]
  near(middle.x * 10000, 211.3)
  near(middle.y * 10000, 311.4)
})

test('editing a rotated Pencil path preserves its rendered pivot under a magnified parent', async () => {
  const design = newDesign('instagram')
  const board = design.artboards[0]
  let file: DesignFile = { design, assets: {} }
  const grouped = await applyDesignOp(file, { op: 'add', type: 'group', props: { scaleX: 10000, scaleY: 10000 } }, {})
  file = grouped.file!
  const parent = file.design.artboards[0].layers[0].id
  const fitted = fitPencilPath([{ x: 201.3, y: 307.3 }, { x: 221.3, y: 307.3 }], 2.5, [0.0001, 0, 0, 0.0001, 0, 0])!
  const added = await applyDesignOp(file, { op: 'add', type: 'path', parent, props: { ...fitted, rotation: 30 } }, {})
  file = added.file!
  const placedPath = () => placeAll(file.design.artboards[0].layers, board).find(q => q.layer.type === 'path')!
  const getSub = (q: ReturnType<typeof placedPath>) => anchorsOf((q.layer as PathLayer).d, q.box)![0]
  const before = placedPath()
  const sub = insertAnchor(getSub(before), 0, 0.5)
  const original = sub.anchors.map(({ x, y }) => apply(nodeMatrix(before), [x, y]))
  for (const delta of [0.001, 0.014]) {
    const target: Point = [sub.anchors[1].x, sub.anchors[1].y + delta]
    const wanted = apply(nodeMatrix(before), target)
    const moved = moveAnchor(sub.anchors, 1, target)
    const changed = await applyDesignOp(added.file!, { op: 'set', layer: before.layer.id, props: nodePathProps(before, [{ ...sub, anchors: moved }]) }, {})
    file = changed.file!
    const after = placedPath()
    const actual = getSub(after).anchors.map(({ x, y }) => apply(nodeMatrix(after), [x, y]))
    samePoint(actual[0], original[0])
    samePoint(actual[1], wanted)
    samePoint(actual[2], original[2])
  }
})
