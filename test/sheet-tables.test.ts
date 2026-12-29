import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { loadSheet, sheetBytes } from '../src/core/formats/sheet'
import { applySheetOp } from '../src/shared/ops/sheet'
import { setTable, tableAt } from '../src/shared/sheet/tables'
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
