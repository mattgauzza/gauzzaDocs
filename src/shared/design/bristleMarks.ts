import { seedOf } from './brushTexture'
import { measureSubpath, parsePath, type PathMeasure, type Seg } from './path'
import { num } from './text'
import type { BrushDef } from './types'

// Curve-following Bristle (plan 3, task 3): a stroke drawn as bristle marks that run along its centerline, as vector
// geometry. A solid core sits under them; the marks are open polylines stroked with round caps. Every random choice is
// seeded from the layer's drawn key, so a layer draws the same marks in every output.

/** Most points one stroke's marks and core can have; past it the stroke draws as a plain round stroke. */
export const MAX_MARK_POINTS = 60_000
/** Most centerline samples the marks share, over the whole stroke. */
const MAX_SAMPLES = 400
/** The shortest step between centerline samples, in px. */
const MIN_STEP = 1.5
/** How far a simplified mark may stray from its samples, in px. */
const TOLERANCE = 0.3
/** Most lines the centerline may be measured in before the stroke is too big to draw as marks. */
const MAX_MEASURED_LINES = 100_000
/** How far the outer marks wander at edge 1, as a share of the stroke width. */
const WANDER = 0.12
/** The core's width at coverage 1, as a share of the stroke width. */
const CORE = 0.9

export type BristleTone = 'body' | 'ridge' | 'groove'
export interface BristleInk {
  /** an outline for nonzero fill */
  core?: string
  /** open polylines, one compound path per tone, stroked `markWidth` wide with round caps */
  marks: { d: string; tone: BristleTone }[]
  markWidth: number
}
export type BristleSettings = Required<NonNullable<BrushDef['bristle']>>

export const BRISTLE_DEFAULTS: BristleSettings = { density: 0.5, length: 0.6, coverage: 0.6, edge: 0.3 }
/** Each setting's range, in the order they're listed. */
export const BRISTLE_RANGES: Record<keyof BristleSettings, [number, number]> = {
  density: [0.1, 2], length: [0, 1], coverage: [0, 1], edge: [0, 1]
}

/** A brush's bristle settings, with the defaults for those it leaves out. */
export function bristleSettings(def: BrushDef | undefined): BristleSettings {
  return { ...BRISTLE_DEFAULTS, ...def?.bristle }
}

/** How many marks a stroke `size` px wide has: width × density, rounded, from 3 to 48. */
export const markCount = (size: number, density: number): number => Math.min(48, Math.max(3, Math.round(size * density)))

/** How far a bristle-curve stroke's ink reaches from its centerline, at most: its marks' width and the edge's wander. */
export function bristleReach(def: BrushDef | undefined, size: number, pressure: number[] | undefined): number {
  const most = def?.pressure && Array.isArray(pressure) ? pressure.reduce((m, p) => (Number.isFinite(p) && p > m ? p : m), 1) : 1
  return (size / 2 + bristleSettings(def).edge * WANDER * size) * most + TOLERANCE
}

/** A seeded random number generator (mulberry32): numbers from 0 to 1. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t
const radians = Math.PI / 180

/** Douglas-Peucker: the points of a polyline (x, y pairs) that keep it within `tolerance` of the original. */
function simplify(xs: number[], ys: number[], tolerance: number): number[] {
  const n = xs.length
  if (n <= 2) return Array.from({ length: n }, (_, i) => i)
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack: [number, number][] = [[0, n - 1]]
  const t2 = tolerance * tolerance
  while (stack.length) {
    const [a, b] = stack.pop()!
    const dx = xs[b] - xs[a]
    const dy = ys[b] - ys[a]
    const len2 = dx * dx + dy * dy
    let worst = -1
    let far = 0
    for (let i = a + 1; i < b; i++) {
      let d2: number
      if (len2 === 0) d2 = (xs[i] - xs[a]) ** 2 + (ys[i] - ys[a]) ** 2
      else {
        const cross = (xs[i] - xs[a]) * dy - (ys[i] - ys[a]) * dx
        d2 = (cross * cross) / len2
      }
      if (d2 > far) {
        far = d2
        worst = i
      }
    }
    if (worst > 0 && far > t2) {
      keep[worst] = 1
      stack.push([a, worst], [worst, b])
    }
  }
  const out: number[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i)
  return out
}

