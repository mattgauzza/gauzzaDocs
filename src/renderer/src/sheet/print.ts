import { display } from '../../../shared/ops/sheet'
import { type Range, addr, parseAddr, parseRange } from '../../../shared/sheet/address'
import { hiddenRows } from '../../../shared/sheet/data'
import { chartData, chartSvg, conditionalStyle, mergeAt, mergedStyle } from '../../../shared/sheet/extras'
import { tableAt, typedCell } from '../../../shared/sheet/tables'
import type { CellStyle, Sheet, Workbook } from '../../../shared/types'
import { DEF_W, spillEnd, textWidth } from './layout'

export function borderLine(edge: { style: string; color?: string }) {
  const width = edge.style === 'thick' || edge.style === 'double' ? 3 : edge.style.startsWith('medium') ? 2 : 1
  const line = /dash/i.test(edge.style) ? 'dashed' : edge.style === 'dotted' || edge.style === 'double' ? edge.style : 'solid'
  return width + 'px ' + line + ' ' + (edge.color || 'currentColor')
}

/**
 * The cells there is something to see in. A blank cell that only has a font or a size isn't one: picking a font size
 * for the whole sheet must not print a thousand empty rows of 26 columns, shrunk to fit the page.
 */
function printRange(sheet: Sheet): Range | null {
  let r2 = -1, c2 = -1
  const reach = (r: number, c: number) => { r2 = Math.max(r2, r); c2 = Math.max(c2, c) }
  for (const a in sheet.cells) {
    const { v, f, s, checkbox } = sheet.cells[a]
    if ((v == null || v === '') && !f && !checkbox && !s?.bg && !s?.border) continue
    const p = parseAddr(a)
    if (!p) continue
    const m = sheet.merges?.length ? mergeAt(sheet, p.r, p.c) : null
    reach(m ? m.r2 : p.r, m ? m.c2 : p.c)
  }
  for (const t of sheet.tables ?? []) {
    const g = parseRange(t.range)
    if (g) reach(g.r2, g.c2)
  }
  return r2 < 0 ? null : { r1: 0, c1: 0, r2, c2 }
}

