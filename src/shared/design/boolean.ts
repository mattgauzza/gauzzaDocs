import { shortName } from '../ops/designLayers'
import { OpError } from '../ops/types'
import type { FontSource } from './fonts'
import { boxOf, fin } from './geometry'
import { IDENTITY, type Matrix, type Seg, mul, parsePath, pathToString, transformPath, translate, withoutArcs } from './path'
import { storedGlyphs } from './render'
import { textOutlines, textRuns } from './text'
import type { Artboard, Design, Layer } from './types'

// Boolean operations on shapes (union, subtract, intersect, exclude), with paper.js. Paper is loaded the first time a
// boolean runs (in the window and in node alike) from its core build, which never evaluates code, so the window's
// content security policy (no unsafe-eval) lets it run. Shapes go in and come out as absolute path data under the
// nonzero rule, the one rule the design format has.

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude'
export const BOOLEAN_OPS: readonly BooleanOp[] = ['union', 'subtract', 'intersect', 'exclude']

/** The parts of paper this file uses. */
interface PaperPath {
  pathData: string
  area: number
  isEmpty(): boolean
  unite(p: PaperPath, o: { insert: false }): PaperPath
  subtract(p: PaperPath, o: { insert: false }): PaperPath
  intersect(p: PaperPath, o: { insert: false }): PaperPath
  exclude(p: PaperPath, o: { insert: false }): PaperPath
}
interface PaperScope {
  setup(size: unknown): void
  activate(): void
  view: { remove(): boolean } | null
  Size: new (w: number, h: number) => unknown
  CompoundPath: new (props: { pathData: string; insert: false }) => PaperPath
}

let loading: Promise<PaperScope> | null = null

/**
 * The one paper scope booleans run in, set up at 1x1 the first time it's asked for, with its view removed straight
 * away. A failed load is forgotten, so the next boolean tries again.
 *
 * Why the view goes: in a browser, loading paper adds document listeners (pointer and mouse moves, mouseup, keys) that
 * drive whichever view is focused, and setup makes its canvas view the focused one. Left in place, every pointer move
 * anywhere in the window would run paper's mouse handling and measure that detached canvas (getBoundingClientRect).
 * With the view removed (View._focused back to null) the listeners find no view and do nothing beyond a lookup of the
 * event target's id. Booleans need only the project, never a view.
 *
 * In node, paper-core requires its node/self.js, which tries jsdom and falls back to a stub window when it isn't
 * installed (it isn't here: if it ever were, paper would build a jsdom window on first use), and node/extend.js,
 * which registers a require hook for .pjs (PaperScript) files only when PaperScript is present: the core build has
 * none, so nothing is hooked.
 */
function paperScope(): Promise<PaperScope> {
  if (loading) return loading
  const p = (async () => {
    const mod = (await import('paper/dist/paper-core.js')) as unknown as { default?: { PaperScope: new () => PaperScope } }
    const Paper = (mod.default ?? (mod as unknown as { PaperScope: new () => PaperScope })).PaperScope
    const scope = new Paper()
    scope.setup(new scope.Size(1, 1))
    scope.view?.remove()
    return scope
  })()
  loading = p
  p.catch(() => {
    if (loading === p) loading = null
  })
  return p
}

/** Below this many square px, what's left is nothing (two shapes that only touch meet in a sliver of no area). */
const NOTHING = 0.01

/**
 * The shapes combined, bottom to top: union adds them all, subtract takes every shape above away from the bottom one,
 * intersect keeps what they all cover, exclude keeps what an odd number of them cover. Absolute path data in (nonzero),
 * absolute path data out with three decimals, or '' when nothing is left. Paper's items are never inserted anywhere.
 */
export async function booleanPaths(op: BooleanOp, shapes: string[]): Promise<string> {
  const scope = await paperScope()
  scope.activate()
  const paths = shapes.map(d => new scope.CompoundPath({ pathData: d, insert: false }))
  if (!paths.length) return ''
  const method = op === 'union' ? 'unite' : op
  let acc = paths[0]
  for (const p of paths.slice(1)) acc = acc[method](p, { insert: false })
  if (acc.isEmpty() || Math.abs(acc.area) < NOTHING) return ''
  return pathToString(parsePath(acc.pathData))
}

