import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { applyDesignOp } from '../src/shared/ops/design'
import { layoutText } from '../src/shared/design/text'
import type { Design, FontRef, TextLayer, TextRun } from '../src/shared/design/types'
import { caretAt, caretMove, caretStops, rangeState, sameRuns, spliceRuns, stopFor, styleAt, styleRange } from '../src/renderer/src/design/textEdit'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const LIB: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal' }
const BOLD: FontRef = { family: 'Liberation Sans', weight: 700, style: 'normal' }
const FOX = 'The quick brown fox jumps over the lazy dog'

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const text = (id: string, runs: TextRun[] | string, extra: Partial<TextLayer> = {}): TextLayer => ({
  ...base, x: 0, y: 0, width: 300, height: 400, id, name: 'Text ' + id, type: 'text', mode: 'box', align: 'left', valign: 'top',
  runs: typeof runs === 'string' ? [{ text: runs, font: LIB, size: 32 }] : runs, ...extra
})
const fontsOf = (...layers: TextLayer[]): Promise<FontSource> => {
  const d: Design = newDesign('instagram')
  d.artboards[0].layers.push(...layers)
  return fontsFor(d, {}, async () => liberation, liberation)
}

test('point text has a stop before each character and one at the end, on one line', async () => {
  const layer = text('p', 'Hello world', { mode: 'point', width: 10 })
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  assert.equal(stops.length, 12)
  assert.deepEqual(stops.map(s => s.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  assert.ok(stops.every(s => s.line === 0))
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i].x > stops[i - 1].x, `stop ${i} rises`)
  assert.equal(stops[0].x, 0)
  assert.equal(stops.at(-1)!.x, layoutText(layer, fonts).lines[0].width)
  // the line's top and its height: 1.2 times the size
  assert.equal(stops[0].y, 0)
  assert.ok(Math.abs(stops[0].height - 32 * 1.2) < 1e-9)
})

test('box text that wraps puts the first character of line 2 at its start', async () => {
  const layer = text('b', FOX)
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  const j = stops.find(s => s.index === FOX.indexOf('jumps') && s.line === 1)
  assert.ok(j, 'a stop before "jumps" on line 2')
  assert.equal(j.x, 0)
  assert.ok(Math.abs(j.y - 38.4) < 1e-9)
  // the caret at that index shows on line 2, not after the space ending line 1
  assert.equal(stopFor(stops, j.index).line, 1)
  // every index of the text has a stop, the space a line ends on included
  for (let i = 0; i <= FOX.length; i++) assert.ok(stops.some(s => s.index === i), `index ${i} has a stop`)
})

test('caret stops sit where the renderer puts the next glyph, in the layer box', async () => {
  const layer = text('o', 'Hello', { mode: 'point', x: 40, y: 70, align: 'left' })
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  // in the box: the layer's own x and y are not added
  assert.equal(stops[0].x, 0)
  assert.equal(stops[0].y, 0)
  const line = layoutText(layer, fonts).lines[0]
  assert.equal(stops.at(-1)!.x, line.width)
})

test('caretAt picks the nearest line, then the nearest stop on it', async () => {
  const layer = text('h', 'Hello world', { mode: 'point', width: 10 })
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  const o = (stops[4].x + stops[5].x) / 2
  assert.equal(caretAt(stops, [o + 0.5, 10]), 5)
  assert.equal(caretAt(stops, [o - 0.5, 10]), 4)
  // far above or right of the text
  assert.equal(caretAt(stops, [-50, -100]), 0)
  assert.equal(caretAt(stops, [9999, 10]), 11)
})

test('caretMove goes to the same x on the next or previous visual line', async () => {
  const layer = text('m', FOX)
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  const from = stopFor(stops, 2)
  const down = caretMove(stops, 2, 'down')
  const at = stopFor(stops, down)
  assert.equal(at.line, 1)
  const line2 = stops.filter(s => s.line === 1)
  const nearest = line2.reduce((a, s) => (Math.abs(s.x - from.x) < Math.abs(a.x - from.x) ? s : a))
  assert.equal(down, nearest.index)
  assert.equal(down, 22)
  // back up: the nearest stop to where it landed, or to the x it set out from when that's kept
  assert.equal(caretMove(stops, down, 'up'), 1)
  assert.equal(caretMove(stops, down, 'up', { line: 1, x: from.x }), 2)
  // past the first or last line: the start or the end
  assert.equal(caretMove(stops, 2, 'up'), 0)
  assert.equal(caretMove(stops, FOX.length - 1, 'down'), FOX.length)
})

