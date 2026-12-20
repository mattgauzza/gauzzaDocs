import { isAlongTarget } from '../design/along'
import { BUILTIN_BRUSHES, MAX_BRUSHES, brushWithFreeId, MAX_PRESSURE, NO_BRUSH, checkBrush, clampPressure, isPressure, sameBrush } from '../design/brushes'
import { fitStroke, pressureAlong, type StrokePoint } from '../design/fit'
import { type Box, boundsOf as pointsBounds, boxOf, centerOf, connectorPath, fin, layerIndex, transformedBounds, union } from '../design/geometry'
import { KIT_NOT_FOUND, KIT_PREFIX, findKitItem, kitColorRef, kitPanel, linkedKitItem, linkColor, linkComponent } from '../design/kit'
import { clone } from '../design/draft'
import { newId, walk } from '../design/model'
import { boundsOfLayers, nextNumber, oneHit, placed, refitIndexed } from './designIndex'
import { parsePath, pathBounds, pathToString, scale as scaleMatrix, transformPath } from '../design/path'
import { DEFAULT_STAR_RATIO, closedPath, shapePath } from '../design/shapes'
import { sharedAssetName } from '../design/sha256'
import { IMAGE_TOO_MANY_PIXELS, MAX_IMAGE_PIXELS, dataUriBytes, imageInfo } from '../design/svgClean'
import { cleanText, layoutText } from '../design/text'
import type {
  Artboard, BlendMode, BrushDef, Component, Design, End, FontRef, Layer, Override, Paint, Shadow, ShapeSpec, TextLayer, TextOnPath, TextRun, Timing
} from '../design/types'
import { shadowsOf, storeShadows } from '../design/effects'
import { CAPS, JOINS, MAX_DASH, MAX_SHAPE_COUNT, SHAPE_KINDS, MAX_NAME, MAX_POINTS, MAX_SHADOWS, MAX_STOPS, STROKE_ALIGNS, TOO_LONG, checkedAnimationTiming } from '../design/validate'
import type { AgentOp } from '../types'
import { OpError, type OpServices } from './types'

export { renameStyleRefs } from '../design/model'

// The design ops' working parts: finding layers on an artboard, moving and resizing them (with what they hold), and
// reading and writing their properties from what an agent or the editor sends.

const OPEN_BORDER = 'Only closed shapes can have an inside or outside border.'

/** The design an op works on (a copy), its assets, and what the op was given to measure text with. */
export interface DesignDoc {
  design: Design
  assets: Record<string, Uint8Array>
  services: OpServices
  taken?: Set<string>
}
export type GroupLayer = Layer & { type: 'group' }

/** "a", "a and b", "a, b and c": no Oxford comma. */
export const list = (items: string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

// ---------- finding layers ----------

/** Every layer on the board `ref` names: by id, else by name, else by a Group/Child path. */
export function hits(board: Artboard, ref: string): Layer[] {
  // on a drafted board, one layer found by the index, without walking the board
  const one = oneHit(board, ref)
  if (one) return [one]
  const all: { layer: Layer; path: string[] }[] = []
  walk(board.layers, (layer, _p, path) => all.push({ layer, path }))
  const byId = all.filter(e => e.layer.id === ref)
  if (byId.length) return byId.map(e => e.layer)
  const byName = all.filter(e => e.layer.name === ref)
  if (byName.length) return byName.map(e => e.layer)
  if (!ref.includes('/')) return []
  const want = ref.split('/')
  return all.filter(e => e.path.length === want.length && e.path.every((n, i) => n === want[i])).map(e => e.layer)
}

/**
 * One layer on the board, by id, unique name or path. A name shared by several fails and lists their ids; a ref that
 * matches nothing fails and lists the board's layers.
 */
export function layerOn(board: Artboard, ref: unknown): Layer {
  if (typeof ref !== 'string' || !ref) throw new OpError('Name a layer by its id, name or Group/Child path')
  const found = hits(board, ref)
  if (found.length === 1) return found[0]
  if (found.length > 1) throw new OpError(`${found.length} layers are named "${ref}": ${found.map(l => l.id).join(', ')}`)
  const choices: string[] = []
  walk(board.layers, l => void choices.push(`${shortName(l.name)} (${l.id})`))
  throw new OpError(`No layer "${ref}" on ${board.name}. ${choices.length ? `Its layers: ${upTo(choices, 20)}.` : 'It has no layers yet.'}`)
}

/** A name as a list shows it: on one line, at most 40 characters. */
export const shortName = (name: unknown): string => {
  const s = String(name ?? '').replace(/\s+/g, ' ').trim()
  return s.length > 40 ? s.slice(0, 37) + '...' : s
}

/** The first `most` items as a list, then how many more: "a, b and 3 more". */
export const upTo = (items: string[], most: number): string =>
  items.length > most ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : list(items)

/** Where a layer sits: the list holding it, its place there and the group that list belongs to (null at the top). */
export function locate(board: Artboard, id: string): { list: Layer[]; index: number; parent: GroupLayer | null } {
  // on a drafted board, found by the index, without walking the board
  const at = placed(board, id)
  if (at) return at as { list: Layer[]; index: number; parent: GroupLayer | null }
  const find = (ls: Layer[], parent: GroupLayer | null): { list: Layer[]; index: number; parent: GroupLayer | null } | null => {
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i]
      if (l.id === id) return { list: ls, index: i, parent }
      if (l.type === 'group') {
        const r = find(l.children, l)
        if (r) return r
      }
    }
    return null
  }
  const r = find(board.layers, null)
  if (!r) throw new OpError(`No layer ${id} on ${board.name}`)
  return r
}

export const contains = (outer: Layer, id: string): boolean => {
  let found = false
  walk([outer], l => {
    if (l.id === id) found = true
  })
  return found
}

/**
 * The next free "<Type> <n>" name on the board. A base that would take the name past 1,000 characters (a component's
 * long name, say) is cut first, so the name is never one reading would cut.
 */
