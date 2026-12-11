import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseName, extOf, kindOf, stem } from '../shared/kinds'
import { CONVERT_FORMATS, kindFormatsText, normalizeFormat } from '../shared/convertFormats'
import type { FilePayload, Workbook } from '../shared/types'
import { docFromText, docxFileLoss, loadDoc } from './formats/doc'
import { loadSheet, sheetFromText } from './formats/sheet'
import { saveFile } from './files'
import type { WriteContext } from './history'
import { freeName } from './paths'
import { bakeCharts } from '../shared/sheet/docChart'
import { refreshFromDisk } from './docCharts'

/**
 * `gdocs convert` and File > Convert to…: a document (html, md, docx) or spreadsheet (xlsx, csv, tsv) written as
 * another format of its kind, through the same readers and writers the editors use. The source is only ever read.
 * The result says what the new file could not keep (`lost`) and anything else worth knowing (`notes`).
 */

export type ConvertCode = 'not_found' | 'unreadable' | 'empty' | 'wrong_kind' | 'same_format' | 'same_file' | 'exists' | 'too_large' | 'write_failed' | 'usage'

export class ConvertError extends Error {
  constructor(public code: ConvertCode, message: string) {
    super(message)
    this.name = 'ConvertError'
  }
}

export interface ConvertResult {
  path: string
  from: string
  to: string
  lost: string[]
  notes: string[]
  /** Converted from what is on screen in the app (unsaved edits included), not from the file on disk. */
  live: boolean
}

const maxBytes = () => Number(process.env.GAUZZADOCS_CONVERT_MAX_MB || 256) * 1024 * 1024
const isWin = process.platform === 'win32'
const fold = (p: string) => (isWin ? p.toLowerCase() : p)

/** The real path of a file that may not exist yet: its folder's real path (when there is one) and its name. */
function realish(p: string): string {
  try {
    return fs.realpathSync.native(p)
  } catch {
    try {
      return path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p))
    } catch {
      return path.resolve(p)
    }
  }
}
const sameFile = (a: string, b: string) => fold(realish(a)) === fold(realish(b))

/** Fails unless the source is a file this can read; it is not opened yet. */
export function checkSource(source: string): fs.Stats {
  let st: fs.Stats
  try {
    st = fs.statSync(source)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ConvertError('not_found', `No such file: ${source}`)
    throw new ConvertError('unreadable', `Can't read ${source}: ${(e as Error).message}`)
  }
  if (st.isDirectory()) throw new ConvertError('unreadable', `${source} is a folder, not a file`)
  if (st.size > maxBytes()) throw new ConvertError('too_large', `${baseName(source)} is ${Math.round(st.size / 1048576)} MB; files over ${Math.round(maxBytes() / 1048576)} MB are not converted`)
  return st
}

/**
 * Where the converted file goes, checked before anything is read or written. `to` is the format (when left out, the
 * extension of `out`); `out` a file or a folder (an existing one, or a path ending in a slash). With no `out`, or a
 * folder, the file is named after the source and given a free name ("report (2).md") when that one is taken.
 * Never the source itself, even with `force`; an existing file only with `force`.
 */
export function convertTarget(source: string, o: { to?: string; out?: string; force?: boolean }): { target: string; from: string; to: string } {
  const src = path.resolve(source)
  const outDir = o.out !== undefined && (/[\\/]$/.test(o.out) || isDir(o.out))
  const outFile = o.out !== undefined && !outDir ? path.resolve(o.out) : undefined
  if (outFile && sameFile(src, outFile)) throw new ConvertError('same_file', `The converted file can't replace ${baseName(src)} itself: pick another name with --out`)
  const to = normalizeFormat(o.to || (outFile ? extOf(outFile) : ''))
  if (!to) throw new ConvertError('usage', 'Say which format to convert to, e.g. --to md')
  const from = normalizeFormat(extOf(src))
  const kind = kindOf(src)
  const formats: readonly string[] = kind === 'doc' || kind === 'sheet' ? CONVERT_FORMATS[kind] : []
  if (!formats.includes(to)) throw new ConvertError('wrong_kind', `Can't convert ${baseName(src)} to .${to}: ${kindFormatsText(src)}`)
  if (from === to) throw new ConvertError('same_format', `${baseName(src)} is already .${to}`)
  if (outFile && extOf(outFile) && normalizeFormat(extOf(outFile)) !== to)
    throw new ConvertError('usage', `--out ${baseName(outFile)} doesn't end in .${to}`)
  if (!outFile) return { target: freeName(outDir ? path.resolve(o.out!) : path.dirname(src), stem(src), to), from, to }
  const target = extOf(outFile) ? outFile : `${outFile}.${to}`
  if (sameFile(src, target)) throw new ConvertError('same_file', `The converted file can't replace ${baseName(src)} itself: pick another name with --out`)
  if (fs.existsSync(target) && !o.force) throw new ConvertError('exists', `${target} already exists: pass --force to replace it (a version of it is kept)`)
  return { target, from, to }
}

