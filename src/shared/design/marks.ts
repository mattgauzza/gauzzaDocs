import type { Point } from './geometry'

// Markup drawn on an artboard for a comment: freehand strokes kept with the comment (CommentAnchor.marks), never in the
// design. Pure, so the window, the command line and the tests share it.

/** A stroke's points as [x, y] on the artboard, in its px. */
export type Stroke = Point[]

/** Most points kept for one stroke (a comment's anchor is sent whole to every agent that reads it). */
const MAX_STROKE_POINTS = 400

/**
 * A stroke as it's kept: points closer than 1.5 screen px to the last one dropped, whole tenths, and no more than
 * MAX_STROKE_POINTS. null when the pointer hardly moved (a click isn't a mark).
 */
export function cleanStroke(points: Stroke, zoom: number): Stroke | null {
  const k = zoom > 0 ? zoom : 1
  let length = 0
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
  if (length * k < 4) return null
  let gap = 1.5 / k
  let kept = thin(points, gap)
  while (kept.length > MAX_STROKE_POINTS) kept = thin(points, (gap *= 1.5))
  const r = (v: number) => Math.round(v * 10) / 10 + 0
  return kept.map(([x, y]): Point => [r(x), r(y)])
}

function thin(points: Stroke, gap: number): Stroke {
  const out: Stroke = [points[0]]
  for (const q of points.slice(1, -1)) {
    const last = out[out.length - 1]
    if (Math.hypot(q[0] - last[0], q[1] - last[1]) >= gap) out.push(q)
  }
  out.push(points[points.length - 1])
  return out
}

/** The area strokes cover, in whole px: what an agent is told. null when there are none. */
export function marksArea(strokes: Stroke[] | undefined): { x: number; y: number; w: number; h: number } | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of strokes?.flat() ?? []) {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  if (!Number.isFinite(x0 + y0 + x1 + y1)) return null
  const [x, y] = [Math.floor(x0), Math.floor(y0)]
  return { x, y, w: Math.ceil(x1) - x, h: Math.ceil(y1) - y }
}
