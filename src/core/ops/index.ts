import fs from 'node:fs'
import path from 'node:path'
import type { Kind } from '../../shared/kinds'
import { textOps } from '../../shared/ops/text'
import { applyDesignOp, designOps } from '../../shared/ops/design'
import { refreshKitForUse } from '../../shared/design/kit'
import { isReadOp } from '../../shared/ops/readOps'
import type { OpHandler, OpResult, OpServices } from '../../shared/ops/types'
import { type FontSource, fontsFor, newFonts } from '../../shared/design/fonts'
import type { AgentOp, FilePayload } from '../../shared/types'
import { isPicture, kindOf } from '../../shared/kinds'
import { designPayload, loadFile, saveFile } from '../files'
import { readDesignZip } from '../formats/design'
import { withDesignLock } from '../design/lock'
import { referenceFileOp } from '../design/imageFile'
import { layoutDiagram } from '../design/layout'
import { fallbackFontBytes } from '../design/fallbackFont'
import { kitOf } from '../design/kitStore'
import { listLibraryBrushes } from '../design/brushLibrary'
import { needsLibraryRefresh } from '../../shared/ops/brushIds'
import type { Design, DesignFile } from '../../shared/design/types'
import { fontFaceBytes, installedFamilies } from '../systemFonts'
import type { WriteContext } from '../history'
import { findInFile, indexFile, isLarge, readLines } from '../large'
import { docOps } from './doc'
import { pdfOps } from './pdf'
import { sheetOps } from './sheet'
import { slidesOps } from './slides'

export const HANDLERS: Record<Kind, OpHandler> = { text: textOps, doc: docOps, sheet: sheetOps, pdf: pdfOps, slides: slidesOps, design: designOps }

/** Applies an op straight to a file on disk (used when the file is not open in the app). Read-only ops never write. */
export async function runOffline(file: string, op: AgentOp, ctx?: WriteContext): Promise<unknown> {
  // Huge files: reads and searches stream from disk; edits still load the file once (no way around it for a rewrite).
  if (isLarge(file) && ['read', 'find', 'info'].includes(op.op) && kindOf(file) === 'text') {
    const idx = await indexFile(file)
    if (op.op === 'info') return { lines: idx.lines, bytes: idx.size, large: true }
    if (op.op === 'find') return findInFile(file, String(op.query ?? ''), { regex: !!op.regex, ignoreCase: !!op.ignoreCase })
    const [a, b] = String(op.lines || '1-200').split('-').map(Number)
    const lines = await readLines(file, a - 1, (b || a) - a + 1)
    return { content: lines.join('\n'), from: a, to: a + lines.length - 1, lines: idx.lines, note: op.lines ? undefined : 'large file: first 200 lines; pass lines: "from-to"' }
  }
  if (kindOf(file) === 'design') return runDesignOffline(file, referenceFileOp(op), ctx)
  const f = await loadFile(file, { full: true })
  const r = await HANDLERS[f.kind](f.payload, op, { path: f.path })
  if (r.payload && !op.dryRun) await saveFile(f.path, r.payload, ctx)
  return r.result
}

/** Tests step in here: `beforeSave` runs after an offline design op is applied and before the file is checked and written. */
export const offlineHooks: { beforeSave?: (file: string) => void | Promise<void> } = {}

export const CHANGED_ON_DISK = 'Changed by someone else; reload to see it'

/** A file's bytes with the size and modified time they were read at (one open file, so the three agree). */
async function readStamped(file: string): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const fh = await fs.promises.open(file, 'r')
  try {
    const st = await fh.stat()
    return { bytes: new Uint8Array(await fh.readFile()), size: st.size, mtime: st.mtimeMs }
  } finally {
    await fh.close()
  }
}

/** What the design ops get on disk: fonts measured with the installed faces (or the fallback) and ELK for diagrams. */
async function servicesFor(payload: FilePayload & { kind: 'design' }): Promise<OpServices> {
  const { design, assets } = payload.file
  return { fonts: await fontsFor(design, assets, fontFaceBytes, await fallbackFontBytes()), fontBytes: fontFaceBytes, layout: layoutDiagram }
}

/**
 * A picture's design as its save draws it: the export op's SVG of the first artboard at the artboard's own pixel size,
 * text as outlines. `opaque` (a JPG, which has no transparency) draws it over white where the artboard has no background.
 */
export async function pictureDrawing(file: DesignFile, opaque: boolean): Promise<{ svg: string; width: number; height: number }> {
  const first = file.design.artboards[0]
  if (!first) throw new Error('This picture has no artboard to save.')
  const f: DesignFile = opaque && !first.background
    ? { ...file, design: { ...file.design, artboards: [{ ...first, background: { type: 'color', color: '#ffffff' } }, ...file.design.artboards.slice(1)] } }
    : file
  const op: AgentOp = { op: 'export', format: 'png', artboard: first.id, outlines: true }
  const r = (await applyDesignOp(f, op, await servicesFor({ kind: 'design', file: f }))).result as { svg: string; width: number; height: number }
  return { svg: r.svg, width: r.width, height: r.height }
}

/**
 * The fallback font and the design's packed fonts only, so nothing scans the installed ones; `touched` hears every
 * use. An op that never touches it never measures or draws text.
 */
