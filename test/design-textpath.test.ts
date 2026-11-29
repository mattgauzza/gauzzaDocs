import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign, walk } from '../src/shared/design/model'
import { parsePath, pathMeasure } from '../src/shared/design/path'
import { designToSvg } from '../src/shared/design/render'
import { cleanSvg } from '../src/shared/design/svgClean'
import { pathGlyphs, pathPlacement, textReport, textWidth } from '../src/shared/design/text'
import { hitTest } from '../src/renderer/src/design/selection'
import type { Design, DesignFile, FontRef, Layer, TextLayer, TextRun } from '../src/shared/design/types'
import { describeOps } from '../src/shared/history/describe'
import { applyDesignOp } from '../src/shared/ops/design'
import type { AgentOp } from '../src/shared/types'

// Text along a path (Task 12h, R28).

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const LIB: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal' }
const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const run = (t: string, extra: Partial<TextRun> = {}): TextRun => ({ text: t, font: LIB, size: 20, ...extra })
const onPath = (id: string, t: string | TextRun[], d: string, extra: Partial<TextLayer> = {}): TextLayer => ({
  ...base, x: 0, y: 0, width: 200, height: 200, id, name: 'Text ' + id, type: 'text', mode: 'point', align: 'left', valign: 'top',
  runs: typeof t === 'string' ? [run(t)] : t, onPath: { d }, ...extra
})
function designOf(...layers: Layer[]): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers.push(...layers)
  return d
}
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)
const near = (a: number, b: number, tol: number, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not within ${tol} of ${b}`)

// ---------- pathMeasure ----------

test('pathMeasure: a line is as long as it is and points along x', () => {
  const m = pathMeasure('M0 0L100 0')!
  assert.equal(m.length, 100)
  assert.deepEqual(m.at(50), { x: 50, y: 0, angle: 0 })
  // s is clamped to the length
  assert.deepEqual(m.at(500), { x: 100, y: 0, angle: 0 })
  assert.deepEqual(m.at(-5), { x: 0, y: 0, angle: 0 })
})

test('pathMeasure: a half circle arc is pi r long and level at its top', () => {
  const m = pathMeasure('M0 50A50 50 0 1 1 100 50')!
  near(m.length, 157.08, 0.5, 'length')
  const mid = m.at(m.length / 2)
  near(mid.x, 50, 0.5, 'x')
  near(mid.y, 0, 0.5, 'y')
  near(mid.angle, 0, 0.5, 'angle')
})

test('pathMeasure: a lone move has no length, and only the first subpath counts', () => {
  assert.equal(pathMeasure('M5 5'), null)
  assert.equal(pathMeasure(''), null)
  assert.equal(pathMeasure('M0 0L10 0M0 0L0 500')!.length, 10)
  // a closed subpath goes back to its start
  assert.equal(pathMeasure('M0 0L10 0L10 10Z')!.length, 20 + Math.SQRT2 * 10)
})

// ---------- pathGlyphs ----------

test('pathGlyphs: left text starts at the path start, each glyph at its advance', async () => {
  const layer = onPath('a', 'Hello', 'M0 0L200 0')
  const fonts = await fontsOf(designOf(layer))
  const { glyphs, overflow } = pathGlyphs(layer, fonts)
  assert.equal(overflow, false)
  assert.equal(glyphs.length, 5)
  assert.deepEqual([glyphs[0].x, glyphs[0].y, glyphs[0].angle], [0, 0, 0])
  near(glyphs[4].x, textWidth(fonts, layer.runs[0], 'Hell'), 1e-6, 'o')
  assert.deepEqual(glyphs.map(g => g.index), [0, 1, 2, 3, 4])
  assert.deepEqual(glyphs.map(g => g.text).join(''), 'Hello')
})

test('pathGlyphs: center centers on the path, right ends at its end, offset moves left text along', async () => {
  const fonts = await fontsOf(designOf())
  const w = textWidth(fonts, run('Hello'), 'Hello')
  const center = pathGlyphs(onPath('c', 'Hello', 'M0 0L200 0', { align: 'center' }), fonts).glyphs
  near(center[0].x, (200 - w) / 2, 1e-6, 'center')
  const right = pathGlyphs(onPath('r', 'Hello', 'M0 0L200 0', { align: 'right' }), fonts).glyphs
  near(right[0].x, 200 - w, 1e-6, 'right')
  const moved = pathGlyphs(onPath('o', 'Hello', 'M0 0L200 0', { onPath: { d: 'M0 0L200 0', offset: 30 } }), fonts).glyphs
  near(moved[0].x, 30, 1e-6, 'offset')
  // justify reads as left
  assert.equal(pathGlyphs(onPath('j', 'Hello', 'M0 0L200 0', { align: 'justify' }), fonts).glyphs[0].x, 0)
})

test('pathGlyphs: a path going down turns every glyph 90 degrees', async () => {
  const layer = onPath('v', 'Hello', 'M0 0L0 200')
  const { glyphs } = pathGlyphs(layer, await fontsOf(designOf(layer)))
  assert.equal(glyphs.length, 5)
  for (const g of glyphs) near(g.angle, 90, 1e-9, 'angle')
  for (const g of glyphs) near(g.x, 0, 1e-9, 'x')
})

test('pathGlyphs: text longer than the path stops at its end and overflows', async () => {
  const layer = onPath('l', 'Hello world, again and again', 'M0 0L60 0')
  const fonts = await fontsOf(designOf(layer))
  const { glyphs, overflow } = pathGlyphs(layer, fonts)
  assert.equal(overflow, true)
  assert.ok(glyphs.length > 0 && glyphs.length < 28)
  assert.ok(glyphs.every(g => g.x <= 60), glyphs.map(g => g.x).join(' '))
  assert.equal(textReport(layer, fonts).overflow, true)
  assert.equal(textReport(onPath('s', 'Hi', 'M0 0L60 0'), fonts).overflow, false)
})

test('pathGlyphs: a line break draws as a space, and all caps places the shown letters at typed indexes', async () => {
  const fonts = await fontsOf(designOf())
  const two = pathGlyphs(onPath('n', 'a\nb', 'M0 0L200 0'), fonts).glyphs
  assert.equal(two.length, 3)
  assert.deepEqual(two.map(g => g.index), [0, 1, 2])
  const caps = pathGlyphs(onPath('k', [run('straße', { caps: true })], 'M0 0L300 0'), fonts).glyphs
  assert.equal(caps.map(g => g.text).join(''), 'STRASSE')
  assert.deepEqual(caps.map(g => g.index), [0, 1, 2, 3, 4, 4, 5])
})

test('pathGlyphs: indexes count across runs, in the layer box', async () => {
  const fonts = await fontsOf(designOf())
  const layer = onPath('m', [run('ab'), run('cd', { font: { ...LIB, weight: 700 } })], 'M0 0L200 0', { x: 50, y: 70 })
  const { glyphs } = pathGlyphs(layer, fonts)
  assert.deepEqual(glyphs.map(g => [g.run, g.index]), [[0, 0], [0, 1], [1, 2], [1, 3]])
  // box coordinates: the layer's own x and y are not added
  assert.equal(glyphs[0].x, 0)
  assert.equal(glyphs[0].y, 0)
})

// ---------- drawing ----------

const svgOf = (d: Design, fonts: FontSource, mode: 'raster' | 'export', outlines = false): string =>
  designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode, outlines })

test('render: raster draws placed outlines, export writes textPath pointing at a path in defs', async () => {
  const layer = onPath('t', 'Round we go', 'M0 100A100 100 0 0 1 200 100', { x: 100, y: 100 })
  const d = designOf(layer)
  const fonts = await fontsOf(d)
  const raster = svgOf(d, fonts, 'raster')
  assert.ok(!raster.includes('<text'), 'raster has no live text')
  assert.ok(raster.includes('<path'), 'raster draws outlines')
  const live = svgOf(d, fonts, 'export')
  assert.match(live, /<textPath /)
  const href = /xlink:href="#([^"]+)"/.exec(live)?.[1]
  assert.ok(href, 'textPath names a path')
  assert.match(live, new RegExp(`<path id="${href}"`))
  // the path is in defs, moved to the box
  assert.match(live, new RegExp(`<defs>.*<path id="${href}" d="M100 200`))
  const cleaned = cleanSvg(live).svg
  assert.match(cleaned, /<textPath /)
  const kept = /xlink:href="#([^"]+)"/.exec(cleaned)?.[1]
  assert.ok(kept && cleaned.includes(`id="${kept}"`), 'cleanSvg keeps the path the textPath points at')
  assert.ok(!svgOf(d, fonts, 'export', true).includes('<text'), 'outlines have no live text')
})

