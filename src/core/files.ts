import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import { kindOf } from '../shared/kinds'
import type { FilePayload, OpenFile } from '../shared/types'
import { backupDocOriginal, docBytes, loadDoc } from './formats/doc'
import { loadPdf } from './formats/pdf'
import { loadSheet, sheetBytes } from './formats/sheet'
import { loadText, textBytes } from './formats/text'
import { backupSlidesOriginal, loadSlides, slidesBytes } from './formats/slides' // slides
import { designZipBytes, readDesignThumbnail, readDesignZip } from './formats/design'
import { withDesignLock } from './design/lock'
import { type WriteContext, guardedWrite, writeAtomic } from './history'
import { newDeck } from '../shared/slides/model' // slides
import { DEFAULT_DESIGN_PRESET, newDesign } from '../shared/design/model'
import { DEFAULT_PAGE, mergeSetup, withPageSetup } from '../shared/pageSetup'
import { refreshKitForUse } from '../shared/design/kit'
import { kitOf } from './design/kitStore'
import { LARGE_BYTES } from './large'
import { HOME } from './paths'
import { extOf, isPicture, stem } from '../shared/kinds'
import { MAX_ARTBOARD_SIDE, newId } from '../shared/design/model'
import { IMAGE_FILE_TOO_LARGE, IMAGE_TOO_MANY_PIXELS, MAX_IMAGE_FILE, MAX_IMAGE_PIXELS, imageInfo } from '../shared/design/svgClean'
import { sharedAssetName } from '../shared/design/sha256'
import { readImageBytes } from './design/imageFile'

/** `full` forces loading everything (offline edits of huge files); the window never asks for that. */
export async function loadFile(file: string, opts: { full?: boolean; refreshLinks?: boolean } = {}): Promise<OpenFile> {
  const p = path.resolve(file)
  const stat = fs.statSync(p)
  if (stat.isDirectory()) throw new Error(`${p} is a folder`)
  const kind = kindOf(p)
  if (kind === 'text') refuseBinary(p)
  const csv = ['csv', 'tsv'].includes(extOf(p))
  if (!opts.full && stat.size > LARGE_BYTES && (kind === 'text' || csv))
    return { path: p, kind, payload: { kind: 'large', size: stat.size, as: csv ? 'csv' : 'text' }, mtime: stat.mtimeMs }
  const payload: FilePayload =
    kind === 'doc' ? await loadDoc(p) : kind === 'sheet' ? await loadSheet(p) : kind === 'pdf' ? loadPdf(p) : kind === 'slides' ? await loadSlides(p)
      : kind === 'design' ? await (isPicture(p) ? loadPicture(p) : loadDesign(p)) : loadText(p)
  if (opts.refreshLinks && payload.kind === 'design' && payload.file.design.kit) {
    const refreshed = refreshKitForUse(payload.file, (await kitOf(p))?.file ?? null)
    payload.file = refreshed.file
    if (refreshed.notes.length) payload.notes = [...(payload.notes ?? []), ...refreshed.notes]
  }
  return { path: p, kind, payload, mtime: stat.mtimeMs }
}

const PICTURES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif', 'ico'])

/**
 * Anything gauzzaDocs doesn't know opens as text, which is right for code and config files but turns a picture or
 * other binary file into garbage that an edit and autosave would then destroy. A file whose first 8 KB hold a NUL
 * byte isn't text (UTF-16 files, which start with a byte order mark, are), so it is refused with a reason.
 */
export function refuseBinary(file: string) {
  const head = Buffer.alloc(8192)
  const fd = fs.openSync(file, 'r')
  let n: number
  try {
    n = fs.readSync(fd, head, 0, head.length, 0)
  } finally {
    fs.closeSync(fd)
  }
  const bytes = head.subarray(0, n)
  const utf16 = n >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  if (utf16 || !bytes.includes(0)) return
  const name = path.basename(file)
  if (PICTURES.has(extOf(file)))
    throw new Error(`${name} is a picture gauzzaDocs can't edit: it edits PNG and JPG pictures. To use this one, drop it into a document, slide or design.`)
  throw new Error(`${name} isn't a document, spreadsheet, presentation, design, PDF or text file, so gauzzaDocs can't open it.`)
}