test('spliceRuns styles inserted text like the character before it', () => {
  const runs: TextRun[] = [{ text: 'Hello ', font: LIB, size: 32 }, { text: 'world', font: BOLD, size: 32 }]
  const a = spliceRuns(runs, 6, 6, 'big ')
  assert.deepEqual(a.map(r => [r.text, r.font.weight]), [['Hello big ', 400], ['world', 700]])
  const b = spliceRuns(runs, 7, 7, 'big ')
  assert.deepEqual(b.map(r => [r.text, r.font.weight]), [['Hello ', 400], ['wbig orld', 700]])
  const c = spliceRuns(runs, 0, 11, '')
  assert.deepEqual(c, [{ text: '', font: LIB, size: 32 }])
  // at 0 it's the first run's style; a run left empty goes
  assert.deepEqual(spliceRuns(runs, 0, 6, 'X').map(r => [r.text, r.font.weight]), [['X', 400], ['world', 700]])
  assert.deepEqual(spliceRuns(runs, 3, 11, '').map(r => [r.text, r.font.weight]), [['Hel', 400]])
  // other fields a run holds stay, and the runs given aren't changed
  const colored: TextRun[] = [{ text: 'ab', font: LIB, size: 10, color: { type: 'color', color: '#ff0000' }, letterSpacing: 2 }]
  assert.deepEqual(spliceRuns(colored, 1, 1, 'X'), [{ ...colored[0], text: 'aXb' }])
  assert.equal(colored[0].text, 'ab')
})

test('a bold word in wrapped box text: stops start each span where it is drawn, and an edit keeps the word bold', async () => {
  const layer = text('w', [
    { text: 'The quick ', font: LIB, size: 32 }, { text: 'brown', font: BOLD, size: 32 }, { text: ' fox jumps over the lazy dog', font: LIB, size: 32 }
  ], { x: 20, y: 30 })
  const d: Design = newDesign('instagram')
  d.artboards[0].layers.push(layer)
  const fonts = await fontsFor(d, {}, async () => liberation, liberation)
  const stops = caretStops(layer, fonts)
  const layout = layoutText(layer, fonts)
  assert.ok(layout.lines.length > 1)
  const plain = layer.runs.map(r => r.text).join('')
  let pos = 0
  layout.lines.forEach((l, i) => {
    for (const s of l.spans) {
      const index = plain.indexOf(s.text, pos)
      pos = index + s.text.length
      const at = stopFor(stops, index, i)
      assert.equal(at.line, i)
      assert.ok(Math.abs(at.x - (s.x - 20)) < 1e-9, `span "${s.text}" starts at ${s.x - 20}, its stop at ${at.x}`)
      assert.ok(Math.abs(at.y - (l.top - 30)) < 1e-9)
    }
  })
  // "row" typed over "rown" in "brown", as the canvas does it: one set of the runs
  const at = plain.indexOf('brown') + 1
  const runs = spliceRuns(layer.runs, at, at + 4, 'row')
  const r = await applyDesignOp({ design: d, assets: {} }, { op: 'set', layer: 'w', props: { runs } }, { fonts })
  const after = r.file!.design.artboards[0].layers[0] as TextLayer
  assert.deepEqual(after.runs.map(x => [x.text, x.font.weight]), [['The quick ', 400], ['brow', 700], [' fox jumps over the lazy dog', 400]])
})

test('all caps keeps one stop per typed grapheme while measuring the shown text (ss still gives one)', async () => {
  const layer = text('c', [{ text: 'straße', font: LIB, size: 40, caps: true }], { mode: 'point' })
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  assert.equal(stops.length, 7)
  assert.deepEqual(stops.map(s => s.index), [0, 1, 2, 3, 4, 5, 6])
  assert.equal(stops.at(-1)!.x, layoutText(layer, fonts).lines[0].width)
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i].x > stops[i - 1].x)
  // the stop after the sharp s is two letters wide
  assert.ok(stops[5].x - stops[4].x > stops[4].x - stops[3].x)
  assert.equal(layer.runs[0].text, 'straße')
})

test('spliceRuns keeps underline, strike and caps on text typed into a run', () => {
  const runs: TextRun[] = [{ text: 'ab', font: LIB, size: 32, underline: true, strike: true, caps: true }]
  const out = spliceRuns(runs, 1, 1, 'xy')
  assert.equal(out.length, 1)
  assert.deepEqual(out[0], { text: 'axyb', font: LIB, size: 32, underline: true, strike: true, caps: true })
})