export function nextName(board: Artboard, base: string): string {
  base = base.slice(0, MAX_NAME - 8)
  const n = nextNumber(board, base)
  if (n !== null) return `${base} ${n}`
  let most = 0
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} (\\d+)$`)
  walk(board.layers, l => {
    const m = re.exec(l.name)
    if (m) most = Math.max(most, Number(m[1]))
  })
  return `${base} ${most + 1}`
}

export function componentOf(doc: DesignDoc, ref: unknown, preferLocalName = false): Component {
  const comps = doc.design.components ?? []
  const byId = comps.find(x => x.id === ref)
  if (byId) return byId
  if (typeof ref === 'string') {
    const local = comps.find(x => x.name === ref)
    if (local && (preferLocalName || !ref.startsWith(KIT_PREFIX))) return local
    const resolved = kitReference(doc, 'component', ref)
    if (resolved) {
      const component = doc.design.components.find(c => c.id === resolved)
      if (component) return component
    }
    if (local) return local
    if (!resolved && ref.startsWith(KIT_PREFIX)) linkKitItem(doc, 'component', kitSourceName(ref))
  }
  throw new OpError(comps.length ? `No component "${String(ref)}". Components: ${comps.map(x => x.name).join(', ')}` : `No component "${String(ref)}"`)
}

export const kitSourceName = (name: string): string => name.startsWith(KIT_PREFIX) ? name.slice(KIT_PREFIX.length) : name

export function assertOwnKitName(design: Design, kind: 'component' | 'color', name: string): void {
  const ref = kind === 'component' ? design.components.find(c => c.name === name)?.id : name
  if (ref && linkedKitItem(design, kind, ref)) throw new OpError(`${name} comes from the brand kit. Detach it to change it here.`)
}

/** Resolve a current source or a saved kit copy, including its displayed alias. */
export function kitReference(doc: DesignDoc, kind: 'color' | 'component', ref: string): string | undefined {
  const source = kitSourceName(ref)
  const kit = doc.services.kit
  if (kit && (!doc.design.kit || doc.design.kit.kitId === kit.design.id)) {
    const sources = kind === 'color' ? kit.design.styles.colors : kit.design.components
    if (sources.some(c => c.name === source)) return linkKitItem(doc, kind, source).ref
    if (ref.startsWith(KIT_PREFIX)) {
      const panel = kitPanel(doc.design, kit)
      const alias = (kind === 'color' ? panel.colors : panel.components).find(c => c.ref === ref)
      if (alias) return linkKitItem(doc, kind, alias.name).ref
    }
  }
  const saved = findKitItem(doc.design, ref, kind) ?? (source !== ref ? findKitItem(doc.design, source, kind) : undefined)
  if (saved) return kind === 'color' ? kitColorRef(saved) : saved.local
  return undefined
}

/** Adopt the copy without replacing the artboard or layer objects the current op is still editing. */
export function linkKitItem(doc: DesignDoc, kind: 'color' | 'component', name: string): { ref: string; changed: boolean } {
  const kit = doc.services.kit
  if (!kit) throw new OpError(KIT_NOT_FOUND)
  const target = { design: doc.design, assets: doc.assets }
  let linked: { file: typeof target; ref: string }
  try {
    if (kind === 'color') linked = linkColor(target, kit, name)
    else {
      const { file, local } = linkComponent(target, kit, name, doc.taken)
      linked = { file, ref: local }
    }
  } catch (error) {
    throw new OpError((error as Error).message)
  }
  if (linked.file === target) return { ref: linked.ref, changed: false }
  const design = linked.file.design
  const taken = doc.taken
  if (taken && kind === 'component') {
    const previous = new Set(doc.design.components.map(c => c.id))
    for (const component of design.components) {
      if (previous.has(component.id)) continue
      taken.add(component.id)
      walk([component.root], l => { taken.add(l.id) })
    }
  }
  doc.design.kit = design.kit
  doc.design.styles.colors = design.styles.colors
  doc.design.components = design.components
  if (design.brushes) doc.design.brushes = design.brushes
  Object.assign(doc.assets, linked.file.assets)
  return { ref: linked.ref, changed: true }
}

// ---------- geometry ----------

/** Where a layer draws, as an upright box: its box after its own rotation and scale. */
export { boundsOf, boundsOfLayers, measured } from './designIndex'

/**
 * Fits every group holding one of `ids` (and the groups themselves) to its children again, innermost first. Groups
 * that are rotated or scaled keep their box, so what they draw doesn't move.
 */
export function refit(board: Artboard, ids: Set<string>): void {
  // a drafted board finds the groups by its index; a plain one (or a stale index) walks
  if (refitIndexed(board, ids)) return
  const go = (ls: Layer[]): boolean => {
    let any = false
    for (const l of ls) {
      let hit = ids.has(l.id)
      if (l.type === 'group') {
        if (go(l.children)) hit = true
        if (hit && l.children.length && !fin(l.rotation, 0) && fin(l.scaleX, 1) === 1 && fin(l.scaleY, 1) === 1) {
          const b = boundsOfLayers(l.children)
          Object.assign(l, { x: b.x, y: b.y, width: b.w, height: b.h })
        }
      }
      if (hit) any = true
    }
    return any
  }
  go(board.layers)
}

/**
 * Fits every connector's box to the route it draws (the renderer's connectorPath: its own points, or between its ends),
 * so the box stays right after an end moves, resizes, rotates or goes, and a single-layer export (svg get) isn't cut
 * off. A connector with an end missing draws nothing and keeps its box. The route's size is held to what reading keeps.
 * On an artboard, the groups holding a connector whose box changed are fitted again too (the op's own refit ran
 * before), so a group's frame and its svg --get hold the whole route.
 */
export function fitConnectors(design: Design): void {
  const fit = (layers: Layer[], artboard: Artboard): Set<string> => {
    const index = layerIndex(layers)
    const moved = new Set<string>()
    walk(layers, l => {
      if (l.type !== 'connector') return
      const pts = connectorPath(design, artboard, l, index)
      if (pts.length < 2) return
      const b = pointsBounds(pts)
      const next = {
        x: Math.min(MAX_COORD, Math.max(-MAX_COORD, b.x)), y: Math.min(MAX_COORD, Math.max(-MAX_COORD, b.y)),
        width: Math.min(MAX_SIZE, b.w), height: Math.min(MAX_SIZE, b.h)
      }
      if (next.x !== l.x || next.y !== l.y || next.width !== l.width || next.height !== l.height) {
        Object.assign(l, next)
        moved.add(l.id)
      }
    })
    return moved
  }
  for (const a of design.artboards) {
    const moved = fit(a.layers, a)
    if (moved.size) refit(a, moved)
  }
  for (const c of design.components ?? []) if (c.root) fit([c.root], EMPTY_ARTBOARD)
}
const EMPTY_ARTBOARD: Artboard = { id: '', name: '', width: 0, height: 0, background: null, layers: [] }

/** Moves a layer and everything in it. Groups hold their children in artboard coordinates, so they move too. */
export function shift(l: Layer, dx: number, dy: number): void {
  if (!dx && !dy) return
  walk([l], x => {
    x.x = fin(x.x, 0) + dx
    x.y = fin(x.y, 0) + dy
    if (x.type === 'connector' && Array.isArray(x.points)) x.points = x.points.map(([px, py]) => [px + dx, py + dy] as [number, number])
  })
}

/** What a group does to a layer inside it, carried onto the layer: rotation and scale about the group's center, opacity, hiding. */
export function carryGroup(g: Layer, k: Layer): void {
  const [cx, cy] = centerOf(boxOf(g))
  const r = fin(g.rotation, 0)
  const sx = fin(g.scaleX, 1)
  const sy = fin(g.scaleY, 1)
  const a = (r * Math.PI) / 180
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6 // so a half turn doesn't leave 1e-15 behind
  if (r || sx !== 1 || sy !== 1) {
    const [kx, ky] = centerOf(boxOf(k))
    const px = (kx - cx) * sx
    const py = (ky - cy) * sy
    shift(k, r6(cx + px * Math.cos(a) - py * Math.sin(a)) - kx, r6(cy + px * Math.sin(a) + py * Math.cos(a)) - ky)
    k.rotation = fin(k.rotation, 0) + r
    k.scaleX = fin(k.scaleX, 1) * sx
    k.scaleY = fin(k.scaleY, 1) * sy
  }
  k.opacity = fin(k.opacity, 1) * Math.min(1, Math.max(0, fin(g.opacity, 1)))
  if (!g.visible) k.visible = false
}

/** Path data scaled from its box's top left (0,0). */
const scaleD = (d: string, sx: number, sy: number): string => pathToString(transformPath(parsePath(d), scaleMatrix(sx, sy)))

/**
 * Resizes a layer to w x h from its top left. A group's children scale with it; a path's data, and the path text runs
 * along, scale to its box.
 */
export function resize(l: Layer, w: number, h: number): void {
  const b = boxOf(l)
  const sx = b.w ? w / b.w : 1
  const sy = b.h ? h / b.h : 1
  walk([l], x => {
    const nb = boxOf(x)
    const nw = x === l ? w : nb.w * sx
    const nh = x === l ? h : nb.h * sy
    x.x = b.x + (nb.x - b.x) * sx
    x.y = b.y + (nb.y - b.y) * sy
    if (x.type === 'path' && (nw !== nb.w || nh !== nb.h)) {
      x.d = scaleD(x.d, nb.w ? nw / nb.w : 1, nb.h ? nh / nb.h : 1)
    }
    // text along a path: its path scales with its box, as a path layer's data does (R28)
    if (x.type === 'text' && x.onPath && typeof x.onPath.d === 'string' && (nw !== nb.w || nh !== nb.h)) {
      x.onPath = { ...x.onPath, d: scaleD(x.onPath.d, nb.w ? nw / nb.w : 1, nb.h ? nh / nb.h : 1) }
    }
    if (x.type === 'connector' && Array.isArray(x.points)) {
      x.points = x.points.map(([px, py]) => [b.x + (px - b.x) * sx, b.y + (py - b.y) * sy] as [number, number])
    }
    x.width = nw
    x.height = nh
  })
}

// ---------- property values ----------

export const BLENDS: readonly BlendMode[] = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light',
  'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
]
const COMMON = [
  'name', 'x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY', 'opacity', 'blend', 'visible', 'locked', 'fill',
  'stroke', 'strokeWidth', 'dash', 'cap', 'join', 'shadow', 'shadows', 'blur', 'timing'
]
export const TEXT_PROPS = ['text', 'runs', 'font', 'size', 'weight', 'italic', 'color', 'align', 'valign', 'mode', 'letterSpacing', 'lineHeight', 'underline', 'strike', 'caps', 'outlines']
const BY_TYPE: Record<string, string[]> = {
  rect: ['radius', 'strokeAlign'],
  ellipse: ['strokeAlign'],
  line: ['arrow'],
  path: ['d', 'strokeAlign', 'arrow', 'shape', 'brush', 'pressure'],
  text: [...TEXT_PROPS, 'onPath'],
  image: ['data', 'asset', 'fit'],
  paint: ['data', 'asset', 'fit'],
  group: ['clip', 'maskMode', 'maskInvert'],
  instance: ['component', 'overrides'],
  connector: ['from', 'to', 'label', 'route', 'arrow', 'points'],
  svg: []
}
const ALIASES: Record<string, string> = { w: 'width', h: 'height' }
/** The font a new text layer or run gets when none is named: installed on Windows and macOS, and metric twins elsewhere. */
export const DEFAULT_FONT: FontRef = { family: 'Arial', weight: 400, style: 'normal' }
/** Coordinates an op writes are clamped to +/- this, and sizes (width, height, font size, stroke width) to MAX_SIZE. */
export const MAX_COORD = 1e7
export const MAX_SIZE = 1e5
export const coord = (key: string, v: unknown): number => Math.min(MAX_COORD, Math.max(-MAX_COORD, number(key, v)))
const size = (key: string, v: unknown, min: number): number => Math.min(MAX_SIZE, number(key, v, min))
/** A number clamped to +/- `most`, as reading clamps it (rotation, scale, spacing and the like). */
const within = (key: string, v: unknown, most: number): number => Math.min(most, Math.max(-most, number(key, v)))

export const number = (key: string, v: unknown, min?: number, max?: number): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new OpError(`${key} must be a number`)
  if (min !== undefined && n < min) throw new OpError(`${key} must be ${min} or more`)
  if (max !== undefined && n > max) throw new OpError(`${key} must be ${max} or less`)
  return n
}
export const bool = (key: string, v: unknown): boolean => {
  if (typeof v === 'boolean') return v
  if (v === 'true' || v === 'false') return v === 'true'
  throw new OpError(`${key} must be true or false`)
}
export const oneOf = <T extends string>(key: string, v: unknown, options: readonly T[]): T => {
  if (typeof v === 'string' && (options as readonly string[]).includes(v)) return v as T
  throw new OpError(`${key} must be ${list(options.map(String)).replace(/ and ([^ ]+)$/, ' or $1')}`)
}
export const text = (key: string, v: unknown): string => {
  if (typeof v !== 'string') throw new OpError(`${key} must be text`)
  return cleanText(v)
}
/** A name on one line, never empty, and at most 1,000 characters (reading cuts a longer one). */
export const nameOf = (key: string, v: unknown): string => {
  const name = text(key, v).replace(/[\r\n\t]+/g, ' ').trim()
  if (!name) throw new OpError(`${key} must not be empty`)
  if (name.length > MAX_NAME) throw new OpError(TOO_LONG.name)
  return name
}

/** #rgb, #rrggbb or #rrggbbaa, lower case and at least six digits; null for anything else. */
export function hexColor(v: unknown): string | null {
  const m = typeof v === 'string' ? /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim()) : null
  if (!m) return null
  const h = m[1].toLowerCase()
  return '#' + (h.length === 3 ? h.replace(/./g, c => c + c) : h)
}

function styleRef(doc: DesignDoc, name: string, key: string, explicitKit = false): Paint {
  if (!name) throw new OpError(`${key} names a color style without a name`)
  if (name.length > MAX_NAME) throw new OpError(TOO_LONG.name)
  const colors = doc.design.styles?.colors ?? []
  const local = colors.some(c => c.name === name)
  const prefixed = name.startsWith(KIT_PREFIX)
  if (local && (!explicitKit || !prefixed)) return { type: 'style', ref: name }
  const ref = kitReference(doc, 'color', name)
  if (ref || local) return { type: 'style', ref: ref ?? name }
  if (prefixed) return { type: 'style', ref: linkKitItem(doc, 'color', kitSourceName(name)).ref }
  throw new OpError(
    colors.length ? `No color style "${name}". Color styles: ${colors.map(c => c.name).join(', ')}` : `No color style "${name}". Add one with the style op first.`
  )
}

export const ALONG_ONLY_STROKES = 'Along-stroke color works on the strokes of paths, lines, rectangles and ellipses.'

export { isAlongTarget }

/** A paint from what an op says: #hex, style:<name>, none (or null), or a paint object. `allowAlong` lets an along paint through. */
export function paintOf(doc: DesignDoc, key: string, v: unknown, allowAlong = false): Paint | null {
  const bad = () => new OpError(`${key} must be a color like #rrggbb, style:<name>, none or a paint ({ type: "color", color })`)
  if (v === null || v === 'none') return null
  if (typeof v === 'string') {
    const s = v.trim()
    if (/^style:/i.test(s)) return styleRef(doc, s.slice(6).trim(), key, true)
    const c = hexColor(s)
    if (c) return { type: 'color', color: c }
    // a paint written as JSON text, so --fill '{"type":"linear","stops":[...]}' works from a command line
    if (s.startsWith('{')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(s)
      } catch {
        throw new OpError(`${key}: that JSON doesn't parse.`)
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return paintOf(doc, key, parsed, allowAlong)
    }
    throw bad()
  }
  if (!v || typeof v !== 'object') throw bad()
  const p = v as Record<string, unknown>
  if (p.type === 'color') {
    const c = hexColor(p.color)
    if (!c) throw bad()
    return { type: 'color', color: c }
  }
  if (p.type === 'style') return styleRef(doc, typeof p.ref === 'string' ? p.ref : '', key)
  if (p.type === 'along' && !allowAlong) throw new OpError(ALONG_ONLY_STROKES)
  if (p.type === 'linear' || p.type === 'radial' || p.type === 'along') {
    if (!Array.isArray(p.stops) || p.stops.length < 2) throw new OpError(`${key}: a gradient needs at least two stops`)
    if (p.stops.length > MAX_STOPS) throw new OpError(TOO_LONG.stops)
    const n = p.stops.length
    const stops = p.stops.map((s: unknown, i) => {
      const o = (s ?? {}) as Record<string, unknown>
      const color = hexColor(o.color)
      if (!color) throw new OpError(`${key}: stop ${i + 1} needs a color like #rrggbb`)
      return { offset: number(`${key} stop ${i + 1} offset`, o.offset ?? i / (n - 1), 0, 1), color }
    })
    if (p.type === 'along') return { type: 'along', stops }
    const out: Paint = { type: p.type, stops }
    if (p.angle !== undefined) out.angle = within(`${key} angle`, p.angle, MAX_COORD)
    return out
  }
  throw bad()
}

