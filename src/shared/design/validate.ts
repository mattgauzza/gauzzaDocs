import { boardRows } from './boardRows'
import { MAX_PAINT_TOTAL, checkStrokes } from './paint'
import { BRUSH_PATH_TOO_LONG, MAX_ART_VARIANTS, MAX_BRUSHES, MAX_BRUSH_PATH, MAX_PRESSURE, NO_BRUSH, checkBrush, clampPressure, isBrushId, isPressure, misplacedFields, withoutMisplaced } from './brushes'
import { ARTBOARD_TOO_LARGE, MAX_ARTBOARD_SIDE } from './model'
import { closedPath, parsePath } from './path'
import { MAX_SVG_BYTES, SVG_TOO_LARGE, cleanSvg } from './svgClean'
import type { Design, Layer, Override, Paint, Timing, TrackProp } from './types'
import { DELTAS } from './draft'

// A design read from a file, checked against the schema in types.ts before anything else touches it. design.json is
// whatever a file holds, so every field this release knows is checked for its type and size, ids are made safe and
// unique, simple slips are repaired, and anything that can't be drawn safely is dropped (and noted) or the file is
// refused. Fields this release doesn't know are kept as they are, so saving never strips what a later release wrote.

/** Most layers one design may hold, counting every artboard and component. */
export const MAX_LAYERS = 100_000
/** Deepest groups may nest. */
export const MAX_DEPTH = 64
export const MAX_COMPONENTS = 10_000
/** Text: most runs in one layer, characters in one layer and characters in the whole design. */
export const MAX_RUNS = 1000
export const MAX_LAYER_TEXT = 100_000
export const MAX_DESIGN_TEXT = 1_000_000
export const MAX_KIT_ITEMS = 10_000
/** Longest a name (or a connector label) may be; longer ones are cut. */
export const MAX_NAME = 1000
/** Coordinates are clamped to +/- this, sizes (width, height, font size, stroke width) to +/- MAX_SIZE, as the ops do. */
export const MAX_COORD = 1e7
export const MAX_DURATION = 600
export const MAX_KEYS = 1000
export const MAX_SIZE = 1e5
/** Most stops a gradient keeps. */
export const MAX_STOPS = 256
/** Most lengths a dash, and points a connector, may hold; reading drops a longer one. */
export const MAX_DASH = 1000
export const MAX_POINTS = 10_000
/** Most shadows one layer holds (R17); reading keeps the first 8. */
export const MAX_SHADOWS = 8
/** A polygon's or star's sides or points (R22). */
export const MAX_SHAPE_COUNT = 100
/** Most guides on one artboard, and columns or rows in one layout grid (R25); reading cuts past them. */
export const MAX_GUIDES = 1000
export const MAX_TRACKS = 1000
/** A layout grid's square size, in px. */
export const MAX_GRID_SIZE = 1000
/** An id: letters, digits, _ and -, at most 64 of them. */
const ID = /^[A-Za-z0-9_-]{1,64}$/
const COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

const TYPES = new Set(['rect', 'ellipse', 'line', 'path', 'text', 'image', 'paint', 'group', 'instance', 'connector', 'svg'])
const DEFAULT_NAMES: Record<string, string> = {
  rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', path: 'Path', text: 'Text', image: 'Image', paint: 'Paint',
  group: 'Group', instance: 'Instance', connector: 'Connector', svg: 'SVG'
}
const BLENDS = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
] as const

/** Throws "This design file is damaged: <reason>." */
function damaged(reason: string): never {
  throw new Error(`This design file is damaged: ${reason}.`)
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
/** A value for a message, never converted with String() (an object's toString could be anything). */
const shown = (v: unknown): string => (typeof v === 'string' ? (v.length > 40 ? v.slice(0, 37) + '...' : v) : typeof v)
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
export const isColor = (v: unknown): v is string => typeof v === 'string' && COLOR.test(v)

/** The largest design.json a design may come to once its repairs are written back (what reading accepts). */
export const MAX_REPAIRED = 64 * 1024 * 1024
export const TOO_LARGE_REPAIRED = 'This design is too large to open (over 64 MB once repaired).'
/** How deep, and how much in all, the values of fields this release doesn't know may be; past it they're dropped. */
export const MAX_UNKNOWN_DEPTH = 32
export const MAX_UNKNOWN_BYTES = 8 * 1024 * 1024
/**
 * Most SVG markup the svg layers of one design may hold; reading drops layers past it, so the ops refuse to go past it
 * (SVG_LAYERS_FULL) and saving refuses a design past it, and a saved design never loses a layer when it's opened.
 */
export const MAX_SVG_MARKUP = 16 * 1024 * 1024
export const SVG_LAYERS_FULL = 'This design already holds 16 MB of SVG layers.'
const SVG_PAST_CAP = 'an SVG layer past 16 MB of SVG in this design (dropped)'

const count = (n: number): string => n.toLocaleString('en-US')
/**
 * Why a design is past what reading accepts, in the words reading refuses it with ("This design file is damaged:
 * <reason>."). The ops and saving check the same limits (pastLimit), so nothing is ever written that can't be read.
 */
export const LIMIT = {
  depth: `groups are nested more than ${MAX_DEPTH} deep`,
  layers: `it has more than ${count(MAX_LAYERS)} layers`,
  components: `it has more than ${count(MAX_COMPONENTS)} components`,
  runs: (layer: string): string => `layer ${layer} has more than ${count(MAX_RUNS)} runs`,
  layerText: (layer: string): string => `layer ${layer} holds more than ${count(MAX_LAYER_TEXT)} characters`,
  overrideText: `an override holds more than ${count(MAX_LAYER_TEXT)} characters`,
  text: `it holds more than ${count(MAX_DESIGN_TEXT)} characters of text`,
  svg: 'its SVG layers come to over 16 MB'
}

/**
 * What reading would cut or drop (noting the repair), refused in these words by the ops and by saving, so a design
 * comes back exactly as it was saved.
 */
export const TOO_LONG = {
  name: `Names can be at most ${count(MAX_NAME)} characters.`,
  label: `Labels can be at most ${count(MAX_NAME)} characters.`,
  stops: `Gradients can have at most ${MAX_STOPS} stops.`,
  dash: `A dash can have at most ${count(MAX_DASH)} lengths.`,
  points: `A connector can have at most ${count(MAX_POINTS)} points.`,
  shadows: `A layer can have at most ${MAX_SHADOWS} shadows.`,
  shape: `shape count must be a whole number from 3 to ${MAX_SHAPE_COUNT}`,
  guides: `An artboard can have at most ${count(MAX_GUIDES)} guides.`,
  tracks: `A layout grid can have at most ${count(MAX_TRACKS)} columns or rows.`,
  keyframes: `A track can have at most ${count(MAX_KEYS)} keyframes.`,
  duration: `An animation duration can be at most ${MAX_DURATION} seconds.`,
  kitItems: `A design can have at most ${count(MAX_KIT_ITEMS)} brand kit links.`,
  brushes: `A design can have at most ${count(MAX_BRUSHES)} brushes.`,
  pressure: `A stroke can have at most ${MAX_PRESSURE} pressure samples.`,
  brushPath: BRUSH_PATH_TOO_LONG
}

// The zip itself: reading refuses one past these before it opens design.json (core/formats/design.ts).
export const MAX_ENTRIES = 10_000
export const MAX_UNCOMPRESSED = 1024 * 1024 * 1024
/** The most design.json may come to; reading refuses more. */
export const MAX_DESIGN_JSON = 64 * 1024 * 1024
export const TOO_MANY_ENTRIES = `This design has too many entries (more than ${count(MAX_ENTRIES)}).`
export const TOO_LARGE_UNCOMPRESSED = 'This design is too large to open (over 1 GB uncompressed).'
/** Reading clamps a layer's width and height to this (as the ops clamp sizes), so a larger box isn't kept as it is. */
export const LAYER_TOO_LARGE = `Layers can be at most ${count(MAX_SIZE)} px per side.`

/**
 * The zip and size limits as an op refuses them: reading's sentences say what a file is, these say what the op would
 * have made of the design.
 */
export const OP_TOO_LARGE = {
  entries: `That would give this design too many entries (more than ${count(MAX_ENTRIES)}).`,
  uncompressed: 'That would make this design too large to open (over 1 GB uncompressed).',
  svgLayer: 'That would add an SVG layer that is too large (over 5 MB).',
  layer: `That would make a layer larger than ${count(MAX_SIZE)} px per side.`
}

/** Whether a shape's count is one reading keeps as it is: a whole number from 3 to 100. */
const goodCount = (c: unknown): boolean => typeof c === 'number' && Number.isInteger(c) && c >= 3 && c <= MAX_SHAPE_COUNT

/** What a design takes of each limit reading enforces, measured as reading measures it. */
interface Usage {
  depth: number; layers: number; components: number; svg: number; side: number
  /** the most runs, and characters, in one text layer (and which), the most in one override, and all text */
  runs: number; runsAt: string; layerText: number; layerTextAt: string; overrideText: number; text: number
  /**
   * How many values reading would drop or cut: svg layers over 5 MB, names and connector labels over 1,000
   * characters, gradients over 256 stops, dashes over 1,000 lengths, connectors over 10,000 points, layer boxes
   * over 100,000 px per side and layers with more than 8 shadows, and shapes with a count reading would round or clamp,
   * artboards with more than 1,000 guides and layout grids with more than 1,000 columns or rows
   */
  bigSvg: number; names: number; labels: number; stops: number; dashes: number; points: number; wide: number; shadows: number; shapes: number
  guides: number; tracks: number; keyframes: number; durations: number; kitItems: number; brushes: number; pressure: number; brushPaths: number
  /** connectors and text layers held, which no limit counts (heldIn) */
  connectors: number; texts: number
}
const noUsage = (): Usage => ({
  depth: 0, layers: 0, components: 0, svg: 0, side: 0, runs: 0, runsAt: '', layerText: 0, layerTextAt: '', overrideText: 0, text: 0,
  bigSvg: 0, names: 0, labels: 0, stops: 0, dashes: 0, points: 0, wide: 0, shadows: 0, shapes: 0, guides: 0, tracks: 0, keyframes: 0, durations: 0, kitItems: 0, brushes: 0, pressure: 0, brushPaths: 0,
  connectors: 0, texts: 0
})

/** Whether `s` comes to more than `most` bytes as UTF-8 (a lone surrogate as the 3 bytes of U+FFFD), without encoding it. */
function utf8Over(s: string, most: number): boolean {
  if (s.length > most) return true
  if (s.length * 3 <= most) return false
  let bytes = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) bytes += 1
    else if (c < 0x800) bytes += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 3
    if (bytes > most) return true
  }
  return false
}

const longName = (v: unknown): boolean => typeof v === 'string' && v.length > MAX_NAME
/** A width or height reading would clamp to +/- 100,000 (a group fitted around layers far apart, say). */
const tooWide = (v: unknown): boolean => typeof v === 'number' && Math.abs(v) > MAX_SIZE
/** A gradient past MAX_STOPS stops (reading keeps only the first 256). */
const manyStops = (p: unknown): boolean => isObj(p) && Array.isArray(p.stops) && p.stops.length > MAX_STOPS

/**
 * Adds what `roots` (top-level layers) and everything inside their groups take to `u`, walked with a stack. It never
 * goes past MAX_LAYERS + 1 layers or MAX_DEPTH + 1 levels, so a walk ends however many layers a design holds, however
 * deep they go, or if a group holds itself: past either limit, the limit is all that matters.
 */
function measure(u: Usage, roots: readonly unknown[]): void {
  const stack: unknown[] = []
  const depths: number[] = []
  for (let i = roots.length - 1; i >= 0; i--) {
    stack.push(roots[i])
    depths.push(1)
  }
  while (stack.length) {
    const l = stack.pop()
    const depth = depths.pop()!
    if (!isObj(l)) continue
    if (++u.layers > MAX_LAYERS) return
    if (depth > u.depth) u.depth = depth
    measureLayer(u, l)
    if (l.type === 'group') {
      const kids = l.children
      if (!Array.isArray(kids) || depth > MAX_DEPTH) continue
      if (u.layers + stack.length + kids.length > MAX_LAYERS) {
        u.layers = MAX_LAYERS + 1
        return
      }
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push(kids[i])
        depths.push(depth + 1)
      }
    }
  }
}

