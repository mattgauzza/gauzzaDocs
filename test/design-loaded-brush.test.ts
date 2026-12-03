import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

// The brush list reads the brush library: a throwaway home, set before the modules load.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-loaded-brush-home-'))
process.env.GAUZZADOCS_HOME = home
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const { BUILTIN_BRUSHES, checkBrush } = await import('../src/shared/design/brushes')
const { MAX_MARK_POINTS, bristleMarks } = await import('../src/shared/design/bristleMarks')
const { alongCenterline, alongLength, alongPieces } = await import('../src/shared/design/along')
const { newDesign } = await import('../src/shared/design/model')
const { designToParts, designToSvg } = await import('../src/shared/design/render')
const { validateDesign } = await import('../src/shared/design/validate')
const { applyDesignOp } = await import('../src/shared/ops/design')
const { fontsFor } = await import('../src/shared/design/fonts')
const { designPdfHtml, pdfPlan } = await import('../src/shared/design/pdf')
type BrushDef = import('../src/shared/design/types').BrushDef
type Design = import('../src/shared/design/types').Design
type Layer = import('../src/shared/design/types').Layer
type RenderOptions = import('../src/shared/design/render').RenderOptions

const fonts = {} as RenderOptions['fonts']
const B = { rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal' as const }
const WAVE = 'M0 0C60 -40 120 40 180 0S250 -20 270 0'
const builtin = (id: string): BrushDef => BUILTIN_BRUSHES.find(b => b.id === id)!
const LOAD = { ridges: 0.4, grooves: 0.3 }
/** The built-in ribbon (an art brush) under its own id, loaded. */
const loadedArt: BrushDef = { ...builtin('ribbon'), id: 'wet', name: 'Wet ribbon', load: LOAD }
const color = (c: string) => ({ type: 'color' as const, color: c })

const pathLayer = (id: string, d: string, extra: Record<string, unknown> = {}): Layer & { type: 'path' } =>
  ({ ...B, type: 'path', id, name: id, d, x: 20, y: 200, width: 270, height: 40, fill: null, stroke: color('#112233'), strokeWidth: 24, brush: 'wet', ...extra }) as Layer & { type: 'path' }
function designOf(ls: Layer[], brushes: BrushDef[] = [loadedArt]): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers = ls
  d.brushes = brushes
  return d
}
const svgOf = (d: Design, mode: RenderOptions['mode'] = 'export'): string => designToSvg(d, d.artboards[0].id, { mode, assets: {}, fonts })
const MARK = 'fill="none" stroke="([^"]+)"(?: stroke-opacity="([\\d.]+)")? stroke-width="[\\d.]+" stroke-linecap="round" stroke-linejoin="round"'
/** Every marks element: its paint, opacity and path data. */
const marksOf = (svg: string) =>
  [...svg.matchAll(new RegExp(`<path d="([^"]+)"[^>]*?${MARK}`, 'g'))].map(m => ({ d: m[1], stroke: m[2], opacity: m[3] }))
const overlays = (svg: string) => marksOf(svg).filter(m => m.stroke === '#ffffff' || m.stroke === '#000000')

