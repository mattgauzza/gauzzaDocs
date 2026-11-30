import type { FontSource } from './fonts'
import { type Box, boxOf } from './geometry'
import { parsePath, pathBounds, type PathMeasure, pathMeasure } from './path'
import type { TextLayer, TextOnPath, TextRun } from './types'

// Text layout for designs, measured with the font files themselves (fontkit), so line breaks are the same in the
// editor, `gdocs look`, thumbnails and every export. Positions are in artboard coordinates: `x` is where a line or
// span starts, a line's `y` is its baseline, `top` where the line starts and `height` how much of the text it takes.

export interface TextSpan { text: string; run: number; x: number; width: number }
export interface TextLine { x: number; y: number; top: number; height: number; width: number; spans: TextSpan[] }
export interface TextLayout { lines: TextLine[]; height: number; overflow: boolean }

const EPS = 1e-6
const DEFAULT_LINE_HEIGHT = 1.2

/**
 * Drops what XML 1.0 can't hold: control characters other than tab, newline and carriage return, lone surrogates and
 * the two noncharacters at the top of the BMP. With the u flag a surrogate pair is one code point, so the surrogate
 * range only matches lone halves.
 */
export function cleanText(s: string): string {
  return s.replace(/[\u{0}-\u{8}\u{B}\u{C}\u{E}-\u{1F}\u{D800}-\u{DFFF}\u{FFFE}\u{FFFF}]/gu, '')
}

/** A number rounded to 2 decimals (or `digits`), with no trailing zeros. Bad values are 0; never Infinity. */
export function num(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '0'
  if (Math.abs(v) >= 1e15) return String(v) // too big to have decimals, and v * 10^digits could overflow
  const p = 10 ** digits
  return String(Math.round(v * p) / p)
}

let segmenter: Intl.Segmenter | null = null
/** User-perceived characters, so a letter and its combining marks break together. */
export function graphemes(s: string): string[] {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return Array.from(s)
  segmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' })
  return Array.from(segmenter.segment(s), x => x.segment)
}

/**
 * The runs a layer draws: its own, or one run of `overrideText` in the first run's style. Text is cleaned for XML.
 * Each holds only the fields drawing reads, never a copy of the whole run (which could hold any number of fields a
 * later release added).
 */
export function textRuns(layer: TextLayer, overrideText?: string): TextRun[] {
  const runs = overrideText === undefined ? layer.runs : layer.runs.slice(0, 1)
  return runs.map(r => ({
    text: cleanText(String((overrideText === undefined ? r?.text : overrideText) ?? '')).replace(/\r\n?/g, '\n'),
    font: r?.font, size: r?.size, color: r?.color, letterSpacing: r?.letterSpacing, lineHeight: r?.lineHeight,
    underline: r?.underline === true ? true : undefined, strike: r?.strike === true ? true : undefined, caps: r?.caps === true ? true : undefined
  }))
}

/**
 * What a run draws for `text`: all caps uppercases each grapheme on its own (so a sharp s becomes SS), and the text a
 * layer stores stays as typed (R27). Shaping, layout and every drawing go through this.
 */
export function shownText(run: TextRun, text: string): string {
  if (!run.caps) return text
  return graphemes(text).map(g => g.toUpperCase()).join('')
}

/** A run's size as layout uses it: a positive finite number, else 0. */
export const runSize = (r: TextRun): number => (Number.isFinite(r.size) && r.size > 0 ? r.size : 0)
const sizeOf = runSize

interface Shaped { font: any; glyphs: any[]; positions: any[]; k: number; spacing: number; width: number; direction?: string }

/** Lays out one run's text with its font (the fallback when the font is missing). Never throws. */
function shape(fonts: FontSource, run: TextRun, typed: string): Shaped {
  const text = shownText(run, typed)
  const font = fonts.get(run.font).font
  const k = scaleOf(font, run)
  const spacing = Number.isFinite(run.letterSpacing) ? (run.letterSpacing as number) : 0
  let glyphs: any[] = []
  let positions: any[] = []
  let direction: string | undefined
  try {
    ;({ glyphs, positions, direction } = font.layout(text))
  } catch {
    glyphs = []
  }
  let width = 0
  for (let i = 0; i < glyphs.length; i++) width += advance(glyphs[i], positions[i]) * k + spacing
  return { font, glyphs, positions, k, spacing, width, direction }
}

/** Font units to pixels for a run. */
const scaleOf = (font: any, run: TextRun): number => sizeOf(run) / (font?.unitsPerEm || 1000)

const advance = (g: any, p: any): number => p?.xAdvance ?? g?.advanceWidth ?? 0

/** How wide `text` in `run` is, shaped as layout and drawing shape it. */
export const textWidth = (fonts: FontSource, run: TextRun, text: string): number => shape(fonts, run, text).width

/**
 * Where each glyph of `text` in `run` is drawn, shaped as layout and drawing shape it: the UTF-16 offset of its first
 * character and its pen x from the start of the text (the same sums glyphPath draws at), ending with the text's length
 * at its width. null when the glyphs don't account for the text one character after another. `at` counts the typed
 * text: with all caps, a glyph that starts partway through what a typed grapheme grew into (the second S of a sharp s)
 * has no start of its own and is left out.
 */
export function glyphStarts(fonts: FontSource, run: TextRun, text: string): { at: number; x: number }[] | null {
  const { glyphs, positions, k, spacing, width } = shape(fonts, run, text)
  const shown = shownText(run, text)
  // where each typed grapheme starts in the shown text
  let typedAt: Map<number, number> | null = null
  if (shown !== text) {
    typedAt = new Map()
    let s = 0
    let t = 0
    for (const g of graphemes(text)) {
      typedAt.set(s, t)
      s += shownText(run, g).length
      t += g.length
    }
  }
  const out: { at: number; x: number }[] = []
  let at = 0
  let pen = 0
  for (let i = 0; i < glyphs.length; i++) {
    const codes = glyphs[i]?.codePoints
    if (!Array.isArray(codes) || !codes.length) return null
    const typed = typedAt ? typedAt.get(at) : at
    if (typed !== undefined) out.push({ at: typed, x: pen })
    for (const c of codes) at += typeof c === 'number' && c > 0xffff ? 2 : 1
    pen += advance(glyphs[i], positions[i]) * k + spacing
  }
  if (at !== shown.length) return null
  out.push({ at: text.length, x: width })
  return out
}

