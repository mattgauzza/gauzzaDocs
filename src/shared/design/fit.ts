import { pathMeasure, type Seg } from './path'
import { num } from './text'

export interface StrokePoint { x: number; y: number; p?: number }

type Vector = Pick<StrokePoint, 'x' | 'y'>
type Cubic = [Vector, Vector, Vector, Vector]

const sub = (a: Vector, b: Vector): Vector => ({ x: a.x - b.x, y: a.y - b.y })
const times = (v: Vector, scale: number): Vector => ({ x: v.x * scale, y: v.y * scale })
const dot = (a: Vector, b: Vector): number => a.x * b.x + a.y * b.y
const gap = (a: Vector, b: Vector): number => Math.hypot(a.x - b.x, a.y - b.y)
const toward = (from: Vector, to: Vector): Vector => {
  const distance = gap(from, to)
  return { x: (to.x - from.x) / distance, y: (to.y - from.y) / distance }
}
const offset = (p: Vector, v: Vector, distance: number): Vector =>
  ({ x: p.x + v.x * distance, y: p.y + v.y * distance })

export function simplifyPoints(pts: StrokePoint[], minGap: number): StrokePoint[] {
  if (pts.length < 2) return pts.slice()
  const kept = [pts[0]]
  for (let i = 1; i < pts.length - 1; i++) {
    if (gap(pts[i], kept[kept.length - 1]) >= minGap) kept.push(pts[i])
  }
  kept.push(pts[pts.length - 1])
  return kept
}

function distances(pts: Vector[]): number[] {
  let length = 0
  return pts.map((point, i) => {
    if (i > 0) length += gap(pts[i - 1], point)
    return length
  })
}

