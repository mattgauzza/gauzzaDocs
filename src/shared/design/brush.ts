import { seedOf } from './brushTexture'
import { fin } from './geometry'
import { measureSubpath, parsePath, withoutArcs, type PathMeasure, type PathPoint, type Seg } from './path'
import { num } from './text'
import type { BrushDef, Design, Layer } from './types'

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
type Spend = (points?: number) => void

const MAX_SWEEP_GEOMETRY = 100_000
class SweepBudgetExceeded extends Error {}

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

function closedOutline(sweep: Sample[], joins: Set<Sample>, spend: Spend): Point[] {
  // One cell can represent a straight run with linearly varying width.
  const samples = sweep.filter((point, i) => i === 0 || i === sweep.length - 1 || joins.has(point) ||
    !liesBetween(sweep[i - 1], point, sweep[i + 1]))
  const start: Point = [samples[0].x, samples[0].y]
  spend()
  const points: Point[] = [start]
  const spine: Point[] = [start]
  let center = start
  const addPiece = (piece: Point[], area: number) => {
    if (!area) return
    spend(piece.length + 2)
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
      spend()
      center = [next.x, next.y]
      points.push(center)
      spine.push(center)
    }
    prev = next
    left = nextLeft
    right = nextRight
  }
  // Retrace the centerline bridges to give the whole sweep one closed subpath.
  spend(Math.max(0, spine.length - 2))
  for (let i = spine.length - 2; i > 0; i--) points.push(spine[i])
  return points
}

function openOutline(samples: Sample[], joins: Set<Sample>, spend: Spend): Point[] {
  const positive: Point[] = []
  const negative: Point[] = []
  let prev = samples[0]
  for (const point of samples) {
    if (joins.has(point)) {
      const turn = turnAngle(prev.angle, point.angle)
      const outside = turn > 0 ? negative : positive
      const arc = roundJoin(prev, point, turn > 0 ? -90 : 90, turn)
      spend(arc.length)
      outside.push(...arc)
    }
    spend(2)
    positive.push(offset(point, point.angle + 90, point.radius))
    negative.push(offset(point, point.angle - 90, point.radius))
    prev = point
  }
  const end = cap(prev, 90)
  const start = cap(samples[0], -90)
  spend(end.length + start.length)
  return positive.concat(end, negative.reverse(), start)
}

function cap(center: Sample, side: number): Point[] {
  const points: Point[] = []
  if (center.radius >= 0.005) {
    for (let i = 1; i < 8; i++) points.push(offset(center, center.angle + side - 180 * i / 8, center.radius))
  }
  return points
}


// Bound extra subdivision and pattern repetition without dropping any source contours.
const MAX_ART_POINTS = 100_000
const MAX_TILES = 2000
const ART_FLATNESS = 0.25
const RELATIVE_ART_FLATNESS = 1 / 512

function writeContour(points: Point[]): string {
  return points.map(([x, y], i) => (i ? 'L' : 'M') + num(x) + ' ' + num(y)).join('') + 'Z'
}

function between(a: Point, b: Point, t: number): Point {
  return [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t]
}

