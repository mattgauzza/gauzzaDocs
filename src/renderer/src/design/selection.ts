import { type Box, type Point, boundsOf, boxOf, connectorPath, fin, layerIndex } from '../../../shared/design/geometry'
import type { FontSource } from '../../../shared/design/fonts'
import { onPathOf, pathInk } from '../../../shared/design/text'
import type { Artboard, Design, Layer } from '../../../shared/design/types'
import { onPath } from './pathHit'

// The design canvas's hit testing and handle math, in artboard coordinates. Pure (no DOM), so it's tested on its own.
// Layers are stored in artboard coordinates and drawn through their own rotation and scale about their box center,
// inside every group's (render.ts transformOf); a connector has no transform of its own. Everything here follows that.

/** An SVG matrix [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Matrix = [number, number, number, number, number, number]
export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
export const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
/** Which way each handle points from the box center: -1 west or north, 1 east or south. */
const DIR: Record<Handle, [number, number]> = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] }

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0]

/** m after n: apply(multiply(m, n), p) === apply(m, apply(n, p)). */
export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
  ]
}

/** The inverse, or null when the matrix squashes everything flat (a scale of 0). */
export function invert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2]
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det]
}

export const apply = (m: Matrix, p: Point): Point => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]]

/** A layer's own rotation and scale about its box center, as the renderer draws it. */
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

/** One layer as the canvas sees it: where it sits and whether a click can reach it. */
export interface Placed {
  layer: Layer
  /** The groups holding it, outermost first. */
  ancestors: Layer[]
  /** Its groups' transforms: from the space its x and y are in (its parent's) to the artboard. */
  outer: Matrix
  /** outer, then its own rotation and scale: from its box to the artboard. */
  matrix: Matrix
  /** Its box (a connector's is where its route runs). */
  box: Box
  /** Hidden or locked, itself or through a group. */
  hidden: boolean
  locked: boolean
}

/** The Select tool's action on pointer press. */
export function pressAction(hit: Pick<Placed, 'locked'> | null, mods: { ctrl: boolean; shift: boolean }): 'marquee' | 'move' | 'toggle' {
  if (!hit || hit.locked || (mods.ctrl && mods.shift)) return 'marquee'
  return mods.ctrl || mods.shift ? 'toggle' : 'move'
}

/** A connector's route in its parent's space, or none when an end is missing (connectorPath never reads the design). */
const routeOf = (l: Layer, board: Artboard, index: Map<string, Layer>): Point[] =>
  connectorPath(null as unknown as Design, board, l, index)

/**
 * Every layer in `layers` and their groups, depth first in drawing order (back to front). With the artboard, a
 * connector's box is where its route runs.
 */
export function placeAll(layers: Layer[], board?: Artboard): Placed[] {
  const out: Placed[] = []
  const index = board ? layerIndex(board.layers) : null
  const go = (list: Layer[], outer: Matrix, ancestors: Layer[], hidden: boolean, locked: boolean): void => {
    for (const layer of list) {
      const matrix = multiply(outer, ownMatrix(layer))
      let box = boxOf(layer)
      if (layer.type === 'connector' && board && index) {
        const pts = routeOf(layer, board, index)
        if (pts.length) box = boundsOf(pts)
      }
      const h = hidden || !layer.visible
      const k = locked || !!layer.locked
      out.push({ layer, ancestors, outer, matrix, box, hidden: h, locked: k })
      if (layer.type === 'group' && Array.isArray(layer.children)) go(layer.children, matrix, [...ancestors, layer], h, k)
    }
  }
  go(layers, IDENTITY, [], false, false)
  return out
}

const placedOnBoard = new WeakMap<Artboard, { byId: Map<string, Placed>; order: Map<string, number> }>()

function placedBoard(board: Artboard): { byId: Map<string, Placed>; order: Map<string, number> } {
  let m = placedOnBoard.get(board)
  if (!m) {
    const all = placeAll(board.layers, board)
    m = { byId: new Map(all.map(x => [x.layer.id, x])), order: new Map(all.map((x, i) => [x.layer.id, i])) }
    placedOnBoard.set(board, m)
  }
  return m
}

/**
 * An artboard's placed layers by id (placeAll), worked out once per artboard object: an edit that leaves an artboard
 * alone keeps it, so this is redone only for the artboards it changed, and only when something asks.
 */
