import { bristleReach } from './bristleMarks'
import { boxOf, fin, type Point } from './geometry'
import { measureSubpath, parsePath, pathBounds, pathToString, transformPath, translate, type PathMeasure, type Seg } from './path'
import { textOutline } from './shapes'
import { num } from './text'
import type { BrushDef, Layer } from './types'

// Along-stroke color (plan 3, task 2): a stroke whose color changes from its start to its end is drawn as pieces. The
// stroke's ink is written once; each piece places it again in its own color, clipped to a slab: everything within reach
// of the centerline between two lengths. Slabs are plain clip paths, so every output (the window, PNG, SVG and the
// PDF) keeps the stroke vector.

/** Most pieces one along stroke is drawn in. */
export const MAX_ALONG_PIECES = 64
/** How long a piece is meant to be, in px. */
const PIECE_LENGTH = 4
/** Most stops read from a paint, as a gradient's (render.ts). */
const MAX_STOPS = 256
/** Most centerline samples one slab is swept through, at most one per px. */
const MAX_SLAB_SAMPLES = 2000
/** The widest step, in degrees, of the arc that rounds a slab's outer corner. */
const ARC_STEP = 15

/** Whether a layer's paint can be an along-stroke paint: only the stroke of a path, line, rectangle or ellipse. */
export function isAlongTarget(layer: Layer, key: 'fill' | 'stroke'): boolean {
  return key === 'stroke' && (layer.type === 'path' || layer.type === 'line' || layer.type === 'rect' || layer.type === 'ellipse')
}

interface Rgba { r: number; g: number; b: number; a: number }
interface Stop { at: number; c: Rgba }

/** #rgb, #rrggbb or #rrggbbaa as channels from 0 to 255. Anything else is black. */
function rgba(c: unknown): Rgba {
  const m = typeof c === 'string' ? /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c.trim()) : null
  if (!m) return { r: 0, g: 0, b: 0, a: 255 }
  let h = m[1]
  if (h.length === 3) h = h.replace(/./g, x => x + x)
  const at = (i: number) => parseInt(h.slice(i, i + 2), 16)
  return { r: at(0), g: at(2), b: at(4), a: h.length === 8 ? at(6) : 255 }
}

const hex2 = (v: number): string => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')

/** The stops as drawn: at most 256, each offset in 0 to 1, in order of offset (stops at one offset keep theirs). */
function stopsOf(stops: unknown): Stop[] {
  const list = (Array.isArray(stops) ? stops.slice(0, MAX_STOPS) : []).map((s, i) => ({
    at: Math.min(1, Math.max(0, fin(s?.offset, 0))), c: rgba(s?.color), i
  }))
  list.sort((a, b) => a.at - b.at || a.i - b.i)
  return list
}

/** The stops' color at `t` (0 to 1), interpolated in sRGB with alpha: #rrggbb, or #rrggbbaa when it isn't opaque. */
function colorAt(stops: Stop[], t: number): string {
  if (!stops.length) return '#000000'
  let c = stops[stops.length - 1].c
  if (t <= stops[0].at) c = stops[0].c
  else {
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1]
      const b = stops[i]
      if (t < b.at) {
        const u = b.at > a.at ? (t - a.at) / (b.at - a.at) : 1
        const mix = (x: number, y: number) => x + (y - x) * u
        c = { r: mix(a.c.r, b.c.r), g: mix(a.c.g, b.c.g), b: mix(a.c.b, b.c.b), a: mix(a.c.a, b.c.a) }
        break
      }
    }
  }
  const alpha = hex2(c.a)
  return '#' + hex2(c.r) + hex2(c.g) + hex2(c.b) + (alpha === 'ff' ? '' : alpha)
}

/** The color of an along paint's stops at `t`, from its start (0) to its end (1). */
export const alongColor = (stops: unknown, t: number): string => colorAt(stopsOf(stops), t)

/**
 * The pieces an along stroke `length` px long is drawn in: about 4 px each, at least 1 and at most 64, broken at every
 * stop's offset, each in the stops' color at its middle. A stroke drawn in one piece (a dot, or one too short to split)
 * is in its first color.
 */
export function alongPieces(stops: { offset: number; color: string }[], length: number): { from: number; to: number; color: string }[] {
  const list = stopsOf(stops)
  const total = Number.isFinite(length) && length > 0 ? length : 0
  if (!total) return [{ from: 0, to: 0, color: colorAt(list, 0) }]
  let marks = [...new Set(list.map(s => s.at).filter(at => at > 0 && at < 1))]
  // (more stops than pieces: only some of them can be boundaries, spread over the whole list)
  if (marks.length > MAX_ALONG_PIECES - 1) {
    const all = marks
    marks = Array.from({ length: MAX_ALONG_PIECES - 1 }, (_, k) => all[Math.floor((k * all.length) / (MAX_ALONG_PIECES - 1))])
  }
  const count = Math.max(1, Math.min(Math.ceil(total / PIECE_LENGTH), MAX_ALONG_PIECES - marks.length))
  const bounds = [...Array.from({ length: count + 1 }, (_, k) => k / count), ...marks].sort((a, b) => a - b)
  const cuts = bounds.filter((at, i) => i === 0 || at - bounds[i - 1] > 1e-9)
  cuts[cuts.length - 1] = 1
  const pieces: { from: number; to: number; color: string }[] = []
  for (let i = 1; i < cuts.length; i++) {
    pieces.push({ from: cuts[i - 1] * total, to: i === cuts.length - 1 ? total : cuts[i] * total, color: colorAt(list, (cuts[i - 1] + cuts[i]) / 2) })
  }
  if (pieces.length === 1) pieces[0].color = colorAt(list, 0)
  return pieces
}