test('render: center and right anchor the textPath; no underline is drawn along a path', async () => {
  const fonts = await fontsOf(designOf())
  const center = svgOf(designOf(onPath('c', 'Hi', 'M0 0L200 0', { align: 'center' })), fonts, 'export')
  assert.match(center, /startOffset="50%"/)
  assert.match(center, /text-anchor="middle"/)
  const right = svgOf(designOf(onPath('r', 'Hi', 'M0 0L200 0', { align: 'right' })), fonts, 'export')
  assert.match(right, /startOffset="100%"/)
  assert.match(right, /text-anchor="end"/)
  const left = svgOf(designOf(onPath('l', 'Hi', 'M0 0L200 0', { onPath: { d: 'M0 0L200 0', offset: 12 } })), fonts, 'export')
  assert.match(left, /startOffset="12"/)
  // the same as the text without them (the artboard's background is a rect of its own)
  const under = designOf(onPath('u', [run('Hello', { underline: true, strike: true })], 'M0 0L200 0'))
  const plain = designOf(onPath('u', [run('Hello')], 'M0 0L200 0'))
  for (const mode of ['raster', 'export'] as const) assert.equal(svgOf(under, fonts, mode), svgOf(plain, fonts, mode), `${mode} draws no rule`)
})

test('render: a filter region covers glyphs standing up off the path', async () => {
  const layer = onPath('f', 'Hello', 'M0 0L200 0', { x: 100, y: 100, height: 0, shadow: { x: 0, y: 0, blur: 2, color: '#000000' } })
  const d = designOf(layer)
  const svg = svgOf(d, await fontsOf(d), 'raster')
  const y = Number(/<filter[^>]* y="([-\d.]+)"/.exec(svg)?.[1])
  // the glyphs rise about 15 px above the path at y 100
  assert.ok(y < 85, `filter top ${y}`)
})