export const placedOn = (board: Artboard): Map<string, Placed> => placedBoard(board).byId

/** Layers placed by placeTouched, per artboard object. */
const placedSome = new WeakMap<Artboard, Map<string, Placed>>()
/** How many layers placeTouched placed (for the tests: an edit should cost what it changed). */
export const touchedStats = { placed: 0 }

/**
 * Some layers of `board` (those an edit touched) placed just as placeAll places them, looked for only where the
 * artboard differs from `was`, the artboard before the edit: an edit leaves what it didn't change the very same
 * objects, so a layer it added, changed or moved lies in a list it made anew, among the layers that aren't the same
 * objects at that list's start and end. A flash of 20 strokes added to a group of 10,000 places those 20 (placedOne
 * gives them; one not found there, or a connector, whose box reads other layers, is placed with the whole artboard).
 */
export function placeTouched(board: Artboard, was: Artboard, ids: readonly string[]): Map<string, Placed> {
  const want = new Set(ids)
  const found = new Map<string, Placed>()
  const visit = (list: Layer[], old: Layer[], outer: Matrix, ancestors: Layer[], hidden: boolean, locked: boolean): void => {
    const n = list.length
    const m = old.length
    const most = Math.min(n, m)
    let lo = 0
    while (lo < most && list[lo] === old[lo]) lo++
    let hi = 0
    while (hi < most - lo && list[n - 1 - hi] === old[m - 1 - hi]) hi++
    let olds: Map<string, Layer> | null = null
    for (let i = lo; i < n - hi; i++) {
      const layer = list[i]
      touchedStats.placed++
      const matrix = multiply(outer, ownMatrix(layer))
      const h = hidden || !layer.visible
      const k = locked || !!layer.locked
      if (want.has(layer.id) && layer.type !== 'connector') found.set(layer.id, { layer, ancestors, outer, matrix, box: boxOf(layer), hidden: h, locked: k })
      if (layer.type === 'group' && Array.isArray(layer.children)) {
        if (!olds) {
          olds = new Map()
          for (let j = lo; j < m - hi; j++) if (old[j] && typeof old[j] === 'object') olds.set(old[j].id, old[j])
        }
        const before = olds.get(layer.id)
        const kids = before?.type === 'group' && Array.isArray(before.children) ? before.children : []
        visit(layer.children, kids, matrix, [...ancestors, layer], h, k)
      }
    }
  }
  if (Array.isArray(board.layers) && Array.isArray(was.layers)) visit(board.layers, was.layers, IDENTITY, [], false, false)
  if (found.size) {
    const kept = placedSome.get(board)
    if (kept) for (const [id, p] of found) kept.set(id, p)
    else placedSome.set(board, new Map(found))
  }
  return found
}

/** One layer of an artboard placed (placedOn), from what placeTouched placed of it when it did. */
export const placedOne = (board: Artboard, id: string): Placed | undefined => placedSome.get(board)?.get(id) ?? placedOn(board).get(id)

/**
 * One layer of an artboard placed just as placeAll places it, found through the groups that held it in another version
 * of the artboard (`was`, its placing there), without placing the rest: a drag's preview is a new artboard every
 * frame, and the canvas asks it for a few layers. The whole artboard is placed (placedOn) when the groups aren't where
 * `was` says, and for a connector (its box is its route, which reads other layers).
 */
export function placedVia(board: Artboard, id: string, was: Placed | undefined): Placed | undefined {
  if (!was || was.layer.type === 'connector') return placedOn(board).get(id)
  let list = board.layers
  let outer = IDENTITY
  let hidden = false
  let locked = false
  const ancestors: Layer[] = []
  for (const g of was.ancestors) {
    const l = list.find(x => x.id === g.id)
    if (!l || l.type !== 'group' || !Array.isArray(l.children)) return placedOn(board).get(id)
    outer = multiply(outer, ownMatrix(l))
    hidden ||= !l.visible
    locked ||= !!l.locked
    ancestors.push(l)
    list = l.children
  }
  const layer = list.find(x => x.id === id)
  if (!layer || layer.type === 'connector') return placedOn(board).get(id)
  return {
    layer, ancestors, outer, matrix: multiply(outer, ownMatrix(layer)), box: boxOf(layer), hidden: hidden || !layer.visible, locked: locked || !!layer.locked
  }
}

