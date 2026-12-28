import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { loadSheet, sheetBytes } from '../src/core/formats/sheet'
import type { Sheet } from '../src/shared/types'

test('spreadsheet tools survive XLSX and emit native worksheet features', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gd-compat-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'sample.xlsx')
  const sheet: Sheet = {
    name: 'Example', cells: {
      B1: { v: 'Header' }, B2: { v: true, checkbox: true }, C3: { v: 'excluded' },
      C7: { s: { border: { bottom: { style: 'double', color: '#117799' } }, font: 'Georgia', vertical: 'middle', locked: false } },
      D9: { validation: { type: 'list', formulae: ['"One,Two"'], allowBlank: true } }
    },
    hiddenRows: [10], hiddenCols: [5], autoFilter: 'B1:C4', filters: { 2: ['A&B', ''] },
    protection: { sheet: true, ranges: ['A1:C5'] },
    pivot: { source: 'Example', range: 'B1:C4', row: 0, value: 1, aggregate: 'Count' }
  }
  const bytes = await sheetBytes(file, { sheets: [sheet] })
  const zip = await JSZip.loadAsync(bytes)
  const native = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
  assert.match(native, /filterColumn colId="1"/)
  assert.match(native, /val="A&amp;B"/)
  assert.match(native, /<row r="3"[^>]*hidden="1"/)
  assert.match(native, /<dataValidation /)
  assert.match(native, /<sheetProtection /)
  await writeFile(file, bytes)
  const [actual] = (await loadSheet(file)).workbook.sheets
  assert.deepEqual(actual.cells.C7.s, sheet.cells.C7.s)
  assert.deepEqual(actual.cells.D9.validation, sheet.cells.D9.validation)
  assert.equal(actual.cells.B2.checkbox, true)
  assert.deepEqual(actual.hiddenRows, [10])
  assert.deepEqual(actual.hiddenCols, [5])
  assert.equal(actual.autoFilter, sheet.autoFilter)
  assert.deepEqual(actual.filters, sheet.filters)
  assert.deepEqual(actual.protection?.ranges, sheet.protection?.ranges)
  assert.deepEqual(actual.pivot, sheet.pivot)
})

test('legacy Excel protection survives an import and save', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gd-protection-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'protected.xlsx')
  const workbook = new ExcelJS.Workbook()
  const ws = workbook.addWorksheet('Data')
  ws.getCell('A1').value = 'Protected'
  await ws.protect('', {})
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer())
  const name = 'xl/worksheets/sheet1.xml'
  zip.file(name, (await zip.file(name)!.async('string')).replace('<sheetProtection ', '<sheetProtection password="BEEF" ').replace('sheet="1"', 'sheet="true"'))
  await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const loaded = await loadSheet(file)
  assert.equal(loaded.workbook.sheets[0].protection?.sheet, true)
  const saved = await JSZip.loadAsync(await sheetBytes(file, loaded.workbook))
  assert.match(await saved.file(name)!.async('string'), /<sheetProtection [^>]*password="BEEF"/)
})

test('merged edge styles, formula validation and a sheet named _gdocs_charts survive a save', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gd-merged-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'merged.xlsx')
  const sheet: Sheet = {
    name: '_gdocs_charts', merges: ['A1:B2'], cells: {
      A1: { v: 'Title' }, B2: { s: { border: { bottom: { style: 'thin' } } } },
      C3: { validation: { type: 'whole', operator: 'greaterThan', formulae: ['B1'] } },
      C4: { validation: { type: 'date', operator: 'greaterThan', formulae: ['B1+1'] } },
      C5: { v: false, checkbox: true }
    }
  }
  await writeFile(file, await sheetBytes(file, { sheets: [sheet] }))
  const { workbook } = await loadSheet(file)
  assert.deepEqual(workbook.sheets.map(s => s.name), ['_gdocs_charts'])
  const cells = workbook.sheets[0].cells
  assert.equal(cells.A1.v, 'Title')
  assert.equal(cells.B2.v, undefined)
  assert.deepEqual(cells.B2.s?.border, sheet.cells.B2.s?.border)
  assert.deepEqual(cells.C3.validation?.formulae, ['B1'])
  assert.deepEqual(cells.C4.validation?.formulae, ['B1+1'])
  assert.equal(cells.C5.checkbox, true)
  const saved = await JSZip.loadAsync(await sheetBytes(file, workbook))
  const native = await saved.file('xl/worksheets/sheet1.xml')!.async('string')
  assert.match(native, /<formula1>B1\+1<\/formula1>/)
})

test('unsupported native filter criteria survive until replaced with a value filter', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gd-filter-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'filter.xlsx')
  const workbook = new ExcelJS.Workbook()
  const ws = workbook.addWorksheet('Filter')
  ws.autoFilter = 'B1:C6'
  ws.getCell('B2').value = 'Keep'
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer())
  const name = 'xl/worksheets/sheet1.xml'
  const filters = '<filterColumn colId="0"><customFilters><customFilter val="K*"/></customFilters></filterColumn>' +
    '<filterColumn colId="1"><filters><dateGroupItem year="2026" dateTimeGrouping="year"/></filters></filterColumn>'
  zip.file(name, (await zip.file(name)!.async('string')).replace(/(<autoFilter [^>]*)\/>/, '$1>' + filters + '</autoFilter>'))
  await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
  const loaded = await loadSheet(file)
  const sheet = loaded.workbook.sheets[0]
  assert.equal(sheet.filters, undefined)
  assert.equal(sheet.hiddenRows, undefined)
  assert.match(sheet.nativeFilters![1], /customFilter val="K\*"/)
  assert.match(sheet.nativeFilters![2], /dateGroupItem/)
  const savedXml = async () => (await JSZip.loadAsync(await sheetBytes(file, loaded.workbook))).file(name)!.async('string')
  assert.match(await savedXml(), /dateGroupItem/)
  sheet.filters = { 2: ['Keep'] }
  const replaced = await savedXml()
  assert.doesNotMatch(replaced, /dateGroupItem/)
  assert.match(replaced, /customFilter val="K\*"/)
  assert.match(replaced, /filter val="Keep"/)
})

test('reads chart metadata from earlier releases', async t => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'gd-legacy-chart-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'chart.xlsx')
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet('Data')
  const charts = [{ id: 'old', range: 'A1:B3', type: 'bar' }]
  workbook.addWorksheet('_gdocs_charts', { state: 'veryHidden' }).getCell('A1').value = JSON.stringify({ Data: charts })
  await workbook.xlsx.writeFile(file)
  const { sheets } = (await loadSheet(file)).workbook
  assert.equal(sheets.length, 1)
  assert.deepEqual(sheets[0].charts, charts)
})