/**
 * A font with another weight or style. A packed asset and a postscript name pick out one face, so another face lets go
 * of them; the op then takes a face of that family, weight and style the design already packs, or packs or outlines
 * the new one, as for any new text (keepFonts). The same face keeps them.
 */
export function otherFace(f: FontRef, change: Partial<Pick<FontRef, 'weight' | 'style'>>): FontRef {
  const next = { ...f, ...change }
  if (next.weight === f.weight && next.style === f.style) return f
  delete next.asset
  delete next.postscript
  return next
}

export function fontOf(v: unknown, fallback: FontRef = DEFAULT_FONT): FontRef {
  const long = (s: unknown): boolean => typeof s === 'string' && s.trim().length > MAX_NAME
  if (typeof v === 'string' && v.trim()) {
    if (long(v)) throw new OpError(TOO_LONG.name)
    return { family: v.trim(), weight: fallback.weight, style: fallback.style }
  }
  if (v && typeof v === 'object') {
    const f = v as Record<string, unknown>
    if (typeof f.family !== 'string' || !f.family.trim()) throw new OpError('font needs a family')
    if (long(f.family) || long(f.postscript)) throw new OpError(TOO_LONG.name)
    const out: FontRef = {
      family: f.family.trim(),
      weight: f.weight === undefined ? 400 : number('font weight', f.weight, 1, 1000),
      style: f.style === undefined ? 'normal' : oneOf('font style', f.style, ['normal', 'italic'] as const)
    }
    if (typeof f.postscript === 'string' && f.postscript) out.postscript = f.postscript
    if (typeof f.asset === 'string' && f.asset) out.asset = f.asset
    return out
  }
  throw new OpError('font must be a family name or { family, weight, style }')
}