/** A polyline as path data: M, then one L with every later point. */
function polyline(xs: number[], ys: number[], closed = false): string {
  const kept = simplify(xs, ys, TOLERANCE)
  let d = 'M' + num(xs[kept[0]]) + ' ' + num(ys[kept[0]]) + 'L'
  for (let k = 1; k < kept.length; k++) d += (k > 1 ? ' ' : '') + num(xs[kept[k]]) + ' ' + num(ys[kept[k]])
  return closed ? d + 'Z' : d
}

class TooBig extends Error {}

/** One subpath of the centerline, sampled: where each sample is, its normal, and the pressure there. */
interface Run { length: number; closed: boolean; x: number[]; y: number[]; nx: number[]; ny: number[]; s: number[]; p: number[] }

/**
 * A bristle-curve stroke along `d`, `size` px wide: its core and its marks. Null when the marks would need more than
 * MAX_MARK_POINTS points; the stroke then draws as a plain round stroke. A stroke with no ink (zero width or zero
 * pressure) has no core and no marks.
 */
export function bristleMarks(d: string, def: BrushDef, size: number, pressure: number[] | undefined, seedKey: string): BristleInk | null {
  if (!(size > 0 && Number.isFinite(size))) return { marks: [], markWidth: 0 }
  const settings = bristleSettings(def)
  const count = markCount(size, settings.density)
  // about 60% of the space each mark has, so the grain between them shows
  const markWidth = (0.6 * size) / count
  const empty: BristleInk = { marks: [], markWidth }
  const samples = def.pressure && Array.isArray(pressure) ? pressure : []
  if (samples.length && samples.every(p => !(p > 0))) return empty

  // measure each subpath, within one budget
  let lines = 0
  const measured: { measure: PathMeasure; closed: boolean }[] = []
  try {
    let subpath: Seg[] = []
    const finish = () => {
      const measure = measureSubpath(subpath, () => {
        if (++lines > MAX_MEASURED_LINES) throw new TooBig()
      })
      if (measure) {
        measured.push({ measure, closed: subpath.some(s => s.c === 'Z') })
        // every subpath takes at least two samples for each mark and each side of the core
        if (measured.length * 2 * (count + 2) > MAX_MARK_POINTS) throw new TooBig()
      }
    }
    for (const seg of parsePath(d)) {
      if (seg.c === 'M') {
        finish()
        subpath = []
      }
      subpath.push(seg)
    }
    finish()
  } catch (error) {
    if (error instanceof TooBig) return null
    throw error
  }
  const total = measured.reduce((sum, m) => sum + m.measure.length, 0)
  if (!measured.length || !(total > 0)) return empty

  // one shared sampling of the centerline
  const step = Math.max(MIN_STEP, total / MAX_SAMPLES)
  const sampleCount = measured.reduce((sum, m) => sum + Math.max(1, Math.ceil(m.measure.length / step)) + 1, 0)
  if (sampleCount * (count + 2) > MAX_MARK_POINTS) return null
  const pressureAt = (s: number): number => {
    if (!samples.length) return 1
    const at = Math.min(samples.length - 1, Math.max(0, (s / total) * (samples.length - 1)))
    const prev = Math.floor(at)
    const a = samples[prev]
    const b = samples[Math.min(prev + 1, samples.length - 1)]
    const p = mix(Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 0, at - prev)
    return Math.max(0, p)
  }
  const runs: Run[] = []
  let before = 0
  for (const { measure, closed } of measured) {
    const n = Math.max(1, Math.ceil(measure.length / step))
    const run: Run = { length: measure.length, closed, x: [], y: [], nx: [], ny: [], s: [], p: [] }
    for (let k = 0; k <= n; k++) {
      const s = k === n ? measure.length : (k * measure.length) / n
      const at = measure.at(s)
      run.x.push(at.x)
      run.y.push(at.y)
      run.nx.push(Math.cos((at.angle + 90) * radians))
      run.ny.push(Math.sin((at.angle + 90) * radians))
      run.s.push(s)
      run.p.push(pressureAt(before + s))
    }
    runs.push(run)
    before += measure.length
  }

  const rand = random(seedOf(seedKey))
  const half = size / 2
  /** how far a mark's center sits from the centerline at offset 1 */
  const across = Math.max(0, half - markWidth / 2)

  // the core: under the marks, as wide as coverage says (90% of the width at 1), scaled by pressure
  let core: string | undefined
  if (settings.coverage > 0) {
    const coreHalf = (settings.coverage * CORE * size) / 2
    const parts: string[] = []
    for (const r of runs) {
      if (!r.p.some(p => p > 0)) continue
      const lx: number[] = []
      const ly: number[] = []
      const rx: number[] = []
      const ry: number[] = []
      for (let k = 0; k < r.x.length; k++) {
        const w = coreHalf * r.p[k]
        lx.push(r.x[k] + r.nx[k] * w)
        ly.push(r.y[k] + r.ny[k] * w)
        rx.push(r.x[k] - r.nx[k] * w)
        ry.push(r.y[k] - r.ny[k] * w)
      }
      rx.reverse()
      ry.reverse()
      if (r.closed) {
        // a ring: one side forward, the other back, so nonzero fill leaves the middle open
        parts.push(polyline(lx, ly, true), polyline(rx, ry, true))
      } else {
        parts.push(polyline([...lx, ...rx], [...ly, ...ry], true))
      }
    }
    if (parts.length) core = parts.join('')
  }

  // the marks
  const lengthWeight = settings.length
  const breakScale = mix(0.5, 1, settings.coverage)
  const gapScale = mix(0.8, 0.4, settings.coverage)
  let out = ''
  for (let i = 0; i < count; i++) {
    const spacing = 2 / (count - 1)
    const offset = Math.max(-1, Math.min(1, -1 + i * spacing + (rand() - 0.5) * spacing * 0.5))
    const outer = Math.max(0, (Math.abs(offset) - 0.4) / 0.6) ** 2 * settings.edge
    const wander = outer * WANDER * size
    const wave1 = Math.max(6, size * mix(1.5, 5, rand()))
    const wave2 = Math.max(6, size * mix(0.8, 2.5, rand()))
    const phase1 = rand() * 2 * Math.PI
    const phase2 = rand() * 2 * Math.PI
    for (const r of runs) {
      const T = r.length
      // outer marks start late and end early (a closed subpath has no ends)
      const reachEnd = r.closed ? 0 : Math.min(0.3 * T, 4 * size)
      const from = outer * mix(0.3, 1, rand()) * reachEnd
      const to = T - outer * mix(0.3, 1, rand()) * reachEnd
      // runs and gaps: about half the width long at length 0, the whole stroke at 1
      const base = Math.max(T, half)
      const runMean = lengthWeight >= 1 ? Infinity : half * (base / half) ** lengthWeight * breakScale
      let s = from
      let first = true
      while (s < to) {
        const runLength = runMean === Infinity ? Infinity : runMean * (first ? rand() + 0.25 : 0.5 + rand())
        first = false
        const end = Math.min(to, s + runLength)
        out += markPath(r, s, end, offset, across, wander, wave1, wave2, phase1, phase2)
        if (end >= to) break
        s = end + size * (0.15 + 0.5 * rand()) * gapScale
      }
    }
  }
  const marks: BristleInk['marks'] = out ? [{ d: out, tone: 'body' }] : []
  if (!core && !marks.length) return empty
  return core ? { core, marks, markWidth } : { marks, markWidth }
}

