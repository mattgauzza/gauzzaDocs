import { alongBrushReach, alongCenterline, alongColor, alongLength, alongPieces, alongSlab, isAlongTarget } from './along'
import { layerAt, swapWord, unitState, type Motion } from './animate'
import { pathBrushOutline } from './brush'
import { bristleMarks, type BristleInk } from './bristleMarks'
import { brushLoad, withoutMisplaced } from './brushes'
import { brushTexture, brushTextureFilter, textureExtent, textureMargin, type BrushTexture } from './brushTexture'
import { effectReach, hasEffects, shadowsOf } from './effects'
import type { FontSource } from './fonts'
import { type Box, type Point, boundsOf, boxOf, connectorPath, fin, grow, intersectBoxes, layerIndex, midpoint, transformedBounds, union } from './geometry'
import { artboardOf, instanceOverride, walk } from './model'
import { IDENTITY, type Matrix, apply, firstSubpath, invert, mul, parsePath, parseTransform, pathBounds, pathToString, transformPath, translate } from './path'
import { HEAD_LENGTH, trimPath, trimPoints } from './arrows'
import { closedPath, cornerRadii, rectSegs, shapeSegs, uniform } from './shapes'
import {
  ACC, ACC_FRAGMENTS, ACC_INSTANCES, ACC_MISSING, ACC_PAINTINGS, ACC_PARTS, ACC_SVGS, ACC_USED, type BoardParts, CONNECTED, type LayerPart,
  LayerReuse, type ReuseEntry, type RunMemo, TIMED, noteRun
} from './reuse'
import { elementCount, escapedLength, shortKey } from './svgClean'
import { type InlineCaches, cachedInline, inlineCaches, inlineSvg } from './svgFragment'
import {
  type GlyphCosts, OutlinesTooLong, cleanText, layoutText, num as n, decorations, onPathOf, outlineEstimate, pathInk, runSize, shownText,
  textPaths, textRuns, textUnits, type TextUnit
} from './text'
import type { Artboard, BrushDef, Component, Design, FontRef, Layer, Override, Paint, TextEffect, TextLayer, TextRun } from './types'

export { connectorPath } from './geometry'
export type { BoardParts, LayerPart } from './reuse'

// The one renderer. designToSvg is the only code that turns a design into SVG: the editor canvas, `gdocs look`,
// thumbnails and every export call it. The same input always gives the same bytes: every id comes from a layer id.
// Raster mode draws text as glyph outlines and skips hidden layers. Export mode keeps text live (naming the family,
// never embedding the font) unless outlines are asked for, and keeps hidden layers with display="none". An svg layer
// is an image in raster mode (the window never inlines outside SVG) and its cleaned fragment inline in export mode.
// One budget bounds what a drawing writes, so it never throws: past it, layers are left out and listed.

/** A PDF picture and its placement in artboard coordinates. */
export interface RasterPicture { href: string; box: Box; at?: Matrix }

/** A layer a drawing left out, and why, for the reply. */
export interface Downgrade { layer: string; name: string; reason: string }

export interface RenderOptions {
  fonts: FontSource
  assets: Record<string, Uint8Array>
  mode: 'raster' | 'export'
  /** Draw a beneath-placement reference on the editing canvas or in an explicit canvas sample. */
  editorReference?: boolean
  outlines?: boolean
  seconds?: number
  /** Each layer the drawing leaves out is added here once, with why. */
  downgrades?: Downgrade[]
  /** The size the document says it is (its width and height), when not the artboard's. The view box stays the artboard. */
  size?: { width: number; height: number }
  /** Set to what the drawing holds, for the limits cleaning it allows (exportLimits). */
  counts?: DrawCounts
  /**
   * Put before every id the drawing writes (and so every url(#...) it points with), so two drawings in one page (two
   * tabs holding copies of one design) never take each other's gradients, clips, filters or arrowheads. Letters,
   * digits, _ and - only. Exports and `gdocs look` leave it out, so their output stays the same for the same design.
   */
  idPrefix?: string
  /**
   * Raster mode: the URL an image asset's bytes are drawn from (the editor's canvas gives blob: URLs, so a picture isn't
   * written into every drawing as base64). Without it, a data: URL, encoded once per asset and kept.
   */
  imageUrl?: (bytes: Uint8Array, mime: string) => string
  /**
   * Export mode: the family a run's live text names, when this gives one (a PDF's embedded faces, gdpdf-<n>). A run it
   * gives none for is drawn as outlines, so text never names a family the page can't load.
   */
  fontFamily?: (font: FontRef) => string | undefined
  /** Export mode: text layers (by id) drawn as outlines, the rest staying live (a PDF's text in fonts it can't embed). */
  outlineLayers?: Set<string>
  /**
   * Layers (by id, on the artboard and in its groups, not inside instances) drawn as a picture instead: an `<image>` of
   * `href` at `box`, in artboard coordinates, in the layer's place with its groups' transforms undone (a PDF's blurred,
   * shadowed and painted layers, drawn at 300 dpi). The picture holds the layer's own opacity, transform and effects;
   * its blend mode stays on its group.
   */
  asImage?: Map<string, RasterPicture>
  /**
   * Draw only this layer (by id), inside its groups' transforms and nothing else of theirs, with no background: what a
   * picture for asImage is drawn from. Nothing when no layer on the artboard has the id.
   */
  only?: string
  /** The view box, in artboard coordinates, instead of the whole artboard (with `only`, rasterBox's). */
  viewBox?: Box
  /** Fit an isolated raster layer to its rendered ink. A null size declines the picture. */
  fitRaster?: (box: Box, at: Matrix) => { width: number; height: number } | null
  /**
   * Raster mode: keep each layer's drawing here and reuse it while the layer object and what its drawing reads stay the
   * same. Each layer then writes its definitions inside its own group. Ignored in export mode, and with asImage or only.
   */
  reuse?: LayerReuse
}

/**
 * What a drawing holds beyond its own markup, for the limits cleaning it allows (exportLimits): the svg layers it
 * inlined (export mode) and how many elements their fragments come to, and how many times its own markers and clip
 * paths are painted (counted as cleanSvg counts them: once for each use, each holding one element).
 */
export interface DrawCounts {
  svg: number; fragmentElements: number; paints: number
  /** elements its own <use> elements draw again (an along stroke's pieces), when there are any */
  uses?: number
}

/**
 * Most characters one drawing may write, over every part (shapes, text, images, names, instances and svg layers) in
 * either mode. Once a layer doesn't fit, it and every layer after it draw nothing and are listed as downgrades, so no
 * drawing builds a string past what one can hold.
 */
export const MAX_RENDER_OUTPUT = 128 * 1024 * 1024
/** Most instances one drawing expands: components can hold instances, so a small design could ask for millions. */
export const MAX_INSTANCES = 10_000
/** Longest a layer name is written (as data-name and as inkscape:label). */
export const MAX_NAME_OUTPUT = 1000
export const OVER_BUDGET = 'This layer was left out: the drawing passed 128 MB.'
export const TOO_MANY_INSTANCES = 'This instance was left out: the drawing passed 10,000 instances.'
export const NOT_DRAWN = 'This layer could not be drawn, so it was left out.'
export const SVG_NOT_CONVERTED = 'This SVG layer could not be converted for export, so it was left out.'
/** Most stops a gradient is written with (an import never makes more). */
const MAX_STOPS = 256

/**
 * Where a layer is drawn. `overrides` is the chain of override maps from the outermost instance in: the first that
 * holds a layer's id wins, so nothing is copied per instance. `ends` is where a connector finds the layers it joins.
 */
interface Scope {
  prefix: string; overrides: Record<string, Override>[]; top: boolean; ends: Ends; comps: string[]
  /** what the groups holding the layers here do to them, from their space to the artboard's (asImage undoes it) */
  at: Matrix
  /** Optional union of the ink drawn in this scope, in its own coordinates. */
  extent?: Extent
}
interface Extent { box?: Box }
function include(extent: Extent | undefined, box: Box | undefined): void {
  if (extent && box) extent.box = extent.box ? union(extent.box, box) : box
}

function mappedBox(b: Box, m: Matrix): Box {
  const corners: Point[] = [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]
  return boundsOf(corners.map(([x, y]) => apply(m, x, y)))
}
/** The layers a connector's ends are looked for in (the artboard's, or a component's root), indexed on first use. */
interface Ends { layers: Layer[]; index?: Map<string, Layer> }
interface BrushInk {
  outline?: string
  uniformWidth?: number
  texture?: BrushTexture
  /** a bristle-curve stroke's core and marks */
  bristle?: BristleInk
  /** a loaded brush's ridges and grooves, over the ink above (loadedEls) */
  load?: LoadInk
  bounds?: Box | null
}
/**
 * A loaded brush's marks over its body: ridges and grooves as compound paths of open polylines (each left out at an
 * amount of 0), stroked `markWidth` wide, drawn at 0.6 times their amounts.
 */
interface LoadInk { ridges?: string; grooves?: string; markWidth: number; ridgeOpacity: number; grooveOpacity: number }
/** How strongly a loaded brush's ridges and grooves show at an amount of 1. */
const LOAD_OPACITY = 0.6
interface Ctx {
  design: Design; board: Artboard; opts: RenderOptions; defs: string[]; ids: Map<string, number>
  /** gradients written so far, by the shortKey of their signature (checked against the signature itself) */
  paints: Map<string, { sig: string; id: string }>
  lastBrush?: { layer: Layer; key: string; ink?: BrushInk }
  /** keys of the gradients in the order they were added, so a layer left out can take its own back */
  paintLog: string[]
  /** svg layers inlined so far, which numbers each one's id prefix */
  svgs: number
  /**
   * elements in the svg layer fragments inlined so far, and markers and clip paths painted so far (upper bounds: one
   * inside a layer left out later still counts)
   */
  fragmentElements: number
  paintings: number
  /** elements the drawing's own <use> elements draw again (along strokes' pieces): DrawCounts.uses */
  useElements: number
  /** characters written so far, and whether MAX_RENDER_OUTPUT has been reached (after which nothing more is drawn) */
  used: number
  full: boolean
  /** instances expanded so far */
  instances: number
  /** svg layers converted for inlining (null: they couldn't be), so each is converted once per drawing */
  svgCache: InlineCaches
  /** downgrades already listed, by layer and reason */
  listed: Set<string>
  /** components by id, made on first use */
  comps?: Map<string, Component>
  /** each component's root as connector ends, made on first use, so instances share one index */
  compEnds: Map<Component, Ends>
  /** characters the layer being built may still write (what the drawing had left when it began) */
  room: number
  /**
   * Layers that didn't fit, with the overrides they were drawn under (failSig). What's left only shrinks as a drawing
   * goes on, so the same layer under the same overrides (another instance of its component) is left out at once.
   */
  failed: Map<Layer, Set<string>>
  /**
   * escaped lengths of path data and stored glyphs, by the layer that holds them, each measured once per drawing (never
   * keyed by the string: V8 hashes a string over 16,383 characters by its length alone, so same-length ones would
   * share one bucket)
   */
  escLens: { d: WeakMap<object, number>; glyphs: WeakMap<object, number> }
  /** what each glyph's outline has come to so far (see outlineEstimate) */
  glyphCosts: GlyphCosts
  /** put before every id written (RenderOptions.idPrefix) */
  idPrefix: string
  /** RenderOptions.reuse when it's honored */
  reuse?: LayerReuse
  /** in reuse mode, what every layer's signature shares, and each scope's part of it by the scope */
  reuseSig: string
  scopeSigs: WeakMap<Scope, string>
  /** in reuse mode, every downgrade met, listed already or not, so a layer drawn from the cache lists its own again */
  downs?: Downgrade[]
  /** in designToParts, where the layers drawn here put their parts */
  parts?: LayerPart[]
  /**
   * Set by groupSvg as it returns, when its layers lie one after another at the end of its markup: the markup before
   * them and after them (null when they don't); and by drawLayer, a group's opening tag. For the group's part (noteRun).
   */
  kidsHead?: string | null
  kidsTail?: string | null
  groupOpen?: string | null
  /** what the list renderRun drew last put in ctx.parts, and partsBox's fold of their boxes */
  runFold?: { parts: LayerPart[]; count: number; box: Box | null }
}

/** Thrown while a layer is built once what it adds passes the budget: the layer is left out without finishing. */
class OverBudget extends Error {}
/** The longest key (a layer id with its instance prefixes) a layer can be drawn with; validated designs stay far below. */
const MAX_KEY = 2048

/** The override a scope gives a layer: the outermost instance's first. */
function overrideIn(scope: Scope, id: string): Override | undefined {
  return instanceOverride(scope.overrides, id)
}