/** An image's bytes from a data URL or base64, stored as an asset named by its hash. Refused past 50 megapixels. */
export function imageAsset(doc: DesignDoc, v: unknown): { asset: string; width: number; height: number } {
  const s = typeof v === 'string' ? v.trim() : ''
  const data = /^data:/i.test(s) ? dataUriBytes(s) : /^[A-Za-z0-9+/\s]+={0,2}$/.test(s) ? dataUriBytes(`data:;base64,${s}`) : null
  const bytes = v instanceof Uint8Array ? v : data?.bytes
  const info = bytes && imageInfo(bytes)
  if (!bytes || !info || !info.width || !info.height) throw new OpError('An image must be a PNG, JPEG, GIF or WebP, given as a data URL or base64.')
  if (info.width * info.height > MAX_IMAGE_PIXELS) throw new OpError(IMAGE_TOO_MANY_PIXELS)
  const asset = sharedAssetName(bytes, info.type)
  doc.assets[asset] = bytes
  return { asset, width: info.width, height: info.height }
}

export function existingAsset(doc: DesignDoc, v: unknown): string {
  if (typeof v !== 'string' || !Object.prototype.hasOwnProperty.call(doc.assets, v)) throw new OpError(`No asset "${String(v)}" in this design`)
  return v
}

export function endOf(board: Artboard, key: string, v: unknown): End {
  if (typeof v === 'string') return { layer: layerOn(board, v).id }
  if (v && typeof v === 'object') {
    const e = v as Record<string, unknown>
    const out: End = { layer: layerOn(board, e.layer).id }
    if (e.side !== undefined) out.side = oneOf(`${key} side`, e.side, ['auto', 'top', 'right', 'bottom', 'left'] as const)
    return out
  }
  throw new OpError(`${key} must name a layer`)
}

/**
 * One shadow from an op: x and y, blur (0 or more), spread (negative shrinks it), color (#00000040 when left out) and
 * inner. A spread of 0 and inner false are left out, so a plain drop shadow is the shape 1a wrote (R17).
 */
function shadowOf(v: unknown, key = 'shadow'): Shadow {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new OpError(`${key} must be { x, y, blur, spread?, color, inner? }${key === 'shadow' ? ' or none' : ''}`)
  }
  const s = v as Record<string, unknown>
  const color = hexColor(s.color ?? '#00000040')
  if (!color) throw new OpError(`${key} color must be like #rrggbb or #rrggbbaa`)
  const out: Shadow = { x: coord(`${key} x`, s.x ?? 0), y: coord(`${key} y`, s.y ?? 0), blur: size(`${key} blur`, s.blur ?? 0, 0), color }
  const spread = s.spread === undefined ? 0 : within(`${key} spread`, s.spread, MAX_SIZE)
  if (spread) out.spread = spread
  if (s.inner !== undefined && bool(`${key} inner`, s.inner)) out.inner = true
  return out
}

/** A layer's shadows from an op: a list of at most 8, or none (null, "none" or an empty list). */
function shadowListOf(v: unknown): Shadow[] {
  if (v === null || v === 'none') return []
  if (!Array.isArray(v)) throw new OpError('shadows must be a list of { x, y, blur, spread?, color, inner? }, or none')
  if (v.length > MAX_SHADOWS) throw new OpError(TOO_LONG.shadows)
  return v.map((s, i) => shadowOf(s, `shadow ${i + 1}`))
}

const RADIUS_MESSAGE = 'radius must be a number or four numbers: top left, top right, bottom right, bottom left'

/** A corner radius from an op: a number, four numbers or "a b c d", each 0 or more and held to MAX_SIZE (R16). */
function radiiOf(v: unknown): [number, number, number, number] {
  const parts = typeof v === 'string' && v.trim() ? v.trim().split(/[\s,]+/) : Array.isArray(v) ? v : [v]
  const ok = (x: unknown) => (typeof x === 'number' && Number.isFinite(x)) || (typeof x === 'string' && x.trim() !== '' && Number.isFinite(Number(x)))
  if ((parts.length !== 1 && parts.length !== 4) || (Array.isArray(v) && parts.length !== 4) || !parts.every(ok)) throw new OpError(RADIUS_MESSAGE)
  const r = parts.map(x => size('radius', x, 0))
  return (r.length === 1 ? [r[0], r[0], r[0], r[0]] : r) as [number, number, number, number]
}

/** A coordinate a flip moved, to a millionth of a px, so flipping back lands on the very number it started from. */
const flipRound = (v: number): number => Math.round(v * 1e6) / 1e6

/**
 * Mirrors a layer in place in its parent's space (R23): its scaleX (axis x) or scaleY (axis y) and its rotation are
 * negated, and its box moves so its center lands at `2 * about - center` along that axis. A group's children (and a
 * connector's points) move with it; its own negated scale mirrors them. Each moved coordinate is rounded to a
 * millionth of a px, so flipping twice about the same line gives back the exact numbers, fractions included.
 */
export function mirrored(l: Layer, axis: 'x' | 'y', about: number): void {
  const b = boxOf(l)
  const d = 2 * (about - (axis === 'x' ? b.x + b.w / 2 : b.y + b.h / 2))
  walk([l], x => {
    if (axis === 'x') x.x = flipRound(fin(x.x, 0) + d)
    else x.y = flipRound(fin(x.y, 0) + d)
    if (x.type === 'connector' && Array.isArray(x.points)) {
      x.points = x.points.map(([px, py]) => (axis === 'x' ? [flipRound(px + d), py] : [px, flipRound(py + d)]) as [number, number])
    }
  })
  if (axis === 'x') l.scaleX = 0 - fin(l.scaleX, 1)
  else l.scaleY = 0 - fin(l.scaleY, 1)
  // 0 - r keeps an upright layer at 0 rather than -0
  l.rotation = 0 - fin(l.rotation, 0)
}

/** A layer's timing in seconds, with its start at or before its end. */
function timingOf(v: unknown): Timing | undefined {
  if (v === null || v === 'none') return undefined
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new OpError('timing must be an object, or none')
  const given = v as Record<string, unknown>
  const t: Timing = {}
  if (given.start !== undefined) t.start = Math.min(MAX_COORD, number('timing start', given.start, 0))
  if (given.end !== undefined) t.end = Math.min(MAX_COORD, number('timing end', given.end, 0))
  if (t.start !== undefined && t.end !== undefined && t.start > t.end) throw new OpError('timing start must be at or before its end')
  return Object.assign(t, checkedAnimationTiming(given, message => { throw new OpError(message) }))
}

/** What an instance can override on one of its parts, read from an op's props. */
export const OVERRIDE_PROPS = ['text', 'fill', 'stroke', 'visible', 'data', 'asset', 'd']

/**
 * One part's override from props (text, fill, stroke, visible, an image as data or asset, and a path part's data d),
 * on top of `o`. `part` is the component's layer it's for: d is refused on any other kind of layer.
 */
