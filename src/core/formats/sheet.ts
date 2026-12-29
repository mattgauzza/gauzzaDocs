import fs from 'node:fs'
import type { DataValidation, BorderStyle, Worksheet } from 'exceljs'
import { needsXmlRead, readWorksheetXml, writeWorksheetXml } from './sheet-xml'
import { extOf } from '../../shared/kinds'
import { csvToCells, sheetToCsv } from '../../shared/ops/sheet'
import { addr } from '../../shared/sheet/address'
import { type CfType, type ConditionalRule, type SheetChart, rng } from '../../shared/sheet/extras'
import { recalc } from '../../shared/sheet/formula'
import { validTable } from '../../shared/sheet/tables'
import { hiddenRows } from '../../shared/sheet/data'
import { dateToSerial } from '../../shared/sheet/format'
import type { Cell, CellStyle, Sheet, Workbook } from '../../shared/types'

/**
 * Chart definitions live in a very-hidden sheet with this name, as JSON in A1 ({ "<sheet name>": SheetChart[] }).
 * exceljs cannot write real Excel charts, so Excel and Google Sheets do not show them, but they come back
 * whenever the file is opened here.
 */
export const CHARTS_SHEET = '_gdocs_charts'

const META_MARKER = 'gauzzaDocs:sheet-metadata:v1'

function isMetadataSheet(ws: Worksheet) {
  if (ws.state !== 'veryHidden') return false
  if (ws.getCell('C1').value === META_MARKER) return true
  if (ws.name !== CHARTS_SHEET || ws.actualColumnCount > 2) return false
  try {
    const charts = JSON.parse(String(ws.getCell('A1').value))
    return charts && typeof charts === 'object' && !Array.isArray(charts) &&
      Object.values(charts).every(list => Array.isArray(list) && list.every(c => c && typeof c.range === 'string' && rng(c.range))) &&
      (Object.keys(charts).length > 0 || typeof ws.getCell('B1').value === 'string')
  } catch { return false }
}

/**
 * Spreadsheet files. .xlsx keeps values, formulas (with their last results), basic styles, column widths,
 * frozen panes and every sheet. .csv/.tsv hold the first sheet's displayed values.
 */
export async function loadSheet(file: string): Promise<{ kind: 'sheet'; workbook: Workbook }> {
  const ext = extOf(file)
  if (ext === 'csv' || ext === 'tsv') return sheetFromText(file, fs.readFileSync(file, 'utf8'))
  return { kind: 'sheet', workbook: await readXlsx(file) }
}

/** A CSV or TSV sheet from its text (already decoded): what loadSheet reads, for text that came another way. */
export function sheetFromText(file: string, text: string): { kind: 'sheet'; workbook: Workbook } {
  return { kind: 'sheet', workbook: { sheets: [{ name: 'Sheet1', cells: csvToCells(text, extOf(file) === 'tsv' ? '\t' : undefined) }] } }
}

/** The bytes of a spreadsheet file: CSV/TSV text, or an xlsx workbook built in memory. Never touches the disk. */
export async function sheetBytes(file: string, workbook: Workbook): Promise<Uint8Array> {
  const ext = extOf(file)
  if (ext === 'csv' || ext === 'tsv') return Buffer.from(sheetToCsv(workbook.sheets[0] || { name: 'Sheet1', cells: {} }, ext === 'tsv' ? '\t' : ','))
  return xlsxBytes(workbook)
}

/** Saves through saveFile, so every write is atomic and keeps a version. */
export async function saveSheet(file: string, workbook: Workbook): Promise<void> {
  const { saveFile } = await import('../files')
  await saveFile(file, { kind: 'sheet', workbook })
}

const excel = async () => ((await import('exceljs')) as unknown as { default: typeof import('exceljs') }).default ?? (await import('exceljs'))

const argbToHex = (c?: { argb?: string }) => (c?.argb && /^[0-9a-f]{8}$/i.test(c.argb) ? '#' + c.argb.slice(2).toLowerCase() : undefined)
const hexToArgb = (h: string) => 'FF' + h.replace('#', '').toUpperCase().padStart(6, '0').slice(-6)

