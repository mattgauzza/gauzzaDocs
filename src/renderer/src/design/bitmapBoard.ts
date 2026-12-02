import type { Box } from '../../../shared/design/geometry'
import type { BoardParts, LayerPart } from '../../../shared/design/render'
import { increasingRun } from './boardPatch'
import { layerRun } from './cull'

// A large artboard is shown as bitmap tiles drawn from its parts (BitmapTiles), so the browser never rasters its
// thousands of filtered layers itself: a tile is drawn once, in software, in a hidden window, and an edit draws again
// only the pixels its changed layers cover. Pure: tile and pixel bookkeeping, which areas an edit changes, and what an
// area's picture draws.

/** A tile's side, in device pixels. */
export const TILE = 512

/** A rectangle of whole device pixels at some scale (device pixels per artboard unit), from the artboard's corner. */
export interface Px { x: number; y: number; w: number; h: number }

/** The artboard's size in whole device pixels at `scale` (a pixel it partly covers counts). */
const boardPixels = (scale: number, board: { width: number; height: number }) => ({
  w: Math.max(0, Math.ceil(board.width * scale - 1e-6)), h: Math.max(0, Math.ceil(board.height * scale - 1e-6))
})

/** The tiles (column, row) of TILE device pixels at `scale` that `area` (artboard units) touches on the artboard. */
export function tilesOver(area: Box, scale: number, board: { width: number; height: number }): [number, number][] {
  const { w, h } = boardPixels(scale, board)
  const x0 = area.x * scale
  const y0 = area.y * scale
  const x1 = (area.x + area.w) * scale
  const y1 = (area.y + area.h) * scale
  if (x1 < 0 || y1 < 0 || x0 >= w || y0 >= h) return []
  const span = (lo: number, hi: number, end: number): [number, number] =>
    [Math.floor(Math.max(0, lo) / TILE), Math.min(Math.floor(hi / TILE), Math.ceil(end / TILE) - 1)]
  const [i0, i1] = span(x0, x1, w)
  const [j0, j1] = span(y0, y1, h)
  const out: [number, number][] = []
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out.push([i, j])
  return out
}

/** A tile's pixels at `scale`: TILE square, cut where the artboard's pixels end. */
export function tilePixels(i: number, j: number, scale: number, board: { width: number; height: number }): Px {
  const { w, h } = boardPixels(scale, board)
  const x = i * TILE
  const y = j * TILE
  return { x, y, w: Math.max(0, Math.min(TILE, w - x)), h: Math.max(0, Math.min(TILE, h - y)) }
}

/** The tile pixels `area` covers (whole ones, a pixel wider each way for antialiased edges) inside `tile`; null for none. */
export function pixelsOver(area: Box, scale: number, tile: Px): Px | null {
  const x0 = Math.max(tile.x, Math.floor(area.x * scale - 1))
  const y0 = Math.max(tile.y, Math.floor(area.y * scale - 1))
  const x1 = Math.min(tile.x + tile.w, Math.ceil((area.x + area.w) * scale + 1))
  const y1 = Math.min(tile.y + tile.h, Math.ceil((area.y + area.h) * scale + 1))
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
}

