import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { loadSheet, sheetBytes } from '../src/core/formats/sheet'
import { applySheetOp } from '../src/shared/ops/sheet'
import { recalc } from '../src/shared/sheet/formula'
import { reorder } from '../src/shared/sheet/data'
import { extendTables, setTable } from '../src/shared/sheet/tables'
import type { Sheet, Workbook } from '../src/shared/types'

function orders(): Sheet {
  return { name: 'Orders', cells: { A1: { v: 'ID' }, B1: { v: 'Qty' }, A2: { v: '0004' }, B2: { v: 2 } },
    tables: [{ name: 'Orders', range: 'A1:B2', types: ['Text', 'Number'] }], autoFilter: 'A1:B2' }
}

test('typed columns preserve IDs across multi-row appends and single agent updates', () => {
  const initial = { sheets: [orders()] }
  const next = applySheetOp(initial, {op: 'append', values: [['0005', 1], ['0032', 2], ['FALSE', 3]]}).workbook!
  const s = next.sheets[0]
  assert.equal(s.tables![0].range, 'A1:B5')
  assert.deepEqual([s.cells.A3.v, s.cells.A4.v, s.cells.A5.v], ['0005', '0032', 'FALSE'])
  const final = applySheetOp(next, {op: 'set', cells: { A3: '0007' }}).workbook!
  assert.equal(final.sheets[0].cells.A3.v, '0007')
  assert.equal(initial.sheets[0].tables![0].range, 'A1:B2')
})

test('unrelated formatting, existing totals and merged footers cannot be absorbed by table growth', () => {
  const s = orders()
  s.cells.A3 = {v: 'Total'}
  const after = { ...s, cells: { ...s.cells, A3: {v: 'Total', s: { b: true }} } }
  extendTables(s, after)
  assert.equal(after.tables![0].range, 'A1:B2')
  const edited = { ...s, cells: { ...s.cells, B3: { v: 2 } } }
  extendTables(s, edited)
  assert.equal(edited.tables![0].range, 'A1:B2')
  const m = orders()
  m.merges = ['A3:D3']
  const merged = { ...m, cells: { ...m.cells, A3: { v: 'Footnote' } } }
  extendTables(m, merged)
  assert.equal(merged.tables![0].range, 'A1:B2')
})

test('partial table sorting and deduplication cannot separate records from their columns', () => {
  const s = orders()
  s.cells.A3 = { v: '0002' }
  s.cells.B3 = { v: 4 }
  s.tables![0].range = 'A1:B3'
  assert.throws(() => applySheetOp({ sheets: [s] }, { op: 'merge', range: 'A2:B2' }), /table/i)
  for (const action of ['asc', 'unique'] as const) {
    assert.throws(() => reorder(s, { r1: 0, c1: 0, r2: 2, c2: 0 }, 0, action, true), /table/i)
  }
  reorder(s, { r1: 0, c1: 0, r2: 2, c2: 1 }, 0, 'asc', true)
  assert.equal(s.cells.B2.v, 4)
})

test('editing an exported spill result in another spreadsheet editor must not lose that value on recalc', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-spill-edit-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'results.xlsx')
  const wb: Workbook = { sheets: [{ name: 'Data', cells: { A1: {v: 3}, A2: {v: 2}, C1: { f: 'SORT(A1:A2)' } } }] }
  recalc(wb)
  assert.equal(wb.sheets[0].cells.C2.v, 3)
  await fs.writeFile(file, await sheetBytes(file, wb))
  const external = new ExcelJS.Workbook()
  await external.xlsx.readFile(file)
  const meta = external.worksheets.find(ws => ws.state === 'veryHidden')!.getCell('B1')
  const json = JSON.parse(String(meta.value))
  const current = meta.value
  json.Data.spills.C2 = 'C1'
  meta.value = JSON.stringify(json)
  await external.xlsx.writeFile(file)
  const preview = (await loadSheet(file)).workbook
  assert.equal(preview.sheets[0].cells.C2.spill, 'C1')
  external.worksheets[0].getCell('C2').value = 'manual correction'
  await external.xlsx.writeFile(file)
  const corrected = (await loadSheet(file)).workbook
  recalc(corrected)
  assert.equal(corrected.sheets[0].cells.C2.v, 'manual correction')
  meta.value = current
  await external.xlsx.writeFile(file)
  const saved = (await loadSheet(file)).workbook
  recalc(saved)
  assert.equal(saved.sheets[0].cells.C2.v, 'manual correction')
  assert.equal(saved.sheets[0].cells.C1.v, '#SPILL!')
})

test('deleting a table header cannot silently promote a record to a heading', () => {
  const w = { sheets: [orders()] }
  assert.throws(() => applySheetOp(w, { op: 'deleteRows', at: 1 }), /header/i)
  assert.equal(applySheetOp(w, { op: 'deleteRows', at: 1, count: 2 }).workbook!.sheets[0].tables?.length, 0)
})

test('tables reject incomplete type maps', () => {
  const s = orders()
  assert.throws(() => setTable(s, { name: 'Bad', range: 'D1:E3', types: ['Text'] }), /column/i)
})

test('repeated incremental updates match full recalculation with dependent array summaries', () => {
  let w: Workbook = { sheets: [{ name: 'Data', cells: { F1: {f:'SUM(D1:D40)'}, H1:{f:'COUNTIF(C1:C40,"East")'},
    C1: {f:'SORT(FILTER(A1:B40,B1:B40>4),2,FALSE)'}, K1:{f:'SUMIFS(B1:B40,A1:A40,"West",B1:B40,">4")'} } }] }
  recalc(w)
  let seed = 97
  for (let i = 0; i < 100; i++) {
    seed = seed * 16807 % 2147483647
    const r = (seed % 40) + 1
    w = applySheetOp(w, { op: 'set', cells: { ['A'+r]: seed % 3 ? 'East' : 'West', ['B'+r]: seed % 13 } }).workbook!
    const expected = structuredClone(w)
    recalc(expected)
    assert.deepEqual(w, expected, 'incremental mismatch at iteration '+i)
  }
})