const FMT_IN: Record<string, string> = { 'm/d/yyyy': 'date', 'mm-dd-yy': 'date', 'yyyy-mm-dd': 'date', 'm/d/yyyy h:mm:ss': 'datetime', General: 'general' }
const FMT_OUT: Record<string, string> = { date: 'm/d/yyyy', datetime: 'm/d/yyyy h:mm:ss', general: 'General' }

async function readXlsx(file: string): Promise<Workbook> {
  const ExcelJS = await excel()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const sheets: Sheet[] = []
  let charts: Record<string, SheetChart[]> = {}
  type Extras = Pick<Sheet, 'filters' | 'pivot' | 'tables' | 'filterViews'> & {
    chips?: Record<string, NonNullable<Cell['chips']>>
    spills?: Record<string, string | { parent: string; value: Cell['v'] }>
    ranges?: string[]
    checkboxes?: string[]
    manualHiddenRows?: number[]
  }
  let extras: Record<string, Extras> = {}
  wb.eachSheet(ws => {
    if (isMetadataSheet(ws)) {
      try {
        charts = JSON.parse(String(ws.getCell('A1').value || '{}'))
      } catch { /* not ours */ }
      try {
        let json = ''
        for (let i = 1; i <= ws.rowCount; i++) json += String(ws.getCell(i, 2).value ?? '')
        extras = JSON.parse(json || '{}')
      } catch { /* optional application metadata */ }
      return
    }
    const cells: Record<string, Cell> = {}
    const rowCount = ws.rowCount
    for (let rn = 1; rn <= rowCount; rn++) {
      const row = ws.findRow(rn)
      for (const model of row?.model?.cells ?? []) {
        const cell = ws.getCell(String(model.address))
        const out: Cell = {}
        if (cell.note) out.note = cell.note
        const raw = cell.type === ExcelJS.ValueType.Merge ? undefined : cell.value as unknown
        let v: Cell['v']
        let isDate = false
        if (raw instanceof Date) { v = dateToSerial(raw); isDate = true }
        else if (raw && typeof raw === 'object') {
          const o = raw as { formula?: string; sharedFormula?: string; result?: unknown; richText?: { text: string }[]; text?: string; error?: string; hyperlink?: string }
          if (o.hyperlink) out.hyperlink = o.hyperlink
          if (o.formula || o.sharedFormula) {
            out.f = (cell.formula || o.formula || '').replace(/^=/, '')
            const r = o.result as unknown
            v = r instanceof Date ? dateToSerial(r) : r && typeof r === 'object' ? ((r as { error?: string }).error ?? null) : (r as Cell['v'])
          } else if (o.richText) v = o.richText.map(t => t.text).join('')
          else if (o.error) v = o.error
          else if (o.text !== undefined) v = String(o.text)
        } else v = raw as Cell['v']
        if (v !== undefined && v !== null) out.v = v
        const s: CellStyle = {}
        const f = cell.font
        if (f?.name) s.font = f.name
        if (f?.bold) s.b = true
        if (f?.italic) s.i = true
        if (f?.underline) s.u = true
        if (f?.strike) s.s = true
        const fc = argbToHex(f?.color as { argb?: string })
        if (fc && fc !== '#000000') s.color = fc
        if (f?.size && f.size !== 11) s.size = f.size
        const fill = cell.fill as { type?: string; pattern?: string; fgColor?: { argb?: string } } | undefined
        if (fill?.type === 'pattern' && fill.pattern === 'solid') { const bg = argbToHex(fill.fgColor); if (bg) s.bg = bg }
        const al = cell.alignment
        if (al?.horizontal === 'left' || al?.horizontal === 'center' || al?.horizontal === 'right') s.align = al.horizontal
        if (al?.vertical === 'top' || al?.vertical === 'middle' || al?.vertical === 'bottom') s.vertical = al.vertical
        for (const side of ['top', 'bottom', 'left', 'right'] as const) {
          const edge = cell.border?.[side]
          if (edge?.style) {
            const color = argbToHex(edge.color)
            ;(s.border ??= {})[side] = { style: edge.style, ...(color ? { color } : {}) }
          }
        }
        if (typeof cell.protection?.locked === 'boolean') s.locked = cell.protection.locked
        if (al?.wrapText) s.wrap = true
        const nf = cell.numFmt
        if (nf && nf !== 'General') s.fmt = FMT_IN[nf] ?? nf
        else if (isDate) s.fmt = 'date'
        if (Object.keys(s).length) out.s = s
        if (out.v !== undefined || out.f || out.s || out.note || out.hyperlink) cells[cell.address] = out
      }
    }
    const validations = (ws as unknown as { dataValidations: { model: Record<string, DataValidation> } }).dataValidations.model
    for (const [a, validation] of Object.entries(validations)) {
      (cells[a] ??= {}).validation = { ...validation, formulae: validation.formulae ?? [] }
    }
    const colWidths: Record<number, number> = {}
    ws.columns?.forEach((col, i) => { if (col?.width) colWidths[i] = Math.round(col.width * 7 + 5) })
    const sheet: Sheet = { name: ws.name, cells }
    if (ws.state === 'hidden' || ws.state === 'veryHidden') sheet.state = ws.state
    if (ws.pageSetup.printArea) sheet.printArea = ws.pageSetup.printArea
    ws.columns?.forEach((col, i) => { if (col?.hidden) (sheet.hiddenCols ??= []).push(i) })
    if (typeof ws.autoFilter === 'string') sheet.autoFilter = ws.autoFilter
    const protection = (ws as unknown as { sheetProtection?: Record<string, unknown> }).sheetProtection
    if (protection) sheet.protection = { sheet: !!protection.sheet, excel: protection }
    // Excel stores row heights in points, including rows without values.
    for (let i = 1; i <= rowCount; i++) {
      if (ws.findRow(i)?.hidden) (sheet.hiddenRows ??= []).push(i - 1)
      const height = ws.findRow(i)?.height
      if (height && height > 0) (sheet.rowHeights ??= {})[i - 1] = Math.max(1, Math.round(height * 4 / 3))
    }
    if (Object.keys(colWidths).length) sheet.colWidths = colWidths
    const view = ws.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined
    if (view?.state === 'frozen' && (view.xSplit || view.ySplit)) sheet.frozen = { rows: view.ySplit || 0, cols: view.xSplit || 0 }
    const merges = ((ws.model as { merges?: string[] }).merges || []).filter(m => rng(m))
    if (merges.length) sheet.merges = merges
    const rules = readRules(ws as unknown as { conditionalFormattings?: XCf[] })
    if (rules.length) sheet.conditional = rules
    sheets.push(sheet)
  })
  for (const { name, ranges } of wb.definedNames.model) for (const ref of ranges) {
    const split = ref.lastIndexOf('!')
    if (split < 0) continue
    const tab = ref.slice(0, split).replace(/^'|'$/g, '').replace(/''/g, "'")
    const target = sheets.find(s => s.name === tab)
    if (target) (target.namedRanges ??= []).push({ name, range: ref.slice(split + 1) })
  }
  const legacy: { sheet: number; address: string; parent: string }[] = []
  for (const [sheet, sh] of sheets.entries()) {
    const extra = extras?.[sh.name]
    if (!sh.autoFilter && extra?.filters) sh.filters = extra.filters
    if (extra?.pivot) sh.pivot = extra.pivot
    if (Array.isArray(extra?.tables)) sh.tables = extra.tables.filter(validTable)
    if (Array.isArray(extra?.filterViews)) sh.filterViews = extra.filterViews.filter(v => v && typeof v.name === 'string' && typeof v.range === 'string' &&
      rng(v.range) && v.filters && Object.values(v.filters).every(values => Array.isArray(values) && values.every(x => typeof x === 'string')))
    for (const [a, chips] of Object.entries(extra?.chips ?? {})) {
      if (sh.cells[a]?.validation && chips?.colors && typeof chips.colors === 'object' &&
          Object.values(chips.colors).every(color => typeof color === 'string')) sh.cells[a].chips = chips
    }
    // An external editor may have replaced a generated result. Only reclaim unchanged values.
    for (const [a, saved] of Object.entries(extra?.spills ?? {})) {
      const child = sh.cells[a]
      if (!child || child.f || !saved) continue
      if (typeof saved === 'string') {
        if (sh.cells[saved]?.f) legacy.push({ sheet, address: a, parent: saved })
      } else if (sh.cells[saved.parent]?.f && child.v === saved.value) child.spill = saved.parent
    }
    if (extra?.ranges) (sh.protection ??= {}).ranges = extra.ranges
    for (const a of extra?.checkboxes ?? []) (sh.cells[a] ??= {}).checkbox = true
    const list = charts?.[sh.name]
    if (Array.isArray(list) && list.length) sh.charts = list.filter(c => c && rng(c.range))
  }
  if (sheets.some(needsXmlRead)) await readWorksheetXml(file, sheets)
  // Preview files stored only the parent. Verify the generated values on a copy first.
  if (legacy.length) {
    const probe = sheets.map(sh => ({ ...sh, cells: { ...sh.cells } }))
    for (const { sheet, address, parent } of legacy) {
      const cells = probe[sheet].cells
      cells[address] = { ...cells[address], spill: parent }
    }
    recalc({ sheets: probe })
    for (const { sheet, address, parent } of legacy) {
      const result = probe[sheet].cells[address]
      const original = sheets[sheet].cells[address]
      if (result?.spill === parent && result.v === original.v) original.spill = parent
    }
  }
  for (const sh of sheets) {
    if (!sh.filters || !sh.hiddenRows) continue
    const excluded = hiddenRows({ ...sh, hiddenRows: [] })
    const manual = new Set(extras?.[sh.name]?.manualHiddenRows)
    sh.hiddenRows = sh.hiddenRows.filter(r => !excluded.has(r) || manual.has(r))
    if (!sh.hiddenRows.length) delete sh.hiddenRows
  }
  return { sheets: sheets.length ? sheets : [{ name: 'Sheet1', cells: {} }] }
}