/**
 * One mark's run from `from` to `to` along a subpath, as polylines through the shared samples (at least two, so a run
 * shorter than a step still draws), broken wherever the pressure falls below the mark's offset.
 */
function markPath(
  r: Run, from: number, to: number, offset: number, across: number, wander: number,
  wave1: number, wave2: number, phase1: number, phase2: number
): string {
  const last = r.s.length - 1
  const ds = r.length / last
  let a = Math.max(0, Math.ceil(from / ds - 1e-9))
  let b = Math.min(last, Math.floor(to / ds + 1e-9))
  if (b <= a) {
    a = Math.min(Math.max(0, Math.round(from / ds)), last - 1)
    b = a + 1
  }
  let d = ''
  let xs: number[] = []
  let ys: number[] = []
  const flush = () => {
    if (xs.length >= 2) d += polyline(xs, ys)
    xs = []
    ys = []
  }
  const need = Math.abs(offset)
  for (let k = a; k <= b; k++) {
    const s = r.s[k]
    const p = r.p[k]
    if (!(p > 0) || p < need) {
      flush()
      continue
    }
    const drift = wander ? wander * (0.6 * Math.sin((2 * Math.PI * s) / wave1 + phase1) + 0.4 * Math.sin((2 * Math.PI * s) / wave2 + phase2)) : 0
    const lateral = (offset * across + drift) * p
    xs.push(r.x[k] + r.nx[k] * lateral)
    ys.push(r.y[k] + r.ny[k] * lateral)
  }
  flush()
  return d
}
