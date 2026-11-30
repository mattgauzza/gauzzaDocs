import { shortName } from '../ops/designLayers'
import { OpError } from '../ops/types'
import { pathBrushOutline } from './brush'
import type { FontSource } from './fonts'
import { boxOf, fin } from './geometry'
import { IDENTITY, type Matrix, type Seg, mul, parsePath, pathToString, transformPath, translate, withoutArcs } from './path'
import { ownMatrix, storedGlyphs } from './render'
import { shapeSegs } from './shapes'
import { num, textOutlines, textRuns } from './text'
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
  getPathData(matrix: null, precision: number): string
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
export async function booleanPaths(
  op: BooleanOp, shapes: string[], opts: { minArea?: number; precision?: number } = {}
): Promise<string> {
  const scope = await paperScope()
  scope.activate()
  const paths = shapes.map(d => new scope.CompoundPath({ pathData: d, insert: false }))
  if (!paths.length) return ''
  const method = op === 'union' ? 'unite' : op
  let acc = paths[0]
  for (const p of paths.slice(1)) acc = acc[method](p, { insert: false })
  const area = Math.abs(acc.area)
  if (acc.isEmpty() || area === 0 || area < (opts.minArea ?? NOTHING)) return ''
  const precision = opts.precision
  return precision === undefined
    ? pathToString(parsePath(acc.pathData))
    : pathToString(parsePath(acc.getPathData(null, precision)), v => num(v, precision))
}

// ---------- a layer's outline ----------

// a layer's own rotation and scale about its box center (render.ts, which draws it)
export { ownMatrix }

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

/**
 * A layer's filled area as absolute artboard path data, with its own and its groups' rotation and scale baked in:
 * a rect (each corner rounded by its own radius), an ellipse, a path (its brush outline when brushed), or text (its
 * glyph outlines or those stored for a missing font). Anything else can't be combined.
 */
export function outlineOf(design: Design, board: Artboard, l: Layer, fonts: FontSource): string {
  return booleanOutlineOf(design, board, l, fonts).d
}

/** The geometry and whether that geometry represents the brush, which determines the result's paint. */
export function booleanOutlineOf(design: Design, board: Artboard, l: Layer, fonts: FontSource): { d: string; brushed: boolean } {
  let segs: Seg[]
  let at: Matrix = IDENTITY
  let brushed = false
  switch (l.type) {
    case 'rect':
    case 'ellipse':
      segs = shapeSegs(l) ?? []
      break
    case 'path': {
      const brush = pathBrushOutline(design, l)
      brushed = brush !== undefined
      if (brush === undefined) {
        segs = shapeSegs(l) ?? []
      } else {
        segs = parsePath(brush)
        at = translate(fin(l.x, 0), fin(l.y, 0))
      }
      break
    }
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
  return { d: pathToString(withoutArcs(transformPath(segs, m))), brushed }
}