const ENTITIES: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;',
  '\u0085': '&#133;', '\u2028': '&#8232;'
}
const ESCAPED = /[&<>"'\t\n\r\u0085\u2028]/g
const PIECE = 1 << 20
/**
 * Text or an attribute value made safe for XML. Tab, LF, CR, NEL and LINE SEPARATOR become references, so names read
 * back exactly (a parser turns them into spaces or line ends) and cleanSvg leaves the output byte for byte the same.
 * A long value is escaped a megabyte at a time (never splitting a surrogate pair), so no one replace holds millions
 * of matches.
 */
export const esc = (s: unknown): string => {
  const t = String(s ?? '')
  if (t.length <= PIECE) return cleanText(t).replace(ESCAPED, c => ENTITIES[c])
  const out: string[] = []
  for (let i = 0; i < t.length; ) {
    let j = Math.min(t.length, i + PIECE)
    const last = t.charCodeAt(j - 1)
    if (j < t.length && last >= 0xd800 && last <= 0xdbff) j++
    out.push(cleanText(t.slice(i, j)).replace(ESCAPED, c => ENTITIES[c]))
    i = j
  }
  return out.join('')
}
const safeId = (s: string): string => s.replace(/[^A-Za-z0-9_.-]/g, '_')
/** The key of a layer's part (LayerPart.key) on an artboard: its element is <idPrefix>l-<key>. */
export const partKey = (id: string): string => safeId(id)
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

const BLACK: Paint = { type: 'color', color: '#000000' }
const BLENDS = new Set([
  'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
])
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
export const MAX_INSTANCE_DEPTH = 16
const CONNECTOR_WIDTH = 2
const EMPTY_BOARD: Artboard = { id: '', name: '', width: 0, height: 0, background: null, layers: [] }

function nextId(ctx: Ctx, prefix: string, key: string): string {
  const k = `${prefix}-${key}`
  const count = (ctx.ids.get(k) ?? 0) + 1
  ctx.ids.set(k, count)
  return `${ctx.idPrefix}${k}-${count}`
}

/** An id prefix as written: letters, digits, _ and - only. */
const idPrefixOf = (opts: RenderOptions): string => (typeof opts.idPrefix === 'string' ? opts.idPrefix.replace(/[^A-Za-z0-9_-]/g, '_') : '')

/**
 * Takes `size` characters from the drawing's budget. When they don't fit, false; and the budget counts as reached
 * (every later layer left out) only when they would have fitted an empty budget, so one layer too big to draw at all
 * leaves the rest of the drawing alone.
 */
function spend(ctx: Ctx, size: number): boolean {
  if (ctx.full) return false
  if (ctx.used + size > MAX_RENDER_OUTPUT) {
    if (size <= MAX_RENDER_OUTPUT) ctx.full = true
    return false
  }
  ctx.used += size
  return true
}

/**
 * A definition the drawing needs (a gradient, filter or marker, a few KB at most). Past the budget it stops the layer
 * that asked for it, which is then left out and gives its definitions back.
 */
function addDef(ctx: Ctx, def: string): void {
  if (ctx.used + def.length > MAX_RENDER_OUTPUT) {
    ctx.full = true
    throw new OverBudget('The drawing is full.')
  }
  ctx.defs.push(def)
  ctx.used += def.length
}

/** What a layer's drawing has added so far, so a layer left out partway can take it all back. */
interface Mark { defs: number; used: number; paints: number }
const mark = (ctx: Ctx): Mark => ({ defs: ctx.defs.length, used: ctx.used, paints: ctx.paintLog.length })
function rollBack(ctx: Ctx, m: Mark): void {
  ctx.defs.length = m.defs
  ctx.used = m.used
  for (const k of ctx.paintLog.splice(m.paints)) ctx.paints.delete(k)
}

/** Text a downgrade can hold, from whatever a layer field holds (never converted with String()). */
const plain = (v: unknown): string => (typeof v === 'string' ? cleanText(v.slice(0, MAX_NAME_OUTPUT)) : typeof v === 'number' ? String(v) : '')

/** Lists a layer as left out (once per layer and reason) and draws nothing for it. */
function leftOut(ctx: Ctx, l: Layer, reason: string): string {
  note(ctx, { layer: plain(l?.id), name: plain(l?.name), reason })
  return ''
}
function note(ctx: Ctx, d: Downgrade): void {
  ctx.downs?.push(d)
  const key = `${d.layer}\u0000${d.reason}`
  if (!ctx.listed.has(key)) {
    ctx.listed.add(key)
    ctx.opts.downgrades?.push({ ...d })
  }
}

/** How many characters base64 makes of `bytes` bytes. */
const base64Size = (bytes: number): number => 4 * Math.ceil(bytes / 3)
/**
 * About what one visible character's outline writes in raster mode (Liberation Sans: letters 550 to 1,600,
 * punctuation 110 to 140). It's charged before outlines are built, so a text too long to draw is left out without
 * building hundreds of megabytes first; what was charged beyond what was written is given back afterwards.
 */
const OUTLINE_PER_GLYPH = 500

/**
 * The object that holds `k` itself: the layer, or for a layer an instance draws with an override (made over it by
 * withOverride, which never sets markup or glyphs), the layer under it, unless the override sets the path data itself
 * (then the override's own object holds it). Null when nothing does.
 */
function holderOf(l: object, k: string): object | null {
  for (let o: object | null = l; o; o = Object.getPrototypeOf(o)) if (has(o, k)) return o
  return null
}

/**
 * The escaped length of a layer's path data or stored glyphs, measured once per drawing for the layer that holds them
 * (instances of a component share it).
 */
function escLen(ctx: Ctx, l: Layer, k: 'd' | 'glyphs'): number {
  const s = (l as unknown as Record<string, unknown>)[k]
  if (typeof s !== 'string') return 0
  const holder = holderOf(l, k)
  if (!holder) return escapedLength(s)
  const memo = ctx.escLens[k]
  let len = memo.get(holder)
  if (len === undefined) {
    len = escapedLength(s)
    memo.set(holder, len)
  }
  return len
}

/** The stored outlines a text layer is drawn with (its font missing and its text not overridden), or null. */
export function storedGlyphs(fonts: FontSource, l: TextLayer, overrideText: string | undefined, runs: TextRun[]): string | null {
  return typeof l.glyphs === 'string' && l.glyphs && overrideText === undefined && runs.some(r => fonts.get(r.font).missing) ? l.glyphs : null
}

/** The least a text writes: stored outlines as escaped, else its characters, or (as outlines) what they'll come to. */
function textLeast(ctx: Ctx, l: TextLayer, overrideText: string | undefined, outlines: boolean, stored: boolean): number {
  const runs = textRuns(l, overrideText)
  const glyphs = stored ? storedGlyphs(ctx.opts.fonts, l, overrideText, runs) : null
  if (glyphs !== null) return escLen(ctx, l, 'glyphs')
  let chars = 0
  let drawn = 0
  for (const r of runs) {
    chars += r.text.length
    if (outlines) drawn += outlineEstimate(ctx.opts.fonts, r, r.text, OUTLINE_PER_GLYPH, ctx.glyphCosts)
  }
  return Math.max(chars, drawn)
}

/**
 * The least a layer's own drawing will write, read cheaply before it's built: an image's base64, path data as
 * escaped, text as escaped (export) or as outlines (raster), stored glyphs as escaped, a converted svg layer's
 * markup. A layer whose least doesn't fit is left out before any of it is built.
 */
function leastSize(ctx: Ctx, l: Layer, overrideText: string | undefined): number {
  if ((l.type === 'image' || l.type === 'paint') && typeof l.asset === 'string' && has(ctx.opts.assets, l.asset)) {
    return base64Size(ctx.opts.assets[l.asset]?.length ?? 0)
  }
  if (l.type === 'svg') {
    const svg = typeof l.svg === 'string' ? l.svg : ''
    return ctx.opts.mode === 'raster' ? base64Size(svg.length) : (cachedInline(ctx.svgCache, svg, holderOf(l, 'svg') ?? undefined)?.size ?? 0)
  }
  if (l.type === 'path') return escLen(ctx, l, 'd')
  if (l.type === 'text') return textLeast(ctx, l, overrideText, drawsOutlines(ctx, l, overrideText), true)
  return 0
}

/**
 * Whether a text layer is drawn as outlines rather than live text: always in raster mode; in export mode when outlines
 * are asked for (the whole drawing, the layer, or the layer in outlineLayers), or when fontFamily gives no family for
 * one of its runs.
 */
function drawsOutlines(ctx: Ctx, l: TextLayer, overrideText: string | undefined): boolean {
  const o = ctx.opts
  if (o.mode === 'raster' || o.outlines || l.outlines || o.outlineLayers?.has(l.id)) return true
  const family = o.fontFamily
  return !!family && textRuns(l, overrideText).some(r => !family(r.font))
}

/** The least a clip mask writes as clip geometry: path data as escaped, text as outlines. */
function clipLeast(ctx: Ctx, l: Layer, overrideText: string | undefined): number {
  if (l.type === 'path') return escLen(ctx, l, 'd')
  if (l.type === 'text') return textLeast(ctx, l, overrideText, true, false)
  return 0
}

/** A paint by the fields that draw it, never the whole object (which could hold any number of fields). */
const paintSig = (p: unknown): unknown => {
  if (!p || typeof p !== 'object') return p ?? null
  const q = p as Record<string, unknown>
  const stops = Array.isArray(q.stops) ? q.stops.slice(0, MAX_STOPS).map(s => [s?.offset, typeof s?.color === 'string' ? s.color : null]) : null
  return [q.type, typeof q.color === 'string' ? q.color : null, typeof q.ref === 'string' ? q.ref : null, q.angle, stops]
}
/** An override by the fields that draw it. */
const overrideSig = (o: Override | undefined): string =>
  o
    ? JSON.stringify([
        typeof o.text === 'string' ? o.text : null, paintSig(o.fill), paintSig(o.stroke),
        typeof o.visible === 'boolean' ? o.visible : null, typeof o.asset === 'string' ? o.asset : null,
        typeof o.d === 'string' ? o.d : null
      ])
    : ''

/**
 * What a layer's drawing depends on beyond the layer itself: the override it's drawn with and, for a clip group, its
 * mask's. Null when it can't be told (then nothing is remembered).
 */
function failSig(src: Layer, scope: Scope): string | null {
  try {
    let sig = overrideSig(overrideIn(scope, src.id))
    if (src.type === 'group' && src.clip && Array.isArray(src.children) && src.children[0]) {
      sig += '\u0000' + overrideSig(overrideIn(scope, src.children[0].id))
    }
    return sig
  } catch {
    return null
  }
}

const boxAttrs = (b: Box): string => `x="${n(b.x)}" y="${n(b.y)}" width="${n(b.w)}" height="${n(b.h)}"`

/** How many times bytes were encoded as base64 for a drawing: tests check a picture is encoded once, not per drawing. */
export const imageEncodes = { calls: 0 }

function base64(bytes: Uint8Array): string {
  imageEncodes.calls++
  const B = (globalThis as any).Buffer
  if (B) return B.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/**
 * Each asset's data: URL by its bytes (and type), made once and kept while the bytes are: the editor draws every
 * artboard after each change and the dragged one every frame, and a photo takes long to encode. Assets never change
 * (they're named by their hash), so the same bytes always give the same URL.
 */
const dataUrls = new WeakMap<Uint8Array, Map<string, string>>()
function dataUrl(bytes: Uint8Array, mime: string): string {
  let byMime = dataUrls.get(bytes)
  if (!byMime) dataUrls.set(bytes, (byMime = new Map()))
  let url = byMime.get(mime)
  if (url === undefined) byMime.set(mime, (url = `data:${mime};base64,${base64(bytes)}`))
  return url
}
/** An svg layer's markup as bytes, by the layer that holds it, so a drawing doesn't encode it again. */
const svgBytes = new WeakMap<object, { svg: string; bytes: Uint8Array }>()
function svgBytesOf(l: Layer & { type: 'svg' }): Uint8Array {
  const svg = typeof l.svg === 'string' ? l.svg : ''
  const holder = holderOf(l, 'svg')
  const known = holder ? svgBytes.get(holder) : undefined
  if (known && known.svg === svg) return known.bytes
  const bytes = new TextEncoder().encode(svg)
  if (holder) svgBytes.set(holder, { svg, bytes })
  return bytes
}

/** An embedded image. xlink:href, which SVG 1.1 importers (Illustrator) need and HTML inlining maps too. */
function imageTag(ctx: Ctx, b: Box, fit: string, mime: string, bytes: Uint8Array): string {
  // (an svg layer's markup isn't an asset the caller holds, so it stays a data: URL, made once per layer)
  const hook = ctx.opts.mode === 'raster' && mime !== 'image/svg+xml' ? ctx.opts.imageUrl : undefined
  // a data: URL holds only base64 and the type, which need no escaping (escaping megabytes would cost every drawing)
  const url = hook ? esc(hook(bytes, mime)) : dataUrl(bytes, mime)
  return `<image ${boxAttrs(b)} preserveAspectRatio="${fit}" xlink:href="${url}"/>`
}

/** #rgb, #rrggbb or #rrggbbaa as a 6 digit color plus an opacity (SVG 1.1 has no 8 digit colors). Anything else is black. */
function color(c: unknown): { hex: string; alpha: number } {
  const m = typeof c === 'string' ? /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c.trim()) : null
  if (!m) return { hex: '#000000', alpha: 1 }
  let h = m[1].toLowerCase()
  if (h.length === 3) h = h.replace(/./g, x => x + x)
  return { hex: '#' + h.slice(0, 6), alpha: h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1 }
}

/** A paint as one color: a style through design.styles.colors (unknown is black), a gradient or along-stroke paint by its first stop. */
function solid(ctx: Ctx, p: Paint): { hex: string; alpha: number } {
  if (p.type === 'color') return color(p.color)
  if (p.type === 'style') return color((Array.isArray(ctx.design.styles?.colors) ? ctx.design.styles.colors : []).find(c => c?.name === p.ref)?.color)
  return color(Array.isArray(p.stops) ? p.stops[0]?.color : undefined)
}

/** ` fill="..."` (or stroke) for a paint; gradients go into defs as g-<key>-<n>, over the box in user space. */
function paintAttr(ctx: Ctx, p: Paint | null | undefined, attr: 'fill' | 'stroke', key: string, b: Box): string {
  if (!p) return attr === 'fill' ? ' fill="none"' : ''
  if (p.type === 'linear' || p.type === 'radial') return ` ${attr}="url(#${gradient(ctx, p, key, b)})"`
  const c = solid(ctx, p)
  return ` ${attr}="${c.hex}"` + (c.alpha < 1 ? ` ${attr}-opacity="${n(c.alpha, 3)}"` : '')
}

function gradient(ctx: Ctx, p: Extract<Paint, { type: 'linear' | 'radial' }>, key: string, b: Box): string {
  // the stops as written: at most 256, each a color at an offset (anything else in the paint can't change the output)
  const stops = (Array.isArray(p.stops) ? p.stops.slice(0, MAX_STOPS) : [])
    .map(s => {
      const c = color(s?.color)
      const at = Math.min(1, Math.max(0, fin(s?.offset, 0)))
      return `<stop offset="${n(at, 4)}" stop-color="${c.hex}"${c.alpha < 1 ? ` stop-opacity="${n(c.alpha, 3)}"` : ''}/>`
    })
    .join('')
  // 256 stops can make a signature too long to be a Map key of its own (see shortKey)
  const sig = `${key}|${p.type}|${n(fin(p.angle, 0), 4)}|${stops}|${b.x},${b.y},${b.w},${b.h}`
  const k = shortKey(sig)
  const known = ctx.paints.get(k)
  if (known && known.sig === sig) return known.id
  const id = nextId(ctx, 'g', key)
  const cx = b.x + b.w / 2
  const cy = b.y + b.h / 2
  if (p.type === 'linear') {
    // angle in degrees: 0 runs left to right, 90 top to bottom; the line spans the box like a CSS gradient
    const a = (fin(p.angle, 0) * Math.PI) / 180
    const dx = Math.cos(a)
    const dy = Math.sin(a)
    const half = (Math.abs(b.w * dx) + Math.abs(b.h * dy)) / 2
    addDef(
      ctx,
      `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(cx - dx * half)}" y1="${n(cy - dy * half)}" ` +
        `x2="${n(cx + dx * half)}" y2="${n(cy + dy * half)}">${stops}</linearGradient>`
    )
  } else {
    const r = Math.hypot(b.w, b.h) / 2
    addDef(ctx, `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}">${stops}</radialGradient>`)
  }
  // a different signature with the same key (rare) keeps the first: this one is written again each time
  if (!known) {
    ctx.paints.set(k, { sig, id })
    ctx.paintLog.push(k)
  }
  return id
}

/** What an along stroke's ink is painted: the color each of its pieces gives it. */
const CURRENT = 'currentColor'

/**
 * A stroke's attributes: its paint (or currentColor), width (times `times`: an aligned border draws at twice its width), dash, and caps
 * and joins when they're set and not SVG's defaults (R20). Empty when nothing strokes.
 */
function strokeAttr(ctx: Ctx, l: Layer, key: string, b: Box, p: Paint | typeof CURRENT | null | undefined, width = 1, times = 1): string {
  const w = fin(l.strokeWidth, width)
  if (!p || w <= 0) return ''
  let s = (p === CURRENT ? ` stroke="${CURRENT}"` : paintAttr(ctx, p, 'stroke', key, b)) + ` stroke-width="${n(w * times)}"`
  if (Array.isArray(l.dash) && l.dash.length) s += ` stroke-dasharray="${l.dash.map(d => n(Math.max(0, fin(d, 0)))).join(' ')}"`
  if (l.cap === 'round' || l.cap === 'square') s += ` stroke-linecap="${l.cap}"`
  if (l.join === 'round' || l.join === 'bevel') s += ` stroke-linejoin="${l.join}"`
  return s
}

/**
 * A rect's, ellipse's or closed path's border alignment when it draws one off center, else null (R18). An open path has
 * no inside, so it draws centered whatever it says (one a file kept from before, or from a path that was closed).
 */
function offCenter(l: Layer): 'inside' | 'outside' | null {
  if (l.type !== 'rect' && l.type !== 'ellipse' && l.type !== 'path') return null
  if (l.strokeAlign !== 'inside' && l.strokeAlign !== 'outside') return null
  if (l.type === 'path' && !closedPath(l.d)) return null
  return l.stroke && fin(l.strokeWidth, 1) > 0 ? l.strokeAlign : null
}

/**
 * How far past its outline an aligned border can draw (Ruling 16b): its stroke is twice its width, so half of that, plus
 * a miter join's tip, which SVG's miter limit of 4 lets reach 4 times the doubled stroke's half width. 4w for miter joins
 * (the default), 2w for round and bevel.
 */
const alignedReach = (l: Layer): number => (l.join === 'round' || l.join === 'bevel' ? 2 : 4) * fin(l.strokeWidth, 1)

/**
 * The clip an aligned border is drawn through, as c-<key>-<n> in defs, in the space of `b` (the element's own: a path
 * is drawn translated to its box, so its clip is too). Inside clips to the shape. Outside is one even-odd path, the box
 * grown by the border's reach (alignedReach, so miter tips aren't cut) and then the shape, so a ring's hole and a path's own overlaps count as outside.
 */
function borderClip(ctx: Ctx, l: Layer, key: string, align: 'inside' | 'outside', b: Box): string {
  let segs = shapeSegs(l) ?? []
  if (l.type === 'path' && (fin(l.x, 0) || fin(l.y, 0))) segs = transformPath(segs, translate(-fin(l.x, 0), -fin(l.y, 0)))
  let d = pathToString(segs)
  let rule = ''
  if (align === 'outside') {
    const g = grow(b, alignedReach(l))
    d = `M${n(g.x)} ${n(g.y)}H${n(g.x + g.w)}V${n(g.y + g.h)}H${n(g.x)}Z` + d
    rule = ' clip-rule="evenodd"'
  }
  const id = nextId(ctx, 'c', key)
  addDef(ctx, `<clipPath id="${id}"><path d="${d}"${rule}/></clipPath>`)
  ctx.paintings++ // painted once, for the one stroke that uses it
  return id
}

/** Rotation about the box center, then scale about the box center. */
export function transformOf(l: Layer): string {
  const b = boxOf(l)
  const cx = b.x + b.w / 2
  const cy = b.y + b.h / 2
  const parts: string[] = []
  const r = fin(l.rotation, 0)
  if (r % 360 !== 0) parts.push(`rotate(${n(r, 4)} ${n(cx)} ${n(cy)})`)
  const sx = fin(l.scaleX, 1)
  const sy = fin(l.scaleY, 1)
  if (sx !== 1 || sy !== 1) parts.push(`translate(${n(cx)} ${n(cy)}) scale(${n(sx, 6)} ${n(sy, 6)}) translate(${n(-cx)} ${n(-cy)})`)
  return parts.join(' ')
}

/** Where a text layer's glyphs can reach: its box plus every span's ink (point text and overflow go past the box). */
function textExtent(fonts: FontSource, l: TextLayer, overrideText?: string): Box {
  const runs = textRuns(l, overrideText)
  let b = boxOf(l)
  const ink = (run: TextRun) => {
    const size = runSize(run)
    const font = fonts.get(run.font).font
    const k = size / (font?.unitsPerEm || 1000)
    // overhangs past the advance and accents above the ascent
    return { asc: fin(font?.ascent, 800) * k, desc: Math.abs(fin(font?.descent, -200)) * k, pad: size / 4 }
  }
  if (onPathOf(l)) {
    // each grapheme along the path: its ink box turned with it about its origin (R28)
    for (const q of pathInk(l, fonts, overrideText)) b = union(b, boundsOf(q))
    return b
  }
  for (const line of layoutText(l, fonts, overrideText).lines) {
    for (const s of line.spans) {
      const { asc, desc, pad } = ink(runs[s.run])
      b = union(b, { x: s.x - pad, y: line.y - asc - pad, w: s.width + 2 * pad, h: asc + desc + 2 * pad })
    }
  }
  return b
}

/** The area a layer draws in its own coordinates, before its filter: what the filter region has to cover. */
function extentOf(ctx: Ctx, l: Layer, overrideText: string | undefined, pts: Point[], prefix = ''): Box {
  if (l.type === 'connector') {
    if (!pts.length) return boxOf(l)
    const sw = fin(l.strokeWidth, CONNECTOR_WIDTH)
    let b = grow(boundsOf(pts), sw * 4) // arrowheads are 4 stroke widths
    const label = cleanText(String(l.label ?? '')).trim()
    if (label) b = union(b, labelParts(ctx, '', label, midpoint(pts), '#000000').rect)
    return b
  }
  let b = l.type === 'text' ? textExtent(ctx.opts.fonts, l, overrideText) : boxOf(l)
  if (l.type === 'group') {
    walk(l.children ?? [], d => {
      const own = d.type === 'text' ? textExtent(ctx.opts.fonts, d) : shapeExtent(ctx, d, boxOf(d), prefix)
      // a child's own shadows and blur draw inside the group's filter too, so its region holds them
      b = union(b, transformedBounds(hasEffects(d) ? grow(own, effectReach(d)) : own, d))
    })
  }
  return shapeExtent(ctx, l, b, prefix)
}

/** The key a drawn layer's element is made with (an instance's layer gets its prefix): what picks its art variant. */
const drawnKey = (prefix: string, l: Layer): string => safeId(prefix + l.id)

/** `key` is the drawn key when the caller already has it; otherwise it's made from the instance `prefix`. */
function brushInk(ctx: Ctx, l: Layer, prefix: string, drawn?: string): BrushInk | undefined {
  if (l.type !== 'path' || !l.brush) return undefined
  const key = drawn ?? drawnKey(prefix, l)
  if (ctx.lastBrush?.layer === l && ctx.lastBrush.key === key) return ctx.lastBrush.ink
  const found = ctx.design.brushes?.find(b => b.id === l.brush)
  // a brush from a newer release draws as an ordinary stroke, as a missing one does
  const def = found?.unknownKind ? undefined : found
  const texture = brushTexture(def?.kind)
  const pressure = def?.pressure ? l.pressure : undefined
  let ink: BrushInk | undefined
  if (texture && (!pressure?.length || pressure.every(p => p === pressure[0]))) {
    // A uniform footprint can use SVG's native round stroke. A long painting then
    // costs one centerline per stroke instead of thousands of generated vertices.
    const width = fin(l.strokeWidth, 1) * (pressure?.[0] ?? 1)
    ink = l.stroke && width > 0 ? { texture, uniformWidth: width } : { outline: '' }
  } else if (def?.kind === 'bristle-curve') {
    const width = fin(l.strokeWidth, 1)
    const load = loadOf(def)
    const marks = l.stroke && width > 0 ? bristleMarks(l.d, def, width, pressure, key, load ? { tones: true } : undefined) : { marks: [], markWidth: 0 }
    // too many marks to draw: a plain round stroke
    if (!marks) ink = { uniformWidth: width }
    else if (!marks.core && !marks.marks.length) ink = { outline: '' }
    else if (load) {
      // the body is the whole brush, every mark in the stroke's color; its ridges and grooves go over it
      const all = marks.marks.map(m => m.d).join('')
      const body: BristleInk = { ...marks, marks: all ? [{ d: all, tone: 'body' }] : [] }
      ink = { bristle: body, load: loadInk(marks, load) }
    } else ink = { bristle: marks }
  } else if (def) {
    const outline = pathBrushOutline(ctx.design, l, undefined, key)
    if (outline !== undefined) {
      ink = { outline, texture }
      const load = loadOf(def)
      if (outline && load) {
        // marks the outline clips (its own bristle settings only when it's a bristle-curve); past their budget, none
        const marks = bristleMarks(l.d, withoutMisplaced(def), fin(l.strokeWidth, 1), pressure, key, { core: false, tones: true })
        if (marks?.marks.length) ink.load = loadInk(marks, load)
      }
    }
  }
  ctx.lastBrush = { layer: l, key, ink }
  return ink
}

/** A brush's load when it draws one: its kind takes it, and it has ridges or grooves to show. */
function loadOf(def: BrushDef): { ridges: number; grooves: number } | undefined {
  const load = brushLoad(def)
  return load && (load.ridges > 0 || load.grooves > 0) ? load : undefined
}

function loadInk(marks: BristleInk, load: { ridges: number; grooves: number }): LoadInk {
  const of = (tone: 'ridge' | 'groove', amount: number) => (amount > 0 ? marks.marks.find(m => m.tone === tone)?.d : undefined)
  return {
    ridges: of('ridge', load.ridges), grooves: of('groove', load.grooves), markWidth: marks.markWidth,
    ridgeOpacity: load.ridges * LOAD_OPACITY, grooveOpacity: load.grooves * LOAD_OPACITY
  }
}

function brushBounds(brush: BrushInk, l: Extract<Layer, { type: 'path' }>): Box | null {
  if (brush.bounds !== undefined) return brush.bounds
  if (brush.bristle) {
    const { core, marks, markWidth } = brush.bristle
    let b: Box | null = core ? pathBounds(parsePath(core)) : null
    for (const m of marks) {
      const mb = pathBounds(parsePath(m.d))
      if (mb) b = b ? union(b, grow(mb, markWidth / 2)) : grow(mb, markWidth / 2)
    }
    return brush.bounds = b
  }
  const b = pathBounds(parsePath(brush.outline ?? l.d))
  return brush.bounds = b && brush.uniformWidth ? grow(b, brush.uniformWidth / 2) : b
}

function shapeExtent(ctx: Ctx, l: Layer, box: Box, prefix: string): Box {
  const brush = brushInk(ctx, l, prefix)
  if (!brush || l.type !== 'path') return grow(box, strokeReach(l))
  if (brush.outline === '') return box
  const padded = grow(box, fin(l.strokeWidth, 1) / 2)
  const ink = brushBounds(brush, l)
  if (!ink) return padded
  const area = brush.texture ? textureExtent(ink, brush.texture, fin(l.strokeWidth, 1)) : ink
  return union(padded, { ...area, x: area.x + Number(n(fin(l.x, 0))), y: area.y + Number(n(fin(l.y, 0))) })
}

/** Ink bounds for a leaf in a soft mask, including outlines that can extend past the layer's box. */
function maskLeafExtent(ctx: Ctx, l: Layer, overrideText: string | undefined, pts: Point[], prefix: string): Box {
  const glyphs = l.type === 'text' ? storedGlyphs(ctx.opts.fonts, l, overrideText, textRuns(l, overrideText)) : null
  const d = l.type === 'path' ? l.d : glyphs
  const ink = d ? pathBounds(parsePath(d)) : null
  // Path layers and stored glyphs write a translate in the same precision as the SVG box attributes.
  const origin = glyphs ? boxOf(l) : l
  const b = ink
    ? shapeExtent(ctx, l, { ...ink, x: ink.x + Number(n(fin(origin.x, 0))), y: ink.y + Number(n(fin(origin.y, 0))) }, prefix)
    : extentOf(ctx, l, overrideText, pts, prefix)
  if (brushInk(ctx, l, prefix)) return b
  const stroke = l.stroke ?? (l.type === 'line' ? l.fill : undefined)
  const outlined = l.type === 'path' || glyphs !== null
  if (!stroke || offCenter(l) || !(outlined || l.type === 'rect' || l.type === 'ellipse' || l.type === 'line')) return b
  const w = Number(n(Math.max(0, fin(l.strokeWidth, 1))))
  // A centered path's miter can extend up to four times the stroke's half width.
  const reach = outlined && (!l.join || l.join === 'miter') ? 2 * w : w
  return grow(b, Math.max(0, reach - strokeReach(l)))
}

/**
 * How far past its box a layer's stroke draws: an aligned border reaches further than a centered one (its doubled
 * stroke and miter tips: Ruling 16b), and an arrowhead on a line or path is 4 stroke widths, as a connector's is (R21).
 */
function strokeReach(l: Layer): number {
  const reach = offCenter(l) ? alignedReach(l) : fin(l.strokeWidth, 0)
  return hasArrow(l) && (l.stroke || (l.type === 'line' && l.fill)) ? Math.max(reach, 4 * fin(l.strokeWidth, 1)) : reach
}

/**
 * An SVG 1.1 filter for the shadows and blur, as f-<key>-<n>. The region is in user space: the layer's drawn extent
 * grown by effectReach (the farthest shadow's offset, spread and three times its blur, and three times the layer
 * blur), so glyph shadows and blurs are never cut off.
 *
 * Each shadow is its alpha (an inner one's inverted, so it's what lies outside the shape), grown or shrunk by its
 * spread (feMorphology), blurred, offset and filled with its color; an inner one is then kept to the layer's own
 * shape. Drop shadows merge under the layer in list order, inner shadows over it, and the layer blur goes over all
 * of it (R17). The first shadow's results are named o and s, so a 1a layer with one shadow draws the very filter it
 * drew before.
 */
function filterFor(ctx: Ctx, l: Layer, key: string, extent: () => Box): string {
  const shadows = shadowsOf(l)
  const blur = Math.max(0, fin(l.blur, 0))
  if (!shadows.length && !blur) return ''
  const id = nextId(ctx, 'f', key)
  const region = `filterUnits="userSpaceOnUse" ${boxAttrs(grow(extent(), effectReach(l)))}`
  let body = ''
  let input = 'SourceGraphic'
  if (shadows.length) {
    const under: string[] = []
    const over: string[] = []
    shadows.forEach((sh, i) => {
      const k = i ? String(i) : ''
      let from = 'SourceAlpha'
      if (sh.inner) {
        body += `<feComponentTransfer in="SourceAlpha" result="v${k}"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>`
        from = `v${k}`
      }
      // a spread grows the shape (an inner shadow's inverted alpha, so the shadow reaches further in) or shrinks it
      const spread = fin(sh.spread, 0)
      if (spread) {
        body += `<feMorphology in="${from}" operator="${spread > 0 ? 'dilate' : 'erode'}" radius="${n(Math.abs(spread))}" result="p${k}"/>`
        from = `p${k}`
      }
      // a shadow's blur is a radius, as in CSS: the deviation is half of it
      const c = color(sh.color)
      body +=
        `<feGaussianBlur in="${from}" stdDeviation="${n(Math.max(0, fin(sh.blur, 0)) / 2)}"/><feOffset dx="${n(fin(sh.x, 0))}" dy="${n(fin(sh.y, 0))}" result="o${k}"/>` +
        `<feFlood flood-color="${c.hex}" flood-opacity="${n(c.alpha, 3)}"/><feComposite in2="o${k}" operator="in" result="s${k}"/>`
      if (sh.inner) {
        body += `<feComposite in="s${k}" in2="SourceAlpha" operator="in" result="i${k}"/>`
        over.push(`i${k}`)
      } else under.push(`s${k}`)
    })
    body += `<feMerge result="m">${[...under, 'SourceGraphic', ...over].map(x => `<feMergeNode in="${x}"/>`).join('')}</feMerge>`
    input = 'm'
  }
  if (blur) body += `<feGaussianBlur in="${input}" stdDeviation="${n(blur)}"/>`
  addDef(ctx, `<filter id="${id}" ${region} color-interpolation-filters="sRGB">${body}</filter>`)
  return id
}

/**
 * A layer as an instance draws it. The overridden fields sit on an object made over the layer (its prototype), never
 * on a copy: a layer can hold any number of fields a later release added.
 */
function withOverride(l: Layer, o: Override | undefined): Layer {
  if (!o) return l
  const out = Object.create(l) as Layer & { asset?: string }
  if (o.fill !== undefined) out.fill = o.fill
  if (o.stroke !== undefined) out.stroke = o.stroke
  if (typeof o.visible === 'boolean') out.visible = o.visible
  if (typeof o.asset === 'string' && (l.type === 'image' || l.type === 'paint')) out.asset = o.asset
  // a path part's own data, as a diagram node's icon draws (R9)
  if (typeof o.d === 'string' && l.type === 'path') (out as Layer & { type: 'path' }).d = o.d
  return out
}

function motionOf(ctx: Ctx, l: Layer): Motion | undefined {
  const { seconds } = ctx.opts
  if (typeof seconds === 'number' && l.timing) return layerAt(l, seconds, ctx.board)
}

function drawnTransform(l: Layer, motion?: Motion): string {
  const own = transformOf(l)
  if (!motion?.matrix) return own
  const matrix = `matrix(${motion.matrix.map(v => n(v, 8)).join(' ')})`
  return own ? `${matrix} ${own}` : matrix
}

/** The opening attributes every layer group carries: id, name and Inkscape label (the name cut at 1,000 characters). */
const layerAttrs = (ctx: Ctx, key: string, name: unknown): string => {
  const shown = esc(typeof name === 'string' ? name.slice(0, MAX_NAME_OUTPUT) : '')
  return `id="${ctx.idPrefix}l-${key}" data-name="${shown}" inkscape:label="${shown}"`
}

/**
 * A layer's group and what it draws, within the drawing's budget: a layer that doesn't fit, or that fails to draw,
 * draws nothing and is listed, and takes back what it had added (definitions and budget). Once the budget is reached
 * every later layer is left out without being built, and a layer that didn't fit is left out at once when it comes
 * up again under the same overrides.
 *
 * In reuse mode a layer drawn before under the same signature (reuseSig) is taken from the cache with everything its
 * drawing added (budget, counts, downgrades, extent), and each layer's definitions go in its own group, with gradients
 * and ids of its own, so its markup never depends on what was drawn before it. In designToParts each layer drawn also
 * gives its part.
 */
function renderLayer(ctx: Ctx, src: Layer, scope: Scope, out?: { entry: ReuseEntry | null }): string {
  if (out) out.entry = null
  if (!ctx.parts && !ctx.reuse) return drawLayer(ctx, src, scope)
  const reuse = ctx.reuse
  const sig = reuse && !ctx.full && src && typeof src === 'object' && !ctx.failed.has(src) ? reuseSig(ctx, reuse, src, scope) : null
  if (reuse && sig !== null) {
    reuse.looked++
    const kept = reuse.get(src, sig)
    if (kept && ctx.used + kept.used <= MAX_RENDER_OUTPUT && ctx.instances + kept.instances <= MAX_INSTANCES) {
      reuse.stats.hits++
      ctx.used += kept.used
      ctx.paintings += kept.paintings
      ctx.fragmentElements += kept.fragmentElements
      ctx.svgs += kept.svgs
      ctx.instances += kept.instances
      for (const d of kept.downgrades) note(ctx, d)
      include(scope.extent, kept.extent)
      if (kept.part) ctx.parts?.push(kept.part)
      if (out) out.entry = kept
      return kept.part?.html ?? ''
    }
    reuse.stats.misses++
  }
  const before = {
    used: ctx.used, paintings: ctx.paintings, fragmentElements: ctx.fragmentElements, svgs: ctx.svgs, instances: ctx.instances,
    downs: ctx.downs?.length ?? 0, defs: ctx.defs.length
  }
  const outer = { parts: ctx.parts, ids: ctx.ids, paints: ctx.paints, paintLog: ctx.paintLog }
  const kids: LayerPart[] = []
  if (ctx.parts) ctx.parts = kids
  if (reuse) {
    ctx.ids = new Map()
    ctx.paints = new Map()
    ctx.paintLog = []
  }
  // what this layer adds to its scope's extent, kept apart so a cached copy can add it again
  const local: Extent | undefined = scope.extent ? {} : undefined
  const drawn: { box: Box | null } = { box: null }
  let html: string
  ctx.kidsTail = ctx.kidsHead = ctx.groupOpen = null
  let head: string | null = null
  let close: string | null = null
  try {
    html = drawLayer(ctx, src, local ? { ...scope, extent: local } : scope, outer.parts ? drawn : undefined)
    // a group's markup is <g …>, then what groupSvg gave (the markup before its layers, they, the markup after), </g>
    // (read through a widened type: the drawing set these since they were cleared)
    const marks: Pick<Ctx, 'kidsHead' | 'kidsTail' | 'groupOpen'> = ctx
    if (src.type === 'group' && marks.kidsTail != null && marks.kidsHead != null && marks.groupOpen != null) {
      head = marks.groupOpen + marks.kidsHead
      close = marks.kidsTail + '</g>'
    }
  } finally {
    Object.assign(ctx, outer)
    ctx.kidsTail = ctx.kidsHead = ctx.groupOpen = null
  }
  include(scope.extent, local?.box)
  if (reuse) {
    const defs = ctx.defs.splice(before.defs)
    if (html && defs.length) {
      const at = html.indexOf('>') + 1
      const more = `<defs>${defs.join('')}</defs>`
      html = html.slice(0, at) + more + html.slice(at)
      if (head !== null) head = at <= head.length ? head.slice(0, at) + more + head.slice(at) : null
    }
  }
  const part: LayerPart | null = html
    ? { key: safeId(scope.prefix + src.id), html, box: drawn.box, ...(src.type === 'group' ? { children: kids } : {}) }
    : null
  if (part) ctx.parts?.push(part)
  if (part && kids.length && head !== null && close !== null) {
    // where the layers lie, if the markup is just what was noted around them
    let length = head.length + close.length
    for (const k of kids) length += k.html.length
    if (length === html.length) noteRun(part, { first: 0, tail: close.length, head, close })
  }
  if (reuse && sig !== null && !ctx.full) {
    const downgrades = ctx.downs!.slice(before.downs)
    // what didn't fit depends on the rest of the drawing: only a layer that met no limit is kept
    if (!downgrades.some(d => d.reason === OVER_BUDGET || d.reason === TOO_MANY_INSTANCES)) {
      const entry: ReuseEntry = {
        part, used: ctx.used - before.used, paintings: ctx.paintings - before.paintings,
        fragmentElements: ctx.fragmentElements - before.fragmentElements, svgs: ctx.svgs - before.svgs,
        instances: ctx.instances - before.instances, downgrades, extent: local?.box
      }
      reuse.set(src, sig, entry)
      if (out) out.entry = entry
    }
  }
  return html
}

/**
 * What a layer's cached drawing is kept under, besides the layer object: where and how it's drawn and everything else
 * its markup reads. Null for a layer that never is (a connector, or a group or instance holding one: a connector's
 * drawing depends on the layers it joins).
 */
function reuseSig(ctx: Ctx, reuse: LayerReuse, l: Layer, scope: Scope): string | null {
  const kind = reuse.kindOf(l, ctx.design.components)
  if (kind & CONNECTED) return null
  let sig = scopeSig(ctx, reuse, scope)
  const { seconds } = ctx.opts
  if (kind & TIMED && typeof seconds === 'number') {
    const b = ctx.board
    sig += JSON.stringify([seconds, b.width, b.height, b.animation?.duration])
  }
  return sig
}

/** What every layer's signature drawn in `scope` shares (all of it, but for a timed layer in a timed drawing). */
function scopeSig(ctx: Ctx, reuse: LayerReuse, scope: Scope): string {
  let sig = ctx.scopeSigs.get(scope)
  if (sig === undefined) {
    sig = ctx.reuseSig + JSON.stringify([scope.prefix, scope.overrides.map(o => reuse.idOf(o)), scope.top, scope.comps, scope.at, !!scope.extent])
    ctx.scopeSigs.set(scope, sig)
  }
  return sig
}

/** Lists this long keep their last drawing (LayerReuse.run): a shorter one costs little to look up layer by layer. */
export const RUN_MIN = 64

/**
 * The layers of one list (a group's, or the artboard's), each drawn by renderLayer in order, and their markup joined
 * (null when `joined` is false). In reuse mode a long list keeps its last drawing under `key` (LayerReuse.run): the
 * layers that are still the same objects at its start and at its end take the cache entries they were drawn from
 * then, each with renderLayer's own checks (the budget, the instances, a drawing that filled up or left the layer out)
 * and adding just what a hit adds, in the same order, so the drawing is the same. Only what changed between the two
 * is looked up and drawn layer by layer: a stroke added to a group of 10,000 costs about what it adds.
 */
function renderRun(ctx: Ctx, layers: Layer[], scope: Scope, key: string, joined = true): string | null {
  const reuse = ctx.reuse
  const n = layers.length
  if (!reuse || n < RUN_MIN || typeof ctx.opts.seconds === 'number' || scope.extent) {
    if (!joined) {
      for (const l of layers) renderLayer(ctx, l, scope)
      return null
    }
    return layers.map(l => renderLayer(ctx, l, scope)).join('')
  }
  const sig = scopeSig(ctx, reuse, scope)
  const memo = reuse.run(key)
  const was = memo && memo.sig === sig ? memo : undefined
  // how many layers are the same objects at the start, and then at the end
  let lo = 0
  let hi = 0
  const m = was ? was.layers.length : 0
  if (was) {
    const most = Math.min(n, m)
    while (lo < most && layers[lo] === was.layers[lo]) lo++
    while (hi < most - lo && layers[n - 1 - hi] === was.layers[m - 1 - hi]) hi++
  }
  const parts = ctx.parts
  const partsFrom = parts ? parts.length : 0
  const entries: (ReuseEntry | null)[] = new Array(n)
  const pieces: (string | undefined)[] | null = joined ? new Array(n) : null
  const out: { entry: ReuseEntry | null } = { entry: null }

  /** renderLayer's cache hit for layer i from kept entry e, without looking the layer up; false when it would miss. */
  const hit = (i: number, e: ReuseEntry | null): boolean => {
    if (!e || ctx.full || ctx.failed.has(layers[i]) || ctx.used + e.used > MAX_RENDER_OUTPUT || ctx.instances + e.instances > MAX_INSTANCES) return false
    reuse.stats.hits++
    ctx.used += e.used
    ctx.paintings += e.paintings
    ctx.fragmentElements += e.fragmentElements
    ctx.svgs += e.svgs
    ctx.instances += e.instances
    for (const d of e.downgrades) note(ctx, d)
    if (e.part) parts?.push(e.part)
    entries[i] = e
    return true
  }
  /**
   * The kept entries [a, b) for layers [at, at + b - a), all at once: what layer-by-layer hits would add, when every one
   * of them would hit (none missing or left out, and the budget and the instances hold for the range as a whole, which
   * with no negative entry means they hold at each layer). False (nothing taken) when that can't be told.
   */
  const bulk = (w: RunMemo, a: number, b: number, at: number): boolean => {
    const acc = w.acc
    const A = a * ACC
    const B = b * ACC
    if (!w.nonneg || ctx.full || ctx.failed.size || acc[B + ACC_MISSING] !== acc[A + ACC_MISSING]) return false
    const used = acc[B + ACC_USED] - acc[A + ACC_USED]
    const instances = acc[B + ACC_INSTANCES] - acc[A + ACC_INSTANCES]
    if (ctx.used + used > MAX_RENDER_OUTPUT || ctx.instances + instances > MAX_INSTANCES) return false
    reuse.stats.hits += b - a
    ctx.used += used
    ctx.paintings += acc[B + ACC_PAINTINGS] - acc[A + ACC_PAINTINGS]
    ctx.fragmentElements += acc[B + ACC_FRAGMENTS] - acc[A + ACC_FRAGMENTS]
    ctx.svgs += acc[B + ACC_SVGS] - acc[A + ACC_SVGS]
    ctx.instances += instances
    for (const d of w.downs) if (d >= a && d < b) for (const g of w.entries[d]!.downgrades) note(ctx, g)
    for (let j = a; j < b; j++) {
      const e = w.entries[j]!
      entries[at + j - a] = e
      if (e.part) parts?.push(e.part)
    }
    return true
  }
  const draw = (i: number): void => {
    const html = renderLayer(ctx, layers[i], scope, out)
    entries[i] = out.entry
    if (pieces) pieces[i] = html
  }
  // the start: the kept entries all at once, else layer by layer
  const startBulk = !!was && lo > 0 && bulk(was, 0, lo, 0)
  if (!startBulk) for (let i = 0; i < lo; i++) if (!hit(i, was!.entries[i])) draw(i)
  for (let i = lo; i < n - hi; i++) draw(i)
  if (hi && !bulk(was!, m - hi, m, n - hi)) for (let i = n - hi; i < n; i++) if (!hit(i, was!.entries[i - n + m])) draw(i)

  // the running totals, from the kept ones where the start is the same
  const acc = new Float64Array((n + 1) * ACC)
  let from = 0
  if (startBulk) {
    acc.set(was!.acc.subarray(0, (lo + 1) * ACC))
    from = lo
  }
  // (a start taken all at once had no negative entry)
  let nonneg = true
  const downs: number[] = startBulk ? was!.downs.filter(d => d < lo) : []
  for (let i = from; i < n; i++) {
    const e = entries[i]
    const R = i * ACC
    const S = R + ACC
    if (e) {
      acc[S + ACC_USED] = acc[R + ACC_USED] + e.used
      acc[S + ACC_PAINTINGS] = acc[R + ACC_PAINTINGS] + e.paintings
      acc[S + ACC_FRAGMENTS] = acc[R + ACC_FRAGMENTS] + e.fragmentElements
      acc[S + ACC_SVGS] = acc[R + ACC_SVGS] + e.svgs
      acc[S + ACC_INSTANCES] = acc[R + ACC_INSTANCES] + e.instances
      acc[S + ACC_MISSING] = acc[R + ACC_MISSING]
      acc[S + ACC_PARTS] = acc[R + ACC_PARTS] + (e.part ? 1 : 0)
      if (e.used < 0 || e.instances < 0) nonneg = false
      if (e.downgrades.length) downs.push(i)
    } else {
      for (let k = 0; k < ACC; k++) acc[S + k] = acc[R + k]
      acc[S + ACC_MISSING] += 1
    }
  }

  // partsBox's fold over the list's parts (when it put them in a list of its own), from the kept fold where the start is the same
  let folds: (Box | null)[] | null = null
  if (parts && partsFrom === 0) {
    const keep = startBulk && was!.folds ? acc[lo * ACC + ACC_PARTS] : 0
    folds = keep ? was!.folds!.slice(0, keep) : []
    let box: Box | null | undefined = keep ? folds[keep - 1] : undefined
    for (let k = keep; k < parts.length; k++) {
      const b = parts[k].box
      box = box === null || !b ? null : box ? union(box, b) : b
      folds.push(box)
    }
    ctx.runFold = { parts, count: parts.length, box: folds.length ? folds[folds.length - 1] : null }
  }

  let html: string | null = null
  if (pieces) {
    // a list that only grew at its end: the kept markup, then the new layers' (the rest isn't copied again)
    if (startBulk && lo === m && hi === 0 && was!.html !== null) html = was!.html + pieces.slice(lo).join('')
    else {
      for (let i = 0; i < n; i++) if (pieces[i] === undefined) pieces[i] = entries[i]?.part?.html ?? ''
      html = pieces.join('')
    }
  }
  reuse.setRun(key, { sig, layers: layers.slice(), entries, html, acc, nonneg, downs, folds })
  return html
}

/** The ink of a group's or instance's layers, from their parts, grown by its own effects; null when any is unknown. */
function partsBox(ctx: Ctx, parts: LayerPart[] | undefined, reach: number, m: Matrix): Box | null {
  let box: Box | null = null
  const fold = ctx.runFold
  // the fold renderRun kept for these very parts
  if (parts && fold && fold.parts === parts && fold.count === parts.length) box = fold.box
  else {
    for (const p of parts ?? []) {
      if (!p.box) return null
      box = box ? union(box, p.box) : p.box
    }
  }
  // the effects reach as far in artboard space as the transforms stretch them
  return box && reach ? grow(box, reach * Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]))) : box
}

