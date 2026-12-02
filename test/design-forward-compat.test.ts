import assert from 'node:assert/strict'
import { test } from 'node:test'
import JSZip from 'jszip'
import { designZipBytes, readDesignZip } from '../src/core/formats/design'
import { newDesign } from '../src/shared/design/model'
import { designToSvg, type RenderOptions } from '../src/shared/design/render'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'

const NOTE = "This design uses brushes or paints from a newer gauzzaDocs. They're drawn simply here and kept when you save."
const fonts = {} as RenderOptions['fonts']

const alongPaint = { type: 'swirl', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }], spin: { turns: 3 } }
const futureBrush = { id: 'future', name: 'Future', kind: 'hologram', depth: { layers: [1, 2, 3] } }

function raw(stroke: unknown, extra: Record<string, unknown> = {}) {
  const design = JSON.parse(JSON.stringify(newDesign('instagram')))
  design.artboards[0].layers = [{
    type: 'path', id: 'path', name: 'Path', d: 'M0 0H100', x: 10, y: 20, width: 100, height: 0,
    rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal',
    fill: null, stroke, strokeWidth: 10, ...extra
  }]
  return design
}

async function zipOf(design: unknown): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify(design))
  return zip.generateAsync({ type: 'uint8array' })
}

async function saved(bytes: Uint8Array): Promise<unknown> {
  const zip = await JSZip.loadAsync(bytes)
  return JSON.parse(await zip.files['design.json'].async('string'))
}

const svgOf = (design: ReturnType<typeof validateDesign>) => designToSvg(design, design.artboards[0].id, { mode: 'export', assets: {}, fonts })

test('an unknown paint type draws as its first stop color and round-trips', async () => {
  const input = raw(alongPaint)
  const file = await readDesignZip(await zipOf(input))
  const stroke = (file.design.artboards[0].layers[0] as { stroke: unknown }).stroke
  assert.equal((stroke as { type: string }).type, 'color')
  assert.equal((stroke as { color: string }).color, '#112233')
  assert.match(svgOf(file.design), /stroke="#112233"/)
  assert.deepEqual(file.notes?.filter(n => n === NOTE), [NOTE])
  const out = await saved(await designZipBytes(file))
  assert.equal(JSON.stringify((out as typeof input).artboards[0].layers[0].stroke), JSON.stringify(alongPaint))
  assert.equal(JSON.stringify(out), JSON.stringify(input))
})

test('an unknown paint falls back to its color field, then black', () => {
  const a = validateDesign(raw({ type: 'noise', color: '#abcdef' }))
  const b = validateDesign(raw({ type: 'noise', stops: [{ color: 'red' }] }))
  assert.equal((a.artboards[0].layers[0] as { stroke: { color: string } }).stroke.color, '#abcdef')
  assert.equal((b.artboards[0].layers[0] as { stroke: { color: string } }).stroke.color, '#000000')
})

test('an unknown brush kind draws as a plain stroke and round-trips', async () => {
  const input = raw({ type: 'color', color: '#000000' }, { brush: 'future' })
  input.brushes = [futureBrush]
  const plain = raw({ type: 'color', color: '#000000' })
  const notes: string[] = []
  const design = validateDesign(input, notes)
  assert.deepEqual(notes, [NOTE])
  assert.equal(design.brushes?.[0].unknownKind, true)
  assert.equal(svgOf(design), svgOf(validateDesign(plain)).replace(/<path /, '<path '))
  const file = await readDesignZip(await zipOf(input))
  const out = await saved(await designZipBytes(file))
  assert.equal(JSON.stringify(out), JSON.stringify(input))
})

test('the note is given once however many paints and brushes there are', () => {
  const input = raw(alongPaint, { fill: { type: 'sweep' } })
  input.brushes = [futureBrush, { ...futureBrush, id: 'future2' }]
  const notes: string[] = []
  validateDesign(input, notes)
  assert.deepEqual(notes, [NOTE])
})

test('setting a new stroke paint drops the unknown original', async () => {
  const file = await readDesignZip(await zipOf(raw(alongPaint)))
  const done = await applyDesignOp(file, { op: 'set', layer: 'path', props: { stroke: '#00ff00' } }, {})
  const stroke = (done.file!.design.artboards[0].layers[0] as { stroke: Record<string, unknown> }).stroke
  assert.deepEqual(stroke, { type: 'color', color: '#00ff00' })
  const out = await saved(await designZipBytes(done.file!)) as ReturnType<typeof raw>
  assert.deepEqual(out.artboards[0].layers[0].stroke, { type: 'color', color: '#00ff00' })
})