/** A design as the editor gets it: read and validated (readDesignZip), with what reading repaired as `notes`. */
async function loadDesign(file: string): Promise<FilePayload & { kind: 'design' }> {
  // stated before reading: a change in between leaves a time older than the bytes, so no thumbnail is kept for them
  const st = await fs.promises.stat(file)
  const payload = designPayload(await readDesignZip(new Uint8Array(await fs.promises.readFile(file))))
  return { ...payload, opened: { size: st.size, mtime: st.mtimeMs } }
}
/** What saving a picture says without the app: only its window can draw the design flat. */
export const PICTURE_NEEDS_APP = 'Start gauzzaDocs to save pictures: it draws the edited picture before writing it.'

/**
 * A PNG or JPG as a design: one artboard the picture's size, with no background, holding the picture as one image
 * layer. Its save draws the design flat back into the file (the app's save, see `picture` on the payload).
 */
async function loadPicture(file: string): Promise<FilePayload & { kind: 'design' }> {
  const st = await fs.promises.stat(file)
  const name = path.basename(file)
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(readImageBytes(file))
  } catch (e) {
    // the limits' own words are about placing a picture: say what they mean for opening this one
    const m = (e as Error).message
    if (m === IMAGE_TOO_MANY_PIXELS) {
      const head = imageInfo(new Uint8Array(fs.readFileSync(file).subarray(0, 1024 * 1024)))
      const size = head ? `${Math.round((head.width * head.height) / 1e6)} megapixels` : 'over the limit'
      throw new Error(`${name} is ${size}. Pictures can be up to ${MAX_IMAGE_PIXELS / 1e6}.`)
    }
    if (m === IMAGE_FILE_TOO_LARGE) throw new Error(`${name} is over ${MAX_IMAGE_FILE / 1024 / 1024} MB, the largest picture gauzzaDocs edits.`)
    throw e
  }
  const info = imageInfo(bytes)
  if (!info) throw new Error(`${name} isn't a picture gauzzaDocs can read: the file may be damaged, or not really a ${extOf(file).toUpperCase()}.`)
  const { width, height } = info
  if (width < 1 || height < 1) throw new Error(`${name} has no pixels.`)
  if (width > MAX_ARTBOARD_SIDE || height > MAX_ARTBOARD_SIDE)
    throw new Error(`${name} is ${width} × ${height} pixels. gauzzaDocs edits pictures up to ${MAX_ARTBOARD_SIDE} pixels a side.`)
  const design = newDesign(`${width}x${height}`)
  const board = design.artboards[0]
  const title = stem(file)
  const asset = sharedAssetName(bytes, info.type)
  board.name = title
  board.background = null
  board.layers = [{
    id: newId(), name: title, visible: true, locked: false, opacity: 1, blend: 'normal',
    x: 0, y: 0, width, height, rotation: 0, scaleX: 1, scaleY: 1, type: 'image', asset, fit: 'fill'
  }]
  return { kind: 'design', file: { design, assets: { [asset]: bytes } }, opened: { size: st.size, mtime: st.mtimeMs } }
}

export function designPayload(read: Awaited<ReturnType<typeof readDesignZip>>): FilePayload & { kind: 'design' } {
  const { notes, ...file } = read
  return notes?.length ? { kind: 'design', file, notes } : { kind: 'design', file }
}

/** Designs larger than this show their kind's icon on the Home screen: reading one whole for its thumbnail costs too much. */
const THUMBNAIL_FILE_LIMIT = 128 * 1024 * 1024
/** Thumbnails read for the Home screen, by path, kept while the file's size and modified time stay the same. */
const thumbnails = new Map<string, { size: number; mtime: number; url: string | null }>()

/**
 * A design's thumbnail for its card on the Home screen, as a PNG data URL: null when it has none, when it's stale (see
 * readDesignThumbnail), when the file is larger than THUMBNAIL_FILE_LIMIT or can't be read.
 */
