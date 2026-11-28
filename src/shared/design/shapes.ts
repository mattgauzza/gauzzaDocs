import { boxOf, fin } from './geometry'
import { type Seg, parsePath, transformPath, translate } from './path'
import type { Layer } from './types'

// Shape geometry shared by the renderer, booleans and ops, so what's drawn, what's combined and what's clipped agree.

export type Radii = [topLeft: number, topRight: number, bottomRight: number, bottomLeft: number]

/** A layer's own `radii` when it holds four numbers, else null (reading drops any other, so this is only a guard). */
const ownRadii = (l: Layer): number[] | null =>
  Array.isArray(l.radii) && l.radii.length === 4 && l.radii.every(r => typeof r === 'number') ? l.radii : null

/**
 * A rect's four corner radii, top left, top right, bottom right, bottom left (R16): its `radii` when it has them, else
 * its `radius` four times. Each is at least 0. Radii bigger than the box shrink together as CSS border-radius does:
 * one factor for all four, the smallest of each side over the sum of the two corners on it.
 */
export function cornerRadii(l: Layer): Radii {
  const own = ownRadii(l)
  const r = (own ?? [l.radius, l.radius, l.radius, l.radius]).map(v => Math.max(0, fin(v, 0))) as Radii
  const { w, h } = boxOf(l)
  // each side and the two corners on it: top, right, bottom, left
  const sides: [number, number][] = [[w, r[0] + r[1]], [h, r[1] + r[2]], [w, r[2] + r[3]], [h, r[3] + r[0]]]
  let side = 1
  let sum = 1
  for (const [s, t] of sides) if (t > 0 && s * sum < side * t) [side, sum] = [s, t]
  // r * side / sum rather than r times a factor, so a corner that has to fill its side lands on it exactly
  return side < sum ? (r.map(v => (v * side) / sum) as Radii) : r
}

/** True when all four corners are the same, so the rect draws as `<rect rx ry>`. */
export const uniform = (r: Radii): boolean => r[0] === r[1] && r[1] === r[2] && r[2] === r[3]

/**
 * A rect's outline in its box's coordinates (the artboard's for a top-level rect), clockwise from the end of its top
 * left corner, each corner rounded by its own radius (cornerRadii) with a quarter arc. Square corners are plain turns.
 */
export function rectSegs(l: Layer): Seg[] {
  const { x, y, w, h } = boxOf(l)
  const [tl, tr, br, bl] = cornerRadii(l)
  const segs: Seg[] = [{ c: 'M', v: [x + tl, y] }, { c: 'L', v: [x + w - tr, y] }]
  const arc = (r: number, ex: number, ey: number) => {
    if (r > 0) segs.push({ c: 'A', v: [r, r, 0, 0, 1, ex, ey] })
  }
  arc(tr, x + w, y + tr)
  segs.push({ c: 'L', v: [x + w, y + h - br] })
  arc(br, x + w - br, y + h)
  segs.push({ c: 'L', v: [x + bl, y + h] })
  arc(bl, x, y + h - bl)
  segs.push({ c: 'L', v: [x, y + tl] })
  arc(tl, x + tl, y)
  segs.push({ c: 'Z', v: [] })
  return segs
}

/** An ellipse's outline in its box's coordinates: two half arcs from its left end, clockwise. */
export function ellipseSegs(l: Layer): Seg[] {
  const { x, y, w, h } = boxOf(l)
  const [rx, ry, cy] = [w / 2, h / 2, y + h / 2]
  return [{ c: 'M', v: [x, cy] }, { c: 'A', v: [rx, ry, 0, 0, 1, x + w, cy] }, { c: 'A', v: [rx, ry, 0, 0, 1, x, cy] }, { c: 'Z', v: [] }]
}

/**
 * A rect's, ellipse's or path's own outline in its box's coordinates (the artboard's for a top-level layer), before its
 * rotation and scale: a path's data moved to where its box is. Null for any other type. Booleans (outlineOf) and the
 * border's clip (R18) both use it, so what's combined and what's clipped agree with what's drawn.
 */
export function shapeSegs(l: Layer): Seg[] | null {
  switch (l.type) {
    case 'rect':
      return rectSegs(l)
    case 'ellipse':
      return ellipseSegs(l)
    case 'path': {
      const x = fin(l.x, 0)
      const y = fin(l.y, 0)
      const segs = parsePath(l.d)
      return x || y ? transformPath(segs, translate(x, y)) : segs
    }
  }
  return null
}
