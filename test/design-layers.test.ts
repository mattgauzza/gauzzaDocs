import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import { applyDesignOp } from '../src/shared/ops/design'
import type { Layer } from '../src/shared/design/types'
import { opacityEdit, rowFlags, sharedValue } from '../src/renderer/src/design/layerRows'

const layer: Layer = {
  id: 'rect', name: 'Rectangle', type: 'rect', visible: true, locked: false, opacity: 0.5,
  blend: 'normal', x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1
}
const opacityOf = (l: Layer) => l.opacity

test('a hidden layer always shows its eye', () => {
  assert.deepEqual(rowFlags({ ...layer, visible: false }), { eye: 'shown', lock: 'hover' })
})

test('a locked layer always shows its lock', () => {
  assert.deepEqual(rowFlags({ ...layer, locked: true }), { eye: 'hover', lock: 'shown' })
})

test('a visible unlocked layer shows both controls on hover', () => {
  assert.deepEqual(rowFlags(layer), { eye: 'hover', lock: 'hover' })
})

test('matching values are shared across the selection', () => {
  assert.equal(sharedValue([layer, { ...layer, id: 'other' }], opacityOf), 0.5)
})

test('different values are mixed across the selection', () => {
  assert.equal(sharedValue([layer, { ...layer, id: 'other', opacity: 1 }], opacityOf), 'mixed')
  assert.equal(sharedValue([layer, { ...layer, id: 'other', blend: 'multiply' }], l => l.blend), 'mixed')
})

test('no selected layers have no shared value', () => {
  assert.equal(sharedValue([], opacityOf), null)
})

test('entering 100 changes an opacity just short of 1', () => {
  assert.equal(opacityEdit('100', 0.99999), 1)
  assert.equal(opacityEdit('100', 1), null)
  assert.equal(opacityEdit(null, 0.99999), null)
})


test('one apply sets opacity and blend on more than a thousand layers by id', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  board.layers = Array.from({ length: 1002 }, (_, i) => ({ ...layer, id: `rect-${i}` }))
  const layerIds = board.layers.slice(0, 1001).map(l => l.id)
  const result = await applyDesignOp({ design, assets: {} }, {
    op: 'apply', artboard: board.id, ops: [{ op: 'set', layerIds, props: { opacity: 0.25, blend: 'screen' } }]
  }, {})
  assert.equal(result.summary, 'set opacity and blend on 1001 layers')
  const changed = result.file!.design.artboards[0].layers
  assert.ok(changed.slice(0, 1001).every(l => l.opacity === 0.25 && l.blend === 'screen'))
  assert.deepEqual(changed[1001], board.layers[1001])
})

test('setting by layer ids refuses a missing id even when it matches a layer name', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  board.layers = [layer]
  await assert.rejects(applyDesignOp({ design, assets: {} }, {
    op: 'apply', artboard: board.id, ops: [{ op: 'set', layerIds: [layer.id, layer.name], props: { opacity: 0.25 } }]
  }, {}), /No layer with id "Rectangle"/)
  assert.equal(board.layers[0].opacity, 0.5)
})

test('setting by layer ids rejects malformed targets, incompatible options and unrelated properties', async () => {
  const design = newDesign('logo')
  design.artboards[0].layers = [layer]
  const file = { design, assets: {} }
  for (const layerIds of [[], [layer.id, ''], [layer.id, 1], layer.id]) {
    await assert.rejects(applyDesignOp(file, { op: 'set', layerIds, props: { opacity: 0.25 } }, {}), /nonempty list of layer ids/)
  }
  for (const option of [{ layer: layer.id }, { part: 'Part' }, { allArtboards: true }]) {
    await assert.rejects(applyDesignOp(file, { op: 'set', layerIds: [layer.id], props: { opacity: 0.25 }, ...option }, {}), /can't also use/)
  }
  await assert.rejects(applyDesignOp(file, { op: 'set', layerIds: [layer.id], props: { x: 5 } }, {}), /takes opacity or blend/)
})
