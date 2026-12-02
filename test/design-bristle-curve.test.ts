import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createHash } from 'node:crypto'

// The brush list reads the brush library: a throwaway home, set before the modules load.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bristle-curve-home-'))
process.env.GAUZZADOCS_HOME = home
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const { BUILTIN_BRUSHES, checkBrush } = await import('../src/shared/design/brushes')
const { MAX_MARK_POINTS, bristleMarks, bristleReach, markCount } = await import('../src/shared/design/bristleMarks')
const { alongCenterline, alongLength, alongPieces } = await import('../src/shared/design/along')
const { newDesign } = await import('../src/shared/design/model')
const { designToParts, designToSvg } = await import('../src/shared/design/render')
const { LayerReuse } = await import('../src/shared/design/reuse')
const { cleanSvg } = await import('../src/shared/design/svgClean')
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
const CIRCLE = 'M100 0C100 55.23 55.23 100 0 100C-55.23 100 -100 55.23 -100 0C-100 -55.23 -55.23 -100 0 -100C55.23 -100 100 -55.23 100 0Z'
const curve = BUILTIN_BRUSHES.find(b => b.id === 'bristle-curve')!
const black = { type: 'color' as const, color: '#000000' }

const pathLayer = (id: string, d: string, extra: Record<string, unknown> = {}): Layer & { type: 'path' } =>
  ({ ...B, type: 'path', id, name: id, d, x: 200, y: 200, width: 200, height: 200, fill: null, stroke: black, strokeWidth: 24, brush: 'bristle-curve', ...extra }) as Layer & { type: 'path' }
function designOf(ls: Layer[], brushes: BrushDef[] = [curve]): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers = ls
  d.brushes = brushes
  return d
}
const svgOf = (d: Design, mode: RenderOptions['mode'] = 'export'): string => designToSvg(d, d.artboards[0].id, { mode, assets: {}, fonts })
/** The marks paths a drawing has: stroked with round caps and no fill. */
const marksOf = (svg: string): string[] =>
  [...svg.matchAll(/<path d="([^"]+)"[^>]*fill="none" stroke="[^"]+" stroke-width="[\d.]+" stroke-linecap="round" stroke-linejoin="round"/g)].map(m => m[1])
/** Each polyline of a compound marks path, as points. */
const polylines = (d: string): [number, number][][] => d.split('M').filter(Boolean).map(part => {
  const v = part.replace(/[LZ]/g, ' ').trim().split(/\s+/).map(Number)
  const pts: [number, number][] = []
  for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]])
  return pts
})
const runLength = (pts: [number, number][]): number => pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0)
const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length
const spread = (v: number[]): number => Math.sqrt(mean(v.map(x => (x - mean(v)) ** 2)))
const def = (bristle: BrushDef['bristle'], extra: Partial<BrushDef> = {}): BrushDef => ({ id: 'bc', name: 'BC', kind: 'bristle-curve', bristle, ...extra })
const ink = (d: string, brush: BrushDef, size = 24, pressure?: number[], key = 'k') => bristleMarks(d, brush, size, pressure, key)!

test('a bristle-curve circle draws marks that run along the circle', () => {
  const svg = svgOf(designOf([pathLayer('c', CIRCLE)]))
  const marks = marksOf(svg)
  assert.equal(marks.length, 1)
  // the core is filled under the marks, in the stroke's color, in the path's own space
  assert.match(svg, /<path d="[^"]+" transform="translate\(200 200\)" fill="#000000" fill-rule="nonzero"\/>/)
  const lines = polylines(marks[0])
  assert.ok(lines.length >= markCount(24, 0.5))
  let checked = 0
  for (const pts of lines) {
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1]
      const [bx, by] = pts[i]
      const len = Math.hypot(bx - ax, by - ay)
      if (len < 0.5) continue
      const [mx, my] = [(ax + bx) / 2, (ay + by) / 2]
      // the circle's tangent at the segment's middle is across its radius there
      const cos = Math.abs(((bx - ax) * -my + (by - ay) * mx) / (len * Math.hypot(mx, my)))
      assert.ok(cos >= Math.cos((20 * Math.PI) / 180), `a segment ${Math.acos(Math.min(1, cos)) * 180 / Math.PI}° off the tangent`)
      // and it's within the stroke's reach of the circle
      assert.ok(Math.abs(Math.hypot(mx, my) - 100) <= bristleReach(curve, 24, undefined))
      checked++
    }
  }
  assert.ok(checked > 100)
  // vector all the way: no filter, no image
  assert.doesNotMatch(svg, /<filter|<image/)
})