test('all caps in wrapped box text wraps by the shown width, and caret stops cross the wrap', async () => {
  const typed = 'the quick brown straße fox jumps over'
  const layer = text('w', [{ text: typed, font: LIB, size: 20, caps: true }], { width: 150, height: 300 })
  const upper = text('u', [{ text: 'THE QUICK BROWN STRASSE FOX JUMPS OVER', font: LIB, size: 20 }], { width: 150, height: 300 })
  const fonts = await fontsOf(layer, upper)
  const lay = layoutText(layer, fonts)
  assert.ok(lay.lines.length > 1)
  assert.deepEqual(lay.lines.map(l => l.width), layoutText(upper, fonts).lines.map(l => l.width))
  const stops = caretStops(layer, fonts)
  // every typed index has a stop, and each line's first stop is at the box's left edge
  for (let i = 0; i <= typed.length; i++) assert.ok(stops.some(s => s.index === i), `index ${i} has a stop`)
  for (let line = 1; line < lay.lines.length; line++) assert.equal(stops.find(s => s.line === line)!.x, 0)
  // the first stop of line 2 is the first typed letter on it, and the caret there shows on line 2
  const first = stops.find(s => s.line === 1)!
  assert.equal(typed[first.index - 1], ' ')
  assert.equal(stopFor(stops, first.index).line, 1)
  // each line's last stop is as far right as the line is wide
  for (let line = 0; line < lay.lines.length; line++) {
    const on = stops.filter(s => s.line === line)
    assert.ok(Math.abs(on.at(-1)!.x - lay.lines[line].width) < 1e-6 || line < lay.lines.length - 1, `line ${line} end`)
  }
})

// ---------- text along a path (Task 12h, R28) ----------

test('text along a path: a stop before each letter and at the end, on the path and turned with it', async () => {
  const layer = text('p', [{ text: 'Hi', font: LIB, size: 20 }], { mode: 'point', width: 0, height: 100, onPath: { d: 'M0 0L0 100' } })
  const fonts = await fontsOf(layer)
  const stops = caretStops(layer, fonts)
  assert.equal(stops.length, 3)
  assert.deepEqual(stops.map(s => s.index), [0, 1, 2])
  for (const s of stops) {
    assert.ok(Math.abs(s.x) < 1e-9, `x ${s.x}`)
    assert.equal(s.angle, 90)
  }
  assert.ok(stops[0].y < stops[1].y && stops[1].y < stops[2].y, stops.map(s => s.y).join(' '))
  // a point beside the i picks the nearer stop
  const mid = (stops[1].y + stops[2].y) / 2
  assert.equal(caretAt(stops, [12, mid - 1]), 1)
  assert.equal(caretAt(stops, [12, mid + 1]), 2)
  // up and down go to the start and the end
  assert.equal(caretMove(stops, 1, 'up'), 0)
  assert.equal(caretMove(stops, 1, 'down'), 2)
})

// ---------- part of a text styled from the canvas (Ruling 24) ----------
const RED = { type: 'color' as const, color: '#ff0000' }
const PACKED: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal', postscript: 'LiberationSans', asset: 'assets/a.ttf' }
const PACKED_BOLD: FontRef = { family: 'Liberation Sans', weight: 700, style: 'normal', postscript: 'LiberationSans-Bold', asset: 'assets/b.ttf' }
const show = (runs: TextRun[]) => runs.map(r => [r.text, !!r.underline])

test('styleRange underlines one word in the middle of a run, and only that word', () => {
  const runs: TextRun[] = [{ text: 'Make this word stand out', font: LIB, size: 32, letterSpacing: 2, color: RED }]
  const out = styleRange(runs, 10, 14, { underline: true })
  assert.deepEqual(show(out), [['Make this ', false], ['word', true], [' stand out', false]])
  // every other field each piece holds is kept, and the runs given aren't changed
  for (const r of out) assert.deepEqual({ ...r, text: '', underline: undefined }, { ...runs[0], text: '', underline: undefined })
  assert.equal(runs[0].underline, undefined)
  assert.equal(runs[0].text, 'Make this word stand out')
})

test('styleRange across two runs splits both, and taking the style off merges the neighbours back', () => {
  const runs: TextRun[] = [{ text: 'Hello ', font: LIB, size: 32 }, { text: 'world', font: BOLD, size: 32 }]
  const out = styleRange(runs, 3, 8, { strike: true })
  assert.deepEqual(out.map(r => [r.text, r.font.weight, !!r.strike]), [['Hel', 400, false], ['lo ', 400, true], ['wo', 700, true], ['rld', 700, false]])
  const back = styleRange(out, 3, 8, { strike: false })
  assert.deepEqual(back, runs, 'identical neighbours merge, and an unset style leaves no key')
})