/** What one layer takes of the limits by itself (what's inside a group is its children's). */
function measureLayer(u: Usage, l: Obj): void {
  const id = typeof l.id === 'string' ? l.id.slice(0, 64) : ''
  if (longName(l.name)) u.names++
  if (tooWide(l.width) || tooWide(l.height)) u.wide++
  if (manyStops(l.fill)) u.stops++
  if (manyStops(l.stroke)) u.stops++
  if (Array.isArray(l.dash) && l.dash.length > MAX_DASH) u.dashes++
  if (Array.isArray(l.shadows) && l.shadows.length > MAX_SHADOWS) u.shadows++
  if (isObj(l.timing) && Array.isArray(l.timing.tracks)) {
    for (const track of l.timing.tracks) {
      if (isObj(track) && Array.isArray(track.keys) && track.keys.length > MAX_KEYS) u.keyframes++
    }
  }
  if (l.type === 'path') {
    if (isObj(l.shape) && !goodCount(l.shape.count)) u.shapes++
    if (Array.isArray(l.pressure) && l.pressure.length > MAX_PRESSURE) u.pressure++
  }
  if (l.type === 'group') return
  if (l.type === 'text' && Array.isArray(l.runs)) {
    u.texts++
    if (l.runs.length > u.runs) [u.runs, u.runsAt] = [l.runs.length, id]
    if (l.runs.length > MAX_RUNS) return
    let chars = 0
    for (const r of l.runs) {
      if (!isObj(r)) continue
      if (typeof r.text === 'string') chars += r.text.length
      if (manyStops(r.color)) u.stops++
    }
    if (chars > u.layerText) [u.layerText, u.layerTextAt] = [chars, id]
    u.text += chars
  } else if (l.type === 'instance' && isObj(l.overrides)) {
    for (const o of Object.values(l.overrides)) {
      if (!isObj(o)) continue
      if (manyStops(o.fill)) u.stops++
      if (manyStops(o.stroke)) u.stops++
      if (typeof o.text !== 'string') continue
      if (o.text.length > u.overrideText) u.overrideText = o.text.length
      u.text += o.text.length
    }
  } else if (l.type === 'connector') {
    u.connectors++
    if (longName(l.label)) u.labels++
    if (Array.isArray(l.points) && l.points.length > MAX_POINTS) u.points++
  } else if (l.type === 'svg' && typeof l.svg === 'string') {
    u.svg += l.svg.length
    if (utf8Over(l.svg, MAX_SVG_BYTES)) u.bigSvg++
  }
}

/**
 * What a design takes of each limit: every component's layers and every artboard's, the largest artboard side, and
 * the names of artboards, components, styles and diagrams.
 */
function usageOf(design: Design): Usage {
  return usageWith(design, measure)
}

/** usageOf, with `layers` adding what some top-level layers (and everything inside their groups) take. */
function usageWith(design: Design, layers: (u: Usage, roots: readonly unknown[]) => void): Usage {
  const u = noUsage()
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  u.kitItems = list(design.kit?.items).length
  const brushList = list(design.brushes)
  u.brushes = brushList.length
  for (const brush of brushList.slice(0, MAX_BRUSHES)) {
    if (isObj(brush) && isObj(brush.art) && typeof brush.art.d === 'string') {
      const variants = Array.isArray(brush.art.variants) ? brush.art.variants.slice(0, MAX_ART_VARIANTS + 1) : []
      const length = variants.reduce<number>((sum, v) => sum + (isObj(v) && typeof v.d === 'string' ? v.d.length : 0), brush.art.d.length)
      if (length > MAX_BRUSH_PATH) u.brushPaths++
    }
  }
  const comps = list(design.components)
  u.components = comps.length
  layers(u, comps.map(c => (isObj(c) ? c.root : undefined)))
  for (const c of comps) if (isObj(c) && longName(c.name)) u.names++
  for (const a of list(design.artboards)) {
    if (!isObj(a)) continue
    for (const side of [a.width, a.height]) if (typeof side === 'number' && side > u.side) u.side = side
    if (longName(a.name)) u.names++
    if (isObj(a.animation) && typeof a.animation.duration === 'number' && a.animation.duration > MAX_DURATION) u.durations++
    if (manyStops(a.background)) u.stops++
    if (Array.isArray(a.guides) && a.guides.length > MAX_GUIDES) u.guides++
    if (isObj(a.grid)) for (const t of [a.grid.columns, a.grid.rows]) if (isObj(t) && typeof t.count === 'number' && t.count > MAX_TRACKS) u.tracks++
    for (const d of list(a.diagrams)) if (isObj(d) && longName(d.name)) u.names++
    if (Array.isArray(a.layers)) layers(u, a.layers)
  }
  const styles: Obj = isObj(design.styles) ? design.styles : {}
  for (const s of list(styles.colors)) if (isObj(s) && longName(s.name)) u.names++
  for (const s of list(styles.text)) {
    if (!isObj(s)) continue
    if (longName(s.name)) u.names++
    if (isObj(s.run) && manyStops(s.run.color)) u.stops++
  }
  return u
}

// ---------- usage kept with each layer and layer list ----------
//
// Design objects are never changed in place (an edit makes new ones for what it changes), so what a layer, with all it
// holds, takes of the limits is measured once and kept with it; a layer list an edit made (draft DELTAS) is the list it
// replaced, less what left and plus what joined. Depth is counted from the layer (or list) itself. Totals are exact;
// the largest-one figures (depth, runs, text in one layer or override) never shrink when a layer goes, so they can only
// come out too high, which sends pastLimitKept to the full walk.

const KEPT = new WeakMap<object, Usage>()
const SUMS = [
  'layers', 'svg', 'text', 'bigSvg', 'names', 'labels', 'stops', 'dashes', 'points', 'wide', 'shadows', 'shapes', 'pressure', 'keyframes', 'connectors', 'texts'
] as const
const MOSTS = ['depth', 'runs', 'layerText', 'overrideText'] as const

/** Adds `x` (a list's usage, `deeper` levels below `u`'s top) into `u`, or takes it out (`sign` -1; maxima stay). */
function addUsage(u: Usage, x: Usage, deeper: number, sign = 1): void {
  for (const k of SUMS) u[k] += sign * x[k]
  if (sign < 0) return
  if (x.depth && x.depth + deeper > u.depth) u.depth = x.depth + deeper
  for (const k of MOSTS) if (k !== 'depth' && x[k] > u[k]) u[k] = x[k]
}

function layerUsage(l: unknown): Usage {
  if (!isObj(l)) return noUsage()
  const known = KEPT.get(l)
  if (known) return known
  const u = noUsage()
  u.layers = 1
  u.depth = 1
  measureLayer(u, l)
  if (l.type === 'group' && Array.isArray(l.children)) addUsage(u, listUsage(l.children), 1)
  KEPT.set(l, u)
  return u
}

function listUsage(list: readonly unknown[]): Usage {
  const known = KEPT.get(list)
  if (known) return known
  const delta = DELTAS.get(list)
  const base = delta?.base.deref()
  let u: Usage
  if (delta && base && KEPT.has(base)) {
    u = { ...KEPT.get(base)! }
    for (const x of delta.removed) addUsage(u, layerUsage(x), 0, -1)
    for (const x of delta.added) addUsage(u, layerUsage(x), 0)
  } else {
    u = noUsage()
    for (const x of list) addUsage(u, layerUsage(x), 0)
  }
  KEPT.set(list, u)
  return u
}

/** usageOf from what's kept with each layer list and layer: what an edit didn't change isn't measured again. */
function keptUsage(design: Design): Usage {
  return usageWith(design, (u, roots) => {
    const x = Array.isArray(roots) && (KEPT.has(roots) || DELTAS.has(roots)) ? listUsage(roots) : sumOf(roots)
    addUsage(u, x, 0)
  })
}

const sumOf = (roots: readonly unknown[]): Usage => {
  const u = noUsage()
  for (const x of roots) addUsage(u, layerUsage(x), 0)
  return u
}

/**
 * pastLimit(design, before) for a design an op made, without walking what the op didn't change: when the kept usage is
 * within every limit, so is the design; otherwise (or past the layer or depth limits a walk stops at) pastLimit decides.
 */
export function pastLimitKept(design: Design, before?: Design | Limits): Past | null {
  let now: Usage
  try {
    now = keptUsage(design)
  } catch {
    return pastLimit(design, before)
  }
  if (now.layers > MAX_LAYERS || now.depth > MAX_DEPTH) return pastLimit(design, before)
  for (const c of CHECKS) if ((now[c.key] as number) > c.most) return pastLimit(design, before)
  return null
}

/** How many layers a list holds with everything inside its groups (walk's count), from the kept usage. */
export const layersIn = (list: readonly unknown[]): number => listUsage(list).layers

/** layerCount from the kept usage where it's exact (within the layer and depth limits); else counted. */
export function layerCountKept(design: Design, most = MAX_LAYERS): number {
  try {
    const u = keptUsage(design)
    if (u.layers <= most && u.depth <= MAX_DEPTH) return u.layers
  } catch {
    // counted below
  }
  return layerCount(design, most)
}

/** How many connectors and text layers a design holds (on artboards and in components), from the kept usage. */
export function heldIn(design: Design): { connectors: number; texts: number } {
  try {
    const u = keptUsage(design)
    return { connectors: u.connectors, texts: u.texts }
  } catch {
    return { connectors: 1, texts: 1 }
  }
}

/** What a design took of each limit at some point, to compare a later state with (pastLimit's `before`). */
export interface Limits { usage: Usage }
export const limitsOf = (design: Design): Limits => ({ usage: usageOf(design) })

/** Why a design is past a limit: reading's reason (it refuses the file as damaged), or the sentence everything says it in. */
export interface Past {
  reason: string
  /** past the 16 MB of svg markup, which the ops and saving each word their own way */
  svg: boolean
  /** a limit reading words as a sentence of its own: saving says exactly this, and so do the ops unless `op` is set */
  message?: string
  /** how an op says it, where reading's sentence describes a file rather than what the op would do (OP_TOO_LARGE) */
  op?: string
}

/**
 * Each limit: what it measures, how far it may go, and reading's reason (damage) or sentence for a design past it, with
 * the op's own wording where that differs.
 */
const CHECKS: { key: keyof Usage; most: number; reason?: (u: Usage) => string; message?: string; op?: string }[] = [
  { key: 'depth', most: MAX_DEPTH, reason: () => LIMIT.depth },
  { key: 'layers', most: MAX_LAYERS, reason: () => LIMIT.layers },
  { key: 'components', most: MAX_COMPONENTS, reason: () => LIMIT.components },
  { key: 'runs', most: MAX_RUNS, reason: u => LIMIT.runs(u.runsAt) },
  { key: 'layerText', most: MAX_LAYER_TEXT, reason: u => LIMIT.layerText(u.layerTextAt) },
  { key: 'overrideText', most: MAX_LAYER_TEXT, reason: () => LIMIT.overrideText },
  { key: 'text', most: MAX_DESIGN_TEXT, reason: () => LIMIT.text },
  { key: 'svg', most: MAX_SVG_MARKUP, reason: () => LIMIT.svg },
  { key: 'bigSvg', most: 0, message: SVG_TOO_LARGE, op: OP_TOO_LARGE.svgLayer },
  { key: 'side', most: MAX_ARTBOARD_SIDE, message: ARTBOARD_TOO_LARGE },
  { key: 'wide', most: 0, message: LAYER_TOO_LARGE, op: OP_TOO_LARGE.layer },
  { key: 'names', most: 0, message: TOO_LONG.name },
  { key: 'labels', most: 0, message: TOO_LONG.label },
  { key: 'stops', most: 0, message: TOO_LONG.stops },
  { key: 'dashes', most: 0, message: TOO_LONG.dash },
  { key: 'points', most: 0, message: TOO_LONG.points },
  { key: 'shadows', most: 0, message: TOO_LONG.shadows },
  { key: 'shapes', most: 0, message: TOO_LONG.shape },
  { key: 'guides', most: 0, message: TOO_LONG.guides },
  { key: 'tracks', most: 0, message: TOO_LONG.tracks },
  { key: 'keyframes', most: 0, message: TOO_LONG.keyframes },
  { key: 'durations', most: 0, message: TOO_LONG.duration },
  { key: 'kitItems', most: MAX_KIT_ITEMS, message: TOO_LONG.kitItems },
  { key: 'brushes', most: MAX_BRUSHES, message: TOO_LONG.brushes },
  { key: 'pressure', most: 0, message: TOO_LONG.pressure },
  { key: 'brushPaths', most: 0, message: TOO_LONG.brushPath }
]

/**
 * The first limit reading enforces that `design` is past, or null when it reads back exactly as it is: groups nested
 * past 64, more than 100,000 layers or 10,000 components, a text layer past 1,000 runs or 100,000 characters (an
 * override past 100,000), more than 1,000,000 characters of text, over 16 MB of svg markup (`svg` is then set), all of
 * which reading refuses as damage (`reason`, in its words); and in a sentence of its own (`message`, reading's words
 * where it says one): an artboard over 8192 px, an svg layer over 5 MB, and anything reading would cut, drop or clamp
 * (a name or label over 1,000 characters, a gradient over 256 stops, a dash over 1,000 lengths, a connector over
 * 10,000 points, a layer box over 100,000 px per side, a layer with more than 8 shadows, a shape count that isn't a whole number from 3 to 100, an artboard with more than
 * 1,000 guides, a layout grid with more than 1,000 columns or rows, a track with more than 1,000 keyframes or an
 * animation over 600 seconds). Where `op` is set, an op says that instead. Given `before` (the design an op started from, or what limitsOf measured of it), a limit counts only when
 * `design` takes more of it than `before` did, so an op that doesn't make a design worse (a delete, say) is never
 * refused for what it already was.
 */
export function pastLimit(design: Design, before?: Design | Limits): Past | null {
  const now = usageOf(design)
  let was: Usage | undefined
  for (const c of CHECKS) {
    const v = now[c.key] as number
    if (v <= c.most) continue
    if (before && v <= ((was ??= 'artboards' in before ? usageOf(before) : before.usage)[c.key] as number)) continue
    if (c.message) return { reason: c.message, svg: false, message: c.message, ...(c.op ? { op: c.op } : {}) }
    return { reason: c.reason!(now), svg: c.key === 'svg' }
  }
  return null
}

/** How many layers a design holds, every artboard's and every component's, counted only as far as `most` + 1. */
export function layerCount(design: Design, most = MAX_LAYERS): number {
  const stack: unknown[] = []
  for (const c of Array.isArray(design.components) ? design.components : []) if (isObj(c)) stack.push(c.root)
  for (const a of Array.isArray(design.artboards) ? design.artboards : []) if (isObj(a) && Array.isArray(a.layers)) for (const l of a.layers) stack.push(l)
  let n = 0
  while (stack.length && n <= most) {
    const l = stack.pop()
    if (!isObj(l)) continue
    n++
    if (l.type === 'group' && Array.isArray(l.children)) for (const k of l.children) stack.push(k)
  }
  return n
}