/** What the built-in bristle drew before this brush existed (export, raster, then with pressure). */
const BEFORE_BRISTLE = '0a09717aa3b8eaf11d9fb46f2d396e6b28a74dfc59507cc273f0941036d3b044'
test('the built-in bristle draws exactly as before', () => {
  const bristle = BUILTIN_BRUSHES.find(b => b.id === 'bristle')!
  assert.deepEqual(bristle, { id: 'bristle', name: 'Bristle', kind: 'bristle', pressure: true })
  const ls = [
    pathLayer('a', 'M0 0C40 -40 80 40 120 0', { brush: 'bristle' }),
    pathLayer('b', CIRCLE, { brush: 'bristle', pressure: [0.2, 1, 0.5] }),
    pathLayer('c', 'M0 0H100', { brush: 'bristle', stroke: { type: 'along', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] } })
  ]
  const d = designOf(ls, [bristle])
  const out = svgOf(d) + svgOf(d, 'raster')
  assert.equal(createHash('sha256').update(out).digest('hex'), BEFORE_BRISTLE)
})

test('the same layer id draws the same marks in every output and after undo', async () => {
  const d = designOf([pathLayer('c', CIRCLE, { pressure: [0.5, 1] })])
  const exported = marksOf(svgOf(d))
  assert.equal(exported.length, 1)
  assert.deepEqual(marksOf(svgOf(d)), exported)
  assert.deepEqual(marksOf(svgOf(d, 'raster')), exported)
  assert.deepEqual(marksOf(cleanSvg(svgOf(d)).svg), exported)
  // the editor's cached parts
  const reuse = new LayerReuse()
  designToSvg(d, d.artboards[0].id, { mode: 'raster', assets: {}, fonts, reuse })
  const parts = designToParts(d, d.artboards[0].id, { mode: 'raster', assets: {}, fonts, reuse })
  assert.deepEqual(marksOf(parts.layers.map(l => l.html).join('')), exported)
  // the PDF draws the same vector marks
  const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const pdfFonts = await fontsFor(d, {}, async () => liberation, liberation)
  const plan = pdfPlan(d, [d.artboards[0].id], pdfFonts, () => null)
  assert.deepEqual(plan.raster, [])
  assert.deepEqual(marksOf(designPdfHtml(d, [d.artboards[0].id], { fonts: pdfFonts, assets: {}, plan, images: new Map() })), exported)
  // another layer id draws other marks
  const other = designOf([pathLayer('other', CIRCLE, { pressure: [0.5, 1] })])
  assert.notDeepEqual(marksOf(svgOf(other)), exported)
  // a change and its undo: the design as it was draws as it did
  const file = { design: d, assets: {} }
  const changed = await applyDesignOp(file, { op: 'set', layer: 'c', props: { strokeWidth: 40 } }, {})
  assert.notDeepEqual(marksOf(svgOf(changed.file!.design)), exported)
  const undone = await applyDesignOp(changed.file!, { op: 'set', layer: 'c', props: { strokeWidth: 24 } }, {})
  assert.deepEqual(marksOf(svgOf(undone.file!.design)), exported)
  assert.deepEqual(marksOf(svgOf(JSON.parse(JSON.stringify(d)))), exported)
})

