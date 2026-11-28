// Sharp arrow tips: a stroke drawn all the way to an arrowhead's point shows on either side of it, so the drawn line
// stops one head length short, at the head's base, and the head (whose base sits on that point) reaches the true end.

import { arcToCubics, parsePath, pathToString, type Seg } from './path'

type Pt = [number, number]

/** An arrowhead is this many stroke widths long, and as wide at its base (see the marker in render.ts). */
export const HEAD_LENGTH = 4

/** A trimmed shape, and which ends were trimmed (their head's base sits on the new end; the others keep the old head). */
export interface Trim<T> { shape: T; start: boolean; end: boolean }

const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const lerp = (a: Pt, b: Pt, u: number): Pt => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]

/**
 * A polyline (a line is two points) with `t` taken off the start and/or the end along its first and last segments.
 * An end whose segment isn't longer than `t` (two ends, on one segment: than twice `t`) is left as it is, so the line
 * never collapses; the head just draws over it.
 */
export function trimPoints(pts: Pt[], t: number, start: boolean, end: boolean): Trim<Pt[]> {
  const out = pts.map(p => [...p] as Pt)
  const done = { shape: out, start: false, end: false }
  if (pts.length < 2 || !(t > 0)) return done
  const last = out.length - 1
  const room = (a: Pt, b: Pt): boolean => dist(a, b) > (start && end && out.length === 2 ? 2 * t : t)
  if (start && room(pts[0], pts[1])) {
    out[0] = lerp(pts[0], pts[1], t / dist(pts[0], pts[1]))
    done.start = true
  }
  if (end && room(pts[last - 1], pts[last])) {
    out[last] = lerp(pts[last], pts[last - 1], t / dist(pts[last - 1], pts[last]))
    done.end = true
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

/** The parameter where a cubic's point is `t` from its start (fromStart) or its end, by bisection. */
function cut(p: Pt[], t: number, fromStart: boolean): number {
  let lo = 0
  let hi = 1
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    const [l] = splitCubic(p, mid)
    const d = fromStart ? dist(p[0], l[3]) : dist(p[3], l[3])
    // the point moves away from the start as u grows, and toward the end
    if (fromStart ? d < t : d > t) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

const num = (x: number): number => Math.round(x * 1000) / 1000

/**
 * Path data with `t` taken off the start and/or the end, for a path that is a single open subpath (one M, no Z): the
 * final curve or line is cut where it is `t` from its end, and the head carries on along the tangent there. Anything
 * else (closed, several subpaths, a segment shorter than `t`) comes back as it was: null.
 */
export function trimPath(d: string, t: number, start: boolean, end: boolean): Trim<string> | null {
  const segs = parsePath(d)
  if (segs.length < 2 || segs[0].c !== 'M' || !(t > 0)) return null
  if (segs.some((s, i) => (s.c === 'M' && i > 0) || s.c === 'Z')) return null
  const out: Seg[] = segs.map(s => ({ c: s.c, v: [...s.v] }))
  // arcs at the ends become cubics, so one routine cuts them all
  const cubic = (i: number): Pt[] | null => {
    const prev = out[i - 1]
    const s = out[i]
    const from: Pt = [prev.v[prev.v.length - 2], prev.v[prev.v.length - 1]]
    const to: Pt = [s.v[s.v.length - 2], s.v[s.v.length - 1]]
    if (s.c === 'L') return [from, lerp(from, to, 1 / 3), lerp(from, to, 2 / 3), to]
    if (s.c === 'C') return [from, [s.v[0], s.v[1]], [s.v[2], s.v[3]], to]
    if (s.c === 'Q') {
      const c: Pt = [s.v[0], s.v[1]]
      return [from, lerp(from, c, 2 / 3), lerp(to, c, 2 / 3), to]
    }
    return null
  }
  const asCubics = (i: number): void => {
    const s = out[i]
    if (s.c !== 'A') return
    const prev = out[i - 1]
    const [rx, ry, rot, large, sweep, x, y] = s.v
    const cs = arcToCubics(prev.v[prev.v.length - 2], prev.v[prev.v.length - 1], rx, ry, rot, !!large, !!sweep, x, y)
    out.splice(i, 1, ...cs.map(v => ({ c: 'C' as const, v })))
  }
  const done = { shape: '', start: false, end: false }
  if (end) {
    asCubics(out.length - 1)
    const i = out.length - 1
    const p = cubic(i)
    if (p && dist(p[0], p[3]) > (start && i === 1 ? 2 * t : t)) {
      const [l] = splitCubic(p, cut(p, t, false))
      out[i] = out[i].c === 'L'
        ? { c: 'L', v: [num(l[3][0]), num(l[3][1])] }
        : { c: 'C', v: [l[1][0], l[1][1], l[2][0], l[2][1], l[3][0], l[3][1]].map(num) }
      done.end = true
    }
  }
  if (start) {
    asCubics(1)
    const p = cubic(1)
    if (p && dist(p[0], p[3]) > (end && out.length === 2 ? 2 * t : t)) {
      const [, r] = splitCubic(p, cut(p, t, true))
      const to = out[1].v.slice(-2)
      out[0] = { c: 'M', v: [num(r[0][0]), num(r[0][1])] }
      if (out[1].c !== 'L') out[1] = { c: 'C', v: [r[1][0], r[1][1], r[2][0], r[2][1], to[0], to[1]].map(num) }
      done.start = true
    }
  }
  if (!done.start && !done.end) return null
  done.shape = pathToString(out)
  return done
}
