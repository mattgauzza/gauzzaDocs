import { fin } from './geometry'
import type { Layer, Shadow } from './types'

// A layer's shadows (R17). 1a kept one drop shadow in `shadow`; a list, an inner shadow or a spread lives in `shadows`
// instead, and a layer never holds both, so a design 0.2.0 saved reads the same here and one saved here keeps its
// shadows in 0.2.0 (which keeps keys it doesn't know).

/** A layer's shadows in paint order, the first drawn lowest: its list when it has one, else its one shadow, else none. */
export function shadowsOf(l: Layer): Shadow[] {
  const list = (l as { shadows?: unknown }).shadows
  if (Array.isArray(list) && list.length) return list.filter((s): s is Shadow => !!s && typeof s === 'object')
  return l.shadow && typeof l.shadow === 'object' ? [l.shadow] : []
}

/** Whether a shadow is one 1a could hold: a drop shadow with no spread. */
const plain = (s: Shadow): boolean => !s.inner && !fin(s.spread, 0)

/** Stores a layer's shadows: one plain drop shadow as `shadow`, as 1a did, anything else as `shadows`; none deletes both. */
export function storeShadows(l: Layer, list: Shadow[]): void {
  delete l.shadow
  delete l.shadows
  if (!list.length) return
  if (list.length === 1 && plain(list[0])) l.shadow = list[0]
  else l.shadows = list
}

/**
 * How far a layer's shadows and blur reach past what it draws, so a filter region (and Task 15's raster box) holds all
 * of it: the farthest shadow's |x| + |y| + 3 x its blur + its spread when positive, plus 3 x the layer blur, plus 2.
 * An inner shadow counts too: its offset blur pulls in the inverted alpha from that far outside the shape.
 */
export function effectReach(l: Layer): number {
  let most = 0
  for (const s of shadowsOf(l)) {
    const r = Math.abs(fin(s.x, 0)) + Math.abs(fin(s.y, 0)) + 3 * Math.max(0, fin(s.blur, 0)) + Math.max(0, fin(s.spread, 0))
    if (r > most) most = r
  }
  return most + 3 * Math.max(0, fin(l.blur, 0)) + 2
}

/** Whether a layer draws through a filter: it has a shadow or a blur. */
export const hasEffects = (l: Layer): boolean => shadowsOf(l).length > 0 || fin(l.blur, 0) > 0