test('each setting changes what it says', () => {
  const line = 'M0 0H600'
  // density: marks per px of width, rounded and kept from 3 to 48
  const count = (density: number, size = 24) => polylines(ink(line, def({ density, length: 1, edge: 0 }), size).marks[0].d).length
  assert.equal(count(0.25), 6)
  assert.equal(count(1), 24)
  assert.equal(count(0.1), 3)
  assert.equal(count(2, 40), 48)
  // length: short broken marks at 0 (about half the width), the whole stroke at 1
  const runs = (length: number) => polylines(ink(line, def({ length, edge: 0, coverage: 1 })).marks[0].d).map(runLength)
  const short = mean(runs(0))
  assert.ok(short > 6 && short < 24, `mean run ${short}`)
  assert.ok(mean(runs(0.6)) > short * 2)
  for (const r of runs(1)) assert.ok(r > 595, `run ${r}`)
  // coverage: the core spans 90% of the width at 1, half that at 0.5 and is gone at 0
  const coreWidth = (coverage: number) => {
    const core = ink(line, def({ coverage })).core
    if (!core) return 0
    const ys = core.replace(/[MLZ]/g, ' ').trim().split(/\s+/).map(Number).filter((_, i) => i % 2 === 1)
    return Math.max(...ys) - Math.min(...ys)
  }
  assert.ok(Math.abs(coreWidth(1) - 21.6) < 0.02)
  assert.ok(Math.abs(coreWidth(0.5) - 10.8) < 0.02)
  assert.equal(coreWidth(0), 0)
  // and with no core the marks break more often
  assert.ok(runs(0).length < polylines(ink(line, def({ length: 0, edge: 0, coverage: 0 })).marks[0].d).length)
  // edge: the outer marks' offsets vary more, and they end earlier
  const outer = (edge: number) => {
    const lines = polylines(ink(line, def({ edge, length: 1 })).marks[0].d)
    const widest = lines.reduce((a, b) => (Math.abs(mean(b.map(p => p[1]))) > Math.abs(mean(a.map(p => p[1]))) ? b : a))
    return { wander: spread(widest.map(p => p[1])), run: runLength(widest) }
  }
  assert.ok(outer(0).wander < 0.01)
  assert.ok(outer(1).wander > 0.5, `edge 1 wander ${outer(1).wander}`)
  assert.ok(outer(1).run < outer(0).run - 10)
})

test('bristle settings out of range or on another kind are refused, naming the field', async () => {
  assert.deepEqual(checkBrush(def({ density: 2, length: 0, coverage: 1, edge: 0.5 })), def({ density: 2, length: 0, coverage: 1, edge: 0.5 }))
  assert.deepEqual(checkBrush(def({})), def({}))
  assert.equal(checkBrush(def({ density: 3 })), 'Bristle density must be a number from 0.1 to 2.')
  assert.equal(checkBrush(def({ density: 0.05 })), 'Bristle density must be a number from 0.1 to 2.')
  assert.equal(checkBrush(def({ length: -0.1 })), 'Bristle length must be a number from 0 to 1.')
  assert.equal(checkBrush(def({ coverage: '1' as unknown as number })), 'Bristle coverage must be a number from 0 to 1.')
  assert.equal(checkBrush(def({ edge: 1.5 })), 'Bristle edge must be a number from 0 to 1.')
  for (const kind of ['bristle', 'taper', 'soft-edge'] as const) {
    const other = { id: 'x', name: 'X', kind, bristle: {}, ...(kind === 'taper' ? { taper: { start: 0.2, end: 0.2, min: 0.1 } } : {}) }
    assert.equal(checkBrush(other), 'Bristle settings work only on a bristle-curve brush.')
  }
  // ops refuse them too, and a file's bad brush is dropped with a note naming the field
  const file = { design: designOf([]), assets: {} }
  await assert.rejects(applyDesignOp(file, { op: 'brush', action: 'add', def: def({ edge: 2 }) }, {}), /Bristle edge must be a number from 0 to 1/)
  const raw = JSON.parse(JSON.stringify(designOf([])))
  raw.brushes = [def({ coverage: 9 }), { ...def({ density: 1 }), id: 'good' }]
  const notes: string[] = []
  const read = validateDesign(raw, notes)
  assert.deepEqual(read.brushes, [{ ...def({ density: 1 }), id: 'good' }])
  assert.ok(notes.some(n => /Bristle coverage must be a number from 0 to 1/.test(n)), notes.join('\n'))
  // a known kind now: not kept as a newer brush
  assert.equal(read.brushes![0].unknownKind, undefined)
})