/** What a design's zip holds besides design.json: its assets by path, and its thumbnail's size when there is one. */
export interface Stored {
  assets: Record<string, { byteLength: number } | undefined>
  thumbnail?: number
}

/** The path form of a packed asset (what saving writes into assets/). */
export const ASSET_PATH = /^assets\/[0-9a-f]{64}\.[a-z0-9]+$/

/**
 * Adds to `into` every string in a kept newer-release object (an unknown paint, or an unknown-kind brush) that is an
 * asset path, so saving packs what it points to. Walked with a stack to the depth and size reading kept it within.
 */
function newerAssets(v: unknown, into: (path: string) => void): void {
  const stack: unknown[] = [v]
  while (stack.length) {
    const x = stack.pop()
    if (typeof x === 'string') {
      if (ASSET_PATH.test(x)) into(x)
    } else if (Array.isArray(x)) for (const k of x) stack.push(k)
    else if (isObj(x)) for (const k of Object.keys(x)) stack.push(x[k])
  }
}

/** The asset paths inside a paint kept from a newer release (a color paint holding `unknown`). */
function paintAssets(p: unknown, into: (path: string) => void): void {
  if (isObj(p) && p.type === 'color' && isObj(p.unknown)) newerAssets(p.unknown, into)
}

/** The asset paths a layer's own paints hold: its fill and stroke, its text runs' colors, its overrides' paints. */
function layerPaintAssets(l: Obj, into: (path: string) => void): void {
  paintAssets(l.fill, into)
  paintAssets(l.stroke, into)
  if (l.type === 'text' && Array.isArray(l.runs)) {
    for (const r of l.runs) if (isObj(r)) paintAssets(r.color, into)
  } else if (l.type === 'instance' && isObj(l.overrides)) {
    for (const o of Object.values(l.overrides)) {
      if (!isObj(o)) continue
      paintAssets(o.fill, into)
      paintAssets(o.stroke, into)
    }
  }
}

/** The asset paths in a design's board backgrounds, text styles and unknown-kind brushes (what no layer holds). */
function designPaintAssets(design: Design, into: (path: string) => void): void {
  for (const a of Array.isArray(design.artboards) ? design.artboards : []) if (isObj(a)) paintAssets(a.background, into)
  const styles = isObj(design.styles) && Array.isArray(design.styles.text) ? design.styles.text : []
  for (const s of styles) if (isObj(s) && isObj(s.run)) paintAssets(s.run.color, into)
  for (const b of Array.isArray(design.brushes) ? design.brushes : []) if (isObj(b) && b.unknownKind === true) newerAssets(b, into)
}

/**
 * Every asset a design points to (what saving writes into assets/): images, packed fonts, instances' image overrides
 * and text styles' fonts. Walked with a stack, and never past MAX_LAYERS + 1 layers, so a group that holds itself ends it.
 */
export function assetRefs(design: Design, withNewer = true): Set<string> {
  const refs = new Set<string>()
  const stack: unknown[] = []
  for (const c of Array.isArray(design.components) ? design.components : []) if (isObj(c)) stack.push(c.root)
  for (const a of Array.isArray(design.artboards) ? design.artboards : []) {
    if (!isObj(a)) continue
    if (isObj(a.reference) && typeof a.reference.asset === 'string') refs.add(a.reference.asset)
    if (Array.isArray(a.layers)) for (const l of a.layers) stack.push(l)
  }
  const fontAsset = (r: unknown): void => {
    if (isObj(r) && isObj(r.font) && typeof r.font.asset === 'string') refs.add(r.font.asset)
  }
  for (let seen = 0; stack.length && seen <= MAX_LAYERS; seen++) {
    const l = stack.pop()
    if (!isObj(l)) continue
    if (withNewer) layerPaintAssets(l, p => refs.add(p))
    if ((l.type === 'image' || l.type === 'paint') && typeof l.asset === 'string') refs.add(l.asset)
    else if (l.type === 'text' && Array.isArray(l.runs)) for (const r of l.runs) fontAsset(r)
    else if (l.type === 'instance' && isObj(l.overrides)) {
      for (const o of Object.values(l.overrides)) if (isObj(o) && typeof o.asset === 'string') refs.add(o.asset)
    } else if (l.type === 'group' && Array.isArray(l.children)) for (const k of l.children) stack.push(k)
  }
  const styles = isObj(design.styles) && Array.isArray(design.styles.text) ? design.styles.text : []
  for (const s of styles) if (isObj(s)) fontAsset(s.run)
  if (withNewer) designPaintAssets(design, p => refs.add(p))
  return refs
}

/** design.json's size in UTF-8 bytes; MAX_DESIGN_JSON when it can't be written at all (saving says why). */
function jsonBytes(design: Design): number {
  let json: string
  try {
    json = JSON.stringify(design)
  } catch {
    return MAX_DESIGN_JSON
  }
  let bytes = json.length
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i)
    // JSON.stringify escapes lone surrogates, so every surrogate here is half of a pair: 4 bytes for its 2 units
    if (c >= 0x80) bytes += c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 1 : 2
  }
  return bytes
}

/** How many entries, and bytes uncompressed, a design's zip comes to. */
function zipUsage(design: Design, stored: Stored, json: number | undefined, exact: boolean): { entries: number; bytes: number } {
  zipWalks.count++
  const refs = assetRefs(design)
  let bytes = (stored.thumbnail ?? 0) + (json ?? jsonBytes(design))
  for (const r of refs) if (Object.prototype.hasOwnProperty.call(stored.assets, r)) bytes += stored.assets[r]?.byteLength ?? 0
  // design.json, the assets/ folder JSZip writes when there are assets, and the thumbnail
  const thumbnail = exact ? (stored.thumbnail === undefined ? 0 : 1) : 1
  return { entries: refs.size + 1 + (refs.size ? 1 : 0) + thumbnail, bytes }
}

/**
 * The zip's own limits, which reading checks before it opens design.json, in reading's words: at most 10,000 entries
 * (design.json, the thumbnail, the assets/ folder and each asset the design points to) and 1 GB uncompressed (all of
 * them). Saving gives `json` (design.json's size in UTF-8 bytes) and counts a thumbnail only when there is one; an op
 * counts one either way (the app adds one on its next save), and measures design.json only when everything else comes
 * within 64 MB of 1 GB. Given `before`, a limit counts only when the zip comes to more of it than it did.
 */
export function pastZipLimit(design: Design, stored: Stored, opts: { json?: number; before?: { design: Design; stored: Stored } } = {}): Past | null {
  const exact = opts.json !== undefined
  // the most it could come to: every asset held, whether the design points to it or not, and design.json at its largest
  const held = Object.keys(stored.assets)
  let most = (stored.thumbnail ?? 0) + (opts.json ?? MAX_DESIGN_JSON)
  for (const k of held) most += stored.assets[k]?.byteLength ?? 0
  if (held.length + 3 <= MAX_ENTRIES && most <= MAX_UNCOMPRESSED) return null
  const now = zipUsage(design, stored, opts.json, exact)
  let was: { entries: number; bytes: number } | undefined
  const before = opts.before
  const grew = (k: 'entries' | 'bytes'): boolean => !before || now[k] > (was ??= zipUsage(before.design, before.stored, undefined, exact))[k]
  if (now.entries > MAX_ENTRIES && grew('entries')) return { reason: TOO_MANY_ENTRIES, svg: false, message: TOO_MANY_ENTRIES, op: OP_TOO_LARGE.entries }
  if (now.bytes > MAX_UNCOMPRESSED && grew('bytes')) {
    return { reason: TOO_LARGE_UNCOMPRESSED, svg: false, message: TOO_LARGE_UNCOMPRESSED, op: OP_TOO_LARGE.uncompressed }
  }
  return null
}

// ---------- the zip's totals kept with each layer and layer list ----------
//
// What a layer (with all it holds) adds to the zip, kept with it like its usage: the assets it points to (how many
// times each) and its size in design.json. A layer list an edit made (draft DELTAS) is the list it replaced, less what
// left and plus what joined. JSON's size adds up piece by piece: a list is its brackets, its items and a comma between
// each two, and a group is itself with no children plus its children's list.

/** How many times zipUsage measured a whole design, for tests that check an edit doesn't. */
export const zipWalks = { count: 0 }

interface ZipKept { refs: Map<string, number>; json: number }
interface ListZip { refs: Map<string, number>; json: number; items: number }
const NO_REFS: Map<string, number> = new Map()
const KEPT_ZIP = new WeakMap<object, ZipKept | ListZip>()

/** UTF-8 bytes of a JSON text, as jsonBytes counts them. */
function utf8Json(json: string): number {
  let bytes = json.length
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i)
    if (c >= 0x80) bytes += c < 0x800 || (c >= 0xd800 && c <= 0xdfff) ? 1 : 2
  }
  return bytes
}

/** JSON's size of a value, in UTF-8 bytes (a value JSON leaves out, in a list, is written as null). */
const sizeOf = (v: unknown): number => utf8Json(JSON.stringify(v) ?? 'null')

function addRefs(into: Map<string, number>, from: Map<string, number>, sign: 1 | -1): void {
  for (const [r, n] of from) {
    const now = (into.get(r) ?? 0) + sign * n
    if (now) into.set(r, now)
    else into.delete(r)
  }
}

function layerZip(l: unknown): ZipKept {
  if (!isObj(l)) return { refs: NO_REFS, json: sizeOf(l) }
  const known = KEPT_ZIP.get(l) as ZipKept | undefined
  if (known) return known
  const own = new Map<string, number>()
  const ref = (r: unknown): void => {
    if (typeof r === 'string') own.set(r, (own.get(r) ?? 0) + 1)
  }
  let json: number
  layerPaintAssets(l, ref)
  if ((l.type === 'image' || l.type === 'paint') && typeof l.asset === 'string') ref(l.asset)
  else if (l.type === 'text' && Array.isArray(l.runs)) {
    for (const r of l.runs) if (isObj(r) && isObj(r.font)) ref(r.font.asset)
  } else if (l.type === 'instance' && isObj(l.overrides)) {
    for (const o of Object.values(l.overrides)) if (isObj(o)) ref(o.asset)
  }
  if (l.type === 'group' && Array.isArray(l.children)) {
    const kids = listZip(l.children)
    addRefs(own, kids.refs, 1)
    json = sizeOf({ ...l, children: [] }) - 2 + listJson(kids)
  } else json = sizeOf(l)
  const kept = { refs: own.size ? own : NO_REFS, json }
  KEPT_ZIP.set(l, kept)
  return kept
}

const listJson = (k: ListZip): number => 2 + k.json + Math.max(0, k.items - 1)

function listZip(list: readonly unknown[]): ListZip {
  const known = KEPT_ZIP.get(list) as ListZip | undefined
  if (known) return known
  const delta = DELTAS.get(list)
  const base = delta?.base.deref()
  const was = base && (KEPT_ZIP.get(base) as ListZip | undefined)
  let k: ListZip
  if (delta && was) {
    const refs = new Map(was.refs)
    let json = was.json
    for (const x of delta.removed) {
      const z = layerZip(x)
      addRefs(refs, z.refs, -1)
      json -= z.json
    }
    for (const x of delta.added) {
      const z = layerZip(x)
      addRefs(refs, z.refs, 1)
      json += z.json
    }
    k = { refs: refs.size ? refs : NO_REFS, json, items: list.length }
  } else {
    const refs = new Map<string, number>()
    let json = 0
    for (const x of list) {
      const z = layerZip(x)
      addRefs(refs, z.refs, 1)
      json += z.json
    }
    k = { refs: refs.size ? refs : NO_REFS, json, items: list.length }
  }
  KEPT_ZIP.set(list, k)
  return k
}

/** The assets a design points to and design.json's size, from what's kept with its layers (zipUsage's walk, kept). */
export function keptZip(design: Design): { refs: Set<string>; json: number } {
  const refs = new Set<string>()
  const take = (m: Map<string, number>): void => {
    for (const r of m.keys()) refs.add(r)
  }
  const fontAsset = (r: unknown): void => {
    if (isObj(r) && isObj(r.font) && typeof r.font.asset === 'string') refs.add(r.font.asset)
  }
  const top: Obj = { ...design }
  let json = 0
  if (Array.isArray(design.artboards)) {
    top.artboards = []
    let items = 0
    for (const a of design.artboards) {
      items++
      if (!isObj(a) || !Array.isArray(a.layers)) {
        json += sizeOf(a)
        continue
      }
      if (isObj(a.reference) && typeof a.reference.asset === 'string') refs.add(a.reference.asset)
      const layers = listZip(a.layers)
      take(layers.refs)
      json += sizeOf({ ...a, layers: [] }) - 2 + listJson(layers)
    }
    // the list's brackets are in `top`'s own size: its items and the commas between them
    json += Math.max(0, items - 1)
  }
  if (Array.isArray(design.components)) {
    top.components = []
    let items = 0
    for (const c of design.components) {
      items++
      if (!isObj(c) || !isObj(c.root)) {
        json += sizeOf(c)
        continue
      }
      const root = layerZip(c.root)
      take(root.refs)
      json += sizeOf({ ...c, root: null }) - 4 + root.json
    }
    // the list's brackets are in `top`'s own size: its items and the commas between them
    json += Math.max(0, items - 1)
  }
  const styles = isObj(design.styles) && Array.isArray(design.styles.text) ? design.styles.text : []
  for (const s of styles) if (isObj(s)) fontAsset(s.run)
  designPaintAssets(design, p => refs.add(p))
  json += sizeOf(top)
  return { refs, json }
}