function drawLayer(ctx: Ctx, src: Layer, scope: Scope, drawn?: { box: Box | null }): string {
  if (ctx.full) return leftOut(ctx, src, OVER_BUDGET)
  const seen = src && typeof src === 'object' ? ctx.failed.get(src) : undefined
  let sig: string | null | undefined
  if (seen) {
    sig = failSig(src, scope)
    if (sig !== null && seen.has(sig)) return leftOut(ctx, src, OVER_BUDGET)
  }
  const before = mark(ctx)
  const out = (reason: string): string => {
    rollBack(ctx, before)
    if (reason === OVER_BUDGET && src && typeof src === 'object') {
      if (sig === undefined) sig = failSig(src, scope)
      if (sig !== null) {
        const sigs = ctx.failed.get(src)
        if (sigs) sigs.add(sig)
        else ctx.failed.set(src, new Set([sig]))
      }
    }
    return leftOut(ctx, src, reason)
  }
  try {
    if (typeof src.id !== 'string') throw new Error('a layer without an id')
    const motion = motionOf(ctx, src)
    const override = overrideIn(scope, src.id)
    const fill = src.type === 'connector' ? undefined : motion?.fill
    const o: Override | undefined = fill === undefined ? override : { ...override, fill: { type: 'color', color: fill } }
    const l = withOverride(src, o)
    const hidden = !l.visible || motion?.hidden
    if (hidden && ctx.opts.mode === 'raster') return ''
    const key = safeId(scope.prefix + l.id)
    if (key.length > MAX_KEY) throw new Error('an id too long to draw with')
    let a = layerAttrs(ctx, key, l.name)
    if (scope.top) a += ' inkscape:groupmode="layer"'
    if (hidden) a += ' display="none"'
    const picture = scope.comps.length ? undefined : ctx.opts.asImage?.get(l.id)
    if (picture) {
      const svg = pictureOf(ctx, l, a, scope, picture, out)
      const back = scope.extent && !hidden && svg ? invert(picture.at ?? scope.at) : null
      if (back) include(scope.extent, mappedBox(picture.box, back))
      if (drawn && !hidden) drawn.box = picture.box
      return svg
    }
    const opacity = Math.min(1, Math.max(0, fin(l.opacity, 1) * (motion?.opacity ?? 1)))
    if (opacity < 1) a += ` opacity="${n(opacity, 3)}"`
    if (BLENDS.has(l.blend)) a += ` style="mix-blend-mode:${l.blend}"`
    const tf = l.type === 'connector' ? '' : drawnTransform(l, motion)
    if (tf) a += ` transform="${tf}"`
    const overrideText = typeof o?.text === 'string' ? o.text : undefined
    const least = leastSize(ctx, l, overrideText)
    if (!spend(ctx, a.length + 8 + least)) return out(OVER_BUDGET)
    ctx.room = MAX_RENDER_OUTPUT - ctx.used + least
    const pts = l.type === 'connector' ? connectorPath(ctx.design, EMPTY_BOARD, l, endsIndex(scope.ends)) : []
    const container = l.type === 'group' || l.type === 'instance'
    const soft = l.type === 'group' && l.clip && (l.maskMode === 'luminance' || l.maskMode === 'alpha')
    const timed = typeof ctx.opts.seconds === 'number'
    const tracked: Extent | undefined = container && (scope.extent || ((soft || timed) && hasEffects(l))) ? {} : undefined
    const matrix = () => parseTransform(tf) ?? IDENTITY
    // (an instance's `at` is read only for its parts' boxes: nothing inside one is drawn as a picture)
    const inside = container
      ? { ...scope, at: mul(scope.at, motion?.matrix ? matrix() : ownMatrix(l)) }
      : scope
    const revealExtent: Extent | undefined = l.type === 'text' && revealEffect(ctx, l) ? {} : undefined
    const revealBody = l.type === 'text' && revealExtent
      ? textSvg(ctx, l, key, ctx.opts.fonts, overrideText, o?.fill ?? undefined, revealExtent)
      : undefined
    let leafExtent: Box | undefined
    const drawnExtent = () => {
      if (container) return tracked?.box
      if (revealExtent) return revealExtent.box
      return leafExtent ??= maskLeafExtent(ctx, l, overrideText, pts, scope.prefix)
    }
    // A tracked container's filter needs the ink its children actually drew, in this container's space.
    const trackedBody = tracked ? content(ctx, l, key, { ...inside, extent: tracked }, o, pts) : undefined
    const fid = filterFor(ctx, l, key, () => (tracked || scope.extent || revealExtent ? drawnExtent() : undefined) ?? extentOf(ctx, l, overrideText, pts, scope.prefix))
    if (fid) a += ` filter="url(#${fid})"`
    const inner = trackedBody ?? revealBody ?? content(ctx, l, key, inside, o, pts)
    // a group's or instance's layers paid for themselves; anything else pays for what it drew beyond its least, or
    // gets back what it was charged and didn't write
    if (l.type !== 'group' && l.type !== 'instance') {
      if (inner.length < least) ctx.used -= least - inner.length
      else if (!spend(ctx, inner.length - least)) return out(OVER_BUDGET)
    }
    if (scope.extent && !hidden && inner) {
      const b = drawnExtent()
      // The rendered transform rounds its pivot, rotation and scale separately.
      if (b) include(scope.extent, mappedBox(fid ? grow(b, effectReach(l)) : b, matrix()))
    }
    if (drawn && !hidden && inner) {
      const m = mul(scope.at, matrix())
      if (container) drawn.box = partsBox(ctx, ctx.parts, fid ? effectReach(l) : 0, m)
      else {
        // a box that can't be measured is unknown; it never stops the layer drawing
        try {
          const b = drawnExtent()
          drawn.box = b ? mappedBox(fid ? grow(b, effectReach(l)) : b, m) : null
        } catch {
          drawn.box = null
        }
      }
    }
    if (l.type === 'group') ctx.groupOpen = `<g ${a}>`
    return `<g ${a}>${inner}</g>`
  } catch (e) {
    return out(e instanceof OverBudget || e instanceof OutlinesTooLong ? OVER_BUDGET : NOT_DRAWN)
  }
}

