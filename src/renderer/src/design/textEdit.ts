import { type FontSource, looseKey } from '../../../shared/design/fonts'
import { type Point, boxOf } from '../../../shared/design/geometry'
import { glyphStarts, graphemes, layoutText, onPathOf, pathPlacement, runSize, textRuns, textWidth } from '../../../shared/design/text'
import type { FontRef, Paint, TextLayer, TextRun } from '../../../shared/design/types'
import { otherFace } from '../../../shared/ops/designLayers'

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

// ---------- part of a text styled from the canvas (Ruling 24) ----------

/**
 * A style given to part of a text: what the panel's Weight, Italic, Underline, Strikethrough, All caps and Color set, and
 * Ctrl+B, I and U toggle. A key left out isn't touched; `color` null takes the run's own color off (the layer's fill
 * shows), and false takes off underline, strike or caps (no key is left).
 */
export interface RangeStyle { weight?: number; italic?: boolean; underline?: boolean; strike?: boolean; caps?: boolean; color?: Paint | null }

/** Each style over a range: on when every character has it, off when none does, mixed otherwise. */
export type Toggle = 'on' | 'off' | 'mixed'
export interface RangeState {
  bold: Toggle; italic: Toggle; underline: Toggle; strike: Toggle; caps: Toggle
  /** the weight every character has, else null */
  weight: number | null
  /** the color every character has (null: none of their own), else undefined */
  color: Paint | null | undefined
}

/** Bold is a weight of 600 or more; Ctrl+B sets 700, or 400 to take it off. */
export const isBold = (r: TextRun): boolean => (r.font?.weight ?? 400) >= 600

/** JSON with an object's keys in order, so two runs written in another key order still compare as the same. */
const stable = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (!v || typeof v !== 'object') return JSON.stringify(v)
  const o = v as Record<string, unknown>
  const keys = Object.keys(o).filter(k => o[k] !== undefined).sort()
  return `{${keys.map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`
}
/** Whether two lists of runs hold the same, whatever order each run's keys are in. */
export const sameRuns = (a: TextRun[], b: TextRun[]): boolean => a.length === b.length && a.every((r, i) => stable(r) === stable(b[i]))
/** Whether two runs draw the same apart from their text (false underline, strike or caps is the same as none). */
const sameStyle = (a: TextRun, b: TextRun): boolean => {
  const plain = (r: TextRun): string => {
    const o: Record<string, unknown> = { ...r, text: undefined }
    for (const k of ['underline', 'strike', 'caps']) if (!o[k]) delete o[k]
    return stable(o)
  }
  return plain(a) === plain(b)
}


/** One run with a style given. A weight or italic change goes through otherFace, as the panel's whole layer change does. */
function styleRun(r: TextRun, patch: RangeStyle): TextRun {
  const out: TextRun = { ...r }
  if (patch.weight !== undefined || patch.italic !== undefined) {
    out.font = otherFace(r.font, {
      ...(patch.weight !== undefined ? { weight: patch.weight } : {}),
      ...(patch.italic !== undefined ? { style: patch.italic ? ('italic' as const) : ('normal' as const) } : {})
    })
  }
  for (const k of ['underline', 'strike', 'caps'] as const) {
    if (patch[k] === true) out[k] = true
    else if (patch[k] === false) delete out[k]
  }
  if (patch.color === null) delete out.color
  else if (patch.color !== undefined) out.color = patch.color
  return out
}

/**
 * `runs` with the plain text from `start` to `end` given `patch`: the runs are split at the ends and the pieces between
 * them styled. Styled pieces that end up the same merge, and so does the one neighbour on each side of them that ends
 * up the same as the styled piece next to it; runs past those stay as they are, even when they match. A run whose weight or italic changes lets go of its packed face (otherFace) and takes a face these runs already
 * pack with that family, weight and style, as keepFonts would when the op goes in; with none, the op packs one. An
 * empty range, or a style every character already has, gives back `runs` itself. Every other field a run holds is
 * kept, and the runs given aren't changed.
 */