/**
 * pastZipLimit(design, stored, { before }) for a design an op made, without walking what the op didn't change: when
 * the kept totals are within both limits, so is the design; otherwise pastZipLimit decides, exactly as before.
 */
export function pastZipLimitKept(design: Design, stored: Stored, opts: { before?: { design: Design; stored: Stored } } = {}): Past | null {
  const held = Object.keys(stored.assets)
  let most = (stored.thumbnail ?? 0) + MAX_DESIGN_JSON
  for (const k of held) most += stored.assets[k]?.byteLength ?? 0
  if (held.length + 3 <= MAX_ENTRIES && most <= MAX_UNCOMPRESSED) return null
  let kept: { refs: Set<string>; json: number }
  try {
    kept = keptZip(design)
  } catch {
    return pastZipLimit(design, stored, opts)
  }
  // as zipUsage counts for an op: design.json, the assets/ folder when there are assets, and a thumbnail either way
  const entries = kept.refs.size + 1 + (kept.refs.size ? 1 : 0) + 1
  let bytes = (stored.thumbnail ?? 0) + kept.json
  for (const r of kept.refs) if (Object.prototype.hasOwnProperty.call(stored.assets, r)) bytes += stored.assets[r]?.byteLength ?? 0
  if (entries <= MAX_ENTRIES && bytes <= MAX_UNCOMPRESSED) return null
  return pastZipLimit(design, stored, opts)
}

/** The SVG markup some layers hold, with everything inside their groups, counted as reading counts it. */
export function svgMarkupIn(layers: readonly unknown[]): number {
  const u = noUsage()
  measure(u, layers)
  return u.svg
}

/** The SVG markup a design's svg layers hold between them, on every artboard and in every component. */
export function svgMarkupOf(design: Design): number {
  return usageOf(design).svg
}
/** Most different notes kept; past it they're counted as "and N more". */
const MAX_NOTES = 200

const keys = (s: string): Set<string> => new Set(s.split(' '))
// cap and join (R20) are keys 0.2.0 doesn't check, on every kind that strokes, so an older build keeps them as they are
// shadows (R17) too: 0.2.0 keeps the list as an unknown key, and draws the layer without it
const BASE_KEYS = 'id name type visible locked opacity blend x y width height rotation scaleX scaleY fill stroke strokeWidth dash radius shadow blur timing cap join shadows'
/**
 * The fields this release checks, by kind of object: each is checked for its type (and bounded) wherever an object of
 * that kind is read. A field the kind doesn't list, including one another kind uses (a color paint's `stops`, a text
 * style's run `text`), is kept as it is within the unknown bounds, since nothing here checks it.
 */
const KNOWN: Record<string, Set<string>> = {
  // textAsOutlines (Task 15): a key 0.2.0 keeps as unknown
  design: keys('format id artboards components styles kit thumbnailStale textAsOutlines boardRows brushes'),
  brush: keys('id name kind taper nib art pressure bristle load'),
  brushBristle: keys('density length coverage edge'),
  brushLoad: keys('ridges grooves'),
  brushTaper: keys('start end min'),
  brushNib: keys('angle roundness'),
  brushArt: keys('d width height'),
  // guides and grid (R25): keys 0.2.0 keeps as unknown, so an older build keeps them as they are
  artboard: keys('id name width height background layers animation diagrams guides grid reference link feeds'),
  boardLink: keys('path artboard name here there'),
  reference: keys('asset placement opacity'),
  guide: keys('axis at'),
  layoutGrid: keys('size columns rows color'),
  gridTrack: keys('count gutter margin'),
  component: keys('id name root'),
  // radii: per-corner radius (R16), a key 0.2.0 doesn't check, so an older build keeps it as it is
  // strokeAlign: border alignment (R18), on the shapes that have an inside, also new to 0.2.0
  // arrow on lines and paths, and a path's shape (R21, R22): more keys 0.2.0 keeps as unknown, so it opens these files
  rect: keys(`${BASE_KEYS} radii strokeAlign`), ellipse: keys(`${BASE_KEYS} strokeAlign`), line: keys(`${BASE_KEYS} arrow`),
  path: keys(`${BASE_KEYS} d strokeAlign arrow shape brush pressure`),
  // onPath: text along a path (R28), a key 0.2.0 keeps as unknown (it draws such text as plain point text)
  text: keys(`${BASE_KEYS} runs mode align valign outlines glyphs missingFont onPath`),
  onPath: keys('d offset'),
  image: keys(`${BASE_KEYS} asset fit`), paint: keys(`${BASE_KEYS} asset fit ground passes`),
  group: keys(`${BASE_KEYS} children clip maskMode maskInvert`),
  instance: keys(`${BASE_KEYS} component overrides`),
  connector: keys(`${BASE_KEYS} from to label route arrow points`),
  svg: keys(`${BASE_KEYS} svg`),
  run: keys('text font size color letterSpacing lineHeight'),
  // a text style's run has no text of its own
  styleRun: keys('font size color letterSpacing lineHeight'),
  font: keys('family weight style postscript asset'),
  // each kind of paint checks only its own fields
  colorPaint: keys('type color'),
  stylePaint: keys('type ref'),
  gradient: keys('type stops angle'),
  stop: keys('offset color'),
  // d: a path part's data (a diagram node's icon, R9), a key 0.2.0 keeps as unknown
  override: keys('text fill stroke visible asset d'),
  end: keys('layer side'),
  // inner and spread (R17): 0.2.0 keeps them on a shadow as unknown keys
  shadow: keys('x y blur color inner spread'),
  timing: keys('start end in out inLength outLength tracks text'),
  track: keys('prop keys'),
  keyframe: keys('at value ease'),
  textEffect: keys('by effect stagger length hold'),
  animation: keys('duration fps loop'),
  // direction, spacing, nodeComponent and layer aren't read here: they're kept like unknown fields, within the same bounds
  // iconComponent (Ruling 29) is checked: it must name a component, else it's dropped
  diagram: keys('name nodes links containers iconComponent'),
  // a part's layer is checked only when it's text (a reference to follow); otherwise it's kept like an unknown field
  diagramPart: keys('layer'),
  styles: keys('colors text'),
  colorStyle: keys('name color id'),
  textStyle: keys('name run id'),
  kit: keys('kitId items'),
  kitItem: keys('itemId name kind local ids byName')
}
const NONE = new Set<string>()
const NEWER_NOTE = "This design uses brushes or paints from a newer gauzzaDocs. They're drawn simply here and kept when you save."

/**
 * A copy of what the file holds for an object of kind `kind`, so the checked fields can be set over it. Fields this
 * release doesn't know are kept as they are (a later release may have written them), as long as each is at most 32
 * levels deep and they come to at most 8 MB in the whole design; past that they're dropped with a note. A kind KNOWN
 * doesn't list ('unchecked') checks nothing, so every field of it goes through those bounds. A `__proto__` key is never
 * kept: it's never data.
 */
function kept(o: Obj, kind: string, r: Reader): Obj {
  const known = Object.prototype.hasOwnProperty.call(KNOWN, kind) ? KNOWN[kind] : NONE
  const out: Obj = {}
  // Saving checks this release's schema. The reader's document-wide extension budget still applies on opening.
  if (r.knownOnly) {
    for (const k of known) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k]
    return out
  }
  for (const k of Object.keys(o)) {
    if (k === '__proto__') continue
    if (!known.has(k) && !r.keepUnknown(o[k], k.length + 4)) continue
    out[k] = o[k]
  }
  return out
}

/**
 * Ids as they're read: the first holder of a valid id keeps it; others get a new one made from it. `raw` maps an id as
 * the file wrote it to the ids it became, for ids of at most 64 characters: a longer one is never a valid id, so it's
 * renamed and nothing follows it (and V8 hashes a string over 16,383 characters by its length alone, so long keys of
 * one length would share one bucket).
 */
interface Scope { raw: Map<string, string[]>; ids: Set<string> }
const MAX_ID = 64
const newScope = (): Scope => ({ raw: new Map(), ids: new Set() })

class Reader {
  notes = new Map<string, number>()
  /** notes past MAX_NOTES different ones, counted */
  moreNotes = 0
  /** every id the file names, so a new id never takes one a later layer holds */
  reserved = new Set<string>()
  taken = new Set<string>()
  /** for each base a renamed id is made from, the next number to try, so renaming stays linear */
  nextNumber = new Map<string, number>()
  layers = 0
  text = 0
  /** svg markup read as written (bounding the cleaning work), and kept once cleaned */
  svgSource = 0
  svgMarkup = 0
  /** what the repaired design.json is estimated to come to: what was read, plus every default written back */
  size: number
  /** what the values of unknown fields kept so far come to */
  unknownBytes = 0
  /** references settled once every id is known */
  ends: { end: Obj; scope: Scope }[] = []
  instances: { layer: Obj; raw: unknown }[] = []
  componentScopes = new Map<string, Scope>()
  componentIds = newScope()

  constructor(size: number, private readonly rejectRepair?: (message: string) => never, readonly knownOnly = false) {
    this.size = size
  }

  private newer = false

  /** The note for paints and brushes from a newer release: once per file, however many there are. */
  noteNewer(): void {
    if (this.newer) return
    this.newer = true
    this.note(NEWER_NOTE)
  }

  note(s: string): void {
    this.rejectRepair?.(s)
    const n = this.notes.get(s)
    if (n !== undefined) this.notes.set(s, n + 1)
    else if (this.notes.size < MAX_NOTES) this.notes.set(s, 1)
    else this.moreNotes++
  }

  /** Counts what a repair writes back; past MAX_REPAIRED the design is refused. */
  grow(bytes: number): void {
    if ((this.size += bytes) > MAX_REPAIRED) throw new Error(TOO_LARGE_REPAIRED)
  }

  /**
   * Whether an unknown field can be kept: its value at most 32 levels deep, and it (`key` bytes for its name, then
   * its value) within what's left of the 8 MB.
   *
   * The value is walked one child at a time, keeping only the path down to where it is (at most 32 lists or objects,
   * each with where it's up to), and what's counted is checked against what's left before each step: a list's length
   * is counted (a comma per item) before any of its items is looked at, and an object's keys one by one. So a value far
   * past 8 MB is dropped after about 8 MB of looking, with nothing held for the rest of it.
   */
  keepUnknown(v: unknown, key = 0): boolean {
    const left = MAX_UNKNOWN_BYTES - this.unknownBytes
    let bytes = key
    // the lists and objects being walked: each with its keys (objects), the next child and its depth
    const path: { list?: unknown[]; obj?: Obj; keys?: string[]; next: number; depth: number }[] = []
    /** Counts one value at `depth`; a list or object with something in it is then walked. False when it can't be kept. */
    const count = (x: unknown, depth: number): boolean => {
      if (typeof x === 'string') bytes += x.length + 2
      else if (Array.isArray(x)) {
        if (depth >= MAX_UNKNOWN_DEPTH && x.length) return false
        bytes += 2 + x.length
        if (bytes <= left && x.length) path.push({ list: x, next: 0, depth })
      } else if (x && typeof x === 'object') {
        bytes += 2
        if (bytes > left) return false
        const ks = Object.keys(x)
        if (depth >= MAX_UNKNOWN_DEPTH && ks.length) return false
        if (ks.length) path.push({ obj: x as Obj, keys: ks, next: 0, depth })
      } else bytes += 8
      return bytes <= left
    }
    if (!count(v, 1)) return this.dropUnknown()
    while (path.length) {
      const at = path[path.length - 1]
      let child: unknown
      if (at.keys) {
        if (at.next >= at.keys.length) {
          path.pop()
          continue
        }
        const k = at.keys[at.next++]
        bytes += k.length + 4
        child = at.obj![k]
      } else {
        if (at.next >= at.list!.length) {
          path.pop()
          continue
        }
        child = at.list![at.next++]
      }
      if (!count(child, at.depth + 1)) return this.dropUnknown()
    }
    this.unknownBytes += bytes
    return true
  }

  private dropUnknown(): false {
    this.note(`a field this release doesn't know, nested past ${MAX_UNKNOWN_DEPTH} levels or past 8 MB of such fields (dropped)`)
    return false
  }

  /** A safe, unique id for something that holds `raw`, recorded in `scope` so references to `raw` can follow it. */
  id(raw: unknown, scope?: Scope): string {
    let id: string
    if (typeof raw === 'string' && ID.test(raw) && !this.taken.has(raw)) id = raw
    else {
      this.note(typeof raw === 'string' && ID.test(raw) ? 'a repeated id (renamed)' : 'an id that was not valid (renamed)')
      // cut first, then replace (one character for one, so the same as the other way round, without reading a long id)
      const base = (typeof raw === 'string' ? raw.slice(0, 56).replace(/[^A-Za-z0-9_-]/g, '_') : '') || 'id'
      id = base
      if (this.taken.has(id) || this.reserved.has(id) || !ID.test(id)) {
        let n = this.nextNumber.get(base) ?? 2
        while (this.taken.has(`${base}-${n}`) || this.reserved.has(`${base}-${n}`)) n++
        id = `${base}-${n}`
        this.nextNumber.set(base, n + 1)
      }
      if (typeof raw !== 'string') this.grow(id.length + 8)
    }
    this.taken.add(id)
    if (scope) {
      scope.ids.add(id)
      if (typeof raw === 'string' && raw.length <= MAX_ID) {
        const list = scope.raw.get(raw)
        if (list) list.push(id)
        else scope.raw.set(raw, [id])
      }
    }
    return id
  }

