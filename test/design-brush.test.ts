import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BUILTIN_BRUSHES, checkBrush } from '../src/shared/design/brushes'

test('all six built-in brushes pass definition validation', () => {
  assert.deepEqual(BUILTIN_BRUSHES.map(b => b.id), ['taper', 'pressure-taper', 'calligraphy', 'marker', 'ribbon', 'dry-brush'])
  for (const b of BUILTIN_BRUSHES) assert.deepEqual(checkBrush(b), b)
})

test('art needs complete SVG path data and positive box dimensions', () => {
  const art = { id: 'art', name: 'Art', kind: 'art', art: { d: 'M0 0a2 2 0 011 1L0 2z', width: 10, height: 10 } }
  assert.deepEqual(checkBrush(art), art)
  for (const d of ['nope', 'M0 0L2', 'M0 0L2 2L', 'M0 0L2 2,', 'M0 0L2 2z' + ' '.repeat(100000)]) {
    assert.equal(typeof checkBrush({ ...art, art: { ...art.art, d } }), 'string')
  }
  assert.equal(typeof checkBrush({ ...art, art: { ...art.art, width: 0 } }), 'string')
})

test('calligraphy rejects roundness below the minimum', () => {
  const b = { id: 'nib', name: 'Nib', kind: 'calligraphic', nib: { angle: 90, roundness: 0.05 } }
  assert.deepEqual(checkBrush(b), b)
  assert.equal(typeof checkBrush({ ...b, nib: { ...b.nib, roundness: 0 } }), 'string')
})


test('none is reserved for clearing a brush', () => {
  const taper = { id: 'none', name: 'Custom taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  assert.equal(checkBrush(taper), 'The brush id "none" is reserved for clearing a brush.')
  assert.deepEqual(checkBrush({ ...taper, id: 'None' }), { ...taper, id: 'None' })
})
