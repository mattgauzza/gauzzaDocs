import { isAlongTarget } from '../../../shared/design/along'
import type { Layer, Paint } from '../../../shared/design/types'

// Gradient editing for the properties panel: each function takes a paint and gives a new one (never changing what it
// was given), which the panel sends as one set. A paint that isn't a gradient comes back as it was.

type Gradient = Extract<Paint, { stops: unknown }>
type Stop = Gradient['stops'][number]

const isGradient = (p: Paint | null | undefined): p is Gradient => !!p && (p.type === 'linear' || p.type === 'radial' || p.type === 'along')

/** The types of paint a row can switch between. */
export type PaintType = 'color' | 'linear' | 'radial' | 'along'

/** The paint types a row offers: Along only on a stroke of a layer that can draw it (never a fill or text). */
export function paintTypeChoices(layerType: Layer['type'], row: 'fill' | 'stroke' | 'text'): [PaintType, string][] {
  const choices: [PaintType, string][] = [['color', 'Color'], ['linear', 'Linear'], ['radial', 'Radial']]
  if (row === 'stroke' && isAlongTarget({ type: layerType } as Layer, 'stroke')) choices.push(['along', 'Along'])
  return choices
}

/** A color mixed toward white by `amount` (0 to 1), keeping its transparency. */
export function lighten(c: string, amount: number): string {
  const [r, g, b, a] = channels(c)
  const up = (v: number) => v + (255 - v) * amount
  return colorOfChannels([up(r), up(g), up(b), a])
}
/** Offsets as the panel writes them: 0 to 1, to a thousandth. */
const offsetOf = (v: number): number => Math.round(Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) * 1000) / 1000

/** #rgb, #rrggbb or #rrggbbaa as its four channels, 0 to 255; black for anything else. */
function channels(c: string): [number, number, number, number] {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c.trim())
  if (!m) return [0, 0, 0, 255]
  let h = m[1]
  if (h.length === 3) h = h.replace(/./g, x => x + x)
  if (h.length === 6) h += 'ff'
  return [0, 2, 4, 6].map(i => parseInt(h.slice(i, i + 2), 16)) as [number, number, number, number]
}
const hex2 = (v: number): string => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')
/** Four channels as #rrggbb, or #rrggbbaa when not fully opaque. */
const colorOfChannels = ([r, g, b, a]: number[]): string => '#' + hex2(r) + hex2(g) + hex2(b) + (Math.round(a) >= 255 ? '' : hex2(a))
/** The same color fully clear. */
const clear = (c: string): string => {
  const [r, g, b] = channels(c)
  return colorOfChannels([r, g, b, 0])
}

/** Stops in offset order (a stable sort, so stops at one offset keep their order). */
const sorted = (stops: Stop[]): Stop[] =>
  stops.map((s, i) => ({ s, i })).sort((a, b) => a.s.offset - b.s.offset || a.i - b.i).map(x => x.s)

/** A gradient with these stops, keeping its type and (linear) angle. */
const withStops = (p: Gradient, stops: Stop[]): Gradient => ({ ...p, stops })

/**
 * The paint as another type. A color c becomes a gradient from c at 0 to c fully clear at 1 (linear at 90 degrees); a
 * gradient becomes its first stop's color, or the other kind with the same stops (linear takes 90 degrees, radial has
 * no angle); no paint starts from `fallback`. A style paint is read as its color first, through `colorOf` (an unknown
 * one as `fallback`), and stays the style when asked for a color.
 */