async function xlsxBytes(workbook: Workbook): Promise<Uint8Array> {
  const ExcelJS = await excel()
  const wb = new ExcelJS.Workbook()
  wb.creator = 'gauzzaDocs'
  for (const sheet of workbook.sheets) {
    const fr = sheet.frozen
    const ws = wb.addWorksheet(sheet.name, {
      state: sheet.state ?? 'visible',
      views: fr && (fr.rows || fr.cols) ? [{ state: 'frozen', xSplit: fr.cols, ySplit: fr.rows }] : []
    })
    if (sheet.printArea) ws.pageSetup.printArea = sheet.printArea
    for (const { name, range } of sheet.namedRanges ?? []) {
      wb.definedNames.add("'" + sheet.name.replace(/'/g, "''") + "'!" + range, name)
    }
    for (const [i, h] of Object.entries(sheet.rowHeights || {})) ws.getRow(Number(i) + 1).height = h * 3 / 4
    for (const [i, w] of Object.entries(sheet.colWidths || {})) ws.getColumn(Number(i) + 1).width = Math.max(1, (w - 5) / 7)
    for (const i of hiddenRows(sheet)) {
      const row = ws.getRow(i + 1)
      row.hidden = true
      row.getCell(1) // ExcelJS omits rows with neither height nor allocated cells.
    }
    for (const i of sheet.hiddenCols ?? []) ws.getColumn(i + 1).hidden = true
    if (sheet.autoFilter) ws.autoFilter = sheet.autoFilter
    if (sheet.protection?.sheet) {
      Object.assign(ws, { sheetProtection: { ...sheet.protection.excel, sheet: true } })
    }
    for (const [a, c] of Object.entries(sheet.cells)) {
      const cell = ws.getCell(a)
      const isErr = typeof c.v === 'string' && /^#[A-Z/0!?]+[!?A]?$/.test(c.v) && !!c.f
      if (c.f) cell.value = { formula: c.f, result: isErr ? undefined : (c.v as never) } as never
      else if (c.hyperlink) cell.value = { text: String(c.v ?? c.hyperlink), hyperlink: c.hyperlink }
      else if (c.v !== undefined && c.v !== null) cell.value = c.v as never
      if (c.note) {
        if (cell.value == null) cell.value = ''
        cell.note = c.note
      }
      if (c.validation) cell.dataValidation = c.validation as DataValidation
      const s = c.s
      if (!s) continue
      if (s.font || s.b || s.i || s.u || s.s || s.color || s.size)
        cell.font = { name: s.font, bold: s.b, italic: s.i, underline: s.u, strike: s.s, size: s.size, ...(s.color ? { color: { argb: hexToArgb(s.color) } } : {}) }
      if (s.bg) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hexToArgb(s.bg) } }
      if (s.border) {
        cell.border = Object.fromEntries(Object.entries(s.border).map(([side, edge]) =>
          [side, { style: edge.style as BorderStyle, ...(edge.color ? { color: { argb: hexToArgb(edge.color) } } : {}) }]))
      }
      if (s.locked !== undefined) cell.protection = { locked: s.locked }
      if (s.align || s.vertical || s.wrap) cell.alignment = { horizontal: s.align, vertical: s.vertical, wrapText: s.wrap }
      if (s.fmt && s.fmt !== 'general') cell.numFmt = FMT_OUT[s.fmt] ?? s.fmt
    }
    // After values: merging keeps the master (top-left) cell's value.
    for (const m of sheet.merges || []) if (rng(m)) ws.mergeCellsWithoutStyle(m)
    let priority = 1
    for (const rule of sheet.conditional || []) {
      const x = writeRule(rule, priority++)
      if (x) ws.addConditionalFormatting(x as never)
    }
  }
  const charts = Object.fromEntries(workbook.sheets.filter(s => s.charts?.length).map(s => [s.name, s.charts]))
  const extras = Object.fromEntries(workbook.sheets.flatMap(s => {
    const checkboxes: string[] = []
    const chips: Record<string, Cell['chips']> = {}, spills: Record<string, { parent: string; value: Cell['v'] }> = {}
    for (const a in s.cells) {
      const cell = s.cells[a]
      if (cell.checkbox) checkboxes.push(a)
      if (cell.chips) chips[a] = cell.chips
      if (cell.spill) spills[a] = { parent: cell.spill, value: cell.v }
    }
    return s.filters || s.pivot || s.protection?.ranges || checkboxes.length || s.tables || s.filterViews || Object.keys(chips).length || Object.keys(spills).length
      ? [[s.name, { tables: s.tables, filterViews: s.filterViews, chips, spills, filters: s.filters, manualHiddenRows: s.filters ? s.hiddenRows : undefined, pivot: s.pivot, ranges: s.protection?.ranges, checkboxes }]] : []
  }))
  if (Object.keys(charts).length || Object.keys(extras).length) {
    const used = new Set(workbook.sheets.map(s => s.name.toLowerCase()))
    let name = CHARTS_SHEET
    for (let i = 1; used.has(name); i++) name = CHARTS_SHEET + '_' + i
    const hidden = wb.addWorksheet(name, { state: 'veryHidden' })
    hidden.getCell('C1').value = META_MARKER
    hidden.getCell('A1').value = JSON.stringify(charts)
    const json = JSON.stringify(extras)
    for (let i = 0; i < json.length; i += 16000) hidden.getCell(i / 16000 + 1, 2).value = json.slice(i, i + 16000)
  }
  return writeWorksheetXml(new Uint8Array(await wb.xlsx.writeBuffer()), workbook.sheets)
}

