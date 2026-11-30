import { boxOf, fin } from './geometry'
import { type Seg, closedPath, firstSubpath, parsePath, transformPath, translate } from './path'
import type { Layer, ShapeSpec } from './types'
import { MAX_SHAPE_COUNT } from './validate'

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

/** In its local box, a converted ellipse starts at the native SVG dash origin on the right and sweeps clockwise. */
export function nativeEllipseSegs(l: Layer): Seg[] {
  const { x, y, w, h } = boxOf({ ...l, x: 0, y: 0 })
  const [rx, ry] = [w / 2, h / 2]
  const [cx, cy] = [x + rx, y + ry]
  const arc = (ex: number, ey: number): Seg => ({ c: 'A', v: [rx, ry, 0, 0, 1, ex, ey] })
  return [{ c: 'M', v: [x + w, cy] }, arc(cx, y + h), arc(x, cy), arc(cx, y), arc(x + w, cy), { c: 'Z', v: [] }]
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

/**
 * The outline text goes along (R28, Ruling 23), in the layer box's own coordinates (0,0 its top left): a rect's or an
 * ellipse's from the middle of its bottom edge, clockwise (up the left side, across the top left to right, down the
 * right), so the outline's middle is the middle of its top and centered text sits on top, upright; a path's first
 * subpath as it's drawn. Null for any other type.
 */
export function textOutline(l: Layer): Seg[] | null {
  const { w, h } = boxOf(l)
  if (l.type === 'ellipse') {
    const [rx, ry] = [w / 2, h / 2]
    return [{ c: 'M', v: [rx, h] }, { c: 'A', v: [rx, ry, 0, 0, 1, rx, 0] }, { c: 'A', v: [rx, ry, 0, 0, 1, rx, h] }, { c: 'Z', v: [] }]
  }
  if (l.type === 'rect') {
    const [tl, tr, br, bl] = cornerRadii(l)
    const segs: Seg[] = [{ c: 'M', v: [w / 2, h] }, { c: 'L', v: [bl, h] }]
    const arc = (r: number, ex: number, ey: number) => {
      if (r > 0) segs.push({ c: 'A', v: [r, r, 0, 0, 1, ex, ey] })
    }
    arc(bl, 0, h - bl)
    segs.push({ c: 'L', v: [0, tl] })
    arc(tl, tl, 0)
    segs.push({ c: 'L', v: [w - tr, 0] })
    arc(tr, w, tr)
    segs.push({ c: 'L', v: [w, h - br] })
    arc(br, w - br, h)
    segs.push({ c: 'L', v: [w / 2, h] }, { c: 'Z', v: [] })
    return segs
  }
  if (l.type === 'path') return firstSubpath(parsePath(l.d))
  return null
}

/** A star's inner radius over its outer when `ratio` is left out: the pentagram's. */
export const DEFAULT_STAR_RATIO = 0.382

/** A new polygon's (3 sides) or star's (5 points) shape: the one default the tools and the add op both start from. */
export const defaultShape = (kind: ShapeSpec['kind']): ShapeSpec =>
  kind === 'star' ? { kind, count: 5, ratio: DEFAULT_STAR_RATIO } : { kind, count: 3 }

export { closedPath }

const round2 = (v: number): number => Math.round(v * 100) / 100 + 0

/**
 * The path data of a polygon or star in a w x h box (R22): `count` sides, or points with an inner ring at `ratio` of
 * the outer radius. The first point is at the top middle and the rest go clockwise; the shape is stretched so its points
 * touch all four sides (a triangle in 100x100 is (50,0), (100,100), (0,100)). Coordinates are rounded to 0.01.
 */
export function shapePath(s: ShapeSpec, w: number, h: number): string {
  const count = Math.min(MAX_SHAPE_COUNT, Math.max(3, Math.round(fin(s.count, 3))))
  const ratio = Math.min(1, Math.max(0.01, fin(s.ratio, DEFAULT_STAR_RATIO)))
  const total = s.kind === 'star' ? count * 2 : count
  const pts: [number, number][] = []
  for (let i = 0; i < total; i++) {
    const r = s.kind === 'star' && i % 2 ? ratio : 1
    const a = -Math.PI / 2 + (2 * Math.PI * i) / total
    pts.push([r * Math.cos(a), r * Math.sin(a)])
  }
  const xs = pts.map(p => p[0])
  const ys = pts.map(p => p[1])
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)]
  const [bw, bh] = [Math.max(...xs) - x0, Math.max(...ys) - y0]
  const at = (v: number, lo: number, span: number, size: number): number => round2(span > 0 ? ((v - lo) / span) * size : size / 2)
  return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${at(x, x0, bw, w)} ${at(y, y0, bh, h)}`).join('') + 'Z'
}