function isDir(p: string) {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * Text as written by whatever made it: UTF-8 (with or without a byte order mark), UTF-16 with a byte order mark, and
 * anything else read as Windows-1252, the usual encoding of older Windows files, with a note saying so.
 */
export function decodeText(bytes: Uint8Array, name: string, notes: string[]): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3)
  else if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    notes.push(`${name} isn't UTF-8 text: it was read as Windows-1252 (Western European). The new file is UTF-8.`)
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

const unreadable = (src: string, e: unknown, what: string) => {
  const code = (e as NodeJS.ErrnoException).code
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') return new ConvertError('unreadable', `Can't read ${baseName(src)}: it is locked or you don't have permission (${code})`)
  return new ConvertError('unreadable', `${baseName(src)} isn't a valid ${what} file: ${(e as Error).message}`)
}

/** The source as the editors see it. Checks it first (checkSource). Never writes. */
export async function readSource(source: string): Promise<{ payload: FilePayload; notes: string[]; lost: string[] }> {
  const src = path.resolve(source)
  const st = checkSource(src)
  const ext = extOf(src)
  const notes: string[] = []
  if (ext === 'docx' || ext === 'xlsx') {
    const what = ext === 'docx' ? 'Word' : 'Excel'
    if (st.size === 0) throw new ConvertError('empty', `${baseName(src)} is empty (0 bytes), so it isn't a ${what} file`)
    try {
      if (ext === 'xlsx') return { payload: await loadSheet(src), notes, lost: [] }
      const doc = await loadDoc(src)
      return { payload: { kind: 'doc', html: doc.html }, notes, lost: doc.lossyReasons ?? [] }
    } catch (e) {
      throw unreadable(src, e, what)
    }
  }
  let bytes: Uint8Array
  try {
    bytes = fs.readFileSync(src)
  } catch (e) {
    throw unreadable(src, e, ext)
  }
  const text = decodeText(bytes, baseName(src), notes)
  return { payload: kindOf(src) === 'sheet' ? sheetFromText(src, text) : docFromText(src, text), notes, lost: [] }
}

// ---------------------------------------------------------------------------------------------------------------
// Pictures and links
// ---------------------------------------------------------------------------------------------------------------