export async function designThumbnail(file: string): Promise<string | null> {
  const p = path.resolve(file)
  if (kindOf(p) !== 'design') return null
  const st = await fs.promises.stat(p).catch(() => null)
  if (!st?.isFile() || st.size > THUMBNAIL_FILE_LIMIT) return null
  const known = thumbnails.get(p)
  if (known && known.size === st.size && known.mtime === st.mtimeMs) return known.url
  // a picture is its own thumbnail, when it's small enough to show whole
  const url = isPicture(p)
    ? st.size <= PICTURE_THUMBNAIL_LIMIT ? await fs.promises.readFile(p).then(b => `data:image/${extOf(p) === 'png' ? 'png' : 'jpeg'};base64,${b.toString('base64')}`, () => null) : null
    : await designThumbnailPng(p, st).then(png => png ? `data:image/png;base64,${Buffer.from(png).toString('base64')}` : null)
  thumbnails.delete(p)
  thumbnails.set(p, { size: st.size, mtime: st.mtimeMs, url })
  // the oldest go first
  while (thumbnails.size > 200) thumbnails.delete(thumbnails.keys().next().value!)
  return url
}

/** Pictures larger than this show their kind's icon on the Home screen. */
const PICTURE_THUMBNAIL_LIMIT = 8 * 1024 * 1024

/** The thumbnail a .gdesign holds, else the one drawn for it when it opened (cachedThumbnail). */
async function designThumbnailPng(p: string, st: fs.Stats): Promise<Uint8Array | null> {
  return (await fs.promises.readFile(p).then(b => readDesignThumbnail(new Uint8Array(b)), () => null)) ?? (await cachedThumbnail(p, st))
}

/** Where a design's redrawn thumbnail is kept, under the home folder: never in the design file (opening one writes nothing to it). */
function thumbCacheFiles(p: string): { png: string; meta: string } {
  const base = path.join(HOME, 'thumbs', crypto.createHash('sha256').update(p).digest('hex'))
  return { png: base + '.png', meta: base + '.json' }
}

/** The thumbnail drawn for a design when it opened, if the file's size and modified time are still what they were then. */
async function cachedThumbnail(p: string, st: { size: number; mtimeMs: number }): Promise<Uint8Array | null> {
  try {
    const c = thumbCacheFiles(p)
    const meta = JSON.parse(await fs.promises.readFile(c.meta, 'utf8')) as { size?: unknown; mtime?: unknown }
    if (meta.size !== st.size || meta.mtime !== st.mtimeMs) return null
    return new Uint8Array(await fs.promises.readFile(c.png))
  } catch {
    return null
  }
}

/**
 * Keeps a thumbnail the editor drew for a design whose own was stale or missing, in the home folder beside the file's
 * size and modified time, so the Home card shows it until the file changes. `opened` is the size and time of the file
 * it was drawn from (a save knows only the time): if the file has changed since (an agent saved it meanwhile), nothing is kept. The old json goes
 * first and the new one lands last, each by rename, so a crash never leaves a json matching a png half written. Never
 * touches the design file.
 */