test('a loaded art brush draws body, ridges and grooves on one layer', () => {
  const d = designOf([pathLayer('a', WAVE)])
  const svg = svgOf(d)
  // one group in the stroke's color holds it all
  const groups = [...svg.matchAll(/<g color="#112233">(.*?)<\/g><\/g>/g)]
  assert.equal(groups.length, 1, svg)
  const inside = groups[0][1]
  // the body: the brush outline in currentColor, then the marks in one group clipped to it
  assert.match(inside, /^<path d="[^"]+" transform="translate\(20 200\)" id="lb-a-1" fill="currentColor" fill-rule="nonzero"\/><g clip-path="url\(#lc-a-1\)">/)
  const marks = marksOf(inside)
  assert.deepEqual(marks.map(m => [m.stroke, m.opacity]), [['currentColor', undefined], ['#ffffff', '0.24'], ['#000000', '0.18']])
  // ridges are drawn twice, the same marks; grooves are other marks
  assert.equal(marks[0].d, marks[1].d)
  assert.notEqual(marks[0].d, marks[2].d)
  // the clip is the body outline itself, not a copy of it
  assert.ok(svg.includes('<clipPath id="lc-a-1"><use xlink:href="#lb-a-1"/></clipPath>'), 'the clip is the body outline')
  assert.equal(svg.split('<path d="M').length - 1, 1 + marks.length)
  // drawn as one layer: one part
  const parts = designToParts(d, d.artboards[0].id, { mode: 'raster', assets: {}, fonts })
  assert.equal(parts.layers.length, 1)
  assert.match(parts.layers[0].html, /<g color="#112233">/)
  // the same marks in the raster drawing
  assert.deepEqual(marksOf(svgOf(d, 'raster')).map(m => m.d), marks.map(m => m.d))
  // half the marks are ridges, half grooves
  const ink = bristleMarks(WAVE, loadedArt, 24, undefined, 'k', { core: false, tones: true })!
  const count = (tone: string) => ink.marks.filter(m => m.tone === tone).reduce((n, m) => n + m.d.split('M').length - 1, 0)
  assert.equal(ink.core, undefined)
  assert.ok(count('ridge') > 0 && count('groove') > 0)
  assert.ok(Math.abs(count('ridge') - count('groove')) <= Math.max(count('ridge'), count('groove')) * 0.6)
  // the tones don't move the marks: together they're the marks a bristle-curve draws without load
  const plain = bristleMarks(WAVE, loadedArt, 24, undefined, 'k', { core: false })!
  const lines = (m: { d: string }[]) => m.map(x => x.d).join('').split('M').filter(Boolean).sort()
  assert.deepEqual(lines(ink.marks), lines(plain.marks))
})

test('changing the stroke color recolors body, ridges and grooves', () => {
  const a = svgOf(designOf([pathLayer('a', WAVE)]))
  const b = svgOf(designOf([pathLayer('a', WAVE, { stroke: color('#aabbcc') })]))
  assert.notEqual(a, b)
  assert.equal(a.replace('color="#112233"', 'color="#aabbcc"'), b)
  // a see-through color fades the whole group once
  const c = svgOf(designOf([pathLayer('a', WAVE, { stroke: color('#aabbcc80') })]))
  assert.equal(a.replace('color="#112233"', 'color="#aabbcc" opacity="0.502"'), c)
})

test('a loaded brush with an along stroke tones each piece from its own color', () => {
  const stops = [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }]
  const l = pathLayer('a', WAVE, { stroke: { type: 'along', stops } })
  const svg = svgOf(designOf([l]))
  const ink = /<g id="ai-a-1">(.*?)<\/g>/.exec(svg)?.[1] ?? ''
  assert.match(ink, /fill="currentColor" fill-rule="nonzero"/)
  assert.deepEqual(marksOf(ink).map(m => [m.stroke, m.opacity]), [['currentColor', undefined], ['#ffffff', '0.24'], ['#000000', '0.18']])
  const pieces = alongPieces(stops, alongLength(alongCenterline(l)!))
  assert.ok(pieces.length > 1)
  const uses = [...svg.matchAll(/<use xlink:href="#ai-a-1" color="(#[0-9a-f]{6})"/g)].map(m => m[1])
  assert.deepEqual(uses, pieces.map(p => p.color))
  // nothing outside the ink paints a color of its own
  assert.doesNotMatch(svg.replace(/<g id="ai-a-1">.*?<\/g>/, ''), /stroke="#ffffff"|stroke="#000000"/)
  // a loaded bristle-curve too: its core and every mark in the ink, then the ridges and grooves
  const curve: BrushDef = { ...builtin('bristle-curve'), id: 'wet', load: LOAD }
  const cs = svgOf(designOf([l], [curve]))
  const cink = /<g id="ai-a-1">(.*?)<\/g>/.exec(cs)?.[1] ?? ''
  assert.match(cink, /fill="currentColor" fill-rule="nonzero"/)
  assert.deepEqual(marksOf(cink).map(m => [m.stroke, m.opacity]), [['currentColor', undefined], ['currentColor', undefined], ['#ffffff', '0.24'], ['#000000', '0.18']])
  // its marks stay inside its width on their own: no clip
  assert.doesNotMatch(cs, /lc-a-/)
})

