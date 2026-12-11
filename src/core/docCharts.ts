import fs from 'node:fs'
import { kindOf } from '../shared/kinds'
import { type ChartLink, type LinkedDrawing, drawLinked, refreshCharts, sheetPathOf } from '../shared/sheet/docChart'
import type { Workbook } from '../shared/types'
import { loadSheet } from './formats/sheet'

/**
 * A document's linked charts drawn from their sheets on disk (shared/sheet/docChart.ts), for what runs without the
 * open editor: Convert to, and the CLI. Each sheet is read once per call. A sheet that is gone or unreadable leaves its
 * charts as they were.
 */
export function diskCharts(docPath: string): (link: ChartLink) => Promise<LinkedDrawing | null> {
  const books = new Map<string, Promise<Workbook | null>>()
  const book = (file: string) => {
    let p = books.get(file)
    if (!p) {
      p = (async () => {
        if (kindOf(file) !== 'sheet' || !fs.existsSync(file)) return null
        try {
          return (await loadSheet(file)).workbook
        } catch {
          return null
        }
      })()
      books.set(file, p)
    }
    return p
  }
  return async link => {
    const wb = await book(sheetPathOf(docPath, link.sheet))
    if (!wb) return null
    const d = drawLinked(wb, link)
    return 'error' in d ? null : d
  }
}

/** The document's html with every linked chart showing its sheet as it is on disk now (unchanged ones untouched). */
export async function refreshFromDisk(html: string, docPath: string) {
  return refreshCharts(html, diskCharts(docPath))
}