export function overrideOf(doc: DesignDoc, props: Record<string, unknown>, o: Override = {}, part?: Layer): Override {
  const out: Override = { ...o }
  for (const [k, v] of Object.entries(props)) {
    if (!OVERRIDE_PROPS.includes(k)) throw new OpError('An instance can override text, fill, stroke, visible and image of its parts, and the path data (d) of a path part')
    if (k === 'd') {
      if (part && part.type !== 'path') throw new OpError('Only a path part can override d')
      if (typeof v !== 'string' || !parsePath(v).length) throw new OpError('d must be SVG path data')
      out.d = v.trim()
    } else if (k === 'text') out.text = text('text', v)
    else if (k === 'fill' || k === 'stroke') {
      const p = paintOf(doc, k, v, k === 'stroke' && !!part && isAlongTarget(part, 'stroke'))
      if (p) out[k] = p
      else delete out[k]
    } else if (k === 'visible') out.visible = bool('visible', v)
    else if (k === 'data') out.asset = imageAsset(doc, v).asset
    else out.asset = existingAsset(doc, v)
  }
  return out
}

/**
 * A whole set of overrides for an instance of `comp`, keyed by the ids of the component's own layers; {} resets them.
 * Built without a prototype, so no key (__proto__ included) can reach one.
 */
function overridesOf(doc: DesignDoc, comp: Component, v: unknown): Record<string, Override> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new OpError('overrides must be an object keyed by inner layer id')
  const inner = new Map<string, Layer>()
  if (comp.root) walk([comp.root], l => inner.set(l.id, l))
  const out = Object.create(null) as Record<string, Override>
  for (const [id, o] of Object.entries(v as Record<string, unknown>)) {
    if (!inner.has(id)) throw new OpError(`No layer ${id} in component ${comp.name}.`)
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new OpError(`The override for ${id} must be an object`)
    out[id] = overrideOf(doc, o as Record<string, unknown>, {}, inner.get(id))
  }
  return out
}

/** The per-run flags that change how text is drawn, not what it says (R27). */
const DECORATIONS = ['underline', 'strike', 'caps'] as const

export function runsOf(doc: DesignDoc, v: unknown): TextRun[] {
  if (!Array.isArray(v) || !v.length) throw new OpError('runs must be a list of { text, font, size, color? }')
  return v.map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>
    const run: TextRun = { text: text(`run ${i + 1} text`, r.text ?? ''), font: fontOf(r.font ?? DEFAULT_FONT.family), size: size(`run ${i + 1} size`, r.size ?? 24, 0.1) }
    if (r.color !== undefined) {
      const p = paintOf(doc, `run ${i + 1} color`, r.color)
      if (p) run.color = p
    }
    if (r.letterSpacing !== undefined) run.letterSpacing = within(`run ${i + 1} letterSpacing`, r.letterSpacing, MAX_SIZE)
    if (r.lineHeight !== undefined) run.lineHeight = size(`run ${i + 1} lineHeight`, r.lineHeight, 0)
    // each is left out when off, so a run set back to plain reads as one that never changed (R27)
    for (const k of DECORATIONS) if (r[k] !== undefined && bool(`run ${i + 1} ${k}`, r[k])) run[k] = true
    return run
  })
}

/** The props an op passes, with w and h read as width and height, and anything the layer type can't take refused. */
export function propsOf(op: AgentOp, type: string): Record<string, unknown> {
  const allowed = [...COMMON, ...(BY_TYPE[type] ?? [])]
  if (type === 'path' && op.op === 'add' && op.type === 'path') allowed.push('points', 'smoothing')
  const raw = op.props === undefined ? {} : op.props
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new OpError('props must be an object')
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = ALIASES[k] ?? k
    if (key === 'id' || key === 'type') throw new OpError(`A layer's ${key} can't be set`)
    if (!allowed.includes(key)) throw new OpError(`Unknown property "${k}" for a ${type} layer. It takes: ${allowed.join(', ')}`)
    out[key] = v
  }
  return out
}

// ---------- copy and paste style (R24) ----------

/**
 * What a style is: a layer's look, as props `set` takes. Fill and stroke with the stroke's width, dash, alignment, caps
 * and joins; an arrowhead (lines, open paths and connectors); opacity, blend, shadows (the whole list) and blur; a
 * rect's corner radius; and for text the first run's font, size, weight, italic, letter spacing, line height,
 * underline, strikethrough and all caps, with its color as fill. In this order, so a font comes
 * before the weight and italic that pick its face.
 */
export const STYLE_KEYS: string[] = [
  'fill', 'stroke', 'strokeWidth', 'dash', 'strokeAlign', 'cap', 'join', 'arrow', 'brush', 'opacity', 'blend', 'shadows', 'blur', 'radius',
  'font', 'size', 'weight', 'italic', 'letterSpacing', 'lineHeight', 'underline', 'strike', 'caps'
]
/** The keys that paint a fill or stroke, which only layers that draw one take. */
const PAINT_STYLE = new Set(['fill', 'stroke', 'strokeWidth', 'dash', 'strokeAlign', 'cap', 'join', 'arrow'])
/** Layers that draw a fill or stroke of their own: a group, picture, instance or svg layer would keep one it never draws. */
const PAINTED = new Set(['rect', 'ellipse', 'line', 'path', 'text', 'connector'])

/** The style keys a layer of this type takes, in STYLE_KEYS order. */
export function styleKeysFor(type: string): string[] {
  const takes = new Set([...COMMON, ...(BY_TYPE[type] ?? [])])
  return STYLE_KEYS.filter(k => takes.has(k) && (PAINTED.has(type) || !PAINT_STYLE.has(k)))
}

/** Whether a pasted value is an along-stroke paint. */
export function isAlongPaint(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'along'
}

/**
 * Whether a layer takes a pasted style's `value` for `key` (R21): an arrow is for lines and open paths, so a closed
 * path takes only none (which clears one it has), and a connector has no start. Every other key goes to any layer that
 * has it. Pasting decides this per layer, so the value rules live here and nowhere else.
 */
export function styleTakes(l: Layer, key: string, value: unknown): boolean {
  if ((key === 'fill' || key === 'stroke') && isAlongPaint(value) && !isAlongTarget(l, key)) return false
  // an open path has no inside or outside for a border to sit on
  if (key === 'strokeAlign') return !(l.type === 'path' && !closedPath(l.d) && value !== 'center')
  if (key !== 'arrow') return true
  if (l.type === 'connector') return value !== 'start'
  if (l.type === 'path' && closedPath(l.d)) return value === 'none'
  return true
}

/**
 * A layer's style as props `set` takes (STYLE_KEYS, the ones its type has): what it leaves out at its default is given
 * as that default (no stroke as "none", no shadows as an empty list), so pasting it makes another layer look the same.
 * A paint is #hex, style:<name>, "none" or a gradient; with `resolve`, a color style becomes its color, for a design
 * that may not have that style. Text's letter spacing, underline, strikethrough and all caps are always given (0 or
 * false when its first run sets none); its line height only when the run sets one.
 */