export function paintAs(p: Paint | null, type: PaintType, fallback: string, colorOf?: (ref: string) => string | null): Paint {
  if (p?.type === type) return p
  if (p?.type === 'style' && type === 'color') return p
  if (isGradient(p)) {
    if (type === 'color') return { type: 'color', color: p.stops[0]?.color ?? fallback }
    const stops = p.stops.map(s => ({ ...s }))
    return type === 'linear' ? { type, stops, angle: 90 } : { type, stops }
  }
  const c = !p ? fallback : p.type === 'color' ? p.color : (colorOf?.(p.ref) ?? fallback)
  if (type === 'color') return { type: 'color', color: c }
  if (type === 'along') return { type, stops: [{ offset: 0, color: c }, { offset: 1, color: lighten(c, 0.4) }] }
  const stops = [{ offset: 0, color: c }, { offset: 1, color: clear(c) }]
  return type === 'linear' ? { type, stops, angle: 90 } : { type, stops }
}

/**
 * A new stop at `offset`, its color the one the gradient shows there: its neighbours' colors mixed channel by channel,
 * alpha included, and rounded (past either end, that end's color). Returns where the stop went among the stops.
 */
export function addStop(p: Paint, offset: number): { paint: Paint; index: number } {
  if (!isGradient(p) || !p.stops.length) return { paint: p, index: -1 }
  const at = offsetOf(offset)
  const stops = sorted(p.stops)
  let index = stops.findIndex(s => s.offset > at)
  if (index === -1) index = stops.length
  const before = stops[index - 1]
  const after = stops[index]
  let color: string
  if (!before) color = after.color
  else if (!after) color = before.color
  else {
    const span = after.offset - before.offset
    const t = span > 0 ? (at - before.offset) / span : 0
    const a = channels(before.color)
    const b = channels(after.color)
    color = colorOfChannels(a.map((v, i) => v + (b[i] - v) * t))
  }
  const next = [...stops.slice(0, index), { offset: at, color }, ...stops.slice(index)]
  return { paint: withStops(p, next), index }
}

/** Stop `i` moved to `offset` (held to 0 to 1), the stops kept in offset order. Returns where it went. */
export function moveStop(p: Paint, i: number, offset: number): { paint: Paint; index: number } {
  if (!isGradient(p) || !p.stops[i]) return { paint: p, index: i }
  const moved = { ...p.stops[i], offset: offsetOf(offset) }
  const stops = sorted(p.stops.map((s, j) => (j === i ? moved : s)))
  return { paint: withStops(p, stops), index: stops.indexOf(moved) }
}

/** The gradient without stop `i`; null when that would leave fewer than two. */
export function removeStop(p: Paint, i: number): Paint | null {
  if (!isGradient(p)) return p
  if (p.stops.length <= 2) return null
  return withStops(p, p.stops.filter((_, j) => j !== i))
}

/** Stop `i` in another color. */
export function setStopColor(p: Paint, i: number, color: string): Paint {
  if (!isGradient(p) || !p.stops[i]) return p
  return withStops(p, p.stops.map((s, j) => (j === i ? { ...s, color } : s)))
}

/**
 * One stop being dragged. Each `move` gives the gradient to preview (the stop at that offset, the stops kept in order;
 * `index` follows where it went). `release` gives the one paint to set, or null when there's nothing to set: never
 * moved, moved back to where it began, or cancelled. `start` is never changed.
 */
export interface StopDrag {
  index: number
  move(offset: number): Paint
  cancel(): void
  release(): Paint | null
}

export function stopDrag(start: Paint, index: number): StopDrag {
  let now: Paint = start
  let over = false
  const d: StopDrag = {
    index,
    move(offset) {
      if (over) return now
      const moved = moveStop(start, index, offset)
      now = moved.paint
      d.index = moved.index
      return now
    },
    cancel() {
      over = true
      now = start
      d.index = index
    },
    release() {
      over = true
      return JSON.stringify(now) === JSON.stringify(start) ? null : now
    }
  }
  return d
}

/** A linear gradient at another angle, in degrees from 0 up to 360. Other paints come back as they were. */
export function setAngle(p: Paint, deg: number): Paint {
  if (p.type !== 'linear' || !Number.isFinite(deg)) return p
  const a = ((deg % 360) + 360) % 360
  return { ...p, angle: Object.is(a, -0) ? 0 : a }
}
