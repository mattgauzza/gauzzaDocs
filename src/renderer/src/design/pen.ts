import { type Box, type Point, boxOf } from '../../../shared/design/geometry'
import { type Seg, parsePath, parseTransform, pathBounds, pathToString, transformPath, translate, withoutArcs } from '../../../shared/design/path'
import { transformOf } from '../../../shared/design/render'
import { num } from '../../../shared/design/text'
import type { Layer } from '../../../shared/design/types'
import { IDENTITY, type Matrix, type Placed, apply, invert, multiply, ownMatrix } from './selection'

// The pen's pure part: anchors with handles, the path data they make in a layer's own box, the anchors back from path
// data, and the edits made to them. No DOM. Points are in whatever space the caller keeps them (the canvas uses the
// layer's parent space, where its x and y are read).

/** One point of a path and the handles of the curves on each side of it (absolute points; none means a corner there). */
export interface Anchor { x: number; y: number; in?: Point; out?: Point }
/** One subpath: its anchors in order, and whether it closes back to the first. */
export interface Sub { anchors: Anchor[]; closed: boolean }
/** The chosen anchor index belongs to the path data that was visible when it was chosen. */
export interface PointSelection { s: number; i: number; d: string }

export function selectedPointOn(selection: PointSelection | null, d: string | undefined): PointSelection | null {
  return selection?.d === d ? selection : null
}
/** What a `path` layer holds: its box (position, and size from its data's own bounds) and its data in that box. */
export interface LayerPath { x: number; y: number; width: number; height: number; d: string }

/** Rounded to 0.001 (and never -0). */
const r3 = (v: number): number => Math.round(v * 1000) / 1000 + 0
const same = (a: Point, b: Point): boolean => Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9
const at = (p: Anchor): Point => [p.x, p.y]

/** The segments the subpaths draw: lines between corners, a cubic when either end has a handle there. */
export function pathSegs(subs: Sub[]): Seg[] {
  const out: Seg[] = []
  for (const { anchors: a, closed } of subs) {
    if (!a.length) continue
    out.push({ c: 'M', v: [a[0].x, a[0].y] })
    const link = (p: Anchor, q: Anchor) => {
      if (p.out || q.in) out.push({ c: 'C', v: [...(p.out ?? at(p)), ...(q.in ?? at(q)), q.x, q.y] })
      else out.push({ c: 'L', v: [q.x, q.y] })
    }
    for (let i = 1; i < a.length; i++) link(a[i - 1], a[i])
    if (closed) {
      if (a.length > 1 && (a[a.length - 1].out || a[0].in)) link(a[a.length - 1], a[0])
      out.push({ c: 'Z', v: [] })
    }
  }
  return out
}

/**
 * The layer a set of subpaths makes: its box is the bounds of what they draw (curve extremes included, not their
 * handles), and `d` is in the box's coordinates, as `path` layers keep it, to three decimals.
 */
export function layerPathOf(subs: Sub[]): LayerPath {
  const segs = pathSegs(subs)
  const b = pathBounds(segs) ?? { x: segs[0]?.v[0] ?? 0, y: segs[0]?.v[1] ?? 0, w: 0, h: 0 }
  const [x, y] = [r3(b.x), r3(b.y)]
  return { x, y, width: r3(b.w), height: r3(b.h), d: pathToString(transformPath(segs, [1, 0, 0, 1, -x, -y])) }
}

/**
 * The renderer emits path x and y in hundredths. Store any fractional remainder in the curves and give the path
 * a box that contains them. Keep the controls' precision so a parent transform does not magnify rounding errors.
 */