export function styleProps(design: Design, l: Layer, opts: { resolve: boolean; exactPaints?: boolean }): Record<string, unknown> {
  const paint = (p: Paint | null | undefined): unknown => {
    if (!p) return 'none'
    if (p.type === 'color') return p.color
    if (p.type === 'style') {
      const named = opts.resolve ? design.styles?.colors?.find(c => c.name === p.ref)?.color : undefined
      return named ?? (opts.exactPaints ? { ...p } : `style:${p.ref}`)
    }
    return clone(p)
  }
  const keys = new Set(styleKeysFor(l.type))
  const run = l.type === 'text' ? l.runs?.[0] : undefined
  const out: Record<string, unknown> = {}
  if (keys.has('fill')) out.fill = l.type === 'text' ? paint(run?.color ?? l.fill ?? { type: 'color', color: '#000000' }) : paint(l.fill)
  if (keys.has('stroke')) out.stroke = paint(l.stroke)
  // a stroke left at its width draws 1 px wide
  if (keys.has('strokeWidth') && (typeof l.strokeWidth === 'number' || (l.stroke && l.type !== 'connector'))) out.strokeWidth = fin(l.strokeWidth, 1)
  if (keys.has('dash')) out.dash = Array.isArray(l.dash) && l.dash.length ? [...l.dash] : 'none'
  if (keys.has('strokeAlign')) out.strokeAlign = l.strokeAlign ?? 'center'
  if (keys.has('cap')) out.cap = l.cap ?? 'butt'
  if (keys.has('join')) out.join = l.join ?? 'miter'
  if (keys.has('arrow')) out.arrow = (l as { arrow?: string }).arrow ?? 'none'
  if (l.type === 'path') {
    out.brush = l.brush ?? NO_BRUSH
    if (opts.resolve && l.brush) {
      const def = design.brushes?.find(b => b.id === l.brush)
      if (def) out.brushDef = clone(def)
    }
  }
  out.opacity = fin(l.opacity, 1)
  out.blend = l.blend || 'normal'
  out.shadows = shadowsOf(l).map(s => ({ ...s }))
  out.blur = fin(l.blur, 0)
  if (keys.has('radius')) out.radius = Array.isArray(l.radii) && l.radii.length === 4 ? [...l.radii] : fin(l.radius, 0)
  if (run && keys.has('font')) {
    out.font = run.font.family
    out.size = run.size
    out.weight = run.font.weight
    out.italic = run.font.style === 'italic'
    // letter spacing left out is 0, so it's always given; line height has no value meaning "left out", so it's given
    // only when the run sets one
    out.letterSpacing = fin(run.letterSpacing, 0)
    if (typeof run.lineHeight === 'number') out.lineHeight = run.lineHeight
    // off is given as false, so pasting onto an underlined text takes the underline off (R27)
    for (const k of DECORATIONS) out[k] = run[k] === true
  }
  return out
}

/**
 * Writes props onto a layer. Text props reach every run; a new size of a path scales its data, and of a group its
 * children; x and y move a group's children with it. A path given new data and a size in one set keeps the data as
 * given along each side the data already fills (a node edit sends both), and scales it along any other. Coordinates are clamped to +/- MAX_COORD and sizes to MAX_SIZE.
 * Returns the names of what was written, for the summary; `notes` hears of anything else that changed with them.
 */
export function writeProps(doc: DesignDoc, board: Artboard, l: Layer, props: Record<string, unknown>, notes: string[] = []): string[] {
  const L = l as Layer & Record<string, unknown>
  const runs = (f: (r: TextRun) => void) => {
    if (l.type === 'text') for (const r of l.runs) f(r)
  }
  let w: number | undefined
  let h: number | undefined
  let dx = 0
  let dy = 0
  for (const [key, v] of Object.entries(props)) {
    switch (key) {
      case 'name':
        l.name = nameOf('name', v)
        break
      case 'x':
        dx = coord('x', v) - fin(l.x, 0)
        break
      case 'y':
        dy = coord('y', v) - fin(l.y, 0)
        break
      case 'width':
        w = size('width', v, 0)
        break
      case 'height':
        h = size('height', v, 0)
        break
      // clamped as reading clamps them, so a design comes back as it was saved
      case 'rotation':
        l.rotation = within(key, v, MAX_COORD)
        break
      case 'scaleX':
      case 'scaleY':
        L[key] = within(key, v, MAX_SIZE)
        break
      case 'strokeWidth':
        L[key] = size(key, v, 0)
        break
      case 'blur': {
        // no blur is left out, so a pasted style without one leaves no trace
        const b = size(key, v, 0)
        if (b) l.blur = b
        else delete l.blur
        break
      }
      case 'radius': {
        // four equal corners are one radius, as 1a wrote it; corners that differ are radii, and radius goes (R16)
        const r = radiiOf(v)
        if (r.every(x => x === r[0])) {
          l.radius = r[0]
          delete l.radii
        } else {
          l.radii = r
          delete l.radius
        }
        break
      }
      case 'letterSpacing':
      case 'lineHeight': {
        const n = key === 'lineHeight' ? size(key, v, 0) : within(key, v, MAX_SIZE)
        runs(r => (r[key] = n))
        break
      }
      case 'underline':
      case 'strike':
      case 'caps': {
        const on = bool(key, v)
        runs(r => {
          if (on) r[key] = true
          else delete r[key]
        })
        break
      }
      case 'opacity':
        l.opacity = number('opacity', v, 0, 1)
        break
      case 'blend':
        l.blend = oneOf('blend', v, BLENDS)
        break
      case 'visible':
      case 'locked':
      case 'clip':
      case 'outlines':
        L[key] = bool(key, v)
        break
      case 'fill':
      case 'stroke':
        L[key] = paintOf(doc, key, v, isAlongTarget(l, key))
        // a run's own color draws over the layer's fill, so a new fill on text takes their place
        if (key === 'fill') runs(r => delete r.color)
        break
      // each default is left out, so a layer set back to it reads as one that never changed (R18, R20)
      case 'strokeAlign': {
        const a = oneOf(key, v, STROKE_ALIGNS)
        // an open path has no inside or outside; data given in the same call counts (a shape is always closed)
        if (a !== 'center' && l.type === 'path') {
          const shaped = props.shape !== undefined && props.shape !== null && props.shape !== 'none'
          const d = typeof props.d === 'string' ? props.d : shaped ? null : l.d
          if (d !== null && !closedPath(d)) throw new OpError(OPEN_BORDER)
        }
        if (a === 'center') delete l.strokeAlign
        else l.strokeAlign = a
        break
      }
      case 'cap': {
        const c = oneOf(key, v, CAPS)
        if (c === 'butt') delete l.cap
        else l.cap = c
        break
      }
      case 'join': {
        const j = oneOf(key, v, JOINS)
        if (j === 'miter') delete l.join
        else l.join = j
        break
      }
      case 'dash': {
        if (v === null || v === 'none' || (Array.isArray(v) && !v.length)) {
          delete l.dash
          break
        }
        const lengths = Array.isArray(v) ? v : typeof v === 'string' ? v.trim().split(/[\s,]+/) : null
        if (!lengths) throw new OpError('dash must be a list of lengths')
        if (lengths.length > MAX_DASH) throw new OpError(TOO_LONG.dash)
        l.dash = lengths.map((x, i) => size(`dash ${i + 1}`, x, 0))
        break
      }
      // one shadow or a list, stored as 1a stored one plain shadow, or as a list (R17)
      case 'shadow':
        storeShadows(l, v === null || v === 'none' ? [] : [shadowOf(v)])
        break
      case 'shadows':
        storeShadows(l, shadowListOf(v))
        break
      case 'timing': {
        const t = timingOf(v)
        if (t) l.timing = t
        else delete l.timing
        break
      }
      case 'd':
        if (typeof v !== 'string' || !parsePath(v).length) throw new OpError('d must be SVG path data')
        if (props.shape !== undefined) throw new OpError('Give d or shape, not both')
        L.d = v.trim()
        // data that's been edited is no longer what a shape makes (R22)
        if (l.type === 'path') delete l.shape
        break
      case 'brush':
      case 'pressure':
        break // apply together below so clearing a brush always clears its pressure
      case 'text':
        if (l.type === 'text') l.runs = [{ ...(l.runs[0] ?? { font: DEFAULT_FONT, size: 24 }), text: text('text', v) }]
        break
      case 'runs':
        if (l.type === 'text') l.runs = runsOf(doc, v)
        break
      case 'font':
        runs(r => (r.font = fontOf(v, r.font)))
        break
      case 'size': {
        const n = size('size', v, 0.1)
        runs(r => (r.size = n))
        break
      }
      case 'weight': {
        const n = number('weight', v, 1, 1000)
        runs(r => (r.font = otherFace(r.font, { weight: n })))
        break
      }
      case 'italic': {
        const style = bool('italic', v) ? 'italic' : 'normal'
        runs(r => (r.font = otherFace(r.font, { style })))
        break
      }
      case 'color': {
        const p = paintOf(doc, 'color', v)
        runs(r => {
          if (p) r.color = p
          else delete r.color
        })
        break
      }
      case 'align':
        L.align = oneOf('align', v, ['left', 'center', 'right', 'justify'] as const)
        break
      case 'valign':
        L.valign = oneOf('valign', v, ['top', 'middle', 'bottom'] as const)
        break
      case 'mode':
        L.mode = oneOf('mode', v, ['box', 'point'] as const)
        break
      case 'onPath':
        if (l.type === 'text') writeOnPath(l, v)
        break
      case 'data': {
        // an image comes in at its own size, or keeps its shape when only one side is given
        const img = imageAsset(doc, v)
        L.asset = img.asset
        if (props.width === undefined && props.height === undefined) [w, h] = [img.width, img.height]
        else if (props.width === undefined) w = (img.width * size('height', props.height, 0)) / img.height
        else if (props.height === undefined) h = (img.height * size('width', props.width, 0)) / img.width
        break
      }
      case 'asset':
        L.asset = existingAsset(doc, v)
        break
      case 'fit':
        L.fit = oneOf('fit', v, ['fill', 'contain', 'cover'] as const)
        break
      case 'component': {
        // overrides are keyed by the old component's layers, so another component starts without them
        const id = componentOf(doc, v).id
        const had = L.overrides && typeof L.overrides === 'object' && Object.keys(L.overrides).length > 0
        if (id !== L.component && had && props.overrides === undefined) notes.push('The overrides were reset for the new component.')
        if (id !== L.component) L.overrides = {}
        L.component = id
        break
      }
      case 'overrides':
        break // after the loop, against the component the layer ends up with
      case 'from':
      case 'to':
        L[key] = endOf(board, key, v)
        break
      case 'label':
        L.label = text('label', v)
        if ((L.label as string).length > MAX_NAME) throw new OpError(TOO_LONG.label)
        break
      case 'route':
        L.route = oneOf('route', v, ['straight', 'orthogonal'] as const)
        break
      case 'arrow':
        if (l.type === 'connector') L.arrow = oneOf('arrow', v, ['end', 'both', 'none'] as const)
        else {
          // a line's or path's default is none, so none is left out (R21)
          const a = oneOf('arrow', v, ['start', 'end', 'both', 'none'] as const)
          if (a === 'none') delete L.arrow
          else L.arrow = a
        }
        break
      case 'shape':
        break // after the loop, once a new size is in
      case 'points':
        if (v === null || v === 'none') delete L.points
        else if (Array.isArray(v)) {
          if (v.length > MAX_POINTS) throw new OpError(TOO_LONG.points)
          L.points = v.map((p, i) => [coord(`point ${i + 1} x`, (p as unknown[])?.[0]), coord(`point ${i + 1} y`, (p as unknown[])?.[1])])
        } else throw new OpError('points must be a list of [x, y]')
        break
    }
  }
  if (l.type === 'group' && ('clip' in props || 'maskMode' in props || 'maskInvert' in props)) {
    // Clip has already been written, so changing both keys in one set works in either order.
    if (props.maskMode !== undefined) {
      if (!l.clip) throw new OpError('maskMode needs a group that masks: use mask first')
      const mode = oneOf('maskMode', props.maskMode, ['clip', 'luminance', 'alpha'])
      if (mode === 'clip') delete l.maskMode
      else l.maskMode = mode
    }
    if (!l.clip) delete l.maskMode
    if (props.maskInvert !== undefined) {
      if (bool('maskInvert', props.maskInvert)) {
        if (!l.maskMode) throw new OpError('Invert works on brightness and transparency masks.')
        l.maskInvert = true
      } else delete l.maskInvert
    }
    if (!l.maskMode) delete l.maskInvert
  }
  if (props.overrides !== undefined) {
    if (l.type !== 'instance') throw new OpError('Only an instance has overrides')
    L.overrides = overridesOf(doc, componentOf(doc, l.component), props.overrides)
  }
  // text along a path is point text, one line (R28); reading would make it point text, so box is refused
  if (l.type === 'text' && l.onPath && l.mode === 'box') throw new OpError(ON_PATH_POINT)
  if (l.type === 'path' && props.d !== undefined) {
    // new data that already fills the size it's given in the same set (a node edit: data and its box) isn't scaled to the old box
    const b = pathBounds(parsePath(l.d))
    const [fw, fh] = b ? [b.x + b.w, b.y + b.h] : [0, 0]
    if (w !== undefined && Math.abs(w - fw) < 0.01) [l.width, w] = [Math.min(MAX_SIZE, w), undefined]
    if (h !== undefined && Math.abs(h - fh) < 0.01) [l.height, h] = [Math.min(MAX_SIZE, h), undefined]
  }
  if (w !== undefined || h !== undefined) resize(l, Math.min(MAX_SIZE, w ?? fin(l.width, 0)), Math.min(MAX_SIZE, h ?? fin(l.height, 0)))
  if (props.shape !== undefined) writeShape(l, props.shape)
  if (l.type === 'path') writeBrushStroke(doc.design, l, props, doc.services)
  // a path left open has no inside or outside, and reading would drop the border alignment: it goes now (R15)
  if (l.type === 'path' && l.strokeAlign && !closedPath(l.d)) delete l.strokeAlign
  shift(l, dx, dy)
  if (l.type === 'text') fitText(doc, l, props)
  return Object.keys(props)
}

