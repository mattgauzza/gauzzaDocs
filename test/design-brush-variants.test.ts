import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_ART_VARIANTS, checkBrush, parseBrushFile, sameBrush } from '../src/shared/design/brushes'
import { artVariant, pathBrushOutline, strokeOutline } from '../src/shared/design/brush'
import { seedOf } from '../src/shared/design/brushTexture'
import { newDesign } from '../src/shared/design/model'
import { LayerReuse } from '../src/shared/design/reuse'
import { designToParts, designToSvg, type RenderOptions } from '../src/shared/design/render'
import { validateDesign } from '../src/shared/design/validate'
import type { BrushDef, Design, Layer } from '../src/shared/design/types'

const shapes = [
  { d: 'M0 0H10V10H0Z', width: 10, height: 10 },
  { d: 'M0 0H10V6H0Z', width: 10, height: 6 },
  { d: 'M0 0L10 5L0 10Z', width: 10, height: 10 },
  { d: 'M0 2H10V8H0Z', width: 10, height: 10 }
]
const plain: BrushDef = { id: 'stamp', name: 'Stamp', kind: 'art', art: shapes[0] }
const varied: BrushDef = { id: 'stamp', name: 'Stamp', kind: 'art', art: { ...shapes[0], variants: shapes.slice(1) } }

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const stroke = (id: string, more: Partial<Layer> = {}): Layer & { type: 'path' } =>
  ({ ...base, id, name: id, type: 'path', d: 'M0 0H100', x: 0, y: 0, width: 100, height: 0, stroke: { type: 'color', color: '#000000' }, strokeWidth: 10, brush: 'stamp', ...more }) as Layer & { type: 'path' }

const fonts = {} as RenderOptions['fonts']
const opts = (mode: RenderOptions['mode']): RenderOptions => ({ mode, assets: {}, fonts })
const outlines = (svg: string): string[] => [...svg.matchAll(/<path[^>]*? d="([^"]+)"/g)].map(m => m[1])

function designOf(brush: BrushDef, layers: Layer[]): Design {
  const design = newDesign('instagram')
  design.artboards[0].layers = layers
  design.brushes = [brush]
  return design
}

test('an art brush without variants draws exactly as before', () => {
  assert.deepEqual(checkBrush(plain), plain)
  assert.equal('variants' in (checkBrush({ ...plain, art: { ...plain.art, variants: [] } }) as BrushDef).art!, false)
  assert.equal(JSON.stringify(checkBrush(plain)), JSON.stringify(plain))
  const layer = stroke('a')
  const design = designOf(plain, [layer])
  assert.equal(pathBrushOutline(design, layer), strokeOutline(layer.d, plain, 10))
  assert.ok(designToSvg(design, design.artboards[0].id, opts('export')).includes(strokeOutline(layer.d, plain, 10)))
})

test('seedOf is the grain hash: start 17, times 31 plus each character, unsigned', () => {
  assert.equal(seedOf(''), 17)
  assert.equal(seedOf('a'), 17 * 31 + 97)
  assert.ok(seedOf('a long layer id with many characters in it') >= 0)
})

test('variants are picked from the layer id, the same every time', () => {
  const layer = stroke('wave')
  const design = designOf(varied, [layer])
  const first = designToSvg(design, design.artboards[0].id, opts('export'))
  assert.equal(designToSvg(design, design.artboards[0].id, opts('export')), first)
  const again = JSON.parse(JSON.stringify(design)) as Design
  assert.equal(designToSvg(again, again.artboards[0].id, opts('export')), first)
  const picked = artVariant(varied, 'wave')
  assert.equal(picked, [varied.art!, ...varied.art!.variants!][seedOf('wave') % 4])
  assert.equal(pathBrushOutline(design, layer), strokeOutline(layer.d, { ...varied, art: picked }, 10))
})

test('different layers spread across the variants', () => {
  const counts = new Map<string, number>()
  for (let i = 0; i < 200; i++) {
    const d = artVariant(varied, `layer-${i}`).d
    counts.set(d, (counts.get(d) ?? 0) + 1)
  }
  assert.equal(counts.size, 4)
  for (const n of counts.values()) assert.ok(n >= 20, `a shape was used only ${n} times`)
})