/** The smallest pixel rectangle holding both. */
export const unionPx = (a: Px, b: Px): Px => {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

/** A filter on a group's own element: what it draws spreads past its layers' boxes (a blur, a shadow). */
const FILTERED = /\sfilter="/

/** layerRun of each group part, kept: a part never changes, and finding its layers reads all of its markup. */
const RUNS = new WeakMap<LayerPart, ReturnType<typeof layerRun>>()
function runOf(p: LayerPart): ReturnType<typeof layerRun> {
  let r = RUNS.get(p)
  if (r === undefined) RUNS.set(p, (r = layerRun(p)))
  return r
}

/**
 * Where an edit changes the drawing, from the parts drawn before and now: the old and new boxes of each layer that
 * changed, went, came or moved in the stack (those that keep their order are the longest run, as BoardSvg's patch
 * finds it); inside a group whose own drawing is the same, only its changed layers'. A group that filters its layers is
 * dirty where it draws. null when a changed layer's box isn't known (everything is then dirty).
 */
export function dirtyAreas(prev: LayerPart[], next: LayerPart[]): Box[] | null {
  const out: Box[] = []
  const add = (p: LayerPart): boolean => {
    if (!p.box) return false
    out.push(p.box)
    return true
  }
  /** One layer drawn before and now (same key, kept in order). */
  const same = (was: LayerPart, now: LayerPart): boolean => {
    if (was === now) return true
    if (was.children?.length && now.children?.length) {
      const ra = runOf(was)
      const rb = runOf(now)
      if (ra && rb && ra.first === rb.first) {
        const head = was.html.slice(0, ra.starts[0])
        if (!FILTERED.test(head) && head === now.html.slice(0, rb.starts[0]) && was.html.slice(ra.tail) === now.html.slice(rb.tail)) {
          return diff(was.children.slice(ra.first), now.children.slice(rb.first))
        }
      }
    } else if (was.html === now.html) return true
    return add(was) && add(now)
  }
  const diff = (a: LayerPart[], b: LayerPart[]): boolean => {
    // the common case: the same layers in the same places
    if (a.length === b.length && a.every((p, i) => p.key === b[i].key)) return a.every((p, i) => same(p, b[i]))
    const at = new Map<string, number>()
    a.forEach((p, i) => at.set(p.key, i))
    const from = b.map(p => at.get(p.key) ?? -1)
    const staying = new Set<number>()
    for (const i of increasingRun(from)) staying.add(i)
    const kept = new Set<number>()
    for (const i of staying) kept.add(from[i])
    for (let i = 0; i < a.length; i++) if (!kept.has(i) && !add(a[i])) return false
    for (let i = 0; i < b.length; i++) if (!(staying.has(i) ? same(a[from[i]], b[i]) : add(b[i]))) return false
    return true
  }
  return diff(prev, next) ? out : null
}

const touches = (b: Box, a: Box): boolean => !(b.x > a.x + a.w || b.x + b.w < a.x || b.y > a.y + a.h || b.y + b.h < a.y)

/**
 * The markup of the layers that draw in any of `areas`, each whole, in drawing order (a group straddling an area's edge
 * keeps only its layers that do; one whose layers can't be found in its markup, or that filters them, stays whole).
 * Unknown boxes stay.
 */
export function layersIn(parts: LayerPart[], areas: Box | Box[]): string {
  const list = Array.isArray(areas) ? areas : [areas]
  const keep = (p: LayerPart): string => {
    if (!p.box) return p.html
    if (!list.some(a => touches(p.box!, a))) return ''
    if (!p.children?.length) return p.html
    const run = runOf(p)
    // a group that filters its layers (a shadow, a blur) draws them past their own boxes: it stays whole
    if (!run || FILTERED.test(p.html.slice(0, run.starts[0]))) return p.html
    let html = p.html.slice(0, run.starts[0])
    for (let i = 0; i < run.starts.length; i++) {
      html += keep(p.children[run.first + i])
      html += p.html.slice(run.ends[i], run.starts[i + 1] ?? run.tail)
    }
    return html + p.html.slice(run.tail)
  }
  let out = ''
  for (const p of parts) out += keep(p)
  return out
}

/**
 * A picture of the pixels `px` at `scale` (device pixels per artboard unit): the artboard's own definitions, its
 * background (unless `background` is false: a see-through sheet), then `body`, on its own and standalone.
 */
export function areaSvg(board: BoardParts, body: string, px: Px, scale: number, background = true): string {
  const at = board.open.indexOf('>') + 1
  const defs = board.open.slice(at)
  // the drawing's other namespaces (inkscape:label on layers), or its markup isn't well-formed XML
  const more = (board.open.slice(0, at).match(/\sxmlns:(?!xlink=)[\w-]+="[^"]*"/g) ?? []).join('')
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${more} width="${px.w}" height="${px.h}" ` +
    `viewBox="${px.x / scale} ${px.y / scale} ${px.w / scale} ${px.h / scale}" preserveAspectRatio="none">` +
    defs + (background ? board.background : '') + body + board.close
  )
}

/**
 * Two RGBA bitmaps of one size compared: how many pixels differ by more than `tolerance` on some channel, and the
 * largest difference on any channel.
 */
export function comparePixels(a: Uint8ClampedArray | Uint8Array, b: Uint8ClampedArray | Uint8Array, tolerance: number): { differing: number; worst: number } {
  let differing = 0
  let worst = 0
  for (let i = 0; i < a.length; i += 4) {
    let d = 0
    for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(a[i + k] - b[i + k]))
    if (d > tolerance) differing++
    if (d > worst) worst = d
  }
  return { differing, worst }
}