export function preciseLayerPath(segs: Seg[], fullPrecision = true): LayerPath {
  const b = pathBounds(segs) ?? { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.floor(b.x * 100) / 100
  const y = Math.floor(b.y * 100) / 100
  return { x, y, width: b.x + b.w - x, height: b.y + b.h - y, d: pathToString(transformPath(segs, translate(-x, -y)), fullPrecision ? String : undefined) }
}

/** The layer one subpath makes. */
export const toLayerPath = (anchors: Anchor[], closed: boolean): LayerPath => layerPathOf([{ anchors, closed }])

/**
 * Like layerPathOf for a layer that is turned or scaled (`linear`: the a, b, c, d of its own matrix) about the center
 * `from` of its old box. A new box has a new center, and the turn is about that, so the whole path would slip; the
 * anchors are shifted by exactly the slip, so every anchor not touched stays where it is drawn.
 */
export function layerPathKeeping(subs: Sub[], linear: [number, number, number, number], from: Point): LayerPath {
  const first = layerPathOf(subs)
  const [dx, dy] = [first.x + first.width / 2 - from[0], first.y + first.height / 2 - from[1]]
  const [a, b, c, d] = linear
  const [sx, sy] = [(a - 1) * dx + c * dy, b * dx + (d - 1) * dy]
  if (Math.abs(sx) < 1e-6 && Math.abs(sy) < 1e-6) return first
  return layerPathOf(subs.map(s => ({ ...s, anchors: mapAnchors(s.anchors, ([x, y]) => [x + sx, y + sy]) })))
}

/** The composed transform the SVG renderer actually writes for this chain. */
export function renderedTransform(layers: Layer[]): Matrix {
  return layers.reduce((m, layer) => multiply(m, parseTransform(transformOf(layer)) ?? IDENTITY), IDENTITY)
}

function needsPreciseNodes(q: Placed): boolean {
  if (q.layer.type !== 'path') return false
  const [a, b, c, d] = q.matrix
  // Past 10x, three-decimal local rounding can change the artboard fit's hundredths.
  return Math.max(Math.hypot(a, b), Math.hypot(c, d)) > 10 ||
    parsePath(q.layer.d).some(seg => seg.v.some(v => Math.abs(v - r3(v)) > 1e-9))
}

/** Maps anchors to the curve as drawn, accounting for the origin the renderer emitted. */
export function nodeMatrix(q: Placed): Matrix {
  if (!needsPreciseNodes(q)) return q.matrix
  const { x, y } = q.box
  return multiply(renderedTransform([...q.ancestors, q.layer]), translate(Number(num(x)) - x, Number(num(y)) - y))
}

/** The props a node edit writes. Precise edits keep the old box when refitting would move the rendered pivot. */
export function nodePathProps(q: Placed, subs: Sub[], split = false): Pick<LayerPath, 'd'> & Partial<LayerPath> {
  const { x, y, w, h } = boxOf(q.layer)
  if (!needsPreciseNodes(q)) {
    const [a, b, c, d] = ownMatrix(q.layer)
    return layerPathKeeping(subs, [a, b, c, d], [x + w / 2, y + h / 2])
  }
  const segs = pathSegs(subs)
  const dx = Number(num(x)) - x
  const dy = Number(num(y)) - y
  if (!split) {
    const fitted = preciseLayerPath(transformPath(segs, translate(dx, dy)))
    // The SVG rounds a layer's pivot as well as its origin. Keep the current box if the actual transform
    // would change at the new center. Moving the point can then extend the curve past the selection box.
    if (transformOf({ ...q.layer, ...fitted }) === transformOf(q.layer)) return fitted
  }
  return { d: pathToString(transformPath(segs, translate(-x, -y)), String) }
}

/** Every point of the anchors (positions and handles) through `f`. */
export function mapAnchors(a: Anchor[], f: (p: Point) => Point): Anchor[] {
  return a.map(p => {
    const [x, y] = f(at(p))
    return { x, y, ...(p.in ? { in: f(p.in) } : {}), ...(p.out ? { out: f(p.out) } : {}) }
  })
}

/**
 * The subpaths of path data whose origin sits at `box` (a layer's x and y): one entry each, quadratics as cubics and arcs
 * converted first. A handle that sits on its anchor is no handle. A subpath closed by a line or curve back to its start
 * is closed on that first anchor. null when there is nothing to edit (fewer than two points in every subpath).
 */
export function anchorsOf(d: string, box: Pick<Box, 'x' | 'y'>): Sub[] | null {
  const subs: Sub[] = []
  let cur: Sub | null = null
  const shift = (p: Point): Point => [p[0] + box.x, p[1] + box.y]
  const close = (s: Sub) => {
    s.closed = true
    const [first, last] = [s.anchors[0], s.anchors[s.anchors.length - 1]]
    if (s.anchors.length > 1 && same(at(first), at(last))) {
      if (last.in) first.in = last.in
      s.anchors.pop()
    }
  }
  for (const s of withoutArcs(parsePath(d))) {
    if (s.c === 'M') {
      cur = { anchors: [{ x: s.v[0], y: s.v[1] }], closed: false }
      subs.push(cur)
    } else if (s.c === 'Z') {
      if (cur) close(cur)
      cur = null
    } else if (cur) {
      const last = cur.anchors[cur.anchors.length - 1]
      const p = at(last)
      let c1: Point | null = null
      let c2: Point | null = null
      let end: Point
      if (s.c === 'L') end = [s.v[0], s.v[1]]
      else if (s.c === 'C') {
        c1 = [s.v[0], s.v[1]]
        c2 = [s.v[2], s.v[3]]
        end = [s.v[4], s.v[5]]
      } else {
        const q: Point = [s.v[0], s.v[1]]
        end = [s.v[2], s.v[3]]
        c1 = [p[0] + ((q[0] - p[0]) * 2) / 3, p[1] + ((q[1] - p[1]) * 2) / 3]
        c2 = [end[0] + ((q[0] - end[0]) * 2) / 3, end[1] + ((q[1] - end[1]) * 2) / 3]
      }
      if (c1 && !same(c1, p)) last.out = c1
      const next: Anchor = { x: end[0], y: end[1] }
      if (c2 && !same(c2, end)) next.in = c2
      cur.anchors.push(next)
    }
  }
  const out = subs.filter(s => s.anchors.length > 1).map(s => ({ closed: s.closed, anchors: mapAnchors(s.anchors, shift) }))
  return out.length ? out : null
}

/** Anchor `i` moved to `to`, its handles with it. */
export function moveAnchor(a: Anchor[], i: number, to: Point): Anchor[] {
  return a.map((p, k) => {
    if (k !== i) return p
    const [dx, dy] = [to[0] - p.x, to[1] - p.y]
    return { x: to[0], y: to[1], ...(p.in ? { in: [p.in[0] + dx, p.in[1] + dy] as Point } : {}), ...(p.out ? { out: [p.out[0] + dx, p.out[1] + dy] as Point } : {}) }
  })
}

/**
 * Handle `which` of anchor `i` moved to `to`. With `mirror` the other handle goes opposite it through the anchor, at its
 * own length (as long as the moved one when it had none). A handle moved onto its anchor is removed.
 */
export function moveHandle(a: Anchor[], i: number, which: 'in' | 'out', to: Point, mirror: boolean): Anchor[] {
  const other = which === 'in' ? 'out' : 'in'
  return a.map((p, k) => {
    if (k !== i) return p
    const next: Anchor = { ...p }
    const put = (key: 'in' | 'out', h: Point) => {
      if (same(h, at(p))) delete next[key]
      else next[key] = h
    }
    put(which, to)
    const [dx, dy] = [p.x - to[0], p.y - to[1]]
    const len = Math.hypot(dx, dy)
    if (mirror && len > 0) {
      const o = p[other]
      const keep = o ? Math.hypot(o[0] - p.x, o[1] - p.y) : len
      put(other, [p.x + (dx / len) * keep, p.y + (dy / len) * keep])
    }
    return next
  })
}

/** The anchors without anchor `i`. */
export const deleteAnchor = (a: Anchor[], i: number): Anchor[] => a.filter((_, k) => k !== i)

/** Whether the anchor's two handles point opposite ways along one line (moving one should carry the other). */
export function isSmooth(p: Anchor): boolean {
  if (!p.in || !p.out) return false
  const [ax, ay] = [p.in[0] - p.x, p.in[1] - p.y]
  const [bx, by] = [p.out[0] - p.x, p.out[1] - p.y]
  const scale = Math.hypot(ax, ay) * Math.hypot(bx, by)
  return scale > 0 && Math.abs(ax * by - ay * bx) <= 1e-3 * scale && ax * bx + ay * by < 0
}

/** Open endpoints draw only one handle. */
export function isSmoothAt(sub: Sub, i: number): boolean {
  const a = sub.anchors[i]
  if (!sub.closed) {
    if (i === 0) return !!a.out
    if (i === sub.anchors.length - 1) return !!a.in
  }
  return isSmooth(a)
}

export const EDIT_POINTS_HINT = 'Drag points and handles. Click a line to add a point. Double-click a point to make it smooth or a corner. Delete removes a point. Esc when done.'

export function pointPress(hitAnchor: boolean, hitHandle: boolean, onSegment: boolean, alt: boolean, double: boolean): 'drag' | 'toggle' | 'insert' | 'none' {
  if (hitAnchor && (alt || double)) return 'toggle'
  if (hitAnchor || hitHandle) return 'drag'
  return onSegment ? 'insert' : 'none'
}

/** The cubic of segment `seg` of a sub (from anchor seg to the next, wrapping when closed): its four points. */
function segPoints(sub: Sub, seg: number): [Point, Point, Point, Point] {
  const [p, q] = [sub.anchors[seg], sub.anchors[(seg + 1) % sub.anchors.length]]
  return [at(p), p.out ?? at(p), q.in ?? at(q), at(q)]
}

const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
const cubicPoint = (c: [Point, Point, Point, Point], t: number): Point => {
  const [ab, bc, cd] = [lerp(c[0], c[1], t), lerp(c[1], c[2], t), lerp(c[2], c[3], t)]
  return lerp(lerp(ab, bc, t), lerp(bc, cd, t), t)
}

/**
 * The point of the subpaths' segments nearest `pt` within `tolerance`: which sub and segment (segment i runs from anchor
 * i to i+1; a closed sub's closing segment is the last), the parameter t on it, and the distance. Each segment is sampled
 * at 64 steps and the best t refined by 8 bisection steps. null when nothing is that near.
 */
export function nearestSegment(subs: Sub[], pt: Point, tolerance: number, distance = (dx: number, dy: number) => Math.hypot(dx, dy)): { sub: number; seg: number; t: number; dist: number } | null {
  let best: { sub: number; seg: number; t: number; dist: number } | null = null
  subs.forEach((sub, si) => {
    const n = sub.anchors.length
    const count = sub.closed && n > 1 ? n : n - 1
    for (let seg = 0; seg < count; seg++) {
      const c = segPoints(sub, seg)
      const d = (t: number): number => {
        const q = cubicPoint(c, t)
        return distance(q[0] - pt[0], q[1] - pt[1])
      }
      let [bt, bd] = [0, d(0)]
      for (let k = 1; k <= 64; k++) {
        const dk = d(k / 64)
        if (dk < bd) [bt, bd] = [k / 64, dk]
      }
      let step = 1 / 64
      for (let k = 0; k < 8; k++) {
        const [lo, hi] = [Math.max(0, bt - step), Math.min(1, bt + step)]
        const [dl, dh] = [d(lo), d(hi)]
        if (dl < bd && dl <= dh) [bt, bd] = [lo, dl]
        else if (dh < bd) [bt, bd] = [hi, dh]
        step /= 2
      }
      if (bd <= tolerance && (!best || bd < best.dist)) best = { sub: si, seg, t: bt, dist: bd }
    }
  })
  return best
}

/** The interior segment hit by a point on the artboard, with six screen pixels of reach. */
export function segmentAt(subs: Sub[], boardPt: Point, zoom: number, matrix: Matrix): ReturnType<typeof nearestSegment> {
  const inv = invert(matrix)
  if (!inv) return null
  const [a, b, c, d] = matrix
  const hit = nearestSegment(subs, apply(inv, boardPt), 6 / zoom, (dx, dy) => Math.hypot(a * dx + c * dy, b * dx + d * dy))
  return hit && hit.t > 0 && hit.t < 1 ? hit : null
}

/**
 * The sub with a new anchor on segment `seg` at `t`: the cubic is split with de Casteljau (a straight segment is a cubic
 * with its handles on its ends) and the handles of the new anchor and of its two neighbours are set from the split, so the
 * drawn curve is unchanged. A split of a straight segment stays straight. On a closed sub's closing segment the new anchor
 * goes last.
 */
export function insertAnchor(sub: Sub, seg: number, t: number): Sub {
  const count = sub.closed ? sub.anchors.length : sub.anchors.length - 1
  if (!(t > 0 && t < 1) || !Number.isInteger(seg) || seg < 0 || seg >= count) return sub
  const [p0, p1, p2, p3] = segPoints(sub, seg)
  const [ab, bc, cd] = [lerp(p0, p1, t), lerp(p1, p2, t), lerp(p2, p3, t)]
  const [abc, bcd] = [lerp(ab, bc, t), lerp(bc, cd, t)]
  const mid = lerp(abc, bcd, t)
  const straight = !sub.anchors[seg].out && !sub.anchors[(seg + 1) % sub.anchors.length].in
  const anchors = sub.anchors.map(a => ({ ...a }))
  const [a, b] = [anchors[seg], anchors[(seg + 1) % anchors.length]]
  const fresh: Anchor = { x: mid[0], y: mid[1] }
  if (!straight) {
    a.out = ab
    b.in = cd
    fresh.in = abc
    fresh.out = bcd
  }
  anchors.splice(seg + 1, 0, fresh)
  return { ...sub, anchors }
}

/**
 * Anchor `i` switched: smooth (or with a lone handle) becomes a corner with both handles removed; a corner becomes smooth,
 * its handles along the line from the previous anchor to the next (an end anchor of an open sub has only its one
 * neighbour) and a third as long as the distance to each neighbour, taken along that line.
 */
export function toggleSmooth(sub: Sub, i: number): Sub {
  const p = sub.anchors[i]
  if (p.in || p.out) {
    const { in: _in, out: _out, ...corner } = p
    return { ...sub, anchors: sub.anchors.map((a, k) => (k === i ? corner : a)) }
  }
  const n = sub.anchors.length
  const prev = i > 0 ? sub.anchors[i - 1] : sub.closed ? sub.anchors[n - 1] : null
  const next = i < n - 1 ? sub.anchors[i + 1] : sub.closed ? sub.anchors[0] : null
  const [from, to] = [prev ?? p, next ?? p]
  const len = Math.hypot(to.x - from.x, to.y - from.y)
  if (!len) return sub
  const u: Point = [(to.x - from.x) / len, (to.y - from.y) / len]
  // A third of the neighbour's distance along the chord, never behind the point and never under a twelfth of the distance
  // (a neighbour square to the chord would otherwise leave a handle of no length).
  const reach = (q: Anchor, sign: 1 | -1): number => {
    const d = Math.hypot(q.x - p.x, q.y - p.y)
    return Math.max(sign * ((q.x - p.x) * u[0] + (q.y - p.y) * u[1]), d / 12) / 3
  }
  const [lin, lout] = [prev ? reach(prev, -1) : reach(next!, 1), next ? reach(next, 1) : reach(prev!, -1)]
  // An end of an open sub has one side only; its other handle would draw nothing and be lost on the way back from data.
  const smooth: Anchor = { x: p.x, y: p.y }
  if (prev) smooth.in = [p.x - u[0] * lin, p.y - u[1] * lin]
  if (next) smooth.out = [p.x + u[0] * lout, p.y + u[1] * lout]
  return { ...sub, anchors: sub.anchors.map((a, k) => (k === i ? smooth : a)) }
}

/**
 * What a pen press does: with no path under way it starts one; on the artboard the path is on it adds an anchor; on
 * another artboard it finishes that path and starts a new one at the press (Ruling 13), keeping the pen.
 */
export function penPress(under: { board: string } | null, board: string): 'start' | 'add' | 'switch' {
  if (!under) return 'start'
  return under.board === board ? 'add' : 'switch'
}
