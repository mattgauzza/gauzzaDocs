// Sharp arrow tips: a stroke drawn all the way to an arrowhead's point shows on either side of it, so the drawn line
// stops one head length short, at the head's base, and the head (whose base sits on that point) reaches the true end.
// Lengths are straight-line distances from the end (a head is a straight triangle). A short last segment is walked back
// across the ones before it only while they run in line with it; across a turn the end is left alone, so the head's
// tip always lands on the true end and points along the final direction.

import { arcToCubics, parsePath, pathToString, type Seg } from './path'

type Pt = [number, number]

/** An arrowhead is this many stroke widths long, and as wide at its base (see the marker in render.ts). */
export const HEAD_LENGTH = 4

/** A trimmed shape, and which ends were trimmed (their head's base sits on the new end; the others keep the old head). */
export interface Trim<T> { shape: T; start: boolean; end: boolean }

const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const lerp = (a: Pt, b: Pt, u: number): Pt => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]

const SIN_1_DEGREE = Math.sin(Math.PI / 180)

/** Whether the move from a to b points the way `dir` does, within a degree (a move of no length goes with any). */
function inLine(a: Pt, b: Pt, dir: Pt): boolean {
  const [x, y] = [b[0] - a[0], b[1] - a[1]]
  const len = Math.hypot(x, y) * Math.hypot(dir[0], dir[1])
  if (len === 0) return true
  return x * dir[0] + y * dir[1] > 0 && Math.abs(x * dir[1] - y * dir[0]) <= SIN_1_DEGREE * len
}

/**
 * A polyline with `t` taken off its end. When the last segment is too short the cut walks back over the one before, but
 * only while it runs in line with the last (within a degree): the head points along the last direction, so across a
 * turn it would miss the true end. Null (leave the end alone) when it would cross a turn or no length is left.
 */
function trimPointsEnd(pts: Pt[], t: number): Pt[] | null {
  const last = pts.length - 1
  const dir: Pt = [pts[last][0] - pts[last - 1][0], pts[last][1] - pts[last - 1][1]]
  if (!dir[0] && !dir[1]) return null // a last segment of no length has no direction to head along
  let left = t
  for (let i = last; i > 0; i--) {
    if (!inLine(pts[i - 1], pts[i], dir)) return null
    const len = dist(pts[i - 1], pts[i])
    if (len > left) return [...pts.slice(0, i), lerp(pts[i], pts[i - 1], left / len)]
    left -= len
  }
  return null
}

/**
 * A polyline (a line is two points) with `t` taken off the start and/or the end. An end that would leave nothing of the
 * line is left as it is, so it never collapses; the head just draws over it. The end is cut first, then the start from
 * what is left.
 */
export function trimPoints(pts: Pt[], t: number, start: boolean, end: boolean): Trim<Pt[]> {
  const done = { shape: pts.map(p => [...p] as Pt), start: false, end: false }
  if (pts.length < 2 || !(t > 0)) return done
  if (end) {
    const cut = trimPointsEnd(done.shape, t)
    if (cut) [done.shape, done.end] = [cut, true]
  }
  if (start) {
    const cut = trimPointsEnd([...done.shape].reverse(), t)
    if (cut) [done.shape, done.start] = [cut.reverse(), true]
  }
  return done
}

/** A cubic split at u: [left, right], each as 4 points. */
function splitCubic(p: Pt[], u: number): [Pt[], Pt[]] {
  const a = lerp(p[0], p[1], u)
  const b = lerp(p[1], p[2], u)
  const c = lerp(p[2], p[3], u)
  const d = lerp(a, b, u)
  const e = lerp(b, c, u)
  const f = lerp(d, e, u)
  return [[p[0], a, d, f], [f, e, c, p[3]]]
}

/**
 * The parameter of the point on a cubic that is `t` from its end, the one nearest the end: u steps down from 1 to the
 * first point at least `t` away, and only that interval is bisected (a curve that loops back can be `t` from its end
 * more than once). Null when no point of the curve is that far.
 */
function cut(p: Pt[], t: number): number | null {
  const STEPS = 64
  for (let k = STEPS - 1; k >= 0; k--) {
    const u = k / STEPS
    if (dist(p[3], splitCubic(p, u)[0][3]) < t) continue
    let lo = u // at least t away
    let hi = (k + 1) / STEPS // closer than t
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2
      if (dist(p[3], splitCubic(p, mid)[0][3]) >= t) lo = mid
      else hi = mid
    }
    return (lo + hi) / 2
  }
  return null
}