/** Some layers of an artboard, by id, in drawing order (as walk finds them); ids it doesn't hold are left out. */
export function layersOn(board: Artboard, ids: readonly string[]): Layer[] {
  // nothing asked for: the artboard isn't placed (an edit to a large one would place every layer on each render)
  if (!ids.length) return []
  const { byId, order } = placedBoard(board)
  return [...new Set(ids)].filter(id => byId.has(id)).sort((a, b) => order.get(a)! - order.get(b)!).map(id => byId.get(id)!.layer)
}

/** The four corners of a placed layer on the artboard: nw, ne, se, sw. */
export function corners(p: Placed): Point[] {
  const { x, y, w, h } = p.box
  return [apply(p.matrix, [x, y]), apply(p.matrix, [x + w, y]), apply(p.matrix, [x + w, y + h]), apply(p.matrix, [x, y + h])]
}

/** Where each of the eight handles sits on the artboard. */
export function handlePoints(p: Placed): Record<Handle, Point> {
  const { x, y, w, h } = p.box
  const out = {} as Record<Handle, Point>
  for (const k of HANDLES) out[k] = apply(p.matrix, [x + ((DIR[k][0] + 1) * w) / 2, y + ((DIR[k][1] + 1) * h) / 2])
  return out
}

/** Whether an artboard point falls inside a placed layer's box, as drawn. */
export function inside(p: Placed, pt: Point): boolean {
  const inv = invert(p.matrix)
  if (!inv) return false
  const [x, y] = apply(inv, pt)
  return x >= p.box.x && x <= p.box.x + p.box.w && y >= p.box.y && y <= p.box.y + p.box.h
}

/** The resize cursor for a handle, turned with the layer. */
export function handleCursor(p: Placed, k: Handle): string {
  const { x, y, w, h } = p.box
  const c = apply(p.matrix, [x + w / 2, y + h / 2])
  const at = handlePoints(p)[k]
  const deg = (((Math.atan2(at[1] - c[1], at[0] - c[0]) * 180) / Math.PI) % 180 + 180) % 180
  return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round(deg / 45) % 4]
}

/** How far the pointer moved from `from` to `to` (artboard points), in the space a layer's x and y are in. */
export function deltaIn(outer: Matrix, from: Point, to: Point): Point {
  const inv = invert(outer)
  if (!inv) return [0, 0]
  const a = apply(inv, from)
  const b = apply(inv, to)
  return [b[0] - a[0], b[1] - a[1]]
}

const distToSegment = (p: Point, a: Point, b: Point): number => {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy))
}

/** Whether a point is inside a convex polygon (its corners in either turning order; on an edge counts). */
function inConvex(pt: Point, poly: Point[]): boolean {
  let sign = 0
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i]
    const [bx, by] = poly[(i + 1) % poly.length]
    const c = (bx - ax) * (pt[1] - ay) - (by - ay) * (pt[0] - ax)
    if (c === 0) continue
    if (sign === 0) sign = Math.sign(c)
    else if (Math.sign(c) !== sign) return false
  }
  return true
}

/**
 * Whether a layer that draws itself (not a group) covers `pt`: on its fill or stroke for a path, within `tol` of the
 * stroke for lines and connectors, else inside its box (which gets no extra reach, so a click just outside a shape never
 * picks it). A `mask` counts as filled whatever its paint.
 */
