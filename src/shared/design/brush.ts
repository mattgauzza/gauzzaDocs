import { parsePath, pathMeasure, pathToString, type PathPoint, type Seg } from './path'
import { num } from './text'
import type { BrushDef } from './types'

const radians = Math.PI / 180
const mix = (a: number, b: number, t: number): number => a + (b - a) * t

/** The full width of a taper or nib at a point. All angles are in degrees. */
export function brushWidth(def: BrushDef, size: number, s: number, length: number, tangent: number, pressure: number | null): number {
  let factor = 1
  if (def.kind === 'taper' && def.taper && length > 0) {
    const { start, end, min } = def.taper
    const progress = Math.min(1, start ? s / (start * length) : 1, end ? (length - s) / (end * length) : 1)
    factor = mix(min, 1, Math.max(0, progress))
  } else if (def.kind === 'calligraphic' && def.nib) {
    const { angle, roundness } = def.nib
    factor = mix(roundness, 1, Math.abs(Math.sin((tangent - angle % 360) * radians)))
  }
  return size * factor * (def.pressure && pressure !== null ? pressure : 1)
}

interface Sample extends PathPoint { s: number; radius: number }
type Point = [number, number]

function offset(point: PathPoint, angle: number, radius: number): Point {
  return [point.x + Math.cos(angle * radians) * radius, point.y + Math.sin(angle * radians) * radius]
}

function turnAngle(from: number, to: number): number {
  const turn = to - from
  return turn > 180 ? turn - 360 : turn < -180 ? turn + 360 : turn
}

function roundJoin(from: Sample, to: Sample, side: number, turn: number): Point[] {
  const points: Point[] = []
  if (Math.abs(turn) > 150) {
    for (let i = 1; i < 4; i++) {
      const t = i / 4
      points.push(offset(from, from.angle + side + turn * t, mix(from.radius, to.radius, t)))
    }
  }
  return points
}

const cross = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

function liesBetween(prev: Sample, point: Sample, next: Sample): boolean {
  if (prev.angle !== point.angle || point.angle !== next.angle || prev.s === next.s) return false
  const t = (point.s - prev.s) / (next.s - prev.s)
  const near = (value: number, from: number, to: number) => Math.abs(value - mix(from, to, t)) < 1e-7
  return near(point.x, prev.x, next.x) && near(point.y, prev.y, next.y) && near(point.radius, prev.radius, next.radius)
}

function closedOutline(sweep: Sample[], joins: Set<Sample>): Point[] {
  // One cell can represent a straight run with linearly varying width.
  const samples = sweep.filter((point, i) => i === 0 || i === sweep.length - 1 || joins.has(point) ||
    !liesBetween(sweep[i - 1], point, sweep[i + 1]))
  const start: Point = [samples[0].x, samples[0].y]
  const points: Point[] = [start]
  const spine: Point[] = [start]
  let center = start
  const addPiece = (piece: Point[], area: number) => {
    if (!area) return
    if (area > 0) piece.reverse() // Match the winding of the open outline.
    points.push(...piece, piece[0], center)
  }
  let prev = samples[0]
  let left = offset(prev, prev.angle + 90, prev.radius)
  let right = offset(prev, prev.angle - 90, prev.radius)
  for (let i = 1; i <= samples.length; i++) {
    const next = samples[i % samples.length]
    const nextLeft = offset(next, next.angle + 90, next.radius)
    const nextRight = offset(next, next.angle - 90, next.radius)
    if (i === samples.length || joins.has(next)) {
      const turn = turnAngle(prev.angle, next.angle)
      const side = turn > 0 ? -90 : 90
      const arc = [turn > 0 ? right : left, ...roundJoin(prev, next, side, turn), turn > 0 ? nextRight : nextLeft]
      const area = arc.slice(1).reduce((sum, point, i) => sum + cross(center, arc[i], point), 0)
      addPiece([center, ...arc], area)
    } else {
      // Union the swept cells by giving them all the same winding. An inward offset
      // that folds across itself can no longer cut a hole out of neighboring cells.
      const first = cross(left, right, nextRight)
      const second = cross(left, nextRight, nextLeft)
      if (first * second >= 0) {
        addPiece([left, right, nextRight, nextLeft], first + second)
      } else {
        addPiece([left, right, nextRight], first)
        addPiece([left, nextRight, nextLeft], second)
      }
    }
    if (next.x !== center[0] || next.y !== center[1]) {
      center = [next.x, next.y]
      points.push(center)
      spine.push(center)
    }
    prev = next
    left = nextLeft
    right = nextRight
  }
  // Retrace the centerline bridges to give the whole sweep one closed subpath.
  for (let i = spine.length - 2; i > 0; i--) points.push(spine[i])
  return points
}