/**
 * The centerline an along stroke's length is measured on, as path data in the space the layer's shape is drawn in (a
 * path's own data moved to its box, as it's drawn). A path or line is its own path; a rect's or ellipse's is its outline
 * from the middle of its bottom edge, clockwise, the same start text along it takes (Ruling 23). Null for anything else.
 */
export function alongCenterline(l: Layer): string | null {
  const x = fin(l.x, 0)
  const y = fin(l.y, 0)
  if (l.type === 'path') return x || y ? pathToString(transformPath(parsePath(l.d), translate(x, y))) : String(l.d ?? '')
  if (l.type === 'line') return `M${num(x, 3)} ${num(y, 3)}L${num(x + fin(l.width, 0), 3)} ${num(y + fin(l.height, 0), 3)}`
  if (l.type === 'rect' || l.type === 'ellipse') {
    const segs = textOutline(l)
    if (!segs) return null
    const b = boxOf(l)
    return pathToString(b.x || b.y ? transformPath(segs, translate(b.x, b.y)) : segs)
  }
  return null
}

/** A subpath of a centerline: its measure (null when it has no length: a dot), where it starts and whether it's closed. */
interface Part { measure: PathMeasure | null; start: Point; closed: boolean }

/** The last centerline measured, kept: a stroke's slabs are all cut from one. */
let measured: { d: string; parts: Part[]; length: number } | null = null

/** Each subpath of `d`, measured, in order, and their length together (the way pressure runs, brush.ts). */
function partsOf(d: string): { parts: Part[]; length: number } {
  if (measured?.d === d) return measured
  const parts: Part[] = []
  let subpath: Seg[] = []
  const finish = () => {
    const first = subpath[0]
    if (first?.c === 'M') parts.push({ measure: measureSubpath(subpath), start: [first.v[0], first.v[1]], closed: subpath.some(s => s.c === 'Z') })
  }
  for (const seg of parsePath(d)) {
    if (seg.c === 'M') {
      finish()
      subpath = []
    }
    subpath.push(seg)
  }
  finish()
  const length = parts.reduce((sum, p) => sum + (p.measure?.length ?? 0), 0)
  measured = { d, parts, length }
  return measured
}

/** How long a centerline is, over all its subpaths. */
export const alongLength = (d: string): number => partsOf(d).length

const radians = Math.PI / 180
const turnAngle = (from: number, to: number): number => {
  const turn = to - from
  return turn > 180 ? turn - 360 : turn < -180 ? turn + 360 : turn
}
const offset = (p: { x: number; y: number }, angle: number, r: number): Point => [p.x + Math.cos(angle * radians) * r, p.y + Math.sin(angle * radians) * r]
const cross = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])

interface Sample { x: number; y: number; angle: number; s: number }

/**
 * Everything within `reach` of the centerline `d` between lengths `from` and `to`, as one closed path for nonzero fill.
 * Lengths run across all subpaths in order. The swept cells all wind one way, so they union however the centerline
 * folds. A slab that holds a subpath's start or end reaches `reach` past it (caps and seated arrowheads), one that holds
 * a corner rounds its outside, and one that holds a dot (a subpath with no length) is a square about it. Two slabs that
 * meet at a length share that cut edge exactly.
 */
