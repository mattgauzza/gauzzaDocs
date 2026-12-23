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
  /** a named way of handling the brush (see PAINT_TOUCHES and `gdocs painting`): fills in the brush, the paint and the
   *  hand for its job. Settings given on the stroke win. */
  touch?: PaintTouch
  /** a second colour loaded on one side of the brush (double loading): the stroke runs from color to it across its width */
  side?: string
  /**
   * several colours loaded side by side across the brush, from its left to its right as it travels (2 to 8): the stroke lays
   * them together, streaked where they meet, as a brush picks up more than one paint. color is still the paint's main colour.
   */
  across?: string[]
  /** The brush's colours changing along the stroke as well as across it: rows from the start of the stroke to its end (2 to 32),
   *  each a list of colours from the brush's left to its right (1 to 8, the same number in every row). Replaces color and across. */
  along?: string[][]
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
  /** how much the stroke's sides melt into wet paint beside it: 0 crisp and set down, 1 blended in (0.6) */
  soft?: number
  /** how much the stroke skips: thin on the canvas's threads and between hairs, so what's underneath shows, 0..1 (0.5) */
  grit?: number
  /** 0 (default): a dry brush breaks up on the canvas weave, in its rows. 1: it breaks up unevenly, with no rows of dots. */
  loose?: number
  /** A brush worked into wet paint (knife or blend strokes) leaves a fine crust of hair-width ridges along the stroke. 0 or unset: off. About 1 is a visible crust. */
  crust?: number
  /** A palette knife as a rigid blade (0 or unset: the older knife). 1: it scrapes off the paint standing above its gap (floor, less as it is pressed harder), piles it in a ridge along its sides and where it lifts off, butters its own paint on evenly, and leaves the ridges standing. */
  blade?: number
  /** Which of the engine's samples of real paint a stroke with surface takes (0, the first, unless given). */
  sample?: number
  /** With blade: pressed lightly the blade rides on the high spots and misses the hollows, leaving broken colour (0 to 1). Firm pressure touches everything. */
  skip?: number
  /** With blade: how steep piled paint can stand before it slumps, in paint depth per picture pixel (0.2). Lower: softer, wider ridges. */
  talus?: number
  /** A brush stroke's piled paint slumps: the steepest it can stand, in paint depth per picture pixel (about 0.5). A rim one hair wide becomes a rounded ridge; gentler relief is left alone. 0 or unset: off. */
  slump?: number
  /** how stiff the bristles are: 0 soft hair with fine wandering lines, 1 hog bristle with deep, straight, wide grooves (0.3) */
  stiff?: number
  /** how much fresh paint hides the wet paint it lies on: 0 the two mix through the whole stroke (muddy over darks), 1 a
   *  loaded stroke stays clean on top and mixes only where it's thin: its edges, grooves and skips (0) */
  hide?: number
  /** how much the brush drags the wet paint under it along: streaks of the under colour pulled through the stroke,
   *  strongest where it lands, beside runs of clean paint (marbling). 0 none, 1 heavily worked wet into wet (0) */
  drag?: number
  /** how fast clean paint comes down from deep in the brush to its tips: low, and a colour the brush picks up from the
   *  wet paint it crosses is carried on and smeared further along the stroke (2.6) */
  feed?: number
  /** a colour the brush crosses is smeared on along the stroke: picked up by some runs of hairs and carried as streaks,
   *  the clean paint beside them, fading as fresh paint comes down. 0 none (the old brush), 1 well worked wet into wet (0) */
  carry?: number
  /** how differently each mark lands and lifts: slanted ends, slid in thin or planted with a heap, lifted fast or
   *  drawn off. 0 every mark alike (the old brush), 1 a painter's hand (0) */
  vary?: number
  /** a clean, dry brush that only drags and blends what's there */
  blend?: boolean
  /** the stroke's own randomness (its bristles), so painting it again gives the same mark */
  seed?: number
  // the model's own constants, for tuning
  density?: number; floor?: number; push?: number; dep?: number; pick?: number; spend?: number; dirty?: number
  film?: number; fwd?: number; level?: number; settle?: number
  /** how many main ridges run across the brush, broad and rounded, 0..60: a bristle brush has a fixed number of clumps, so a wide brush has broad ridges, not more lines. 0 keeps the fixed pixel spacing (0) */
  ridges?: number
  /** a plain, square landing and a heavy rolled lip with spiky tips where the brush stops, 0..2 (0: the old brush, a fringe where it lands) */
  stopLip?: number
  angle?: number
  clot?: number
  lift?: number
  bead?: number
  rough?: number
  pad?: number
  pile?: number
  clotSmooth?: number
  /** wet into wet: where the stroke lies on wet paint its sides and ends break into interleaved streaks of new and old colour instead of a clean outline, 0..1 (0, needs ridges) */
  /** Take the stroke's surface from the engine's sample of real paint instead of computing it: lumps, pits and broken
   *  ridges, a side that wanders with them, and a brush that runs dry over the high spots. 0 or unset: off. 1: fully. */
  surface?: number
  /** How much the stroke takes the colour of the wet paint it is drawn through (smeared along the stroke) instead of
   *  laying its own: colour then does not stop at the stroke's edge. 0 or unset: off. About 0.8 for wet into wet. */
  mixIn?: number
  melt?: number
  /** both ends torn by the brush instead of capped: each bristle track starts late and stops early by its own amount, the paint thinning to nothing, on any ground, 0..1 (0, needs ridges) */
  fray?: number
  /** each bristle track a little lighter or darker (and toward its neighbour's colour), in runs, along the whole stroke, 0..1 (0, needs ridges) */
  streak?: number
  wobble?: number
}

