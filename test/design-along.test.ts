import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { designToSvg, type DrawCounts, type RenderOptions } from '../src/shared/design/render'
import type { BrushDef, DesignFile, Layer } from '../src/shared/design/types'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'
import { createHash } from 'node:crypto'
import { MAX_ALONG_PIECES, alongCenterline, alongColor, alongLength, alongPieces, alongSlab } from '../src/shared/design/along'
import { pathBrushOutline } from '../src/shared/design/brush'
import { cleanSvg, exportLimits } from '../src/shared/design/svgClean'
import { ALONG_ONLY_STROKES, isAlongTarget } from '../src/shared/ops/designLayers'
import type { AgentOp } from '../src/shared/types'

const fonts = {} as RenderOptions['fonts']
const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
let measuring: FontSource | undefined
const measure = async (): Promise<FontSource> => (measuring ??= await fontsFor(newDesign('instagram'), {}, async () => liberation, liberation))

async function run(file: DesignFile, ...ops: AgentOp[]) {
  const services = { fonts: await measure() }
  let f = file
  let last: Awaited<ReturnType<typeof applyDesignOp>> | null = null
  for (const op of ops) {
    last = await applyDesignOp(f, op, services)
    if (last.file) f = last.file
  }
  return { file: f, result: last!.result as any }
}
const fresh = (): DesignFile => ({ design: newDesign('instagram'), assets: {} })
const layers = (f: DesignFile): Layer[] => f.design.artboards[0].layers
const named = (f: DesignFile, name: string): any => layers(f).find(l => l.name === name)
const stops = [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }]

function raw(stroke: unknown, extra: Record<string, unknown> = {}) {
  const design = JSON.parse(JSON.stringify(newDesign('instagram')))
  design.artboards[0].layers = [{
    type: 'path', id: 'path', name: 'Path', d: 'M0 0H100', x: 10, y: 20, width: 100, height: 0,
    rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal',
    fill: null, stroke, strokeWidth: 10, ...extra
  }]
  return design
}
const strokeOf = (d: ReturnType<typeof validateDesign>): any => (d.artboards[0].layers[0] as any).stroke

test('an along paint reads, saves and round-trips unchanged', () => {
  const notes: string[] = []
  const d = validateDesign(raw({ type: 'along', stops: [{ offset: -1, color: '#112233', tag: 'x' }, { offset: 4, color: '#ddeeff' }], extra: { a: 1 } }), notes)
  const s = strokeOf(d)
  assert.equal(s.type, 'along')
  assert.deepEqual(s.stops.map((x: any) => x.offset), [0, 1])
  assert.equal(s.stops[0].tag, 'x')
  assert.deepEqual(s.extra, { a: 1 })
  assert.equal(s.unknown, undefined)
  assert.deepEqual(notes, [])
  const again = validateDesign(JSON.parse(JSON.stringify(d)))
  assert.deepEqual(strokeOf(again), s)
})

test('an along paint with fewer than two good stops reads as a color', () => {
  const d = validateDesign(raw({ type: 'along', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: 'nope' }] }))
  assert.deepEqual(strokeOf(d), { type: 'color', color: '#112233' })
  assert.deepEqual(strokeOf(validateDesign(raw({ type: 'along' }))), { type: 'color', color: '#000000' })
})

test('ops take an along stroke as an object or JSON text', async () => {
  const a = await run(fresh(), { op: 'add', type: 'path', props: { name: 'P', d: 'M0 0L50 50', stroke: { type: 'along', stops } } })
  assert.deepEqual(named(a.file, 'P').stroke, { type: 'along', stops })
  const text = JSON.stringify({ type: 'along', stops: [{ color: '#000000' }, { color: '#808080' }, { color: '#ffffff' }] })
  const b = await run(a.file, { op: 'set', layer: 'P', props: { stroke: text } })
  assert.deepEqual(named(b.file, 'P').stroke.stops.map((s: any) => s.offset), [0, 0.5, 1])
  const c = await run(fresh(), { op: 'add', type: 'rect', props: { name: 'R', stroke: { type: 'along', stops } } })
  assert.equal(named(c.file, 'R').stroke.type, 'along')
  await assert.rejects(run(a.file, { op: 'set', layer: 'P', props: { stroke: { type: 'along', stops: [{ color: '#000000' }] } } }), /two stops/)
})