const num = (x: number): number => Math.round(x * 1000) / 1000

/** A piece of a path as a cubic's 4 points; `src` is the segment it came from while it is untouched. */
interface Edge { p: Pt[]; line: boolean; src: Seg | null }

/**
 * Takes `t` off the end of the pieces. Like trimPointsEnd, it walks back over a piece only when that is a straight line
 * in line with the last piece (a curve, or a turn, stops it); null (leave the end alone) when it can't.
 */
function trimEdgesEnd(edges: Edge[], t: number): Edge[] | null {
  if (!edges.length) return null
  const lastEdge = edges[edges.length - 1]
  const dir: Pt = [lastEdge.p[3][0] - lastEdge.p[0][0], lastEdge.p[3][1] - lastEdge.p[0][1]]
  let left = t
  for (let i = edges.length - 1; i >= 0; i--) {
    const e = edges[i]
    if (i < edges.length - 1 && !(lastEdge.line && (dir[0] || dir[1]) && e.line && inLine(e.p[0], e.p[3], dir))) return null
    const chord = dist(e.p[0], e.p[3])
    const u = chord > left ? cut(e.p, left) : null
    if (u !== null) return [...edges.slice(0, i), { p: splitCubic(e.p, u)[0], line: e.line, src: null }]
    left -= chord
  }
  return null
}

const reversed = (edges: Edge[]): Edge[] => edges.map(e => ({ ...e, p: [...e.p].reverse() })).reverse()

/**
 * Path data with `t` taken off the start and/or the end, for a path that is a single open subpath (one M, no Z): the
 * end is cut where the curve is `t` from its end (walking back over whole segments), and the head carries on along the
 * tangent there. Arcs become cubics. Anything else (closed, several subpaths, nothing longer than `t`) is null.
 */
export function trimPath(d: string, t: number, start: boolean, end: boolean): Trim<string> | null {
  const segs = parsePath(d)
  if (segs.length < 2 || segs[0].c !== 'M' || !(t > 0)) return null
  if (segs.some((s, i) => (s.c === 'M' && i > 0) || s.c === 'Z')) return null
  let edges: Edge[] = []
  let at: Pt = [segs[0].v[0], segs[0].v[1]]
  for (const s of segs.slice(1)) {
    const to: Pt = [s.v[s.v.length - 2], s.v[s.v.length - 1]]
    if (s.c === 'L') edges.push({ p: [at, lerp(at, to, 1 / 3), lerp(at, to, 2 / 3), to], line: true, src: s })
    else if (s.c === 'C') edges.push({ p: [at, [s.v[0], s.v[1]], [s.v[2], s.v[3]], to], line: false, src: s })
    else if (s.c === 'Q') {
      const c: Pt = [s.v[0], s.v[1]]
      edges.push({ p: [at, lerp(at, c, 2 / 3), lerp(to, c, 2 / 3), to], line: false, src: s })
    } else {
      const [rx, ry, rot, large, sweep, x, y] = s.v
      for (const v of arcToCubics(at[0], at[1], rx, ry, rot, !!large, !!sweep, x, y)) {
        edges.push({ p: [at, [v[0], v[1]], [v[2], v[3]], [v[4], v[5]]], line: false, src: null })
        at = [v[4], v[5]]
      }
    }
    at = to
  }
  if (!edges.length) return null
  const done = { shape: '', start: false, end: false }
  if (end) {
    const cutEnd = trimEdgesEnd(edges, t)
    if (cutEnd) [edges, done.end] = [cutEnd, true]
  }
  if (start) {
    const cutStart = trimEdgesEnd(reversed(edges), t)
    if (cutStart) [edges, done.start] = [reversed(cutStart), true]
  }
  if (!done.start && !done.end) return null
  const out: Seg[] = [{ c: 'M', v: [num(edges[0].p[0][0]), num(edges[0].p[0][1])] }]
  for (const e of edges) {
    if (e.src) out.push(e.src)
    else if (e.line) out.push({ c: 'L', v: [num(e.p[3][0]), num(e.p[3][1])] })
    else out.push({ c: 'C', v: [e.p[1], e.p[2], e.p[3]].flatMap(q => [num(q[0]), num(q[1])]) })
  }
  done.shape = pathToString(out)
  return done
}