function covers(l: Layer, m: Matrix, pt: Point, tol: number, board: Artboard, index: Map<string, Layer>, fonts?: FontSource, mask = false): boolean {
  if (l.type === 'connector' || l.type === 'line') {
    const reach = tol + fin(l.strokeWidth, l.type === 'connector' ? 2 : 1) / 2
    const pts: Point[] =
      l.type === 'line' ? [[fin(l.x, 0), fin(l.y, 0)], [fin(l.x, 0) + fin(l.width, 0), fin(l.y, 0) + fin(l.height, 0)]] : routeOf(l, board, index)
    const on = pts.map(p => apply(m, p))
    return on.slice(1).some((p, i) => distToSegment(pt, on[i], p) <= reach)
  }
  const inv = invert(m)
  if (!inv) return false
  const [x, y] = apply(inv, pt)
  const b = boxOf(l)
  if (l.type === 'path') {
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
    const stroked = !!l.stroke && fin(l.strokeWidth, 1) > 0
    // a path with neither paint still draws nothing to aim at but its line
    const reach = mask ? 0 : stroked || !l.fill ? fin(l.strokeWidth, 1) / 2 + tol / scale : 0
    return onPath(l.d, [x - b.x, y - b.y], mask || !!l.fill, reach)
  }
  if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return true
  // text along a path also catches on its glyphs, which stand off its path's box (a flat path's is 0 px tall: R28)
  return !!fonts && l.type === 'text' && !!onPathOf(l) && pathInk(l, fonts).some(q => inConvex([x, y], q))
}

/**
 * The topmost visible layer that draws under `pt`, with the groups holding it (outermost first, the layer
 * last). A clipping group's mask isn't drawn, and what the group holds only shows inside it.
 */
function chainAt(board: Artboard, pt: Point, tol: number, fonts?: FontSource, includeLocked = false): Layer[] | null {
  const index = layerIndex(board.layers)
  const go = (list: Layer[], outer: Matrix): Layer[] | null => {
    for (let i = list.length - 1; i >= 0; i--) {
      const l = list[i]
      if (!l || !l.visible || (l.locked && !includeLocked)) continue
      const m = multiply(outer, ownMatrix(l))
      if (l.type === 'group') {
        let kids = Array.isArray(l.children) ? l.children : []
        const mask = kids[0]
        if (l.clip && kids.length > 1 && mask.visible) {
          if (!covers(mask, multiply(m, ownMatrix(mask)), pt, 0, board, index, undefined, true)) continue
          kids = kids.slice(1)
        }
        const below = go(kids, m)
        if (below) return [l, ...below]
      } else if (covers(l, m, pt, tol, board, index, fonts)) return [l]
    }
    return null
  }
  return go(board.layers, IDENTITY)
}

type HitOptions = { scope?: string | null; tolerance?: number; fonts?: FontSource; includeLocked?: boolean; preferred?: string[] }

/**
 * What a click at `pt` selects: the topmost visible, unlocked layer drawn there, as the layer directly inside `scope`
 * (a group entered with a double-click) that holds it, or as its top-level layer when it isn't inside `scope`.
 * `tolerance` (artboard pixels) widens what counts as on a line or connector, so thin ones can be clicked. With
 * `fonts`, text along a path also catches on its glyphs.
 */
export function hitTest(board: Artboard, pt: Point, opts: HitOptions = {}): Layer | null {
  return hitTarget(board, pt, opts)?.layer ?? null
}

/** The layer picked at the selection scope and the lock state of the artwork under the pointer. */
export function hitTarget(board: Artboard, pt: Point, opts: HitOptions = {}): { layer: Layer; locked: boolean } | null {
  const chain = chainAt(board, pt, Math.max(0, opts.tolerance ?? 0), opts.fonts, opts.includeLocked)
  if (!chain) return null
  const preferred = chain.findLast(layer => opts.preferred?.includes(layer.id))
  const i = opts.scope ? chain.findIndex(l => l.id === opts.scope) : -1
  const layer = preferred ?? (i >= 0 && i < chain.length - 1 ? chain[i + 1] : chain[0])
  return { layer, locked: chain.some(l => l.locked) }
}

/**
 * What a double-click at `pt` opens: the artwork itself, however many groups hold it (imported and agent-made art is
 * often a path inside four of them), and the group directly around it.
 */
export function leafAt(board: Artboard, pt: Point, opts: Pick<HitOptions, 'tolerance' | 'fonts'> = {}): { layer: Layer; parent: string | null } | null {
  const chain = chainAt(board, pt, Math.max(0, opts.tolerance ?? 0), opts.fonts)
  const layer = chain?.at(-1)
  return layer ? { layer, parent: chain!.at(-2)?.id ?? null } : null
}