test('editor reuse and export pick the same variant', () => {
  const layers = ['one', 'two', 'three', 'four', 'five', 'six'].map(id => stroke(id))
  const design = designOf(varied, layers)
  const board = design.artboards[0].id
  const exported = designToSvg(design, board, opts('export'))
  const reuse = new LayerReuse()
  const raster = designToSvg(design, board, { ...opts('raster'), reuse })
  assert.deepEqual(outlines(raster), outlines(exported))
  const cached = designToParts(design, board, { ...opts('raster'), reuse })
  assert.deepEqual(outlines(cached.layers.map(l => l.html).join('')), outlines(exported))
  for (const l of layers) assert.ok(exported.includes(pathBrushOutline(design, l as Layer & { type: 'path' })!))
})

test('instances pick a variant by their prefixed layer id, in the editor and in export', () => {
  const design = designOf(varied, [])
  design.components = [{ id: 'c', name: 'C', root: { ...base, id: 'root', name: 'root', type: 'group', x: 0, y: 0, width: 100, height: 20, children: [stroke('inner')] } }]
  design.artboards[0].layers = Array.from({ length: 24 }, (_, i) =>
    ({ ...base, id: `i${i}`, name: `i${i}`, type: 'instance', component: 'c', overrides: {}, x: 0, y: i * 20, width: 100, height: 20 }) as Layer)
  const board = design.artboards[0].id
  const exported = designToSvg(design, board, opts('export'))
  const reuse = new LayerReuse()
  designToSvg(design, board, { ...opts('raster'), reuse })
  const again = designToSvg(design, board, { ...opts('raster'), reuse })
  assert.deepEqual(outlines(again), outlines(exported))
  assert.ok(new Set(outlines(exported)).size > 1, 'every instance drew the same shape')
})

test('more than 8 variants or too much path is refused with a note', () => {
  const many = (n: number): BrushDef => ({ ...plain, art: { ...plain.art!, variants: Array.from({ length: n }, () => shapes[1]) } })
  assert.equal(typeof checkBrush(many(MAX_ART_VARIANTS + 1)), 'string')
  assert.equal(typeof checkBrush(many(MAX_ART_VARIANTS)), 'object')
  const long = 'M0 0H10V10H0Z' + 'M0 0H1V1H0Z'.repeat(4000)
  const heavy: BrushDef = { ...plain, art: { ...plain.art!, d: long, variants: [{ ...shapes[1], d: long }, { ...shapes[2], d: long }] } }
  assert.equal(typeof checkBrush(heavy), 'string')
  assert.equal(typeof checkBrush({ ...plain, art: { ...plain.art!, variants: [{ ...shapes[1], width: 0 }] } }), 'string')
  assert.equal(typeof checkBrush({ ...plain, art: { ...plain.art!, variants: 'x' } }), 'string')
})

test('a brush file with too many variants is skipped with a note', async () => {
  const bad = { ...plain, id: 'bad', art: { ...plain.art!, variants: Array.from({ length: 9 }, () => shapes[1]) } }
  const file = await parseBrushFile('pack.gbrush', JSON.stringify({ format: 1, brushes: [varied, bad] }), {})
  assert.deepEqual(file.brushes, [varied])
  assert.equal(file.notes.length, 1)
  assert.match(file.notes[0], /Brush bad was skipped.*at most 8 variants/)
})

test('sameBrush tells brushes apart by their variants', () => {
  assert.equal(sameBrush(varied, JSON.parse(JSON.stringify(varied))), true)
  assert.equal(sameBrush(plain, varied), false)
  assert.equal(sameBrush(varied, { ...varied, art: { ...varied.art!, variants: shapes.slice(2) } }), false)
})

test('a saved design keeps variants through reading, and a plain art brush reads back unchanged', () => {
  const notes: string[] = []
  const design = designOf(varied, [stroke('a')])
  design.brushes = [varied, { ...plain, id: 'plain' }]
  const read = validateDesign(JSON.parse(JSON.stringify(design)), notes)
  assert.deepEqual(notes, [])
  assert.deepEqual(read.brushes, design.brushes)
  assert.equal('variants' in read.brushes![1].art!, false)
})
