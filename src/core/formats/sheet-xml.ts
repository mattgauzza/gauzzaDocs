import fs from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import type { Document, Element } from '@xmldom/xmldom'
import type { Sheet } from '../../shared/types'
import { addr, parseRange } from '../../shared/sheet/address'

const xml = (text: string) => new DOMParser().parseFromString(text, 'application/xml')
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const nodes = (root: Element | Document, name: string) => Array.from(root.getElementsByTagNameNS(main, name))

const numericRules = new Set(['whole', 'decimal', 'textLength', 'date'])
export const needsXmlRead = (s: Sheet) => !!(s.protection?.excel || s.autoFilter ||
  Object.values(s.cells).some(c => c.validation && numericRules.has(c.validation.type)))
const needsXmlWrite = (s: Sheet) => !!(s.filters || s.nativeFilters || s.protection?.excel?.attributes ||
  Object.values(s.cells).some(c => c.validation?.type === 'date'))

// ExcelJS coerces numeric and date operands even when they are cell references or expressions.
function readValidationFormulae(doc: Document, sheet: Sheet) {
  for (const rule of nodes(doc, 'dataValidation')) {
    if (!numericRules.has(rule.getAttribute('type') ?? '')) continue
    const formulae = ['formula1', 'formula2'].flatMap(key => {
      const value = nodes(rule, key)[0]?.textContent
      if (value == null) return []
      return [value.trim() && Number.isFinite(Number(value)) ? Number(value) : value]
    })
    for (const ref of (rule.getAttribute('sqref') ?? '').split(/\s+/)) {
      const range = parseRange(ref)
      if (!range) continue
      for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) {
        const validation = sheet.cells[addr(r, c)]?.validation
        if (validation) validation.formulae = formulae
      }
    }
  }
}

/** ExcelJS skips the legacy protection password attribute and value-filter criteria. */
export async function readWorksheetXml(file: string, sheets: Sheet[]) {
  const zip = await JSZip.loadAsync(await fs.readFile(file))
  const rels = await zip.file('xl/_rels/workbook.xml.rels')?.async('string')
  const workbook = await zip.file('xl/workbook.xml')?.async('string')
  if (!rels || !workbook) return
  const targets = new Map(Array.from(xml(rels).getElementsByTagNameNS('*', 'Relationship'))
    .map(r => [r.getAttribute('Id'), r.getAttribute('Target')]))
  for (const entry of nodes(xml(workbook), 'sheet')) {
    const sheet = sheets.find(s => s.name === entry.getAttribute('name'))
    if (!sheet || !needsXmlRead(sheet)) continue
    const target = targets.get(entry.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id'))
    if (!target) continue
    const name = target.startsWith('/') ? target.slice(1) : path.posix.join('xl', target)
    const content = await zip.file(name)?.async('string')
    if (!content) continue
    const doc = xml(content)
    readValidationFormulae(doc, sheet)
    const protection = nodes(doc, 'sheetProtection')[0]
    if (protection && sheet.protection) {
      const attrs = Object.fromEntries(Array.from(protection.attributes).map(a => [a.name, a.value]))
      const excel = (sheet.protection.excel ??= {})
      sheet.protection.sheet = attrs.sheet === '1' || attrs.sheet === 'true'
      excel.attributes = attrs
      if (attrs.password) excel.password = attrs.password
    }
    const range = parseRange(sheet.autoFilter ?? '')
    const autoFilter = nodes(doc, 'autoFilter')[0]
    if (!range || !autoFilter) continue
    for (const col of nodes(autoFilter, 'filterColumn')) {
      const filters = nodes(col, 'filters')[0]
      const index = range.c1 + Number(col.getAttribute('colId'))
      if (!filters || Array.from(filters.childNodes).some(n => n.nodeType === 1 && (n as Element).localName !== 'filter')) {
        ;(sheet.nativeFilters ??= {})[index] = new XMLSerializer().serializeToString(col)
        continue
      }
      const values = nodes(filters, 'filter').map(f => f.getAttribute('val') ?? '')
      if (['1', 'true'].includes(filters.getAttribute('blank') ?? '')) values.push('')
      ;(sheet.filters ??= {})[index] = values
    }
  }
}

export async function writeWorksheetXml(bytes: Uint8Array, sheets: Sheet[]) {
  if (!sheets.some(needsXmlWrite)) return bytes
  const zip = await JSZip.loadAsync(bytes)
  for (const [i, sheet] of sheets.entries()) {
    if (!needsXmlWrite(sheet)) continue
    const name = `xl/worksheets/sheet${i + 1}.xml`
    const doc = xml(await zip.file(name)!.async('string'))
    const protection = nodes(doc, 'sheetProtection')[0]
    for (const rule of nodes(doc, 'dataValidation')) {
      if (rule.getAttribute('type') !== 'date') continue
      const a = rule.getAttribute('sqref')?.split(/[:\s]/)[0] ?? ''
      const values = sheet.cells[a]?.validation?.formulae
      values?.forEach((value, j) => {
        const node = nodes(rule, 'formula' + (j + 1))[0]
        if (node && !(value instanceof Date)) node.textContent = String(value)
      })
    }
    const original = sheet.protection?.excel?.attributes
    if (protection && original && typeof original === 'object') {
      for (const [key, value] of Object.entries(original)) protection.setAttribute(key, String(value))
    }
    const autoFilter = nodes(doc, 'autoFilter')[0]
    const range = parseRange(sheet.autoFilter ?? '')
    if (autoFilter && range) {
      for (const [index, text] of Object.entries(sheet.nativeFilters ?? {})) {
        if (sheet.filters?.[Number(index)] || Number(index) < range.c1 || Number(index) > range.c2) continue
        const col = xml(text).documentElement
        if (col?.localName !== 'filterColumn' || col.namespaceURI !== main) continue
        col.setAttribute('colId', String(Number(index) - range.c1))
        autoFilter.appendChild(doc.importNode(col, true))
      }
      for (const [index, values] of Object.entries(sheet.filters ?? {})) {
        if (Number(index) < range.c1 || Number(index) > range.c2) continue
        const col = doc.createElementNS(main, 'filterColumn')
        col.setAttribute('colId', String(Number(index) - range.c1))
        const filters = doc.createElementNS(main, 'filters')
        for (const value of values) {
          if (value === '') filters.setAttribute('blank', '1')
          else {
            const filter = doc.createElementNS(main, 'filter')
            filter.setAttribute('val', value)
            filters.appendChild(filter)
          }
        }
        col.appendChild(filters)
        autoFilter.appendChild(col)
      }
    }
    zip.file(name, new XMLSerializer().serializeToString(doc))
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}
