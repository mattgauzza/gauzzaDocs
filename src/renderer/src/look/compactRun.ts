import {
  type CompactScope, INVISIBLE, type PixelRect, boardFingerprint, compactEntries, largestChange, layerCount, pixelRect, safeSubset,
  scanHidden
} from '../../../shared/design/compact'
import type { FontSource } from '../../../shared/design/fonts'
import { walk } from '../../../shared/design/model'
import { designToSvg, rasterBox } from '../../../shared/design/render'
import type { Artboard, Design, DesignFile, Layer } from '../../../shared/design/types'
import { applyDesignOp } from '../../../shared/ops/design'
import { layerOn } from '../../../shared/ops/designLayers'
import { rasterize } from '../design/raster'

// Compact in the hidden look window: each layer's ink drawn with the shared renderer at the editor's 2x scale, the scan
// for layers nothing shows of, and the check that the whole artboard draws the same to the eye (no pixel changes by
// more than INVISIBLE levels) at 2x in raster mode (what the editor shows), in export mode (what SVG, PNG and PDF
// exports draw), and at the moments of its animation when the layers it would remove are timed (what video draws),
// before and after. It draws in software: the GPU's drawing of a large painting isn't a function of the drawing alone
// (the same file comes out with edge pixels a shade apart from one app run to the next), so it can't tell what changed.

export interface CompactRequest { artboard?: string; layer?: string; ids?: string[] }
export interface CompactFound {
  artboard: string
  /** the layers to remove, in paint order: hidden, and checked to change nothing anyone can see */
  ids: string[]
  /** how many the scan found hidden but the check kept, since removing them changed the drawing where it shows */
  kept: number
  /** the most any pixel changed, in levels of 255, and the moments of the animation checked besides the still drawing */
  change: number
  moments: number[]
  fingerprint: string
  memory: { before: number; after: number }
  layers: { before: number; after: number }
  /** how long the scan and the check took, and how many layers' ink the scan drew */
  timing: { scanSeconds: number; checkSeconds: number; inked: number }
}

/** The scale the scan and the check draw at: the editor's. */
const SCALE = 2
/** The most pixels the 2x drawing may have (8,000 x 8,000). */
const MAX_CHECK_PIXELS = 64_000_000
/** How many layers' ink one atlas draws at most, how wide it is, and how many pixels it may hold. */
const ATLAS_ITEMS = 48
const ATLAS_WIDTH = 4096
const ATLAS_PIXELS = 16_000_000
/** The most moments of an animation the check draws besides the still drawing. */
const MAX_MOMENTS = 6

/**
 * The moments of the animation to check when the layers Compact would remove are timed: when each starts, halfway into
 * its fade in, halfway out of its fade out, and the first moment; at most MAX_MOMENTS of them, spread over the list.
 * None when none of them is timed: then every moment draws them as the still drawing does.
 */
export function momentsFor(board: Artboard, layers: Layer[]): number[] {
  const timed = layers.filter(l => l.timing)
  if (!timed.length) return []
  const length = board.animation?.duration
  const all = new Set<number>([0])
  for (const l of timed) {
    const t = l.timing!
    const start = Math.max(0, t.start ?? 0)
    all.add(start)
    if (t.in) all.add(start + (t.inLength ?? 0.5) / 2)
    const end = t.end ?? length
    if (t.out && end !== undefined) all.add(Math.max(0, end - (t.outLength ?? 0.5) / 2))
  }
  const list = [...all].filter(s => Number.isFinite(s) && (length === undefined || s < length || s === 0)).sort((a, b) => a - b)
  if (list.length <= MAX_MOMENTS) return list
  return Array.from({ length: MAX_MOMENTS }, (_, i) => list[Math.round(i * (list.length - 1) / (MAX_MOMENTS - 1))])
}

/** An artboard by id, or by a name only one has; the first when none is named. */
function boardFor(design: Design, ref?: string): Artboard {
  if (ref === undefined || ref === '') {
    const first = design.artboards[0]
    if (!first) throw new Error('The design has no artboards.')
    return first
  }
  const byId = design.artboards.find(a => a.id === ref)
  if (byId) return byId
  const named = design.artboards.filter(a => a.name === ref)
  if (named.length === 1) return named[0]
  if (named.length > 1) throw new Error(`${named.length} artboards are named "${ref}".`)
  throw new Error(`No artboard "${ref}".`)
}

/** Straight-alpha RGBA of a drawing at its pixel size, drawn in software so the same drawing gives the same bytes. */
const pixels = (svg: string, width: number, height: number): Promise<Uint8Array> =>
  rasterize(svg, width, height, { x: 0, y: 0, width, height }, true)