/** Whether a convex polygon and an upright box overlap (separating axes; touching counts). */
function overlaps(poly: Point[], r: Box): boolean {
  const box: Point[] = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]
  const axes: Point[] = [[1, 0], [0, 1], ...poly.map((p, i): Point => {
    const q = poly[(i + 1) % poly.length]
    return [q[1] - p[1], p[0] - q[0]]
  })]
  for (const [ax, ay] of axes) {
    if (!ax && !ay) continue
    const span = (pts: Point[]) => {
      const v = pts.map(p => p[0] * ax + p[1] * ay)
      return [Math.min(...v), Math.max(...v)]
    }
    const [a0, a1] = span(poly)
    const [b0, b1] = span(box)
    if (a1 < b0 || b1 < a0) return false
  }
  return true
}

/**
 * The layers a marquee (an upright box on the artboard) selects: those directly inside `scope` (or at the top level)
 * whose boxes it touches, as they're drawn (turned and scaled). Hidden and locked layers are left out.
 */
export function marquee(board: Artboard, rect: Box, scope?: string | null): Layer[] {
  return selectableInScope(board, scope ?? null)
    .filter(p => overlaps(corners(p), rect))
    .map(p => p.layer)
}

/** The visible, unlocked layers immediately inside the current artboard or group. */
export function selectableInScope(board: Artboard, scope: string | null): Placed[] {
  return placeAll(board.layers, board)
    .filter(p => (p.ancestors.at(-1)?.id ?? null) === scope && !p.hidden && !p.locked)
}

/** Paints match by their stored values, including the name of any style reference. */
export function sameStyle(board: Artboard, like: Layer, key: 'fill' | 'stroke', scope: string | null): string[] {
  if (!like[key]) return []
  const paint = JSON.stringify(like[key])
  return selectableInScope(board, scope).filter(p => JSON.stringify(p.layer[key]) === paint).map(p => p.layer.id)
}

/** The artboard and the group path to the current scope. */
export function crumbs(board: Artboard, scope: string | null): { id: string | null; name: string }[] {
  const root = { id: null, name: board.name }
  if (scope === null) return [root]
  const p = placedOn(board).get(scope)
  const found = p?.layer.type === 'group' ? p : undefined
  return found ? [root, ...[...found.ancestors, found.layer].map(({ id, name }) => ({ id, name }))] : [root]
}

/** Rounded to a millionth of a pixel, so the arithmetic leaves no 1e-14 behind. */
const r6 = (v: number): number => Math.round(v * 1e6) / 1e6

/**
 * A layer's new box when its handle is dragged from `from` to `to` (points in the space its x and y are in: see
 * deltaIn and Placed.outer). The handle opposite stays where it is on the artboard, whatever the layer's rotation and
 * scale. `keepRatio` (Shift) keeps the shape: a corner scales along its diagonal, a side grows the other side about its
 * middle. Sides the drag changes never go below 1 px.
 */
export function resizeBox(l: Layer, k: Handle, from: Point, to: Point, keepRatio: boolean): Box {
  const b = boxOf(l)
  const [hx, hy] = DIR[k]
  const r = l.type === 'connector' ? 0 : (fin(l.rotation, 0) * Math.PI) / 180
  const nz = (v: number) => (Math.abs(v) < 1e-9 ? 1 : v)
  const sx = l.type === 'connector' ? 1 : nz(fin(l.scaleX, 1))
  const sy = l.type === 'connector' ? 1 : nz(fin(l.scaleY, 1))
  const [cos, sin] = [Math.cos(r), Math.sin(r)]
  // the drag along the layer's own axes, before its rotation and scale
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const ux = (dx * cos + dy * sin) / sx
  const uy = (-dx * sin + dy * cos) / sy
  let w = b.w + hx * ux
  let h = b.h + hy * uy
  if (keepRatio && b.w > 0 && b.h > 0) {
    let f = hx && hy ? 1 + (hx * ux * b.w + hy * uy * b.h) / (b.w * b.w + b.h * b.h) : hx ? w / b.w : h / b.h
    f = Math.max(f, 1 / b.w, 1 / b.h)
    ;[w, h] = [b.w * f, b.h * f]
  } else {
    if (hx) w = Math.max(1, w)
    if (hy) h = Math.max(1, h)
  }
  // the opposite handle (or the middle, across a side handle) stays put on the artboard
  const turn = (vx: number, vy: number): Point => [cos * sx * vx - sin * sy * vy, sin * sx * vx + cos * sy * vy]
  const c: Point = [b.x + b.w / 2, b.y + b.h / 2]
  const a = turn((-hx * b.w) / 2, (-hy * b.h) / 2)
  const n = turn((hx * w) / 2, (hy * h) / 2)
  const cx = c[0] + a[0] + n[0]
  const cy = c[1] + a[1] + n[1]
  return { x: r6(cx - w / 2), y: r6(cy - h / 2), w: r6(w), h: r6(h) }
}