function ascentOf(fonts: FontSource, run: TextRun): number {
  const font = fonts.get(run.font).font
  const asc = font?.ascent
  return typeof asc === 'number' ? (asc / (font.unitsPerEm || 1000)) * sizeOf(run) : sizeOf(run) * 0.8
}

interface Piece { run: number; text: string }
interface Token { space: boolean; pieces: Piece[]; width: number }

/** Words and runs of spaces. A word can cross runs, so a token holds pieces. */
function tokenize(pieces: Piece[], measure: (run: number, text: string) => number): Token[] {
  const tokens: Token[] = []
  for (const p of pieces) {
    for (const part of p.text.split(/( +)/)) {
      if (!part) continue
      const space = part[0] === ' '
      const last = tokens[tokens.length - 1]
      if (last && last.space === space) last.pieces.push({ run: p.run, text: part })
      else tokens.push({ space, pieces: [{ run: p.run, text: part }], width: 0 })
    }
  }
  for (const t of tokens) t.width = t.pieces.reduce((a, p) => a + measure(p.run, p.text), 0)
  return tokens
}

function trimEnd(pieces: Piece[]): Piece[] {
  const out = pieces.slice()
  while (out.length) {
    const text = out[out.length - 1].text.replace(/ +$/, '')
    if (text) {
      out[out.length - 1] = { ...out[out.length - 1], text }
      break
    }
    out.pop()
  }
  return out
}

function toSpans(pieces: Piece[]): TextSpan[] {
  const spans: TextSpan[] = []
  for (const p of pieces) {
    const last = spans[spans.length - 1]
    if (last && last.run === p.run) last.text += p.text
    else spans.push({ text: p.text, run: p.run, x: 0, width: 0 })
  }
  return spans
}

/** Splits a line into word chunks placed with `extra` spread over the spaces after the first word, or null. */
function justify(spans: TextSpan[], extra: number, measure: (run: number, text: string) => number): TextSpan[] | null {
  if (extra <= EPS) return null
  const chunks: TextSpan[] = []
  for (const s of spans) for (const c of s.text.match(/[^ ]+ *| +/g) ?? []) chunks.push({ text: c, run: s.run, x: 0, width: 0 })
  let seenWord = false
  let count = 0
  for (const c of chunks) {
    if (/[^ ]/.test(c.text)) seenWord = true
    if (seenWord) count += c.text.length - c.text.replace(/ +$/, '').length
  }
  if (!count) return null
  const per = extra / count
  let natural = 0
  let counted = 0
  seenWord = false
  for (const c of chunks) {
    c.width = measure(c.run, c.text)
    c.x = natural + per * counted
    natural += c.width
    if (/[^ ]/.test(c.text)) seenWord = true
    if (seenWord) counted += c.text.length - c.text.replace(/ +$/, '').length
  }
  return chunks
}

/**
 * Box text wraps on spaces at the box width, and a word wider than the box breaks by letter. Point text never wraps.
 * Both break at newlines. Each line is `lineHeight` (default 1.2) times its largest run's size, its baseline at the
 * line's top plus that run's ascent. `overflow` is true when box text is taller than its box.
 */
export function layoutText(layer: TextLayer, fonts: FontSource, overrideText?: string): TextLayout {
  const runs = textRuns(layer, overrideText)
  if (!runs.length) return { lines: [], height: 0, overflow: false }
  const cache = new Map<string, number>()
  const measure = (run: number, text: string): number => {
    const key = run + '\u0000' + text
    let w = cache.get(key)
    if (w === undefined) {
      w = shape(fonts, runs[run], text).width
      cache.set(key, w)
    }
    return w
  }

  const paras: { pieces: Piece[]; run: number }[] = [{ pieces: [], run: 0 }]
  runs.forEach((r, i) =>
    r.text.split('\n').forEach((part, j) => {
      if (j > 0) paras.push({ pieces: [], run: i })
      if (part) paras[paras.length - 1].pieces.push({ run: i, text: part })
    })
  )

  const wrap = layer.mode === 'box'
  const box = boxOf(layer)
  const maxW = box.w
  const raw: { pieces: Piece[]; run: number; last: boolean }[] = []
  for (const para of paras) {
    if (!wrap) {
      raw.push({ pieces: para.pieces, run: para.run, last: true })
      continue
    }
    let cur: Piece[] = []
    let w = 0
    const flush = () => {
      raw.push({ pieces: cur, run: para.run, last: false })
      cur = []
      w = 0
    }
    for (const t of tokenize(para.pieces, measure)) {
      if (t.space) {
        cur.push(...t.pieces)
        w += t.width
        continue
      }
      // spaces before the word stay on the line they end, leading spaces included
      if (cur.length && w + t.width > maxW + EPS) flush()
      if (t.width <= maxW + EPS) {
        cur.push(...t.pieces)
        w += t.width
        continue
      }
      for (const p of t.pieces) {
        for (const ch of graphemes(p.text)) {
          const cw = measure(p.run, ch)
          if (cur.length && w + cw > maxW + EPS) flush()
          cur.push({ run: p.run, text: ch })
          w += cw
        }
      }
    }
    raw.push({ pieces: cur, run: para.run, last: true })
  }

  const lines: TextLine[] = []
  const metrics: { lh: number; ascent: number }[] = []
  for (const r of raw) {
    let spans = toSpans(trimEnd(r.pieces))
    let big = spans.length ? spans[0].run : r.run
    for (const s of spans) if (sizeOf(runs[s.run]) > sizeOf(runs[big])) big = s.run
    const lhFactor = runs[big].lineHeight
    metrics.push({
      lh: sizeOf(runs[big]) * (Number.isFinite(lhFactor) ? (lhFactor as number) : DEFAULT_LINE_HEIGHT),
      ascent: ascentOf(fonts, runs[big])
    })
    for (const s of spans) s.width = measure(s.run, s.text)
    let width = spans.reduce((a, s) => a + s.width, 0)
    const stretched = layer.align === 'justify' && wrap && !r.last ? justify(spans, maxW - width, measure) : null
    if (stretched) {
      spans = stretched
      width = maxW
    } else {
      let x = 0
      for (const s of spans) {
        s.x = x
        x += s.width
      }
    }
    const x0 = layer.align === 'center' ? box.x + (box.w - width) / 2 : layer.align === 'right' ? box.x + box.w - width : box.x
    for (const s of spans) s.x += x0
    lines.push({ x: x0, y: 0, top: 0, height: 0, width, spans })
  }

  const height = metrics.reduce((a, m) => a + m.lh, 0)
  let top = layer.valign === 'middle' ? box.y + (box.h - height) / 2 : layer.valign === 'bottom' ? box.y + box.h - height : box.y
  lines.forEach((l, i) => {
    l.top = top
    l.height = metrics[i].lh
    l.y = top + metrics[i].ascent
    top += metrics[i].lh
  })
  return { lines, height, overflow: wrap && height > box.h + EPS }
}

