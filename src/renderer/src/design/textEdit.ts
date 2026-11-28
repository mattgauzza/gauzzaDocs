import type { FontSource } from '../../../shared/design/fonts'
import { type Point, boxOf } from '../../../shared/design/geometry'
import { glyphStarts, graphemes, layoutText, onPathOf, pathPlacement, runSize, textRuns, textWidth } from '../../../shared/design/text'
import type { TextLayer, TextRun } from '../../../shared/design/types'

// Editing text on the canvas: where the caret can stand, and what typing does to a layer's runs. Pure (no DOM).
// Every position comes from layoutText and the font's own shaping, so the caret sits where the next glyph is drawn.

/**
 * A place the caret can stand, in the layer box's coordinates (0, 0 is the box's top left). `index` counts UTF-16 units
 * of the plain text (the runs' text joined); `y` is the top of the visual line and `height` the line's height. Along a
 * path (R28) `x` and `y` are the point on the path, on the baseline, and `angle` is the path's heading there in degrees:
 * the caret stands square to it (caretLine).
 */
export interface CaretStop { index: number; line: number; x: number; y: number; height: number; angle?: number }

/** How far a caret along a path reaches above the baseline, as a share of its height (the rest is below). */
const ABOVE = 0.75

/**
 * The caret at a stop as a line in the layer box: from the top of the line to its bottom, or along a path from above
 * the baseline to below it, square to the path.
 */
export function caretLine(s: CaretStop): [[number, number], [number, number]] {
  if (s.angle === undefined) return [[s.x, s.y], [s.x, s.y + s.height]]
  const a = (s.angle * Math.PI) / 180
  // "up" from a glyph turned by the path's heading
  const [ux, uy] = [Math.sin(a), -Math.cos(a)]
  const [above, below] = [s.height * ABOVE, s.height * (1 - ABOVE)]
  return [[s.x + ux * above, s.y + uy * above], [s.x - ux * below, s.y - uy * below]]
}

/**
 * Stops along a path (R28): one before each typed grapheme, where its first shown glyph starts, and one at the end of
 * the text. A grapheme past an end of the path stands at that end. Every stop is on line 0, its height the line's.
 */
function pathStops(layer: TextLayer, fonts: FontSource): CaretStop[] {
  const runs = textRuns(layer)
  const p = pathPlacement(layer, fonts)
  const big = runs.reduce((a, r) => Math.max(a, runSize(r) * (Number.isFinite(r.lineHeight) ? (r.lineHeight as number) : 1.2)), 0)
  const stops: CaretStop[] = []
  let last = -1
  for (const g of p.graphemes) {
    if (g.index === last) continue // the second glyph of what one typed grapheme grew into (all caps)
    last = g.index
    stops.push({ index: g.index, line: 0, x: g.x, y: g.y, height: big, angle: g.angle })
  }
  // the end: where the last grapheme ends, or the start when there's no text
  const total = plainText(runs).length
  const endAt = p.start + p.width
  const length = p.measure?.length ?? 0
  const pt = p.measure ? p.measure.at(Math.min(length, Math.max(0, endAt))) : { x: 0, y: 0, angle: 0 }
  stops.push({ index: total, line: 0, x: pt.x, y: pt.y, height: big, angle: pt.angle })
  return stops
}

/** The plain text a layer's runs hold, which caret indexes count in. */
export const plainText = (runs: TextRun[]): string => runs.map(r => r.text).join('')

/**
 * One stop before each grapheme and one at the end of every line, from layoutText's lines and spans. A grapheme's stop
 * is where the shaped span draws its first glyph. Spaces a line ends on aren't drawn, but each still gets a stop (a
 * space wide apart), so the caret moves as they're typed. Where one line wraps into the next, its end and the next one's
 * start share an index: stopFor shows it at the start of the next.
 */
export function caretStops(layer: TextLayer, fonts: FontSource): CaretStop[] {
  if (onPathOf(layer)) return pathStops(layer, fonts)
  const runs = textRuns(layer)
  const plain = plainText(runs)
  const starts: number[] = []
  runs.reduce((at, r) => (starts.push(at), at + r.text.length), 0)
  const runAt = (i: number): number => {
    let k = 0
    while (k + 1 < runs.length && starts[k + 1] <= i) k++
    return k
  }
  const b = boxOf(layer)
  const stops: CaretStop[] = []
  let pos = 0
  layoutText(layer, fonts).lines.forEach((l, line) => {
    const at = (index: number, x: number) => stops.push({ index, line, x, y: l.top - b.y, height: l.height })
    let end = l.x - b.x
    for (const s of l.spans) {
      let from = plain.indexOf(s.text, pos)
      if (from < 0) from = pos
      const run = runs[s.run]
      const glyphs = glyphStarts(fonts, run, s.text)
      let offset = 0
      // glyphs and graphemes both go forward through the text, so one pointer walks the glyphs
      let gi = 0
      for (const g of graphemes(s.text)) {
        while (glyphs && gi < glyphs.length && glyphs[gi].at < offset) gi++
        const drawn = glyphs && gi < glyphs.length && glyphs[gi].at === offset ? glyphs[gi] : null
        at(from + offset, s.x - b.x + (drawn ? drawn.x : textWidth(fonts, run, s.text.slice(0, offset))))
        offset += g.length
      }
      pos = from + s.text.length
      end = s.x - b.x + s.width
    }
    // the spaces layout trims from the line's end
    while (plain[pos] === ' ') {
      at(pos, end)
      end += textWidth(fonts, runs[runAt(pos)], ' ')
      pos++
    }
    at(pos, end)
    if (plain[pos] === '\n') pos++
  })
  return stops
}