test('a 300 px stroke 24 px wide stays under 20 KB of SVG', () => {
  const d = 'M0 0C60 -40 120 40 180 0S250 -20 270 0'
  assert.ok(alongLength(d) > 285 && alongLength(d) < 315, String(alongLength(d)))
  // The 20 KB budget is for the default settings (the ruling on the brief). Extreme settings, such as density 2 with
  // dry marks, are bounded by MAX_MARK_POINTS instead (see the budget tests below).
  const svg = svgOf(designOf([pathLayer('s', d)]))
  assert.ok(svg.length < 20_000, `${svg.length} characters`)
  assert.equal(marksOf(svg).length, 1)
})

test('a huge stroke falls back to a plain stroke without hanging', () => {
  const plain = (d: string) => {
    const started = performance.now()
    const svg = svgOf(designOf([pathLayer('h', d)]))
    assert.ok(performance.now() - started < 3000, 'took too long')
    // the centerline itself, as a round stroke the full width
    const drawnPaths = marksOf(svg)
    assert.equal(drawnPaths.length, 1)
    assert.ok(drawnPaths[0] === d, 'not the plain centerline')
    assert.match(svg, /fill="none" stroke="#000000" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/)
    assert.doesNotMatch(svg, /fill-rule="nonzero"/)
  }
  // many subpaths, and one subpath of very many lines
  plain('M0 0H1'.repeat(20_001))
  plain('M0 0' + 'l3 1l-3 1'.repeat(60_000))
  assert.equal(bristleMarks('M0 0H1'.repeat(20_001), curve, 24, undefined, 'k'), null)
  assert.ok(MAX_MARK_POINTS === 60_000)
  // a big but drawable stroke stays within the budget
  const big = ink('M0 0' + 'C30 -40 60 40 90 0'.repeat(400), curve, 24)
  const points = (big.core ?? '').split(/[ML]/).length + big.marks.reduce((n, m) => n + m.d.split(/[ ML]/).length / 2, 0)
  assert.ok(points < MAX_MARK_POINTS)
})