function openOutline(samples: Sample[], joins: Set<Sample>): Point[] {
  const positive: Point[] = []
  const negative: Point[] = []
  let prev = samples[0]
  for (const point of samples) {
    if (joins.has(point)) {
      const turn = turnAngle(prev.angle, point.angle)
      const outside = turn > 0 ? negative : positive
      outside.push(...roundJoin(prev, point, turn > 0 ? -90 : 90, turn))
    }
    positive.push(offset(point, point.angle + 90, point.radius))
    negative.push(offset(point, point.angle - 90, point.radius))
    prev = point
  }
  return positive.concat(cap(prev, 90), negative.reverse(), cap(samples[0], -90))
}

function cap(center: Sample, side: number): Point[] {
  const points: Point[] = []
  if (center.radius >= 0.005) {
    for (let i = 1; i < 8; i++) points.push(offset(center, center.angle + side - 180 * i / 8, center.radius))
  }
  return points
}

/** The nonzero outline of a taper or calligraphic stroke, with a closed contour per drawn subpath. */
export function strokeOutline(d: string, def: BrushDef, size: number, pressure?: number[]): string {
  if (!(size > 0 && Number.isFinite(size))) return ''
  const subpaths: Seg[][] = []
  for (const seg of parsePath(d)) {
    if (seg.c === 'M') subpaths.push([])
    subpaths.at(-1)?.push(seg)
  }
  const measured = subpaths.flatMap(segs => {
    const measure = pathMeasure(pathToString(segs, String))
    return measure ? [{ measure, closed: segs.at(-1)?.c === 'Z' }] : []
  })
  const total = measured.reduce((sum, { measure }) => sum + measure.length, 0)
  let before = 0
  const samples = def.pressure ? pressure ?? [] : []
  const outlines: string[] = []
  for (const { measure, closed } of measured) {
    const { length } = measure
    const sample = (s: number, point = measure.at(s)): Sample => {
      let p: number | null = null
      if (samples.length) {
        const at = Math.min(samples.length - 1, (before + s) / total * (samples.length - 1))
        const prev = Math.floor(at)
        p = mix(samples[prev], samples[Math.min(prev + 1, samples.length - 1)], at - prev)
      }
      return { ...point, s, radius: brushWidth(def, size, s, length, point.angle, p) / 2 }
    }
    let prev = sample(0)
    const sweep = [prev]
    const joins = new Set<Sample>()
    const turns = measure.turns
    let turnIndex = 0
    const step = Math.max(0.5, length / 2000)
    const count = Math.min(2000, Math.ceil(length / step))
    const add = (next: Sample) => {
      if (Math.abs(turnAngle(prev.angle, next.angle)) > 150 && next.s > prev.s) {
        // Refine sharp changes within a curve as well as the explicit joins below.
        let a = prev
        let b = next
        for (let j = 0; j < 52 && b.s - a.s > 0.001; j++) {
          const mid = sample(a.s + (b.s - a.s) / 2)
          if (mid.s === a.s || mid.s === b.s) break
          if (Math.abs(turnAngle(prev.angle, mid.angle)) < 90) a = mid
          else b = mid
        }
        if (a !== prev) sweep.push(a)
        if (Math.abs(turnAngle(a.angle, b.angle)) > 150) joins.add(b)
        if (b !== next) sweep.push(b)
      }
      sweep.push(next)
      prev = next
    }
    for (let i = 1; i <= count; i++) {
      const s = i === count ? length : i * step
      while (turnIndex < turns.length && turns[turnIndex].s <= s) {
        const turn = turns[turnIndex++]
        add(sample(turn.s, { x: turn.x, y: turn.y, angle: turn.incoming }))
        const outgoing = sample(turn.s, { x: turn.x, y: turn.y, angle: turn.outgoing })
        joins.add(outgoing)
        add(outgoing)
      }
      if (s > prev.s) add(sample(s))
    }
    const points = closed ? closedOutline(sweep, joins) : openOutline(sweep, joins)
    outlines.push(points.map(([x, y], i) => (i ? 'L' : 'M') + num(x) + ' ' + num(y)).join('') + 'Z')
    before += length
  }
  return outlines.join('')
}