/** A base64 image data: URL, which holds nothing that needs escaping (escaping megabytes would cost the page). */
const BASE64_URL = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]*$/

/**
 * A layer drawn as a picture of itself (RenderOptions.asImage): its group, with its blend mode, holding an `<image>` at
 * the picture's box in artboard coordinates, its groups' transforms undone so it lands there. The picture already holds
 * the layer's opacity, transform and effects.
 */
function pictureOf(
  ctx: Ctx, l: Layer, attrs: string, scope: Scope, pic: RasterPicture, out: (reason: string) => string
): string {
  let a = attrs
  if (BLENDS.has(l.blend)) a += ` style="mix-blend-mode:${l.blend}"`
  const back = invert(pic.at ?? scope.at)
  const m = back ?? IDENTITY
  // The fitted picture cancels the actual SVG transform, which can need very small coefficients.
  const numbers = pic.at ? m.join(' ') : `${m.slice(0, 4).map(v => n(v, 6)).join(' ')} ${n(m[4])} ${n(m[5])}`
  const tf = m.every((v, i) => v === IDENTITY[i]) ? '' : ` transform="matrix(${numbers})"`
  const href = typeof pic.href === 'string' ? pic.href : ''
  const el = `<g ${a}><image ${boxAttrs(pic.box)}${tf} preserveAspectRatio="none" xlink:href="${BASE64_URL.test(href) ? href : esc(href)}"/></g>`
  if (!back || !spend(ctx, el.length)) return out(back ? OVER_BUDGET : NOT_DRAWN)
  return el
}