export type PaintTool = 'round' | 'flat' | 'filbert' | 'knife'

/** The painter's touches: each is a way of handling the brush for one job, as a painter would. A stroke names one with
 *  `touch` and gets its brush, paint weight and hand; anything the stroke sets itself wins. The shape of the stroke (its
 *  points, length and pressure along it) is still the painter's: `gdocs painting` says how each is drawn. */
const CLEAN = { pick: 0.04, film: 0.008 } // a wiped brush laying clean paint on top: it takes up nothing from below
export const PAINT_TOUCHES = {
  /** fill a mass, a background, open sky: the biggest filbert, thin paint rubbed in, no visible ends */
  scrub: { tool: 'filbert', body: 0.12, load: 0.8, soft: 1, grit: 0.35, stiff: 0.1, level: 0.7, attack: 0.4, release: 0.5 },
  /** calm or far water, hills, thin cloud: one long level pull with a wide flat, thin at both ends */
  pull: { tool: 'flat', body: 0.35, load: 1.1, soft: 0.7, grit: 0.3, stiff: 0.2, level: 0.4, attack: 0.3, release: 0.5 },
  /** a plane of rock or a wall: a stiff loaded flat pressed and drawn once, square-ended, crisp sides, left alone */
  slab: { tool: 'flat', body: 1.1, load: 1.35, soft: 0.06, grit: 0.3, stiff: 1, level: 0.04, attack: 0.04, release: 0.12, hide: 1 },
  /** a plane laid into wet paint: a loaded filbert drawn lightly so it rides on top, picking up a little of what it crosses */
  lay: { tool: 'filbert', body: 0.7, load: 1.3, soft: 0.35, grit: 0.3, stiff: 0.35, level: 0.15, attack: 0.1, release: 0.35, hide: 1, pick: 0.5, carry: 0.35 },
  /** broken lit rock in hard sun, a breaking crest: a palette knife lays one flat smear with sharp edges */
  knife: { tool: 'knife', body: 1.1, load: 1.4, smear: 0.35 },
  /** a rounded form, a cloud top, a boulder: a filbert loaded light on one side and shade on the other (give `across`) */
  roll: { tool: 'filbert', body: 0.6, load: 1.25, soft: 0.35, grit: 0.25, stiff: 0.25, level: 0.2, pick: 0.15, film: 0.02 },
  /** an edge, a crack, the horizon: a fine line that swells and thins */
  /** paint over a failed or finished passage: big soft filbert, full opaque paint, hides what is under it, no hard sides */
  cover: { tool: 'filbert', body: 0.75, load: 2, soft: 0.3, grit: 0.12, stiff: 0.4, level: 0.22, attack: 0.18, release: 0.3, hide: 1, ...CLEAN },
  /** a crisp flat mark that covers and keeps its full width to both ends: a stripe, a wall, a roof, a window */
  cut: { tool: 'flat', body: 0.55, load: 2.6, soft: 0.04, grit: 0.06, stiff: 0.3, level: 0.35, attack: 0.02, release: 0.03, hide: 1, ...CLEAN },
  sign: { tool: 'round', body: 0.8, load: 2.6, soft: 0.05, grit: 0.08, stiff: 0.25, level: 0.1, attack: 0.02, release: 0.04, hide: 1, ...CLEAN },
  edge: { tool: 'round', body: 0.35, load: 1.1, soft: 0.25, grit: 0.35, stiff: 0.3, level: 0.2, attack: 0.25, release: 0.5 },
  /** grain on rock, sparkle on water: a nearly dry stiff flat dragged lightly, catching only the high spots */
  drag: { tool: 'flat', body: 0.6, load: 0.62, soft: 0, grit: 1, stiff: 0.5, level: 0, attack: 0.1, release: 0.5, ...CLEAN },
  /** mist, foam in shade, haze: little paint, small turning rubs, what's below shows through */
  scumble: { tool: 'filbert', body: 0.3, load: 0.66, soft: 0.5, grit: 0.8, stiff: 0.25, level: 0.2, attack: 0.3, release: 0.5, pick: 0.15 },
  /** a wave's lit crest: a loaded flat carrying the light over the water's colour (give `across`) */
  crest: { tool: 'flat', body: 1.2, load: 1.5, soft: 0.12, grit: 0.4, stiff: 0.45, level: 0.05, attack: 0.05, release: 0.5, pick: 0.1, film: 0.015, hide: 1 },
  /** spent foam on water: a liner wandering in open loops */
  lace: { tool: 'round', body: 0.7, load: 1.2, soft: 0.04, grit: 0.4, stiff: 0.2, level: 0.1, attack: 0.2, release: 0.5, hide: 1, ...CLEAN },
  /** a foam clot, an accent, a glint of light: pressed down loaded and lifted straight off */
  dab: { tool: 'filbert', body: 1.15, load: 1.5, soft: 0.02, grit: 0.15, stiff: 0.3, level: 0.05, attack: 0.02, release: 0.35, hide: 1, ...CLEAN },
  /** spray, grass tips: set down and thrown outward, gone before it ends */
  flick: { tool: 'round', body: 0.8, load: 1, soft: 0.04, grit: 0.55, stiff: 0.4, attack: 0.01, release: 0.7, hide: 1, ...CLEAN },
  /** merge two wet passages: a clean dry brush drawn across the join */
  soften: { blend: true, smear: 0.4 },
} as const satisfies Record<string, Partial<PaintStroke>>
export type PaintTouch = keyof typeof PAINT_TOUCHES
export const PAINT_TOUCH_NAMES = Object.keys(PAINT_TOUCHES) as PaintTouch[]