/** The most one character's glyph outline came to at any size, and the largest scale (size / em) it was drawn at. */
interface Seen { most: number; scale: number }
/**
 * What each character's glyph outline came to, by font, then by code point, whatever its size. A drawing fills it in
 * as it builds outlines, so a text like one already drawn is costed from it at any size.
 */
export type GlyphCosts = WeakMap<object, Map<number, Seen>>

/** Characters of outline a caller still allows; building past it throws OutlinesTooLong. */
export interface OutlineBudget {
  left: number
  /** where to record what each glyph came to */
  costs?: GlyphCosts
}
export class OutlinesTooLong extends Error {}

/** The costs recorded for one font, made when `make` is set. */
function costsFor(costs: GlyphCosts | undefined, font: any, make: boolean): Map<number, Seen> | undefined {
  if (!costs || !font || typeof font !== 'object') return undefined
  let byCode = costs.get(font)
  if (!byCode && make) costs.set(font, (byCode = new Map()))
  return byCode
}

/**
 * How much more a glyph can write each time its size doubles. An outline's length grows with the digits its
 * coordinates take, not with the size itself: Liberation Sans '@', 'a' and '.' (2,000 of them in a 1,000 px box) write
 * 4 to 6% more at 24 px than at 12 px, about 30% more at 1,000 px than at 12 px, and 48% more at 1,000 px than at 1 px.
 * 15% a doubling stays above all of that without counting a large headline as many times its body text.
 */
const GROWTH_PER_DOUBLING = 0.15

/**
 * What a glyph seen before is counted at, at scale `k`: the most it came to at any size, or, at a size larger than any
 * it was drawn at, that grown by GROWTH_PER_DOUBLING for each doubling past it. Never less than it was seen to cost.
 */
function seenAt(s: Seen, k: number): number {
  return k > s.scale && s.scale > 0 ? Math.ceil(s.most * (1 + GROWTH_PER_DOUBLING * Math.log2(k / s.scale))) : s.most
}

/**
 * About how many characters `text` in `run` writes as outlines: each visible character at what its glyph came to in
 * this drawing in the same font at any size (from `costs`, see seenAt), or `perGlyph` when it hasn't been drawn yet. A
 * character seen before is never counted for less than it was seen to cost, so a text like one that didn't fit, at
 * its size or another, is left out before any of it is built. (A glyph's coordinates write more digits further from
 * the origin, so a text drawn further out than any glyph before it can still come to a little more.)
 */
export function outlineEstimate(fonts: FontSource, run: TextRun, typed: string, perGlyph: number, costs?: GlyphCosts): number {
  const text = shownText(run, typed)
  const font = fonts.get(run.font).font
  const seen = costsFor(costs, font, false)
  const k = scaleOf(font, run)
  // one value per code point a text uses, however often it uses it
  const at = new Map<number, number>()
  let total = 0
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i)
    if (c <= 32) continue
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) {
        c = (c - 0xd800) * 0x400 + (d - 0xdc00) + 0x10000
        i++
      }
    }
    let cost = at.get(c)
    if (cost === undefined) {
      const s = seen?.get(c)
      at.set(c, (cost = s ? seenAt(s, k) : perGlyph))
    }
    total += cost
  }
  return total
}

/**
 * Glyph outlines for one span: path data with the pen starting at `x` on baseline `y`. With `budget`, it stops (by
 * throwing OutlinesTooLong) as soon as the outlines pass what's left of it, instead of building them all first, and
 * records what each glyph came to in `budget.costs`.
 */
export function glyphPath(fonts: FontSource, run: TextRun, text: string, x: number, y: number, budget?: OutlineBudget): string {
  const shaped = shape(fonts, run, text)
  const seen = costsFor(budget?.costs, shaped.font, true)
  const out: string[] = []
  forEachGlyph(shaped, x, y, (glyph, place) => writeGlyph(out, glyph, shaped.k, place, budget, seen))
  return out.join('')
}

function forEachGlyph(
  { glyphs, positions, k, spacing }: Shaped, x: number, y: number,
  draw: (glyph: any, place: (gx: number, gy: number) => [number, number], i: number, x0: number, x1: number) => void
): void {
  let pen = x
  for (let i = 0; i < glyphs.length; i++) {
    const p = positions[i]
    const ox = pen + (p?.xOffset || 0) * k
    const oy = y - (p?.yOffset || 0) * k
    const next = pen + (advance(glyphs[i], p) * k + spacing)
    draw(glyphs[i], (gx, gy) => [ox + gx * k, oy - gy * k], i, pen, next)
    pen = next
  }
}