function content(ctx: Ctx, l: Layer, key: string, scope: Scope, o: Override | undefined, pts: Point[]): string {
  switch (l.type) {
    case 'rect':
    case 'ellipse':
    case 'line':
    case 'path':
      return shapeEl(ctx, l, key, true)
    case 'text':
      return textSvg(ctx, l, key, ctx.opts.fonts, typeof o?.text === 'string' ? o.text : undefined, o?.fill ?? undefined)
    case 'image':
    case 'paint':
      return imageEl(ctx, l.asset, l.fit, boxOf(l))
    case 'svg':
      // The window only ever draws outside SVG as an image; an export inlines it. Its ids are prefixed s1-, s2-, ...
      // by the order svg layers are drawn: the number ends at the dash, so no two prefixes can run into each other
      // (as layer ids a and a-b would), duplicate layer ids don't matter, and no id the renderer makes starts with s.
      if (ctx.opts.mode === 'export') return exportSvgLayer(ctx, l)
      return imageTag(ctx, boxOf(l), 'none', 'image/svg+xml', svgBytesOf(l))
    case 'group':
      return groupSvg(ctx, l, key, scope)
    case 'instance':
      return instanceSvg(ctx, l, key, scope)
    case 'connector':
      return connectorSvg(ctx, l, key, pts)
  }
  return ''
}

/**
 * An svg layer's fragment inline. Each fragment is cleaned once per drawing (instances of a component share it), and
 * one that can't be converted draws nothing and is listed.
 */
function exportSvgLayer(ctx: Ctx, l: Layer & { type: 'svg' }): string {
  const out = inlineSvg(typeof l.svg === 'string' ? l.svg : '', boxOf(l), `${ctx.idPrefix}s${++ctx.svgs}-`, ctx.svgCache, holderOf(l, 'svg') ?? undefined)
  if (!out) return leftOut(ctx, l, SVG_NOT_CONVERTED)
  if (ctx.opts.counts) ctx.fragmentElements += elementCount(out)
  return out
}

/** A rect, ellipse, line or path element; painted, or bare geometry for a clip path. */
function shapeEl(ctx: Ctx, l: Layer, key: string, paint: boolean, tf = ''): string {
  const b = boxOf(l)
  // a path is drawn translated to its box, and a user-space gradient lives in the path's own space: offset it back
  const pb = l.type === 'path' ? { ...b, x: b.x - fin(l.x, 0), y: b.y - fin(l.y, 0) } : b
  const t = (inner = ''): string => {
    const all = [tf, inner].filter(Boolean).join(' ')
    return all ? ` transform="${all}"` : ''
  }
  /** The shape's element with these paint attributes. */
  const el = (attrs: string, pathData?: string): string => {
    switch (l.type) {
      case 'rect': {
        // one radius draws as a rect, as 1a drew it; corners that differ as a path through the same outline booleans use
        const r = cornerRadii(l)
        if (!uniform(r)) return `<path d="${pathToString(rectSegs(l))}"${t()}${attrs}/>`
        return `<rect ${boxAttrs(b)}${r[0] > 0 ? ` rx="${n(r[0])}" ry="${n(r[0])}"` : ''}${t()}${attrs}/>`
      }
      case 'ellipse':
        return `<ellipse cx="${n(b.x + b.w / 2)}" cy="${n(b.y + b.h / 2)}" rx="${n(b.w / 2)}" ry="${n(b.h / 2)}"${t()}${attrs}/>`
      case 'path':
        return `<path d="${esc(pathData ?? l.d)}"${t(l.x || l.y ? `translate(${n(fin(l.x, 0))} ${n(fin(l.y, 0))})` : '')}${attrs}/>`
    }
    return ''
  }
  const brush = paint ? brushInk(ctx, l, '', key) : undefined
  if (paint && l.stroke?.type === 'along' && isAlongTarget(l, 'stroke')) {
    const along = alongEl(ctx, l, key, el, b, pb, brush)
    if (along !== null) return along
  }
  if (brush && l.type === 'path') {
    const fill = l.fill ? el(paintAttr(ctx, l.fill, 'fill', key, pb)) : ''
    if (brush.outline === '') return fill
    if (brush.load) {
      const s = l.stroke
      if (s && s.type !== 'linear' && s.type !== 'radial') {
        // one group in the stroke's color: everything in it is painted currentColor, white or black
        const c = solid(ctx, s)
        const ink = loadedEls(ctx, key, brush, el, ` fill="${CURRENT}"`, ` stroke="${CURRENT}"`)
        return fill + `<g color="${c.hex}"${c.alpha < 1 ? ` opacity="${n(c.alpha, 3)}"` : ''}>${ink}</g>`
      }
      return fill + `<g>${loadedEls(ctx, key, brush, el, paintAttr(ctx, s, 'fill', key, pb), paintAttr(ctx, s, 'stroke', key, pb))}</g>`
    }
    if (brush.bristle) {
      const s = l.stroke
      if (s && s.type !== 'linear' && s.type !== 'radial') {
        // a see-through color is applied once to the whole ink, so marks over the core don't darken it
        const c = solid(ctx, s)
        const marks = bristleEls(brush.bristle, el, ` fill="${c.hex}"`, ` stroke="${c.hex}"`)
        return fill + (c.alpha < 1 ? `<g opacity="${n(c.alpha, 3)}">${marks}</g>` : marks)
      }
      return fill + bristleEls(brush.bristle, el, paintAttr(ctx, s, 'fill', key, pb), paintAttr(ctx, s, 'stroke', key, pb))
    }
    let attrs = brush.uniformWidth !== undefined
      ? ` fill="none"${paintAttr(ctx, l.stroke, 'stroke', key, pb)} stroke-width="${n(brush.uniformWidth)}" stroke-linecap="round" stroke-linejoin="round"`
      : `${paintAttr(ctx, l.stroke, 'fill', key, pb)} fill-rule="nonzero"`
    if (brush.texture) {
      const ink = brushBounds(brush, l)
      if (ink) {
        const id = nextId(ctx, 'bt', key)
        addDef(ctx, brushTextureFilter(brush.texture, fin(l.strokeWidth, 1), ink, l.id, id))
        attrs += ` filter="url(#${id})"`
      }
    }
    return fill + el(attrs, brush.outline)
  }
  // an inside or outside border: the fill on its own, then the stroke at twice its width through a clip, so half of it
  // shows on the side asked for (R18). Clip paths, never masks, so a PDF keeps it vector.
  const align = paint ? offCenter(l) : null
  if (align) {
    const fill = l.fill ? el(paintAttr(ctx, l.fill, 'fill', key, pb)) : ''
    const clip = borderClip(ctx, l, key, align, pb)
    const border = el(` fill="none"${strokeAttr(ctx, l, key, pb, l.stroke, 1, 2)} clip-path="url(#${clip})"`)
    // the arrowheads reach past the outline, where the clip would cut them: they're drawn by a copy of the path with
    // no paint of its own, outside the clip
    const heads = hasArrow(l) && l.stroke ? el(` fill="none" stroke-width="${n(fin(l.strokeWidth, 1))}"${markerAttrs(ctx, key, solid(ctx, l.stroke).hex, l.arrow)}`) : ''
    return fill + border + heads
  }
  const fill = paint ? paintAttr(ctx, l.fill, 'fill', key, pb) : ''
  const stroke = paint ? strokeAttr(ctx, l, key, pb, l.stroke) : ''
  switch (l.type) {
    case 'rect':
    case 'ellipse':
      return el(fill + stroke)
    case 'path': {
      if (!(stroke && hasArrow(l) && l.stroke)) return el(fill + stroke)
      // an open path stops where its heads begin (arrows.ts); a closed one has no ends to cut
      const ends = arrowEnds(l.arrow)
      const cut = closedPath(l.d) ? null : trimPath(l.d, HEAD_LENGTH * fin(l.strokeWidth, 1), ends.start, ends.end)
      return el(fill + stroke + markerAttrs(ctx, key, solid(ctx, l.stroke).hex, l.arrow, cut ?? undefined), cut?.shape)
    }
    case 'line': {
      // a line runs corner to corner of its box; with no stroke it takes its fill as the stroke
      const ink = l.stroke ?? l.fill
      const s = paint ? strokeAttr(ctx, l, key, b, ink) : ''
      const x = fin(l.x, 0)
      const y = fin(l.y, 0)
      let [x1, y1, x2, y2] = [x, y, x + fin(l.width, 0), y + fin(l.height, 0)]
      let heads = ''
      if (s && ink && hasArrow(l)) {
        const ends = arrowEnds(l.arrow)
        const cut = trimPoints([[x1, y1], [x2, y2]], HEAD_LENGTH * fin(l.strokeWidth, 1), ends.start, ends.end)
        ;[[x1, y1], [x2, y2]] = cut.shape
        heads = markerAttrs(ctx, key, solid(ctx, ink).hex, l.arrow, cut)
      }
      return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}"${t()}${s}${heads}/>`
    }
  }
  return ''
}

