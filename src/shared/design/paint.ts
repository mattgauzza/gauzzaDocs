/**
 * Paint layers: a raster layer painted with real-looking oil paint. Strokes go through the `paint` op; the open editor
 * paints them with its GPU paint model (renderer/src/design/paint) and the layer keeps the result as its PNG asset.
 */

/** One brushstroke, as the paint model takes it. Points are [x, y], [x, y, pressure 0..1] or [x, y, pressure, turn]:
 * turn is how far the brush is turned from square across the stroke, in degrees (0 broadside, 90 on its edge: a flat
 * then paints a thin line, and turning it along the stroke makes a ribbon that narrows and widens). */
export interface PaintStroke {
  points: number[][]
  /** the brush's width */
  width: number
  /** the paint's colour, #rrggbb. Not needed when the brush isn't dipped (`dip: false`). */
  color: string
  /**
   * What paints it: a round brush (the default, splays as it presses), a flat (square, even edges), a filbert (a flat with
   * a rounded end), or a palette knife (a rigid blade: lays flat slabs of paint, scrapes, leaves hard edges).
   */
  tool?: PaintTool
  /** a second colour loaded on one side of the brush (double loading): the stroke runs from color to it across its width */
  side?: string
  /** wash the brush before loading it, so nothing from earlier strokes is left in it (false) */
  wash?: boolean
  /** dip the brush in color (true). false paints with what's left on the brush from the last stroke with it. */
  dip?: boolean
  /** how much the brush drags the wet paint under it along the stroke, 0..1 (more for blending and knives) */
  smear?: number
  /** how the stroke lands, 0..0.6: the part of it the brush takes to come down (a little, varied by the seed) */
  attack?: number
  /** how it leaves, 0..0.8: the part of it the brush takes to lift (varied by the seed) */
  release?: number
  /** other colours some bristles carry (picked up on the palette), streaking the stroke */
  streaks?: string[]
  /** how many bristle runs carry a streak colour, 0..1 (0.3) */
  streakAmount?: number
  /** how much paint the brush carries: 0.3 dry brush, 1 loaded, 2 very loaded (1) */
  load?: number
  /** how thick and stiff the paint is: 0.2 thin and smooth, 0.6 normal, 1.5 heavy impasto (0.6) */
  body?: number
  /** a clean, dry brush that only drags and blends what's there */
  blend?: boolean
  /** the stroke's own randomness (its bristles), so painting it again gives the same mark */
  seed?: number
  // the model's own constants, for tuning
  density?: number; floor?: number; push?: number; dep?: number; pick?: number; spend?: number; dirty?: number
  film?: number; fwd?: number; level?: number; settle?: number
}

export type PaintTool = 'round' | 'flat' | 'filbert' | 'knife'
export const PAINT_TOOLS: readonly PaintTool[] = ['round', 'flat', 'filbert', 'knife']

/** What painting asks of the editor: the layer as it is, and strokes in its pixels. */
export interface PaintJob {
  /** the layer's id: its canvas weave comes from it */
  layer: string
  /** the layer's picture now (asset name and bytes), or null for a new layer */
  asset: string | null
  bytes: Uint8Array | null
  /** the canvas's size in pixels */
  width: number
  height: number
  /** a new canvas's toned ground, #rrggbb */
  ground: string
  /** paint on a bare canvas (the picture is painted again from its strokes), not on the picture as it is */
  fresh?: boolean
  /** the layer's strokes so far (shown passes), to bring its wet paint back when it isn't kept: a design opened again */
  history?: PaintStroke[]
  strokes: PaintStroke[]
}
/** Paints a job and gives the layer's new picture, a PNG. Only the open editor can (it needs the GPU). */
export type PaintService = (job: PaintJob) => Promise<Uint8Array>

export const PAINT_NEEDS_EDITOR = 'Painting needs the design open in gauzzaDocs, which paints with the graphics card. Run gdocs open on it first.'
export const MAX_PAINT_STROKES = 200
export const MAX_PAINT_POINTS = 400
/** the most strokes a paint layer keeps */
export const MAX_PAINT_TOTAL = 40_000
/** the largest canvas, in pixels: the wet paint is held as floats, five copies of it on the GPU */
export const MAX_PAINT_PIXELS = 4_200_000
export const DEFAULT_GROUND = '#8a6a4c'

const HEX = /^#[0-9a-fA-F]{6}$/
const RANGES: Record<string, [number, number]> = {
  width: [0.5, 600], streakAmount: [0, 1], load: [0, 4], body: [0, 2.5], density: [0.2, 8], floor: [0, 4], push: [0, 1],
  dep: [0, 1], pick: [0, 1], spend: [0, 1], dirty: [0, 1], film: [0, 2], fwd: [0, 2], level: [0, 1], settle: [0, 20],
  smear: [0, 1], attack: [0, 0.6], release: [0, 0.8]
}
const KEYS = new Set(['points', 'color', 'tool', 'side', 'streaks', 'blend', 'wash', 'dip', 'seed', ...Object.keys(RANGES)])