test('pressure thins the marks and zero pressure draws nothing', () => {
  const brush = def({ edge: 0, length: 1 }, { pressure: true })
  const line = 'M0 0H400'
  const widthNear = (pressure: number[] | undefined, x0: number, x1: number) => {
    const ys = polylines(ink(line, brush, 24, pressure).marks[0].d).flat().filter(p => p[0] >= x0 && p[0] <= x1).map(p => Math.abs(p[1]))
    return { most: Math.max(...ys), count: ys.length }
  }
  const full = widthNear(undefined, 350, 400)
  const thin = widthNear([1, 0.3], 350, 400)
  assert.ok(thin.most < full.most * 0.45, `${thin.most} vs ${full.most}`)
  // marks whose offset is past the pressure end there
  const lines = (pressure?: number[]) => polylines(ink(line, brush, 24, pressure).marks[0].d)
  assert.ok(lines([1, 0.3]).filter(l => l.at(-1)![0] > 399).length < lines().filter(l => l.at(-1)![0] > 399).length)
  // the core thins with it
  assert.ok(ink(line, brush, 24, [1, 0.3]).core!.length > 0)
  // a brush without pressure ignores the layer's
  assert.equal(ink(line, def({ edge: 0 }), 24, [0, 0]).marks.length, 1)
  // zero pressure: no ink, and the layer supplies no stroke paint
  assert.deepEqual(ink(line, brush, 24, [0, 0]), { marks: [], markWidth: ink(line, brush, 24).markWidth })
  const svg = svgOf(designOf([pathLayer('z', line, { brush: 'bc', pressure: [0, 0], fill: { type: 'color', color: '#ff0000' } })], [brush]))
  assert.doesNotMatch(svg, /#000000/)
  assert.match(svg, /fill="#ff0000"/)
})

test('an instance copy and a flipped group draw marks along the transformed curve', () => {
  const layer = pathLayer('c', CIRCLE, { x: 0, y: 0 })
  const alone = marksOf(svgOf(designOf([pathLayer('c', CIRCLE, { x: 0, y: 0 })])))[0]
  // a flipped group: the marks are drawn in the path's own space, and the group's flip carries them
  const group = { ...B, type: 'group', id: 'g', name: 'g', x: -100, y: -100, width: 200, height: 200, scaleX: -1, children: [layer] } as unknown as Layer
  const flipped = svgOf(designOf([group]))
  assert.deepEqual(marksOf(flipped), [alone])
  assert.match(flipped, /<g id="l-g"[^>]*transform="[^"]*scale\(-1 1\)/)
  // an instance: the copy's marks run along its own curve, picked by its prefixed id
  const d = designOf([])
  d.components = [{ id: 'comp', name: 'Comp', root: { ...B, type: 'group', id: 'root', name: 'root', x: -100, y: -100, width: 200, height: 200, children: [layer] } as any }]
  d.artboards[0].layers = [0, 1].map(i => ({ ...B, id: `i${i}`, name: `i${i}`, type: 'instance', component: 'comp', overrides: {}, x: 300 * i, y: 0, width: 200, height: 200, rotation: 30 }) as Layer)
  const svg = svgOf(d)
  const copies = marksOf(svg)
  assert.equal(copies.length, 2)
  assert.notEqual(copies[0], copies[1])
  for (const m of copies) {
    for (const [x, y] of polylines(m).flat()) assert.ok(Math.abs(Math.hypot(x, y) - 100) <= bristleReach(curve, 24, undefined))
  }
  assert.match(svg, /rotate\(30/)
})

test('brush list shows bristle-curve and its settings', async () => {
  const file = { design: designOf([], [{ ...curve, id: 'mine', name: 'Mine', bristle: { density: 1, edge: 0 } }]), assets: {} }
  const listed = (await applyDesignOp(file, { op: 'brush', action: 'list' }, {})).result as { brushes: any[] }
  const row = (id: string) => listed.brushes.find(b => b.id === id)
  assert.deepEqual(row('bristle-curve'), {
    id: 'bristle-curve', name: 'Bristle (follows the curve)', kind: 'bristle-curve', builtIn: true,
    bristle: { density: 0.5, length: 0.6, coverage: 0.6, edge: 0.3 }
  })
  assert.deepEqual(row('mine').bristle, { density: 1, length: 0.6, coverage: 0.6, edge: 0 })
  assert.equal(row('bristle').bristle, undefined)
  // the command line's list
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
  assert.ok(lines.includes('  bristle-curve  Bristle (follows the curve)  bristle-curve (built-in)  density 0.5, length 0.6, coverage 0.6, edge 0.3'), text)
  assert.ok(lines.includes('  mine  Mine  bristle-curve  density 1, length 0.6, coverage 0.6, edge 0'), text)
  assert.ok(lines.includes('  bristle  Bristle  bristle (built-in)'), text)
})

test('an along bristle-curve stroke draws its marks once per piece', () => {
  const stops = [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }]
  const l = pathLayer('a', 'M0 0C50 -40 100 40 150 0', { x: 10, y: 20, stroke: { type: 'along', stops } })
  const svg = svgOf(designOf([l]))
  const ink = /<g id="ai-a-1">(.*?)<\/g>/.exec(svg)?.[1] ?? ''
  assert.match(ink, /fill="currentColor" fill-rule="nonzero"/)
  assert.match(ink, /fill="none" stroke="currentColor" stroke-width="[\d.]+" stroke-linecap="round"/)
  assert.equal(marksOf(ink).length, 1)
  const pieces = alongPieces(stops, alongLength(alongCenterline(l)!))
  const uses = [...svg.matchAll(/<use xlink:href="#ai-a-1" color="(#[0-9a-f]{6})"/g)].map(m => m[1])
  assert.deepEqual(uses, pieces.map(p => p.color))
  // each slab reaches across the marks' full extent: half the width, the edge's wander and more
  const slab = /<clipPath id="ac-a-1"><path d="([^"]+)"\/>/.exec(svg)![1]
  const ys = [...slab.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(m => Number(m[2]))
  assert.ok(Math.max(...ys.map(y => Math.abs(y - 20))) >= bristleReach(curve, 24, undefined) - 1e-6)
  assert.ok(bristleReach(curve, 24, undefined) >= 12 + 0.3 * 0.12 * 24)
})

