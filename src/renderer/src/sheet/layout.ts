import { addr, parseRange, usedSize } from '../../../shared/sheet/address'
import { listValues } from '../../../shared/sheet/data'
import { mergeAt } from '../../../shared/sheet/extras'
import { tableAt } from '../../../shared/sheet/tables'
import type { Cell, CellStyle, Sheet, Workbook } from '../../../shared/types'

export const DEF_W = 100
export const DEF_H = 21
export const RH = 46 // row header width
export const CH = 24 // column header height

/** Offsets along one axis: pos[i] is where item i starts, pos[n] the total length. */
export interface Axis {
  n: number
  pos: Float64Array
  size(i: number): number
  /** Index of the item covering pixel `px` (clamped). */
  at(px: number): number
}

export function makeAxis(n: number, def: number, sizes?: Record<number, number>, hidden?: Set<number>): Axis {
  const pos = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) pos[i + 1] = pos[i] + (hidden?.has(i) ? 0 : sizes?.[i] ?? def)
  return {
    n,
    pos,
    size: i => (i < n ? pos[i + 1] - pos[i] : sizes?.[i] ?? def),
    at: px => {
      let lo = 0, hi = n - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (pos[mid] <= px) lo = mid
        else hi = mid - 1
      }
      return Math.max(0, lo)
    }
  }
}

export const TABLE_BAR = 28

/** Title space belongs to the table, never to the saved row height or a cell's address. */
export function makeSheetRows(n: number, heights: Sheet['rowHeights'], hidden: Set<number>, tables: Sheet['tables']) {
  const headers = new Set<number>()
  const sizes = { ...heights }
  for (const table of tables ?? []) {
    const g = parseRange(table.range)
    if (!g || hidden.has(g.r1) || headers.has(g.r1)) continue
    headers.add(g.r1)
    sizes[g.r1] = TABLE_BAR + (heights?.[g.r1] ?? 28)
  }
  const axis = makeAxis(n, DEF_H, sizes, hidden)
  const gap = (i: number) => headers.has(i) ? TABLE_BAR : 0
  return { ...axis, gap, start: (i: number) => axis.pos[i] + gap(i), size: (i: number) => axis.size(i) - gap(i) }
}

const usedCache = new WeakMap<Record<string, Cell>, { rows: number; cols: number }>()
/** usedSize, memoized per cells map (maps are replaced, never mutated, once the editor holds them). */
export function used(cells: Record<string, Cell>) {
  let u = usedCache.get(cells)
  if (!u) {
    u = usedSize(cells)
    usedCache.set(cells, u)
  }
  return u
}

const formulaCache = new WeakMap<Record<string, Cell>, boolean>()
export function hasFormulas(cells: Record<string, Cell>) {
  let h = formulaCache.get(cells)
  if (h === undefined) {
    h = false
    for (const k in cells) if (cells[k].f) { h = true; break }
    formulaCache.set(cells, h)
  }
  return h
}

export function dims(sheet: Sheet, minR = 0, minC = 0) {
  const u = used(sheet.cells)
  return { rows: Math.max(1000, u.rows + 100, minR + 50), cols: Math.max(26, u.cols + 5, minC + 5) }
}

/** Number format with one more/less decimal place. */
export function bumpDecimals(fmt: string | undefined, delta: number, value: unknown): string {
  let f = !fmt || fmt === 'general' ? '' : fmt
  if (!f) {
    const s = typeof value === 'number' ? String(value) : ''
    const d = s.includes('.') ? s.split('.')[1].length : 0
    f = d ? '0.' + '0'.repeat(d) : '0'
  }
  if (f === 'date' || f === 'datetime') return f
  const m = f.match(/^(.*?0)(\.0+)?(.*)$/)
  if (!m) return f
  const cur = m[2] ? m[2].length - 1 : 0
  const n = Math.max(0, Math.min(10, cur + delta))
  return m[1] + (n ? '.' + '0'.repeat(n) : '') + m[3]
}

export const REF_COLORS = ['#1a73e8', '#e8710a', '#9334e6', '#188038', '#d93025', '#12b5cb', '#f538a0']

/**
 * One undo step, stored compactly: sheets whose cells map is shared with the neighboring state are kept by
 * reference (free), changed ones as a diff against the state the step is applied to.
 */