// ---------------- conditional formatting <-> Excel rules ----------------

interface XStyle {
  fill?: { type?: string; pattern?: string; bgColor?: { argb?: string }; fgColor?: { argb?: string } }
  font?: { color?: { argb?: string }; bold?: boolean; italic?: boolean; strike?: boolean }
}
interface XRule { type: string; operator?: string; formulae?: unknown[]; text?: string; style?: XStyle; priority?: number; cfvo?: { type: string }[]; color?: { argb?: string }[] }
interface XCf { ref: string; rules: XRule[] }

const OPS: Partial<Record<CfType, string>> = { gt: 'greaterThan', gte: 'greaterThanOrEqual', lt: 'lessThan', lte: 'lessThanOrEqual', eq: 'equal', neq: 'notEqual', between: 'between' }
const OPS_IN = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k])) as Record<string, CfType>

/** A rule operand as an Excel formula: numbers bare, text quoted. */
const operand = (v: unknown) => (typeof v === 'number' ? String(v) : `"${String(v ?? '').replace(/"/g, '""')}"`)
const fromOperand = (f: unknown): string | number => {
  const t = String(f ?? '').trim()
  if (/^".*"$/.test(t)) return t.slice(1, -1).replace(/""/g, '"')
  return t !== '' && !Number.isNaN(Number(t)) ? Number(t) : t
}

