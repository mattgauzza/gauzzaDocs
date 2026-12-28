import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applySheetOp, toCell } from '../src/shared/ops/sheet'
import { editProblem, hiddenRows, listValues, makePivot, reorder } from '../src/shared/sheet/data'
import { parseRange } from '../src/shared/sheet/address'
import { makeAxis } from '../src/renderer/src/sheet/layout'
import type { Sheet } from '../src/shared/types'

function sample(): Sheet {
  return { name: 'Orders', cells: {
    A1: { v: 'Item' }, B1: { v: 'Units' }, C1: { v: 'Team' },
    A2: { v: 'Pear' }, B2: { v: 10 }, C2: { v: 'East' },
    A3: { v: 'Apple' }, B3: { v: 2 }, C3: { v: 'West' },
    A4: { v: 'Pear' }, B4: { v: 10 }, C4: { v: 'East' }
  } }
}
const g = parseRange('A1:C4')!

test('sort moves records, adjusts relative references and keeps the header and adjacent columns', () => {
  const s = sample()
  s.cells.C2 = { f: 'B2*$B$2', v: 100, s: { b: true } }
  s.cells.D2 = { v: 'fixed' }
  reorder(s, g, 1, 'asc', true)
  assert.equal(s.cells.A1.v, 'Item')
  assert.equal(s.cells.A2.v, 'Apple')
  assert.equal(s.cells.C3.f, 'B3*$B$2')
  assert.equal(s.cells.C3.s?.b, true)
  assert.equal(s.cells.D2.v, 'fixed')
  reorder(s, g, 0, 'desc', true)
  assert.equal(s.cells.A4.v, 'Apple')
  s.merges = ['B2:C2']
  assert.throws(() => reorder(s, g, 1, 'asc', true), /Unmerge/)
})

test('duplicates are compared across the range, leaving other columns alone', () => {
  const s = sample()
  s.cells.D4 = { v: 'kept' }
  assert.equal(reorder(s, g, 0, 'unique', true), 1)
  assert.equal(s.cells.A4, undefined)
  assert.equal(s.cells.D4.v, 'kept')
})

test('manual and filtered rows stay distinct and keyboard hit testing skips zero height', () => {
  const s = sample()
  s.hiddenRows = [1]
  s.autoFilter = 'A1:C4'
  s.filters = { 2: ['East'] }
  const hidden = hiddenRows(s)
  assert.deepEqual([...hidden], [1, 2])
  const rows = makeAxis(6, 21, { 1: 50 }, hidden)
  assert.equal(rows.at(21), 3)
  assert.equal(rows.size(1), 0)
  delete s.filters
  assert.deepEqual([...hiddenRows(s)], [1])
  s.hiddenCols = [2]
  s.filters = { 2: ['West'] }
  const next = applySheetOp({ sheets: [s] }, { op: 'insertCols', at: 2, count: 1 }).workbook!.sheets[0]
  assert.deepEqual(next.hiddenCols, [3])
  assert.equal(next.autoFilter, 'A1:D4')
  assert.deepEqual(next.filters, { 3: ['West'] })
})

test('validation and checkboxes survive typing, clearing and agent edits', () => {
  const s = sample()
  s.cells.D1 = { validation: { type: 'list', formulae: ['"Open,Done"'] } }
  s.cells.D2 = { checkbox: true, v: false }
  assert.deepEqual(listValues(toCell('Open', s.cells.D1), s), ['Open', 'Done'])
  const set = (v: string) => applySheetOp({ sheets: [s] }, { op: 'set', cells: { D1: v, D2: true } }).workbook!.sheets[0]
  assert.throws(() => set('Other'), /list/)
  const next = set('Done')
  assert.equal(next.cells.D2.checkbox, true)
  assert.ok(toCell(null, next.cells.D1)?.validation)
})

test('protected ranges reject partial writes, blank-cell edits and structural changes', () => {
  const s = sample()
  s.protection = { ranges: ['B2:D3'] }
  const wb = { sheets: [s] }
  assert.throws(() => applySheetOp(wb, { op: 'set', cells: { A2: 1, B2: 4 } }), /protected/)
  assert.equal(s.cells.A2.v, 'Pear')
  assert.ok(editProblem(s, { ...s, cells: { ...s.cells, D2: { v: 'blocked' } } }))
  assert.throws(() => applySheetOp(wb, { op: 'deleteRows', at: 2, count: 1 }), /Unprotect/)
  s.protection = { sheet: true }
  s.cells.A2.s = { locked: false }
  assert.equal(applySheetOp(wb, { op: 'set', cells: { A2: 'Plum' } }).workbook!.sheets[0].cells.A2.v, 'Plum')
})

test('pivot groups by two dimensions and recomputes a fresh summary', () => {
  const s = sample()
  const pivot = { source: s.name, range: 'A1:C4', row: 0, column: 2, value: 1, aggregate: 'Sum' as const }
  const out = makePivot(s, pivot, 'Summary')
  assert.equal(out.cells.B1.v, 'East')
  assert.equal(out.cells.B2.v, 20)
  assert.equal(out.cells.C3.v, 2)
  s.cells.B2.v = 6
  assert.equal(makePivot(s, { ...pivot, aggregate: 'Average' }, 'Summary').cells.B2.v, 8)
  assert.equal(out.cells.B2.v, 20)
})

test('dropdown sources move with inserted columns without mutating the old rule', () => {
  const s = sample()
  s.cells.D2 = { validation: { type: 'list', formulae: ['$A$2:$A$4'] } }
  const after = applySheetOp({ sheets: [s] }, { op: 'insertCols', at: 1, count: 1 }).workbook!.sheets[0]
  assert.deepEqual(after.cells.E2.validation?.formulae, ['$B$2:$B$4'])
  assert.deepEqual(listValues(after.cells.E2, after), ['Pear', 'Apple'])
  assert.deepEqual(s.cells.D2.validation?.formulae, ['$A$2:$A$4'])
})

test('numeric validation requires a value in range and honors integer-only rules', () => {
  const s = sample()
  s.cells.D2 = { validation: { type: 'whole', operator: 'between', formulae: [1, 10], showErrorMessage: true } }
  const set = (v: number) => applySheetOp({ sheets: [s] }, { op: 'set', cells: { D2: v } })
  assert.throws(() => set(42), /whole number/)
  assert.throws(() => set(2.5), /whole number/)
  assert.equal(set(10).workbook?.sheets[0].cells.D2.v, 10)
})