test('ops refuse along on a fill, on text and on a connector', async () => {
  const base = await run(
    fresh(),
    { op: 'add', type: 'rect', props: { name: 'A' } }, { op: 'add', type: 'rect', props: { name: 'B' } },
    { op: 'add', type: 'text', props: { name: 'T', text: 'hi' } },
    { op: 'add', type: 'connector', props: { name: 'C', from: 'A', to: 'B' } }
  )
  const along = { type: 'along', stops }
  const refused = (op: AgentOp) => assert.rejects(run(base.file, op), (e: Error) => e.message === ALONG_ONLY_STROKES)
  await refused({ op: 'set', layer: 'A', props: { fill: along } })
  await refused({ op: 'set', layer: 'T', props: { stroke: along } })
  await refused({ op: 'set', layer: 'T', props: { fill: along } })
  await refused({ op: 'set', layer: 'C', props: { stroke: along } })
  await refused({ op: 'set', layer: 'T', props: { color: along } })
})

test('pasteStyle carries an along stroke to a path and skips it on text with a note', async () => {
  const s = await run(
    fresh(),
    { op: 'add', type: 'path', props: { name: 'Src', d: 'M0 0L50 50', stroke: { type: 'along', stops } } },
    { op: 'add', type: 'path', props: { name: 'Dst', d: 'M0 0L50 50' } },
    { op: 'add', type: 'text', props: { name: 'Words', text: 'hi', stroke: '#ff0000' } }
  )
  const p = await run(s.file, { op: 'pasteStyle', from: 'Src', layers: ['Dst', 'Words'] })
  assert.deepEqual(named(p.file, 'Dst').stroke, { type: 'along', stops })
  assert.notEqual(named(p.file, 'Words').stroke?.type, 'along')
  assert.equal(p.result.note, "Words can't take an along-stroke color, so its stroke was left as it was.")
  assert.equal(isAlongTarget(named(p.file, 'Dst'), 'stroke'), true)
  assert.equal(isAlongTarget(named(p.file, 'Dst'), 'fill'), false)
  assert.equal(isAlongTarget(named(p.file, 'Words'), 'stroke'), false)
})