export function alongSlab(d: string, from: number, to: number, reach: number): string {
  const { parts, length } = partsOf(d)
  const r = Number.isFinite(reach) && reach > 0 ? reach : 0
  const lo = Math.max(0, fin(from, 0))
  const hi = Math.min(length, fin(to, 0))
  const out: string[] = []
  const piece = (points: Point[]) => {
    let area = 0
    for (let i = 1; i + 1 < points.length; i++) area += cross(points[0], points[i], points[i + 1])
    if (!area || !points.every(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return
    if (area < 0) points.reverse()
    out.push(points.map(([x, y], i) => (i ? 'L' : 'M') + num(x, 3) + ' ' + num(y, 3)).join('') + 'Z')
  }
  const cell = (p: Sample, q: Sample) => {
    const a = offset(p, p.angle + 90, r)
    const b = offset(p, p.angle - 90, r)
    const c = offset(q, q.angle - 90, r)
    const e = offset(q, q.angle + 90, r)
    const first = cross(a, b, c)
    const second = cross(a, c, e)
    if (first * second >= 0) piece([a, b, c, e])
    else {
      piece([a, b, c])
      piece([a, c, e])
    }
  }
  /**
   * The outside of a turn from `incoming` to `outgoing` at p, out to reach: a fan whose edges touch the circle of that
   * radius, so it holds the whole of that circle's part between the two headings.
   */
  const corner = (p: { x: number; y: number }, incoming: number, outgoing: number) => {
    const turn = turnAngle(incoming, outgoing)
    if (!turn || !r) return
    const from = incoming + (turn > 0 ? -90 : 90)
    const steps = Math.max(1, Math.ceil(Math.abs(turn) / ARC_STEP))
    const each = turn / steps
    const far = r / Math.cos((each / 2) * radians)
    const points: Point[] = [[p.x, p.y], offset(p, from, r)]
    for (let k = 1; k <= steps; k++) points.push(offset(p, from + each * (k - 0.5), far))
    points.push(offset(p, from + turn, r))
    piece(points)
  }
  /** Reach past an end: `dir` 1 runs on past p along its heading, -1 back before it. */
  const beyond = (p: Sample, dir: number) => {
    const [dx, dy] = [Math.cos(p.angle * radians) * r * dir, Math.sin(p.angle * radians) * r * dir]
    const a = offset(p, p.angle + 90, r)
    const b = offset(p, p.angle - 90, r)
    piece([a, b, [b[0] + dx, b[1] + dy], [a[0] + dx, a[1] + dy]])
  }
  const step = Math.max(1, (hi - lo) / MAX_SLAB_SAMPLES)
  let before = 0
  for (const part of parts) {
    const start = before
    const end = before + (part.measure?.length ?? 0)
    before = end
    if (!part.measure) {
      // a dot is drawn by the slab that holds its length (the last one, at the very end)
      if (start >= lo && (start < hi || (start === length && hi === length))) {
        const [x, y] = part.start
        piece([[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]])
      }
      continue
    }
    const a = Math.max(lo, start)
    const c = Math.min(hi, end)
    if (!(c > a)) continue
    const m = part.measure
    const at = (s: number): Sample => ({ ...m.at(s), s })
    const sweep: Sample[] = [at(a - start)]
    const turns = m.turns.filter(t => t.s > a - start && t.s <= c - start)
    let ti = 0
    const count = Math.max(1, Math.ceil((c - a) / step))
    for (let i = 1; i <= count; i++) {
      const s = i === count ? c - start : a - start + i * step
      while (ti < turns.length && turns[ti].s <= s) {
        const t = turns[ti++]
        sweep.push({ x: t.x, y: t.y, angle: t.incoming, s: t.s }, { x: t.x, y: t.y, angle: t.outgoing, s: t.s })
      }
      if (s > sweep[sweep.length - 1].s) sweep.push(at(s))
    }
    // a straight run is one cell: drop the samples that lie on it between their neighbors
    const keep = sweep.filter((p, i) => {
      if (i === 0 || i === sweep.length - 1) return true
      const prev = sweep[i - 1]
      const next = sweep[i + 1]
      // (a corner's two samples share a length, and are always kept)
      if (prev.s === p.s || p.s === next.s || prev.angle !== p.angle || p.angle !== next.angle) return true
      const u = (p.s - prev.s) / (next.s - prev.s)
      return !(Math.abs(p.x - (prev.x + (next.x - prev.x) * u)) < 1e-7 && Math.abs(p.y - (prev.y + (next.y - prev.y) * u)) < 1e-7)
    })
    for (let i = 1; i < keep.length; i++) {
      const p = keep[i - 1]
      const q = keep[i]
      if (q.s > p.s) cell(p, q)
      else corner(p, p.angle, q.angle)
    }
    if (part.closed) {
      // a closed subpath's own corner where it closes, held by the slab that holds its start
      if (a === start) corner(m.at(0), m.at(m.length).angle, m.at(0).angle)
    } else {
      if (a === start) beyond(keep[0], -1)
      if (c === end) beyond(keep[keep.length - 1], 1)
    }
  }
  return out.join('')
}

/**
 * How far a brush's ink reaches from its centerline, at most: half its size (an art or pattern brush's art can sit past
 * its box), times the most pressure it's drawn with. A bristle-curve brush's marks reach past half its size by their
 * edge's wander.
 */
export function alongBrushReach(def: BrushDef | undefined, size: number, pressure: number[] | undefined): number {
  if (def?.kind === 'bristle-curve') return bristleReach(def, size, pressure)
  let factor = 0.5
  if ((def?.kind === 'art' || def?.kind === 'pattern') && def.art) {
    for (const art of [def.art, ...(def.art.variants ?? [])]) {
      const b = pathBounds(parsePath(art.d))
      if (b && art.height > 0) factor = Math.max(factor, Math.abs(b.y / art.height - 0.5), Math.abs((b.y + b.h) / art.height - 0.5))
    }
  }
  const most = def?.pressure && Array.isArray(pressure) ? pressure.reduce((m, p) => (Number.isFinite(p) && p > m ? p : m), 1) : 1
  return factor * size * most
}
