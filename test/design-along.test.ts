import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { designToSvg, type RenderOptions } from '../src/shared/design/render'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'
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