/**
 * A loaded brush's ink: its body (its outline, or a bristle-curve's core and marks) painted with `fill` and `stroke`; its
 * ridges stroked with `stroke` and again in white; its grooves in black. The white and black are at the load's
 * opacities. When the body is an outline, it's lb-<key>-<n>, and the ridges and grooves are drawn in one group clipped
 * to it (lc-<key>-<n> in defs, which uses the outline rather than writing it again).
 */
function loadedEls(
  ctx: Ctx, key: string, brush: BrushInk, el: (attrs: string, pathData?: string) => string, fill: string, stroke: string
): string {
  const load = brush.load!
  const attrs = (paint: string) => ` fill="none"${paint} stroke-width="${n(load.markWidth, 3)}" stroke-linecap="round" stroke-linejoin="round"`
  let marks = ''
  if (load.ridges) {
    marks += el(attrs(stroke), load.ridges)
    marks += el(attrs(` stroke="#ffffff" stroke-opacity="${n(load.ridgeOpacity, 3)}"`), load.ridges)
  }
  if (load.grooves) marks += el(attrs(` stroke="#000000" stroke-opacity="${n(load.grooveOpacity, 3)}"`), load.grooves)
  // a bristle-curve's marks stay inside its width on their own
  if (brush.bristle) return bristleEls(brush.bristle, el, fill, stroke) + marks
  const body = nextId(ctx, 'lb', key)
  const clip = nextId(ctx, 'lc', key)
  // (the clip's content is in the group's space, as the outline's own element is: it carries the outline's transform)
  addDef(ctx, `<clipPath id="${clip}"><use xlink:href="#${body}"/></clipPath>`)
  ctx.paintings++ // painted once, for the one group that uses it
  return el(` id="${body}"${fill} fill-rule="nonzero"`, brush.outline) + `<g clip-path="url(#${clip})">${marks}</g>`
}

/** The clip paths in a loaded brush's ink: one when its marks are clipped to its outline (it has one). */
const loadClips = (brush: BrushInk): number => (brush.bristle ? 0 : 1)

/**
 * A bristle-curve stroke's ink: its core filled with `fill`, then one compound path of marks per tone, stroked with
 * `stroke` at the marks' width with round caps and joins.
 */
function bristleEls(ink: BristleInk, el: (attrs: string, pathData?: string) => string, fill: string, stroke: string): string {
  let out = ink.core ? el(`${fill} fill-rule="nonzero"`, ink.core) : ''
  for (const m of ink.marks) {
    out += el(` fill="none"${stroke} stroke-width="${n(ink.markWidth, 3)}" stroke-linecap="round" stroke-linejoin="round"`, m.d)
  }
  return out
}

/**
 * A shape whose stroke changes color along its length (an along paint): its fill on its own, then the stroke's ink (a
 * plain stroke, an aligned border or a brush outline) once in defs as ai-<key>-<n>, painted currentColor, placed once
 * per piece (alongPieces) in that piece's color, clipped to its slab (alongSlab, ac-<key>-<n>). Arrowheads are drawn by
 * unpainted copies of the line: one carrying only marker-start, in the color at the start, and one carrying only
 * marker-end, in the color at the end. Null when the stroke draws nothing, so the shape is drawn as any other.
 */
function alongEl(
  ctx: Ctx, l: Layer, key: string, el: (attrs: string, pathData?: string) => string, b: Box, pb: Box, brush: BrushInk | undefined
): string | null {
  const stops = (l.stroke as Extract<Paint, { type: 'along' }>).stops
  const center = alongCenterline(l)
  if (center === null) return null
  const w = fin(l.strokeWidth, 1)
  const fill = l.type !== 'line' && l.fill ? el(paintAttr(ctx, l.fill, 'fill', key, pb)) : ''
  let ink: string
  /** how far the ink reaches from the centerline */
  let reach: number
  /** clip paths inside the ink, which every piece paints again */
  let clips = 0
  /** an unpainted copy of the line carrying these marker attributes, when it has arrowheads */
  let copy: ((markers: string) => string) | null = null
  let seated = { start: false, end: false }
  const align = offCenter(l)
  if (brush?.load && l.type === 'path') {
    // body, ridges and grooves in one ink, so each piece tones them from its own color
    ink = loadedEls(ctx, key, brush, el, ` fill="${CURRENT}"`, ` stroke="${CURRENT}"`)
    clips = loadClips(brush)
    reach = alongBrushReach(ctx.design.brushes?.find(d => d.id === l.brush), w, l.pressure)
  } else if (brush?.bristle && l.type === 'path') {
    ink = bristleEls(brush.bristle, el, ` fill="${CURRENT}"`, ` stroke="${CURRENT}"`)
    reach = alongBrushReach(ctx.design.brushes?.find(d => d.id === l.brush), w, l.pressure)
  } else if (brush && l.type === 'path') {
    if (brush.outline === '') return fill
    let attrs = brush.uniformWidth !== undefined
      ? ` fill="none" stroke="${CURRENT}" stroke-width="${n(brush.uniformWidth)}" stroke-linecap="round" stroke-linejoin="round"`
      : ` fill="${CURRENT}" fill-rule="nonzero"`
    if (brush.texture) {
      const box = brushBounds(brush, l)
      if (box) {
        const id = nextId(ctx, 'bt', key)
        addDef(ctx, brushTextureFilter(brush.texture, w, box, l.id, id))
        attrs += ` filter="url(#${id})"`
      }
    }
    ink = el(attrs, brush.outline)
    reach = brush.uniformWidth !== undefined
      ? brush.uniformWidth / 2
      : alongBrushReach(ctx.design.brushes?.find(d => d.id === l.brush), w, l.pressure)
    // a texture draws past the ink (a soft edge's fade, bristles' rough edge): every piece keeps all of it, out to
    // where the texture's filter region ends
    if (brush.texture) reach += textureMargin(brush.texture, w)
  } else if (align) {
    const clip = borderClip(ctx, l, key, align, pb)
    clips = 1
    ink = el(` fill="none"${strokeAttr(ctx, l, key, pb, CURRENT, 1, 2)} clip-path="url(#${clip})"`)
    reach = alignedReach(l)
    if (hasArrow(l)) copy = m => el(` fill="none" stroke-width="${n(w)}"${m}`)
  } else {
    const s = strokeAttr(ctx, l, key, l.type === 'line' ? b : pb, CURRENT)
    if (!s) return null
    // a centered stroke's widest reach: a miter's tip (SVG's limit of 4 takes it to twice the width), else a square cap's corner
    reach = !l.join || l.join === 'miter' ? 2 * w : l.cap === 'square' ? w * Math.SQRT1_2 : w / 2
    if (l.type === 'line') {
      const x = fin(l.x, 0)
      const y = fin(l.y, 0)
      let pts: Point[] = [[x, y], [x + fin(l.width, 0), y + fin(l.height, 0)]]
      if (hasArrow(l)) {
        const ends = arrowEnds(l.arrow)
        const cut = trimPoints(pts, HEAD_LENGTH * w, ends.start, ends.end)
        pts = cut.shape
        seated = cut
      }
      const line = (attrs: string): string => `<line x1="${n(pts[0][0])}" y1="${n(pts[0][1])}" x2="${n(pts[1][0])}" y2="${n(pts[1][1])}"${attrs}/>`
      ink = line(s)
      if (hasArrow(l)) copy = m => line(` stroke-width="${n(w)}"${m}`)
    } else {
      // an open path stops where its heads begin (arrows.ts); a closed one has no ends to cut
      let cut: ReturnType<typeof trimPath> | null = null
      if (l.type === 'path' && hasArrow(l)) {
        const ends = arrowEnds(l.arrow)
        cut = closedPath(l.d) ? null : trimPath(l.d, HEAD_LENGTH * w, ends.start, ends.end)
        if (cut) seated = cut
      }
      ink = el(` fill="none"${s}`, cut?.shape)
      if (hasArrow(l)) copy = m => el(` fill="none" stroke-width="${n(w)}"${m}`, cut?.shape)
    }
  }
  if (copy) reach += HEAD_LENGTH * w
  let out = fill + alongPlaced(ctx, key, ink, center, reach, clips, stops)
  if (copy && hasArrow(l)) {
    const ends = arrowEnds(l.arrow)
    if (ends.start) out += copy(markerAttrs(ctx, key, color(alongColor(stops, 0)).hex, 'start', seated))
    if (ends.end) out += copy(markerAttrs(ctx, key, color(alongColor(stops, 1)).hex, 'end', seated))
  }
  return out
}

/**
 * How far an opaque piece's clip runs on past its end, under the next piece (drawn over it): two clips meeting on one
 * edge each soften it, which would leave a faint line across the stroke. A see-through piece doesn't, as the overlap
 * would show.
 */
const ALONG_OVERLAP = 1

/** An along stroke's ink, once in defs, placed once per piece in that piece's color and clipped to its slab. */
function alongPlaced(
  ctx: Ctx, key: string, ink: string, center: string, reach: number, clips: number, stops: Extract<Paint, { type: 'along' }>['stops']
): string {
  const id = nextId(ctx, 'ai', key)
  const def = `<g id="${id}">${ink}</g>`
  addDef(ctx, def)
  const inkElements = elementCount(def)
  const length = alongLength(center)
  const pieces = alongPieces(stops, length)
  let out = ''
  pieces.forEach((p, i) => {
    const c = color(p.color)
    let attrs = ` color="${c.hex}"` + (c.alpha < 1 ? ` opacity="${n(c.alpha, 3)}"` : '')
    // one piece is the whole stroke: it needs no clip
    if (pieces.length > 1) {
      const to = i === pieces.length - 1 || c.alpha < 1 ? p.to : Math.min(length, p.to + ALONG_OVERLAP)
      const slab = alongSlab(center, p.from, to, reach)
      if (!slab) return
      const cid = nextId(ctx, 'ac', key)
      addDef(ctx, `<clipPath id="${cid}"><path d="${slab}"/></clipPath>`)
      ctx.paintings++ // painted once, for the one piece that uses it
      attrs += ` clip-path="url(#${cid})"`
    }
    ctx.paintings += clips
    ctx.useElements += inkElements
    // xlink:href, as the renderer's other references, so SVG 1.1 importers (Illustrator) follow it
    out += `<use xlink:href="#${id}"${attrs}/>`
  })
  // (the ink's own clip counted itself once when it was made)
  if (out) ctx.paintings -= clips
  return out
}

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'inherit', 'initial', 'unset', 'default'])
/** A family as CSS: bare when it's a run of identifiers, quoted otherwise. */
function cssFamily(f: string): string {
  const bare = f.split(' ').every(w => /^-?[A-Za-z_][A-Za-z0-9_-]*$/.test(w)) && !GENERIC_FAMILIES.has(f.toLowerCase())
  return bare ? f : `'${f.replace(/['\\]/g, '\\$&')}'`
}

function revealEffect(ctx: Ctx, l: TextLayer): TextEffect | undefined {
  const fx = l.timing?.text
  if (ctx.opts.mode === 'raster' && typeof ctx.opts.seconds === 'number') return fx
}