function writeBrushStroke(design: Design, path: Extract<Layer, { type: 'path' }>, props: Record<string, unknown>, services: OpServices): void {
  const { brush, pressure } = props
  let samples: number[] | undefined
  if (pressure !== undefined) {
    if (!Array.isArray(pressure)) throw new OpError('pressure must be a list of numbers')
    if (pressure.length > MAX_PRESSURE) throw new OpError(TOO_LONG.pressure)
    samples = []
    for (const sample of pressure) {
      if (!isPressure(sample)) throw new OpError('pressure must be a list of numbers')
      samples.push(clampPressure(sample))
    }
  }
  if (brush === NO_BRUSH) {
    delete path.brush
    delete path.pressure
    return
  }
  if (brush !== undefined) path.brush = editedInPlace(design, path, brush) ?? brushIdFor(design, brush, services, !!path.brush && !!brush && typeof brush === 'object' && (brush as { id?: unknown }).id === path.brush)
  if (samples) path.pressure = samples
}

/** Whether a layer other than `except` (on any artboard, or in a component) draws with the brush `id`. */
export function brushSharedWith(design: Design, id: string, except: Layer): boolean {
  let shared = false
  const look = (l: Layer) => {
    if (l !== except && l.type === 'path' && l.brush === id) shared = true
  }
  for (const board of design.artboards) walk(board.layers, look)
  for (const comp of design.components ?? []) walk([comp.root], look)
  return shared
}

/**
 * An edited copy of the brush a layer already draws with (same id, only its bristle or load settings different), when no other layer uses
 * that brush and it isn't a built-in's id: the design's brush is changed where it is and its id returned, so tuning a
 * brush's settings again and again doesn't fill the design with copies. Otherwise undefined, and brushIdFor makes the
 * copy (once: the layer then has a brush of its own).
 */
/** A brush without the settings the editor's sliders change. */
const withoutSettings = (b: BrushDef): BrushDef => ({ ...b, bristle: undefined, load: undefined })

function editedInPlace(design: Design, path: Extract<Layer, { type: 'path' }>, value: unknown): string | undefined {
  if (typeof value === 'string' || !value || typeof value !== 'object' || !path.brush) return undefined
  if ((value as { id?: unknown }).id !== path.brush || BUILTIN_BRUSHES.some(b => b.id === path.brush)) return undefined
  const index = (design.brushes ?? []).findIndex(b => b.id === path.brush)
  if (index < 0 || brushSharedWith(design, path.brush, path)) return undefined
  const def = checkBrush(value)
  if (typeof def === 'string') throw new OpError(def)
  const list = design.brushes!
  // only the settings the sliders change (bristle, load): any other difference is a different brush, which gets its own id
  if (!sameBrush(withoutSettings(list[index]), withoutSettings(def))) return undefined
  if (!sameBrush(list[index], def)) list[index] = def
  return def.id
}

/**
 * The id of the brush a stroke uses, putting its definition in the design when it isn't there yet. An id is looked up
 * in the built-in brushes, then the design's own, then the library (services.libraryBrush); the library's copy is a
 * plain object made here, never anything a draft holds.
 */
