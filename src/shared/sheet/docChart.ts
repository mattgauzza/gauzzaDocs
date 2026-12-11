import { baseName } from '../kinds'
import type { Sheet, Workbook } from '../types'
import { type ChartType, type SheetChart, chartData, chartSvg, checkChart } from './extras'

/**
 * A chart from a sheet, in a document, that stays linked to the sheet (Insert > Chart from sheet, `gdocs doc chart`).
 *
 * In the document it is an ordinary picture, so every format keeps something to show: the chart as it last looked
 * (SVG, or PNG in Word files) with the link beside it in `data-sheet-chart`:
 *
 *   <img src="data:image/svg+xml;base64,..." alt="Chart: Sales" width="480" data-sheet-chart='{"sheet":"sales.xlsx","chart":"chart1","hash":"..."}'>
 *
 * The open editor draws it from the sheet as it is now and puts the new picture in when the sheet changes; `hash` says
 * which drawing the picture shows, so opening a document whose sheet hasn't changed changes nothing. Markdown keeps
 * the tag as raw HTML and Word keeps the link in the picture's hidden title (core/formats/doc.ts). An export, a print or
 * Convert to bakes the chart in: the picture stays and the link goes (bakeCharts).
 *
 * Pure and isomorphic: the editor, the CLI, the ops and the file formats all use this.
 */

export const CHART_ATTR = 'data-sheet-chart'

export interface ChartLink {
  /** The sheet file: relative to the document's folder ("data/sales.xlsx") when it is in or under it, else absolute. */
  sheet: string
  /** The worksheet, by name; the first when left out. */
  tab?: string
  /** One of that worksheet's charts, by id: the document follows it as the sheet changes it. */
  chart?: string
  /** Or a chart of the document's own over a range of the worksheet (when `chart` is left out). */
  range?: string
  type?: ChartType
  title?: string
  series?: string[]
  /** What the stored picture shows (chartHash of its drawing). */
  hash?: string
}

/** The link stored in the attribute, or null when it isn't one (nothing to follow: the picture stays as it is). */
export function parseLink(raw: string | null | undefined): ChartLink | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Record<string, unknown>
    if (!o || typeof o !== 'object' || typeof o.sheet !== 'string' || !o.sheet.trim()) return null
    const link: ChartLink = { sheet: o.sheet }
    for (const k of ['tab', 'chart', 'range', 'title', 'hash'] as const) if (typeof o[k] === 'string' && o[k]) link[k] = o[k] as string
    if (typeof o.type === 'string') link.type = o.type as ChartType
    if (Array.isArray(o.series)) link.series = o.series.map(String)
    if (!link.chart && !link.range) return null
    return link
  } catch {
    return null
  }
}

/** The link as the attribute holds it (fields in a fixed order, so equal links write equal text). */
export function linkText(link: ChartLink): string {
  const o: Record<string, unknown> = { sheet: link.sheet }
  for (const k of ['tab', 'chart', 'range', 'type', 'title', 'series', 'hash'] as const) if (link[k] !== undefined && link[k] !== '') o[k] = link[k]
  return JSON.stringify(o)
}

// ---------- paths: stored relative to the document's folder, so a folder moved or shared together keeps working ----------

const isAbs = (p: string) => /^([a-zA-Z]:[\\/]|[\\/]{2}|\/)/.test(p)
const parts = (p: string) => p.split(/[\\/]+/).filter(s => s && s !== '.')
const dirParts = (file: string) => parts(file).slice(0, -1)
const winLike = (p: string) => /^[a-zA-Z]:/.test(p) || p.includes('\\')

/** The sheet's file, from the link's `sheet` and the document it is in. */
export function sheetPathOf(docPath: string, sheet: string): string {
  if (isAbs(sheet)) return sheet
  const out = dirParts(docPath)
  for (const p of parts(sheet)) p === '..' ? out.pop() : out.push(p)
  const sep = winLike(docPath) ? '\\' : '/'
  const lead = docPath.startsWith('\\\\') ? '\\\\' : docPath.startsWith('/') ? '/' : ''
  return lead + out.join(sep)
}