function artContours({ d, width, height }: NonNullable<BrushDef['art']>): Point[][] {
  const segs = withoutArcs(parsePath(d))
  const contours: Point[][] = []
  let current: Point = [0, 0]
  let points: Point[] = [current]
  const finish = () => {
    if (points.length >= 3) contours.push(points)
  }
  // Leave room for every source edge even when the definition contains many curves.
  const maxPieces = Math.max(3, Math.min(1000, Math.floor(MAX_ART_POINTS / segs.length)))
  for (const seg of segs) {
    if (seg.c === 'M') {
      finish()
      current = [seg.v[0], seg.v[1]]
      points = [current]
    } else if (seg.c === 'Z') {
      finish()
      current = points[0]
      points = [current]
    } else if (seg.c === 'L') {
      current = [seg.v[0], seg.v[1]]
      points.push(current)
    } else if (seg.c === 'Q' || seg.c === 'C') {
      const controls = [current]
      for (let i = 0; i < seg.v.length; i += 2) controls.push([seg.v[i], seg.v[i + 1]])
      const difference = (i: number) => {
        const dx = (controls[i][0] - controls[i + 1][0]) - (controls[i + 1][0] - controls[i + 2][0])
        const dy = (controls[i][1] - controls[i + 1][1]) - (controls[i + 1][1] - controls[i + 2][1])
        return Math.max(
          Math.hypot(dx, dy) / ART_FLATNESS,
          Math.hypot(dx / width, dy / height) / RELATIVE_ART_FLATNESS
        )
      }
      // Bound chord error in both source and box coordinates so tiny source art can still stretch cleanly.
      const cubic = seg.c === 'C'
      const error = cubic ? Math.max(difference(0), difference(1)) * 0.75 : difference(0) / 4
      const count = Math.min(maxPieces, Math.max(cubic ? 3 : 2, Math.ceil(Math.sqrt(error))))
      for (let i = 1; i < count; i++) {
        const t = i / count
        const first = between(controls[0], controls[1], t)
        const second = between(controls[1], controls[2], t)
        const left = between(first, second, t)
        points.push(seg.c === 'Q' ? left : between(left, between(second, between(controls[2], controls[3], t), t), t))
      }
      current = controls[controls.length - 1]
      points.push(current)
    }
  }
  finish()
  return contours
}

interface ArtPoint { s: number; across: number }

