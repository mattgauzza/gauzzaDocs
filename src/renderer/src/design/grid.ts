import type { Box } from '../../../shared/design/geometry'
import type { Artboard, GridTrack } from '../../../shared/design/types'

// The layout grid (R25): where its lines fall on an artboard, for the canvas overlay to draw and for snapping. Pure, in
// artboard coordinates. Nothing here is ever drawn by designToSvg.

/** The tint a layout grid takes when it names none. */
export const GRID_COLOR = '#ff00001a'

/**
 * A track's columns (or rows) along `length`: `count` of them between the two margins, `gutter` apart, sharing what's
 * left equally. Each is its start and size. None when they don't fit (nothing left for them).
 */
function spans(t: GridTrack | undefined, length: number): [number, number][] {
  if (!t || !(t.count >= 1)) return []
  const size = (length - 2 * t.margin - (t.count - 1) * t.gutter) / t.count
  if (!(size > 0)) return []
  return Array.from({ length: t.count }, (_, i): [number, number] => [t.margin + i * (size + t.gutter), size])
}

/** Every multiple of `step` from 0 to `length`. */
const every = (step: number | undefined, length: number): number[] =>
  step && step > 0 ? Array.from({ length: Math.floor(length / step + 1e-9) + 1 }, (_, i) => i * step) : []

/** Sorted, each once. */
const tidy = (vs: number[]): number[] => [...new Set(vs)].sort((a, b) => a - b)

/**
 * A layout grid's lines on `board`: the square grid's lines and every column's and row's two edges (`xs` across, `ys`
 * down, sorted, each once), and the bands the overlay tints: each column full height, each row full width.
 */
export function gridLines(board: Artboard): { xs: number[]; ys: number[]; bands: Box[] } {
  const g = board.grid
  if (!g) return { xs: [], ys: [], bands: [] }
  const cols = spans(g.columns, board.width)
  const rows = spans(g.rows, board.height)
  const bands: Box[] = [
    ...cols.map(([x, w]) => ({ x, y: 0, w, h: board.height })),
    ...rows.map(([y, h]) => ({ x: 0, y, w: board.width, h }))
  ]
  return {
    xs: tidy([...every(g.size, board.width), ...cols.flatMap(([x, w]) => [x, x + w])]),
    ys: tidy([...every(g.size, board.height), ...rows.flatMap(([y, h]) => [y, y + h])]),
    bands
  }
}