const unAttr = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const toAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
/** A scheme (http:, data:, mailto:, C:), an anchor or an absolute path: nothing to resolve against a folder. */
const notRelative = (v: string) => !v || /^[a-z][a-z0-9+.-]*:/i.test(v) || /^[#/\\]/.test(v)
const decodePath = (v: string) => {
  try {
    return decodeURI(v)
  } catch {
    return v
  }
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' }
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/x-emf': 'emf', 'image/x-wmf': 'wmf', 'image/tiff': 'tif' }

/** The file a picture's src points to (relative to baseDir, absolute, or a file: URL); undefined when there is none. */
function pictureFile(src: string, baseDir: string): string | undefined {
  let candidates: string[]
  try {
    candidates = /^file:/i.test(src) ? [fileURLToPath(src)] : [path.resolve(baseDir, src), path.resolve(baseDir, decodePath(src))]
  } catch {
    return undefined
  }
  return candidates.find(f => {
    try {
      return fs.statSync(f).isFile()
    } catch {
      return false
    }
  })
}

/**
 * Word files hold their pictures: relative and file: pictures are read from the source's folder and put in the page
 * as data URLs, which is what the Word writer takes. A picture that isn't there is left out, with a note.
 */
export function embedPictures(html: string, baseDir: string, notes: string[]): string {
  return html.replace(/<img\b[^>]*>/gi, tag => {
    const m = tag.match(/\ssrc="([^"]*)"/i)
    if (!m) return tag
    const src = unAttr(m[1])
    if (/^(data|https?|blob):/i.test(src) || src.startsWith('//')) return tag
    const file = pictureFile(src, baseDir)
    const mime = file && MIME[extOf(file)]
    if (!file || !mime) {
      notes.push(file ? `Picture in a format Word files don't take, left out: ${src}` : `Picture not found, left out: ${src}`)
      return ''
    }
    const data = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`
    return tag.replace(m[0], ` src="${data}"`)
  })
}

/**
 * Markdown keeps pictures as files beside it: each embedded picture is written to `<folder>/image<n>.<ext>` and linked
 * by its path relative to the Markdown file. Returns the html and the files to write (nothing is written here).
 */
export function extractPictures(html: string, folderName: string): { html: string; files: { name: string; bytes: Buffer }[] } {
  const files: { name: string; bytes: Buffer }[] = []
  const out = html.replace(/(<img\b[^>]*?\ssrc=")data:([^;,"]+)(;base64)?,([^"]*)(")/gi, (all, a: string, mime: string, b64: string | undefined, data: string, z: string) => {
    const ext = EXT[mime.toLowerCase()]
    if (!ext) return all
    const name = `image${files.length + 1}.${ext}`
    files.push({ name, bytes: b64 ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data)) })
    return `${a}${toAttr(`${folderName}/${name}`)}${z}`
  })
  return { html: out, files }
}

/** Relative picture and link paths, rewritten to point at the same files from another folder. */
export function rebaseLinks(html: string, fromDir: string, toDir: string): string {
  if (fold(path.resolve(fromDir)) === fold(path.resolve(toDir))) return html
  return html.replace(/(<(?:img|a|source|video|audio)\b[^>]*?\s(?:src|href)=")([^"]*)(")/gi, (all, a: string, raw: string, z: string) => {
    const v = unAttr(raw)
    if (notRelative(v)) return all
    const cut = v.search(/[?#]/)
    const p = cut < 0 ? v : v.slice(0, cut)
    const rest = cut < 0 ? '' : v.slice(cut)
    const encoded = /%[0-9a-f]{2}/i.test(p)
    const abs = path.resolve(fromDir, encoded ? decodePath(p) : p)
    let rel = path.relative(toDir, abs).split(path.sep).join('/')
    if (encoded) rel = encodeURI(rel)
    return `${a}${toAttr(rel + rest)}${z}`
  })
}

// ---------------------------------------------------------------------------------------------------------------
// What a format can't keep
// ---------------------------------------------------------------------------------------------------------------

/** What Markdown can't hold of this document's formatting. */
export function markdownLoss(html: string): string[] {
  const lost: string[] = []
  if (/(^|[;"\s])color\s*:/i.test(html)) lost.push('text colors')
  if (/<mark\b|background(-color)?\s*:/i.test(html)) lost.push('highlights')
  if (/font-(family|size)\s*:/i.test(html)) lost.push('fonts and text sizes')
  if (/<u>/i.test(html)) lost.push('underline')
  if (/text-align\s*:\s*(center|right|justify)/i.test(html)) lost.push('alignment')
  if (/\s(colspan|rowspan)="?([2-9]|\d\d)/i.test(html)) lost.push('merged table cells')
  return lost
}

/** What a CSV/TSV file can't hold of a workbook. */
export function textSheetLoss(wb: Workbook): string[] {
  const [first, ...others] = wb.sheets
  const lost: string[] = []
  if (others.length) lost.push(`other sheets (${others.map(s => s.name).join(', ')}): only ${first?.name || 'the first sheet'} is kept`)
  if (!first) return lost
  const cells = Object.values(first.cells)
  if (cells.some(c => c.f)) lost.push('formulas (their last values are kept)')
  if (cells.some(c => c.s && Object.keys(c.s).length)) lost.push('cell formatting')
  if (Object.keys(first.colWidths || {}).length || Object.keys(first.rowHeights || {}).length) lost.push('column widths and row heights')
  if (first.frozen && (first.frozen.rows || first.frozen.cols)) lost.push('frozen rows and columns')
  if (first.merges?.length) lost.push('merged cells')
  if (first.conditional?.length) lost.push('conditional formatting')
  if (first.charts?.length) lost.push('charts')
  return lost
}

// ---------------------------------------------------------------------------------------------------------------
// Converting
// ---------------------------------------------------------------------------------------------------------------

const freeFolder = (dir: string, name: string) => {
  for (let n = 1; ; n++) {
    const f = `${name}${n > 1 ? ` (${n})` : ''}`
    if (!fs.existsSync(path.join(dir, f))) return f
  }
}

/**
 * Writes `payload` (the source's content, from disk or from its open editor) to `target` as the target's format.
 * `target` comes from convertTarget. `known` carries what reading the source already found (readSource).
 */
export async function convertPayload(
  source: string,
  payload: FilePayload,
  target: string,
  o: { ctx?: WriteContext; notes?: string[]; lost?: string[]; live?: boolean } = {}
): Promise<ConvertResult> {
  const src = path.resolve(source)
  const to = normalizeFormat(extOf(target))
  const from = normalizeFormat(extOf(src))
  const notes = [...(o.notes ?? [])]
  const lost = [...(o.lost ?? (from === 'docx' && payload.kind === 'doc' ? await docxFileLoss(src) : []))]
  const srcDir = path.dirname(src)
  const outDir = path.dirname(target)
  let out: FilePayload = payload
  let pictures: { folder: string; files: { name: string; bytes: Buffer }[] } | undefined

  if (payload.kind === 'doc') {
    // Charts linked to a sheet go in as the sheet shows them now, and as pictures only: the new file isn't linked.
    let html = bakeCharts((await refreshFromDisk(payload.html, src)).html)
    if (to === 'docx') html = embedPictures(html, srcDir, notes)
    else {
      html = rebaseLinks(html, srcDir, outDir)
      if (to === 'md') {
        const folder = freeFolder(outDir, `${stem(target)} images`)
        const x = extractPictures(html, folder)
        html = x.html
        if (x.files.length) pictures = { folder, files: x.files }
        lost.push(...markdownLoss(html))
      }
    }
    out = { kind: 'doc', html }
  } else if (payload.kind === 'sheet') {
    if (to === 'csv' || to === 'tsv') lost.push(...textSheetLoss(payload.workbook))
  } else {
    throw new ConvertError('wrong_kind', `Can't convert ${baseName(src)}: ${kindFormatsText(src)}`)
  }

  // The pictures go into a hidden folder first and take their place only once all are written; the document is written
  // last. Any failure removes what this conversion wrote, so it never leaves half a result.
  let placed: string | undefined
  try {
    fs.mkdirSync(outDir, { recursive: true })
    if (pictures) {
      const tmp = path.join(outDir, `.${pictures.folder}.${crypto.randomBytes(4).toString('hex')}.tmp`)
      fs.mkdirSync(tmp)
      try {
        for (const f of pictures.files) fs.writeFileSync(path.join(tmp, f.name), f.bytes)
        placed = path.join(outDir, pictures.folder)
        fs.renameSync(tmp, placed)
      } catch (e) {
        fs.rmSync(tmp, { recursive: true, force: true })
        placed = undefined
        throw e
      }
      notes.push(`${pictures.files.length} picture${pictures.files.length > 1 ? 's' : ''} saved in ${pictures.folder}${path.sep}`)
    }
    await saveFile(target, out, o.ctx)
  } catch (e) {
    if (placed) fs.rmSync(placed, { recursive: true, force: true })
    if (e instanceof ConvertError) throw e
    throw new ConvertError('write_failed', `Couldn't write ${target}: ${(e as Error).message}`)
  }
  return { path: target, from, to, lost: [...new Set(lost)], notes, live: !!o.live }
}

/**
 * The app's conversion (File > Convert to…, and `gdocs convert` on a file open there): `payload` is what is on screen,
 * unsaved edits included; none, or a large file the editor holds only in part, means the file on disk. Errors come
 * back as values, so their code survives the trip from the file worker to the window or the CLI.
 */
export async function convertContent(
  source: string,
  payload: FilePayload | null,
  o: { to?: string; out?: string; force?: boolean; ctx?: WriteContext }
): Promise<ConvertResult | { error: string; code: ConvertCode }> {
  try {
    const src = path.resolve(source)
    checkSource(src)
    const { target } = convertTarget(src, o)
    if (!payload || payload.kind === 'large') {
      const read = await readSource(src)
      return await convertPayload(src, read.payload, target, { ctx: o.ctx, notes: read.notes, lost: read.lost })
    }
    return await convertPayload(src, payload, target, { ctx: o.ctx, live: true })
  } catch (e) {
    if (e instanceof ConvertError) return { error: e.message, code: e.code }
    throw e
  }
}

/** Converts a file on disk: see convertTarget for where the new file goes. */
export async function convertFile(source: string, o: { to?: string; out?: string; force?: boolean; ctx?: WriteContext }): Promise<ConvertResult> {
  const src = path.resolve(source)
  checkSource(src)
  const { target } = convertTarget(src, o)
  const read = await readSource(src)
  return convertPayload(src, read.payload, target, { ctx: o.ctx, notes: read.notes, lost: read.lost })
}