test('styleRange on the whole text, an empty range and a style already there', () => {
  const runs: TextRun[] = [{ text: 'Hello ', font: LIB, size: 32 }, { text: 'world', font: BOLD, size: 32 }]
  assert.deepEqual(styleRange(runs, 0, 11, { caps: true }), runs.map(r => ({ ...r, caps: true })))
  assert.equal(styleRange(runs, 4, 4, { caps: true }), runs, 'an empty range does nothing')
  assert.equal(styleRange(runs, 8, 3, { caps: true }), runs, 'nor does a backward one')
  const under = styleRange(runs, 0, 11, { underline: true })
  assert.deepEqual(styleRange(under, 2, 5, { underline: true }), under, 'nothing to change gives the same runs')
  // past the end is cut to the text
  assert.deepEqual(show(styleRange(runs, 6, 99, { underline: true })), [['Hello ', false], ['world', true]])
  // runs an agent split that already match, away from the range, aren't merged
  const split: TextRun[] = [{ text: 'ab', font: LIB, size: 32 }, { text: 'cd', font: LIB, size: 32 }, { text: 'ef', font: LIB, size: 32 }]
  assert.deepEqual(styleRange(split, 4, 6, { caps: true }).map(r => r.text), ['ab', 'cd', 'ef'])
  // a styled piece merges with one neighbour on each side, not a chain of matching runs past it
  const capped: TextRun[] = [{ text: 'ab', font: LIB, size: 32, caps: true }, { text: 'cd', font: LIB, size: 32, caps: true }, { text: 'xy', font: LIB, size: 32 }, { text: 'ef', font: LIB, size: 32, caps: true }, { text: 'gh', font: LIB, size: 32, caps: true }]
  assert.deepEqual(styleRange(capped, 4, 6, { caps: true }).map(r => r.text), ['ab', 'cdxyef', 'gh'])
})

test('sameRuns compares runs whatever order their keys are in', () => {
  const a: TextRun[] = [{ text: 'a', font: { family: 'X', weight: 400, style: 'normal', postscript: 'P', asset: 'q' }, size: 2, color: RED }]
  const b: TextRun[] = [{ color: RED, size: 2, font: { asset: 'q', postscript: 'P', style: 'normal', weight: 400, family: 'X' }, text: 'a' }]
  assert.equal(sameRuns(a, b), true)
  assert.equal(sameRuns(a, [{ ...b[0], text: 'b' }]), false)
  assert.equal(sameRuns(a, [...a, ...a]), false)
})

test('styleRange sets color, and weight and italic through the face matching the panel uses', () => {
  const runs: TextRun[] = [{ text: 'one two', font: PACKED, size: 20 }, { text: ' three', font: PACKED_BOLD, size: 20 }]
  const colored = styleRange(runs, 0, 3, { color: RED })
  assert.deepEqual(colored[0], { text: 'one', font: PACKED, size: 20, color: RED })
  assert.deepEqual(styleRange(colored, 0, 3, { color: null })[0], { text: 'one two', font: PACKED, size: 20 })
  // bold: the packed bold face this text already has is taken, so the new run joins its neighbour
  const bold = styleRange(runs, 4, 7, { weight: 700 })
  assert.deepEqual(bold.map(r => r.text), ['one ', 'two three'])
  assert.deepEqual(bold[1].font, PACKED_BOLD)
  // italic has no packed face: the run lets go of its asset and postscript name (the op packs one, as keepFonts does)
  const it = styleRange(runs, 0, 3, { italic: true })
  assert.deepEqual(it[0].font, { family: 'Liberation Sans', weight: 400, style: 'italic' })
  // and back to the face it had, merged into its neighbour again
  assert.deepEqual(styleRange(it, 0, 3, { italic: false }), runs)
})

test('rangeState says on, off or mixed for each style over a range', () => {
  const runs: TextRun[] = [
    { text: 'Hello ', font: LIB, size: 32, underline: true },
    { text: 'world', font: BOLD, size: 32, underline: true, color: RED }
  ]
  const all = rangeState(runs, 0, 11)
  assert.equal(all.underline, 'on')
  assert.equal(all.strike, 'off')
  assert.equal(all.bold, 'mixed')
  assert.equal(all.weight, null)
  assert.equal(all.color, undefined, 'colors differ: mixed')
  const word = rangeState(runs, 7, 9)
  assert.equal(word.bold, 'on')
  assert.equal(word.weight, 700)
  assert.deepEqual(word.color, RED)
  assert.equal(word.italic, 'off')
  // only the characters between the ends count
  assert.equal(rangeState(runs, 6, 11).bold, 'on')
  assert.equal(rangeState(runs, 5, 7).bold, 'mixed')
  assert.equal(rangeState(runs, 0, 6).color, null, 'no color of its own: the layer fill')
})

test('styleAt is the style typed text takes at an index (the character before it)', () => {
  const runs: TextRun[] = [{ text: 'Hello ', font: LIB, size: 32 }, { text: 'world', font: BOLD, size: 32 }]
  assert.equal(styleAt(runs, 0).font.weight, 400)
  assert.equal(styleAt(runs, 6).font.weight, 400)
  assert.equal(styleAt(runs, 7).font.weight, 700)
  assert.equal(styleAt(runs, 11).font.weight, 700)
})
