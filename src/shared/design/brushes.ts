import { parsePath, pathToString, transformPath, translate, validDrawingPath, withoutArcs, type Seg } from './path'
import { num } from './text'
import { BRISTLE_RANGES } from './bristleMarks'
import type { BrushDef, Layer, Paint } from './types'

export const NO_BRUSH = 'none'
export const MAX_BRUSHES = 1000
export const MAX_BRUSH_FILE = 1024 * 1024
export const BRUSH_FILE_TOO_LARGE = 'A brush file can be at most 1 MB.'
const MAX_FILE_BRUSHES = 100
export const MAX_BRUSH_ID = 64
export const MAX_PRESSURE = 256
export const MAX_BRUSH_PATH = 100_000
export const MAX_ART_VARIANTS = 8
export const BRUSH_VARIANTS_TOO_MANY = `A brush can have at most ${MAX_ART_VARIANTS} variants.`
export const BRUSH_PATH_TOO_LONG = 'Brush art needs valid SVG path data of at most 100,000 characters.'

const TAPER = { start: 0.2, end: 0.2, min: 0.1 }
export const BUILTIN_BRUSHES: BrushDef[] = [
  { id: 'taper', name: 'Taper', kind: 'taper', taper: { ...TAPER } },
  { id: 'pressure-taper', name: 'Pressure taper', kind: 'taper', taper: { ...TAPER }, pressure: true },
  { id: 'calligraphy', name: 'Calligraphy', kind: 'calligraphic', nib: { angle: 45, roundness: 0.15 }, pressure: true },
  { id: 'marker', name: 'Marker', kind: 'calligraphic', nib: { angle: 0, roundness: 1 } },
  { id: 'ribbon', name: 'Ribbon', kind: 'art', art: { d: 'M0 50C30 -16.6666667 70 -16.6666667 100 50C70 116.6666667 30 116.6666667 0 50Z', width: 100, height: 100 } },
  { id: 'dry-brush', name: 'Dry brush', kind: 'pattern', art: {
    d: 'M0 3L54 0L60 2L12 6ZM4 10L60 7L53 12L0 13ZM0 18L48 14L60 17L22 20Z', width: 60, height: 20
  } },
  { id: 'bristle', name: 'Bristle', kind: 'bristle', pressure: true },
  { id: 'bristle-curve', name: 'Bristle (follows the curve)', kind: 'bristle-curve', pressure: true },
  { id: 'soft-edge', name: 'Soft edge', kind: 'soft-edge', pressure: true }
]

/**
 * Fields only some kinds take, with what checkBrush says when another kind has one. Ops and brush imports refuse a
 * misplaced one; a file's reader keeps it as an unknown field instead (a newer release may write it on that kind), and
 * drawing ignores it. A later field of this sort is listed here too.
 */
export const KIND_FIELDS: Record<'bristle' | 'load', { kinds: readonly BrushDef['kind'][]; refusal: string }> = {
  bristle: { kinds: ['bristle-curve'], refusal: 'Bristle settings work only on a bristle-curve brush.' },
  load: {
    kinds: ['taper', 'calligraphic', 'art', 'pattern', 'bristle-curve'],
    refusal: "A loaded brush can't be bristle or soft-edge. Use bristle-curve."
  }
}

/** The first release that can draw bristle-curve brushes and loaded brushes. */
export const BRUSH_ENGINE_VERSION = '0.5.0'

/** The oldest app that can draw this brush as made, or undefined when any app that reads it can. */
export function brushNeedsApp(def: BrushDef): string | undefined {
  return def.kind === 'bristle-curve' || def.load !== undefined ? BRUSH_ENGINE_VERSION : undefined
}

/** A brush's load when its kind takes one (a file can keep one on another kind, which draws without it). */
export function brushLoad(def: BrushDef | undefined): BrushDef['load'] {
  return def?.load && KIND_FIELDS.load.kinds.includes(def.kind) ? def.load : undefined
}

/** The fields of a brush that its kind doesn't take (KIND_FIELDS). */
export function misplacedFields(v: unknown): string[] {
  if (!object(v)) return []
  return Object.entries(KIND_FIELDS)
    .filter(([key, { kinds }]) => v[key] !== undefined && !(kinds as readonly unknown[]).includes(v.kind))
    .map(([key]) => key)
}

