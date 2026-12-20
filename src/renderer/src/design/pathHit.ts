import type { Point } from '../../../shared/design/geometry'
import { parsePath, withoutArcs } from '../../../shared/design/path'

// Whether a point is on a path as it's drawn (its fill or its stroke), not just in its box: in artwork made of many
// overlapping paths a box test picks the wrong one. Pure.

interface Line { points: Point[]; closed: boolean }
const STEPS = 16
const kept = new Map<string, Line[]>()

/** Path data as straight runs, kept for the paths clicked lately (a press tests every path under it). */
function lines(d: string): Line[] {
  const had = kept.get(d)
  if (had) return had
  const out: Line[] = []
  let cur: Line | null = null
  let start: Point = [0, 0]
  for (const s of withoutArcs(parsePath(d))) {
    const v = s.v
    if (s.c === 'M') {
      start = [v[0], v[1]]
      cur = { points: [start], closed: false }
      out.push(cur)
      continue
    }
    if (s.c === 'Z') {
      if (cur) cur.closed = true
      cur = null
      continue
    }
    // drawing on after a close starts again where that subpath began
    if (!cur) out.push(cur = { points: [start], closed: false })
    const from = cur.points[cur.points.length - 1]
    if (v.length === 2) cur.points.push([v[0], v[1]])
    else {
      const ends: Point[] = [from]
      for (let i = 0; i + 1 < v.length; i += 2) ends.push([v[i], v[i + 1]])
      for (let k = 1; k <= STEPS; k++) {
        // de Casteljau: quadratics and cubics alike
        let on = ends
        while (on.length > 1) on = on.slice(1).map((q, i): Point => [on[i][0] + (q[0] - on[i][0]) * (k / STEPS), on[i][1] + (q[1] - on[i][1]) * (k / STEPS)])
        cur.points.push(on[0])
      }
    }
  }
  if (kept.size >= 500) kept.clear()
  kept.set(d, out)
  return out
}

/** Whether `pt` (in the path data's own space) is in its fill (nonzero, as it's drawn; open subpaths close) or within `reach` of its line. */
export function onPath(d: string, [x, y]: Point, filled: boolean, reach: number): boolean {
  let winding = 0
  for (const { points, closed } of lines(d)) {
    for (let i = 0; i < points.length; i++) {
      const last = i === points.length - 1
      const [a, b] = [points[i], points[last ? 0 : i + 1]]
      if (filled && a[1] <= y !== b[1] <= y) {
        const side = (b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])
        if (b[1] > a[1] ? side > 0 : side < 0) winding += b[1] > a[1] ? 1 : -1
      }
      if (reach > 0 && (!last || closed)) {
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
        const len = dx * dx + dy * dy
        const t = len ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len)) : 0
        if (Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= reach) return true
      }
    }
  }
  return winding !== 0
}