function artOutline(
  contours: Point[][], art: NonNullable<BrushDef['art']>, pattern: boolean, size: number, measure: PathMeasure,
  pressureAt: (s: number) => number | null, pressureStops: number[], pointBudget: number, tileCost: number
): string[] {
  const { length } = measure
  const { width, height } = art
  const tileLimit = Math.max(1, Math.min(MAX_TILES, Math.floor(pointBudget / tileCost)))
  let tileWidth = size * (width / height)
  if (!(tileWidth > 0 && Number.isFinite(tileWidth))) {
    tileWidth = Math.exp(Math.log(size) + Math.log(width) - Math.log(height))
  }
  if (!pattern) tileWidth = length
  // Space capped repetitions across the full path so tiny sizes still reach its end.
  else tileWidth = Math.max(length / tileLimit, tileWidth)
  const ratio = length / tileWidth
  // A quotient one rounding step above an integer has no drawable remainder tile.
  const tiles = Math.max(1, Math.min(tileLimit, Math.ceil(ratio - ratio * Number.EPSILON)))
  const extraPerTile = Math.floor((pointBudget - tileCost * tiles) / tiles)
  const turns = measure.turns
  const breaks = [...turns.map(turn => turn.s), ...pressureStops].sort((a, b) => a - b)
  const turnAt = new Map(turns.map(turn => [turn.s, turn]))
  const maxStep = Math.max(8, length / 2000)
  const map = ({ s, across }: ArtPoint, direction = 0): Point => {
    const turn = turnAt.get(s)
    const center = turn && direction
      ? { x: turn.x, y: turn.y, angle: direction < 0 ? turn.incoming : turn.outgoing }
      : measure.at(s)
    return offset(center, center.angle + 90, across * (pressureAt(s) ?? 1))
  }
  const result: string[] = []
  for (let tile = 0; tile < tiles; tile++) {
    // Avoid 0 * Infinity for tiles wider than the whole path.
    const start = tile === 0 ? 0 : tile * tileWidth
    const span = tile === tiles - 1 ? length - start : tileWidth
    let extra = extraPerTile
    const place = ([u, v]: Point): ArtPoint => ({
      s: Math.min(length, Math.max(0, start + (u / width) * span)),
      across: (v / height - 0.5) * size
    })
    for (const contour of contours) {
      const vertices = contour.map(place)
      if (!vertices.every(p => Number.isFinite(p.s) && Number.isFinite(p.across))) continue
      const points: Point[] = []
      const append = (p: Point, optional = false) => {
        const prev = points.at(-1)
        if (prev && prev[0] === p[0] && prev[1] === p[1]) return
        if (optional && extra <= 0) return
        if (optional) extra--
        points.push(p)
      }
      // Source lines also need subdivision when a straight edge becomes curved after mapping.
      const trace = (a: ArtPoint, b: ArtPoint, from: Point, to: Point, depth: number): void => {
        if (extra > 0 && depth < 16 && a.s !== b.s) {
          const middle = { s: mix(a.s, b.s, 0.5), across: mix(a.across, b.across, 0.5) }
          if (middle.s !== a.s && middle.s !== b.s) {
            const mapped = map(middle)
            const chord = between(from, to, 0.5)
            if (Math.abs(a.s - b.s) > maxStep || Math.hypot(mapped[0] - chord[0], mapped[1] - chord[1]) > ART_FLATNESS) {
              extra--
              trace(a, middle, from, mapped, depth + 1)
              trace(middle, b, mapped, to, depth + 1)
              return
            }
          }
        }
        append(to)
      }
      for (let i = 0; i < vertices.length; i++) {
        const a = vertices[i]
        const b = vertices[(i + 1) % vertices.length]
        const direction = Math.sign(b.s - a.s)
        let prev = a
        let from = map(a, direction || (a.s === start ? 1 : -1))
        append(from, i > 0)
        if (direction && extra >= 2) {
          // Find only the pressure knots and sharp centerline turns that this edge crosses.
          let lo = 0
          let hi = breaks.length
          while (lo < hi) {
            const mid = (lo + hi) >>> 1
            if (breaks[mid] < a.s || (direction > 0 && breaks[mid] === a.s)) lo = mid + 1
            else hi = mid
          }
          for (let j = direction > 0 ? lo : lo - 1; extra >= 2 && j >= 0 && j < breaks.length; j += direction) {
            const s = breaks[j]
            if (direction * (b.s - s) <= 0) break
            if (s === prev.s) continue
            const hit = { s, across: mix(a.across, b.across, (s - a.s) / (b.s - a.s)) }
            const to = map(hit, -direction)
            extra -= 2
            trace(prev, hit, from, to, 0)
            from = map(hit, direction)
            append(from)
            prev = hit
          }
        }
        trace(prev, b, from, map(b, -direction || (b.s === start ? 1 : -1)), 0)
      }
      if (points.every(p => p.every(Number.isFinite))) result.push(writeContour(points))
    }
  }
  return result
}

/** The shape a layer draws an art brush with: the base art, or one of its variants, picked by the layer's id. */
export function artVariant(def: BrushDef, layerId: string): { d: string; width: number; height: number } {
  const art = def.art!
  if (!art.variants?.length) return art
  const shapes = [art, ...art.variants]
  return shapes[seedOf(layerId) % shapes.length]
}

/** A brush stroke as closed contours for nonzero fill. */
export function strokeOutline(d: string, def: BrushDef, size: number, pressure?: number[]): string {
  return outline(d, def, size, pressure) ?? ''
}

/** Undefined uses the ordinary path stroke. An empty string is a brush that draws no ink. */
export function pathBrushOutline(
  design: Design, layer: Extract<Layer, { type: 'path' }>, sweepBudget = MAX_SWEEP_GEOMETRY, variantKey = layer.id
): string | undefined {
  const brush = layer.brush && design.brushes?.find(def => def.id === layer.brush)
  if (!brush || brush.unknownKind) return undefined
  if (!layer.stroke) return ''
  return outline(layer.d, brush, fin(layer.strokeWidth, 1), layer.pressure, sweepBudget, variantKey) ?? undefined
}