test('an unrelated op keeps the unknown paint and its original as written', async () => {
  const input = raw(alongPaint)
  const file = await readDesignZip(await zipOf(input))
  const done = await applyDesignOp(file, { op: 'set', layerIds: ['path'], props: { opacity: 0.5 } }, {})
  const out = await saved(await designZipBytes(done.file!)) as ReturnType<typeof raw>
  assert.equal(JSON.stringify(out.artboards[0].layers[0].stroke), JSON.stringify(alongPaint))
})

test('brush list shows an unknown kind without its flag leaking, and it cannot be renamed', async () => {
  const input = raw({ type: 'color', color: '#000000' })
  input.brushes = [futureBrush]
  const file = await readDesignZip(await zipOf(input))
  const listed = await applyDesignOp(file, { op: 'brush', action: 'list' }, {})
  const row = (listed.result as { brushes: { id: string; unknownKind?: boolean }[] }).brushes.find(b => b.id === 'future')
  assert.equal(row?.unknownKind, true)
  await assert.rejects(applyDesignOp(file, { op: 'brush', action: 'rename', id: 'future', name: 'New' }, {}), /newer gauzzaDocs/)
})

test('known paints and brushes are unaffected', async () => {
  const input = raw({ type: 'linear', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#445566' }] }, { brush: 'taper' })
  input.brushes = [{ id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }]
  const notes: string[] = []
  const design = validateDesign(input, notes)
  assert.deepEqual(notes, [])
  assert.equal(design.brushes?.[0].unknownKind, undefined)
  assert.equal(JSON.stringify(design.artboards[0].layers[0]), JSON.stringify(input.artboards[0].layers[0]))
  const file = await readDesignZip(await zipOf(input))
  assert.equal(JSON.stringify(await saved(await designZipBytes(file))), JSON.stringify(input))
})

const ASSET = 'assets/' + 'ab'.repeat(32) + '.png'
const ASSET2 = 'assets/' + 'cd'.repeat(32) + '.png'

async function zipWith(design: unknown, assets: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify(design))
  for (const [name, text] of Object.entries(assets)) zip.file(name, text)
  return zip.generateAsync({ type: 'uint8array' })
}

test('an asset only a kept unknown paint points to is saved with it', async () => {
  const input = raw({ type: 'pattern', image: { src: ASSET, tile: 4 } })
  const file = await readDesignZip(await zipWith(input, { [ASSET]: 'pixels' }))
  assert.ok(file.assets[ASSET])
  const bytes = await designZipBytes(file)
  const zip = await JSZip.loadAsync(bytes)
  assert.equal(await zip.files[ASSET]?.async('string'), 'pixels')
  assert.equal(JSON.stringify(await saved(bytes)), JSON.stringify(input))
})

test('an asset only a kept unknown-kind brush points to is saved with it', async () => {
  const input = raw({ type: 'color', color: '#000000' })
  input.brushes = [{ ...futureBrush, texture: { file: ASSET2 } }]
  const file = await readDesignZip(await zipWith(input, { [ASSET2]: 'brushpixels' }))
  const zip = await JSZip.loadAsync(await designZipBytes(file))
  assert.equal(await zip.files[ASSET2]?.async('string'), 'brushpixels')
})

test('an asset path in a newer paint with no asset in the file does not stop saving', async () => {
  const input = raw({ type: 'pattern', image: { src: ASSET } })
  const file = await readDesignZip(await zipOf(input))
  const bytes = await designZipBytes(file)
  assert.equal(JSON.stringify(await saved(bytes)), JSON.stringify(input))
})

test('a known color paint read with an unknown field does not keep it as a newer paint', async () => {
  const input = raw({ type: 'color', color: '#123456', unknown: { type: 'swirl', stops: [] } })
  const file = await readDesignZip(await zipOf(input))
  const stroke = (file.design.artboards[0].layers[0] as { stroke: Record<string, unknown> }).stroke
  assert.equal(stroke.unknown, undefined)
  const out = await saved(await designZipBytes(file)) as ReturnType<typeof raw>
  assert.deepEqual(out.artboards[0].layers[0].stroke, { type: 'color', color: '#123456' })
})
