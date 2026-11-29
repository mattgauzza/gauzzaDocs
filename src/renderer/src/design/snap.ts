import { type Box, type Point, boundsOf } from '../../../shared/design/geometry'
import type { Artboard } from '../../../shared/design/types'
import { gridLines } from './grid'
import { corners, placeAll } from './selection'

// Snapping for the design canvas: what a dragged box or point catches on, and the guides that show it. Pure, in artboard
// coordinates.

/** A guide line: `axis: 'x'` is a vertical line at x = `at`, running from y = `from` to `to` (and the other way round). */
export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number }
/** What can be snapped to: lines (the artboard's and every layer's edges and centers) and the layers' bounds. */
export interface Targets { xs: number[]; ys: number[]; boxes: Box[] }

/** Lines this close count as the same line (the arithmetic of rotated bounds leaves dust). */
const SAME = 1e-6

const lines = (a: number, size: number): number[] => [a, a + size / 2, a + size]

/** Which editor aids count as snap targets: the ones shown (View > Guides, View > Layout grid). */
export interface SnapAids { guides?: boolean; grid?: boolean }

/**
 * The artboard's left, center and right (xs) and top, middle and bottom (ys), and every visible layer's bounds, as drawn
 * (through its groups), with their edges and centers. Layers in `skip` (what's being dragged), what they hold and the
 * groups holding them are left out, so a layer never snaps to itself. With `opts.guides` the artboard's ruler guides
 * join the lines, and with `opts.grid` its layout grid's lines and column and row edges (R25); neither unless asked.
 */
export function snapTargets(board: Artboard, skip: Set<string>, opts: SnapAids = {}): Targets {
  const xs = lines(0, board.width)
  const ys = lines(0, board.height)
  if (opts.guides) for (const g of board.guides ?? []) (g.axis === 'x' ? xs : ys).push(g.at)
  if (opts.grid) {
    const g = gridLines(board)
    xs.push(...g.xs)
    ys.push(...g.ys)
  }
  const boxes: Box[] = []
  const placed = placeAll(board.layers, board)
  const holders = new Set<string>()
  for (const p of placed) if (skip.has(p.layer.id)) for (const a of p.ancestors) holders.add(a.id)
  for (const p of placed) {
    if (p.hidden || skip.has(p.layer.id) || holders.has(p.layer.id) || p.ancestors.some(a => skip.has(a.id))) continue
    const b = boundsOf(corners(p))
    if (![b.x, b.y, b.w, b.h].every(Number.isFinite)) continue
    boxes.push(b)
    xs.push(...lines(b.x, b.w))
    ys.push(...lines(b.y, b.h))
  }
  return { xs, ys, boxes }
}

/** The shift that brings the nearest of `have` onto the nearest of `lines`, within `tolerance`; null when none is near. */
function nearest(have: number[], on: number[], tolerance: number): { shift: number; at: number } | null {
  let best: { shift: number; at: number } | null = null
  for (const h of have) {
    for (const t of on) {
      const d = t - h
      if (Math.abs(d) <= tolerance && (!best || Math.abs(d) < Math.abs(best.shift) - SAME)) best = { shift: d, at: t }
    }
  }
  return best
}

/** A guide along x or y = `at`, from the snapped `box` and every target box with an edge or center on that line. */
function guideFor(axis: 'x' | 'y', at: number, box: Box, t: Targets): Guide {
  const [lo, size] = axis === 'x' ? [box.y, box.h] : [box.x, box.w]
  let from = lo
  let to = lo + size
  for (const b of t.boxes) {
    const on = axis === 'x' ? lines(b.x, b.w) : lines(b.y, b.h)
    if (!on.some(v => Math.abs(v - at) < SAME)) continue
    const [l, s] = axis === 'x' ? [b.y, b.h] : [b.x, b.w]
    from = Math.min(from, l)
    to = Math.max(to, l + s)
  }
  return { axis, at, from, to }
}

/**
 * How far to shift `box` so its left, center or right (top, middle or bottom) lands on the nearest target line within
 * `tolerance`, per axis, and the guides to show for what it caught. A guide spans the snapped box and every box sharing
 * that line.
 */
export function snapBox(box: Box, t: Targets, tolerance: number): { dx: number; dy: number; guides: Guide[] } {
  const sx = nearest(lines(box.x, box.w), t.xs, tolerance)
  const sy = nearest(lines(box.y, box.h), t.ys, tolerance)
  const dx = sx?.shift ?? 0
  const dy = sy?.shift ?? 0
  const moved = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h }
  const guides: Guide[] = []
  if (sx) guides.push(guideFor('x', sx.at, moved, t))
  if (sy) guides.push(guideFor('y', sy.at, moved, t))
  return { dx, dy, guides }
}

/**
 * The guides for a dragged handle at `pt` (where it ended up): on each axis in `axes`, a guide only when `pt` sits on a
 * target line (within `tol`), spanning `span` (the shape as drawn) and every target box on that line. Only the handle's
 * own coordinates count, so a fixed edge or center that happens to touch a line draws nothing.
 */