// ---------- a layer's outline ----------

/** A layer's own rotation and scale about its box center, as the renderer draws it (scale first, then rotation). */
export function ownMatrix(l: Layer): Matrix {
  if (l.type === 'connector') return IDENTITY
  const b = boxOf(l)
  const cx = b.x + b.w / 2
  const cy = b.y + b.h / 2
  const r = (fin(l.rotation, 0) * Math.PI) / 180
  const sx = fin(l.scaleX, 1)
  const sy = fin(l.scaleY, 1)
  const [cos, sin] = [Math.cos(r), Math.sin(r)]
  const [a, b2, c, d] = [cos * sx, sin * sx, -sin * sy, cos * sy]
  return [a, b2, c, d, cx - (a * cx + c * cy), cy - (b2 * cx + d * cy)]
}

/** What the groups holding a layer do to it: from the space its x and y are in (its parent's) to the artboard. */
export function outerMatrix(board: Artboard, l: Layer): Matrix {
  const find = (ls: Layer[], at: Matrix): Matrix | null => {
    for (const k of ls) {
      if (k === l || k.id === l.id) return at
      if (k.type === 'group' && Array.isArray(k.children)) {
        const r = find(k.children, mul(at, ownMatrix(k)))
        if (r) return r
      }
    }
    return null
  }
  return find(board.layers, IDENTITY) ?? IDENTITY
}

/** A rect's outline, its corners rounded by its radius as the renderer rounds them. */
function rectSegs(l: Layer): Seg[] {
  const { x, y, w, h } = boxOf(l)
  const r = Math.min(Math.max(0, fin(l.radius, 0)), w / 2, h / 2)
  if (!(r > 0)) return [{ c: 'M', v: [x, y] }, { c: 'L', v: [x + w, y] }, { c: 'L', v: [x + w, y + h] }, { c: 'L', v: [x, y + h] }, { c: 'Z', v: [] }]
  const arc = (ex: number, ey: number): Seg => ({ c: 'A', v: [r, r, 0, 0, 1, ex, ey] })
  return [
    { c: 'M', v: [x + r, y] }, { c: 'L', v: [x + w - r, y] }, arc(x + w, y + r), { c: 'L', v: [x + w, y + h - r] }, arc(x + w - r, y + h),
    { c: 'L', v: [x + r, y + h] }, arc(x, y + h - r), { c: 'L', v: [x, y + r] }, arc(x + r, y), { c: 'Z', v: [] }
  ]
}

function ellipseSegs(l: Layer): Seg[] {
  const { x, y, w, h } = boxOf(l)
  const [rx, ry, cy] = [w / 2, h / 2, y + h / 2]
  return [{ c: 'M', v: [x, cy] }, { c: 'A', v: [rx, ry, 0, 0, 1, x + w, cy] }, { c: 'A', v: [rx, ry, 0, 0, 1, x, cy] }, { c: 'Z', v: [] }]
}

/**
 * A layer's filled area as absolute artboard path data, with its own and its groups' rotation and scale baked in:
 * a rect (corner radius included), an ellipse, a path (nonzero) or text (its glyph outlines, or the outlines stored
 * for a font that's missing, as the renderer draws them). Anything else can't be combined.
 */
export function outlineOf(_design: Design, board: Artboard, l: Layer, fonts: FontSource): string {
  let segs: Seg[]
  let at: Matrix = IDENTITY
  switch (l.type) {
    case 'rect':
      segs = rectSegs(l)
      break
    case 'ellipse':
      segs = ellipseSegs(l)
      break
    case 'path':
      segs = parsePath(l.d)
      at = translate(fin(l.x, 0), fin(l.y, 0))
      break
    case 'text': {
      // both kinds of outline are in the box's own coordinates
      const b = boxOf(l)
      segs = parsePath(storedGlyphs(fonts, l, undefined, textRuns(l)) ?? textOutlines(l, fonts))
      at = translate(b.x, b.y)
      break
    }
    default:
      throw new OpError(`${shortName(l.name)} can't be combined: only rectangles, ellipses, paths and text can.`)
  }
  const m = mul(outerMatrix(board, l), mul(ownMatrix(l), at))
  return pathToString(withoutArcs(transformPath(segs, m)))
}