  /** A name of at most MAX_NAME characters; a missing name or one that isn't text becomes `fallback`. */
  name(raw: unknown, fallback: string): string {
    if (typeof raw !== 'string') {
      this.note(raw === undefined ? 'a missing name (given a default)' : 'a name that was not text (given a default)')
      if (raw === undefined) this.grow(fallback.length + 10)
      return fallback
    }
    if (raw.length > MAX_NAME) {
      this.note(`a name longer than ${MAX_NAME.toLocaleString('en-US')} characters (cut)`)
      return raw.slice(0, MAX_NAME)
    }
    return raw
  }

  /** A true or false field: "true" and "false" are read as such, anything else missing or wrong becomes `fallback`. */
  bool(o: Obj, k: string, fallback: boolean): boolean {
    const v = o[k]
    if (typeof v === 'boolean') return v
    if (v === 'true' || v === 'false') {
      this.note(`${k} written as text (read as ${v})`)
      return v === 'true'
    }
    this.note(v === undefined ? `${k} missing (set to ${fallback})` : `${k} that was not true or false (set to ${fallback})`)
    if (v === undefined) this.grow(k.length + 9)
    return fallback
  }

  /** A number, clamped: a numeric string is read as one; anything else missing or wrong becomes `fallback`. */
  num(o: Obj, k: string, fallback: number, lo: number, hi: number): number {
    const v = this.number(o[k], k)
    if (v === undefined) {
      this.note(o[k] === undefined ? `${k} missing (set to ${fallback})` : `${k} that was not a number (set to ${fallback})`)
      if (o[k] === undefined) this.grow(k.length + 4 + String(fallback).length)
      return fallback
    }
    return clamp(v, lo, hi)
  }

  /** The number a value holds (a numeric string read as one, noted), or undefined. */
  number(v: unknown, k: string): number | undefined {
    if (typeof v === 'number' && !Number.isNaN(v)) return v
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) {
      this.note(`${k} written as text (read as a number)`)
      return Number(v)
    }
    return undefined
  }

  /** An optional number: kept (clamped) when it is one, dropped with a note when it isn't. */
  optNum(o: Obj, k: string, lo: number, hi: number, noteClamp = false): void {
    if (o[k] === undefined) return
    const v = this.number(o[k], k)
    if (v === undefined) {
      this.note(`${k} that was not a number (dropped)`)
      delete o[k]
    } else {
      const clamped = clamp(v, lo, hi)
      if (noteClamp && clamped !== v) this.note(`${k} outside ${lo} to ${hi} (clamped)`)
      o[k] = clamped
    }
  }

  /** An optional true or false. */
  optBool(o: Obj, k: string): void {
    if (o[k] === undefined || typeof o[k] === 'boolean') return
    if (o[k] === 'true' || o[k] === 'false') {
      this.note(`${k} written as text (read as ${o[k]})`)
      o[k] = o[k] === 'true'
    } else {
      this.note(`${k} that was not true or false (dropped)`)
      delete o[k]
    }
  }

  /** One of `options`; anything else missing or unknown becomes `fallback`. */
  oneOf<T extends string>(v: unknown, options: readonly T[], fallback: T, what: string): T {
    if (typeof v === 'string' && (options as readonly string[]).includes(v)) return v as T
    this.note(v === undefined ? `${what} missing (set to ${fallback})` : `an unknown ${what} (set to ${fallback})`)
    if (v === undefined) this.grow(what.length + fallback.length + 6)
    return fallback
  }

  /** An optional field of one of `options`: kept when it is one, dropped with a note when it isn't. */
  optOneOf(o: Obj, k: string, options: readonly string[]): void {
    if (o[k] === undefined || (typeof o[k] === 'string' && options.includes(o[k] as string))) return
    this.note(`an unknown ${k} (dropped)`)
    delete o[k]
  }

  /** An optional string, cut at `most` characters; dropped when it isn't text. */
  optText(o: Obj, k: string, most = MAX_NAME): void {
    if (o[k] === undefined) return
    if (typeof o[k] !== 'string') {
      this.note(`${k} that was not text (dropped)`)
      delete o[k]
    } else if ((o[k] as string).length > most) {
      this.note(`${k} longer than ${most.toLocaleString('en-US')} characters (cut)`)
      o[k] = (o[k] as string).slice(0, most)
    }
  }
}

/**
 * Where a reference in `scope` points now: the id itself when it's still held there, else the one id it became. A
 * reference past 64 characters points nowhere (no id is that long, and none is followed from one).
 */
function follow(scope: Scope, raw: string): string | undefined {
  if (raw.length > MAX_ID) return undefined
  if (scope.ids.has(raw)) return raw
  const list = scope.raw.get(raw)
  return list && list.length === 1 ? list[0] : undefined
}

// ---------- values ----------

/**
 * A paint, or undefined when it can't be one. A gradient keeps at most 256 well-formed stops (offset 0..1, a color),
 * and with fewer than two it falls back to the color of the first (black when none). Fields a later release adds to a
 * paint are kept.
 */
function paint(v: unknown, r: Reader): Paint | undefined {
  if (!isObj(v)) return undefined
  if (v.type === 'color') {
    if (!isColor(v.color)) return undefined
    const out = { ...kept(v, 'colorPaint', r), type: 'color', color: v.color } as Obj
    delete out.unknown // only reading a newer paint sets it
    return out as unknown as Paint
  }
  if (v.type === 'style') return typeof v.ref === 'string' && v.ref.length <= MAX_NAME ? ({ ...kept(v, 'stylePaint', r), type: 'style', ref: v.ref } as Paint) : undefined
  if (v.type !== 'linear' && v.type !== 'radial' && v.type !== 'along') return typeof v.type === 'string' && v.type ? newerPaint(v, r) : undefined
  const raw = Array.isArray(v.stops) ? v.stops : []
  const stops: Obj[] = []
  for (const s of raw) {
    if (stops.length >= MAX_STOPS) {
      r.note(`a gradient with more than ${MAX_STOPS} stops (the rest dropped)`)
      break
    }
    const offset = isObj(s) ? r.number(s.offset, 'a stop offset') : undefined
    if (!isObj(s) || !isColor(s.color) || offset === undefined) {
      r.note('a gradient stop that was not well formed (dropped)')
      continue
    }
    stops.push({ ...kept(s, 'stop', r), offset: clamp(offset, 0, 1), color: s.color })
  }
  if (stops.length < 2) {
    r.note('a gradient with fewer than two stops (drawn as a color)')
    return { type: 'color', color: (stops[0]?.color as string | undefined) ?? '#000000' }
  }
  const out: Obj = { ...kept(v, 'gradient', r), type: v.type, stops }
  // an along paint has no angle: a hand-written one is dropped rather than kept outside the unknown-field budget
  if (v.type === 'along') delete out.angle
  else if (out.angle !== undefined) {
    const a = r.number(out.angle, 'a gradient angle')
    if (a === undefined || !Number.isFinite(a)) delete out.angle
    else out.angle = clamp(a, -MAX_COORD, MAX_COORD)
  }
  return out as unknown as Paint
}

/**
 * A paint of a type a newer release wrote: drawn as a color (its first well-formed stop's, else its own `color`, else
 * black), with the object as written kept in `unknown` for saving. Kept within the bounds unknown fields have; past
 * them it's dropped like any paint that can't be read.
 */
function newerPaint(v: Obj, r: Reader): Paint | undefined {
  if (!r.keepUnknown(v)) return undefined
  r.noteNewer()
  let color = isColor(v.color) ? v.color : '#000000'
  if (Array.isArray(v.stops)) {
    for (const s of v.stops) {
      if (isObj(s) && isColor(s.color) && typeof s.offset === 'number' && Number.isFinite(s.offset)) {
        color = s.color
        break
      }
    }
  }
  return { type: 'color', color, unknown: v }
}

/** An optional paint field: null stays null (no paint), anything that isn't a paint is dropped. */
function optPaint(o: Obj, k: string, r: Reader, nullable = true): void {
  if (o[k] === undefined) return
  if (o[k] === null && nullable) return
  const p = paint(o[k], r)
  if (p) o[k] = p
  else {
    r.note(`a ${k} that was not a paint (dropped)`)
    delete o[k]
  }
}

function font(v: unknown, r: Reader): Obj {
  if (!isObj(v)) {
    r.note('a text run without a font (given Arial)')
    r.grow(60)
    return { family: 'Arial', weight: 400, style: 'normal' }
  }
  const out = kept(v, 'font', r)
  if (typeof v.family === 'string' && v.family) out.family = r.name(v.family, 'Arial')
  else {
    r.note('a font without a family (given Arial)')
    out.family = 'Arial'
  }
  out.weight = r.num(v, 'weight', 400, 1, 1000)
  out.style = r.oneOf(v.style, ['normal', 'italic'] as const, 'normal', 'font style')
  r.optText(out, 'postscript')
  if (out.asset !== undefined && typeof out.asset !== 'string') {
    r.note('a font asset that was not text (dropped)')
    delete out.asset
  }
  return out
}

/** A run's style: a text run beside its text (`kind` run), or a text style's run (`kind` styleRun). */
function runStyle(v: Obj, r: Reader, kind: 'run' | 'styleRun'): Obj {
  const out = kept(v, kind, r)
  out.font = font(v.font, r)
  out.size = r.num(v, 'size', 24, 0, MAX_SIZE)
  optPaint(out, 'color', r, false)
  r.optNum(out, 'letterSpacing', -MAX_SIZE, MAX_SIZE)
  r.optNum(out, 'lineHeight', 0, MAX_SIZE)
  // underline, strikethrough and all caps are per run of text, not of a text style (R27)
  if (kind === 'run') for (const k of ['underline', 'strike', 'caps']) r.optBool(out, k)
  return out
}

/**
 * A layer's timing: start and end in seconds (start at or before end), its entrance and exit effects and its keyframe
 * tracks and text effects, each kept when it has the right type.
 */
function timing(v: unknown, r: Reader): Obj | undefined {
  if (!isObj(v)) {
    r.note('a timing that was not well formed (dropped)')
    return undefined
  }
  const out = kept(v, 'timing', r)
  r.optNum(out, 'start', 0, MAX_COORD, r.knownOnly)
  r.optNum(out, 'end', 0, MAX_COORD, r.knownOnly)
  if (typeof out.start === 'number' && typeof out.end === 'number' && out.start > out.end) {
    r.note('a timing that ended before it started (its end dropped)')
    delete out.end
  }
  r.optText(out, 'in')
  r.optText(out, 'out')
  readAnimationTiming(out, r)
  return out
}

export function checkTimingForSave(v: unknown, reject: (message: string) => never): void {
  if (v !== undefined) timing(v, new Reader(0, reject, true))
}

/** Read the same fields for ops, which reject any repair that the file reader would make. */
export function checkedAnimationTiming(given: Obj, reject: (message: string) => never): Timing {
  const r = new Reader(0, reject)
  const out: Obj = {}
  for (const key of ['in', 'out', 'inLength', 'outLength', 'tracks', 'text']) {
    if (given[key] !== undefined) out[key] = given[key]
  }
  r.optText(out, 'in')
  r.optText(out, 'out')
  readAnimationTiming(out, r)
  return out as Timing
}

const TRACK_BOUNDS = {
  x: [-MAX_COORD, MAX_COORD], y: [-MAX_COORD, MAX_COORD], scale: [0, 100],
  rotation: [-1e5, 1e5], opacity: [0, 1]
} as const satisfies Record<Exclude<TrackProp, 'fill'>, readonly [number, number]>
const EASES = new Set(['linear', 'in', 'out', 'in-out', 'step'])
const TEXT_UNITS = new Set(['word', 'letter', 'line'])
const TEXT_EFFECTS = new Set(['typewriter', 'fade', 'rise', 'pop', 'word-swap'])
const isOneOf = (v: unknown, values: Set<string>): boolean => typeof v === 'string' && values.has(v)

function readAnimationTiming(out: Obj, r: Reader): void {
  r.optNum(out, 'inLength', 0.01, 60, true)
  r.optNum(out, 'outLength', 0.01, 60, true)
  if (Array.isArray(out.tracks)) out.tracks = animationTracks(out.tracks, r)
  else if (out.tracks !== undefined) {
    r.note('timing tracks that were not a list (dropped)')
    delete out.tracks
  }
  if (out.text === undefined) return
  if (!isObj(out.text) || !isOneOf(out.text.by, TEXT_UNITS) || !isOneOf(out.text.effect, TEXT_EFFECTS)) {
    r.note('an invalid text effect (dropped)')
    delete out.text
    return
  }
  const effect = kept(out.text, 'textEffect', r)
  r.optNum(effect, 'stagger', 0, 10, true)
  r.optNum(effect, 'length', 0, 60, true)
  r.optNum(effect, 'hold', 0.05, 60, true)
  out.text = effect
}