// ---------- the textPath op and set ----------

async function fresh(): Promise<{ file: DesignFile; services: { fonts: FontSource } }> {
  const design = newDesign('instagram')
  return { file: { design, assets: {} }, services: { fonts: await fontsOf(design) } }
}
async function runOps(file: DesignFile, services: { fonts?: FontSource }, ...ops: AgentOp[]) {
  let f = file
  let last: Awaited<ReturnType<typeof applyDesignOp>> | null = null
  for (const op of ops) {
    last = await applyDesignOp(f, op, services)
    if (last.file) f = last.file
  }
  return { file: f, result: last!.result as any, summary: last!.summary }
}
const all = (f: DesignFile): Layer[] => {
  const out: Layer[] = []
  walk(f.design.artboards[0].layers, l => out.push(l))
  return out
}
const xsOf = (d: string): number[] => parsePath(d).flatMap(s => (s.c === 'A' ? [s.v[5]] : s.v.filter((_, i) => i % 2 === 0)))

test('pathGlyphs: with letter spacing, drawn graphemes and drawn glyphs agree near the end and the start', async () => {
  const fonts = await fontsOf(designOf())
  const spaced = (d: string, align: TextLayer['align']) => onPath('s', [run('HHHH', { letterSpacing: 12 })], d, { align })
  const W = textWidth(fonts, run('HHHH', { letterSpacing: 12 }), 'HHHH')
  // the probe: at 88 to 92 px the fourth H is drawn, so pathGlyphs has it too and nothing overflows
  for (let L = 88; L <= 92; L += 0.5) {
    const l = spaced(`M0 0L${L} 0`, 'left')
    const drawn = pathPlacement(l, fonts).glyphs.length
    const { glyphs, overflow } = pathGlyphs(l, fonts)
    assert.equal(drawn, 4, `L ${L}`)
    assert.equal(glyphs.length, drawn, `L ${L}`)
    assert.equal(overflow, false, `L ${L}`)
  }
  // all around both ends, left (the end) and right (the start: the line starts before the path)
  for (const align of ['left', 'right'] as const) {
    for (let L = W - 40; L <= W + 5; L += 0.25) {
      const l = spaced(`M0 0L${L} 0`, align)
      const drawn = pathPlacement(l, fonts).glyphs.length
      const { glyphs, overflow } = pathGlyphs(l, fonts)
      assert.equal(glyphs.length, drawn, `${align} L ${L}`)
      assert.equal(overflow, drawn < 4, `${align} L ${L}`)
    }
  }
})

