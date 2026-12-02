import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'
import type { GroupLayer } from '../src/shared/ops/designLayers'
import { applyDesignOp } from '../src/shared/ops/design'
import { keepUnchanged } from '../src/shared/ops/keepUnchanged'

const base = { visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 } as const
const path = (id: string): Layer => ({ ...base, id, name: id, type: 'path', d: 'M0 0L9 9', stroke: { type: 'color', color: '#000000' } })

// a rect, a group G holding two paths, and a text
function fileWith3Layers(): DesignFile {
  const design = newDesign('instagram')
  design.artboards[0].layers = [
    { ...base, id: 'R', name: 'Rect', type: 'rect', fill: { type: 'color', color: '#ff0000' } },
    { ...base, id: 'G', name: 'Group', type: 'group', children: [path('P1'), path('P2')] },
    {
      ...base, id: 'T', name: 'Text', type: 'text', mode: 'point', align: 'left', valign: 'top',
      runs: [{ text: 'Hi', size: 12, font: { family: 'Arial', weight: 400, style: 'normal' } }]
    }
  ]
  return { design, assets: {} }
}

test('adding one path keeps every other layer object', async () => {
  const file = fileWith3Layers()
  const r = await applyDesignOp(file, { op: 'add', type: 'path', parent: 'G', props: { name: 'New', points: [[0, 0], [9, 9]], stroke: '#000', fill: 'none' } })
  const [rect0, g0, text0] = file.design.artboards[0].layers
  const [rect1, g1, text1] = r.file!.design.artboards[0].layers
  assert.equal(rect1, rect0)
  assert.equal(text1, text0)
  assert.notEqual(g1, g0)
  assert.equal((g1 as GroupLayer).children.length, 3)
  assert.equal((g1 as GroupLayer).children[0], (g0 as GroupLayer).children[0])
  assert.equal((g1 as GroupLayer).children[1], (g0 as GroupLayer).children[1])
  assert.equal(r.file!.design.brushes, file.design.brushes)
  assert.equal(r.file!.design.components, file.design.components)
})

test('an edit that leaves the assets alone keeps the asset map itself', async () => {
  const file = { ...fileWith3Layers(), assets: { 'assets/a.png': new Uint8Array([1, 2, 3]) } }
  const r = await applyDesignOp(file, { op: 'add', type: 'path', parent: 'G', props: { name: 'New', points: [[0, 0], [9, 9]], stroke: '#000', fill: 'none' } })
  assert.equal(r.file!.assets, file.assets)
})

test('a set on one layer replaces only that layer and its ancestors', async () => {
  const file = fileWith3Layers()
  const r = await applyDesignOp(file, { op: 'set', layer: 'P2', props: { opacity: 0.5 } })
  const a0 = file.design.artboards[0]
  const a1 = r.file!.design.artboards[0]
  assert.notEqual(r.file!.design, file.design)
  assert.notEqual(a1, a0)
  assert.equal(a1.layers[0], a0.layers[0])
  assert.equal(a1.layers[2], a0.layers[2])
  const g0 = a0.layers[1] as GroupLayer
  const g1 = a1.layers[1] as GroupLayer
  assert.notEqual(g1, g0)
  assert.equal(g1.children[0], g0.children[0])
  assert.notEqual(g1.children[1], g0.children[1])
  assert.equal(g1.children[1].opacity, 0.5)
})

test('a style change replaces styles but keeps layers', async () => {
  const file = fileWith3Layers()
  const r = await applyDesignOp(file, { op: 'style', color: 'Brand=#112233' })
  const d1 = r.file!.design
  assert.notEqual(d1.styles, file.design.styles)
  assert.deepEqual(d1.styles.colors.map(c => c.name), ['Brand'])
  assert.equal(d1.artboards[0], file.design.artboards[0])
  assert.equal(d1.artboards[0].layers[1], file.design.artboards[0].layers[1])
})

test('a reorder makes a new layer array but keeps the layer objects', async () => {
  const file = fileWith3Layers()
  const r = await applyDesignOp(file, { op: 'move', layer: 'R', to: 'front' })
  const l0 = file.design.artboards[0].layers
  const l1 = r.file!.design.artboards[0].layers
  assert.notEqual(l1, l0)
  assert.deepEqual(l1.map(l => l.id), ['G', 'T', 'R'])
  assert.equal(l1[0], l0[1])
  assert.equal(l1[1], l0[2])
  assert.equal(l1[2], l0[0])
})

test('equality handles typed arrays and returns the original when nothing differs', () => {
  const before = newDesign('instagram')
  before.artboards[0].layers = [{ ...base, id: 'I', name: 'Img', type: 'image', asset: 'a' }]
  const clone = structuredClone(before)
  assert.equal(keepUnchanged(before, clone), before)
  const changed = structuredClone(before)
  changed.artboards[0].layers[0].x = 5
  const out = keepUnchanged(before, changed)
  assert.notEqual(out, before)
  assert.equal(out.styles, before.styles)
})