function animationTracks(tracks: unknown[], r: Reader): Obj[] {
  const seen = new Set<TrackProp>()
  const list: Obj[] = []
  for (const track of tracks) {
    if (!isObj(track) || typeof track.prop !== 'string' ||
        (track.prop !== 'fill' && !Object.prototype.hasOwnProperty.call(TRACK_BOUNDS, track.prop))) {
      r.note('a timing track with an unknown property (dropped)')
      continue
    }
    const prop = track.prop as TrackProp
    if (seen.has(prop)) {
      r.note('a duplicate timing track (dropped)')
      continue
    }
    if (!Array.isArray(track.keys)) {
      r.note('a timing track without a keyframe list (dropped)')
      continue
    }
    seen.add(prop)
    if (track.keys.length > MAX_KEYS) r.note(TOO_LONG.keyframes)
    const frames: (Obj & { at: number })[] = []
    let unsorted = false
    for (const given of track.keys.slice(0, MAX_KEYS)) {
      if (!isObj(given) || given.at === undefined || given.value === undefined) {
        r.note('a keyframe without a time or value (dropped)')
        continue
      }
      const frame = kept(given, 'keyframe', r)
      r.optNum(frame, 'at', 0, MAX_DURATION, true)
      if (prop === 'fill') {
        if (!isColor(frame.value)) {
          r.note('a keyframe with an invalid fill color (dropped)')
          continue
        }
      } else {
        const [lo, hi] = TRACK_BOUNDS[prop]
        r.optNum(frame, 'value', lo, hi, true)
      }
      if (typeof frame.at !== 'number' || frame.value === undefined) continue
      if (frame.ease !== undefined && !isOneOf(frame.ease, EASES)) {
        r.note('an unknown keyframe ease (dropped)')
        delete frame.ease
      }
      if (frames.length && frames[frames.length - 1].at > frame.at) unsorted = true
      frames.push(frame as Obj & { at: number })
    }
    if (unsorted) {
      r.note('timing keyframes out of order (sorted)')
      frames.sort((a, b) => a.at - b.at)
    }
    list.push({ ...kept(track, 'track', r), keys: frames })
  }
  return list
}

function shadow(v: unknown, r: Reader): Obj | undefined {
  if (!isObj(v) || !isColor(v.color)) return undefined
  const out = kept(v, 'shadow', r)
  out.x = r.num(v, 'x', 0, -MAX_COORD, MAX_COORD)
  out.y = r.num(v, 'y', 0, -MAX_COORD, MAX_COORD)
  out.blur = r.num(v, 'blur', 0, 0, MAX_SIZE)
  r.optNum(out, 'spread', -MAX_SIZE, MAX_SIZE)
  r.optBool(out, 'inner')
  return out
}

/**
 * A layer's list of shadows (R17): the first 8 well-formed ones, cut and dropped with notes; none left drops the list.
 * Beside it, a lone `shadow` goes (a note), as the list is what this release wrote.
 */
function shadows(out: Obj, r: Reader): void {
  const v = out.shadows
  if (!Array.isArray(v)) {
    r.note('shadows that were not a list (dropped)')
    delete out.shadows
    return
  }
  if (v.length > MAX_SHADOWS) r.note(`a layer with more than ${MAX_SHADOWS} shadows (cut to ${MAX_SHADOWS})`)
  const list: Obj[] = []
  for (const s of v.slice(0, MAX_SHADOWS)) {
    const k = shadow(s, r)
    if (k) list.push(k)
    else r.note('a shadow that was not well formed (dropped)')
  }
  if (!list.length) {
    if (!v.length) r.note('an empty list of shadows (dropped)')
    delete out.shadows
    return
  }
  out.shadows = list
  if (out.shadow !== undefined) {
    r.note('a shadow beside a list of shadows (the list kept)')
    delete out.shadow
  }
}

// ---------- layers ----------

export const STROKE_ALIGNS = ['center', 'inside', 'outside'] as const
export const CAPS = ['butt', 'round', 'square'] as const
export const JOINS = ['miter', 'round', 'bevel'] as const

/** A rect's corner radii: four numbers, each held to what a radius takes; anything else is dropped (radius stays). */
function radii(out: Obj, r: Reader): void {
  const v = out.radii
  const nums = Array.isArray(v) && v.length === 4 ? v.map(x => r.number(x, 'a corner radius')) : null
  if (nums && nums.every(x => x !== undefined)) out.radii = nums.map(x => clamp(x as number, 0, MAX_SIZE))
  else {
    r.note('corner radii that were not four numbers (dropped)')
    delete out.radii
  }
}

export const ARROWS = ['none', 'start', 'end', 'both'] as const
export const SHAPE_KINDS = ['polygon', 'star'] as const

/**
 * A path's shape (R22): `kind` polygon or star, `count` a whole number from 3 to 100 and a star's `ratio` from 0.01 to 1.
 * The count and ratio are held to those; a shape that isn't one (another kind, or not an object) is dropped, and the
 * path keeps its data and draws as it did. Anything else inside it is left out.
 */
function shapeSpec(out: Obj, r: Reader): void {
  const s = out.shape
  const kind = isObj(s) ? s.kind : undefined
  if (!isObj(s) || typeof kind !== 'string' || !(SHAPE_KINDS as readonly string[]).includes(kind)) {
    r.note('a shape that was not a polygon or star (dropped)')
    delete out.shape
    return
  }
  const fallback = kind === 'star' ? 5 : 3
  const count = r.number(s.count, 'shape count')
  if (count === undefined) r.note(`a shape count that was not a number (set to ${fallback})`)
  let kept = count === undefined ? fallback : count
  if (count !== undefined && !Number.isInteger(count)) {
    r.note('a shape count that was not a whole number (rounded)')
    kept = Math.round(count)
  }
  if (kept < 3 || kept > MAX_SHAPE_COUNT) {
    r.note(`a shape count outside 3 to ${MAX_SHAPE_COUNT} (set to ${clamp(kept, 3, MAX_SHAPE_COUNT)})`)
    kept = clamp(kept, 3, MAX_SHAPE_COUNT)
  }
  const spec: Obj = { kind, count: kept }
  if (kind === 'star' && s.ratio !== undefined) {
    const ratio = r.number(s.ratio, 'shape ratio')
    if (ratio === undefined) r.note('a shape ratio that was not a number (dropped)')
    else {
      spec.ratio = clamp(ratio, 0.01, 1)
      if (spec.ratio !== ratio) r.note(`a shape ratio outside 0.01 to 1 (set to ${spec.ratio})`)
    }
  }
  out.shape = spec
}

/** A layer, checked and repaired; null when it can't be kept (it's dropped, with a note). */
function layer(r: Reader, raw: unknown, depth: number, scope: Scope): Layer | null {
  if (!isObj(raw)) damaged('a layer is not an object')
  if (depth > MAX_DEPTH) damaged(LIMIT.depth)
  if (++r.layers > MAX_LAYERS) damaged(LIMIT.layers)
  const type = raw.type
  if (typeof type !== 'string' || !TYPES.has(type)) damaged(`a layer has an unknown type (${shown(type)})`)
  const out = kept(raw, type, r)
  out.id = r.id(raw.id, scope)
  const where = `layer ${out.id}`
  out.name = r.name(raw.name, DEFAULT_NAMES[type])
  out.visible = r.bool(raw, 'visible', true)
  out.locked = r.bool(raw, 'locked', false)
  out.opacity = r.num(raw, 'opacity', 1, 0, 1)
  out.blend = r.oneOf(raw.blend, BLENDS, 'normal', 'blend mode')
  out.x = r.num(raw, 'x', 0, -MAX_COORD, MAX_COORD)
  out.y = r.num(raw, 'y', 0, -MAX_COORD, MAX_COORD)
  out.width = r.num(raw, 'width', 0, -MAX_SIZE, MAX_SIZE)
  out.height = r.num(raw, 'height', 0, -MAX_SIZE, MAX_SIZE)
  out.rotation = r.num(raw, 'rotation', 0, -MAX_COORD, MAX_COORD)
  out.scaleX = r.num(raw, 'scaleX', 1, -MAX_SIZE, MAX_SIZE)
  out.scaleY = r.num(raw, 'scaleY', 1, -MAX_SIZE, MAX_SIZE)
  optPaint(out, 'fill', r)
  optPaint(out, 'stroke', r)
  r.optNum(out, 'strokeWidth', 0, MAX_SIZE)
  r.optNum(out, 'radius', 0, MAX_SIZE)
  if (type === 'rect' && out.radii !== undefined) radii(out, r)
  if (type === 'rect' || type === 'ellipse' || type === 'path') r.optOneOf(out, 'strokeAlign', STROKE_ALIGNS)
  r.optOneOf(out, 'cap', CAPS)
  r.optOneOf(out, 'join', JOINS)
  r.optNum(out, 'blur', 0, MAX_SIZE)
  if (out.dash !== undefined) {
    const d = out.dash
    if (Array.isArray(d) && d.length <= MAX_DASH && d.every(x => r.number(x, 'a dash length') !== undefined)) {
      out.dash = d.map(x => clamp(r.number(x, 'a dash length') ?? 0, 0, MAX_SIZE))
    } else {
      r.note('a dash that was not a list of lengths (dropped)')
      delete out.dash
    }
  }
  if (out.shadow !== undefined) {
    const s = shadow(out.shadow, r)
    if (s) out.shadow = s
    else {
      r.note('a shadow that was not well formed (dropped)')
      delete out.shadow
    }
  }
  if (out.shadows !== undefined) shadows(out, r)
  if (out.timing !== undefined) {
    const t = timing(out.timing, r)
    if (t) out.timing = t
    else delete out.timing
  }
  if (type === 'line' || type === 'path') r.optOneOf(out, 'arrow', ARROWS)
  switch (type) {
    case 'path':
      readBrushStroke(out, r)
      if (typeof raw.d !== 'string') {
        r.note('path data that was not text (the path draws nothing)')
        out.d = ''
      }
      if (out.shape !== undefined) shapeSpec(out, r)
      // an open path has no inside or outside, so a border alignment on one is dropped, with a note (R15: read, repair)
      if ((out.strokeAlign === 'inside' || out.strokeAlign === 'outside') && !closedPath(out.d as string)) {
        r.note('an inside or outside border on an open path (it draws centered)')
        delete out.strokeAlign
      }
      break
    case 'text': {
      let runs = raw.runs
      if (!Array.isArray(runs)) {
        r.note('a text layer without runs (left empty)')
        r.grow(10)
        runs = []
      }
      const list = runs as unknown[]
      if (list.length > MAX_RUNS) damaged(LIMIT.runs(out.id as string))
      let chars = 0
      out.runs = list
        .filter(run => {
          if (isObj(run)) return true
          r.note('a text run that was not an object (dropped)')
          return false
        })
        .map(run => {
          const o = run as Obj
          let text = o.text
          if (typeof text !== 'string') {
            r.note('run text that was not text (left empty)')
            if (text === undefined) r.grow(10)
            text = ''
          }
          chars += (text as string).length
          return { ...runStyle(o, r, 'run'), text }
        })
      if (chars > MAX_LAYER_TEXT) damaged(LIMIT.layerText(out.id as string))
      if ((r.text += chars) > MAX_DESIGN_TEXT) damaged(LIMIT.text)
      out.mode = r.oneOf(raw.mode, ['box', 'point'] as const, 'box', 'text mode')
      out.align = r.oneOf(raw.align, ['left', 'center', 'right', 'justify'] as const, 'left', 'alignment')
      out.valign = r.oneOf(raw.valign, ['top', 'middle', 'bottom'] as const, 'top', 'vertical alignment')
      r.optBool(out, 'outlines')
      r.optBool(out, 'missingFont')
      if (out.onPath !== undefined) textOnPath(out, r)
      if (out.glyphs !== undefined && typeof out.glyphs !== 'string') {
        r.note('stored glyphs that were not text (dropped)')
        delete out.glyphs
      }
      break
    }
    case 'image':
    case 'paint':
      if (typeof raw.asset !== 'string') {
        r.note('an image without an asset (dropped)')
        return null
      }
      r.optOneOf(out, 'fit', ['fill', 'contain', 'cover'])
      if (type === 'paint') paintParts(out, r)
      break
    case 'group': {
      let children = raw.children
      if (!Array.isArray(children)) {
        r.note('a group without children (left empty)')
        r.grow(14)
        children = []
      }
      out.children = (children as unknown[]).map(c => layer(r, c, depth + 1, scope)).filter((c): c is Layer => c !== null)
      r.optBool(out, 'clip')
      if (out.maskMode !== undefined && out.clip !== true) {
        r.note("a mask mode on a group that doesn't mask (dropped)")
        delete out.maskMode
      }
      r.optOneOf(out, 'maskMode', ['luminance', 'alpha'])
      if (out.maskInvert !== undefined && !out.maskMode) {
        r.note(out.clip !== true
          ? "a mask invert setting on a group that doesn't mask (dropped)"
          : 'a mask invert setting without a soft mask mode (dropped)')
        delete out.maskInvert
      }
      r.optBool(out, 'maskInvert')
      break
    }
    case 'instance':
      if (typeof raw.component !== 'string') {
        r.note('an instance without a component (it draws nothing)')
        r.grow(16)
        out.component = ''
      }
      if (raw.overrides === undefined) r.grow(15)
      out.overrides = {}
      r.instances.push({ layer: out, raw: raw.overrides })
      break
    case 'connector': {
      for (const k of ['from', 'to'] as const) {
        const e = raw[k]
        const end = isObj(e) ? kept(e, 'end', r) : {}
        if (typeof end.layer !== 'string') {
          r.note('a connector end without a layer (it joins nothing)')
          r.grow(20)
          end.layer = ''
        }
        r.optOneOf(end, 'side', ['auto', 'top', 'right', 'bottom', 'left'])
        out[k] = end
        r.ends.push({ end, scope })
      }
      r.optText(out, 'label')
      out.route = r.oneOf(raw.route, ['straight', 'orthogonal'] as const, 'straight', 'route')
      out.arrow = r.oneOf(raw.arrow, ['end', 'both', 'none'] as const, 'end', 'arrow')
      if (out.points !== undefined) {
        const pts = out.points
        if (Array.isArray(pts) && pts.length <= MAX_POINTS && pts.every(p => Array.isArray(p) && p.length === 2 && p.every(n => typeof n === 'number' && Number.isFinite(n)))) {
          out.points = (pts as [number, number][]).map(([px, py]) => [clamp(px, -MAX_COORD, MAX_COORD), clamp(py, -MAX_COORD, MAX_COORD)])
        } else {
          r.note("a connector's points that were not well formed (dropped)")
          delete out.points
        }
      }
      break
    }
    case 'svg': {
      // an svg layer is drawn and exported, so its markup is cleaned again: a file can hold any SVG
      if (typeof raw.svg !== 'string') {
        r.note('an SVG layer without markup (dropped)')
        return null
      }
      // reading cleans at most 16 MB of svg markup as written, which bounds the cleaning work
      if ((r.svgSource += raw.svg.length) > MAX_SVG_MARKUP) {
        r.note(SVG_PAST_CAP)
        return null
      }
      let cleaned: string
      try {
        cleaned = cleanSvg(raw.svg).svg
      } catch (e) {
        r.note(`an SVG layer that could not be cleaned (${(e as Error).message.replace(/\.$/, '')}; dropped)`)
        return null
      }
      // and keeps at most 16 MB once cleaned (what's kept, and what saving and the ops count): cleaning can lengthen
      // markup (a quote becomes &apos;), and a file kept past that couldn't be saved
      if (r.svgMarkup + cleaned.length > MAX_SVG_MARKUP) {
        r.note(SVG_PAST_CAP)
        return null
      }
      r.svgMarkup += cleaned.length
      if (cleaned.length > raw.svg.length) r.grow(cleaned.length - raw.svg.length)
      out.svg = cleaned
      break
    }
  }
  return out as unknown as Layer
}

