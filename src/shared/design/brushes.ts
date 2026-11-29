import { validDrawingPath } from './path'
import type { BrushDef } from './types'

export const NO_BRUSH = 'none'
export const MAX_BRUSHES = 1000
export const MAX_PRESSURE = 256
export const MAX_BRUSH_PATH = 100_000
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
  } }
]

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const inRange = (v: unknown, min: number, max: number): v is number => finite(v) && v >= min && v <= max

export const isBrushId = (v: unknown): v is string => typeof v === 'string' && v !== NO_BRUSH && v.length >= 1 && v.length <= 64 && !/[^A-Za-z0-9_-]/.test(v)

/** Checks a definition shared by the reader and ops, returning a copy of its recognized fields. */
export function checkBrush(v: unknown): BrushDef | string {
  if (!object(v)) return 'A brush must be an object.'
  const { id, name, kind, taper, nib, art, pressure } = v
  if (id === NO_BRUSH) return 'The brush id "none" is reserved for clearing a brush.'
  if (!isBrushId(id)) return 'A brush needs an id of up to 64 letters, digits, underscores or hyphens.'
  if (typeof name !== 'string' || !name.trim() || name.length > 1000) return 'A brush needs a name of up to 1,000 characters.'
  if (kind !== 'taper' && kind !== 'calligraphic' && kind !== 'art' && kind !== 'pattern') return 'A brush kind must be taper, calligraphic, art or pattern.'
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
    if (!object(art) || !finite(art.width) || art.width <= 0 || !finite(art.height) || art.height <= 0) {
      return 'Brush art needs a positive width and height.'
    }
    if (typeof art.d !== 'string' || art.d.length > MAX_BRUSH_PATH || !validDrawingPath(art.d)) {
      return BRUSH_PATH_TOO_LONG
    }
    brush.art = { d: art.d, width: art.width, height: art.height }
  }
  if (pressure !== undefined) {
    if (typeof pressure !== 'boolean') return 'A brush pressure setting must be true or false.'
    brush.pressure = pressure
  }
  return brush
}

export const isPressure = finite
export const clampPressure = (v: number): number => Math.min(1, Math.max(0, v))