async function watchedFonts(payload: FilePayload & { kind: 'design' }, touched: () => void): Promise<FontSource> {
  const { design, assets } = payload.file
  const src = await fontsFor(design, assets, async () => null, await fallbackFontBytes())
  return {
    get: ref => (touched(), src.get(ref)),
    get fallback() {
      touched()
      return src.fallback
    }
  }
}

/**
 * Works an op out on a design on disk. The installed fonts cost a scan of every font file the first time (seconds), and
 * only an op that measures or draws text needs them: `info` gets no fonts, `read` gets the design's packed fonts and
 * the fallback only (its flags come from those, the layers' stored outlines and the installed family names),
 * and any other op is first worked out with the fallback font watched. If it used a font, or asked for one to pack
 * (keepFonts), or failed after using one, it's worked out again with the installed fonts, and once more when that
 * brings in a font the file didn't use (a font it packed, say), so its text is measured in it.
 */
async function applyOffline(payload: FilePayload & { kind: 'design' }, op: AgentOp, p: string, kitServices: Pick<OpServices, 'kit' | 'kitNotes' | 'libraryBrush'>): Promise<OpResult> {
  if (op.op === 'info' || (op.op === 'kit' && op.action === 'list')) {
    return designOps(payload, op, { path: p, services: { ...kitServices, layout: layoutDiagram } })
  }
  if (op.op === 'read') {
    const { design, assets } = payload.file
    const fonts = await fontsFor(design, assets, async () => null, await fallbackFontBytes())
    return designOps(payload, op, { path: p, services: { ...kitServices, fonts, installed: await installedFamilies(), layout: layoutDiagram } })
  }
  let used = false
  const watched: OpServices = {
    ...kitServices,
    fonts: await watchedFonts(payload, () => (used = true)),
    // asking for a font to pack needs the installed fonts: the op is worked out again with them
    fontBytes: async () => {
      used = true
      return null
    },
    recheckMissing: false,
    layout: layoutDiagram
  }
  try {
    const r = await designOps(payload, op, { path: p, services: watched })
    if (!used) return r
  } catch (e) {
    if (!used) throw e
  }
  let services = { ...await servicesFor(payload), ...kitServices }
  let r: OpResult = await designOps(payload, op, { path: p, services })
  if (r.payload?.kind === 'design' && newFonts(payload.file.design, r.payload.file.design)) {
    services = { ...services, fonts: (await servicesFor(r.payload)).fonts }
    r = await designOps(payload, op, { path: p, services })
  }
  return r
}

/**
 * The brush library for an op that names a brush the stock set and the design don't have, read once for this op. An op
 * that names none doesn't touch the library folder.
 */
async function libraryServices(design: Design, op: AgentOp): Promise<Pick<OpServices, 'libraryBrush'>> {
  if (!needsLibraryRefresh(design, op, [])) return {}
  // a library that can't be read counts as empty: an unknown id then fails as it does with no library
  const library = new Map((await listLibraryBrushes().catch(() => [])).map(def => [def.id, def]))
  return { libraryBrush: id => library.get(id) }
}

/**
 * An op on a design that isn't open in the app. Every op but those that only look (isReadOp) holds the file's
 * lock from loading to saving, so two writers take turns instead of losing an op, and the save stops with "Changed by
 * someone else; reload to see it" when the file's size or modified time moved since it was loaded (a writer that
 * doesn't take the lock). Fonts as applyOffline says. The save keeps the old thumbnail and marks it stale: only the app
 * draws thumbnails.
 */
async function runDesignOffline(file: string, op: AgentOp, ctx?: WriteContext): Promise<unknown> {
  const p = path.resolve(file)
  const go = async (): Promise<unknown> => {
    // a picture opens as a one-layer design (its save, refused here, needs the app to draw it)
    let payload: FilePayload & { kind: 'design' }
    let loaded: { size: number; mtime: number }
    if (isPicture(p)) {
      payload = (await loadFile(p)).payload as FilePayload & { kind: 'design' }
      loaded = payload.opened!
    } else {
      const read = await readStamped(p)
      payload = designPayload(await readDesignZip(read.bytes))
      loaded = read
    }
    const kit = (await kitOf(p))?.file ?? null
    const refreshed = refreshKitForUse(payload.file, kit)
    const r = await applyOffline({ ...payload, file: refreshed.file }, op, p, {
      kit, kitNotes: refreshed.notes, ...await libraryServices(refreshed.file.design, op)
    })
    if (!r.payload || r.payload.kind !== 'design' || op.dryRun) return r.result
    await offlineHooks.beforeSave?.(p)
    const now = await fs.promises.stat(p)
    if (now.size !== loaded.size || now.mtimeMs !== loaded.mtime) throw new Error(CHANGED_ON_DISK)
    const { notes: _notes, ...out } = r.payload
    await saveFile(p, { ...out, file: { ...out.file, design: { ...out.file.design, thumbnailStale: true } } }, ctx, { locked: true })
    return r.result
  }
  return isReadOp(op) ? go() : withDesignLock(p, go)
}

// Ops on presentations that are not open in the app: the same pure ops the slides editor applies live.
export { slidesOps } from '../../shared/ops/slides'