export function styleRange(runs: TextRun[], start: number, end: number, patch: RangeStyle): TextRun[] {
  const total = plainText(runs).length
  const s = Math.max(0, Math.min(start, total))
  const e = Math.max(0, Math.min(end, total))
  if (e <= s || !runs.length) return runs
  const packed = new Map<string, FontRef>()
  for (const r of runs) if (r.font?.asset && !packed.has(looseKey(r.font))) packed.set(looseKey(r.font), r.font)
  const pieces: { run: TextRun; styled: boolean }[] = []
  let changed = false
  let at = 0
  for (const r of runs) {
    const a = at
    at += r.text.length
    // the run before the range, in it and after it
    const cut = [a, Math.max(a, Math.min(at, s)), Math.max(a, Math.min(at, e)), at]
    for (let i = 0; i < 3; i++) {
      if (cut[i + 1] <= cut[i]) continue
      const text = r.text.slice(cut[i] - a, cut[i + 1] - a)
      if (i !== 1) {
        pieces.push({ run: { ...r, text }, styled: false })
        continue
      }
      let run = styleRun({ ...r, text }, patch)
      if (run.font !== r.font && !run.font.asset && !run.font.postscript) {
        const face = packed.get(looseKey(run.font))
        // the packed face itself when it names the family the same way, so its keys keep their order
        if (face) run = { ...run, font: face.family === run.font.family ? face : { ...run.font, asset: face.asset, ...(face.postscript ? { postscript: face.postscript } : {}) } }
      }
      if (stable(run) !== stable({ ...r, text })) changed = true
      pieces.push({ run, styled: true })
    }
  }
  if (!changed) return runs
  const out: { run: TextRun; styled: boolean }[] = []
  for (const p of pieces) {
    const last = out.at(-1)
    if (last && (last.styled || p.styled) && sameStyle(last.run, p.run)) {
      last.run = { ...last.run, text: last.run.text + p.run.text }
      // a styled piece takes in the neighbour before it and the one after it, and the chain stops there
      last.styled = p.styled
    } else out.push({ ...p })
  }
  return out.map(p => p.run)
}

/** The run whose style text typed at `index` takes: the character before it's, or the first run's at the start. */
export function styleAt(runs: TextRun[], index: number): TextRun {
  let at = 0
  for (const r of runs) {
    if (index > at && index <= at + r.text.length) return r
    at += r.text.length
  }
  return index <= 0 ? runs[0] : runs[runs.length - 1]
}

/** The runs holding some of the text from `start` to `end` (the run typed text takes when the range is empty). */
function runsOver(runs: TextRun[], start: number, end: number): TextRun[] {
  if (end <= start) return runs.length ? [styleAt(runs, start)] : []
  const over: TextRun[] = []
  let at = 0
  for (const r of runs) {
    if (at < end && at + r.text.length > start) over.push(r)
    at += r.text.length
  }
  return over
}

/** What the panel shows for the text from `start` to `end`: each style on, off or mixed, and the weight and color all share. */
export function rangeState(runs: TextRun[], start: number, end: number): RangeState {
  const over = runsOver(runs, start, end)
  const toggle = (has: (r: TextRun) => boolean): Toggle => {
    const n = over.filter(has).length
    return n === 0 ? 'off' : n === over.length ? 'on' : 'mixed'
  }
  const weights = new Set(over.map(r => r.font?.weight ?? 400))
  const colors = new Set(over.map(r => stable(r.color ?? null)))
  return {
    bold: toggle(isBold),
    italic: toggle(r => r.font?.style === 'italic'),
    underline: toggle(r => r.underline === true),
    strike: toggle(r => r.strike === true),
    caps: toggle(r => r.caps === true),
    weight: weights.size === 1 ? [...weights][0] : null,
    color: colors.size === 1 ? (over[0]?.color ?? null) : undefined
  }
}

/** What Ctrl+B, I or U do to text in `state`: put the style on unless every character has it already. */
export function toggleStyle(state: RangeState, key: 'bold' | 'italic' | 'underline'): RangeStyle {
  const on = state[key] !== 'on'
  return key === 'bold' ? { weight: on ? 700 : 400 } : { [key]: on }
}