test('a loaded bristle-curve draws its whole brush, with ridges and grooves among its own marks', () => {
  const curve = builtin('bristle-curve')
  const wet: BrushDef = { ...curve, id: 'wet', load: LOAD }
  const plainMarks = marksOf(svgOf(designOf([pathLayer('a', WAVE)], [{ ...curve, id: 'wet' }])))
  const marks = marksOf(svgOf(designOf([pathLayer('a', WAVE)], [wet])))
  assert.equal(plainMarks.length, 1)
  const split = (d: string) => d.split('M').filter(Boolean).sort()
  // the body is every mark the plain brush draws
  assert.deepEqual(split(marks[0].d), split(plainMarks[0].d))
  // ridges and grooves are those marks, split in two
  assert.deepEqual([...split(marks[2].d), ...split(marks[3].d)].sort(), split(plainMarks[0].d))
  assert.equal(marks[1].d, marks[2].d)
})

test('ridges 0 and grooves 0 draw the plain brush', () => {
  const { load: _, ...plain } = loadedArt
  const layers = [pathLayer('a', WAVE), pathLayer('b', WAVE, { stroke: { type: 'along', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }] } })]
  const expected = svgOf(designOf(layers, [plain]))
  const zero = svgOf(designOf(layers, [{ ...loadedArt, load: { ridges: 0, grooves: 0 } }]))
  assert.equal(zero, expected)
  assert.equal(overlays(zero).length, 0)
  for (const kind of ['bristle-curve', 'taper', 'calligraphy', 'dry-brush']) {
    const base = { ...builtin(kind), id: 'wet' }
    assert.equal(svgOf(designOf(layers, [{ ...base, load: { ridges: 0, grooves: 0 } }])), svgOf(designOf(layers, [base])), kind)
    // and with a load, each kind draws its overlays
    assert.equal(overlays(svgOf(designOf(layers.slice(0, 1), [{ ...base, load: LOAD }]))).length, 2, kind)
  }
  // only one of them: only its overlay, and the ridges' color pass only with ridges
  const grooves = marksOf(svgOf(designOf(layers.slice(0, 1), [{ ...loadedArt, load: { ridges: 0, grooves: 1 } }])))
  assert.deepEqual(grooves.map(m => [m.stroke, m.opacity]), [['#000000', '0.6']])
  const ridges = marksOf(svgOf(designOf(layers.slice(0, 1), [{ ...loadedArt, load: { ridges: 1, grooves: 0 } }])))
  assert.deepEqual(ridges.map(m => [m.stroke, m.opacity]), [['currentColor', undefined], ['#ffffff', '0.6']])
})

