import type { Box, Point } from '../../../shared/design/geometry'
import { type Seg, parsePath, pathBounds, pathToString, transformPath, withoutArcs } from '../../../shared/design/path'

// The pen's pure part: anchors with handles, the path data they make in a layer's own box, the anchors back from path
// data, and the edits made to them. No DOM. Points are in whatever space the caller keeps them (the canvas uses the
// layer's parent space, where its x and y are read).

/** One point of a path and the handles of the curves on each side of it (absolute points; none means a corner there). */
export interface Anchor { x: number; y: number; in?: Point; out?: Point }
/** One subpath: its anchors in order, and whether it closes back to the first. */
export interface Sub { anchors: Anchor[]; closed: boolean }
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

/**
 * What a pen press does: with no path under way it starts one; on the artboard the path is on it adds an anchor; on
 * another artboard it finishes that path and starts a new one at the press (Ruling 13), keeping the pen.
 */
export function penPress(under: { board: string } | null, board: string): 'start' | 'add' | 'switch' {
  if (!under) return 'start'
  return under.board === board ? 'add' : 'switch'
}
