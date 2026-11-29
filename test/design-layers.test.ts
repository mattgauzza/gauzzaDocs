import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Layer } from '../src/shared/design/types'
import { rowFlags, sharedValue } from '../src/renderer/src/design/layerRows'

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
