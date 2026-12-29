import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applySheetOp } from '../src/shared/ops/sheet'
import { recalc } from '../src/shared/sheet/formula'
import type { Workbook } from '../src/shared/types'

const set = (w: Workbook, cells: Record<string, unknown>) => applySheetOp(w, { op: 'set', cells }).workbook!
const sheet = (cells: Record<string, unknown>) => set({ sheets: [{ name: 'Data', cells: {} }] }, cells)
const values = (w: Workbook, ...addresses: string[]) => addresses.map(a => w.sheets[0].cells[a]?.v)
const data = { A2: 'pear', A3: 'apple', A4: 'pear', A5: 'pear', B2: 4, B3: 7, B4: 1, B5: 4 }

test('COUNTIFS and SUMIFS combine equal-shaped criteria ranges, including wildcards and references', () => {
  const w = sheet({ ...data, C1: 3, D1: '=COUNTIFS(A2:A5,"p*",B2:B5,">"&C1)',
    D2: '=SUMIFS(B2:B5,A2:A5,"PEAR",B2:B5,">3")', D3: '=COUNTIFS(A2:A5,1,B2:B4,1)',
    D4: '=SUMIFS(B2:B5,A2:A5)', D5: '=COUNTIFS(A2:B5,"<>")' })
  assert.deepEqual(values(w, 'D1', 'D2', 'D3', 'D4', 'D5'), [2, 8, '#VALUE!', '#VALUE!', 8])
  assert.deepEqual(values(set(w, { B4: 9 }), 'D1', 'D2'), [3, 17])
})

test('FILTER spills rectangles, shrinks, preserves styles and updates earlier readers across sheets', () => {
  const w = sheet({ ...data, G1: '=SUM(E2:E5)', G2: '=G1+1', G3: '=RAND()',
    E4: { s: { b: true } }, D2: '=FILTER(A2:B5,B2:B5>3)' })
  assert.deepEqual(values(w, 'D2', 'E2', 'D3', 'E3', 'D4', 'E4', 'G1', 'G2'), ['pear', 4, 'apple', 7, 'pear', 4, 15, 16])
  assert.equal(w.sheets[0].cells.E4.spill, 'D2')
  w.sheets.push({ name: 'Summary', cells: { A1: { f: 'Data!E4+10' } } })
  const next = set(w, { B2: 0 })
  assert.deepEqual(values(next, 'D2', 'D3', 'D4', 'G1', 'G2', 'G3'), ['apple', 'pear', undefined, 11, 12, w.sheets[0].cells.G3.v])
  assert.deepEqual(next.sheets[0].cells.E4, { s: { b: true } })
  assert.equal(next.sheets[1].cells.A1.v, 10)
  assert.equal(w.sheets[0].cells.E4.v, 4)
  assert.deepEqual(values(set(next, { D2: null }), 'D2', 'E2', 'E3', 'G1'), [undefined, undefined, undefined, 0])
  assert.deepEqual(values(set(next, { D2: '=2' }), 'D2', 'E2', 'G1'), [2, undefined, 0])
})

test('nested arrays support stable multi-key sorts, distinct rows and multiple filter conditions', () => {
  const w = sheet({ ...data, D1: '=SORT(UNIQUE(A2:B5),1,TRUE,2,FALSE)',
    G1: '=FILTER(A2:B5,A2:A5="pear",B2:B5>=4)', I1: '=SUM(FILTER(B2:B5,A2:A5="pear"))',
    I2: '=FILTER(A2:B5,B2:B5>100)', I3: '=FILTER(A2:B5,B2:B3>0)', I4: '=SORT(A2:B5,3,TRUE)' })
  assert.deepEqual(values(w, 'D1', 'E1', 'D2', 'E2', 'D3', 'E3', 'D4'), ['apple', 7, 'pear', 4, 'pear', 1, undefined])
  assert.deepEqual(values(w, 'G1', 'H1', 'G2', 'H2', 'G3'), ['pear', 4, 'pear', 4, undefined])
  assert.deepEqual(values(w, 'I1', 'I2', 'I3', 'I4'), [9, '#N/A', '#N/A', '#VALUE!'])
})