/**
 * One glyph's outline onto `out`, each point (in font units) placed by `place`. With `budget`, it throws
 * OutlinesTooLong once the outline passes it, and records what the glyph came to in `seen`.
 */
function writeGlyph(
  out: string[], glyph: any, k: number, place: (x: number, y: number) => [number, number], budget?: OutlineBudget, seen?: Map<number, Seen>
): void {
  let cmds: any[] = []
  try {
    cmds = glyph.path?.commands ?? []
  } catch {
    cmds = []
  }
  const start = budget ? budget.left : 0
  for (const c of cmds) {
    const v = c.args as number[]
    const pts: string[] = []
    for (let j = 0; j + 1 < v.length; j += 2) {
      const [x, y] = place(v[j], v[j + 1])
      pts.push(num(x), num(y))
    }
    const a = pts.join(' ')
    if (budget && (budget.left -= a.length + 1) < 0) throw new OutlinesTooLong('These outlines are too long to draw.')
    if (c.command === 'moveTo') out.push('M' + a)
    else if (c.command === 'lineTo') out.push('L' + a)
    else if (c.command === 'quadraticCurveTo') out.push('Q' + a)
    else if (c.command === 'bezierCurveTo') out.push('C' + a)
    else if (c.command === 'closePath') out.push('Z')
  }
  if (seen && budget) {
    // one character's glyph (not a ligature): the most it has come to at any size, and the largest size
    const codes = glyph?.codePoints
    if (Array.isArray(codes) && codes.length === 1 && typeof codes[0] === 'number') {
      const cost = start - budget.left
      const was = seen.get(codes[0])
      if (!was) seen.set(codes[0], { most: cost, scale: k })
      else {
        if (cost > was.most) was.most = cost
        if (k > was.scale) was.scale = k
      }
    }
  }
}

// ---------- text along a path (R28) ----------

/** A layer's path to run along, when it has one that's well formed, else null (it's laid out as point text). */
export function onPathOf(layer: TextLayer): TextOnPath | null {
  const p = layer?.onPath
  return p && typeof p === 'object' && typeof p.d === 'string' ? p : null
}

/** A grapheme placed along a path: where its baseline starts and its turn, in the layer box's coordinates. */
export interface PathGlyph { run: number; text: string; index: number; x: number; y: number; angle: number }

/** How text sits along its path: every shown grapheme (drawn or past an end), every glyph drawn, and overflow. */
export interface PathPlacement {
  /**
   * each shown grapheme in order: `width` its advance (letter spacing included), `ink` its first glyph's own advance
   * (no spacing: where that glyph's center is placed), `drawn` false past an end of the path
   */
  graphemes: (PathGlyph & { width: number; ink: number; drawn: boolean })[]
  /** each glyph drawn: the glyph, its run's scale, and its origin and turn in the layer box */
  glyphs: { run: number; glyph: any; pos: any; k: number; x: number; y: number; angle: number }[]
  /** where the line starts along the path, how wide it is, and the path measured (null when it has no length) */
  start: number
  width: number
  measure: PathMeasure | null
  overflow: boolean
}

const r9 = (v: number): number => Math.round(v * 1e9) / 1e9 + 0

/**
 * Lays text out along its path (R28): one line, a line break drawn as a space, along the first subpath. Each glyph
 * sits by its advance center on the path, turned to the path's heading there; left (and justify) starts at `offset`,
 * center centers on the path's middle and right ends at its end. A glyph whose center is past either end isn't drawn
 * and the text overflows. Graphemes are the shown ones (all caps can make two of one typed, as a sharp s makes SS),
 * each with the index of the typed grapheme it came from, in UTF-16 units of the runs' text joined.
 */
export function pathPlacement(layer: TextLayer, fonts: FontSource, overrideText?: string): PathPlacement {
  return placePathText(layer, fonts, overrideText)
}

type PlacedGlyph = PathPlacement['glyphs'][number]