export interface Snap {
  active: number
  sheets: { meta: Omit<Sheet, 'cells'>; cells: Record<string, Cell> | null; diff?: Record<string, Cell | null> }[]
}
/** Step that turns `next` back into `prev`. */
export function makeSnap(prev: Workbook, next: Workbook, active: number): Snap {
  return {
    active,
    sheets: prev.sheets.map((ps, i) => {
      const { cells, ...meta } = ps
      if (next.sheets.some(ns => ns.cells === cells) || !next.sheets[i]) return { meta, cells }
      const nc = next.sheets[i].cells
      const diff: Record<string, Cell | null> = {}
      for (const k in cells) if (nc[k] !== cells[k]) diff[k] = cells[k]
      for (const k in nc) if (!(k in cells)) diff[k] = null
      return { meta, cells: null, diff }
    })
  }
}
export function applySnap(s: Snap, cur: Workbook): Workbook {
  return {
    sheets: s.sheets.map((x, i) => {
      if (x.cells) return { ...x.meta, cells: x.cells }
      const cells = { ...cur.sheets[i].cells }
      for (const k in x.diff) {
        const v = x.diff[k]
        if (v) cells[k] = v
        else delete cells[k]
      }
      return { ...x.meta, cells }
    })
  }
}

export const cellFont = (s?: CellStyle) =>
  `${s?.i ? 'italic ' : ''}${s?.b ? 'bold ' : ''}${Math.round((s?.size || 10) * 4 / 3)}px/1.2 ${s?.font || 'Arial'}, "Segoe UI", sans-serif`

let pen: CanvasRenderingContext2D | null | undefined
const widths = new Map<string, number>()
/** How wide a cell's text is drawn, in pixels (its longest line). */
export function textWidth(text: string, s?: CellStyle): number {
  const font = cellFont(s)
  const key = font + '\n' + text
  let w = widths.get(key)
  if (w === undefined) {
    if (pen === undefined) pen = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
    if (pen) pen.font = font
    // without a canvas (tests) a letter is taken as half its font's size
    w = Math.max(...text.split('\n').map(line => pen ? pen.measureText(line).width : line.length * (s?.size || 10) * 2 / 3))
    if (widths.size > 5000) widths.clear()
    widths.set(key, w)
  }
  return w
}

/**
 * What a number shows as in `room` pixels: itself, or a row of # when it doesn't fit, as in Excel. With its last
 * digits cut off it would read as another number.
 */
export function fitNumber(text: string, s: CellStyle | undefined, room: number): string {
  return textWidth(text, s) <= room + 0.5 ? text : '#'.repeat(Math.max(1, Math.floor(room / textWidth('#', s))))
}

/** What a cell loses of its width to padding and its grid line. */
const CELL_PAD = 7
/**
 * Text too long for its cell runs over the empty cells to its right: the last column it reaches, `c` itself
 * when it fits or something is in the way. It takes only the cells it needs, so the rest keep their grid lines.
 * `s` is the style the cell is drawn with, conditional formats included.
 */
export function spillEnd(sheet: Sheet, r: number, c: number, text: string, s: CellStyle | undefined, cols: { n: number; size(c: number): number }): number {
  const { cells } = sheet
  const cell = cells[addr(r, c)]
  if (!text || !cell || typeof cell.v === 'number' || typeof cell.v === 'boolean' || cell.checkbox || s?.border || s?.wrap || (s?.align ?? 'left') !== 'left') return c
  if (cell.f && String(cell.v).startsWith('#')) return c // an error, which is centered
  const need = textWidth(text, s) + CELL_PAD
  let width = cols.size(c)
  if (need <= width || tableAt(sheet, r, c) || listValues(cell, sheet) || mergeAt(sheet, r, c)) return c
  let end = c
  for (let k = c + 1; width < need && k <= Math.min(c + 10, cols.n - 1); k++) {
    const x = cells[addr(r, k)]
    if (x && (x.v != null || x.f || x.s?.bg || x.s?.border || x.validation)) break
    if (tableAt(sheet, r, k) || mergeAt(sheet, r, k)) break
    width += cols.size(k)
    end = k
  }
  return end
}

/**
 * The cell a pointer is over, from the cells under it, topmost first. A text cell that spills over its empty
 * neighbours is drawn on top of them, so past its own column the cell beneath it is the one meant.
 */
export function cellUnder(hits: { r: number; c: number; spills: boolean }[]): { r: number; c: number } | null {
  const hit = hits[0]?.spills && hits[1] ? hits[1] : hits[0]
  return hit ? { r: hit.r, c: hit.c } : null
}