// ---------- the design ----------

function readBrushStroke(out: Obj, r: Reader): void {
  if (out.brush === NO_BRUSH) {
    r.note('a stroke with the reserved brush id "none" (brush and pressure cleared)')
    delete out.brush
    delete out.pressure
    return
  }
  if (out.brush !== undefined && !isBrushId(out.brush)) {
    r.note('a stroke brush id that was not valid (dropped)')
    delete out.brush
  }
  if (out.pressure === undefined) return
  if (Array.isArray(out.pressure)) {
    if (out.pressure.length > MAX_PRESSURE) r.note(TOO_LONG.pressure)
    const samples = out.pressure.slice(0, MAX_PRESSURE)
    if (Array.from(samples).every(isPressure)) {
      if (samples.some(v => v < 0 || v > 1)) r.note('pressure samples outside 0 to 1 (clamped)')
      out.pressure = samples.map(clampPressure)
      return
    }
  }
  r.note('stroke pressure that was not a list of numbers (dropped)')
  delete out.pressure
}

const BRUSH_KINDS: readonly string[] = ['taper', 'calligraphic', 'art', 'pattern', 'bristle', 'bristle-curve', 'soft-edge']

/** A brush with a valid id and name whose kind is one this release doesn't know: kept as written, drawn as a plain stroke. */
function newerBrush(raw: unknown): raw is Obj & { id: string } {
  return isObj(raw) && isBrushId(raw.id) && typeof raw.name === 'string' && !!raw.name.trim() && raw.name.length <= 1000 &&
    typeof raw.kind === 'string' && !!raw.kind && !BRUSH_KINDS.includes(raw.kind)
}

function readBrushes(design: Obj, r: Reader): void {
  if (design.brushes === undefined) return
  if (!Array.isArray(design.brushes)) {
    r.note('brushes that were not a list (dropped)')
    delete design.brushes
    return
  }
  if (design.brushes.length > MAX_BRUSHES) r.note(TOO_LONG.brushes)
  const seen = new Set<string>()
  const brushes: Obj[] = []
  for (const raw of design.brushes.slice(0, MAX_BRUSHES)) {
    // a field this brush's kind doesn't take is read as an unknown field, not a reason to drop the brush
    const misplaced = misplacedFields(raw)
    const brush = checkBrush(withoutMisplaced(raw))
    if (typeof brush === 'string' && newerBrush(raw)) {
      const id = raw.id as string
      if (seen.has(id)) {
        r.note('a duplicate brush id (the first definition was kept)')
        continue
      }
      if (!r.keepUnknown(raw)) continue
      seen.add(id)
      r.noteNewer()
      const out: Obj = { ...raw, unknownKind: true }
      delete out.__proto__
      brushes.push(out)
      continue
    }
    if (typeof brush === 'string') {
      r.note(brush + ' The brush was dropped.')
      continue
    }
    if (seen.has(brush.id)) {
      r.note('a duplicate brush id (the first definition was kept)')
      continue
    }
    seen.add(brush.id)
    const out = kept(raw, 'brush', r)
    delete out.unknownKind // only reading sets it
    for (const key of misplaced) if (!r.knownOnly && !r.keepUnknown(raw[key], key.length + 4)) delete out[key]
    for (const [key, kind] of [['taper', 'brushTaper'], ['nib', 'brushNib'], ['art', 'brushArt'], ['bristle', 'brushBristle'], ['load', 'brushLoad']] as const) {
      if (brush[key]) out[key] = kept(raw[key], kind, r)
    }
    brushes.push(out)
  }
  design.brushes = brushes
}

function styles(v: unknown, r: Reader): Obj {
  if (!isObj(v)) {
    if (v !== undefined) r.note('styles that were not well formed (dropped)')
    else r.grow(30)
    return { colors: [], text: [] }
  }
  const out = kept(v, 'styles', r)
  const seenIds = new Set<string>()
  const checkId = (style: Obj): Obj => {
    const id = style.id
    if (id === undefined) return style
    if (typeof id !== 'string' || !ID.test(id)) r.note('a style id that was not valid (dropped)')
    else if (seenIds.has(id)) r.note('a duplicate style id (dropped)')
    else {
      seenIds.add(id)
      return style
    }
    delete style.id
    return style
  }
  const colors: Obj[] = []
  for (const c of Array.isArray(v.colors) ? v.colors : []) {
    if (isObj(c) && typeof c.name === 'string' && isColor(c.color)) colors.push(checkId({ ...kept(c, 'colorStyle', r), name: r.name(c.name, ''), color: c.color }))
    else r.note('a color style that was not well formed (dropped)')
  }
  const text: Obj[] = []
  for (const t of Array.isArray(v.text) ? v.text : []) {
    if (isObj(t) && typeof t.name === 'string' && isObj(t.run)) text.push(checkId({ ...kept(t, 'textStyle', r), name: r.name(t.name, ''), run: runStyle(t.run, r, 'styleRun') }))
    else r.note('a text style that was not well formed (dropped)')
  }
  out.colors = colors
  out.text = text
  return out
}

function readKit(v: unknown, r: Reader): Obj | undefined {
  if (!isObj(v) || typeof v.kitId !== 'string' || !Array.isArray(v.items)) {
    r.note('a brand kit link that was not well formed (dropped)')
    return undefined
  }
  if (v.items.length > MAX_KIT_ITEMS) r.note('brand kit items beyond 10,000 (dropped)')
  const out = kept(v, 'kit', r)
  const items: Obj[] = []
  for (const item of v.items.slice(0, MAX_KIT_ITEMS)) {
    if (!isObj(item) || typeof item.itemId !== 'string' || typeof item.name !== 'string' ||
        (item.kind !== 'color' && item.kind !== 'component')) {
      r.note('a brand kit item that was not well formed (dropped)')
      continue
    }
    const local = typeof item.local === 'string' ? follow(r.componentIds, item.local) : undefined
    if (item.kind === 'component' && local === undefined) {
      r.note('a brand kit item with no matching local component (dropped)')
      continue
    }
    const link = kept(item, 'kitItem', r)
    if (link.byName !== undefined && typeof link.byName !== 'boolean') delete link.byName
    if (item.kind === 'component') link.local = local
    else r.optText(link, 'local', MAX_NAME)
    if (isObj(item.ids)) {
      const ids: [string, string][] = []
      for (const [from, to] of Object.entries(item.ids)) {
        if (from !== '__proto__' && typeof to === 'string' && ID.test(to)) ids.push([from, to])
        else r.note('a brand kit layer id mapping that was not valid (dropped)')
      }
      link.ids = Object.fromEntries(ids)
    } else if (item.ids !== undefined) {
      r.note('brand kit layer id mappings that were not an object (dropped)')
      delete link.ids
    }
    items.push(link)
  }
  out.items = items
  return out
}

/** Diagrams as a later release keeps them: each part kept, and the layer each names following any rename. */
function diagrams(v: unknown, scope: Scope, r: Reader): Obj[] | undefined {
  if (!Array.isArray(v)) {
    r.note('diagrams that were not a list (dropped)')
    return undefined
  }
  const parts = (list: unknown, what: string): Obj[] => {
    if (!Array.isArray(list)) return []
    const out: Obj[] = []
    for (const p of list) {
      if (!isObj(p)) {
        r.note(`a diagram ${what} that was not an object (dropped)`)
        continue
      }
      // a layer that isn't text is no reference: nothing checks it, so it's kept only within the unknown bounds
      const o = kept(p, typeof p.layer === 'string' ? 'diagramPart' : 'unchecked', r)
      if (typeof o.layer === 'string') o.layer = follow(scope, o.layer) ?? o.layer
      out.push(o)
    }
    return out
  }
  const out: Obj[] = []
  for (const d of v) {
    if (!isObj(d)) {
      r.note('a diagram that was not an object (dropped)')
      continue
    }
    const o = kept(d, 'diagram', r)
    o.name = r.name(d.name, 'Diagram')
    o.nodes = parts(d.nodes, 'node')
    o.links = parts(d.links, 'link')
    o.containers = parts(d.containers, 'container')
    if (typeof o.nodeComponent === 'string') o.nodeComponent = follow(r.componentIds, o.nodeComponent) ?? o.nodeComponent
    if (o.iconComponent !== undefined) {
      const comp = typeof o.iconComponent === 'string' ? follow(r.componentIds, o.iconComponent) : undefined
      if (comp) o.iconComponent = comp
      else {
        r.note("a diagram's icon component that isn't in the design (dropped)")
        delete o.iconComponent
      }
    }
    // the diagram's group, kept like nodeComponent (within the unknown bounds) and following a rename
    if (typeof o.layer === 'string') o.layer = follow(scope, o.layer) ?? o.layer
    out.push(o)
  }
  return out
}

/**
 * Gathers every id the file names, however deep (walked with a stack, not recursion), so ids made for repeated or
 * broken ones never take one held anywhere in the file.
 */
function reserve(r: Reader, v: unknown): void {
  const stack: unknown[] = [v]
  while (stack.length) {
    const x = stack.pop()
    if (Array.isArray(x)) for (const y of x) stack.push(y)
    else if (isObj(x)) {
      if (typeof x.id === 'string' && ID.test(x.id)) r.reserved.add(x.id)
      for (const k of ['artboards', 'layers', 'children', 'components', 'root'] as const) if (k in x) stack.push(x[k])
    }
  }
}

/**
 * Text along a path (R28): path data (text that parses as a path, else the whole of it is dropped with a note, and the
 * layer is point text as it was) and an offset held to a coordinate's range. Text on a path is point text, so box mode
 * is read as point.
 */
function textOnPath(out: Obj, r: Reader): void {
  const v = out.onPath
  if (!isObj(v) || typeof v.d !== 'string' || !parsePath(v.d).length) {
    r.note('text along a path whose path data was not path data (dropped)')
    delete out.onPath
    return
  }
  const p = kept(v, 'onPath', r)
  r.optNum(p, 'offset', -MAX_COORD, MAX_COORD)
  out.onPath = p
  if (out.mode !== 'point') {
    r.note('text along a path in box mode (read as point text)')
    out.mode = 'point'
  }
}

/**
 * An artboard's ruler guides (R25): the first 1,000 (cut with a note), each an axis x or y and a number held to a
 * coordinate's range; one that isn't is dropped with a note, and so is a list with none left.
 */
function guides(out: Obj, r: Reader): void {
  const v = out.guides
  if (!Array.isArray(v)) {
    r.note('guides that were not a list (dropped)')
    delete out.guides
    return
  }
  if (v.length > MAX_GUIDES) r.note(`an artboard with more than ${count(MAX_GUIDES)} guides (cut to ${count(MAX_GUIDES)})`)
  const list: Obj[] = []
  for (const g of v.slice(0, MAX_GUIDES)) {
    const at = isObj(g) ? r.number(g.at, 'a guide') : undefined
    if (!isObj(g) || (g.axis !== 'x' && g.axis !== 'y') || at === undefined) {
      r.note('a guide that was not well formed (dropped)')
      continue
    }
    list.push({ ...kept(g, 'guide', r), axis: g.axis, at: clamp(at, -MAX_COORD, MAX_COORD) })
  }
  if (list.length) out.guides = list
  else {
    if (!v.length) r.note('an empty list of guides (dropped)')
    delete out.guides
  }
}