function placePathText(
  layer: TextLayer, fonts: FontSource, overrideText?: string,
  trace?: (run: number, shaped: Shaped, text: string) => (g: PlacedGlyph, i: number) => void
): PathPlacement {
  const path = onPathOf(layer)
  const measure = path ? pathMeasure(path.d) : null
  const runs = textRuns(layer, overrideText)
  const graphemesOut: PathPlacement['graphemes'] = []
  const pending: { run: number; glyph: any; pos: any; k: number; at: number; adv: number; ordinal: number }[] = []
  const record = runs.map((): ((g: PlacedGlyph, i: number) => void) | undefined => undefined)
  let pen = 0
  let typedAt = 0
  runs.forEach((run, ri) => {
    const typed = run.text.replace(/\n/g, ' ')
    const shaped = shape(fonts, run, typed)
    const { glyphs, positions, k, spacing, width } = shaped
    if (trace) record[ri] = trace(ri, shaped, shownText(run, typed))
    // each glyph's start in the shown text, and its pen x from the run's start
    const starts: { at: number; x: number; adv: number }[] = []
    let at = 0
    let x = 0
    let mapped = true
    for (let i = 0; i < glyphs.length; i++) {
      const adv = advance(glyphs[i], positions[i]) * k + spacing
      starts.push({ at, x, adv })
      pending.push({
        run: ri, glyph: glyphs[i], pos: positions[i], k, at: pen + x, adv: advance(glyphs[i], positions[i]) * k,
        ordinal: i
      })
      const codes = glyphs[i]?.codePoints
      if (!Array.isArray(codes) || !codes.length) mapped = false
      else for (const c of codes) at += typeof c === 'number' && c > 0xffff ? 2 : 1
      x += adv
    }
    // the shown graphemes, each with its typed index and its span in the shown text
    const shownG: { text: string; index: number; from: number }[] = []
    let from = 0
    let t = 0
    for (const g of graphemes(typed)) {
      for (const h of graphemes(shownText(run, g))) {
        shownG.push({ text: h, index: typedAt + t, from })
        from += h.length
      }
      t += g.length
    }
    if (at !== from) mapped = false
    let gi = 0
    let end = 0
    shownG.forEach((g, j) => {
      let gx: number
      let gw = 0
      // the advance of its first glyph, without the spacing after it: the grapheme is placed (and drawn or not) where
      // that glyph is, so drawn graphemes and drawn glyphs always agree
      let ink = 0
      if (mapped) {
        const to = j + 1 < shownG.length ? shownG[j + 1].from : from
        while (gi < starts.length && starts[gi].at < g.from) gi++
        // a grapheme a ligature took in has no glyph of its own: it sits where the glyph before it ends
        const own = gi < starts.length && starts[gi].at < to
        gx = own ? starts[gi].x : end
        if (own) ink = Math.max(0, starts[gi].adv - spacing)
        while (gi < starts.length && starts[gi].at < to) gw += starts[gi++].adv
      } else {
        // glyphs that don't account for the text: graphemes share its width by their own widths
        gx = end
        gw = shape(fonts, run, g.text).width
        ink = Math.max(0, gw - spacing)
      }
      end = gx + gw
      graphemesOut.push({ run: ri, text: g.text, index: g.index, x: pen + gx, y: 0, angle: 0, width: gw, ink, drawn: false })
    })
    pen += width
    typedAt += run.text.length
  })
  const total = pen
  const length = measure?.length ?? 0
  const offset = Number.isFinite(path?.offset) ? (path!.offset as number) : 0
  const start = layer.align === 'center' ? (length - total) / 2 : layer.align === 'right' ? length - total : offset
  const EDGE = 1e-6
  const on = (c: number): boolean => !!measure && c >= -EDGE && c <= length + EDGE
  const place = (c: number, half: number): { x: number; y: number; angle: number } => {
    const p = measure ? measure.at(c) : { x: 0, y: 0, angle: 0 }
    const a = (p.angle * Math.PI) / 180
    return { x: r9(p.x - Math.cos(a) * half), y: r9(p.y - Math.sin(a) * half), angle: p.angle }
  }
  let overflow = false
  for (const g of graphemesOut) {
    // the same center its (first) glyph is drawn at, so drawn graphemes and drawn glyphs always agree
    const c = start + g.x + g.ink / 2
    g.drawn = on(c)
    if (!g.drawn) overflow = true
    // past an end, a grapheme stands at that end (where a caret can still show it)
    const p = place(Math.min(length, Math.max(0, c)), g.drawn ? g.ink / 2 : 0)
    Object.assign(g, p)
  }
  const glyphs: PathPlacement['glyphs'] = []
  for (const q of pending) {
    const c = start + q.at + q.adv / 2
    if (!on(c)) continue
    const placed = { run: q.run, glyph: q.glyph, pos: q.pos, k: q.k, ...place(c, q.adv / 2) }
    glyphs.push(placed)
    record[q.run]?.(placed, q.ordinal)
  }
  return { graphemes: graphemesOut, glyphs, start, width: total, measure, overflow }
}

/**
 * The ink of text along its path (R28): for each grapheme drawn, its box (from the font's ascent and descent, a quarter
 * em of room around it) turned with it, as four corners in the layout's coordinates (the box's place added). What a
 * filter region covers and where a click catches the text.
 */
export function pathInk(layer: TextLayer, fonts: FontSource, overrideText?: string): [number, number][][] {
  const b = boxOf(layer)
  const runs = textRuns(layer, overrideText)
  const out: [number, number][][] = []
  for (const g of pathPlacement(layer, fonts, overrideText).graphemes) {
    if (!g.drawn) continue
    const run = runs[g.run]
    const size = runSize(run)
    const font = fonts.get(run.font).font
    const k = size / (font?.unitsPerEm || 1000)
    const asc = (Number.isFinite(font?.ascent) ? font.ascent : 800) * k
    const desc = Math.abs(Number.isFinite(font?.descent) ? font.descent : -200) * k
    const pad = size / 4
    const a = (g.angle * Math.PI) / 180
    const [cos, sin] = [Math.cos(a), Math.sin(a)]
    const corners: [number, number][] = [[-pad, -asc - pad], [g.width + pad, -asc - pad], [g.width + pad, desc + pad], [-pad, desc + pad]]
    out.push(corners.map(([x, y]) => [b.x + g.x + x * cos - y * sin, b.y + g.y + x * sin + y * cos]))
  }
  return out
}

/**
 * Each grapheme drawn along a text layer's path (R28): its run, its shown text, the index of the typed text it came
 * from (UTF-16 units of the runs' text joined), its baseline origin and its turn in degrees, in the layer box's
 * coordinates; and whether any of the text is past an end of the path, so isn't drawn.
 */
export function pathGlyphs(layer: TextLayer, fonts: FontSource, overrideText?: string): { glyphs: PathGlyph[]; overflow: boolean } {
  const p = pathPlacement(layer, fonts, overrideText)
  return {
    glyphs: p.graphemes.filter(g => g.drawn).map(({ run, text, index, x, y, angle }) => ({ run, text, index, x, y, angle })),
    overflow: p.overflow
  }
}

/**
 * The outlines of text along its path in the layout's coordinates (the box's place added), shifted by `dx`, `dy`: each
 * glyph turned about its origin, one path for each row of glyphs in one run.
 */