test('textPath centers text on top of an ellipse and of a rect (Ruling 23)', async () => {
  const { file, services } = await fresh()
  for (const [type, w, h] of [['ellipse', 200, 200], ['rect', 300, 100]] as const) {
    const r = await runOps(
      file, services,
      { op: 'add', type, props: { name: 'S', x: 40, y: 60, width: w, height: h } },
      { op: 'textPath', layer: 'S', text: 'ABCDEFG' }
    )
    const t = all(r.file).find(l => l.id === r.result.id) as TextLayer
    assert.equal(t.align, 'center')
    const d = pathGlyphs(t, services.fonts).glyphs.find(g => g.text === 'D')!
    const half = textWidth(services.fonts, t.runs[0], 'D') / 2
    // the middle glyph's center is the middle of the shape's top, in the box
    near(d.x + half, w / 2, 1, `${type} x`)
    near(d.y, 0, 1, `${type} y`)
    near(d.angle, 0, 1, `${type} angle`)
  }
})

test('text on a flat path is caught on its glyphs, given the fonts', async () => {
  const layer = onPath('h', 'Hello', 'M0 0L200 0', { x: 100, y: 300, height: 0 })
  const d = designOf(layer)
  const fonts = await fontsOf(d)
  const board = d.artboards[0]
  // 8 px above the path, on the glyphs
  assert.equal(hitTest(board, [120, 292], { fonts })?.id, 'h')
  assert.equal(hitTest(board, [120, 292]), null)
  assert.equal(hitTest(board, [120, 250], { fonts }), null)
})

test('textPath puts text along an ellipse in its place and deletes the ellipse, unless kept', async () => {
  const { file, services } = await fresh()
  const r = await runOps(
    file, services,
    { op: 'add', type: 'ellipse', props: { name: 'Circle', x: 100, y: 100, width: 200, height: 200, rotation: 15 } },
    { op: 'textPath', layer: 'Circle' }
  )
  const t = all(r.file).find(l => l.id === r.result.id) as TextLayer
  assert.equal(t.type, 'text')
  assert.deepEqual([t.x, t.y, t.width, t.height, t.rotation], [100, 100, 200, 200, 15])
  assert.equal(t.mode, 'point')
  // from the middle of its bottom, clockwise, so the path's middle is the middle of its top (Ruling 23)
  assert.match(t.onPath!.d, /^M100 200/)
  assert.equal(t.align, 'center')
  assert.equal(t.runs[0].text, 'Text along a path')
  assert.equal(t.runs[0].size, 24)
  assert.ok(!all(r.file).some(l => l.name === 'Circle'), 'the ellipse is gone')
  assert.equal(r.summary, 'put text along Circle')
  const kept = await runOps(
    file, services,
    { op: 'add', type: 'ellipse', props: { name: 'Circle', x: 100, y: 100, width: 200, height: 200 } },
    { op: 'textPath', layer: 'Circle', text: 'Round we go', keep: true }
  )
  const layers = kept.file.design.artboards[0].layers
  assert.deepEqual(layers.map(l => l.type), ['ellipse', 'text'], 'the text goes above the shape it came from')
  assert.equal((layers[1] as TextLayer).runs[0].text, 'Round we go')
})

