import type { Cell, Sheet, SheetPivot } from '../types'
import { addr, inRange, parseAddr, parseRange, type Range } from './address'
import { tableAt, typeError } from './tables'
import { formatValue } from './format'
import { shiftFormula } from './formula'

export function label(cell?: Cell) {
  return formatValue(cell?.v, cell?.s?.fmt)
}

export function hiddenRows(sheet: Sheet) {
  const hidden = new Set(sheet.hiddenRows)
  const g = sheet.autoFilter && parseRange(sheet.autoFilter)
  if (g) for (const [col, values] of Object.entries(sheet.filters || {})) {
    const allowed = new Set(values)
    for (let r = g.r1 + 1; r <= g.r2; r++) {
      if (!allowed.has(label(sheet.cells[addr(r, Number(col))]))) hidden.add(r)
    }
  }
  return hidden
}

export function listValues(cell: Cell | undefined, sheet: Sheet): string[] | undefined {
  const rule = cell?.validation
  if (rule?.type !== 'list') return
  const source = String(rule.formulae?.[0] ?? '')
  if (source.startsWith('"') && source.endsWith('"')) return source.slice(1, -1).split(',')
  const g = parseRange(source.replace(/^=/, ''))
  if (!g || (g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1) > 10000) return
  const values = new Set<string>()
  for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) {
    const text = label(sheet.cells[addr(r, c)])
    if (text) values.add(text)
  }
  return [...values]
}

export function editProblem(before: Sheet, after: Sheet): string | undefined {
  const protection = before.protection
  const ranges = protection?.ranges?.map(x => parseRange(x)).filter(x => !!x) ?? []
  if (protection && (before.merges !== after.merges || (protection.sheet &&
    (JSON.stringify(before.colWidths) !== JSON.stringify(after.colWidths) ||
     JSON.stringify(before.rowHeights) !== JSON.stringify(after.rowHeights) ||
     before.hiddenRows !== after.hiddenRows || before.hiddenCols !== after.hiddenCols)))) return 'Unprotect the sheet before changing its layout.'
  function check(a: string) {
    const old = before.cells[a], next = after.cells[a]
    if (old === next) return
    if ((next?.spill || (old?.spill && next?.v == null && !next?.f)) &&
      old?.s === next?.s && old?.validation === next?.validation && old?.checkbox === next?.checkbox) return
    if (old?.f && old.f === next?.f && old.s === next.s && old.validation === next.validation && old.checkbox === next.checkbox) return
    if (protection) {
      const p = parseAddr(a)!
      if ((protection.sheet && old?.s?.locked !== false) || ranges.some(g => inRange(g, p.r, p.c))) return a + ' is protected. Review protection in Data.'
    }
    if (next?.v == null || next.v === old?.v || next.f) return
    if (after.tables?.length) {
      const p = parseAddr(a)!
      const t = tableAt(after, p.r, p.c)
      if (t && !t.header && typeError(t.type, next.v)) return a + ' requires a ' + t.type.toLowerCase() + ' value.'
    }
    if (next.checkbox && typeof next.v !== 'boolean') return a + ' requires TRUE or FALSE.'
    const rule = next.validation
    if (rule && (rule.type === 'whole' || rule.type === 'decimal') && rule.operator === 'between' &&
      rule.showErrorMessage !== false && rule.formulae.length === 2 && rule.formulae.every(Number.isFinite)) {
      const [min, max] = rule.formulae
      if (typeof next.v !== 'number' || next.v < min || next.v > max || (rule.type === 'whole' && !Number.isInteger(next.v))) {
        return `${a} requires a ${rule.type === 'whole' ? 'whole number' : 'number'} between ${min} and ${max}.`
      }
    }
    const options = listValues(next, after)
    if (options && next.chips?.multiple) {
      if (String(next.v).split(',').some(v => !options.includes(v.trim()))) return 'Choose values from the list in ' + a + '.'
      return
    }
    if (options && next.validation?.showErrorMessage !== false && !options.includes(String(next.v)) && !options.includes(label(next))) return 'Choose a value from the list in ' + a + '.'
  }
  for (const a in after.cells) {
    const error = check(a)
    if (error) return error
  }
  if (protection) for (const a in before.cells) if (!after.cells[a]) {
    const error = check(a)
    if (error) return error
  }
}