function pathTextPaths(
  layer: TextLayer, fonts: FontSource, overrideText: string | undefined, dx: number, dy: number, budget?: OutlineBudget
): { d: string; run: number }[] {
  const b = boxOf(layer)
  const runs = textRuns(layer, overrideText)
  const out: { d: string; run: number }[] = []
  for (const g of pathPlacement(layer, fonts, overrideText).glyphs) {
    const [ox, oy] = [b.x + dx + g.x, b.y + dy + g.y]
    const font = fonts.get(runs[g.run].font).font
    const parts: string[] = []
    writePathGlyph(parts, g, ox, oy, budget, costsFor(budget?.costs, font, true))
    const d = parts.join('')
    if (!d) continue
    const last = out[out.length - 1]
    if (last && last.run === g.run) last.d += d
    else out.push({ d, run: g.run })
  }
  return out
}

function writePathGlyph(out: string[], g: PlacedGlyph, ox: number, oy: number, budget?: OutlineBudget, seen?: Map<number, Seen>): void {
  const a = (g.angle * Math.PI) / 180
  const [cos, sin] = [Math.cos(a), Math.sin(a)]
  const [xo, yo] = [(g.pos?.xOffset || 0) * g.k, -(g.pos?.yOffset || 0) * g.k]
  writeGlyph(out, g.glyph, g.k, (gx, gy) => {
    const lx = xo + gx * g.k
    const ly = yo - gy * g.k
    return [ox + lx * cos - ly * sin, oy + lx * sin + ly * cos]
  }, budget, seen)
}

/**
 * Glyph outlines for every span that draws something, shifted by `dx`, `dy`, with the run each one is in. With
 * `budget`, building stops (OutlinesTooLong) once the outlines pass it.
 */
export function textPaths(
  layer: TextLayer, fonts: FontSource, overrideText?: string, dx = 0, dy = 0, budget?: OutlineBudget
): { d: string; run: number }[] {
  // text along a path is its placed glyphs, with no rules (R28)
  if (onPathOf(layer)) return pathTextPaths(layer, fonts, overrideText, dx, dy, budget)
  const runs = textRuns(layer, overrideText)
  const glyphs = layoutText(layer, fonts, overrideText)
    .lines.flatMap(l => l.spans.map(s => ({ d: glyphPath(fonts, runs[s.run], s.text, s.x + dx, l.y + dy, budget), run: s.run })))
    .filter(p => p.d)
  // each underline and strikethrough is a closed rectangle after the glyphs, wound as the run's own outlines are so
  // that, in one path drawn nonzero, a rule over a letter never cancels it
  const wound = new Map<number, number>()
  for (const g of glyphs) if (!wound.has(g.run)) wound.set(g.run, windingOf(g.d))
  const rules = decorations(layer, fonts, overrideText).map(r => {
    const d = rectPath(r.box, dx, dy, wound.get(r.run) ?? 1)
    if (budget && (budget.left -= d.length + 1) < 0) throw new OutlinesTooLong('These outlines are too long to draw.')
    return { d, run: r.run }
  })
  return [...glyphs, ...rules]
}

/** Which way a path's first contour winds (1 or -1), from the shoelace sum of its points. */
function windingOf(d: string): number {
  const end = d.indexOf('Z')
  const nums = (end < 0 ? d : d.slice(0, end)).match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi)?.map(Number) ?? []
  let sum = 0
  for (let i = 0; i + 3 < nums.length; i += 2) sum += nums[i] * nums[i + 3] - nums[i + 2] * nums[i + 1]
  if (nums.length >= 4) sum += nums[nums.length - 2] * nums[1] - nums[0] * nums[nums.length - 1]
  return sum < 0 ? -1 : 1
}