function revealTextSvg(
  ctx: Ctx, l: TextLayer, key: string, fonts: FontSource, fx: TextEffect, overrideText: string | undefined,
  fill: Paint | undefined, runs: TextRun[], glyphs: string | null, extent: Extent | undefined
): string {
  const b = boxOf(l)
  const own: Box = { x: 0, y: 0, w: b.w, h: b.h }
  const stroke = strokeAttr(ctx, l, key, own, l.stroke)
  const units = new Map<number, { box: Box; emSize: number; parts: Pick<TextUnit, 'd' | 'run'>[] }>()
  const swap = fx.effect === 'word-swap'
  let count = 0
  if (glyphs !== null) {
    // Saved outlines have no mapping back to the text or runs. Reveal their original geometry as one unit.
    const box = pathBounds(parsePath(glyphs)) ?? own
    units.set(0, { box, emSize: runSize(runs[0]), parts: [{ d: esc(glyphs), run: 0 }] })
    count = 1
  } else {
    const budget = { left: ctx.room, costs: ctx.glyphCosts }
    for (const part of textUnits(l, fonts, swap ? 'word' : fx.by, overrideText, budget)) {
      count = Math.max(count, part.index + 1)
      if (!part.d) continue
      const emSize = runSize(runs[part.run])
      const unit = units.get(part.index)
      if (unit) {
        unit.box = union(unit.box, part.box)
        unit.emSize = Math.max(unit.emSize, emSize)
        unit.parts.push(part)
      } else units.set(part.index, { box: part.box, emSize, parts: [part] })
    }
  }

  const fills = new Map<number, string>()
  const strokeWidth = stroke ? Number(n(fin(l.strokeWidth, 1))) : 0
  const strokePad = strokeWidth * (!l.join || l.join === 'miter' ? 2 : 1)
  const start = l.timing?.start ?? 0
  const seconds = ctx.opts.seconds!
  const selected = swap ? swapWord(count, seconds, start, fx.hold ?? 0.8) : -1
  const svg: string[] = []
  for (const [index, { box, emSize, parts }] of units) {
    const cx = box.x + box.w / 2
    const cy = box.y + box.h / 2
    let x: string
    let y: string
    let scale: string
    let alpha: string
    if (swap) {
      if (index !== selected) continue
      const fit = Math.min(box.w > 0 ? b.w / box.w : Infinity, box.h > 0 ? b.h / box.h : Infinity)
      scale = n(Number.isFinite(fit) ? fit : 1, 8)
      x = n(b.x + b.w / 2 - cx * Number(scale))
      y = n(b.y + b.h / 2 - cy * Number(scale))
      alpha = '1'
    } else {
      const state = unitState(fx, index, seconds, start, emSize)
      x = n(b.x + cx * (1 - state.scale))
      y = n(b.y + cy * (1 - state.scale) + state.dy)
      scale = n(state.scale, 8)
      alpha = n(state.opacity, 3)
    }
    svg.push(`<g transform="translate(${x} ${y}) scale(${scale})" opacity="${alpha}">`)
    for (const part of parts) {
      let paint = fills.get(part.run)
      if (paint === undefined) {
        paint = paintAttr(ctx, fill ?? runs[part.run]?.color ?? l.fill ?? BLACK, 'fill', key, own)
        fills.set(part.run, paint)
      }
      svg.push(`<path d="${part.d}"${paint}${stroke}/>`)
    }
    svg.push('</g>')
    if (extent && Number(alpha) > 0) {
      include(extent, mappedBox(grow(box, strokePad), [Number(scale), 0, 0, Number(scale), Number(x), Number(y)]))
    }
  }
  return svg.join('')
}

/** Text as outlines or live `<text>`. A fill override (from an instance) replaces every run's color. */
function textSvg(
  ctx: Ctx, l: TextLayer, key: string, fonts: FontSource, overrideText?: string, fill?: Paint, extent?: Extent
): string {
  const b = boxOf(l)
  const runs = textRuns(l, overrideText)
  const glyphs = storedGlyphs(fonts, l, overrideText, runs)
  const fx = revealEffect(ctx, l)
  if (fx) return revealTextSvg(ctx, l, key, fonts, fx, overrideText, fill, runs, glyphs, extent)
  const stroke = strokeAttr(ctx, l, key, b, l.stroke)
  const fillOf = (i: number): string => paintAttr(ctx, fill ?? runs[i]?.color ?? l.fill ?? BLACK, 'fill', key, b)
  if (glyphs !== null) {
    const move = b.x || b.y ? ` transform="translate(${n(b.x)} ${n(b.y)})"` : ''
    // the glyphs are drawn translated to the box, so their paints live in the box's own space
    const own: Box = { x: 0, y: 0, w: b.w, h: b.h }
    const paint = paintAttr(ctx, fill ?? runs[0]?.color ?? l.fill ?? BLACK, 'fill', key, own)
    return `<path d="${esc(glyphs)}"${move}${paint}${strokeAttr(ctx, l, key, own, l.stroke)}/>`
  }
  if (drawsOutlines(ctx, l, overrideText)) {
    // built against what the drawing has left, so outlines too long to keep stop as soon as they pass it
    return textPaths(l, fonts, overrideText, 0, 0, { left: ctx.room, costs: ctx.glyphCosts })
      .map(p => `<path d="${p.d}"${fillOf(p.run)}${stroke}/>`)
      .join('')
  }
  const style = (i: number): string => {
    const r = runs[i]
    const family = ctx.opts.fontFamily?.(r.font) ?? String(r.font?.family ?? '')
    let s = ` font-family="${esc(cssFamily(family))}" font-size="${n(runSize(r))}"`
    if (fin(r.font?.weight, 400) !== 400) s += ` font-weight="${n(fin(r.font.weight, 400), 0)}"`
    if (r.font?.style === 'italic') s += ' font-style="italic"'
    if (fin(r.letterSpacing, 0)) s += ` letter-spacing="${n(fin(r.letterSpacing, 0))}"`
    return s + fillOf(i)
  }
  const path = onPathOf(l)
  if (path) {
    // text along a path stays text on a path for Inkscape and Illustrator: the first subpath, moved to the box, in
    // defs, and a textPath pointing at it, one tspan per run on one line (R28). Glyph advances there are the reader's.
    const first = firstSubpath(parsePath(path.d))
    const id = nextId(ctx, 't', key)
    addDef(ctx, `<path id="${id}" d="${pathToString(b.x || b.y ? transformPath(first, translate(b.x, b.y)) : first)}"/>`)
    const at =
      l.align === 'center' ? ' startOffset="50%"' : l.align === 'right' ? ' startOffset="100%"'
        : fin(path.offset, 0) ? ` startOffset="${n(fin(path.offset, 0))}"` : ''
    const anchor = l.align === 'center' ? ' text-anchor="middle"' : l.align === 'right' ? ' text-anchor="end"' : ''
    const spans = runs
      .map((r, i) => (r.text ? `<tspan${style(i)}>${esc(shownText(r, r.text.replace(/\n/g, ' ')))}</tspan>` : ''))
      .join('')
    return `<text xml:space="preserve"${anchor}${stroke}><textPath xlink:href="#${id}"${at}>${spans}</textPath></text>`
  }
  const lines = layoutText(l, fonts, overrideText).lines.map(line => {
    const at = `x="${n(line.x)}" y="${n(line.y)}"`
    // all caps writes the shown text, never CSS text-transform (R27)
    const shown = (s: { run: number; text: string }): string => esc(shownText(runs[s.run], s.text))
    if (line.spans.length === 1) return `<tspan ${at}${style(line.spans[0].run)}>${shown(line.spans[0])}</tspan>`
    const spans = line.spans.map(s => `<tspan x="${n(s.x)}"${style(s.run)}>${shown(s)}</tspan>`).join('')
    return `<tspan ${at}>${spans}</tspan>`
  })
  // underline and strikethrough are rectangles in the run's paint, never CSS text-decoration (R27)
  const rules = decorations(l, fonts, overrideText)
    .map(r => `<rect ${boxAttrs(r.box)}${fillOf(r.run)}${stroke}/>`)
    .join('')
  return `<text xml:space="preserve"${stroke}>${lines.join('')}</text>${rules}`
}

function imageEl(ctx: Ctx, asset: unknown, fit: string | undefined, b: Box): string {
  if (typeof asset !== 'string' || !has(ctx.opts.assets, asset)) return ''
  const bytes = ctx.opts.assets[asset]
  const ext = (/\.([a-z0-9]+)$/i.exec(asset)?.[1] ?? '').toLowerCase()
  const mime = has(MIME, ext) ? MIME[ext] : undefined
  if (!(bytes instanceof Uint8Array) || !mime) return ''
  return imageTag(ctx, b, fit === 'contain' ? 'xMidYMid meet' : fit === 'cover' ? 'xMidYMid slice' : 'none', mime, bytes)
}

/**
 * Children in order. With `clip`, the first visible mask slot supplies the hard clip geometry or the soft mask paint.
 */
function groupSvg(ctx: Ctx, g: Layer & { type: 'group' }, key: string, scope: Scope): string {
  const inner: Scope = { ...scope, top: false }
  const kids = Array.isArray(g.children) ? g.children : []
  const first = kids[0]
  const maskOverride = g.clip && kids.length > 1 ? overrideIn(scope, first.id) : undefined
  const mask = g.clip && kids.length > 1 ? withOverride(first, maskOverride) : null
  const motion = mask?.visible ? motionOf(ctx, mask) : undefined
  if (mask?.visible && !motion?.hidden) {
    if (g.maskMode === 'luminance' || g.maskMode === 'alpha') {
      return softMaskSvg(ctx, g, key, inner, first, kids.slice(1))
    }
    const id = nextId(ctx, 'c', key)
    const maskKey = safeId(scope.prefix + mask.id)
    const least = clipLeast(ctx, mask, typeof maskOverride?.text === 'string' ? maskOverride.text : undefined)
    if (!spend(ctx, least)) throw new OverBudget('The clip mask does not fit.')
    ctx.room = MAX_RENDER_OUTPUT - ctx.used + least
    const holder = `<g ${layerAttrs(ctx, maskKey, mask.name)}><clipPath id="${id}">${clipShape(ctx, mask, maskKey, scope, motion)}</clipPath></g>`
    if (holder.length < least) ctx.used -= least - holder.length
    else if (!spend(ctx, holder.length - least)) throw new OverBudget('The clip mask does not fit.')
    ctx.paintings++ // the clip path is painted once, for the group that uses it
    const clipped = renderRun(ctx, kids.slice(1), inner, `clip:${key}`)!
    const open = holder + `<g clip-path="url(#${id})">`
    ctx.kidsHead = open
    ctx.kidsTail = '</g>'
    return open + clipped + '</g>'
  }
  const html = renderRun(ctx, kids, inner, `group:${key}`)!
  ctx.kidsHead = ''
  ctx.kidsTail = ''
  return html
}

/** Round both edges outward to the renderer's precision. */
function rasterFrame(b: Box): Box {
  const down = (v: number) => Math.floor(v * 100 + 1e-7) / 100
  const up = (v: number) => -down(-v)
  const x = down(b.x)
  const y = down(b.y)
  return { x, y, w: Math.max(0.01, up(b.x + b.w) - x), h: Math.max(0.01, up(b.y + b.h) - y) }
}

const WHITE_MATRIX = '0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0'
const INVERT_MATRIX = '-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0'

function softMaskSvg(
  ctx: Ctx, g: Layer & { type: 'group' }, key: string, scope: Scope, mask: Layer, kids: Layer[]
): string {
  const id = nextId(ctx, 'm', key)
  const maskExtent: Extent = {}
  const maskPaint = renderLayer(ctx, mask, { ...scope, extent: maskExtent })
  if (ctx.full) throw new OverBudget('The soft mask does not fit.')
  const drawn: Extent = {}
  const body = kids.map(l => renderLayer(ctx, l, { ...scope, extent: drawn })).join('')
  const ink = ctx.opts.fitRaster && !g.maskInvert ? intersectBoxes(drawn.box, maskExtent.box) : drawn.box
  include(scope.extent, ink)
  include(drawn, maskExtent.box)
  const b = drawn.box ?? boxOf(g)
  const region = boxAttrs(rasterFrame(b))
  const matrixFilter = (values: string): string => {
    const fid = nextId(ctx, 'f', key)
    addDef(ctx, `<filter id="${fid}" filterUnits="userSpaceOnUse" ${region} color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="${values}"/></filter>`)
    return `<g filter="url(#${fid})">`
  }
  let start = `<mask id="${id}" maskUnits="userSpaceOnUse" ${region}>`
  let end = '</mask>'
  // Whiten before compositing over black. Inverting the opaque composite gives 1 minus the original mask
  // value everywhere, including where the mask was translucent or absent.
  if (g.maskInvert) {
    start += matrixFilter(INVERT_MATRIX) + `<rect ${region} fill="#000000"/>`
    end = '</g>' + end
  }
  if (g.maskMode === 'alpha') {
    start += matrixFilter(WHITE_MATRIX)
    end = '</g>' + end
  } else if (g.maskInvert) {
    start += '<g style="isolation:isolate">'
    end = '</g>' + end
  }
  const open = `<g mask="url(#${id})">`
  if (!spend(ctx, start.length + end.length + open.length + 4)) throw new OverBudget('The soft mask does not fit.')
  if (ctx.opts.counts) ctx.paintings += elementCount(start) + elementCount(maskPaint)
  // The layers inside this definition already paid for their own markup.
  ctx.defs.push(start + maskPaint + end)
  return open + body + '</g>'
}

/** A layer as clip geometry: shapes and text outlines as they are, anything else as its box. */
function clipShape(ctx: Ctx, l: Layer, key: string, scope: Scope, motion?: Motion): string {
  const tf = drawnTransform(l, l.type === 'connector' ? undefined : motion)
  if (l.type === 'rect' || l.type === 'ellipse' || l.type === 'path') return shapeEl(ctx, l, key, false, tf)
  const t = tf ? ` transform="${tf}"` : ''
  if (l.type === 'text') {
    const text = overrideIn(scope, l.id)?.text
    const budget = { left: ctx.room, costs: ctx.glyphCosts }
    return `<path d="${textPaths(l, ctx.opts.fonts, typeof text === 'string' ? text : undefined, 0, 0, budget).map(p => p.d).join('')}"${t}/>`
  }
  return `<rect ${boxAttrs(boxOf(l))}${t}/>`
}

/**
 * The component's root mapped onto the instance box, with overrides by inner layer id. Unknown or cyclic: nothing.
 * Past MAX_INSTANCES expanded in one drawing, an instance is left out and listed.
 */
function instanceSvg(ctx: Ctx, l: Layer & { type: 'instance' }, key: string, scope: Scope): string {
  if (!ctx.comps) {
    ctx.comps = new Map()
    for (const c of Array.isArray(ctx.design.components) ? ctx.design.components : []) if (c && !ctx.comps.has(c.id)) ctx.comps.set(c.id, c)
  }
  const comp = ctx.comps.get(l.component)
  if (!comp?.root || scope.comps.includes(comp.id) || scope.comps.length >= MAX_INSTANCE_DEPTH) return ''
  if (++ctx.instances > MAX_INSTANCES) return leftOut(ctx, l, TOO_MANY_INSTANCES)
  const r = boxOf(comp.root)
  const b = boxOf(l)
  const sx = r.w ? b.w / r.w : 1
  const sy = r.h ? b.h / r.h : 1
  const tf = `translate(${n(b.x)} ${n(b.y)}) scale(${n(sx, 6)} ${n(sy, 6)})` + (r.x || r.y ? ` translate(${n(-r.x)} ${n(-r.y)})` : '')
  let ends = ctx.compEnds.get(comp)
  if (!ends) ctx.compEnds.set(comp, (ends = { layers: [comp.root] }))
  const inner: Scope = {
    prefix: key + '-',
    // the outer instances' overrides win over this one's: looked up in that order, never copied
    overrides: l.overrides && typeof l.overrides === 'object' ? [...scope.overrides, l.overrides] : scope.overrides,
    top: false,
    ends,
    comps: [...scope.comps, comp.id],
    // (nothing inside an instance is drawn as a picture: only its parts' boxes read it)
    at: mul(scope.at, parseTransform(tf) ?? IDENTITY),
    extent: scope.extent ? {} : undefined
  }
  const body = renderLayer(ctx, comp.root, inner)
  if (inner.extent?.box) {
    include(scope.extent, mappedBox(inner.extent.box, parseTransform(tf) ?? IDENTITY))
  }
  return `<g transform="${tf}">${body}</g>`
}

/** The index of where connectors in a scope find their ends, made the first time one is drawn there. */
function endsIndex(ends: Ends): Map<string, Layer> {
  if (!ends.index) ends.index = layerIndex(ends.layers)
  return ends.index
}