/** The stroke with its touch's settings filled in under the ones it gives itself. */
export function withTouch(s: PaintStroke): PaintStroke {
  const t = s.touch && PAINT_TOUCHES[s.touch]
  if (!t) return s
  const out = { ...s } as Record<string, unknown>
  for (const [k, v] of Object.entries(t)) if (out[k] === undefined) out[k] = v
  return out as unknown as PaintStroke
}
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
  smear: [0, 1], soft: [0, 1], grit: [0, 1], stiff: [0, 1], attack: [0, 0.6], release: [0, 0.8], ridges: [0, 60], stopLip: [0, 2], angle: [-180, 180], clot: [0, 2], lift: [0, 2], bead: [0, 6], rough: [0, 1], pad: [0, 1], pile: [0, 2], clotSmooth: [0, 1], wobble: [0, 0.4], melt: [0, 1], fray: [0, 1], streak: [0, 1], blade: [0, 1], skip: [0, 1], talus: [0.01, 2], slump: [0, 4], sample: [0, 15]
}
const KEYS = new Set(['points', 'color', 'tool', 'touch', 'side', 'across', 'streaks', 'blend', 'wash', 'dip', 'seed', ...Object.keys(RANGES)])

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
    const color = o.color === undefined && (o.dip === false || o.blend === true || o.touch === 'soften') ? '#000000' : o.color // painted with what's on the brush, or a dry blender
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
    if (o.across !== undefined) {
      if (!Array.isArray(o.across) || o.across.length < 2 || o.across.length > 8 || !o.across.every(c => typeof c === 'string' && HEX.test(c))) {
        throw fail(`${at}: across is a list of 2 to 8 #rrggbb colours`)
      }
      out.across = (o.across as string[]).map(c => c.toLowerCase())
    }
    if (o.seed !== undefined) {
      if (typeof o.seed !== 'number' || !Number.isInteger(o.seed) || o.seed < 0 || o.seed > 0xffffffff) throw fail(`${at}: seed is a whole number`)
      out.seed = o.seed
    }
    if (o.blend !== undefined) out.blend = o.blend as boolean
    if (o.touch !== undefined) {
      if (!PAINT_TOUCH_NAMES.includes(o.touch as PaintTouch)) throw fail(`${at}: touch is ${PAINT_TOUCH_NAMES.join(', ')}`)
      out.touch = o.touch as PaintTouch
    }
    return withTouch(out)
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