test('textPath refuses what has no outline, and has a history phrase', async () => {
  const { file, services } = await fresh()
  await assert.rejects(
    runOps(
      file, services,
      { op: 'add', type: 'rect', props: { name: 'A' } },
      { op: 'group', layers: ['A'], name: 'G' },
      { op: 'textPath', layer: 'G' }
    ),
    /Text goes along a rectangle, an ellipse or a path\./
  )
  assert.equal(describeOps(['textPath'], 'design'), 'Put text on a path')
})

test('set on path text: box mode is refused, a resize scales the path, and none takes it off', async () => {
  const { file, services } = await fresh()
  const r = await runOps(
    file, services,
    { op: 'add', type: 'path', props: { name: 'Wave', x: 0, y: 0, d: 'M0 0L200 0L200 100' } },
    { op: 'textPath', layer: 'Wave', text: 'Hello' }
  )
  const id = r.result.id
  await assert.rejects(runOps(r.file, services, { op: 'set', layer: id, props: { mode: 'box' } }), /Text along a path is point text, so it can't be box text\./)
  const wide = await runOps(r.file, services, { op: 'set', layer: id, props: { width: 400 } })
  const w = all(wide.file).find(l => l.id === id) as TextLayer
  assert.deepEqual(xsOf(w.onPath!.d), xsOf('M0 0L200 0L200 100').map(x => x * 2))
  // the box stays the path's when the text changes
  const typed = await runOps(r.file, services, { op: 'set', layer: id, props: { text: 'Hello there' } })
  const tl = all(typed.file).find(l => l.id === id) as TextLayer
  assert.deepEqual([tl.width, tl.height], [200, 100])
  const off = await runOps(r.file, services, { op: 'set', layer: id, props: { onPath: 'none' } })
  const o = all(off.file).find(l => l.id === id) as TextLayer
  assert.equal(o.onPath, undefined)
  assert.equal(o.mode, 'point')
  const fonts = services.fonts
  assert.equal(o.width, Math.round(textWidth(fonts, o.runs[0], 'Hello') * 100) / 100)
  assert.ok(Math.abs(o.height - 24 * 1.2) < 0.01)
})

test('set onPath puts text on a path sized to it, and refuses data that is not a path', async () => {
  const { file, services } = await fresh()
  const r = await runOps(
    file, services,
    { op: 'add', type: 'text', props: { name: 'T', text: 'Hi', width: 300 } },
    { op: 'set', layer: 'T', props: { onPath: { d: 'M10 10L210 60', offset: 5 } } }
  )
  const t = all(r.file)[0] as TextLayer
  assert.equal(t.mode, 'point')
  assert.deepEqual(t.onPath, { d: 'M10 10L210 60', offset: 5 })
  assert.deepEqual([t.width, t.height], [210, 60])
  await assert.rejects(runOps(r.file, services, { op: 'set', layer: 'T', props: { onPath: { d: 'oops' } } }), /onPath d must be SVG path data/)
  const moved = await runOps(r.file, services, { op: 'set', layer: 'T', props: { onPath: { offset: 9 } } })
  assert.equal(moved.summary, "changed the text's path on T")
  await assert.rejects(runOps(r.file, services, { op: 'set', layer: 'T', props: { onPath: { d: 'M0 0L1 1', offset: 'far' } } }), /onPath offset must be a number/)
  // a read flags it
  const read = (await applyDesignOp(r.file, { op: 'read', format: 'text' }, services)).result as { content: string }
  assert.match(read.content, /along a path/)
})
