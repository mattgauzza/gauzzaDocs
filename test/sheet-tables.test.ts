import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { loadSheet, sheetBytes } from '../src/core/formats/sheet'
import { applySheetOp } from '../src/shared/ops/sheet'
import { DEF_H, makeSheetRows, TABLE_BAR } from '../src/renderer/src/sheet/layout'
import { removeTable, setTable, tableAt } from '../src/shared/sheet/tables'
import type { Sheet } from '../src/shared/types'

test('XLSX keeps hidden tabs, links, cell notes, named ranges and print areas', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-tabs-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'orders.xlsx')
  const w = new ExcelJS.Workbook()
  const ws = w.addWorksheet('Sales Data')
  ws.getCell('A1').value = { text: 'Example', hyperlink: 'https://example.org' }
  ws.getCell('A1').note = 'Review'
  ws.getCell('B2').value = 12
  ws.getCell('B2').name = 'Amount'
  ws.pageSetup.printArea = 'A1:B2'
  w.addWorksheet('Hidden', { state: 'hidden' }).getCell('A1').value = 'Hidden'
  w.addWorksheet('Internal', { state: 'veryHidden' }).getCell('A1').value = 'Internal'
  await w.xlsx.writeFile(file)
  const { workbook } = await loadSheet(file)
  const after = applySheetOp(workbook, { op: 'set', cells: { B2: 24 } }).workbook!
  await fs.writeFile(file, await sheetBytes(file, after))
  const read = new ExcelJS.Workbook()
  await read.xlsx.readFile(file)
  const first = read.worksheets[0]
  assert.equal(first.getCell('A1').hyperlink, 'https://example.org')
  assert.match(JSON.stringify(first.getCell('A1').note), /Review/)
  assert.equal(first.getCell('B2').name, 'Amount')
  assert.equal(first.pageSetup.printArea, 'A1:B2')
  assert.equal(read.worksheets[1].state, 'hidden')
  assert.equal(read.worksheets[2].state, 'veryHidden')
})

test('typed tables grow, validate, move and round trip with views, chips and dynamic arrays', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-tables-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'data.xlsx')
  const s: Sheet = { name: 'Log', cells: {
    A1: { v: 'Stage' }, B1: { v: 'Units' },
    A2: { v: 'Ready', validation: { type: 'list', formulae: ['"Ready,Done"'] }, chips: { colors: { Ready: '#ab12cd' }, multiple: true } }, B2: { v: 3 }
  }, autoFilter: 'A1:B2', filterViews: [{ name: 'Ready', range: 'A1:B2', filters: { 0: ['Ready'] } }] }
  setTable(s, { name: 'Stock', range: 'A1:B2', types: ['Text', 'Number'] })
  const set = (cells: Record<string, unknown>) => applySheetOp({ sheets: [s] }, { op: 'set', cells }).workbook!
  assert.throws(() => set({ B3: 'Bad' }), /number/)
  assert.throws(() => set({ A2: 'Ready, Wrong' }), /list/)
  const next = set({ A2: 'Ready, Done', B3: 4, D1: '=SORT(B2:B3,1,FALSE)' })
  assert.equal(next.sheets[0].filterViews![0].range, 'A1:B3')
  assert.equal(next.sheets[0].autoFilter, 'A1:B3')
  assert.equal(tableAt(next.sheets[0], 2, 1)?.type, 'Number')
  assert.equal(next.sheets[0].cells.D2.spill, 'D1')
  await fs.writeFile(file, await sheetBytes(file, next))
  const { workbook } = await loadSheet(file)
  const actual = workbook.sheets[0]
  assert.deepEqual(actual.tables, next.sheets[0].tables)
  assert.deepEqual(actual.filterViews, next.sheets[0].filterViews)
  assert.deepEqual(actual.cells.A2.chips, s.cells.A2.chips)
  assert.equal(actual.cells.D2.spill, 'D1')
  const updated = applySheetOp(workbook, { op: 'set', cells: { B2: 9 } }).workbook!.sheets[0]
  assert.equal(updated.cells.D1.v, 9)
  assert.equal(updated.cells.D2.v, 4)
  const shifted = applySheetOp(workbook, { op: 'insertCols', at: 1, count: 1 }).workbook!.sheets[0]
  assert.equal(shifted.tables![0].range, 'B1:C3')
  assert.deepEqual(shifted.filterViews![0].filters, { 1: ['Ready'] })
})

test('title strips share space across adjacent tables and preserve row heights and hit testing', () => {
  const tables = ['B2:C4', 'F2:G4', 'A7:B9'].map(range => ({ name: range, range, types: [] }))
  const heights = { 1: 36 }
  const rows = makeSheetRows(12, heights, new Set(), tables)
  assert.equal(rows.start(1), DEF_H + TABLE_BAR)
  assert.equal(rows.size(1), 36)
  assert.equal(rows.start(2), DEF_H + TABLE_BAR + 36)
  assert.equal(rows.at(rows.start(2) - 1), 1)
  assert.equal(rows.at(rows.start(2)), 2)
  assert.equal(rows.size(6), 28)
  assert.equal(rows.start(6), rows.pos[6] + TABLE_BAR)
  assert.deepEqual(heights, { 1: 36 })
  const hidden = makeSheetRows(12, heights, new Set([1]), tables)
  assert.equal(hidden.start(2), DEF_H)
  assert.equal(hidden.size(1), 0)
  assert.equal(hidden.gap(1), 0)
})

test('convert to plain range clears only the attached filter and keeps values', () => {
  const s: Sheet = { name: 'Sales', cells: { A1: { v: 'Region' }, A2: { v: 'West' } }, autoFilter: 'A1:A3', filters: { 0: ['West'] } }
  setTable(s, { name: 'Orders', range: 'A1:A3', types: ['Text'] })
  setTable(s, { name: 'Returns', range: 'D1:D3', types: ['Auto'] })
  removeTable(s, 'D1:D3')
  assert.equal(s.autoFilter, 'A1:A3')
  removeTable(s, 'A1:A3')
  assert.equal(s.filters, undefined)
  assert.equal(s.autoFilter, undefined)
  assert.equal(s.cells.A2.v, 'West')
})
