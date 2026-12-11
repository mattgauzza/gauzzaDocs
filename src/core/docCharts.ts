import fs from 'node:fs'
import { kindOf } from '../shared/kinds'
import { type ChartLink, type DesignLink, type LinkedDrawing, designHash, drawLinked, refreshCharts, refreshDesigns, sheetPathOf, svgDataUrl } from '../shared/sheet/docChart'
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

/**
 * A document's linked designs drawn from their files on disk, as Insert > Design draws them (core/design/export.ts
 * designImage), so the hash matches the open editor's. A PNG picture can't be drawn without the app: when its design
 * changed, it is left as it was and counted as missing.
 */
export function diskDesigns(docPath: string): (link: DesignLink) => Promise<{ hash: string; src: () => string } | null> {
  return async link => {
    const file = sheetPathOf(docPath, link.design)
    if (kindOf(file) !== 'design' || !fs.existsSync(file)) return null
    try {
      const { designImage } = await import('./design/export')
      const { runOffline } = await import('./ops')
      const img = await designImage({ format: 'svg', artboard: link.artboard }, { run: op => runOffline(file, op) })
      const svg = typeof img.data === 'string' ? img.data : Buffer.from(img.data).toString('utf8')
      const hash = designHash(svg)
      if (link.format === 'png' && hash !== link.hash) return null
      return { hash, src: () => svgDataUrl(svg) }
    } catch {
      return null
    }
  }
}

/** The document's html with every linked chart and design as its file on disk shows it now (unchanged ones untouched). */
export async function refreshFromDisk(html: string, docPath: string) {
  const charts = await refreshCharts(html, diskCharts(docPath))
  const designs = await refreshDesigns(charts.html, diskDesigns(docPath))
  return { html: designs.html, changed: charts.changed + designs.changed, missing: charts.missing + designs.missing, charts, designs }
}