export function dragGuides(pt: Point, axes: { x: boolean; y: boolean }, span: Box, t: Targets, tol = 0.01): Guide[] {
  const sx = axes.x ? nearest([pt[0]], t.xs, tol) : null
  const sy = axes.y ? nearest([pt[1]], t.ys, tol) : null
  const guides: Guide[] = []
  if (sx) guides.push(guideFor('x', sx.at, span, t))
  if (sy) guides.push(guideFor('y', sy.at, span, t))
  return guides
}

/** A measured gap: `axis: 'x'` runs along x from `from` to `to` at y = `at` (the middle of where the two overlap in y). */
export interface Gap { axis: 'x' | 'y'; from: number; to: number; at: number; px: number }

/** A gap under this would read "0 px", so it isn't shown. */
const MIN_GAP = 0.005

/**
 * Where a moving selection is drawn once each part has moved by `d` in its own parent space (what a move really applies,
 * after rounding): every part's drawn corners shift by `d` through the linear part of its `outer` matrix, so a layer in a
 * turned group moves along the group's axes. Spacing labels are measured from this box, so they agree with the drawing.
 */
export function movedBounds(parts: { pts: Point[]; outer: [number, number, number, number, number, number]; d: Point }[]): Box {
  return boundsOf(
    parts.flatMap(({ pts, outer: m, d }) => {
      const dx = m[0] * d[0] + m[2] * d[1]
      const dy = m[1] * d[0] + m[3] * d[1]
      return pts.map((p): Point => [p[0] + dx, p[1] + dy])
    })
  )
}

/** The overlap of [a0, a1] and [b0, b1] as [start, end], or null when they share no length. */
function overlap(a0: number, a1: number, b0: number, b1: number): [number, number] | null {
  const lo = Math.max(a0, b0)
  const hi = Math.min(a1, b1)
  return hi - lo > SAME ? [lo, hi] : null
}

/**
 * The gaps from `moving` to the layers around it (R26): on each of its four sides the nearest box that doesn't touch or
 * overlap it and whose span overlaps its own on the other axis. No such box on a side, no gap there.
 */
export function spacingGaps(moving: Box, others: Box[]): Gap[] {
  const best: (Gap | undefined)[] = [undefined, undefined, undefined, undefined]
  for (const o of others) {
    const oy = overlap(moving.y, moving.y + moving.h, o.y, o.y + o.h)
    const ox = overlap(moving.x, moving.x + moving.w, o.x, o.x + o.w)
    const tries: [number, Gap | null][] = [
      [0, oy && o.x - (moving.x + moving.w) >= MIN_GAP ? { axis: 'x', from: moving.x + moving.w, to: o.x, at: (oy[0] + oy[1]) / 2, px: o.x - (moving.x + moving.w) } : null],
      [1, oy && moving.x - (o.x + o.w) >= MIN_GAP ? { axis: 'x', from: o.x + o.w, to: moving.x, at: (oy[0] + oy[1]) / 2, px: moving.x - (o.x + o.w) } : null],
      [2, ox && o.y - (moving.y + moving.h) >= MIN_GAP ? { axis: 'y', from: moving.y + moving.h, to: o.y, at: (ox[0] + ox[1]) / 2, px: o.y - (moving.y + moving.h) } : null],
      [3, ox && moving.y - (o.y + o.h) >= MIN_GAP ? { axis: 'y', from: o.y + o.h, to: moving.y, at: (ox[0] + ox[1]) / 2, px: moving.y - (o.y + o.h) } : null]
    ]
    for (const [side, g] of tries) if (g && (!best[side] || g.px < best[side]!.px)) best[side] = g
  }
  return best.filter((g): g is Gap => !!g)
}

/** A gap's label: "<n> px", rounded to 0.01 with trailing zeros dropped. */
export function gapLabel(px: number): string {
  return `${Math.round(px * 100) / 100} px`
}

/**
 * `snapBox` for one point (a dragged handle): each coordinate goes to the nearest target line within `tolerance`. A
 * guide spans `span` (the drawn shape the point belongs to, artboard coordinates) and every target box on the line; with
 * no `span` it spans only the point and those boxes.
 */
export function snapPoint(pt: Point, t: Targets, tolerance: number, span?: Box): { pt: Point; guides: Guide[] } {
  const sx = nearest([pt[0]], t.xs, tolerance)
  const sy = nearest([pt[1]], t.ys, tolerance)
  const out: Point = [pt[0] + (sx?.shift ?? 0), pt[1] + (sy?.shift ?? 0)]
  const own = span ?? { x: out[0], y: out[1], w: 0, h: 0 }
  const guides: Guide[] = []
  if (sx) guides.push(guideFor('x', sx.at, own, t))
  if (sy) guides.push(guideFor('y', sy.at, own, t))
  return { pt: out, guides }
}