/**
 * An arrowhead as m-<key>-<n>, pointing along the line at the end (or back along it at the start). Its tip is at the
 * line's end, or, when `seated`, the line was cut short by the head's length (arrows.ts) and the head's base sits on
 * the new end, so the head reaches back to where the line ended and the stroke never shows beside its point.
 */
function marker(ctx: Ctx, key: string, hex: string, start: boolean, seated: boolean): string {
  const id = nextId(ctx, 'm', key)
  ctx.paintings++ // painted once, at the one end of the line that uses it
  const d = start ? 'M10 0L0 5L10 10Z' : 'M0 0L10 5L0 10Z'
  const refX = start === seated ? 10 : 0
  addDef(
    ctx,
    `<marker id="${id}" viewBox="0 0 10 10" refX="${refX}" refY="5" markerWidth="4" markerHeight="4" ` +
      `markerUnits="strokeWidth" orient="auto"><path d="${d}" fill="${hex}"/></marker>`
  )
  return id
}

/**
 * The marker attributes for an arrow setting (a connector's `end`, `both` or `none`; a line's or path's also `start`):
 * an arrowhead at the end, the start or both, in `ink`. The end's marker is made first. `seated` says which ends were
 * cut short for their head (none: the head's tip is on the end).
 */
function markerAttrs(ctx: Ctx, key: string, ink: string, arrow: unknown, seated = { start: false, end: false }): string {
  let out = ''
  if (arrow === 'end' || arrow === 'both') out += ` marker-end="url(#${marker(ctx, key, ink, false, seated.end)})"`
  if (arrow === 'start' || arrow === 'both') out += ` marker-start="url(#${marker(ctx, key, ink, true, seated.start)})"`
  return out
}

/** The ends of a line or path that carry a head, for an arrow setting. */
const arrowEnds = (arrow: unknown): { start: boolean; end: boolean } => ({
  start: arrow === 'start' || arrow === 'both',
  end: arrow === 'end' || arrow === 'both'
})

/** Whether a line or path draws an arrowhead at either end. */
const hasArrow = (l: Layer): l is Layer & { type: 'line' | 'path'; arrow: 'start' | 'end' | 'both' } =>
  (l.type === 'line' || l.type === 'path') && (l.arrow === 'start' || l.arrow === 'end' || l.arrow === 'both')

function connectorSvg(ctx: Ctx, l: Layer & { type: 'connector' }, key: string, pts: Point[]): string {
  if (pts.length < 2) return ''
  const paint = l.stroke ?? BLACK
  const ink = solid(ctx, paint).hex
  // the line stops where its heads begin, so its stroke never shows beside a point (the route is otherwise the same)
  const ends = arrowEnds(l.arrow)
  const trim = trimPoints(pts, HEAD_LENGTH * fin(l.strokeWidth, CONNECTOR_WIDTH), ends.start, ends.end)
  const markers = markerAttrs(ctx, key, ink, l.arrow, trim)
  const points = trim.shape.map(p => `${n(p[0])},${n(p[1])}`).join(' ')
  let out = `<polyline points="${points}" fill="none"${strokeAttr(ctx, l, key, boundsOf(pts), paint, CONNECTOR_WIDTH)}${markers}/>`
  const label = cleanText(String(l.label ?? '')).trim()
  if (label) {
    const { layer, fonts, rect } = labelParts(ctx, key, label, midpoint(pts), ink)
    out += `<rect ${boxAttrs(rect)} fill="#ffffff"/>` + textSvg(ctx, layer, key, fonts)
  }
  return out
}

/** A connector label: the fallback font at 14 px, centered on the point, and its white backing. */
function labelParts(ctx: Ctx, key: string, label: string, [mx, my]: Point, hex: string): { layer: TextLayer; fonts: FontSource; rect: Box } {
  const fb = ctx.opts.fonts.fallback
  const fonts: FontSource = { fallback: fb, get: () => fb }
  const layer: TextLayer = {
    id: key, name: label, type: 'text', visible: true, locked: false, opacity: 1, blend: 'normal', x: mx, y: my, width: 0,
    height: 0, rotation: 0, scaleX: 1, scaleY: 1, mode: 'point', align: 'center', valign: 'middle',
    runs: [{ text: label, font: { family: fb.family, weight: 400, style: 'normal' }, size: 14, color: { type: 'color', color: hex } }]
  }
  const layout = layoutText(layer, fonts)
  const w = Math.max(0, ...layout.lines.map(l => l.width)) + 8
  const h = layout.height
  return { layer, fonts, rect: { x: mx - w / 2, y: my - h / 2, w, h } }
}

function newCtx(design: Design, board: Artboard, opts: RenderOptions): Ctx {
  // a picture's placement and an isolated layer depend on more than a layer's signature holds: those draw afresh
  const reuse = opts.mode === 'raster' && !opts.asImage && opts.only === undefined ? opts.reuse : undefined
  const id = (o: unknown): number => reuse?.idOf(o) ?? 0
  return {
    design, board, opts, defs: [], ids: new Map(), paints: new Map(), paintLog: [], svgs: 0, fragmentElements: 0, paintings: 0, useElements: 0, used: 0, full: false, instances: 0,
    svgCache: inlineCaches(), listed: new Set(), compEnds: new Map(), room: MAX_RENDER_OUTPUT, failed: new Map(),
    escLens: { d: new WeakMap(), glyphs: new WeakMap() }, glyphCosts: new WeakMap(), idPrefix: idPrefixOf(opts),
    reuse, downs: reuse ? [] : undefined, scopeSigs: new WeakMap(),
    // everything a layer's markup reads beyond the layer and its scope (imageUrl names its pictures); editorReference
    // isn't: only the background reads it (boardBackground), so the thumbnail, drawn without it, keeps the canvas's layers
    reuseSig: reuse
      ? JSON.stringify([
          id(design.styles), id(design.brushes), id(design.components), id(opts.fonts), id(opts.assets), id(opts.imageUrl), opts.mode,
          opts.idPrefix ?? '', typeof opts.seconds === 'number', !!opts.counts
        ])
      : ''
  }
}

/** The artboard's background; one that can't be drawn is left out like a layer (it's listed under the artboard). */
function background(ctx: Ctx, board: Artboard, W: string, H: string): string {
  if (!board.background) return ''
  const before = mark(ctx)
  try {
    const area = { x: 0, y: 0, w: fin(board.width, 0), h: fin(board.height, 0) }
    const bg = `<rect width="${W}" height="${H}"${paintAttr(ctx, board.background, 'fill', safeId('bg-' + plain(board.id)), area)}/>`
    if (spend(ctx, bg.length)) return bg
  } catch {
    // a background that can't be drawn is left out below
  }
  rollBack(ctx, before)
  return leftOut(ctx, board as unknown as Layer, NOT_DRAWN)
}

/**
 * One artboard as a standalone SVG document. Never throws for what its layers hold: a layer that can't be drawn, or
 * doesn't fit in MAX_RENDER_OUTPUT, is left out and listed in opts.downgrades. (validateDesign is what makes a design
 * read from a file safe to give it.)
 */
export function designToSvg(design: Design, artboardId: string, opts: RenderOptions): string {
  if (opts.mode === 'raster' && opts.reuse && opts.only === undefined) {
    const p = designToParts(design, artboardId, opts)
    return p.open + p.background + p.layers.map(l => l.html).join('') + p.close
  }
  const board = artboardOf(design, artboardId)
  const ctx = newCtx(design, board, opts)
  const W = n(fin(board.width, 0))
  const H = n(fin(board.height, 0))
  let vb = opts.viewBox
  let size = opts.size
  const scope: Scope = { prefix: '', overrides: [], top: true, ends: { layers: board.layers }, comps: [], at: IDENTITY }
  let bg = ''
  let body: string
  if (opts.only !== undefined) {
    // the one layer inside its groups' transforms (nothing else of theirs: the page around the picture keeps their
    // opacity, blend and clip), with no background
    const chain = chainTo(board.layers, opts.only)
    if (chain) {
      const layer = chain[chain.length - 1]
      const groups = chain.slice(0, -1)
      const transforms = groups.map(g => {
        const motion = motionOf(ctx, g)
        return { g, tf: drawnTransform(g, motion), moving: !!motion?.matrix }
      })
      const at = transforms.reduce((m, { g, tf, moving }) => mul(m, moving ? parseTransform(tf) ?? IDENTITY : ownMatrix(g)), IDENTITY)
      const extent: Extent | undefined = opts.fitRaster ? {} : undefined
      body = renderLayer(ctx, layer, { ...scope, top: !groups.length, at, extent })
      if (opts.fitRaster) {
        const serialized = transforms.reduce((m, { tf }) => mul(m, parseTransform(tf) ?? IDENTITY), IDENTITY)
        const ink = extent?.box && intersectBoxes(mappedBox(extent.box, serialized), { x: 0, y: 0, w: board.width, h: board.height })
        vb = rasterFrame(ink ?? { x: 0, y: 0, w: 0, h: 0 })
        const fitted = opts.fitRaster(vb, serialized)
        if (!fitted) return ''
        size = fitted
      }
      for (const { tf } of transforms.reverse()) {
        if (tf) body = `<g transform="${tf}">${body}</g>`
      }
    } else body = ''
  } else {
    bg = boardBackground(ctx, board, W, H)
    body = board.layers.map(l => renderLayer(ctx, l, scope)).join('')
  }
  return svgOpen(ctx, W, H, vb, size) + bg + body + '</svg>'
}

/** The artboard's background, and in the editor a reference placed beneath its layers. */
function boardBackground(ctx: Ctx, board: Artboard, W: string, H: string): string {
  const opts = ctx.opts
  let bg = background(ctx, board, W, H)
  const ref = board.reference
  if (opts.mode === 'raster' && opts.editorReference && ref?.placement === 'beneath') {
    const bytes = opts.assets[ref.asset]
    // The editor supplies short blob URLs. An embedded reference in a sampled SVG must fit before encoding it.
    const fits = opts.imageUrl || (bytes && 4 * Math.ceil(bytes.length / 3) < MAX_RENDER_OUTPUT - ctx.used)
    const image = fits && imageEl(ctx, ref.asset, 'contain', { x: 0, y: 0, w: board.width, h: board.height })
    const underlay = image && `<g opacity="${n(ref.opacity)}">${image}</g>`
    if (underlay && spend(ctx, underlay.length)) bg += underlay
    else opts.downgrades?.push({ layer: board.id, name: board.name, reason: 'The reference image could not be drawn.' })
  }
  return bg
}

/** The svg element's opening, with the drawing's definitions; it sets opts.counts, so it comes once all is drawn. */
function svgOpen(ctx: Ctx, W: string, H: string, vb: Box | undefined, size: { width: number; height: number } | undefined): string {
  const opts = ctx.opts
  if (opts.counts) Object.assign(opts.counts, { svg: ctx.svgs, fragmentElements: ctx.fragmentElements, paints: ctx.paintings }, ctx.useElements ? { uses: ctx.useElements } : {})
  const view = vb ? [vb.x, vb.y, vb.w, vb.h].map(v => n(fin(v, 0))).join(' ') : `0 0 ${W} ${H}`
  const shown = size
    ? `width="${n(fin(size.width, 0))}" height="${n(fin(size.height, 0))}"`
    : vb ? `width="${n(fin(vb.w, 0))}" height="${n(fin(vb.h, 0))}"` : `width="${W}" height="${H}"`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ${shown} viewBox="${view}">` +
    (ctx.defs.length ? `<defs>${ctx.defs.join('')}</defs>` : '')
  )
}

/**
 * The whole artboard (opts.only aside) as parts: the svg's opening with the definitions no layer holds, the background,
 * each top layer's part, and the close. Joined they're the drawing designToSvg gives. With opts.reuse (raster), layers
 * drawn before come from it and each layer's part holds its own definitions.
 */
export function designToParts(design: Design, artboardId: string, opts: RenderOptions): BoardParts {
  const board = artboardOf(design, artboardId)
  const ctx = newCtx(design, board, { ...opts, only: undefined })
  const W = n(fin(board.width, 0))
  const H = n(fin(board.height, 0))
  const scope: Scope = { prefix: '', overrides: [], top: true, ends: { layers: board.layers }, comps: [], at: IDENTITY }
  const background = boardBackground(ctx, board, W, H)
  const layers: LayerPart[] = (ctx.parts = [])
  renderRun(ctx, board.layers, scope, `board:${board.id}`, false)
  return { open: svgOpen(ctx, W, H, opts.viewBox, opts.size), background, layers, close: '</svg>' }
}

/** The groups from the artboard down to the layer with this id, and the layer last; null when none has it. */
function chainTo(layers: Layer[], id: string): Layer[] | null {
  for (const l of layers) {
    if (!l || typeof l !== 'object') continue
    if (l.id === id) return [l]
    if (l.type === 'group' && Array.isArray(l.children)) {
      const below = chainTo(l.children, id)
      if (below) return [l, ...below]
    }
  }
  return null
}

/** A layer's own rotation and scale about its box center, as transformOf draws it (scale first, then rotation). */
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

/**
 * Where a layer draws, with its shadows and blur, in artboard coordinates: the area its filter region covers (its drawn
 * extent grown by effectReach) through its own transform and its groups'. A picture of it over this box (RenderOptions
 * only and viewBox) cuts nothing off. Its id is looked for on the artboard; one that isn't there counts as at the top.
 */
export function rasterBox(design: Design, board: Artboard, layer: Layer, fonts: FontSource): Box {
  const ctx = newCtx(design, board, { fonts, assets: {}, mode: 'raster' })
  const pts = layer.type === 'connector' ? connectorPath(design, EMPTY_BOARD, layer, layerIndex(board.layers)) : []
  const area = grow(extentOf(ctx, layer, undefined, pts), effectReach(layer))
  const groups = (chainTo(board.layers, layer.id) ?? [layer]).slice(0, -1)
  const m = mul(groups.reduce((acc, g) => mul(acc, ownMatrix(g)), IDENTITY), ownMatrix(layer))
  const corners: Point[] = [[area.x, area.y], [area.x + area.w, area.y], [area.x, area.y + area.h], [area.x + area.w, area.y + area.h]]
  return boundsOf(corners.map(([x, y]) => apply(m, x, y)))
}

/** One layer as its `<g>`, with any defs it needs inside it. Empty for a hidden layer in raster mode. */
export function layerToSvg(design: Design, layer: Layer, opts: RenderOptions): string {
  let board = design.artboards[0] ?? EMPTY_BOARD
  let top = false
  for (const a of design.artboards) {
    let found = false
    walk(a.layers, l => {
      if (l === layer || l.id === layer.id) found = true
    })
    if (found) {
      board = a
      top = a.layers.some(l => l === layer || l.id === layer.id)
      break
    }
  }
  const ctx = newCtx(design, board, opts)
  const out = renderLayer(ctx, layer, { prefix: '', overrides: [], top, ends: { layers: board.layers }, comps: [], at: IDENTITY })
  if (opts.counts) Object.assign(opts.counts, { svg: ctx.svgs, fragmentElements: ctx.fragmentElements, paints: ctx.paintings }, ctx.useElements ? { uses: ctx.useElements } : {})
  if (!out || !ctx.defs.length) return out
  const at = out.indexOf('>') + 1
  return out.slice(0, at) + `<defs>${ctx.defs.join('')}</defs>` + out.slice(at)
}