/** Strokes as an op gives them, checked; a problem throws a message that names the stroke and the field. */
export function checkStrokes(raw: unknown, fail: (message: string) => Error): PaintStroke[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw fail('strokes must be a list of strokes')
  if (raw.length > MAX_PAINT_STROKES) throw fail(`At most ${MAX_PAINT_STROKES} strokes in one paint op; send the rest in the next.`)
  return raw.map((s, i) => {
    const at = `stroke ${i + 1}`
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail(`${at} is not an object`)
    const o = s as Record<string, unknown>
    for (const k of Object.keys(o)) if (!KEYS.has(k)) throw fail(`${at}: unknown field "${k}". A stroke takes ${[...KEYS].join(', ')}.`)
    const pts = o.points
    if (!Array.isArray(pts) || pts.length < 2) throw fail(`${at} needs points: at least two [x, y], [x, y, pressure] or [x, y, pressure, turn]`)
    if (pts.length > MAX_PAINT_POINTS) throw fail(`${at} has more than ${MAX_PAINT_POINTS} points`)
    const points = pts.map((p, j) => {
      if (!Array.isArray(p) || p.length < 2 || p.length > 4 || !p.every(v => typeof v === 'number' && Number.isFinite(v))) {
        throw fail(`${at}, point ${j + 1}: give [x, y], [x, y, pressure] or [x, y, pressure, turn]`)
      }
      if (p.length >= 3 && (p[2] < 0 || p[2] > 1)) throw fail(`${at}, point ${j + 1}: pressure runs 0 to 1`)
      if (p.length === 4 && (p[3] < -90 || p[3] > 90)) throw fail(`${at}, point ${j + 1}: turn runs -90 to 90 degrees`)
      return p.slice() as number[]
    })
    for (const k of ['blend', 'wash', 'dip'] as const) {
      if (o[k] !== undefined && typeof o[k] !== 'boolean') throw fail(`${at}: ${k} is true or false`)
    }
    const color = o.color === undefined && o.dip === false ? '#000000' : o.color // painted with what's on the brush
    if (typeof color !== 'string' || !HEX.test(color)) throw fail(`${at} needs color as #rrggbb`)
    const out: PaintStroke = { points, width: 0, color: color.toLowerCase() }
    if (o.tool !== undefined) {
      if (!PAINT_TOOLS.includes(o.tool as PaintTool)) throw fail(`${at}: tool is ${PAINT_TOOLS.join(', ')}`)
      out.tool = o.tool as PaintTool
    }
    if (o.side !== undefined) {
      if (typeof o.side !== 'string' || !HEX.test(o.side)) throw fail(`${at}: side is a #rrggbb colour`)
      out.side = o.side.toLowerCase()
    }
    if (o.wash !== undefined) out.wash = o.wash as boolean
    if (o.dip !== undefined) out.dip = o.dip as boolean
    if (o.width === undefined) throw fail(`${at} needs width (the brush's width)`)
    for (const [k, [lo, hi]] of Object.entries(RANGES)) {
      const v = o[k]
      if (v === undefined) continue
      if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw fail(`${at}: ${k} runs ${lo} to ${hi}`)
      ;(out as unknown as Record<string, number>)[k] = v
    }
    if (o.streaks !== undefined) {
      if (!Array.isArray(o.streaks) || o.streaks.length > 8 || !o.streaks.every(c => typeof c === 'string' && HEX.test(c))) {
        throw fail(`${at}: streaks is a list of up to 8 #rrggbb colours`)
      }
      out.streaks = (o.streaks as string[]).map(c => c.toLowerCase())
    }
    if (o.seed !== undefined) {
      if (typeof o.seed !== 'number' || !Number.isInteger(o.seed) || o.seed < 0 || o.seed > 0xffffffff) throw fail(`${at}: seed is a whole number`)
      out.seed = o.seed
    }
    if (o.blend !== undefined) out.blend = o.blend as boolean
    return out
  })
}

/** A ground colour as an op gives it. */
export function checkGround(v: unknown, fail: (message: string) => Error): string {
  if (v === undefined) return DEFAULT_GROUND
  if (typeof v !== 'string' || !HEX.test(v)) throw fail('ground must be a #rrggbb colour')
  return v.toLowerCase()
}

/** A seed for a layer's canvas weave, from its id. */
export function paintSeed(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return h >>> 0 || 1
}