test('read describes an along stroke plainly', async () => {
  const two = await run(fresh(), { op: 'add', type: 'path', props: { name: 'P', d: 'M0 0L50 50', stroke: { type: 'along', stops } } })
  const lines = ((await applyDesignOp(two.file, { op: 'read' }, { fonts: await measure() })).result as { layers: string[] }).layers
  assert.match(lines[0], /stroke #112233 to #ddeeff along it$/)
  const three = await run(two.file, { op: 'set', layer: 'P', props: { stroke: { type: 'along', stops: [{ color: '#112233' }, { color: '#808080' }, { color: '#ddeeff' }] } } })
  const l3 = ((await applyDesignOp(three.file, { op: 'read' }, { fonts: await measure() })).result as { layers: string[] }).layers
  assert.match(l3[0], /stroke #112233 to #ddeeff along it, 3 colors$/)
})

test('a hand-written along fill reads and draws as its first stop color', () => {
  const d = validateDesign(raw({ type: 'color', color: '#000000' }, { d: 'M0 0H100V50Z', fill: { type: 'along', stops } }))
  assert.equal((d.artboards[0].layers[0] as any).fill.type, 'along')
  const svg = designToSvg(d, d.artboards[0].id, { mode: 'export', assets: {}, fonts })
  assert.match(svg, /fill="#112233"/)
})

test('along keeps no angle, however it is written', () => {
  const big = { a: { b: { c: 'x'.repeat(5000) } } }
  for (const angle of [big, 'sideways', 1e300]) {
    const s = strokeOf(validateDesign(raw({ type: 'along', stops, angle })))
    assert.equal(s.type, 'along')
    assert.equal('angle' in s, false)
  }
})

test('a hand-written along on text and on a connector reads unchanged and draws as its first stop', async () => {
  const along = { type: 'along', stops }
  const design = JSON.parse(JSON.stringify(newDesign('instagram')))
  const base = { rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal' }
  design.artboards[0].layers = [
    { ...base, type: 'rect', id: 'a', name: 'A', x: 0, y: 0, width: 10, height: 10, fill: null, stroke: null },
    { ...base, type: 'rect', id: 'b', name: 'B', x: 100, y: 0, width: 10, height: 10, fill: null, stroke: null },
    { ...base, type: 'connector', id: 'c', name: 'C', x: 0, y: 0, width: 110, height: 10, from: { layer: 'a' }, to: { layer: 'b' }, route: 'straight', arrow: 'none', stroke: { type: 'along', stops: [{ offset: 0, color: '#aa0000' }, { offset: 1, color: '#00aa00' }] }, strokeWidth: 3 },
    {
      ...base, type: 'text', id: 't', name: 'T', x: 0, y: 50, width: 100, height: 30, mode: 'point', align: 'left', valign: 'top',
      runs: [{ text: 'hi', font: { family: 'Arial', weight: 400, style: 'normal' }, size: 20, color: along }], stroke: along, strokeWidth: 2
    }
  ]
  const d = validateDesign(design)
  const [, , c, t] = d.artboards[0].layers as any[]
  assert.equal(c.stroke.type, 'along')
  assert.deepEqual(t.runs[0].color, along)
  assert.deepEqual(t.stroke, along)
  const svg = designToSvg(d, d.artboards[0].id, { mode: 'export', assets: {}, fonts: await measure() })
  assert.match(svg, /#aa0000/)
  assert.doesNotMatch(svg, /#00aa00/)
  assert.match(svg, /#112233/)
  assert.doesNotMatch(svg, /#ddeeff/)
})

// ---------- drawing (task 2) ----------

/** What the shapes in 'designs without along paint render byte-identical' drew before along strokes were drawn. */
const BEFORE_ALONG = '6af91b3b105d755061f87cb1a91416a4d45e1ff60ce40b78f0697063d6efcfb7'

const B = { rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal' as const }
const along = (s = stops) => ({ type: 'along' as const, stops: s })
const pathLayer = (id: string, d: string, extra: Record<string, unknown> = {}): Layer =>
  ({ ...B, type: 'path', id, name: id, d, x: 10, y: 20, width: 100, height: 100, fill: null, stroke: along(), strokeWidth: 6, ...extra }) as Layer
const shape = (type: 'rect' | 'ellipse' | 'line', id: string, extra: Record<string, unknown> = {}): Layer =>
  ({ ...B, type, id, name: id, x: 30, y: 40, width: 200, height: 120, fill: null, stroke: along(), strokeWidth: 6, ...extra }) as Layer
function drawn(ls: Layer[], brushes?: BrushDef[], mode: 'export' | 'raster' = 'export', counts?: DrawCounts): string {
  const d = newDesign('instagram')
  d.artboards[0].layers = ls
  if (brushes) d.brushes = brushes
  return designToSvg(d, d.artboards[0].id, { mode, assets: {}, fonts, counts })
}
/** The colors of the pieces drawn for a layer, in order. */
const useColors = (svg: string, id: string): string[] =>
  [...svg.matchAll(new RegExp(`<use xlink:href="#ai-${id}-1" color="(#[0-9a-f]{6})"`, 'g'))].map(m => m[1])
const inkOf = (svg: string, id: string): string => new RegExp(`<g id="ai-${id}-1">(.*?)</g>`).exec(svg)?.[1] ?? ''
const pointsOf = (d: string): string[] => [...d.matchAll(/[ML](-?[\d.]+ -?[\d.]+)/g)].map(m => m[1])

test('pieces break at every stop and interpolate color at their middle', () => {
  const two = alongPieces([{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }], 40)
  assert.equal(two.length, 10)
  assert.equal(two[0].color, '#0d0d0d')
  assert.deepEqual([two[0].from, two[0].to, two[9].to], [0, 4, 40])
  const three = alongPieces([{ offset: 0, color: '#000000' }, { offset: 0.33, color: '#ff0000' }, { offset: 1, color: '#0000ff80' }], 40)
  assert.ok(three.some(p => Math.abs(p.to - 0.33 * 40) < 1e-9))
  for (let i = 1; i < three.length; i++) assert.equal(three[i].from, three[i - 1].to)
  assert.match(three[three.length - 1].color, /^#[0-9a-f]{6}8[0-9a-f]$/)
  assert.equal(alongColor([{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff00' }], 0.5), '#80808080')
})

test('a long stroke uses at most 64 pieces; a zero-length one uses one', () => {
  assert.equal(alongPieces(stops, 1e6).length, MAX_ALONG_PIECES)
  assert.equal(alongPieces(stops, 1e6).at(-1)!.to, 1e6)
  const many = Array.from({ length: 200 }, (_, i) => ({ offset: i / 199, color: i % 2 ? '#ffffff' : '#000000' }))
  assert.ok(alongPieces(many, 1e6).length <= MAX_ALONG_PIECES)
  assert.equal(alongPieces(stops, 0).length, 1)
  assert.equal(alongPieces(stops, NaN).length, 1)
  const svg = drawn([pathLayer('dot', 'M5 5L5 5', { cap: 'round' }), pathLayer('long', 'M0 0H100000'), shape('line', 'flat', { width: 0, height: 0 })])
  assert.doesNotMatch(svg, /NaN|Infinity/)
  assert.equal(useColors(svg, 'dot').length, 1)
  assert.equal(useColors(svg, 'long').length, MAX_ALONG_PIECES)
  assert.equal(useColors(svg, 'flat').length, 1)
})

test('adjacent slabs meet on the same cut edge', () => {
  const line = 'M0 0H100'
  const a = pointsOf(alongSlab(line, 0, 40, 5))
  const b = pointsOf(alongSlab(line, 40, 100, 5))
  assert.deepEqual([...new Set(a.filter(p => b.includes(p)))].sort(), ['40 -5', '40 5'])
  // the first piece reaches back past the start, the last on past the end
  assert.ok(a.includes('-5 5') && a.includes('-5 -5'))
  assert.ok(b.includes('105 5') && b.includes('105 -5'))
  const curve = 'M0 0C50 -80 100 80 150 0L150 60M200 0L260 0'
  const total = alongLength(curve)
  const cuts = [0, 37.3, 120, 186.7, total - 30, total]
  for (let i = 1; i + 1 < cuts.length; i++) {
    const before = pointsOf(alongSlab(curve, cuts[i - 1], cuts[i], 4))
    const after = pointsOf(alongSlab(curve, cuts[i], cuts[i + 1], 4))
    assert.ok(new Set(before.filter(p => after.includes(p))).size >= 2, `cut ${i}`)
  }
  assert.doesNotMatch(alongSlab(curve, 0, total, 4), /NaN/)
})

test('an along path, line, rect and ellipse draw one use per piece', () => {
  const ls = [pathLayer('p', 'M0 0C40 -40 80 40 120 0'), shape('line', 'l'), shape('rect', 'r', { radius: 12 }), shape('ellipse', 'e')]
  const svg = drawn(ls)
  for (const l of ls) {
    const pieces = alongPieces(stops, alongLength(alongCenterline(l)!))
    assert.ok(pieces.length > 10)
    assert.deepEqual(useColors(svg, l.id), pieces.map(p => p.color), l.id)
    assert.match(inkOf(svg, l.id), /stroke="currentColor"/)
  }
  // the rect's outline starts at the middle of its bottom edge and runs clockwise (left first)
  assert.match(alongCenterline(ls[2])!, /^M130 160L42 160/)
  // the pieces' clips count as paintings and their uses as elements, so an export cleans whole
  const counts: DrawCounts = { svg: 0, fragmentElements: 0, paints: 0 }
  const counted = drawn(ls, undefined, 'export', counts)
  assert.ok((counts.uses ?? 0) > 0)
  assert.deepEqual(cleanSvg(counted, exportLimits(counted, counts)).removed, [])
})

test('a dashed along stroke keeps its dasharray in the shared ink', () => {
  const svg = drawn([pathLayer('d', 'M0 0H200', { dash: [8, 4], cap: 'round' })])
  assert.match(inkOf(svg, 'd'), /stroke-dasharray="8 4" stroke-linecap="round"/)
  assert.equal((svg.match(/stroke-dasharray/g) ?? []).length, 1)
})

test('arrowheads take the color at their end', () => {
  const s3 = [{ offset: 0, color: '#aa0000' }, { offset: 0.5, color: '#00aa00' }, { offset: 1, color: '#0000aa' }]
  for (const l of [pathLayer('a', 'M0 0H200', { arrow: 'both', stroke: along(s3) }), shape('line', 'a', { arrow: 'both', stroke: along(s3) })]) {
    const svg = drawn([l])
    const fill = (id: string) => new RegExp(`<marker id="${id}"[^>]*><path d="[^"]+" fill="(#[0-9a-f]+)"/>`).exec(svg)?.[1]
    const start = /marker-start="url\(#([^)]+)\)"/.exec(svg)![1]
    const end = /marker-end="url\(#([^)]+)\)"/.exec(svg)![1]
    assert.equal(fill(start), '#aa0000')
    assert.equal(fill(end), '#0000aa')
    // each head is carried by its own unpainted copy, and the ink has none
    assert.doesNotMatch(svg, /marker-start="[^"]*" marker-end|marker-end="[^"]*" marker-start/)
    assert.doesNotMatch(inkOf(svg, 'a'), /marker/)
    assert.doesNotMatch(svg, /stroke="#/)
  }
})

test('an along stroke with inside alignment stays inside the shape', () => {
  const svg = drawn([shape('rect', 'in', { strokeAlign: 'inside', fill: { type: 'color', color: '#ffffff' } })])
  assert.equal(inkOf(svg, 'in'), '<rect x="30" y="40" width="200" height="120" fill="none" stroke="currentColor" stroke-width="12" clip-path="url(#c-in-1)"/>')
  assert.match(svg, /<clipPath id="c-in-1"><path d="M30 40L230 40L230 160L30 160L30 40Z"\/><\/clipPath>/)
  // the fill is drawn once, under the pieces
  assert.match(svg, /<g id="l-in"[^>]*><rect [^>]*fill="#ffffff"\/><use /)
})

test('a brushed along stroke places the brush outline per piece', () => {
  const taper: BrushDef = { id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  const art: BrushDef = { id: 'art', name: 'Art', kind: 'art', art: { d: 'M0 0H10V4H0Z', width: 10, height: 4 } }
  for (const def of [taper, art]) {
    const l = pathLayer('b', 'M0 0C50 -40 100 40 150 0', { brush: def.id, strokeWidth: 12 })
    const d = newDesign('instagram')
    d.brushes = [def]
    const outline = pathBrushOutline(d, l as Extract<Layer, { type: 'path' }>, undefined, 'b')!
    const svg = drawn([l], [def])
    assert.equal(inkOf(svg, 'b'), `<path d="${outline}" transform="translate(10 20)" fill="currentColor" fill-rule="nonzero"/>`)
    assert.deepEqual(useColors(svg, 'b'), alongPieces(stops, alongLength(alongCenterline(l)!)).map(p => p.color))
  }
})

test('designs without along paint render byte-identical', () => {
  const color = (c: string) => ({ type: 'color' as const, color: c })
  const taper: BrushDef = { id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  const ls = [
    pathLayer('p', 'M0 0C40 -40 80 40 120 0', { stroke: color('#123456'), arrow: 'both', dash: [4, 2] }),
    pathLayer('q', 'M0 0H50V50Z', { stroke: color('#654321'), strokeAlign: 'outside', fill: color('#00ff00') }),
    pathLayer('b', 'M0 0H100', { stroke: color('#abcdef'), brush: 'taper' }),
    shape('line', 'l', { stroke: color('#111111'), arrow: 'end' }),
    shape('rect', 'r', { stroke: { type: 'linear', stops }, strokeAlign: 'inside' }),
    shape('ellipse', 'e', { stroke: color('#22222280'), fill: color('#333333') })
  ]
  const out = drawn(ls, [taper]) + drawn(ls, [taper], 'raster')
  assert.equal(createHash('sha256').update(out).digest('hex'), BEFORE_ALONG)
  assert.doesNotMatch(out, /<use|currentColor/)
})

// ---------- fix round 1 ----------

test('a zero-length or very short along stroke is its first color', () => {
  const redBlue = along([{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }])
  const ls = [
    pathLayer('one', 'M5 5', { stroke: redBlue, cap: 'round' }),
    pathLayer('same', 'M5 5L5 5', { stroke: redBlue, cap: 'round' }),
    shape('line', 'flat', { width: 0, height: 0, stroke: redBlue, cap: 'round' }),
    pathLayer('short', 'M0 0H3', { stroke: redBlue })
  ]
  const svg = drawn(ls)
  for (const l of ls) assert.deepEqual(useColors(svg, l.id), ['#ff0000'], l.id)
  assert.doesNotMatch(svg, /#800080/)
  assert.equal(alongPieces(redBlue.stops, 0)[0].color, '#ff0000')
  assert.equal(alongPieces(redBlue.stops, 3)[0].color, '#ff0000')
})

test('a soft-edge along stroke reaches past the texture filter region, so no ink is clipped', () => {
  const soft: BrushDef = { id: 'soft', name: 'Soft', kind: 'soft-edge' }
  const bristle: BrushDef = { id: 'bristle', name: 'Bristle', kind: 'bristle' }
  for (const def of [soft, bristle]) {
    const svg = drawn([pathLayer('t', 'M0 0H200', { brush: def.id, strokeWidth: 30 })], [def])
    const f = /<filter id="bt-t-1" filterUnits="userSpaceOnUse" x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(svg)
    assert.ok(f, def.kind)
    // the filter region is in the path's own space; the slabs are in the layer's, where the path sits at (10, 20)
    const [fx, fy, fw, fh] = f!.slice(1).map(Number)
    const region = { x0: fx + 10, y0: fy + 20, x1: fx + fw + 10, y1: fy + fh + 20 }
    const slabs = [...svg.matchAll(/<clipPath id="ac-t-\d+"><path d="([^"]+)"\/>/g)].map(m => m[1])
    assert.ok(slabs.length > 10)
    const pts = slabs.flatMap(pointsOf).map(p => p.split(' ').map(Number))
    const xs = pts.map(p => p[0])
    const ys = pts.map(p => p[1])
    assert.ok(Math.min(...xs) <= region.x0 + 1e-6 && Math.max(...xs) >= region.x1 - 1e-6, `${def.kind} x`)
    assert.ok(Math.min(...ys) <= region.y0 + 1e-6 && Math.max(...ys) >= region.y1 - 1e-6, `${def.kind} y`)
    // and each piece reaches as far across the stroke as the texture does: half the width plus the texture's margin
    const first = pointsOf(slabs[0]).map(p => p.split(' ').map(Number))
    const across = Math.max(...first.map(p => Math.abs(p[1] - 20)))
    const margin = def.kind === 'soft-edge' ? 3 * 30 * 0.13 : Math.min(7, 30 * 0.14) / 2
    assert.ok(across >= 15 + margin - 1e-6, `${def.kind} across ${across}`)
  }
})

test('an exported along stroke places its ink with xlink:href', () => {
  const counts: DrawCounts = { svg: 0, fragmentElements: 0, paints: 0 }
  const svg = drawn([pathLayer('x', 'M0 0H200')], undefined, 'export', counts)
  const clean = cleanSvg(svg, exportLimits(svg, counts)).svg
  assert.match(clean, /<use xlink:href="#ai-x-1" color="#[0-9a-f]{6}" clip-path="url\(#ac-x-1\)"\/>/)
  assert.doesNotMatch(clean, /<use href=/)
})