test('spills are atomic on collision, retry on clearance and respect grid bounds and merges', () => {
  const w = sheet({ ...data, D1: '=SORT(A2:B5,2,FALSE)', E4: 0, F1: '=D1', XFD1: '=UNIQUE(A2:B5)', H1048576: '=UNIQUE(A2:A5)' })
  assert.deepEqual(values(w, 'D1', 'E1', 'E4', 'F1', 'XFD1', 'H1048576'), ['#SPILL!', undefined, 0, '#SPILL!', '#SPILL!', '#SPILL!'])
  const clear = set(w, { E4: null })
  assert.deepEqual(values(clear, 'D1', 'E1', 'E4', 'F1'), ['apple', 7, 1, 'apple'])
  clear.sheets[0].merges = ['E2:F2']
  recalc(clear)
  assert.deepEqual(values(clear, 'D1', 'E4'), ['#SPILL!', undefined])
})

test('a reversed chain of spilled child references settles on load and incremental edits', () => {
  const w = sheet({ ...data, H1: '=G2+1', G1: '=SORT(E2:E3)', E1: '=SORT(B2:B5)' })
  assert.deepEqual(values(w, 'H1', 'G1', 'G2'), [5, 4, 4])
  assert.deepEqual(values(set(w, { B5: 8 }), 'H1', 'G1', 'G2'), [8, 4, 7])
})

test('horizontal conditions, by-column uniqueness and exactly-once results', () => {
  const w = sheet({ A1: 'x', B1: 'y', C1: 'x', A2: 5, B2: 2, C2: 5,
    E1: '=FILTER(A1:C2,A2:C2>3)', E4: '=UNIQUE(A1:C2,TRUE)', E7: '=UNIQUE(A1:C2,TRUE,TRUE)' })
  assert.deepEqual(values(w, 'E1', 'F1', 'E2', 'F2'), ['x', 'x', 5, 5])
  assert.deepEqual(values(w, 'E4', 'F4', 'E5', 'F5'), ['x', 'y', 5, 2])
  assert.deepEqual(values(w, 'E7', 'F7', 'E8'), ['y', undefined, 2])
})

test('a user value blocks a previous spill without changing the previous version', () => {
  const w = sheet({ ...data, D1: '=SORT(B2:B5)', E1: '=D1+1', F1: '=RAND()+D1' })
  const unrelated = set(w, { H5: 'hello' })
  assert.equal(unrelated.sheets[0].cells.F1, w.sheets[0].cells.F1)
  const blocked = set(w, { D3: 0 })
  assert.deepEqual(values(blocked, 'D1', 'D2', 'D3', 'D4', 'E1'), ['#SPILL!', undefined, 0, undefined, '#SPILL!'])
  assert.deepEqual(values(w, 'D1', 'D2', 'D3', 'D4', 'E1'), [1, 4, 4, 7, 2])
  const orphan = { name: 'Old', cells: { A2: { spill: 'A1', v: 3 } } }
  const next = { sheets: [...w.sheets, orphan] }
  recalc(next)
  assert.equal(orphan.cells.A2.v, 3)
  assert.equal(next.sheets[1].cells.A2, undefined)
})

test('whole-column SORT below row one stays bounded, circular spills and missing references return errors', () => {
  const w = sheet({ A1: 2, A2: 1, B2: '=SORT(A:A)', D1: '=SORT(D2:D3)', F1: '=SUMIFS(A1:A2,#REF!,1)' })
  recalc(w)
  recalc(w)
  assert.deepEqual(values(w, 'B2', 'B3', 'B4', 'D1', 'D2', 'F1'), [1, 2, undefined, '#CIRC!', undefined, '#REF!'])
})

test('whole-column blank filters cannot grow by feeding on their own output', () => {
  const w = sheet({ A1: 1, A2: 2, B5: '=FILTER(A:A,A:A="")' })
  const count = Object.keys(w.sheets[0].cells).length
  for (let i = 0; i < 10; i++) recalc(w)
  assert.equal(Object.keys(w.sheets[0].cells).length, count)
})

test('array results do not overwrite a protected range', () => {
  const w = sheet({ A1: 2, A2: 3 })
  w.sheets[0].protection = { ranges: ['B2'] }
  const after = set(w, { B1: '=UNIQUE(A1:A2)' })
  assert.equal(after.sheets[0].cells.B1.v, '#SPILL!')
  assert.equal(after.sheets[0].cells.B2, undefined)
})