const basis = (t: number): CubicWeights => {
  const u = 1 - t
  return [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
}
type CubicWeights = [number, number, number, number]

function evaluate([a, b, c, d]: Cubic, t: number): Vector {
  const [w0, w1, w2, w3] = basis(t)
  return { x: a.x * w0 + b.x * w1 + c.x * w2 + d.x * w3, y: a.y * w0 + b.y * w1 + c.y * w2 + d.y * w3 }
}

// Solve for the two handle lengths with the endpoints and tangent directions held fixed.
function leastSquares(pts: StrokePoint[], lo: number, hi: number, ts: number[], left: Vector, right: Vector): Cubic {
  const a = pts[lo]
  const d = pts[hi]
  const chord = sub(d, a)
  let ll = 0, lr = 0, rr = 0, ly = 0, ry = 0
  for (let i = 1; i < ts.length - 1; i++) {
    const [, w1, w2, w3] = basis(ts[i])
    const l = times(left, w1)
    const r = times(right, w2)
    const residual = sub(sub(pts[lo + i], a), times(chord, w2 + w3))
    ll += dot(l, l)
    lr += dot(l, r)
    rr += dot(r, r)
    ly += dot(l, residual)
    ry += dot(r, residual)
  }
  const det = ll * rr - lr * lr
  const third = gap(a, d) / 3
  const l = (ly * rr - ry * lr) / det
  const r = (ll * ry - lr * ly) / det
  if (det <= 1e-12 * ll * rr || !Number.isFinite(l) || !Number.isFinite(r) || l <= third * 1e-6 || r <= third * 1e-6) {
    return [a, offset(a, left, third), offset(d, right, third), d]
  }
  return [a, offset(a, left, l), offset(d, right, r), d]
}

// One Newton step per interior point, using the first and second derivatives of the cubic.
function refine(curve: Cubic, pts: StrokePoint[], lo: number, ts: number[]): number[] | null {
  const [a, b, c, d] = curve
  const ab = sub(b, a), bc = sub(c, b), cd = sub(d, c)
  const bendA = sub(bc, ab), bendB = sub(cd, bc)
  const next = [0]
  for (let i = 1; i < ts.length - 1; i++) {
    const t = ts[i], u = 1 - t
    const difference = sub(evaluate(curve, t), pts[lo + i])
    const velocity = {
      x: 3 * (u * u * ab.x + 2 * u * t * bc.x + t * t * cd.x),
      y: 3 * (u * u * ab.y + 2 * u * t * bc.y + t * t * cd.y)
    }
    const acceleration = { x: 6 * (u * bendA.x + t * bendB.x), y: 6 * (u * bendA.y + t * bendB.y) }
    const divisor = dot(velocity, velocity) + dot(difference, acceleration)
    const updated = divisor === 0 ? t : t - dot(difference, velocity) / divisor
    if (!(updated > next[i - 1] && updated < 1)) return null
    next.push(updated)
  }
  next.push(1)
  return next
}

const curveSegment = ([, b, c, d]: Cubic): Seg => ({ c: 'C', v: [b.x, b.y, c.x, c.y, d.x, d.y] })

// After this many worst-error splits, bisect failing spans to bound recursion on uneven strokes.
const MAX_WORST_SPLIT_DEPTH = 16

export function fitStroke(pts: StrokePoint[], tolerance: number): { d: string; length: number } | null {
  if (pts.length < 2 || !Number.isFinite(tolerance) || tolerance < 0) return null
  const points = pts.filter((point, i) => i === 0 || gap(point, pts[i - 1]) > 0)
  const lengths = distances(pts)
  const length = lengths[lengths.length - 1]
  if (!Number.isFinite(length) || length === 0 || length < tolerance) return null

  const segments: Seg[] = [{ c: 'M', v: [points[0].x, points[0].y] }]
  const fit = (lo: number, hi: number, left: Vector, right: Vector, depth: number): void => {
    if (hi - lo === 1) {
      const a = points[lo], d = points[hi], third = gap(a, d) / 3
      segments.push(curveSegment([a, offset(a, left, third), offset(d, right, third), d]))
      return
    }
    const lengths = distances(points.slice(lo, hi + 1))
    const span = lengths[lengths.length - 1]
    let ts = lengths.map(distance => distance / span)
    let split = lo + 1
    let bestError = Infinity
    for (let iteration = 0; iteration <= 4; iteration++) {
      const curve = leastSquares(points, lo, hi, ts, left, right)
      let worstError = -1
      let worstPoint = lo + 1
      for (let i = lo + 1; i < hi; i++) {
        const error = gap(points[i], evaluate(curve, ts[i - lo]))
        if (error > worstError) {
          worstError = error
          worstPoint = i
        }
      }
      if (worstError <= tolerance) {
        segments.push(curveSegment(curve))
        return
      }
      if (worstError < bestError) {
        bestError = worstError
        split = worstPoint
      }
      if (iteration === 4) break
      const updated = refine(curve, points, lo, ts)
      if (!updated) break
      ts = updated
    }

    if (depth >= MAX_WORST_SPLIT_DEPTH) split = lo + Math.floor((hi - lo) / 2)
    const before = points[split - 1], after = points[split + 1]
    const backward = gap(before, after) > 0 ? toward(after, before) : toward(points[split], before)
    fit(lo, split, left, backward, depth + 1)
    fit(split, hi, times(backward, -1), right, depth + 1)
  }

  let start = 0
  const last = points.length - 1
  for (let i = 1; i <= last; i++) {
    const backward = toward(points[i], points[i - 1])
    // The inside angle is at most 120 degrees (cos >= -0.5), including a right-angle V.
    if (i === last || dot(backward, toward(points[i], points[i + 1])) >= -0.5) {
      fit(start, i, toward(points[start], points[start + 1]), backward, 0)
      start = i
    }
  }
  const d = segments.map(s => s.c + s.v.map(v => num(v, 2)).join(' ')).join('')
  const fitted = pathMeasure(d)
  return fitted ? { d, length: fitted.length } : null
}

export function pressureAlong(pts: StrokePoint[], samples: number): number[] | null {
  const lengths = distances(pts)
  const pressures = pts.flatMap((point, i) => point.p === undefined ? [] : [{ p: point.p, at: lengths[i] }])
  if (pressures.length === 0) return null
  const last = pressures.length - 1
  const length = lengths[lengths.length - 1]
  let right = 0
  return Array.from({ length: samples }, (_, i) => {
    const distance = samples <= 1 ? 0 : length * i / (samples - 1)
    // Hold the nearest reading outside the measured pressure range. For a stationary
    // stroke, take its first reading because there is no distance over which to interpolate.
    if (distance <= pressures[0].at) return Math.round(pressures[0].p * 100) / 100
    if (distance >= pressures[last].at) return Math.round(pressures[last].p * 100) / 100
    while (pressures[right].at < distance) right++
    const a = pressures[right - 1], b = pressures[right]
    const t = (distance - a.at) / (b.at - a.at)
    return Math.round((a.p + (b.p - a.p) * t) * 100) / 100
  })
}
