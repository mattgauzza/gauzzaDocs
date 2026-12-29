import assert from 'node:assert/strict'
import { test } from 'node:test'
import { paneParts, sourceStands } from '../src/renderer/src/sheet/CopyOutline'
import type { Cell } from '../src/shared/types'

test('copied cells keep their outline until they are edited or moved', () => {
  const cells: Record<string, Cell> = { A1: { v: 1 }, B1: { v: 2 } }
  const clip = { sourceRows: [0, 1], sourceCols: [0, 1], cells: [[cells.A1, cells.B1], [undefined, undefined]] }
  assert.ok(sourceStands(cells, clip))
  assert.ok(sourceStands({ ...cells, D4: { v: 'elsewhere' } }, clip))
  assert.ok(!sourceStands({ ...cells, B1: { v: 3 } }, clip), 'edited')
  assert.ok(!sourceStands({ ...cells, A2: { v: 3 } }, clip), 'a blank cell filled in')
  assert.ok(!sourceStands({ A2: cells.A1, B2: cells.B1 }, clip), 'a row inserted above')
})

test('an outline across frozen rows and columns is drawn once in each pane, with no line where the panes meet', () => {
  const g = { r1: 0, c1: 0, r2: 3, c2: 3 }
  assert.deepEqual(paneParts(g, 0, 0), [{ pane: 'body', g, open: '' }])
  assert.deepEqual(paneParts(g, 1, 2), [
    { pane: 'corner', g: { r1: 0, r2: 0, c1: 0, c2: 1 }, open: 'br' },
    { pane: 'top', g: { r1: 0, r2: 0, c1: 2, c2: 3 }, open: 'bl' },
    { pane: 'left', g: { r1: 1, r2: 3, c1: 0, c2: 1 }, open: 'tr' },
    { pane: 'body', g: { r1: 1, r2: 3, c1: 2, c2: 3 }, open: 'tl' }
  ])
  assert.deepEqual(paneParts({ r1: 0, c1: 0, r2: 0, c2: 0 }, 1, 1).map(p => p.pane + p.open), ['corner'])
})
