import type { Artboard, Design, Layer, Override, Paint } from './types'
import { type SizeCategory, parseSize, presetIn, presetsFor } from '../pageSizes'

/** The outermost instance that supplies a part override wins, including when it omits fields. */
export function instanceOverride(overrides: readonly Record<string, Override>[], id: string): Override | undefined {
  for (const map of overrides) if (Object.prototype.hasOwnProperty.call(map, id)) return map[id]
  return undefined
}

export const MAX_ARTBOARD_SIDE = 8192
/** How reading, the ops and saving all refuse an artboard over MAX_ARTBOARD_SIDE. */
export const ARTBOARD_TOO_LARGE = `Artboards can be at most ${MAX_ARTBOARD_SIDE} px per side.`

/**
 * The sizes a design can start at or be resized to: the shared catalog's design presets (shared/pageSizes.ts), in
 * whole px at 96 px per inch. Kept as a map by id for the menus and older callers.
 */
export const PRESETS: Record<string, { width: number; height: number; transparent?: boolean; label: string; category: SizeCategory }> =
  Object.fromEntries(presetsFor('design').map(p => {
    const s = presetIn(p, 'px')
    return [p.id, { width: Math.round(s.w), height: Math.round(s.h), label: p.name, category: p.category, ...(p.transparent ? { transparent: true } : {}) }]
  }))

/** A design's size when none is asked for. */
export const DEFAULT_DESIGN_PRESET = 'instagram'

/**
 * An artboard size from a preset id or `<w>x<h>` with an optional unit (px when none: `1080x1350`, `6x9in`,
 * `210x297mm`), in whole px; `orientation` turns it (a preset keeps its own way round when it is left out). Throws when
 * it is unknown, under 1 px or over MAX_ARTBOARD_SIDE.
 */
export function designSize(text: string, orientation?: 'portrait' | 'landscape'): { width: number; height: number; name: string; transparent: boolean; preset?: string } {
  const spec = parseSize(text, 'design', 'px')
  let width = Math.round(spec.w)
  let height = Math.round(spec.h)
  if (orientation !== undefined && orientation !== 'portrait' && orientation !== 'landscape') throw new Error('orientation must be portrait or landscape')
  if ((orientation === 'landscape' && height > width) || (orientation === 'portrait' && width > height)) [width, height] = [height, width]
  if (width < 1 || height < 1) throw new Error('An artboard must be at least 1 px per side')
  if (width > MAX_ARTBOARD_SIDE || height > MAX_ARTBOARD_SIDE) throw new Error(ARTBOARD_TOO_LARGE)
  return { width, height, name: spec.preset?.name ?? `${width}x${height}`, transparent: !!spec.preset?.transparent, preset: spec.preset?.id }
}

const rand = (): string => Math.random().toString(36).slice(2, 10).padEnd(8, '0')

/** Eight base36 characters. Pass the ids already in use and the result is guaranteed not to collide with them. */
export function newId(taken?: Set<string>): string {
  let id = rand()
  while (taken?.has(id)) id = rand()
  taken?.add(id)
  return id
}

export function newDesign(preset: string, orientation?: 'portrait' | 'landscape'): Design {
  const { width, height, name, transparent, preset: key } = designSize(preset.trim(), orientation)
  if (width > MAX_ARTBOARD_SIDE || height > MAX_ARTBOARD_SIDE) throw new Error(ARTBOARD_TOO_LARGE)
  return {
    format: 1,
    id: crypto.randomUUID(),
    artboards: [
      {
        id: newId(),
        name,
        width,
        height,
        background: transparent ? null : { type: 'color', color: '#ffffff' },
        layers: []
      }
    ],
    components: [],
    styles: { colors: [], text: [] },
    // a logo's text exports as outlines, so it never depends on fonts the reader lacks
    ...(key === 'logo' ? { textAsOutlines: true } : {})
  }
}

/** Depth first, in z order. `path` holds the names of the ancestors plus the layer's own name. */
export function walk(layers: Layer[], fn: (l: Layer, parent: Layer | null, path: string[]) => void): void {
  const go = (list: Layer[], parent: Layer | null, trail: string[]): void => {
    for (const l of list) {
      const path = [...trail, l.name]
      fn(l, parent, path)
      if (l.type === 'group') go(l.children, l, path)
    }
  }
  go(layers, null, [])
}

/** Visit each mutable paint and the layer id, artboard id, or text style name that holds it. */
export function eachPaint(design: Design, visit: (paint: Paint, owner: string) => void): void {
  const see = (p: unknown, owner: string): void => {
    if (p && typeof p === 'object') visit(p as Paint, owner)
  }
  const roots = [...design.artboards.flatMap(a => a.layers), ...(design.components ?? []).flatMap(c => (c.root ? [c.root] : []))]
  walk(roots, l => {
    see(l.fill, l.id)
    see(l.stroke, l.id)
    if (l.type === 'text') for (const r of l.runs ?? []) see(r?.color, l.id)
    if (l.type === 'instance') for (const o of Object.values(l.overrides ?? {})) (see(o?.fill, l.id), see(o?.stroke, l.id))
  })
  for (const a of design.artboards) see(a.background, a.id)
  for (const s of design.styles?.text ?? []) see(s.run?.color, `text style "${s.name}"`)
}

export function renameStyleRefs(design: Design, from: string, to: string): void {
  eachPaint(design, paint => {
    if (paint.type === 'style' && paint.ref === from) paint.ref = to
  })
}

export function artboardOf(design: Design, ref?: string): Artboard {
  if (ref === undefined || ref === '') {
    const first = design.artboards[0]
    if (!first) throw new Error('This design has no artboards')
    return first
  }
  const found = design.artboards.find(a => a.id === ref) ?? design.artboards.find(a => a.name === ref)
  if (!found) throw new Error(`No artboard "${ref}"`)
  return found
}

/** Matches by id, then by name, then by a Group/Child path. */
export function findLayers(design: Design, artboardId: string, ref: string): Layer[] {
  const board = artboardOf(design, artboardId)
  const all: { layer: Layer; path: string[] }[] = []
  walk(board.layers, (layer, _parent, path) => all.push({ layer, path }))
  const byId = all.filter(e => e.layer.id === ref)
  if (byId.length) return byId.map(e => e.layer)
  const byName = all.filter(e => e.layer.name === ref)
  if (byName.length) return byName.map(e => e.layer)
  if (ref.includes('/')) {
    const want = ref.split('/')
    return all.filter(e => e.path.length === want.length && e.path.every((n, i) => n === want[i])).map(e => e.layer)
  }
  return []
}

export function resolveLayer(design: Design, artboardId: string, ref: string): Layer {
  const hits = findLayers(design, artboardId, ref)
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) {
    throw new Error(`${hits.length} layers are named "${ref}": ${hits.map(l => l.id).join(', ')}`)
  }
  throw new Error(`No layer "${ref}" on ${artboardOf(design, artboardId).name}`)
}