export async function runCompact(file: DesignFile, fonts: FontSource, req: CompactRequest): Promise<CompactFound> {
  const design = file.design
  const board = boardFor(design, req.artboard)
  let scope: CompactScope | undefined
  if (req.layer !== undefined) scope = { layer: layerOn(board, req.layer).id }
  else if (req.ids?.length) scope = { ids: req.ids }
  const fingerprint = boardFingerprint(board)
  const started = performance.now()
  let scanned = started
  let inked = 0
  const timing = () => ({
    scanSeconds: Math.round((scanned - started) / 100) / 10, checkSeconds: Math.round((performance.now() - scanned) / 100) / 10, inked
  })
  const W = Math.round(board.width * SCALE)
  const H = Math.round(board.height * SCALE)
  if (W < 1 || H < 1) throw new Error('The artboard has no area to draw.')
  // the check holds the drawing twice over at 2x, in two modes: past this, it wouldn't fit in the window's memory
  if (W * H > MAX_CHECK_PIXELS) throw new Error(`${board.name} is too large for Compact to check at 2x. Try a smaller artboard.`)
  const full = (d: Design, mode: 'raster' | 'export', seconds?: number): string =>
    designToSvg(d, board.id, { fonts, assets: file.assets, mode, size: { width: W, height: H }, seconds })
  const rasterBefore = full(design, 'raster')
  const memoryOf = (b: Artboard, rasterSvg: string): number => (JSON.stringify(b).length + rasterSvg.length) * 2
  const layersBefore = layerCount(board)
  const nothing = (): CompactFound => ({
    artboard: board.id, ids: [], kept: 0, change: 0, moments: [], fingerprint,
    memory: { before: memoryOf(board, rasterBefore), after: memoryOf(board, rasterBefore) },
    layers: { before: layersBefore, after: layersBefore }, timing: timing()
  })

  // ---------- the scan ----------
  const entries = compactEntries(design, board.id, scope)
  if (!entries.some(e => e.candidate)) return nothing()
  const byId = new Map<string, Layer>()
  walk(board.layers, l => void byId.set(l.id, l))
  const rects = new Map<string, PixelRect>()
  for (const e of entries) {
    if (!e.candidate && !e.coverer) continue
    const layer = byId.get(e.id)
    if (layer) rects.set(e.id, pixelRect(rasterBox(design, board, layer, fonts), board.width, board.height, SCALE))
  }
  // Each layer's ink, drawn ATLAS_ITEMS at a time into one picture (one decode instead of one per layer): the layer
  // asked for and the ones the scan reaches next, top first, each in its own nested svg at its own spot
  const order = entries.filter(e => e.candidate || e.coverer).map(e => e.id).reverse()
  const place = new Map(order.map((id, i) => [id, i]))
  const cache = new Map<string, Uint8Array>()
  const svgOf = (id: string, r: PixelRect, k: number): string =>
    designToSvg(design, board.id, {
      fonts, assets: file.assets, mode: 'raster', only: id, idPrefix: `c${k}-`,
      viewBox: { x: r.x / SCALE, y: r.y / SCALE, w: r.w / SCALE, h: r.h / SCALE }, size: { width: r.w, height: r.h }
    })
  const fill = async (from: number): Promise<void> => {
    const items: { id: string; r: PixelRect; x: number; y: number; svg: string }[] = []
    let x = 0, y = 0, row = 0, width = 0
    for (let i = from; i < order.length && items.length < ATLAS_ITEMS; i++) {
      const id = order[i]
      const r = rects.get(id)
      if (!r || r.w <= 0 || r.h <= 0 || cache.has(id)) continue
      if (x && x + r.w > ATLAS_WIDTH) (x = 0), (y += row), (row = 0)
      if (items.length && (y + r.h) * Math.max(width, x + r.w) > ATLAS_PIXELS) break
      items.push({ id, r, x, y, svg: svgOf(id, r, items.length) })
      width = Math.max(width, x + r.w)
      x += r.w
      row = Math.max(row, r.h)
    }
    const height = y + row
    inked += items.length
    const drawn = items.filter(it => it.svg)
    const atlas = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
      `width="${width}" height="${height}">` + drawn.map(it => it.svg.replace('<svg ', `<svg x="${it.x}" y="${it.y}" `)).join('') + '</svg>'
    const rgba = drawn.length ? await pixels(atlas, width, height) : new Uint8Array(0)
    for (const it of items) {
      const alpha = new Uint8Array(it.r.w * it.r.h)
      if (it.svg) {
        for (let yy = 0; yy < it.r.h; yy++) {
          const src = ((it.y + yy) * width + it.x) * 4 + 3
          const at = yy * it.r.w
          for (let xx = 0; xx < it.r.w; xx++) alpha[at + xx] = rgba[src + xx * 4]
        }
      }
      cache.set(it.id, alpha)
    }
  }
  const ink = async (id: string): Promise<Uint8Array> => {
    if (!cache.has(id)) await fill(place.get(id) ?? 0)
    const alpha = cache.get(id)!
    cache.delete(id)
    return alpha
  }
  const hidden = await scanHidden(entries, rects, { w: W, h: H }, ink)
  scanned = performance.now()
  if (!hidden.length) return nothing()

  // ---------- the check ----------
  // what the editor shows (raster mode), what exports draw (export mode), and what video draws at each moment
  const moments = momentsFor(board, hidden.map(id => byId.get(id)!).filter(Boolean))
  const drawings = (d: Design, raster: string) => [
    () => pixels(raster, W, H), () => pixels(full(d, 'export'), W, H), ...moments.map(s => () => pixels(full(d, 'raster', s), W, H))
  ]
  const before: Uint8Array[] = []
  for (const draw of drawings(design, rasterBefore)) before.push(await draw())
  let change = 0
  const without = async (ids: string[]): Promise<Design> => {
    const r = await applyDesignOp(file, { op: 'compact', artboard: board.id, ids, fingerprint }, { fonts })
    return (r.file ?? file).design
  }
  const ids = await safeSubset(hidden, async remove => {
    const after = await without(remove)
    const draws = drawings(after, full(after, 'raster'))
    let most = 0
    for (let i = 0; i < draws.length; i++) {
      most = Math.max(most, largestChange(before[i], await draws[i](), INVISIBLE))
      if (most > INVISIBLE) return false
    }
    change = Math.ceil(most)
    return true
  })
  if (!ids.length) return { ...nothing(), kept: hidden.length }
  const after = await without(ids)
  const afterBoard = after.artboards.find(a => a.id === board.id)!
  return {
    artboard: board.id, ids, kept: hidden.length - ids.length, change, moments, fingerprint,
    memory: { before: memoryOf(board, rasterBefore), after: memoryOf(afterBoard, full(after, 'raster')) },
    layers: { before: layersBefore, after: layerCount(afterBoard) }, timing: timing()
  }
}