export function reorder(sheet: Sheet, g: Range, col: number, action: 'asc' | 'desc' | 'unique', headers: boolean) {
  const first = g.r1 + Number(headers)
  for (const table of sheet.tables ?? []) {
    const t = parseRange(table.range)!
    if (g.c2 < t.c1 || g.c1 > t.c2 || g.r2 < t.r1 || first > t.r2) continue
    if (g.c1 > t.c1 || g.c2 < t.c2 || first <= t.r1 || g.r2 > t.r2)
      throw new Error('Select complete rows within the table and keep the header in place.')
  }
  for (const a in sheet.cells) {
    if (!sheet.cells[a].spill) continue
    const p = parseAddr(a)!
    if (inRange(g, p.r, p.c)) throw new Error('Select the source data to sort or remove duplicates. This range contains array results.')
  }
  if (sheet.merges?.some(x => {
    const m = parseRange(x)
    return m && m.r1 <= g.r2 && m.r2 >= g.r1 && m.c1 <= g.c2 && m.c2 >= g.c1
  })) throw new Error('Unmerge cells in this range first.')
  const rows = Array.from({ length: g.r2 - first + 1 }, (_, i) => first + i)
  const cells = sheet.cells
  let order: number[]
  if (action === 'unique') {
    const seen = new Set<string>()
    order = rows.filter(r => {
      const values = []
      for (let c = g.c1; c <= g.c2; c++) values.push(cells[addr(r, c)]?.v ?? null)
      const key = JSON.stringify(values)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  } else {
    const cmp = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    order = [...rows].sort((a, b) => {
      const x = cells[addr(a, col)]?.v, y = cells[addr(b, col)]?.v
      if (x == null || y == null) return Number(x == null) - Number(y == null)
      return (action === 'asc' ? 1 : -1) * (typeof x === 'number' && typeof y === 'number' ? x - y : cmp.compare(String(x), String(y)))
    })
  }
  const next = { ...cells }
  rows.forEach((r, i) => {
    const from = order[i]
    if (from === r) return
    for (let c = g.c1; c <= g.c2; c++) {
      const a = addr(r, c), cell = from === undefined ? undefined : cells[addr(from, c)]
      if (!cell) delete next[a]
      else next[a] = cell.f ? { ...cell, f: shiftFormula(cell.f, r - from, 0) } : cell
    }
  })
  sheet.cells = next
  return rows.length - order.length
}

export function makePivot(source: Sheet, pivot: SheetPivot, name: string): Sheet {
  const g = parseRange(pivot.range)
  if (!g || g.r2 <= g.r1 || g.r2 > 1048575 || [pivot.row, pivot.value, pivot.column ?? pivot.row].some(c => c < g.c1 || c > g.c2)) throw new Error('Select a source range with a header and data.')
  const result: Sheet = { name, pivot, cells: {}, colWidths: { 0: 160 }, frozen: { rows: 1, cols: 1 } }
  const groups = new Map<string, Map<string, number[]>>()
  const columns = new Set<string>()
  const title = (c: number) => label(source.cells[addr(g.r1, c)]) || addr(g.r1, c)
  const metric = pivot.aggregate + ' of ' + title(pivot.value)
  for (let r = g.r1 + 1; r <= g.r2; r++) {
    const key = label(source.cells[addr(r, pivot.row)]) || '(blank)'
    const col = pivot.column === undefined ? metric : label(source.cells[addr(r, pivot.column)]) || '(blank)'
    const v = source.cells[addr(r, pivot.value)]?.v
    if (v == null && key === '(blank)') continue
    columns.add(col)
    if (!groups.has(key)) groups.set(key, new Map())
    const group = groups.get(key)!
    if (!group.has(col)) group.set(col, [])
    if (pivot.aggregate === 'Count' ? v != null : typeof v === 'number') group.get(col)!.push(typeof v === 'number' ? v : 1)
    if (columns.size > 16383 || columns.size * groups.size > 1000000) throw new Error('Choose fewer pivot categories.')
  }
  const header = { b: true, bg: '#244b74', color: '#ffffff' }
  result.cells.A1 = { v: title(pivot.row), s: header }
  const keys = [...columns]
  keys.forEach((k, i) => {
    result.cells[addr(0, i + 1)] = { v: k, s: header }
    result.colWidths![i + 1] = 132
  })
  let r = 0
  groups.forEach((group, key) => {
    result.cells[addr(++r, 0)] = { v: key, s: { b: true } }
    keys.forEach((k, i) => {
      const vs = group.get(k)
      if (!vs?.length) return
      const total = vs.reduce((a, b) => a + b, 0)
      const v = pivot.aggregate === 'Count' ? vs.length : pivot.aggregate === 'Average' ? total / vs.length :
        pivot.aggregate === 'Min' ? vs.reduce((a, b) => Math.min(a, b)) :
        pivot.aggregate === 'Max' ? vs.reduce((a, b) => Math.max(a, b)) : total
      result.cells[addr(r, i + 1)] = { v }
    })
  })
  return result
}