/** What the link stores for a sheet: its path from the document's folder when it is in or under it, else the full path. */
export function linkSheetPath(docPath: string, sheetPath: string): string {
  const fold = (s: string) => (winLike(docPath) ? s.toLowerCase() : s)
  const d = dirParts(docPath), s = parts(sheetPath)
  if (!isAbs(sheetPath) || s.length <= d.length || !d.every((p, i) => fold(p) === fold(s[i]))) return sheetPath
  return s.slice(d.length).join('/')
}

// ---------- drawing ----------

/** The worksheet a link names: by name (case aside), else the first. Null when the name matches none. */
function tabOf(wb: Workbook, tab?: string): Sheet | null {
  if (!tab) return wb.sheets[0] ?? null
  return wb.sheets.find(s => s.name.toLowerCase() === tab.toLowerCase()) ?? null
}

/** The chart a link names in a workbook, or why there isn't one (said as the person would read it). */
export function linkedChart(wb: Workbook, link: ChartLink): { sheet: Sheet; chart: SheetChart } | { error: string } {
  const sheet = tabOf(wb, link.tab)
  if (!sheet) return { error: `The sheet has no tab named "${link.tab}".` }
  if (link.chart) {
    const chart = (sheet.charts ?? []).find(c => c.id === link.chart)
    if (!chart) return { error: `${sheet.name} no longer has the chart "${link.chart}".` }
    return { sheet, chart: link.title ? { ...chart, title: link.title } : chart }
  }
  try {
    return { sheet, chart: checkChart({ range: link.range, type: link.type, title: link.title, series: link.series, id: 'doc' }) }
  } catch (e) {
    return { error: (e as Error).message }
  }
}

/** FNV-1a of a drawing, as 8 hex digits: enough to tell whether a stored picture is the chart as it is now. */
export function chartHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

export interface LinkedDrawing {
  /** For the open editor: text in the page's own color (currentColor), so it follows dark mode. */
  svg: string
  /** For the stored picture: dark text on white, as it prints and as other apps show it. */
  still: string
  chart: SheetChart
  hash: string
  alt: string
}

/** The chart a link names, drawn from the workbook as it is now, or why it can't be. */
export function drawLinked(wb: Workbook, link: ChartLink): LinkedDrawing | { error: string } {
  const found = linkedChart(wb, link)
  if ('error' in found) return found
  const { sheet, chart } = found
  const svg = chartSvg(chart, chartData(sheet, chart))
  return { svg, still: stillSvg(svg), chart, hash: chartHash(svg), alt: altOf(chart, link) }
}

/** What a chart's picture says in words: its title, else what it plots, and where it comes from. */
export function altOf(chart: Pick<SheetChart, 'title' | 'type' | 'range'>, link: Pick<ChartLink, 'sheet'>): string {
  const what = `Chart: ${chart.title || `${chart.type} chart of ${chart.range}`}`
  return link.sheet ? `${what} (from ${baseName(link.sheet)})` : what
}

/** A drawing for the stored picture: on white, its text and axes dark (a picture's currentColor would be black anyway). */
export function stillSvg(svg: string): string {
  return svg
    .replace('style="color: inherit"', 'style="color: #202124"')
    .replace(/(<svg\b[^>]*>)/, '$1<rect width="100%" height="100%" fill="#ffffff"/>')
}

/** Text as base64, UTF-8 first (btoa alone takes only Latin-1); the same in the window and in Node. */
function base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export const svgDataUrl = (svg: string) => `data:image/svg+xml;base64,${base64(svg)}`

const attrEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The picture a linked chart goes into a document as (its stored form; `src` defaults to the SVG still). */
export function chartImgHtml(link: ChartLink, d: Pick<LinkedDrawing, 'still' | 'chart' | 'hash' | 'alt'>, src = svgDataUrl(d.still)): string {
  return `<img src="${attrEsc(src)}" alt="${attrEsc(d.alt)}" width="${d.chart.w}" ${CHART_ATTR}="${attrEsc(linkText({ ...link, hash: d.hash }))}">`
}

// ---------- the stored html ----------

const IMG = /<img\b[^>]*>/gi
const attrOf = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  return m ? unEsc(m[1] ?? m[2] ?? '') : null
}
const unEsc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const setAttr = (tag: string, name: string, value: string) => {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i')
  const v = ` ${name}="${attrEsc(value)}"`
  return re.test(tag) ? tag.replace(re, v) : tag.replace(/\s*\/?>$/, m => `${v}${m}`)
}

/** The linked charts in a document's html, in order. */
export function chartLinks(html: string): ChartLink[] {
  return (html.match(IMG) || []).map(t => parseLink(attrOf(t, CHART_ATTR))).filter((l): l is ChartLink => !!l)
}

/** What `gdocs doc charts` lists: each linked chart in order, numbered from 1, with where it comes from. */
export function listCharts(html: string): (Omit<ChartLink, 'hash'> & { n: number; alt: string })[] {
  const out: (Omit<ChartLink, 'hash'> & { n: number; alt: string })[] = []
  for (const tag of html.match(IMG) || []) {
    const link = parseLink(attrOf(tag, CHART_ATTR))
    if (!link) continue
    const { hash: _h, ...rest } = link
    out.push({ n: out.length + 1, ...rest, alt: attrOf(tag, 'alt') || '' })
  }
  return out
}

/** The html with every chart baked in: the pictures as they are now, the links gone (an export, print or convert). */
export function bakeCharts(html: string): string {
  if (!html.includes(CHART_ATTR)) return html
  return html.replace(IMG, tag => tag.replace(new RegExp(`\\s${CHART_ATTR}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i'), ''))
}

/**
 * The html with each linked chart's picture drawn again from its sheet when the sheet changed it (by hash). `draw`
 * gives the chart as it is now, or null when it can't (the sheet is missing or no longer has it): that picture stays as
 * it was. `src` turns a drawing into the picture's source (the SVG still unless given). Returns how many changed.
 */
export async function refreshCharts(
  html: string,
  draw: (link: ChartLink) => Promise<LinkedDrawing | null> | LinkedDrawing | null,
  src: (d: LinkedDrawing) => string | Promise<string> = d => svgDataUrl(d.still)
): Promise<{ html: string; changed: number; missing: number }> {
  if (!html.includes(CHART_ATTR)) return { html, changed: 0, missing: 0 }
  const tags = html.match(IMG) || []
  const swaps = new Map<string, string>()
  let changed = 0, missing = 0
  for (const tag of tags) {
    const link = parseLink(attrOf(tag, CHART_ATTR))
    if (!link || swaps.has(tag)) continue
    const d = await draw(link)
    if (!d) {
      missing++
      continue
    }
    if (d.hash === link.hash) continue
    let next = setAttr(tag, 'src', await src(d))
    next = setAttr(next, CHART_ATTR, linkText({ ...link, hash: d.hash }))
    swaps.set(tag, next)
    changed++
  }
  if (!swaps.size) return { html, changed, missing }
  return { html: html.replace(IMG, t => swaps.get(t) ?? t), changed, missing }
}

/** The raw tag Markdown keeps for a linked chart (marked passes it back through and the editor reads it). */
export function chartTagFor(attrs: { src: string; alt?: string; width?: string | number | null; link: string }): string {
  const w = attrs.width ? ` width="${attrEsc(String(attrs.width))}"` : ''
  return `<img src="${attrEsc(attrs.src)}" alt="${attrEsc(attrs.alt || '')}"${w} ${CHART_ATTR}="${attrEsc(attrs.link)}">`
}