function rectPath(b: Box, dx: number, dy: number, winding: number): string {
  const x0 = b.x + dx
  const y0 = b.y + dy
  const x1 = x0 + b.w
  const y1 = y0 + b.h
  const pts = winding < 0 ? [[x0, y0], [x0, y1], [x1, y1], [x1, y0]] : [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
  return pts.map((p, i) => (i ? 'L' : 'M') + num(p[0]) + ' ' + num(p[1])).join('') + 'Z'
}

/** Underline and strikethrough rules of a font: position and thickness in font units, or null when it has none. */
function ruleMetric(font: any, kind: 'underline' | 'strike'): { pos: number; size: number } | null {
  try {
    if (kind === 'underline') {
      const pos = font?.underlinePosition
      const size = font?.underlineThickness
      return Number.isFinite(pos) && Number.isFinite(size) && size > 0 ? { pos, size } : null
    }
    const os2 = font?.['OS/2']
    const pos = os2?.yStrikeoutPosition
    const size = os2?.yStrikeoutSize
    return Number.isFinite(pos) && Number.isFinite(size) && size > 0 ? { pos, size } : null
  } catch {
    return null
  }
}

/**
 * The rule of every underlined or struck-through span, as a box in the layout's coordinates, with its run (R27). Drawn
 * by gauzzaDocs from the font's own metrics: an underline is centered on the post table's position (negative is below
 * the baseline, as FreeType, Skia and browsers read it) and is as thick as that table says; a strikethrough's top is OS/2's strikeout position above the baseline
 * and it's as thick as that table's size. A font without them gets 0.1 em below, 0.3 em above and 0.05 em thick. Spans of one run
 * next to each other on a line (a justified line's words) share one rule.
 */
export function decorations(layer: TextLayer, fonts: FontSource, overrideText?: string): { run: number; box: Box }[] {
  // underline and strikethrough aren't drawn along a path (R28)
  if (onPathOf(layer)) return []
  const runs = textRuns(layer, overrideText)
  // plain text has no rules, so it isn't laid out a second time to find none
  if (!runs.some(r => r.underline || r.strike)) return []
  return layoutText(layer, fonts, overrideText).lines.flatMap(line => lineDecorations(line, fonts, runs))
}

function lineDecorations(line: TextLine, fonts: FontSource, runs: TextRun[]): { run: number; box: Box }[] {
  const out: { run: number; box: Box }[] = []
  // the rule each kind has open on this line, by the run it belongs to
  let open: { run: number; kind: string; box: Box }[] = []
  for (const s of line.spans) {
    const run = runs[s.run]
    open = open.filter(o => o.run === s.run)
    if (!run.underline && !run.strike) continue
    const size = runSize(run)
    const font = fonts.get(run.font).font
    const k = size / (font?.unitsPerEm || 1000)
    const rules: { kind: 'underline' | 'strike'; top: number; h: number }[] = []
    if (run.underline) {
      const m = ruleMetric(font, 'underline')
      const h = m ? m.size * k : 0.05 * size
      rules.push({ kind: 'underline', top: m ? line.y - m.pos * k - h / 2 : line.y + 0.1 * size - h / 2, h })
    }
    if (run.strike) {
      const m = ruleMetric(font, 'strike')
      const h = m ? m.size * k : 0.05 * size
      rules.push({ kind: 'strike', top: m ? line.y - m.pos * k : line.y - 0.3 * size, h })
    }
    for (const r of rules) {
      const prev = open.find(o => o.kind === r.kind)
      if (prev) prev.box.w = s.x + s.width - prev.box.x
      else if (s.width > 0) {
        const box = { x: s.x, y: r.top, w: s.width, h: r.h }
        out.push({ run: s.run, box })
        open.push({ run: s.run, kind: r.kind, box })
      }
    }
  }
  return out
}

export interface TextUnit { index: number; text: string; d: string; box: Box; line: number; run: number }
type UnitMode = 'word' | 'letter' | 'line'
type UnitPart = Omit<TextUnit, 'd' | 'box'> & { paths: string[] }

/** Each UTF-16 offset of the displayed text maps to a logical unit, across run boundaries and soft wraps. */
function textUnitIndexes(shown: string, by: UnitMode): number[] {
  if (by === 'line') return []
  const pieces = by === 'letter' ? graphemes(shown) : shown.match(/\s+|\S+/gu) ?? []
  const indexes: number[] = []
  let index = 0
  for (const piece of pieces) {
    const id = /^\s+$/u.test(piece) ? -1 : index++
    for (let i = 0; i < piece.length; i++) indexes.push(id)
  }
  return indexes
}

/** The displayed characters associated with each glyph, in UTF-16 offsets. Shaping can reorder marks and combine
 * nonadjacent characters in one glyph, as in Arabic lam-alef with an intervening mark. */
function glyphCharacters(shaped: Shaped, shown: string): number[][] {
  const offsets = [0]
  const remaining = new Map<number, number[]>()
  const sourceCodes: number[] = []
  for (const c of shown) {
    const at = offsets[offsets.length - 1]
    const code = c.codePointAt(0)!
    sourceCodes.push(code)
    const uses = remaining.get(code)
    if (uses) uses.push(at)
    else remaining.set(code, [at])
    offsets.push(at + c.length)
  }
  const count = offsets.length - 1
  const rtl = shaped.direction === 'rtl'
  const logicalGlyphs = rtl ? shaped.glyphs.slice().reverse() : shaped.glyphs
  const codes: number[][] = logicalGlyphs.map(g => g.codePoints ?? [])
  const sizes = codes.map(c => c.length)
  const exact = sizes.every(size => size > 0) && sizes.reduce((a, b) => a + b, 0) === count
  if (exact) {
    // A font can reuse glyph metadata across characters, such as NBSP and space. Keep matches for codes
    // that agree in both counts, then assign unmatched positions in logical order.
    const outputCounts = new Map<number, number>()
    for (const points of codes) {
      for (const code of points) outputCounts.set(code, (outputCounts.get(code) ?? 0) + 1)
    }
    const unmatched = sourceCodes.flatMap((code, i) => outputCounts.get(code) === remaining.get(code)!.length ? [] : [offsets[i]])
    for (const [code, uses] of remaining) {
      if (outputCounts.get(code) === uses.length) uses.reverse()
      else remaining.delete(code)
    }
    const characters = codes.map(points => points.map(code => remaining.get(code)?.pop() ?? -1))
    let next = 0
    for (const chars of characters) {
      for (let i = 0; i < chars.length; i++) if (chars[i] < 0) chars[i] = unmatched[next++]
      chars.sort((a, b) => a - b)
    }
    return rtl ? characters.reverse() : characters
  }

  // Some fonts cannot account for every character. Give all shaped glyphs a position in that case.
  const characters: number[][] = []
  let from = 0
  for (let i = 0; i < sizes.length; i++) {
    const to = Math.floor((i + 1) * count / sizes.length)
    const first = Math.min(from, Math.max(0, count - 1))
    characters.push(offsets.slice(first, Math.max(first + 1, to)))
    from = to
  }
  return rtl ? characters.reverse() : characters
}

/** Glyph outlines and decoration shares for timed text effects, in the layer box's coordinates. */
export function textUnits(
  layer: TextLayer, fonts: FontSource, by: UnitMode, overrideText?: string, budget?: OutlineBudget
): TextUnit[] {
  const runs = textRuns(layer, overrideText)
  const onPath = !!onPathOf(layer)
  const typed = runs.map(r => onPath ? r.text.replace(/\n/g, ' ') : r.text)
  const shown = runs.map((r, i) => shownText(r, typed[i]))
  const allShown = shown.join('')
  const indexes = textUnitIndexes(allShown, by)
  const starts: number[] = []
  let start = 0
  for (const s of shown) {
    starts.push(start)
    start += s.length
  }
  const indexOf = (run: number, at: number, line: number) => by === 'line' ? line : indexes[starts[run] + at]
  const parts: UnitPart[] = []
  const add = (index: number, line: number, run: number): UnitPart => {
    const last = parts[parts.length - 1]
    if (last && last.index === index && last.line === line && last.run === run) return last
    const part = { index, line, run, text: '', paths: [] }
    parts.push(part)
    return part
  }

  if (onPath) {
    const ends: number[] = []
    let from = 0
    for (const g of graphemes(allShown)) {
      const to = from + g.length
      while (from < to) ends[from++] = to
    }
    const paths = runs.map(() => new Map<number, string[]>())
    placePathText(layer, fonts, overrideText, (run, shaped, display) => {
      const characters = glyphCharacters(shaped, display)
      const seen = budget ? costsFor(budget.costs, fonts.get(runs[run].font).font, true) : undefined
      return (g, i) => {
        const [from, ...others] = characters[i]
        const d = paths[run].get(from) ?? []
        writePathGlyph(d, g, g.x, g.y, budget, seen)
        paths[run].set(from, d)
        // The remaining characters of a drawn ligature belong to the revealed text too.
        for (const at of others) if (!paths[run].has(at)) paths[run].set(at, [])
      }
    })
    shown.forEach((display, run) => {
      let from = 0
      while (from < display.length) {
        const to = Math.min(display.length, ends[starts[run] + from] - starts[run])
        const index = indexOf(run, from, 0)
        const ink: string[] = []
        for (let i = from; i < to; i++) {
          const path = paths[run].get(i)
          if (path) ink.push(path.join(''))
        }
        if (index >= 0 && ink.length) {
          const part = add(index, 0, run)
          part.text += display.slice(from, to)
          part.paths.push(ink.join(''))
        }
        from = to
      }
    })
  } else {
    const b = boxOf(layer)
    const layout = layoutText(layer, fonts, overrideText)
    const typedAt = runs.map(() => 0)
    const shownAt = runs.map(() => 0)
    const winding = new Map<number, number>()
    const rules: { part: UnitPart; box: Box }[] = []
    let lastRun = 0
    layout.lines.forEach((line, li) => {
      if (by === 'line' && !line.spans.length) add(li, li, lastRun)
      const decorated = lineDecorations(line, fonts, runs)
      // A span's rule stays whole in line mode, including any gaps added by justification.
      const lineParts = new Map<number, UnitPart>()
      for (const span of line.spans) {
        const ri = span.run
        lastRun = ri
        const run = runs[ri]
        // Layout keeps text in source order and may trim spaces or drop line breaks between spans.
        const from = typed[ri].indexOf(span.text, typedAt[ri])
        const begin = shownAt[ri] + shownText(run, typed[ri].slice(typedAt[ri], from)).length
        const display = shownText(run, span.text)
        typedAt[ri] = from + span.text.length
        shownAt[ri] = begin + display.length
        const slots: (UnitPart | undefined)[] = []
        for (let i = 0; i < display.length; i++) {
          const index = indexOf(ri, begin + i, li)
          if (index < 0) continue
          const part = add(index, li, ri)
          part.text += display[i]
          slots[i] = part
          if (by === 'line') lineParts.set(ri, part)
        }
        const shaped = shape(fonts, run, span.text)
        const characters = glyphCharacters(shaped, display)
        const seen = budget ? costsFor(budget.costs, fonts.get(run.font).font, true) : undefined
        const intervals = new Map<UnitPart, { left: number; right: number }>()
        forEachGlyph(shaped, span.x - b.x, line.y - b.y, (glyph, place, i, x0, x1) => {
          const chars = characters[i]
          const out: string[] = []
          writeGlyph(out, glyph, shaped.k, place, budget, seen)
          const d = out.join('')
          if (d) {
            slots[chars[0]]?.paths.push(d)
            if (!winding.has(ri)) winding.set(ri, windingOf(d))
          }
          if (by === 'line' || !decorated.length) return
          // Share a ligature's advance evenly between its participating characters.
          const width = (x1 - x0) / chars.length
          for (let j = 0; j < chars.length; j++) {
            const part = slots[chars[j]]
            if (!part) continue
            const cell = shaped.direction === 'rtl' ? chars.length - j - 1 : j
            const a = x0 + width * cell
            const z = a + width
            const was = intervals.get(part)
            intervals.set(part, { left: Math.min(was?.left ?? a, a, z), right: Math.max(was?.right ?? z, a, z) })
          }
        })
        for (const { run, box } of decorated) {
          if (run !== ri) continue
          for (const [part, { left, right }] of intervals) {
            const x = Math.max(box.x, left + b.x)
            const w = Math.min(box.x + box.w, right + b.x) - x
            if (w > 0) rules.push({ part, box: { ...box, x, w } })
          }
        }
      }
      if (by === 'line') {
        for (const { run, box } of decorated) {
          const part = lineParts.get(run)
          if (part) rules.push({ part, box })
        }
      }
    })
    for (const { part, box } of rules) {
      const d = rectPath(box, -b.x, -b.y, winding.get(part.run) ?? 1)
      if (budget && (budget.left -= d.length + 1) < 0) throw new OutlinesTooLong('These outlines are too long to draw.')
      part.paths.push(d)
    }
  }

  return parts.map(({ paths, ...part }) => {
    const d = paths.join('')
    return { ...part, d, box: pathBounds(parsePath(d)) ?? { x: 0, y: 0, w: 0, h: 0 } }
  })
}

/** A text layer's glyph outlines as one path in the layer box's coordinates: the form `glyphs` stores. */
export function textOutlines(layer: TextLayer, fonts: FontSource): string {
  const b = boxOf(layer)
  return textPaths(layer, fonts, undefined, -b.x, -b.y).map(p => p.d).join('')
}

/** Whether text overflows: box text taller than its box, or text along a path longer than the path (R28). */
export const textOverflows = (layer: TextLayer, fonts: FontSource): boolean =>
  onPathOf(layer) ? pathPlacement(layer, fonts).overflow : layoutText(layer, fonts).overflow

/** What later tasks show about a text layer: a font that isn't available, and text that overflows (textOverflows). */
export function textReport(layer: TextLayer, fonts: FontSource): { missingFont: boolean; overflow: boolean } {
  return {
    missingFont: layer.runs.some(r => !!fonts.get(r.font).missing),
    overflow: textOverflows(layer, fonts)
  }
}