export async function designThumbCache(file: string, png: Uint8Array, opened?: { size?: number; mtime: number }): Promise<void> {
  const p = path.resolve(file)
  if (kindOf(p) !== 'design' || isPicture(p) || !opened) return
  const st = await fs.promises.stat(p).catch(() => null)
  if (!st?.isFile() || (opened.size !== undefined && st.size !== opened.size) || st.mtimeMs !== opened.mtime) return
  const c = thumbCacheFiles(p)
  await fs.promises.mkdir(path.dirname(c.png), { recursive: true })
  const tmp = `.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    await fs.promises.rm(c.meta, { force: true })
    await fs.promises.writeFile(c.png + tmp, png)
    await fs.promises.rename(c.png + tmp, c.png)
    await fs.promises.writeFile(c.meta + tmp, JSON.stringify({ size: st.size, mtime: st.mtimeMs }))
    await fs.promises.rename(c.meta + tmp, c.meta)
  } finally {
    await fs.promises.rm(c.png + tmp, { force: true })
    await fs.promises.rm(c.meta + tmp, { force: true })
  }
  thumbnails.delete(p)
}

/** The file on disk, for a partial design save to copy its unchanged assets and thumbnail from (none when it's new). */
async function onDisk(file: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await fs.promises.readFile(file))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
}

/** The bytes a payload becomes on disk for this file name. Builds in memory; never writes. */
export async function payloadBytes(file: string, payload: FilePayload): Promise<Uint8Array> {
  switch (payload.kind) {
    case 'doc':
      return docBytes(file, payload.html)
    case 'sheet':
      return sheetBytes(file, payload.workbook)
    case 'slides':
      return slidesBytes(file, payload.deck)
    case 'pdf':
      return payload.bytes
    case 'text':
      return textBytes(payload.text, payload.eol)
    case 'design':
      // a picture holds the design drawn flat, which only the app can draw (main's save adds it)
      if (isPicture(file)) {
        if (!payload.picture) throw new Error(PICTURE_NEEDS_APP)
        return payload.picture
      }
      // partial: only the assets added since the last save came along; the others are in the file on disk
      return designZipBytes(payload.file, payload.partial ? await onDisk(file) : undefined)
    default:
      throw new Error('Large files are edited in place, not saved whole')
  }
}

const AGENT: WriteContext = { authors: [{ name: 'Agent', by: 'agent' }] }

/**
 * Writes a payload in the format the file name asks for: built in memory, swapped in atomically, kept as a version.
 * Returns the new modification time. A design is written holding its lock (core/design/lock.ts); `locked` says the
 * caller already holds it (an offline op holds it from loading to saving).
 */
export async function saveFile(file: string, payload: FilePayload, ctx: WriteContext = AGENT, opts: { locked?: boolean } = {}): Promise<number> {
  const p = path.resolve(file)
  if (payload.kind === 'large') throw new Error('Large files are edited in place, not saved whole')
  fs.mkdirSync(path.dirname(p), { recursive: true })
  if (kindOf(p) === 'design' && !opts.locked) return withDesignLock(p, () => saveFile(p, payload, ctx, { locked: true }))
  const st = await guardedWrite(p, ctx, async () => {
    // The one-time copy of the original Word/PowerPoint file, before the first save that could lose something.
    if (payload.kind === 'doc') await backupDocOriginal(p)
    else if (payload.kind === 'slides') await backupSlidesOriginal(p)
    const bytes = await payloadBytes(p, payload)
    await writeAtomic(p, bytes)
    return bytes
  })
  return st.mtime
}

export { DEFAULT_DESIGN_PRESET }

/** A new, empty document's HTML with its page setup (none when it is the default). Throws on a size it can't use. */
export function newDocHtml(size?: string, page?: NewPage): string {
  const m = page?.margins
  const setup = mergeSetup(DEFAULT_PAGE, {
    size, orientation: page?.orientation, margins: m === undefined ? undefined : { top: m, right: m, bottom: m, left: m }
  })
  return withPageSetup('<p></p>', setup, null)
}

/** How a new document's pages or a new design's artboard are set up, beside its size. */
export interface NewPage { orientation?: 'portrait' | 'landscape'; margins?: number }

/**
 * A brand-new empty file of the given kind. `ctx` says who created it (its first version's authors). `preset` is the
 * size from the shared catalog (shared/pageSizes.ts) or typed by hand: a document's paper (`a4`, `6x9in`; Letter when
 * left out) or a design's artboard (`instagram`, `1080x1350`, `8.5x11in`; Instagram post when left out). `page` turns
 * it and sets a document's margins (inches). Other kinds ignore both.
 */
export async function createFile(file: string, ctx?: WriteContext, preset?: string, page?: NewPage) {
  const kind = kindOf(file)
  if (kind === 'doc') await saveFile(file, { kind, html: newDocHtml(preset, page) }, ctx)
  else if (kind === 'sheet') await saveFile(file, { kind, workbook: { sheets: [{ name: 'Sheet1', cells: {} }] } }, ctx)
  else if (kind === 'slides') await saveFile(file, { kind, deck: newDeck() }, ctx)
  else if (kind === 'design') await saveFile(file, { kind, file: { design: newDesign(preset || DEFAULT_DESIGN_PRESET, page?.orientation), assets: {} } }, ctx)
  else if (kind === 'pdf') {
    const { PDFDocument } = await import('pdf-lib')
    const doc = await PDFDocument.create()
    doc.addPage([612, 792])
    await saveFile(file, { kind, bytes: await doc.save() }, ctx)
  } else await saveFile(file, { kind: 'text', text: '', eol: '\n' }, ctx)
}