/** Null means generating the outline would exceed its geometry budget. */
function outline(d: string, def: BrushDef, size: number, pressure?: number[], sweepBudget = MAX_SWEEP_GEOMETRY, variantKey?: string): string | null {
  try {
    return generateOutline(d, def, size, pressure, sweepBudget, variantKey)
  } catch (error) {
    if (error instanceof SweepBudgetExceeded) return null
    throw error
  }
}

function generateOutline(d: string, def: BrushDef, size: number, pressure: number[] | undefined, sweepBudget: number, variantKey?: string): string | null {
  if (!(size > 0 && Number.isFinite(size))) return ''
  const samples = def.pressure ? pressure ?? [] : []
  if (samples.length && samples.every(p => p === 0)) return ''
  const art = def.kind === 'art' || def.kind === 'pattern' ? (def.art && variantKey !== undefined ? artVariant(def, variantKey) : def.art) : undefined
  const contours = art ? artContours(art) : []
  // Each contour needs a start, a mapped endpoint for every edge and a closing command.
  const tileCost = contours.reduce((sum, points) => sum + points.length + 2, 0)
  const maxSubpaths = art ? Math.floor(MAX_ART_POINTS / tileCost) : Infinity
  if (art && !tileCost) return ''
  // Charge one budget across the whole tapered/nib path: measured lines, sweep samples and written commands.
  const spend: Spend = (points = 1) => {
    sweepBudget -= points
    if (sweepBudget < 0) throw new SweepBudgetExceeded()
  }
  const measured: { measure: PathMeasure; closed: boolean }[] = []
  let subpath: Seg[] = []
  const finishSubpath = () => {
    const measure = measureSubpath(subpath, art ? undefined : spend)
    if (!measure) return
    // A full copy could not fit for every drawn subpath. Refuse the outline before generating tiles.
    if (measured.length >= maxSubpaths) throw new SweepBudgetExceeded()
    measured.push({ measure, closed: subpath.at(-1)?.c === 'Z' })
  }
  for (const seg of parsePath(d)) {
    if (seg.c === 'M') {
      finishSubpath()
      subpath = []
    }
    subpath.push(seg)
  }
  finishSubpath()
  const total = measured.reduce((sum, { measure }) => sum + measure.length, 0)
  let before = 0
  const outlines: string[] = []
  const pressureStops = samples.slice(1, -1).map((_, i) => total * ((i + 1) / (samples.length - 1)))
  const pointBudget = Math.floor(MAX_ART_POINTS / measured.length)
  for (const { measure, closed } of measured) {
    const { length } = measure
    const pressureAt = (s: number): number | null => {
      let p: number | null = null
      if (samples.length) {
        const at = Math.min(samples.length - 1, (before + s) / total * (samples.length - 1))
        const prev = Math.floor(at)
        p = mix(samples[prev], samples[Math.min(prev + 1, samples.length - 1)], at - prev)
      }
      return p
    }
    if (art) {
      const stops = pressureStops.filter(s => s > before && s - before < length).map(s => s - before)
      for (const outline of artOutline(contours, art, def.kind === 'pattern', size, measure, pressureAt, stops, pointBudget, tileCost)) outlines.push(outline)
      before += length
      continue
    }
    const sample = (s: number, point = measure.at(s)): Sample => {
      return { ...point, s, radius: brushWidth(def, size, s, length, point.angle, pressureAt(s)) / 2 }
    }
    spend()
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
        if (a !== prev) {
          spend()
          sweep.push(a)
        }
        if (Math.abs(turnAngle(a.angle, b.angle)) > 150) joins.add(b)
        if (b !== next) {
          spend()
          sweep.push(b)
        }
      }
      spend()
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
    spend() // The closing Z.
    const points = closed ? closedOutline(sweep, joins, spend) : openOutline(sweep, joins, spend)
    outlines.push(writeContour(points))
    before += length
  }
  return outlines.join('')
}