/** The used range of a sheet as a printable HTML table, with merged cells, conditional formats and charts. */
export function printHtml(wb: Workbook, si: number): string {
  const sheet = wb.sheets[si]
  const used = printRange(sheet)
  const area = sheet.printArea && parseRange(sheet.printArea.split('&&')[0])
  const g = area && used ? { ...area, r2: Math.min(area.r2, used.r2), c2: Math.min(area.c2, used.c2) } : used
  const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!)
  if (!g && !sheet.charts?.length) return `<p>${esc(sheet.name)} is empty.</p>`
  // The sheet has the page to itself up to the printer's margins, and its columns keep the widths they have on screen (but for numbers, below):
  // columns that grew with their text made the page shrink to fit, which undid a bigger font size.
  let html = `<style>body{max-width:none;margin:0;padding:0}table{table-layout:fixed;border-collapse:collapse;font:10pt/1.2 Arial,sans-serif}td{border:1px solid #ccc;padding:2px 3px;white-space:pre;overflow:hidden}.charts{margin-top:16px;color:#202124}.charts svg{display:block;margin:0 0 16px}</style>`
  if (g) {
    const hiddenR = hiddenRows(sheet)
    const hiddenC = new Set(sheet.hiddenCols)
    const styleAt = (r: number, c: number): CellStyle | undefined => {
      const s = sheet.cells[addr(r, c)]?.s
      return sheet.conditional?.length ? mergedStyle(s, conditionalStyle(wb, si, r, c)) : s
    }
    const cellAt = (r: number, c: number) => {
      const cell = sheet.cells[addr(r, c)]
      const table = tableAt(sheet, r, c)
      return table && !table.header ? typedCell(cell, table.type) : cell
    }
    const wider = new Map<number, number>()
    const size = (c: number) => hiddenC.has(c) ? 0 : wider.get(c) ?? sheet.colWidths?.[c] ?? DEF_W
    // A number with its last digits cut off reads as another number, so a column grows to fit its numbers (only those:
    // long text is cut off as on screen).
    for (const a in sheet.cells) {
      const p = parseAddr(a)
      if (!p || p.r < g.r1 || p.r > g.r2 || p.c < g.c1 || p.c > g.c2 || hiddenR.has(p.r) || hiddenC.has(p.c)) continue
      const cell = cellAt(p.r, p.c)
      if (typeof cell?.v !== 'number' || cell.checkbox) continue
      const s = styleAt(p.r, p.c)
      if (s?.wrap) continue // it breaks onto more lines instead
      const m = sheet.merges?.length ? mergeAt(sheet, p.r, p.c) : null
      if (m && (m.r1 !== p.r || m.c1 !== p.c)) continue
      let width = 0
      for (let c = p.c; c <= (m ? Math.min(m.c2, g.c2) : p.c); c++) width += size(c)
      // the grid's font is in whole pixels, the page's isn't
      const px = (s?.size || 10) * 4 / 3
      const need = Math.ceil(textWidth(display(cell), s) * px / Math.round(px)) + (s?.border ? 10 : 7) // padding and lines
      if (need > width) wider.set(p.c, size(p.c) + need - width)
    }
    // Text that runs over the empty cells beside it does so on paper too, past the last used column if it has to.
    const spills = new Map<string, number>()
    const n = area ? g.c2 + 1 : Infinity
    for (const a in sheet.cells) {
      const p = parseAddr(a)
      if (!p || p.r < g.r1 || p.r > g.r2 || p.c < g.c1 || p.c > g.c2 || hiddenR.has(p.r) || hiddenC.has(p.c)) continue
      const end = spillEnd(sheet, p.r, p.c, display(sheet.cells[a]), styleAt(p.r, p.c), { n, size })
      if (end > p.c) spills.set(a, end)
    }
    const last = Math.max(g.c2, ...new Set(spills.values()))
    let total = 0
    for (let c = g.c1; c <= last; c++) total += size(c)
    html += `<table style="width:${total}px"><colgroup>`
    for (let c = g.c1; c <= last; c++) if (!hiddenC.has(c)) html += `<col style="width:${size(c)}px">`
    html += '</colgroup>'
    const hidden = new Set<string>()
    for (let r = g.r1; r <= g.r2; r++) {
      if (hiddenR.has(r)) continue
      html += sheet.rowHeights?.[r] ? `<tr style="height:${sheet.rowHeights[r]}px">` : '<tr>'
      let covered = -1 // the column the text of a cell to the left reaches
      for (let c = g.c1; c <= last; c++) {
        const a = addr(r, c)
        if (hiddenC.has(c) || hidden.has(a)) continue
        const table = tableAt(sheet, r, c)
        const cell = cellAt(r, c)
        const m = sheet.merges?.length ? mergeAt(sheet, r, c) : null
        let span = ''
        if (m) {
          const r2 = Math.min(m.r2, g.r2), c2 = Math.min(m.c2, g.c2)
          for (let rr = r; rr <= r2; rr++) for (let cc = c; cc <= c2; cc++) if (rr !== r || cc !== c) hidden.add(addr(rr, cc))
          if (r2 > r) span += ` rowspan="${r2 - r + 1}"`
          if (c2 > c) span += ` colspan="${c2 - c + 1}"`
        }
        const s = styleAt(r, c)
        const css: string[] = []
        const end = spills.get(a)
        if (end) (covered = end, css.push('overflow:visible'))
        if (c < covered) css.push('border-right-style:hidden')
        if (table?.header) css.push('font-weight:bold', 'background:#205949', 'color:white')
        if (s?.font && /^[\w -]+$/.test(s.font)) css.push(`font-family:'${s.font}'`)
        if (s?.vertical) css.push('vertical-align:' + s.vertical)
        if (s?.border) for (const [side, edge] of Object.entries(s.border)) {
          if (edge) css.push('border-' + side + ':' + borderLine(edge))
        }
        if (s?.b) css.push('font-weight:bold')
        if (s?.i) css.push('font-style:italic')
        if (s?.u) css.push('text-decoration:underline')
        if (s?.s) css.push('text-decoration:line-through')
        if (s?.color) css.push(`color:${s.color}`)
        if (s?.bg) css.push(`background:${s.bg}`)
        if (s?.size) css.push(`font-size:${s.size}pt`)
        if (s?.wrap) css.push('white-space:pre-wrap', 'overflow-wrap:anywhere')
        css.push(`text-align:${s?.align ?? (typeof cell?.v === 'number' ? 'right' : 'left')}`)
        let text = cell?.checkbox ? (cell.v ? '☑' : '☐') : esc(display(cell))
        if (end) {
          let width = -7 // the cell's padding and line
          for (let k = c; k <= end; k++) width += size(k)
          text = `<div style="width:${width}px;overflow:hidden">${text}</div>`
        }
        html += `<td${span} style="${esc(css.join(';'))}">${text}</td>`
      }
      html += '</tr>'
    }
    html += '</table>'
  }
  if (sheet.charts?.length) html += `<div class="charts">${sheet.charts.map(ch => chartSvg(ch, chartData(sheet, ch))).join('')}</div>`
  return html
}