export function brushIdFor(design: Design, value: unknown, services: OpServices = {}, editedCopy = false): string {
  const saved = design.brushes ?? []
  const ids = new Set([...saved, ...BUILTIN_BRUSHES].map(brush => brush.id))
  let def: BrushDef | string
  if (typeof value === 'string') {
    if (saved.some(brush => brush.id === value)) return value
    const builtIn = BUILTIN_BRUSHES.find(brush => brush.id === value)
    const found = builtIn ?? services.libraryBrush?.(value)
    if (!found) throw new OpError(`No brush "${value}". Brushes: ${[...ids].join(', ')}`)
    def = checkBrush(found)
  } else def = checkBrush(value)
  if (typeof def === 'string') throw new OpError(def)
  const checked: BrushDef = def
  const existing = saved.find(brush => brush.id === checked.id)
  if (existing && sameBrush(existing, checked)) return checked.id
  const builtIn = BUILTIN_BRUSHES.find(brush => brush.id === checked.id)
  if (saved.length >= MAX_BRUSHES) throw new OpError(TOO_LONG.brushes)
  if (existing || (builtIn && !sameBrush(builtIn, def))) {
    // an edited copy of a brush also gets a name of its own, so the picker doesn't list two of the same
    const was = existing ?? builtIn
    const settingsOnly = editedCopy && !!was && sameBrush(withoutSettings(was), withoutSettings(checked))
    const named = settingsOnly ? brushWithFreeId(checked, id => saved.find(b => b.id === id) ?? BUILTIN_BRUSHES.find(b => b.id === id), true).name : checked.name
    def = { ...checked, name: named, id: newId(ids) }
  } else def = checked
  const list = design.brushes ??= []
  list.push(def)
  return def.id
}

/** Fits the transient input for a path add and places the result in its own box. */
export function pathFromStroke(input: unknown, smoothing: unknown, samplePressure: boolean): { d: string; x: number; y: number; pressure: number[] | null } {
  if (!Array.isArray(input)) throw new OpError('Stroke points must be a list of [x, y, pressure?] samples.')
  if (input.length > MAX_POINTS) throw new OpError('A stroke can have at most 10,000 points.')
  const points = Array.from(input, (sample): StrokePoint => {
    if (!Array.isArray(sample) || (sample.length !== 2 && sample.length !== 3) ||
        !Number.isFinite(sample[0]) || !Number.isFinite(sample[1]) ||
        (sample.length === 3 && (!Number.isFinite(sample[2]) || sample[2] < 0 || sample[2] > 1))) {
      throw new OpError('Stroke points must be [x, y] or [x, y, pressure] with pressure from 0 to 1.')
    }
    return { x: sample[0], y: sample[1], p: sample[2] }
  })
  const fit = fitStroke(points, smoothing == null ? 2.5 : number('smoothing', smoothing, 0))
  const segments = fit ? parsePath(fit.d) : []
  const box = pathBounds(segments)
  if (!box) throw new OpError('The stroke is too short to make a path.')
  return {
    d: pathToString(transformPath(segments, [1, 0, 0, 1, -box.x, -box.y])), x: box.x, y: box.y,
    pressure: samplePressure ? pressureAlong(points, 64) : null
  }
}

const ON_PATH_POINT = "Text along a path is point text, so it can't be box text."

/** A path's box in its own coordinates: from 0,0 to the far edge of what it draws. */
export function pathBox(dpath: string, key = 'd'): Box {
  const segs = parsePath(dpath)
  if (!segs.length) throw new OpError(`${key} must be SVG path data`)
  const b = pathBounds(segs)
  // sizes are clamped as everywhere else (the data draws where it is, whatever the box says)
  return { x: 0, y: 0, w: b ? Math.min(MAX_SIZE, Math.max(0, b.x + b.w)) : 0, h: b ? Math.min(MAX_SIZE, Math.max(0, b.y + b.h)) : 0 }
}

/**
 * Puts text along a path, or takes it off (R28). `{ d, offset? }` makes it point text whose box is the path's (from 0,0
 * to the far edge of what it draws, as a path layer's); an offset given alone moves text already on a path. `none` (or
 * null) takes it off, and the text is fitted as point text again.
 */
function writeOnPath(l: TextLayer, v: unknown): void {
  if (v === null || v === 'none') {
    // text on a path is already point text, so it stays point text, fitted to its line after the loop
    delete l.onPath
    return
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new OpError('onPath must be an object like { "d": "M0 0L200 0" }, or none')
  const given = v as Record<string, unknown>
  if (given.d === undefined && !l.onPath) throw new OpError('onPath needs d (SVG path data in the box)')
  const next: TextOnPath = { d: l.onPath?.d ?? '' }
  if (given.d !== undefined) {
    if (typeof given.d !== 'string') throw new OpError('onPath d must be SVG path data')
    const b = pathBox(given.d, 'onPath d')
    next.d = given.d.trim()
    l.width = b.w
    l.height = b.h
  }
  const offset = given.offset === undefined ? l.onPath?.offset : given.offset === null ? undefined : coord('onPath offset', given.offset)
  if (offset) next.offset = offset
  l.onPath = next
  l.mode = 'point'
}

/**
 * Sets a path's shape (R22): the given fields merged over the path's old shape, then its data made again at its size.
 * `none` (or null) takes the shape away and keeps the data. A path with no shape needs a kind to start one.
 */
function writeShape(l: Layer, v: unknown): void {
  if (l.type !== 'path') throw new OpError('Only a path has a shape')
  if (v === null || v === 'none') {
    delete l.shape
    return
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new OpError('shape must be an object like { "count": 6 }')
  const given = v as Record<string, unknown>
  const kind = given.kind === undefined ? l.shape?.kind : oneOf('shape kind', given.kind, SHAPE_KINDS)
  if (!kind) throw new OpError('shape needs a kind: polygon or star')
  let count = l.shape?.count ?? (kind === 'star' ? 5 : 3)
  if (given.count !== undefined) {
    const c = typeof given.count === 'string' && given.count.trim() !== '' ? Number(given.count) : given.count
    if (typeof c !== 'number' || !Number.isInteger(c) || c < 3 || c > MAX_SHAPE_COUNT) throw new OpError(TOO_LONG.shape)
    count = c
  }
  // a ratio is checked whatever the kind, but only a star keeps one
  let ratio = l.shape?.ratio ?? DEFAULT_STAR_RATIO
  if (given.ratio !== undefined) {
    const r = typeof given.ratio === 'string' && given.ratio.trim() !== '' ? Number(given.ratio) : given.ratio
    if (typeof r !== 'number' || !(r >= 0.01 && r <= 1)) throw new OpError('shape ratio must be from 0.01 to 1')
    ratio = r
  }
  const spec: ShapeSpec = kind === 'star' ? { kind, count, ratio } : { kind, count }
  l.shape = spec
  l.d = shapePath(spec, fin(l.width, 0), fin(l.height, 0))
}

/**
 * Point text takes the size of its lines (text along a path keeps its path's box); box text keeps its width and, when
 * no height was given, takes the height its lines need. Measured with the design's fonts when there are any, else
 * estimated.
 */
function fitText(doc: DesignDoc, l: TextLayer, props: Record<string, unknown>): void {
  // text along a path keeps the path's box, whatever its text (R28)
  if (l.onPath) return
  const point = l.mode === 'point'
  if (!point && (props.height !== undefined || (!TEXT_PROPS.some(k => k in props) && props.width === undefined))) return
  let width: number
  let height: number
  const fonts = doc.services.fonts
  if (fonts) {
    const lay = layoutText(l, fonts)
    width = Math.max(0, ...lay.lines.map(x => x.width))
    height = lay.height
  } else {
    const lines = l.runs.map(r => r.text).join('').split('\n')
    const size = Math.max(0, ...l.runs.map(r => r.size || 0))
    width = Math.max(...lines.map(s => s.length)) * size * 0.55
    height = lines.length * size * 1.2
  }
  // clamped like every size an op writes (a huge font can measure past it)
  if (point) l.width = Math.min(MAX_SIZE, Math.round(width * 100) / 100)
  l.height = Math.min(MAX_SIZE, Math.round(height * 100) / 100)
}