function writeRule(rule: ConditionalRule, priority: number): XCf | null {
  const g = rng(rule.range)
  if (!g) return null
  const tl = addr(g.r1, g.c1)
  const st = rule.style || {}
  const style: XStyle = {}
  if (st.bg) style.fill = { type: 'pattern', pattern: 'solid', bgColor: { argb: hexToArgb(st.bg) } }
  if (st.color || st.b || st.i || st.s)
    style.font = { ...(st.color ? { color: { argb: hexToArgb(st.color) } } : {}), ...(st.b ? { bold: true } : {}), ...(st.i ? { italic: true } : {}), ...(st.s ? { strike: true } : {}) }
  let x: XRule
  switch (rule.type) {
    case 'scale':
      x = { type: 'colorScale', cfvo: [{ type: 'min' }, { type: 'max' }], color: [{ argb: hexToArgb(rule.scale?.min || '#ffffff') }, { argb: hexToArgb(rule.scale?.max || '#57bb8a') }] }
      break
    case 'contains':
    case 'notContains':
      x = { type: 'containsText', operator: rule.type === 'contains' ? 'containsText' : 'notContains', text: String(rule.value ?? ''), style }
      break
    case 'empty':
      x = { type: 'expression', formulae: [`LEN(TRIM(${tl}))=0`], style }
      break
    case 'notEmpty':
      x = { type: 'expression', formulae: [`LEN(TRIM(${tl}))>0`], style }
      break
    case 'formula':
      x = { type: 'expression', formulae: [String(rule.formula || '').replace(/^=/, '')], style }
      break
    default:
      x = { type: 'cellIs', operator: OPS[rule.type], formulae: rule.type === 'between' ? [operand(rule.value), operand(rule.value2)] : [operand(rule.value)], style }
  }
  return { ref: rule.range, rules: [{ ...x, priority }] }
}