/** A copy of a brush without the fields its kind doesn't take, or the brush itself when it has none. */
export function withoutMisplaced<T>(v: T): T {
  const misplaced = misplacedFields(v)
  if (!misplaced.length) return v
  const copy = { ...(v as Record<string, unknown>) }
  for (const key of misplaced) delete copy[key]
  return copy as T
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const inRange = (v: unknown, min: number, max: number): v is number => finite(v) && v >= min && v <= max

export const isBrushId = (v: unknown): v is string => typeof v === 'string' && v !== NO_BRUSH && v.length >= 1 && v.length <= MAX_BRUSH_ID && !/[^A-Za-z0-9_-]/.test(v)

/** Names a brush in a message: its id, or its position (counting from 1) when the id is missing, empty, too long or has odd characters. */
export function brushLabel(value: unknown, index: number): string {
  const id = object(value) ? value.id : undefined
  if (typeof id !== 'string') return String(index + 1)
  if (id === NO_BRUSH || isBrushId(id)) return id
  // Echo what was written so the person can find it (an empty id has nothing to echo).
  const written: string = id
  return written ? `${index + 1} (id ${JSON.stringify(written.length > 40 ? written.slice(0, 40) + '...' : written)})` : String(index + 1)
}

/** Checks a definition shared by the reader and ops, returning a copy of its recognized fields. */
export function checkBrush(v: unknown): BrushDef | string {
  if (!object(v)) return 'A brush must be an object.'
  const { id, name, kind, taper, nib, art, pressure, bristle, load } = v
  if (id === NO_BRUSH) return 'The brush id "none" is reserved for clearing a brush.'
  if (!isBrushId(id)) return 'A brush needs an id of up to 64 letters, digits, underscores or hyphens.'
  if (typeof name !== 'string' || !name.trim() || name.length > 1000) return 'A brush needs a name of up to 1,000 characters.'
  if (
    kind !== 'taper' && kind !== 'calligraphic' && kind !== 'art' && kind !== 'pattern' && kind !== 'bristle' &&
    kind !== 'bristle-curve' && kind !== 'soft-edge'
  ) {
    return 'A brush kind must be taper, calligraphic, art, pattern, bristle, bristle-curve or soft-edge.'
  }
  const brush: BrushDef = { id, name, kind }
  if (kind === 'taper' || taper !== undefined) {
    if (!object(taper) || !inRange(taper.start, 0, 0.5) || !inRange(taper.end, 0, 0.5) || !inRange(taper.min, 0, 1)) {
      return 'A brush taper needs start and end from 0 to 0.5 and min from 0 to 1.'
    }
    brush.taper = { start: taper.start, end: taper.end, min: taper.min }
  }
  if (kind === 'calligraphic' || nib !== undefined) {
    if (!object(nib) || !finite(nib.angle) || !inRange(nib.roundness, 0.05, 1)) {
      return 'A brush nib needs an angle in degrees and roundness from 0.05 to 1.'
    }
    brush.nib = { angle: nib.angle, roundness: nib.roundness }
  }
  if (kind === 'art' || kind === 'pattern' || art !== undefined) {
    const shape = (s: unknown): { d: string; width: number; height: number } | string => {
      if (!object(s) || !finite(s.width) || s.width <= 0 || !finite(s.height) || s.height <= 0) {
        return 'Brush art needs a positive width and height.'
      }
      if (typeof s.d !== 'string' || s.d.length > MAX_BRUSH_PATH || !validDrawingPath(s.d)) return BRUSH_PATH_TOO_LONG
      return { d: s.d, width: s.width, height: s.height }
    }
    const base = shape(art)
    if (typeof base === 'string') return base
    const variants = object(art) ? art.variants : undefined
    if (variants !== undefined) {
      if (!Array.isArray(variants)) return 'Brush variants must be a list of shapes.'
      if (variants.length > MAX_ART_VARIANTS) return BRUSH_VARIANTS_TOO_MANY
      const checked: { d: string; width: number; height: number }[] = []
      let length = base.d.length
      for (const variant of variants) {
        const s = shape(variant)
        if (typeof s === 'string') return s
        length += s.d.length
        if (length > MAX_BRUSH_PATH) return BRUSH_PATH_TOO_LONG
        checked.push(s)
      }
      if (checked.length) brush.art = { ...base, variants: checked }
    }
    brush.art ??= base
  }
  if (bristle !== undefined) {
    if (!KIND_FIELDS.bristle.kinds.includes(kind)) return KIND_FIELDS.bristle.refusal
    if (!object(bristle)) return 'Bristle settings must be an object of density, length, coverage and edge.'
    const settings: NonNullable<BrushDef['bristle']> = {}
    for (const [key, [min, max]] of Object.entries(BRISTLE_RANGES) as [keyof typeof BRISTLE_RANGES, [number, number]][]) {
      const value = bristle[key]
      if (value === undefined) continue
      if (!inRange(value, min, max)) return `Bristle ${key} must be a number from ${min} to ${max}.`
      settings[key] = value
    }
    brush.bristle = settings
  }
  if (load !== undefined) {
    if (!KIND_FIELDS.load.kinds.includes(kind)) return KIND_FIELDS.load.refusal
    if (!object(load)) return 'A brush load must be an object of ridges and grooves.'
    for (const key of ['ridges', 'grooves'] as const) {
      if (!inRange(load[key], 0, 1)) return `Load ${key} must be a number from 0 to 1.`
    }
    brush.load = { ridges: load.ridges as number, grooves: load.grooves as number }
  }
  if (pressure !== undefined) {
    if (typeof pressure !== 'boolean') return 'A brush pressure setting must be true or false.'
    brush.pressure = pressure
  }
  return brush
}

export function sameBrush(a: BrushDef, b: BrushDef): boolean {
  return JSON.stringify(checkBrush(withoutMisplaced(a))) === JSON.stringify(checkBrush(withoutMisplaced(b)))
}

/** The wording for a brush note when the caller refuses the whole input: a skipped brush "has a problem". */
export function brushProblem(note: string): string {
  return note.replace(/^(Brush .*) was skipped[.] /, '$1 has a problem. ')
}

export interface BrushImportOptions { pattern?: boolean; replace?: boolean }

/** Keep a conflicting definition under its own ID, reusing an identical copy if already present. */
export function brushWithFreeId(def: BrushDef, lookup: (id: string) => BrushDef | undefined, nameVariant = false): BrushDef {
  let candidate = def
  for (let attempt = 1; ; attempt++) {
    const other = lookup(candidate.id)
    if (!other || other === candidate || sameBrush(other, candidate)) return candidate
    const number = attempt === 1 ? '' : ` ${attempt}`
    const nameSuffix = ` (${def.kind}${number})`
    const idSuffix = `-${def.kind}${number.replace(' ', '-')}`
    candidate = {
      ...def,
      id: def.id.slice(0, MAX_BRUSH_ID - idSuffix.length) + idSuffix,
      name: nameVariant ? def.name.slice(0, 1000 - nameSuffix.length) + nameSuffix : def.name
    }
  }
}

function visibleFill(paint: Paint | null | undefined): boolean {
  const visibleColor = (color: string) => color.length !== 9 || !color.endsWith('00')
  if (!paint) return false
  if (paint.type === 'color') return visibleColor(paint.color)
  return paint.type === 'style' || paint.stops.some(s => visibleColor(s.color))
}

/** SVG fills close every subpath, including paths with no explicit closing command. */
function filledOutline(layer: Layer & { type: 'path' }): string {
  const closed: Seg[] = []
  const close = () => {
    if (closed.length && closed.at(-1)?.c !== 'Z') closed.push({ c: 'Z', v: [] })
  }
  for (const seg of transformPath(parsePath(layer.d), translate(layer.x, layer.y))) {
    if (seg.c === 'M') close()
    closed.push(seg)
  }
  close()
  return pathToString(withoutArcs(closed), v => num(v, 12))
}

type BrushFile = { brushes: BrushDef[]; notes: string[] }

export async function parseBrushFile(name: string, text: string, opts: { pattern?: boolean }): Promise<BrushFile> {
  const fail = (message: string): BrushFile => ({ brushes: [], notes: [message] })
  const file = name.split(/[\\/]/).at(-1) ?? ''
  const ext = file.slice(file.lastIndexOf('.')).toLowerCase()
  if (ext !== '.svg' && ext !== '.gbrush') return fail('Brushes come as .svg or .gbrush files.')
  if (text.length > MAX_BRUSH_FILE || new TextEncoder().encode(text).length > MAX_BRUSH_FILE) return fail(BRUSH_FILE_TOO_LARGE)

  if (ext === '.gbrush') {
    const result: BrushFile = { brushes: [], notes: [] }
    const invalid = 'A .gbrush file needs format 1 and a list of brushes.'
    let value: unknown
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { return fail(invalid) }
    if (!object(value) || value.format !== 1 || !Array.isArray(value.brushes)) return fail(invalid)
    if (value.brushes.length > MAX_FILE_BRUSHES) result.notes.push('Only the first 100 brushes in the file were read.')
    for (const [i, valueOfBrush] of value.brushes.slice(0, MAX_FILE_BRUSHES).entries()) {
      const def = checkBrush(valueOfBrush)
      if (typeof def === 'string') {
        result.notes.push(`Brush ${brushLabel(valueOfBrush, i)} was skipped. ${def}`)
      }
      else result.brushes.push(def)
    }
    return result
  }

  // These modules depend on brush rendering, so load them only when reading an SVG brush.
  const [{ importSvg }, { booleanPaths }] = await Promise.all([import('./svgImport'), import('./boolean')])
  // Running the union for a lone operand gives disjoint contours consistent winding while preserving holes.
  const geometry = { minArea: 0, precision: 12 }
  const unite = (paths: string[]) => booleanPaths('union', paths.length === 1 ? [paths[0], paths[0]] : paths, geometry)
  const label = file.slice(0, -ext.length).trim() || 'Brush'
  try {
    const { group, viewport, removed, kept } = importSvg(text, label, { inViewBox: true })
    let outlineSize = 0
    let omitted = false
    function outline(layer: Layer & { type: 'path' }): string {
      if (layer.d.length > MAX_BRUSH_PATH - outlineSize) throw new Error(BRUSH_PATH_TOO_LONG)
      const d = filledOutline(layer)
      outlineSize += d.length
      if (outlineSize > MAX_BRUSH_PATH) throw new Error(BRUSH_PATH_TOO_LONG)
      return d
    }
    async function outlines(layer: Layer): Promise<string[]> {
      if (layer.visible === false || layer.opacity === 0) return []
      if (layer.type === 'path' && visibleFill(layer.fill)) {
        const d = outline(layer)
        return d ? [d] : []
      }
      if (layer.type !== 'group') {
        if (layer.type !== 'path') omitted = true
        return []
      }
      const [clip, ...content] = layer.clip ? layer.children : []
      const paths: string[] = []
      for (const child of layer.clip ? content : layer.children) {
        for (const path of await outlines(child)) paths.push(path)
      }
      if (clip?.type !== 'path' || !paths.length) return paths
      const union = await unite(paths)
      if (!union) return []
      if (union.length > MAX_BRUSH_PATH) throw new Error(BRUSH_PATH_TOO_LONG)
      const d = await booleanPaths('intersect', [union, outline(clip)], geometry)
      if (d.length > MAX_BRUSH_PATH) throw new Error(BRUSH_PATH_TOO_LONG)
      return d ? [d] : []
    }
    const d = await unite(await outlines(group))
    const notes = [...removed, ...kept]
    if (omitted) notes.push('Some SVG content was skipped. Convert text and other artwork to filled paths to include it.')
    if (!d) return { brushes: [], notes: [...notes, 'The SVG has no filled shapes for a brush.'] }
    const stem = label.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 64)
    const def = checkBrush({
      id: !stem || stem === NO_BRUSH ? 'brush' : stem,
      name: label, kind: opts.pattern ? 'pattern' : 'art', art: { d, ...viewport }
    })
    return typeof def === 'string' ? { brushes: [], notes: [...notes, def] } : { brushes: [def], notes }
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The SVG brush could not be read.')
  }
}

export const isPressure = finite
export const clampPressure = (v: number): number => Math.min(1, Math.max(0, v))