const r2 = (v: number): number => Math.round(v * 100) / 100

/** How far the rotate handle floats past the top edge, in screen pixels. */
export const ROTATE_REACH = 24

/** A placed layer's center on the artboard and the unit vector from it to the middle of its top edge, as drawn. */
function topOf(p: Placed): { c: Point; up: Point } {
  const { x, y, w, h } = p.box
  const c = apply(p.matrix, [x + w / 2, y + h / 2])
  const t = apply(p.matrix, [x + w / 2, y])
  const len = Math.hypot(t[0] - c[0], t[1] - c[1])
  return { c, up: len > 1e-9 ? [(t[0] - c[0]) / len, (t[1] - c[1]) / len] : [0, -1] }
}

/** Where the rotate handle sits on the artboard: `ROTATE_REACH` screen pixels past the middle of the top edge. */
export function rotateHandle(p: Placed, zoom: number): Point {
  const { x, y, w } = p.box
  const t = apply(p.matrix, [x + w / 2, y])
  const { up } = topOf(p)
  const d = ROTATE_REACH / (zoom > 0 ? zoom : 1)
  return [t[0] + up[0] * d, t[1] + up[1] * d]
}

/**
 * A layer's new `rotation` (degrees, in (-180, 180], to a hundredth) when the pointer moves from `from` to `to` (artboard
 * points) around its drawn center. Its groups' turn is netted out, since `rotation` is only its own. `snap` (Shift)
 * rounds to 15 degrees.
 */
export function rotationFor(p: Placed, from: Point, to: Point, snap: boolean): number {
  const { c } = topOf(p)
  const ang = (q: Point) => (Math.atan2(q[1] - c[1], q[0] - c[0]) * 180) / Math.PI
  const own = p.layer.type === 'connector' ? 0 : fin(p.layer.rotation, 0)
  // a mirroring group (negative determinant) turns the layer the other way from the pointer. A group scaled unevenly
  // doesn't keep angles, so there the sweep is only approximate.
  const o = p.outer
  const flip = o[0] * o[3] - o[1] * o[2] < 0 ? -1 : 1
  let deg = own + flip * (ang(to) - ang(from))
  if (snap) deg = Math.round(deg / 15) * 15
  return normalizeRotation(deg)
}

/** Degrees wrapped into (-180, 180], rounded to a hundredth. */
export function normalizeRotation(deg: number): number {
  const out = Math.round((deg - 360 * Math.ceil((deg - 180) / 360)) * 100) / 100
  return out === -180 ? 180 : out + 0
}

/**
 * The `set` props that resize a layer to `b` (from resizeBox): rounded to a hundredth of a pixel, and only what changed,
 * so the undo step names it ("set width on Logo"). Point text is sized by its lines, so `set` would fit it straight back:
 * it becomes box text at the new size instead (as in Figma), its text wrapping in the dragged width and its height
 * fitting the wrapped lines, unless the drag set the height too.
 */
export function resizeProps(l: Layer, b: Box): Record<string, number | string> {
  const props: Record<string, number> = {}
  const changed = (now: number, was: unknown) => Math.abs(now - fin(was, 0)) >= 0.005
  if (changed(b.x, l.x)) props.x = r2(b.x)
  if (changed(b.y, l.y)) props.y = r2(b.y)
  if (changed(b.w, l.width)) props.width = r2(b.w)
  if (changed(b.h, l.height)) props.height = r2(b.h)
  // (text along a path stays point text: its path scales with the box, R28)
  if (l.type === 'text' && l.mode === 'point' && !l.onPath && (props.width !== undefined || props.height !== undefined)) {
    // the mode first: the op fits text after writing every prop, and box text keeps the width it's given
    return { mode: 'box', ...props, width: r2(b.w) }
  }
  return props
}
