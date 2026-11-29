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

function roundJoin(positive: Point[], negative: Point[], from: Sample, to: Sample): void {
  const turn = turnAngle(from.angle, to.angle)
  const side = turn > 0 ? -90 : 90
  const outside = turn > 0 ? negative : positive
  for (let i = 1; i < 4; i++) {
    const t = i / 4
    outside.push(offset(from, from.angle + side + turn * t, mix(from.radius, to.radius, t)))
  }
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
    const sample = (s: number): Sample => {
      const point = measure.at(s)
      let p: number | null = null
      if (samples.length) {
        const at = Math.min(samples.length - 1, (before + s) / total * (samples.length - 1))
        const prev = Math.floor(at)
        p = mix(samples[prev], samples[Math.min(prev + 1, samples.length - 1)], at - prev)
      }
      return { ...point, s, radius: brushWidth(def, size, s, length, point.angle, p) / 2 }
    }
    const positive: Point[] = []
    const negative: Point[] = []
    const add = (point: Sample) => {
      positive.push(offset(point, point.angle + 90, point.radius))
      negative.push(offset(point, point.angle - 90, point.radius))
    }
    const start = sample(0)
    let prev = start
    add(start)
    const step = Math.max(0.5, length / 2000)
    const count = Math.min(2000, Math.ceil(length / step))
    for (let i = 1; i <= count; i++) {
      const next = sample(i === count ? length : i * step)
      if (Math.abs(turnAngle(prev.angle, next.angle)) > 150) {
        // Locate the turn within the sample interval so a non-grid-aligned hairpin keeps its tip.
        let a = prev
        let b = next
        for (let j = 0; j < 52 && b.s - a.s > 0.001; j++) {
          const mid = sample(a.s + (b.s - a.s) / 2)
          if (mid.s === a.s || mid.s === b.s) break
          if (Math.abs(turnAngle(prev.angle, mid.angle)) < 90) a = mid
          else b = mid
        }
        add(a)
        roundJoin(positive, negative, a, b)
        add(b)
      }
      add(next)
      prev = next
    }
    if (closed) {
      if (Math.abs(turnAngle(prev.angle, start.angle)) > 150) roundJoin(positive, negative, prev, start)
      // Close each side, then cross between them and back along the same seam. The reversed side cuts out the center.
      add(start)
    } else {
      positive.push(...cap(prev, 90))
    }
    const points = positive.concat(negative.reverse(), closed ? [] : cap(start, -90))
    outlines.push(points.map(([x, y], i) => (i ? 'L' : 'M') + num(x) + ' ' + num(y)).join('') + 'Z')
    before += length
  }
  return outlines.join('')
}