function readStyle(s: XStyle | undefined): ConditionalRule['style'] {
  const out: NonNullable<ConditionalRule['style']> = {}
  const bg = argbToHex(s?.fill?.bgColor) || argbToHex(s?.fill?.fgColor)
  if (bg) out.bg = bg
  const fc = argbToHex(s?.font?.color)
  if (fc) out.color = fc
  if (s?.font?.bold) out.b = true
  if (s?.font?.italic) out.i = true
  if (s?.font?.strike) out.s = true
  return Object.keys(out).length ? out : undefined
}

const EMPTY_TEST = /^LEN\(TRIM\(\$?[A-Z]+\$?\d+\)\)([=>])0$/i

function readRules(ws: { conditionalFormattings?: XCf[] }): ConditionalRule[] {
  const out: ConditionalRule[] = []
  for (const cf of ws.conditionalFormattings || []) {
    const range = String(cf.ref || '').split(/\s+/)[0]
    if (!rng(range)) continue
    for (const x of [...(cf.rules || [])].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))) {
      const style = readStyle(x.style)
      const f0 = x.formulae?.[0]
      if (x.type === 'colorScale' && x.color?.length) {
        out.push({ range, type: 'scale', scale: { min: argbToHex(x.color[0]) || '#ffffff', max: argbToHex(x.color[x.color.length - 1]) || '#57bb8a' } })
      } else if (x.type === 'cellIs' && x.operator && OPS_IN[x.operator]) {
        const type = OPS_IN[x.operator]
        out.push({ range, type, value: fromOperand(f0), ...(type === 'between' ? { value2: fromOperand(x.formulae?.[1]) } : {}), ...(style ? { style } : {}) })
      } else if (x.type === 'containsText') {
        // exceljs drops the text attribute when reading; the generated SEARCH("text", A1) formula still has it.
        const m = String(f0 ?? '').match(/SEARCH\("((?:[^"]|"")*)"/i)
        const text = x.text ?? (m ? m[1].replace(/""/g, '"') : '')
        out.push({ range, type: x.operator === 'notContains' ? 'notContains' : 'contains', value: String(text), ...(style ? { style } : {}) })
      } else if (x.type === 'expression' && f0 !== undefined) {
        const f = String(f0).replace(/^=/, '')
        const m = f.match(EMPTY_TEST)
        if (m) out.push({ range, type: m[1] === '=' ? 'empty' : 'notEmpty', ...(style ? { style } : {}) })
        else out.push({ range, type: 'formula', formula: f, ...(style ? { style } : {}) })
      }
    }
  }
  return out
}