test('load on bristle or soft-edge is refused, and out-of-range amounts name the field', async () => {
  const refusal = "A loaded brush can't be bristle or soft-edge. Use bristle-curve."
  for (const id of ['bristle', 'soft-edge']) assert.equal(checkBrush({ ...builtin(id), id: 'x', load: LOAD }), refusal)
  for (const id of ['taper', 'calligraphy', 'ribbon', 'dry-brush', 'bristle-curve']) {
    assert.deepEqual(checkBrush({ ...builtin(id), load: LOAD }), { ...builtin(id), load: LOAD }, id)
  }
  assert.equal(checkBrush({ ...loadedArt, load: { ridges: 1.5, grooves: 0 } }), 'Load ridges must be a number from 0 to 1.')
  assert.equal(checkBrush({ ...loadedArt, load: { ridges: 0.5, grooves: -0.1 } }), 'Load grooves must be a number from 0 to 1.')
  assert.equal(checkBrush({ ...loadedArt, load: { ridges: 0.5 } }), 'Load grooves must be a number from 0 to 1.')
  assert.equal(checkBrush({ ...loadedArt, load: 'wet' }), 'A brush load must be an object of ridges and grooves.')
  // ops refuse them
  const file = { design: designOf([]), assets: {} }
  await assert.rejects(applyDesignOp(file, { op: 'brush', action: 'add', def: { ...builtin('bristle'), id: 'x', load: LOAD } }, {}), /A loaded brush can't be bristle or soft-edge\. Use bristle-curve\./)
  await assert.rejects(applyDesignOp(file, { op: 'brush', action: 'add', def: { ...loadedArt, load: { ridges: 2, grooves: 0 } } }, {}), /Load ridges must be a number from 0 to 1/)
  // and so does adding a brush file
  const { parseBrushFile } = await import('../src/shared/design/brushes')
  const parsed = await parseBrushFile('wet.gbrush', JSON.stringify({ format: 1, brushes: [{ ...builtin('soft-edge'), id: 'x', load: LOAD }, loadedArt] }), {})
  assert.deepEqual(parsed.brushes, [loadedArt])
  assert.deepEqual(parsed.notes, [`Brush x was skipped. ${refusal}`])
  // a file's brush with an out-of-range load is dropped with a note naming the field
  const raw = JSON.parse(JSON.stringify(designOf([])))
  raw.brushes = [{ ...loadedArt, load: { ridges: 0.5, grooves: 7 } }, { ...loadedArt, id: 'good' }]
  const notes: string[] = []
  assert.deepEqual(validateDesign(raw, notes).brushes, [{ ...loadedArt, id: 'good' }])
  assert.ok(notes.some(n => /Load grooves must be a number from 0 to 1/.test(n)), notes.join('\n'))
})

test('a bristle or soft-edge brush carrying a load in a file keeps it as an unknown field', async () => {
  for (const id of ['bristle', 'soft-edge']) {
    const brush = { ...builtin(id), id: 'ink', load: { ridges: 0.4, grooves: 0.3, future: true } }
    const raw = JSON.parse(JSON.stringify(designOf([pathLayer('t', WAVE, { brush: 'ink' })], [])))
    raw.brushes = [brush]
    const notes: string[] = []
    const read = validateDesign(raw, notes)
    assert.deepEqual(read.brushes, [brush], id)
    assert.deepEqual(notes, [])
    // drawn as the brush it is, ignoring the load
    const { load: _, ...plain } = brush
    assert.equal(svgOf(read), svgOf(validateDesign({ ...raw, brushes: [plain] })))
    // and kept when saved and read again
    assert.deepEqual(validateDesign(JSON.parse(JSON.stringify(read))).brushes, [brush])
    // it can be renamed, keeping the field, but an op can't add one
    const file = { design: read, assets: {} }
    const renamed = await applyDesignOp(file, { op: 'brush', action: 'rename', id: 'ink', name: 'Ink 2' }, {})
    assert.deepEqual(renamed.file!.design.brushes, [{ ...brush, name: 'Ink 2' }])
    await assert.rejects(applyDesignOp(file, { op: 'brush', action: 'add', def: { ...brush, id: 'other' } }, {}), /A loaded brush can't be bristle or soft-edge/)
    // the list doesn't call it loaded
    const listed = (await applyDesignOp(file, { op: 'brush', action: 'list' }, {})).result as { brushes: any[] }
    assert.equal(listed.brushes.find(b => b.id === 'ink').load, undefined)
  }
})

/** Every point a set of marks writes. */
const pointCount = (marks: { d: string }[]): number =>
  marks.reduce((n, m) => n + m.d.replace(/[MLZ]/g, ' ').trim().split(/\s+/).filter(Boolean).length / 2, 0)

test('a huge loaded stroke stays within budget', () => {
  const pressure = Array.from({ length: 256 }, (_, i) => 0.2 + 0.8 * Math.abs(Math.sin(i / 7)))
  const cases: [string, string, BrushDef, number, number[] | undefined][] = [
    ['20,000 px art', 'M0 0H20000', loadedArt, 24, undefined],
    ['20,000 px taper', 'M0 0H20000', { ...builtin('taper'), id: 'wet', load: LOAD }, 24, undefined],
    ['20,000 px bristle-curve', 'M0 0H20000', { ...builtin('bristle-curve'), id: 'wet', load: LOAD, bristle: { density: 2, length: 0, coverage: 0 } }, 24, undefined],
    ['400 px wide pattern', 'M0 0' + 'C100 -150 200 150 300 0'.repeat(4), { ...builtin('dry-brush'), id: 'wet', load: LOAD }, 400, undefined],
    ['256 pressure samples', 'M0 0H20000', { ...builtin('pressure-taper'), id: 'wet', load: LOAD }, 24, pressure],
    ['many subpaths', 'M0 0H1'.repeat(20_001), { ...builtin('calligraphy'), id: 'wet', load: LOAD }, 24, undefined]
  ]
  const drawn: string[] = []
  for (const [name, d, brush, size, p] of cases) {
    const started = performance.now()
    const svg = svgOf(designOf([pathLayer('h', d, { strokeWidth: size, pressure: p })], [brush]))
    const ms = performance.now() - started
    assert.ok(ms < 3000, `${name}: ${ms} ms`)
    assert.ok(svg.length < 2_000_000, `${name}: ${svg.length} characters`)
    const marks = overlays(svg)
    // the ridges (counted once) and grooves together are within the marks' budget
    assert.ok(pointCount(marks) <= MAX_MARK_POINTS, `${name}: ${pointCount(marks)} points`)
    if (marks.length) drawn.push(name)
  }
  assert.ok(drawn.includes('20,000 px art') && drawn.includes('400 px wide pattern') && drawn.includes('256 pressure samples'), drawn.join(', '))
  // too many marks: the plain brush body, with no marks over it
  // (3,000 short subpaths: 48 marks 400 px wide write two points at least on each)
  const many = 'M0 0h10'.repeat(3_000)
  const brush = { ...builtin('dry-brush'), id: 'wet', load: LOAD }
  assert.equal(bristleMarks(many, brush, 400, undefined, 'h', { core: false, tones: true }), null)
  const { load: _, ...plain } = brush
  const started = performance.now()
  const svg = svgOf(designOf([pathLayer('h', many, { strokeWidth: 400 })], [brush]))
  assert.ok(performance.now() - started < 3000)
  assert.match(svg, /fill="#112233" fill-rule="nonzero"/)
  assert.equal(overlays(svg).length, 0)
  assert.equal(svg, svgOf(designOf([pathLayer('h', many, { strokeWidth: 400 })], [plain])))
})

test('loaded strokes stay vector in the PDF plan', async () => {
  const d = designOf([pathLayer('a', WAVE), pathLayer('b', WAVE, { brush: 'curve', y: 300 })], [loadedArt, { ...builtin('bristle-curve'), id: 'curve', load: LOAD }])
  const exported = marksOf(svgOf(d))
  assert.equal(overlays(svgOf(d)).length, 4)
  const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const pdfFonts = await fontsFor(d, {}, async () => liberation, liberation)
  const plan = pdfPlan(d, [d.artboards[0].id], pdfFonts, () => null)
  assert.deepEqual(plan.raster, [])
  const html = designPdfHtml(d, [d.artboards[0].id], { fonts: pdfFonts, assets: {}, plan, images: new Map() })
  // the same marks (the PDF's ids have a prefix of their own)
  assert.deepEqual(marksOf(html), exported)
  assert.match(html, /<clipPath id="([^"]*)lc-a-1"><use xlink:href="#\1lb-a-1"\/><\/clipPath>/)
  assert.match(html, /<g clip-path="url\(#[^"]*lc-a-1\)">/)
})

