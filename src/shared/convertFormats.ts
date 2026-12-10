import { extOf, kindOf } from './kinds'

/**
 * What `gdocs convert` and File > Convert to… can turn a file into. Pure: used by the CLI, the core converter and the
 * window. Conversions stay within a kind; PDFs, presentations and designs convert through File > Export in the app.
 */
export const CONVERT_FORMATS = { doc: ['html', 'md', 'docx'], sheet: ['xlsx', 'csv', 'tsv'] } as const

export const FORMAT_LABEL: Record<string, string> = {
  html: 'Web page (.html)',
  md: 'Markdown (.md)',
  docx: 'Word (.docx)',
  xlsx: 'Excel (.xlsx)',
  csv: 'Comma separated (.csv)',
  tsv: 'Tab separated (.tsv)'
}

/** `.HTM` → `html`, `markdown` → `md`: the one name each format goes by here. */
export function normalizeFormat(ext: string): string {
  const e = ext.trim().replace(/^\./, '').toLowerCase()
  return e === 'htm' ? 'html' : e === 'markdown' ? 'md' : e
}

const formatsOf = (file: string): readonly string[] => {
  const kind = kindOf(file)
  return kind === 'doc' || kind === 'sheet' ? CONVERT_FORMATS[kind] : []
}

/** The formats this file can be converted to (its own format left out); none for kinds that don't convert. */
export const convertTargets = (file: string): string[] => formatsOf(file).filter(f => f !== normalizeFormat(extOf(file)))

const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`)

/** "a document converts to html, md or docx", or what to use instead for kinds that don't convert here. */
export function kindFormatsText(file: string): string {
  const kind = kindOf(file)
  if (kind === 'doc') return `a document converts to ${list(CONVERT_FORMATS.doc)}`
  if (kind === 'sheet') return `a spreadsheet converts to ${list(CONVERT_FORMATS.sheet)}`
  return `only documents (${list(CONVERT_FORMATS.doc)}) and spreadsheets (${list(CONVERT_FORMATS.sheet)}) convert; PDFs, presentations and designs convert with File > Export in the app`
}

/** One line on what a conversion keeps or drops, for the menu. The conversion itself reports what this file lost. */
export function lossHint(from: string, to: string): string {
  const f = normalizeFormat(from)
  const t = normalizeFormat(to)
  if (t === 'csv' || t === 'tsv') return f === 'xlsx' ? "Keeps the first sheet's values only: formulas, styles and other sheets are left out" : 'Keeps every value'
  if (t === 'xlsx') return 'Keeps every value'
  if (t === 'md') return f === 'docx'
    ? 'Keeps text, headings, lists, tables, links and pictures; colors, fonts and alignment are left out'
    : 'Keeps text, headings, lists, tables, links and pictures; colors, fonts, underline and alignment are left out'
  if (t === 'docx') return 'Keeps text, formatting, tables and pictures'
  if (t === 'html') return f === 'docx' ? "Keeps text, formatting, tables and pictures; Word-only features (headers, footnotes, comments) are left out" : 'Keeps everything'
  return ''
}
