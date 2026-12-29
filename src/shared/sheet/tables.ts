import type { Cell, Sheet, SheetTable, TableColumn } from '../types'
import { addr, inRange, parseRange, rangeStr, type Range } from './address'
import { shiftRange } from './extras'

export const columnTypes: TableColumn[] = ['Auto', 'Text', 'Number', 'Currency', 'Percent', 'Date', 'Checkbox']

export function tableAt(sheet: Sheet, r: number, c: number) {
  for (const table of sheet.tables ?? []) {
    const g = parseRange(table.range)
    if (g && inRange(g, r, c)) return { table, g, type: table.types[c - g.c1], header: r === g.r1 }
  }
}

export function inputForColumn(sheet: Sheet, r: number, c: number, text: string, firstRow = r) {
  if (!text || text.startsWith('=') || text.startsWith("'")) return text
  const t = tableAt(sheet, r, c)
  if (t) return !t.header && t.type === 'Text' ? "'" + text : text
  for (const table of sheet.tables ?? []) {
    const g = parseRange(table.range)!
    if (c >= g.c1 && c <= g.c2 && g.r2 >= firstRow - 1 && g.r2 < r && table.types[c - g.c1] === 'Text') return "'" + text
  }
  return text
}

export function typeError(type: TableColumn, v: Cell['v']) {
  if (v == null || type === 'Auto') return false
  if (type === 'Checkbox') return typeof v !== 'boolean'
  if (type === 'Text') return typeof v !== 'string'
  return typeof v !== 'number' || (type === 'Date' && (v < 0 || v > 2958465))
}

export function removeTable(sheet: Sheet, range: string) {
  sheet.tables = sheet.tables?.filter(t => t.range !== range)
  if (sheet.autoFilter === range) {
    delete sheet.autoFilter
    delete sheet.filters
    delete sheet.nativeFilters
  }
}

export function validTable(table: SheetTable) {
  const g = typeof table?.range === 'string' && /^\$?[A-Z]{1,3}\$?\d+(:\$?[A-Z]{1,3}\$?\d+)?$/i.test(table.range) && parseRange(table.range)
  return !!g && g.r1 >= 0 && g.r2 <= 1048575 && g.c2 <= 16383 && typeof table.name === 'string' && !!table.name.trim() &&
    Array.isArray(table.types) && table.types.length === g.c2 - g.c1 + 1 && table.types.every(type => columnTypes.includes(type))
}

export function setTable(s: Sheet, table: SheetTable, previous?: SheetTable) {
  if (!validTable(table)) throw new Error('Choose a valid range and a type for each table column.')
  const g = parseRange(table.range)!
  const others = (s.tables ?? []).filter(t => t !== previous)
  if (!table.name.trim() || others.some(t => t.name.toLowerCase() === table.name.toLowerCase())) throw new Error('Choose a unique table name.')
  for (const other of others) {
    const m = parseRange(other.range)!
    if (m.c1 <= g.c2 && m.c2 >= g.c1 && m.r1 <= g.r2 && m.r2 >= g.r1) throw new Error('Tables cannot overlap.')
  }
  if (s.merges?.some(x => {
    const m = parseRange(x)!
    return m.c1 <= g.c2 && m.c2 >= g.c1 && m.r1 <= g.r2 && m.r2 >= g.r1
  })) throw new Error('Unmerge this range before creating a table.')
  for (let c = g.c1; c <= g.c2; c++) {
    const a = addr(g.r1, c)
    if (!s.cells[a]?.f && s.cells[a]?.v == null) s.cells[a] = { ...s.cells[a], v: 'Column ' + (c - g.c1 + 1) }
  }
  s.tables = [...others, table]
}

const formats: Partial<Record<TableColumn, string>> = { Date: 'date', Currency: '$#,##0.00', Percent: '0%', Number: '#,##0.00' }
export function typedCell(cell: Cell | undefined, type: TableColumn): Cell | undefined {
  const fmt = formats[type]
  if (type === 'Checkbox' && !cell?.f && (cell?.v == null || typeof cell.v === 'boolean')) return { ...cell, checkbox: true }
  if (fmt) return { ...cell, s: { ...cell?.s, fmt } }
  return cell
}

// Empty rows immediately below a table join it as data is entered.
export function extendTables(before: Sheet, after: Sheet) {
  if (!after.tables?.length || before.tables !== after.tables) return
  for (const table of after.tables) {
    const g = parseRange(table.range)!
    let end = g.r2
    const barriers = [...after.tables.map(t => t.range), ...(after.merges ?? [])].map(x => parseRange(x)!)
      .filter(m => m.r2 > end && m.c2 >= g.c1 && m.c1 <= g.c2)
    grow: for (;;) {
      const r = end + 1
      let added = false
      for (let c = g.c1; c <= g.c2; c++) {
        const a = addr(r, c)
        if (before.cells[a]?.v != null || before.cells[a]?.f) break grow
        if (after.cells[a]?.v != null || after.cells[a]?.f) added = true
      }
      if (!added || barriers.some(m => m.r1 <= r)) break
      end++
    }
    if (end === g.r2) continue
    const range = rangeStr({ ...g, r2: end })
    after.tables = after.tables.map(t => t === table ? { ...t, range } : t)
    if (after.autoFilter === table.range) after.autoFilter = range
    after.filterViews = after.filterViews?.map(v => v.range === table.range ? { ...v, range } : v)
  }
}

export function shiftTableMetadata(sheet: Sheet, axis: 'r' | 'c', at: number, count: number, move: (i: number) => number) {
  function shift(text: string): Range | null {
    const g = parseRange(text)
    return g && shiftRange(g, axis, at, count)
  }
  if (sheet.tables) sheet.tables = sheet.tables.flatMap(t => {
    const g = shift(t.range)
    if (!g) return []
    const old = parseRange(t.range)!
    const types = Array<TableColumn>(g.c2 - g.c1 + 1).fill('Auto')
    t.types.forEach((type, i) => {
      const c = axis === 'c' ? move(old.c1 + i) : old.c1 + i
      if (c >= g.c1 && c <= g.c2) types[c - g.c1] = type
    })
    return [{ ...t, range: rangeStr(g), types }]
  })
  if (sheet.filterViews) sheet.filterViews = sheet.filterViews.flatMap(v => {
    const g = shift(v.range)
    if (!g) return []
    const filters = axis === 'r' ? v.filters : Object.fromEntries(Object.entries(v.filters)
      .map(([key, values]) => [move(Number(key)), values] as const).filter(([c]) => c >= 0))
    return [{ ...v, range: rangeStr(g), filters }]
  })
  if (sheet.namedRanges) sheet.namedRanges = sheet.namedRanges.flatMap(n => {
    const g = shift(n.range)
    return g ? [{ ...n, range: rangeStr(g) }] : []
  })
  if (sheet.printArea) sheet.printArea = sheet.printArea.split('&&').flatMap(x => {
    const g = shift(x)
    return g ? [rangeStr(g)] : []
  }).join('&&') || undefined
}