/** A layout grid's columns or rows: a whole count from 1 to 1,000 (cut past it; dropped below 1), gutter and margin 0 to 1e5. */
function gridTrack(v: unknown, r: Reader): Obj | undefined {
  const n = isObj(v) ? r.number(v.count, 'a layout grid count') : undefined
  if (!isObj(v) || n === undefined || Math.round(n) < 1) {
    r.note(`a layout grid count that was not a whole number from 1 to ${count(MAX_TRACKS)} (dropped)`)
    return undefined
  }
  let c = Math.round(n)
  if (c !== n) r.note('a layout grid count that was not a whole number (rounded)')
  if (c > MAX_TRACKS) {
    r.note(`a layout grid with more than ${count(MAX_TRACKS)} columns or rows (cut to ${count(MAX_TRACKS)})`)
    c = MAX_TRACKS
  }
  const out = kept(v, 'gridTrack', r)
  out.count = c
  out.gutter = r.num(v, 'gutter', 0, 0, MAX_SIZE)
  out.margin = r.num(v, 'margin', 0, 0, MAX_SIZE)
  return out
}

/**
 * An artboard's layout grid (R25): a square size from 1 to 1,000, columns and rows (gridTrack) and a color; a part
 * that isn't one is dropped with a note, and so is a grid with nothing left to draw.
 */
function layoutGrid(out: Obj, r: Reader): void {
  const v = out.grid
  if (!isObj(v)) {
    r.note('a layout grid that was not well formed (dropped)')
    delete out.grid
    return
  }
  const g = kept(v, 'layoutGrid', r)
  if (g.size !== undefined) {
    const size = r.number(g.size, 'a layout grid size')
    if (size === undefined) {
      r.note('a layout grid size that was not a number (dropped)')
      delete g.size
    } else {
      g.size = clamp(size, 1, MAX_GRID_SIZE)
      if (g.size !== size) r.note(`a layout grid size outside 1 to ${count(MAX_GRID_SIZE)} (set to ${g.size})`)
    }
  }
  for (const k of ['columns', 'rows'] as const) {
    if (g[k] === undefined) continue
    const t = gridTrack(g[k], r)
    if (t) g[k] = t
    else delete g[k]
  }
  if (g.color !== undefined && !isColor(g.color)) {
    r.note('a layout grid color that was not a hex color (dropped)')
    delete g.color
  }
  if (g.size === undefined && g.columns === undefined && g.rows === undefined) {
    r.note('a layout grid with nothing to draw (dropped)')
    delete out.grid
    return
  }
  out.grid = g
}

function artboard(r: Reader, a: unknown, pending: { board: Obj; raw: unknown; scope: Scope }[]): Obj {
  if (!isObj(a)) damaged('an artboard is not an object')
  const out = kept(a, 'artboard', r)
  out.id = r.id(a.id)
  out.name = r.name(a.name, 'Artboard')
  out.width = r.num(a, 'width', 1080, 1, Infinity)
  out.height = r.num(a, 'height', 1080, 1, Infinity)
  if ((out.width as number) > MAX_ARTBOARD_SIDE || (out.height as number) > MAX_ARTBOARD_SIDE) throw new Error(ARTBOARD_TOO_LARGE)
  if (a.background === undefined || a.background === null) {
    if (a.background === undefined) r.grow(18)
    out.background = null
  } else {
    const p = paint(a.background, r)
    if (!p) r.note('a background that was not a paint (dropped)')
    out.background = p ?? null
  }
  let layers = a.layers
  if (!Array.isArray(layers)) {
    r.note('an artboard without layers (left empty)')
    r.grow(12)
    layers = []
  }
  const scope = newScope()
  out.layers = (layers as unknown[]).map(l => layer(r, l, 1, scope)).filter((l): l is Layer => l !== null)
  if (out.animation !== undefined) {
    if (isObj(out.animation)) {
      const an = kept(out.animation, 'animation', r)
      const duration = r.num(out.animation, 'duration', 0, 0, Infinity)
      if (duration > MAX_DURATION) r.note(TOO_LONG.duration)
      an.duration = Math.min(duration, MAX_DURATION)
      an.fps = r.num(out.animation, 'fps', 30, 1, 60)
      an.loop = r.bool(out.animation, 'loop', false)
      out.animation = an
    } else {
      r.note('an animation that was not well formed (dropped)')
      delete out.animation
    }
  }
  if (out.diagrams !== undefined) pending.push({ board: out, raw: out.diagrams, scope })
  if (out.guides !== undefined) guides(out, r)
  if (out.grid !== undefined) layoutGrid(out, r)
  if (out.reference !== undefined) {
    const ref = out.reference
    if (isObj(ref) && typeof ref.asset === 'string' && ref.asset) {
      const checked = kept(ref, 'reference', r)
      checked.placement = r.oneOf(ref.placement, ['beside', 'beneath'] as const, 'beside', 'reference placement')
      checked.opacity = r.num(ref, 'opacity', 1, 0, 1)
      out.reference = checked
    } else {
      r.note('a reference without an image asset (dropped)')
      delete out.reference
    }
  }
  if (out.link !== undefined) {
    const link = out.link
    if (isObj(link) && ['path', 'artboard', 'name'].every(k => typeof link[k] === 'string' && link[k])) {
      const checked = kept(link, 'boardLink', r)
      for (const k of ['here', 'there']) if (typeof checked[k] !== 'string') checked[k] = ''
      out.link = checked
    } else {
      r.note('an artboard link that was not well formed (dropped)')
      delete out.link
    }
  }
  if (out.feeds !== undefined && !(typeof out.feeds === 'string' && ID.test(out.feeds))) {
    r.note("an artboard's component that was not valid (dropped)")
    delete out.feeds
  }
  return out
}

/**
 * A design from what a file holds (design.json, parsed), checked against the schema in types.ts. Returns a new
 * Design; `notes`, when given, hears one plain line per kind of thing repaired or dropped, with a count.
 *
 * - Kept as they are: every field this release doesn't know, at any level (a later release's data must survive a
 *   save here), within the bounds below, and the known fields of later releases (timing effects and tracks,
 *   animation, diagrams, kit).
 * - Repaired, with a note: "true" and "false" read as booleans and numeric strings as numbers; a missing or wrong
 *   scalar gets its default (visible true, locked false, opacity 1, blend normal, rotation 0, scale 1, position and
 *   size 0, and so on); ids that aren't 1 to 64 of [A-Za-z0-9_-], or repeat one held earlier, are renamed, and
 *   connector ends, diagram layers, instances' components and override keys follow wherever it's unambiguous;
 *   names past 1,000 characters are cut and one that isn't text gets a default; numbers are clamped as the ops clamp
 *   them (coordinates to +/-1e7, sizes to 1e5); gradients keep at most 256 good stops, falling back to a color with
 *   fewer than two.
 * - Dropped, with a note: optional fields of the wrong type, override keys that aren't layers of the instance's
 *   component, images without an asset, and svg layers that fail cleaning again.
 * - Refused ("This design file is damaged: <reason>."): structural damage (no artboards, a layer or artboard that
 *   isn't an object, a layer of unknown type, a component without a group at its root) and size past the limits
 *   (100,000 layers, groups 64 deep, 10,000 components, 1,000 runs or 100,000 characters in a layer, 1,000,000 in
 *   the design). An artboard over 8192 px gets the usual message.
 *
 * - Bounded: the values of unknown fields are kept to 32 levels deep and 8 MB in all, svg layers to 16 MB of markup
 *   between them, and notes to 200 different ones ("and N more"). `size` is the length of the design.json read (when
 *   known): what the repairs write back is added to it, and past 64 MB the design is refused ("This design is too
 *   large to open (over 64 MB once repaired).") so a file can never grow past what it can be read back from.
 *
 * Pure: the same input gives the same design.
 */
export function validateDesign(raw: unknown, notes?: string[], size = 0): Design {
  if (!isObj(raw) || raw.format !== 1) throw new Error('This design file is from a newer version of gauzzaDocs or is damaged')
  if (!Array.isArray(raw.artboards) || !raw.artboards.length) damaged('it has no artboards')
  const r = new Reader(size)
  reserve(r, raw)
  const rawComponents = raw.components === undefined ? [] : raw.components
  if (!Array.isArray(rawComponents)) damaged('its components are not a list')
  if (rawComponents.length > MAX_COMPONENTS) damaged(LIMIT.components)

  // components first: their ids are what instances refer to
  const components: Obj[] = []
  for (const c of rawComponents) {
    if (!isObj(c)) damaged('a component is not an object')
    const out = kept(c, 'component', r)
    out.id = r.id(c.id, r.componentIds)
    const scope = newScope()
    r.componentScopes.set(out.id as string, scope)
    const root = layer(r, c.root, 1, scope)
    if (!root || root.type !== 'group') damaged(`component ${out.id} has no group at its root`)
    out.root = root
    out.name = r.name(c.name, 'Component')
    components.push(out)
  }

  const pending: { board: Obj; raw: unknown; scope: Scope }[] = []
  const artboards = raw.artboards.map(a => artboard(r, a, pending))

  // references, now that every id is known
  for (const { board, raw: d, scope } of pending) {
    const list = diagrams(d, scope, r)
    if (list) board.diagrams = list
    else delete board.diagrams
  }
  for (const { end, scope } of r.ends) {
    const ref = end.layer as string
    end.layer = follow(scope, ref) ?? (ID.test(ref) ? ref : '')
  }
  for (const { layer: inst, raw: given } of r.instances) {
    const ref = inst.component as string
    inst.component = follow(r.componentIds, ref) ?? (ID.test(ref) ? ref : '')
    const scope = r.componentScopes.get(inst.component as string)
    if (given === undefined) continue
    if (!isObj(given)) {
      r.note('overrides that were not well formed (dropped)')
      continue
    }
    const overrides: Record<string, Override> = Object.create(null)
    for (const [key, o] of Object.entries(given)) {
      const inner = scope ? follow(scope, key) : undefined
      if (!inner || !isObj(o)) {
        r.note("an override for a layer its component doesn't have (dropped)")
        continue
      }
      const out = kept(o, 'override', r)
      if (out.text !== undefined) {
        if (typeof out.text !== 'string') {
          r.note('override text that was not text (dropped)')
          delete out.text
        } else {
          if (out.text.length > MAX_LAYER_TEXT) damaged(LIMIT.overrideText)
          if ((r.text += out.text.length) > MAX_DESIGN_TEXT) damaged(LIMIT.text)
        }
      }
      optPaint(out, 'fill', r, false)
      optPaint(out, 'stroke', r, false)
      r.optBool(out, 'visible')
      if (out.asset !== undefined && typeof out.asset !== 'string') {
        r.note('an override image that was not text (dropped)')
        delete out.asset
      }
      // a path's data (a diagram node's icon): text, as a path layer's own d is (a key 0.2.0 keeps as unknown). One on a
      // part that isn't a path is kept: nothing draws it (withOverride applies d to paths only), so it's harmless, as an
      // unknown key is, and the ops refuse to write one
      if (out.d !== undefined && typeof out.d !== 'string') {
        r.note('override path data that was not text (dropped)')
        delete out.d
      }
      overrides[inner] = out as Override
    }
    inst.overrides = overrides
  }

  const design = kept(raw, 'design', r)
  design.format = 1
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) {
    r.note('a design id that was not valid (replaced)')
    design.id = 'design'
  }
  design.artboards = artboards
  design.components = components
  design.styles = styles(raw.styles, r)
  readBrushes(design, r)
  if (design.kit !== undefined) {
    const kit = readKit(design.kit, r)
    if (kit) design.kit = kit
    else delete design.kit
  }
  if (design.thumbnailStale !== undefined) r.optBool(design, 'thumbnailStale')
  r.optBool(design, 'textAsOutlines')
  if (design.boardRows !== undefined && !boardRows(design.boardRows)) {
    r.note('an artboard layout that was not valid (dropped)')
    delete design.boardRows
  }
  if (notes) {
    for (const [s, n] of r.notes) notes.push(n > 1 ? `${s} (${n} times)` : s)
    if (r.moreNotes) notes.push(`and ${r.moreNotes.toLocaleString('en-US')} more`)
  }
  // every object above was checked field by field against the schema; this is where the result meets its type
  return design as unknown as Design
}

/**
 * A paint layer's ground and passes (design/paint.ts): a stroke or pass that isn't well formed is dropped with a note,
 * and the picture (the asset) stays as it was painted.
 */
function paintParts(out: Obj, r: Reader): void {
  if (out.ground !== undefined && (typeof out.ground !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(out.ground))) {
    r.note('a paint layer\'s ground that was not a colour (dropped)')
    delete out.ground
  }
  if (out.passes === undefined) return
  if (!Array.isArray(out.passes)) {
    r.note('a paint layer\'s strokes that were not a list (dropped)')
    delete out.passes
    return
  }
  let total = 0
  const passes: Obj[] = []
  for (const p of out.passes as unknown[]) {
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.name !== 'string' || !Array.isArray(p.strokes)) {
      r.note('a paint pass that was not well formed (dropped)')
      continue
    }
    const strokes: unknown[] = []
    for (const st of p.strokes) {
      if (total >= MAX_PAINT_TOTAL) break
      try {
        strokes.push(checkStrokes([st], m => new Error(m))[0])
        total++
      } catch {
        r.note('a paint stroke that was not well formed (dropped)')
      }
    }
    if (total >= MAX_PAINT_TOTAL) r.note(`more than ${MAX_PAINT_TOTAL} paint strokes on a layer (the rest dropped)`)
    passes.push({ id: p.id.slice(0, 64), name: p.name.slice(0, MAX_NAME), ...(p.visible === false ? { visible: false } : {}), strokes })
  }
  out.passes = passes
}