// ---------- fix round 1 ----------

/** Every point a bristle ink writes: the core's and the marks'. */
const pointCount = (i: { core?: string; marks: { d: string }[] }): number =>
  [i.core ?? '', ...i.marks.map(m => m.d)].reduce((n, d) => n + d.replace(/[MLZ]/g, ' ').trim().split(/\s+/).filter(Boolean).length / 2, 0)

test('a stroke whose marks would pass MAX_MARK_POINTS falls back to the plain stroke', () => {
  const dry = { density: 2, length: 0, coverage: 0 }
  for (const [size, bristle] of [[24, dry], [0.5, { length: 0, coverage: 0 }]] as const) {
    const brush = { ...curve, bristle }
    const started = performance.now()
    assert.equal(bristleMarks('M0 0H20000', brush, size, undefined, 'k'), null, `${size} px`)
    const svg = svgOf(designOf([pathLayer('long', 'M0 0H20000', { strokeWidth: size })], [brush]))
    assert.ok(performance.now() - started < 3000, `${size} px took ${performance.now() - started} ms`)
    assert.ok(svg.length < 5_000, `${size} px: ${svg.length} characters`)
    assert.match(svg, new RegExp(`<path d="M0 0H20000"[^>]*fill="none" stroke="#000000" stroke-width="${size}" stroke-linecap="round"`))
  }
  // a stroke that fits writes no more than the budget, counted exactly
  const fits = ink('M0 0H3000', { ...curve, bristle: dry }, 24)
  assert.ok(pointCount(fits) <= MAX_MARK_POINTS)
})

test('short runs on a long stroke are their own length, and no mark is written twice', () => {
  const line = 'M0 0H2000'
  const runs = polylines(ink(line, def({ length: 0, edge: 0, coverage: 1 })).marks[0].d).map(runLength)
  // about half the 24 px width (as on a 600 px stroke), not a whole 5 px sample step or more
  assert.ok(mean(runs) > 6 && mean(runs) < 18, `mean run ${mean(runs)}`)
  assert.ok(Math.min(...runs) < 5, `shortest run ${Math.min(...runs)}`)
  for (const bristle of [{ length: 0, edge: 0, coverage: 1 }, { length: 0, coverage: 0, density: 2 }, {}]) {
    for (const d of [line, 'M0 0H8000', CIRCLE]) {
      const marks = ink(d, def(bristle)).marks[0].d.split('M').filter(Boolean)
      assert.equal(new Set(marks).size, marks.length, `${JSON.stringify(bristle)} on ${d.slice(0, 12)}`)
    }
  }
})

test('marks stay inside the body: every mark is within half the width of the centerline', () => {
  /** each mark point's distance from the line y = 0 plus half a mark, against the half width there (pressure along x) */
  const inside = (brush: BrushDef, size: number, length: number, pressure?: number[]) => {
    const i = ink(`M0 0H${length}`, brush, size, pressure)
    let checked = 0
    for (const [x, y] of polylines(i.marks[0].d).flat()) {
      let p = 1
      if (pressure && brush.pressure) {
        const at = (x / length) * (pressure.length - 1)
        const k = Math.min(pressure.length - 2, Math.floor(at))
        p = pressure[k] + (pressure[k + 1] - pressure[k]) * (at - k)
      }
      // (0.01 for the two decimals points are written with)
      assert.ok(Math.abs(y) + i.markWidth / 2 <= (p * size) / 2 + 0.01, `${JSON.stringify(brush.bristle)} at ${x}: ${Math.abs(y) + i.markWidth / 2} past ${(p * size) / 2}`)
      checked++
    }
    assert.ok(checked > 50)
  }
  inside(curve, 24, 400)
  inside(def({ edge: 1 }), 400, 3000)
  inside(def({ edge: 1, length: 1 }), 24, 400)
  inside(def({ edge: 1 }, { pressure: true }), 24, 400, [1, 1, 0.3, 0.6])
  inside(def({}, { pressure: true }), 40, 1000, [1, 0.5, 0.2, 1])
})