/** Whether stop `i` is the last on its line (the line's end). */
const endsLine = (stops: CaretStop[], i: number): boolean => i + 1 >= stops.length || stops[i + 1].line !== stops[i].line

/**
 * Where the caret at `index` shows: on `line` when a stop there has the index, else before a grapheme rather than at a
 * line's end (an index a line wraps at shows at the start of the next), else the stop before it.
 */
export function stopFor(stops: CaretStop[], index: number, line?: number | null): CaretStop {
  let found = -1
  for (let i = 0; i < stops.length; i++) {
    if (stops[i].index !== index) continue
    if (stops[i].line === line) return stops[i]
    if (found < 0 || (endsLine(stops, found) && !endsLine(stops, i))) found = i
  }
  if (found >= 0) return stops[found]
  let before = stops[0]
  for (const s of stops) if (s.index < index && (!before || s.index >= before.index)) before = s
  return before ?? { index: 0, line: 0, x: 0, y: 0, height: 0 }
}

/** The stop nearest `pt`: on the nearest line, then nearest in x. Along a path (R28), simply the nearest stop. */
export function nearestStop(stops: CaretStop[], pt: Point): CaretStop | null {
  if (stops.some(s => s.angle !== undefined)) {
    let near: CaretStop | null = null
    let d = Infinity
    for (const s of stops) {
      const e = Math.hypot(s.x - pt[0], s.y - pt[1])
      if (e < d) [near, d] = [s, e]
    }
    return near
  }
  let best: CaretStop | null = null
  let bestDy = Infinity
  for (const s of stops) {
    const dy = pt[1] < s.y ? s.y - pt[1] : pt[1] > s.y + s.height ? pt[1] - s.y - s.height : 0
    if (dy < bestDy) {
      bestDy = dy
      best = s
    }
  }
  if (!best) return null
  const line = best.line
  for (const s of stops) if (s.line === line && Math.abs(s.x - pt[0]) < Math.abs(best.x - pt[0])) best = s
  return best
}

/** The index nearest `pt` (in the layer box's coordinates): the nearest line, then the nearest x on it. */
export const caretAt = (stops: CaretStop[], pt: Point): number => nearestStop(stops, pt)?.index ?? 0

/**
 * The stop on the next visual line up or down nearest the same x (`from`, when given, is the line the caret shows on and
 * the x it keeps going for). Up from the first line is the start; down from the last is the end.
 */
export function moveStop(stops: CaretStop[], index: number, dir: 'up' | 'down', from?: { line?: number | null; x?: number | null }): CaretStop {
  const cur = stopFor(stops, index, from?.line)
  const x = from?.x ?? cur.x
  const line = cur.line + (dir === 'up' ? -1 : 1)
  const on = stops.filter(s => s.line === line)
  if (!on.length) return (dir === 'up' ? stops[0] : stops.at(-1)) ?? cur
  return on.reduce((a, s) => (Math.abs(s.x - x) < Math.abs(a.x - x) ? s : a))
}

/** The index the caret moves to on the next visual line up or down, at the nearest x. */
export const caretMove = (stops: CaretStop[], index: number, dir: 'up' | 'down', from?: { line?: number | null; x?: number | null }): number =>
  moveStop(stops, index, dir, from).index

/**
 * `runs` with the plain text from `start` to `end` replaced by `insert`. Inserted text takes the style of the character
 * before `start` (the first run's at 0). Runs left empty go, but at least one run stays. Every other field a run holds
 * is kept, and the runs given aren't changed. With no runs there's no style to give text, so there are still none (a
 * session never starts on a layer without runs).
 */
export function spliceRuns(runs: TextRun[], start: number, end: number, insert: string): TextRun[] {
  if (!runs.length) return []
  const total = plainText(runs).length
  const s = Math.max(0, Math.min(start, total))
  const e = Math.max(s, Math.min(end, total))
  // the run holding the character before s
  let into = 0
  let at = 0
  for (let i = 0; i < runs.length; i++) {
    const len = runs[i].text.length
    if (s > 0 && at < s && s <= at + len) {
      into = i
      break
    }
    at += len
  }
  at = 0
  const out = runs.map((r, i) => {
    const a = at
    at += r.text.length
    const keep = r.text.slice(0, Math.max(0, s - a)) + (i === into ? insert : '') + r.text.slice(Math.max(0, e - a))
    return { ...r, text: keep }
  })
  const left = out.filter(r => r.text !== '')
  return left.length ? left : [out[into]]
}