test('the brush list shows a loaded brush and its load', async () => {
  const file = { design: designOf([]), assets: {} }
  const listed = (await applyDesignOp(file, { op: 'brush', action: 'list' }, {})).result as { brushes: any[] }
  assert.deepEqual(listed.brushes.find(b => b.id === 'wet'), { id: 'wet', name: 'Wet ribbon', kind: 'art', builtIn: false, load: LOAD })
  assert.equal(listed.brushes.find(b => b.id === 'ribbon').load, undefined)
  const { Command } = await import('commander')
  const { registerDesignCommands } = await import('../src/cli/design')
  const program = new Command()
  let text = ''
  registerDesignCommands(program, {
    json: () => false, out: (_r: unknown, human: () => string) => { text = human() }, agent: () => 'Test', input: () => '',
    run: async (_file: string, op: any) => (await applyDesignOp(file, op, {})).result
  } as any)
  await program.parseAsync(['design', 'brush', 'study.gdesign', '--list'], { from: 'user' })
  const lines = text.split('\n')
  assert.ok(lines.includes('  wet  Wet ribbon  art  loaded (ridges 0.4, grooves 0.3)'), text)
  assert.ok(lines.includes('  ribbon  Ribbon  art (built-in)'), text)
})

test('an along stroke with a loaded art brush holds up in a flipped group, an instance, the editor and the export', async () => {
  const { LayerReuse } = await import('../src/shared/design/reuse')
  const { cleanSvg } = await import('../src/shared/design/svgClean')
  const stops = [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }]
  const stroke = (id: string) => pathLayer(id, WAVE, { stroke: { type: 'along', stops }, x: 0, y: 0 })
  const group = (id: string, children: Layer[], extra: Record<string, unknown> = {}) =>
    ({ ...B, type: 'group', id, name: id, x: 20, y: 40, width: 300, height: 60, children, ...extra }) as Layer
  const d = designOf([
    stroke('top'),
    group('flip', [stroke('inner')], { scaleX: -1 }),
    { ...B, type: 'instance', id: 'i1', name: 'i1', x: 40, y: 400, width: 300, height: 60, rotation: 20, component: 'c', overrides: {} } as Layer,
    { ...B, type: 'instance', id: 'i2', name: 'i2', x: 40, y: 600, width: 300, height: 60, component: 'c', overrides: {} } as Layer
  ])
  d.components = [{ id: 'c', name: 'C', root: group('croot', [stroke('cstroke')], { x: 0, y: 0 }) as Layer & { type: 'group' } }]
  const check = (svg: string, what: string) => {
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/, what)
    const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1])
    assert.equal(new Set(ids).size, ids.length, `${what}: duplicate ids`)
    const refs = [...svg.matchAll(/xlink:href="#([^"]+)"|url\(#([^)]+)\)/g)].map(m => m[1] ?? m[2])
    assert.ok(refs.length > 0, what)
    for (const ref of refs) assert.ok(ids.includes(ref), `${what}: ${ref} does not resolve`)
  }
  const exported = svgOf(d)
  check(exported, 'export')
  check(cleanSvg(exported).svg, 'cleaned export')
  const reuse = new LayerReuse()
  designToSvg(d, d.artboards[0].id, { mode: 'raster', assets: {}, fonts, reuse })
  const parts = designToParts(d, d.artboards[0].id, { mode: 'raster', assets: {}, fonts, reuse })
  const editor = parts.open + parts.background + parts.layers.map(l => l.html).join('') + parts.close
  check(editor, 'editor')
  // the editor draws the same marks and pieces as the export
  const sameMarks = (a: string, b: string) => assert.deepEqual(marksOf(a).map(m => m.d), marksOf(b).map(m => m.d))
  sameMarks(editor, exported)
  const pieces = (s: string) => [...s.matchAll(/<use xlink:href="#ai-[^"]+" color="(#[0-9a-f]{6})"/g)].map(m => m[1])
  assert.equal([...exported.matchAll(/<g id="ai-/g)].length, 4, 'top, flipped, and two instances each draw their own ink')
  assert.ok(pieces(exported).length > 4)
  assert.deepEqual(pieces(editor), pieces(exported))
})