test('Review Focus 2: a 20,000 px stroke, a 400 px wide one and 256 pressure samples finish quickly within budget', () => {
  const pressure = Array.from({ length: 256 }, (_, i) => 0.2 + 0.8 * Math.abs(Math.sin(i / 7)))
  const wave = 'M0 0' + 'C100 -150 200 150 300 0'.repeat(4)
  const cases: [string, BrushDef, number, number[] | undefined][] = [
    ['20,000 px long', curve, 24, undefined],
    ['20,000 px long, dry and dense', def({ density: 2, length: 0, coverage: 0 }), 24, undefined],
    ['400 px wide', curve, 400, undefined],
    ['400 px wide, edge 1', def({ edge: 1, length: 0 }), 400, undefined],
    ['256 pressure samples', curve, 24, pressure],
    ['256 pressure samples, 20,000 px', def({ density: 2, length: 0, coverage: 0 }, { pressure: true }), 24, pressure]
  ]
  for (const [name, brush, size, p] of cases) {
    const d = name.includes('20,000') ? 'M0 0H20000' : wave
    const started = performance.now()
    const result = bristleMarks(d, brush, size, p, 'k')
    const ms = performance.now() - started
    assert.ok(ms < 1500, `${name}: ${ms} ms`)
    if (result) assert.ok(pointCount(result) <= MAX_MARK_POINTS, `${name}: ${pointCount(result)} points`)
    // the renderer draws either the marks or the plain stroke, never more than the budget's worth
    const svg = svgOf(designOf([pathLayer('f', d, { strokeWidth: size, pressure: p, brush: brush.id })], [brush]))
    assert.ok(svg.length < 2_000_000, `${name}: ${svg.length} characters`)
  }
})

test('a brush of another kind carrying bristle settings in a file keeps them as an unknown field', async () => {
  const taper = { id: 'ink', name: 'Ink', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 }, bristle: { density: 1, future: true } }
  const raw = JSON.parse(JSON.stringify(designOf([pathLayer('t', 'M0 0C40 -40 80 40 120 0', { brush: 'ink' })], [])))
  raw.brushes = [taper]
  const notes: string[] = []
  const read = validateDesign(raw, notes)
  assert.deepEqual(read.brushes, [taper])
  assert.deepEqual(notes, [])
  // drawn as the taper it is, ignoring the settings
  const { bristle: _, ...plain } = taper
  assert.equal(svgOf(read), svgOf(validateDesign({ ...raw, brushes: [plain] })))
  // and kept when saved and read again
  assert.deepEqual(validateDesign(JSON.parse(JSON.stringify(read))).brushes, [taper])
  // ops still work on it: it can be renamed, keeping the field
  const file = { design: read, assets: {} }
  const renamed = await applyDesignOp(file, { op: 'brush', action: 'rename', id: 'ink', name: 'Ink 2' }, {})
  assert.deepEqual(renamed.file!.design.brushes, [{ ...taper, name: 'Ink 2' }])
  // but an op can't put settings on the wrong kind
  await assert.rejects(applyDesignOp(file, { op: 'brush', action: 'add', def: { ...taper, id: 'other' } }, {}), /Bristle settings work only on a bristle-curve brush/)
  assert.equal(checkBrush(taper), 'Bristle settings work only on a bristle-curve brush.')
})
