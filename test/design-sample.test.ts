import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleRegion } from '../src/shared/design/sample'
import { isReadOp } from '../src/shared/ops/readOps'

test('artboard sampling accepts a pixel or a bounded integer region', () => {
  assert.deepEqual(sampleRegion({ x: '0', y: 7 }), { x: 0, y: 7, width: 1, height: 1 })
  assert.deepEqual(sampleRegion({ x: 2, y: '3', width: '1024', height: 1024 }),
    { x: 2, y: 3, width: 1024, height: 1024 })
  assert.ok(isReadOp({ op: 'sampleDrawing' }))
})

test('artboard sampling rejects missing or invalid coordinates and oversized regions', () => {
  for (const x of [undefined, null, '', false, -1, 0.25, '2px', Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => sampleRegion({ x, y: 0 }), /x must be an integer/)
  }
  assert.throws(() => sampleRegion({ x: 0, y: 0, width: 0 }), /width must be an integer/)
  assert.throws(() => sampleRegion({ x: 0, y: 0, width: 1025, height: 1024 }), /1,048,576/)
})
