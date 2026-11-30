// Exporting a design's artboards as SVG or PNG files. The drawing always comes from the design op `export`
// (shared/ops/design.ts), run through whatever runs ops on the file: in the open editor when the app has it open, so
// unsaved changes are in it, and on disk otherwise. This module takes it from there: one artboard or each in turn, the
// cleaning, the file names, what the format can't hold and the writing. designImage makes one artboard the same way
// for a document (Insert > Design) and writes nothing. SVG works anywhere; a PNG needs a window to draw it in (the
// app's), which `rasterize` stands for.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DesignFile } from '../../shared/design/types'
import type { DrawCounts, Downgrade } from '../../shared/design/render'
import { INSERT_SCALE } from '../../shared/design/insert'
import { cleanSvg, exportLimits } from '../../shared/design/svgClean'
import { MAX_PNG_PIXELS, MAX_PNG_SIDE, applyDesignOp, type PdfExport } from '../../shared/ops/design'
import { list, upTo } from '../../shared/ops/designLayers'
import type { AgentOp } from '../../shared/types'

export { MAX_PNG_PIXELS, MAX_PNG_SIDE }

/** What drawing a design to pixels (PNG export, gdocs look, thumbnails) says when the app isn't running. */
export const RENDER_NEEDS_APP = 'Start gauzzaDocs to render designs. Editing and SVG export work without it.'
/** What an SVG export can't hold, named in the reply when the drawing uses it. */
export const BLEND_NOTE = 'Blend modes may be flattened by tools other than browsers and Inkscape.'
export const FONTS_NOTE = "Fonts are not embedded, so text may show in another font where its font isn't installed."
const PNG_TO_STDOUT = "A PNG can't be printed here. Give --out a file or a folder."
const PDF_TO_STDOUT = "A PDF can't be printed here. Give --out a file or a folder."
const VIDEO_TO_STDOUT = {
  gif: "A GIF can't be printed here. Give --out a file or a folder.",
  mp4: "An MP4 can't be printed here. Give --out a file or a folder."
}
const several = (n: number): string => `This design has ${n} artboards. Pick one with --artboard, or give --out a folder.`
const FORMATS = ['svg', 'png', 'pdf', 'gif', 'mp4']

export interface ExportOptions {
  /** One file per artboard except for PDF, which has a page per artboard. */
  format: 'svg' | 'png' | 'pdf' | 'gif' | 'mp4'
  /** GIF only. MP4 uses the artboard's timeline fps. */
  fps?: number | string
  /** GIF only. Background color for blending partially transparent pixels. */
  matte?: string
  /** One artboard, by id or name. Left out, every artboard is exported, each to its own file. */
  artboard?: string
  /** png: 1 or 2 (svg ignores it). */
  scale?: number | string
  /** The width, keeping the shape: svg, the size it opens at; png, the pixels before scale. */
  width?: number | string
  /**
   * A file, a folder (one ending in a path separator is made if it isn't there) or "-" for the SVG back as `content`.
   * Left out, files go beside the design.
   */
  out?: string
  /** Replace files that are already there (default true). False refuses, before writing anything, when one is. */
  overwrite?: boolean
  /** A download may replace only the absolute paths approved by its dialog. */
  replacePaths?: ReadonlySet<string>
  /** svg and pdf: text as outlines (true) or live (false). Left out, the design's own setting (on for logos). */
  outlines?: boolean
}

export interface ExportDeps {
  /** Runs a design op on the file and gives its result: in its editor when the app has it open, else on disk. */
  run(op: AgentOp): Promise<unknown>
  /** Draws SVG to PNG bytes at a size, in the app's window. Without it, PNG export refuses with RENDER_NEEDS_APP. */
  rasterize?(svg: string, width: number, height: number): Promise<Uint8Array>
  /** Prints a page (HTML) to PDF bytes, in the app's window, at its CSS page sizes. Without it, PDF export refuses with RENDER_NEEDS_APP. */
  pdf?(html: string): Promise<Uint8Array>
  /** Draws and encodes an animated artboard in the app's look window. */
  video?(file: string, options: VideoOptions): Promise<VideoResult>
  /** Video export may be cancelled before its output is published. */
  signal?: AbortSignal
  finishVideo?(): Promise<void>
}

export interface VideoOptions {
  format: 'gif' | 'mp4'
  artboard: string
  fps?: number
  matte?: string
  width?: number
}

export interface VideoResult { bytes: Uint8Array; notes: string[] }

/** A layer the drawing left out, and the artboard it was on. */
export interface LeftOut extends Downgrade { artboard: string }

export interface ExportResult {
  /** Every file written, in artboard order. */
  files: string[]
  /** What the format can't hold, in plain sentences. */
  downgrades: string[]
  /** Layers the drawing left out, and why. */
  leftOut: LeftOut[]
  /** With out "-": the cleaned SVG, not written anywhere. */
  content?: string
}

/** What the `export` op gives for one artboard. */
interface Drawn {
  svg: string
  artboard: { id: string; name: string }
  width: number
  height: number
  drawn?: DrawCounts
  leftOut?: Downgrade[]
}
/** What the `export` op gives with `plan`: the artboards to export, at their export sizes. */
interface Plan { artboards: { id: string; name: string; width: number; height: number }[]; hasStaticArtboards?: boolean }

/**
 * A name made safe for a file name on any system: no characters Windows refuses (\ / : * ? " < > | and control
 * characters), spaces in their place, no dots or spaces at the end, at most 100 characters.
 */
export const fileNamePart = (name: string): string =>
  name
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 100)
    .replace(/[\s.]+$/, '')
    .trim()

const isFolder = (p: string): boolean => !!fs.statSync(p, { throwIfNoEntry: false })?.isDirectory()

/** What an SVG export uses that the format doesn't carry everywhere. */
function svgNotes(svg: string): string[] {
  const out: string[] = []
  if (svg.includes('mix-blend-mode:')) out.push(BLEND_NOTE)
  if (/<text[\s>]/.test(svg)) out.push(FONTS_NOTE)
  return out
}

/**
 * One artboard's drawing (what the `export` op gave) made into the format's bytes, for a file or a document alike.
 * SVG is cleaned, with room for what it draws (exportLimits), and what it can't hold is added to `notes`. A PNG is
 * drawn by `rasterize` as the editor draws it. It isn't cleaned: the window draws it as an image, which runs no script
 * and fetches nothing, and its svg layers (drawn as data URI images, which cleaning would drop) were cleaned on import
 * and again on read.
 */
async function artboardBytes(r: Drawn, format: 'svg' | 'png', deps: ExportDeps, notes: Set<string>): Promise<string | Uint8Array> {
  if (format === 'png') return deps.rasterize!(r.svg, r.width, r.height)
  const clean = cleanSvg(r.svg, exportLimits(r.svg, r.drawn ?? { svg: 0, fragmentElements: 0, paints: 0 }))
  for (const n of svgNotes(clean.svg)) notes.add(n)
  if (clean.removed.length) notes.add(`Cleaning removed ${list(clean.removed)}.`)
  return clean.svg
}

/**
 * A PDF's bytes from what the `export` op gave for it (PdfExport): each picture drawn by `rasterize` at its pixel size
 * and put into the page in place of its token, then the page printed by `pdf`. What the reply says and the layers left
 * out go into `out`.
 */
async function pdfBytes(r: unknown, deps: ExportDeps, out: ExportResult): Promise<Uint8Array> {
  const got = r as PdfExport
  if (got.pictures.length && !deps.rasterize) throw new Error(RENDER_NEEDS_APP)
  const urls = new Map<string, string>()
  for (const p of got.pictures) {
    const png = await deps.rasterize!(p.svg, p.width, p.height)
    urls.set(p.token, `data:image/png;base64,${Buffer.from(png).toString('base64')}`)
  }
  // every token swapped in one pass over the page, never a copy of it per picture (a token is a fixed pattern of
  // letters, digits and dashes, and only its own <image> holds it)
  const html = urls.size
    ? got.html.replace(/xlink:href="(gdpdf-picture-[A-Za-z0-9-]+)"/g, (whole, token: string) => {
        const url = urls.get(token)
        return url ? `xlink:href="${url}"` : whole
      })
    : got.html
  out.downgrades = [...got.notes]
  out.leftOut = got.leftOut ?? []
  return deps.pdf!(html)
}

/** One artboard drawn for a document (Insert > Design): nothing is written. */
export interface DesignImage {
  /** The cleaned SVG, or the PNG's bytes. */
  data: string | Uint8Array
  artboard: { id: string; name: string }
  /** The SVG's size, or the PNG's pixels (INSERT_SCALE times the artboard's). */
  width: number
  height: number
  /** What the format can't hold, in plain sentences. */
  downgrades: string[]
  /** Layers the drawing left out, and why. */
  leftOut: LeftOut[]
}

/**
 * One artboard (the one `artboard` names, else the first) as an image for a document, by the same op and the same
 * code as an export, and written nowhere: SVG cleaned as an export file is, or a PNG at INSERT_SCALE times the
 * artboard's size, checked against the PNG limits before it's drawn. Refuses as an export does: PNG without a window to
 * draw in with RENDER_NEEDS_APP, and an artboard that isn't there or a size past the limits in the op's words. Every
 * id in it starts with a prefix of its own (`i` and 6 hex digits), so SVGs of the same design inlined into one document
 * never share an id.
 */
export async function designImage(o: { format: 'svg' | 'png'; artboard?: string }, deps: ExportDeps): Promise<DesignImage> {
  const format = o.format
  if (format !== 'svg' && format !== 'png') throw new Error('The format must be svg or png.')
  if (format === 'png' && !deps.rasterize) throw new Error(RENDER_NEEDS_APP)
  // the op sizes a PNG and refuses one past the limits before it draws anything
  const idPrefix = `i${randomBytes(3).toString('hex')}-`
  // text always as outlines, so a document never depends on fonts its reader lacks
  const r = (await deps.run({
    op: 'export', format, scale: format === 'png' ? INSERT_SCALE : undefined, artboard: o.artboard, idPrefix, outlines: true
  })) as Drawn
  const notes = new Set<string>()
  const data = await artboardBytes(r, format, deps, notes)
  return {
    data,
    artboard: { id: r.artboard.id, name: r.artboard.name },
    width: r.width,
    height: r.height,
    downgrades: [...notes],
    leftOut: (r.leftOut ?? []).map(l => ({ artboard: r.artboard.name, ...l }))
  }
}

type StagedOutput = { to: string; temp: string; backup?: string }
const alreadyThere = (file: string) => new Error(`${path.basename(file)} is already there.`)
const folderConflict = (file: string) => new Error(`${path.basename(file)} is a folder.`)
const entryAt = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false, bigint: true })

type FileIdentity = NonNullable<ReturnType<typeof entryAt>>

function sameOutput(current: FileIdentity | undefined, published: FileIdentity): boolean {
  if (!current || current.dev !== published.dev || current.ino !== published.ino) return false
  // Some filesystems report no inode. Check the copied file's metadata before rolling it back.
  return current.ino !== 0n || (
    current.birthtimeNs === published.birthtimeNs && current.ctimeNs === published.ctimeNs &&
    current.mtimeNs === published.mtimeNs && current.size === published.size && current.mode === published.mode
  )
}

function publishedIdentity(to: string): FileIdentity {
  const current = entryAt(to)
  if (!current) throw new Error(`${path.basename(to)} changed during export.`)
  return current
}

/** Prefer atomic publication. Volumes without hard links still get exclusive creation. */
function publishExclusive(from: string, to: string): FileIdentity {
  const source = publishedIdentity(from)
  try {
    fs.linkSync(from, to)
    return source.ino === 0n ? publishedIdentity(to) : source
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // On Windows, libuv reports ERROR_INVALID_FUNCTION from CreateHardLink as EISDIR.
    if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EXDEV', 'EMLINK'].includes(code ?? '') &&
        !(process.platform === 'win32' && code === 'EISDIR')) throw error
  }
  if (source.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to)
  else fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL)
  return publishedIdentity(to)
}

/** Publish guarded downloads without granting a late arrival permission to be replaced. */
function publishGuarded(files: StagedOutput[], replacePaths: ReadonlySet<string>): void {
  const replacements = new Set<StagedOutput>()
  const published: { file: StagedOutput; identity: FileIdentity }[] = []
  try {
    // Check the whole batch and keep each approved original available for rollback.
    for (const file of files) {
      const current = entryAt(file.to)
      if (!current) continue
      if (current.isDirectory()) throw folderConflict(file.to)
      if (!replacePaths.has(file.to)) throw alreadyThere(file.to)
      replacements.add(file)
      if (files.length > 1) {
        const backup = `${file.temp}.bak`
        publishExclusive(file.to, backup)
        file.backup = backup
      }
    }
    for (const file of files) {
      if (replacements.has(file)) continue
      try {
        const identity = publishExclusive(file.temp, file.to)
        published.push({ file, identity })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw alreadyThere(file.to)
        throw error
      }
    }
    for (const file of replacements) {
      const source = publishedIdentity(file.temp)
      fs.renameSync(file.temp, file.to)
      published.push({ file, identity: source.ino === 0n ? publishedIdentity(file.to) : source })
    }
  } catch (error) {
    const recoveryErrors: unknown[] = []
    for (const { file, identity } of published.reverse()) {
      try {
        const current = entryAt(file.to)
        if (sameOutput(current, identity)) {
          if (file.backup) fs.renameSync(file.backup, file.to)
          else fs.unlinkSync(file.to)
        } else if (file.backup) {
          throw new Error(`${file.to} changed during export.`)
        }
      } catch (recoveryError) {
        // Leave the original available if another process changed the destination or recovery failed.
        recoveryErrors.push(file.backup
          ? new Error(`Could not restore ${file.to}. The original is at ${file.backup}.`, { cause: recoveryError })
          : recoveryError)
        file.backup = undefined
      }
    }
    if (recoveryErrors.length) throw new AggregateError([error, ...recoveryErrors], recoveryErrors.map(String).join(' '))
    throw error
  }
}

/** Stage every output whole before publishing any of them. `folder`, when given, is made first. */
async function writeAll(
  files: { to: string; data: string | Uint8Array }[], folder: string | null,
  signal?: AbortSignal, replacePaths?: ReadonlySet<string>
): Promise<void> {
  signal?.throwIfAborted()
  if (folder) await fs.promises.mkdir(folder, { recursive: true })
  const staged: StagedOutput[] = []
  try {
    for (const { to, data } of files) {
      signal?.throwIfAborted()
      const temp = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
      await fs.promises.writeFile(temp, data, { flag: 'wx' }).catch(async error => {
        if (error.code !== 'EEXIST') await fs.promises.rm(temp, { force: true })
        throw error
      })
      staged.push({ to, temp })
    }
    signal?.throwIfAborted()
    if (replacePaths) {
      publishGuarded(staged, replacePaths)
    } else {
      for (const { to } of staged) {
        if (entryAt(to)?.isDirectory()) throw folderConflict(to)
      }
      // Once publishing begins, finish a cancellable export without yielding to its deadline timer.
      if (signal) {
        for (const { temp, to } of staged) fs.renameSync(temp, to)
      } else {
        for (const { temp, to } of staged) await fs.promises.rename(temp, to)
      }
    }
  } finally {
    for (const { temp, backup } of staged) {
      fs.rmSync(temp, { force: true })
      if (backup) fs.rmSync(backup, { force: true })
    }
  }
}

/**
 * What an export is going to do, from the `plan` op (nothing is drawn): the format and the op's options, every artboard
 * with its size, whether `out` is a folder, and the path each artboard is written to. Refuses what exportDesign refuses
 * before it draws.
 */
async function planExport(file: string, o: ExportOptions, deps: ExportDeps, needsRenderer: boolean) {
  const p = path.resolve(file)
  const format = o.format
  if (!FORMATS.includes(format)) throw new Error('The format must be svg, png, pdf, gif or mp4.')
  const video = format === 'gif' || format === 'mp4'
  if (needsRenderer && ((format === 'png' && !deps.rasterize) || (format === 'pdf' && !deps.pdf) || (video && !deps.video)))
    throw new Error(RENDER_NEEDS_APP)
  if (format !== 'svg' && o.out === '-')
    throw new Error(video ? VIDEO_TO_STDOUT[format] : format === 'png' ? PNG_TO_STDOUT : PDF_TO_STDOUT)
  const fps = format === 'gif' ? Number(o.fps ?? 25) : undefined
  if (fps !== undefined && (!Number.isFinite(fps) || fps < 1 || fps > 50))
    throw new Error('GIF frame rate must be from 1 to 50.')
  const matte = format === 'gif' ? o.matte : undefined
  if (matte !== undefined && !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(matte))
    throw new Error('GIF matte must be a color like #ffffff.')
  if (o.outlines !== undefined && typeof o.outlines !== 'boolean') throw new Error('outlines must be true or false')
  const toFolder = o.out !== undefined && o.out !== '-' && (/[\\/]$/.test(o.out) || (o.replacePaths === undefined && isFolder(o.out)))
  const given = {
    format, width: format === 'pdf' ? undefined : o.width, scale: format === 'png' ? o.scale : undefined,
    outlines: format === 'png' ? undefined : o.outlines
  }
  // every artboard and its size, each checked, before anything is drawn
  const { artboards: boards, hasStaticArtboards } = (await deps.run({ op: 'export', ...given, artboard: o.artboard, plan: true })) as Plan
  // a PDF holds every artboard, a page each
  if (format !== 'pdf' && o.artboard === undefined && o.out !== undefined && !toFolder && boards.length > 1) throw new Error(several(boards.length))

  const stem = path.basename(p, path.extname(p))
  const used = new Set<string>()
  const nameOf = (a: { id: string; name: string }): string => {
    if (o.artboard === undefined && ((boards.length === 1 && !hasStaticArtboards) || format === 'pdf')) return stem
    const part = fileNamePart(a.name)
    let name = part ? `${stem} ${part}` : `${stem} ${a.id}`
    if (used.has(name.toLowerCase())) name = `${name} ${a.id}`
    used.add(name.toLowerCase())
    return name
  }
  const target = (a: { id: string; name: string }): string => {
    const name = `${nameOf(a)}.${format}`
    if (o.out === undefined) return path.join(path.dirname(p), name)
    return toFolder ? path.join(path.resolve(o.out!), name) : path.resolve(o.out!)
  }
  // names are made once each, in artboard order (nameOf keeps what it has used): so are the targets. A PDF is one file,
  // named for the design (or the one artboard asked for)
  const targets = new Map((format === 'pdf' ? boards.slice(0, 1) : boards).map(a => [a.id, target(a)]))
  return { format, given, boards, toFolder, fps, matte, files: [...targets.values()], target: (a: { id: string }): string => targets.get(a.id)! }
}

/**
 * What the Replace dialog says about files an export would overwrite (`files`: their paths, at least one) in the folder
 * named `folder`: the one name, or how many and the first five names.
 */
export function replaceDetail(files: string[], folder: string): string {
  const names = files.map(f => path.basename(f))
  if (names.length === 1) return `${names[0]} is already in ${folder}.`
  return `${names.length} of them are already in ${folder}: ${upTo(names, 5)}.`
}

/**
 * The paths exportDesign would write for these options, in artboard order, found from the `plan` op alone: nothing is
 * drawn or written, and no renderer is needed. Empty for "-", which writes no file.
 */
export async function exportTargets(file: string, o: ExportOptions, deps: ExportDeps): Promise<string[]> {
  if (o.out === '-') return []
  return (await planExport(file, o, deps, false)).files
}

/**
 * Exports a design's artboards: the one `artboard` names, else every artboard. Files are named after the design, and
 * after the artboard when there are several or one was named: `<stem>.<ext>`, or `<stem> <artboard>.<ext>` (made safe
 * for a file name, by id when nothing is left of the name or two names come out the same). They go beside the design
 * unless `out` says where: into it when it's a folder (one ending in a path separator is made), else to it for one
 * artboard; a file or "-" with several artboards is refused. With `overwrite: false`, a target that's already there is
 * refused too (`<file name> is already there.`), before anything is drawn. Every artboard's size is checked before any is drawn (a
 * PNG past its limits is refused) and every file is made before any is written. Then they're written whole
 * (writeAll), so a refusal or failure writes nothing. Every SVG is cleaned, with room for what it draws (exportLimits). A PNG is drawn
 * as the editor draws it, by `rasterize`. Returns the files, what the format can't hold and the layers the drawing left
 * out.
 */
export async function exportDesign(file: string, o: ExportOptions, deps: ExportDeps): Promise<ExportResult> {
  deps.signal?.throwIfAborted()
  const { format, given, boards, toFolder, files, target, fps, matte } = await planExport(file, o, deps, true)
  const replacePaths = o.overwrite === false ? new Set<string>() : o.replacePaths
  if (o.out !== '-') {
    for (const to of files) {
      const current = entryAt(to)
      if (current?.isDirectory()) throw folderConflict(to)
      if (current && replacePaths && !replacePaths.has(to)) throw alreadyThere(to)
    }
  }

  const out: ExportResult = { files: [], downgrades: [], leftOut: [] }
  if (format === 'pdf') {
    // titled for the design, else a PDF reader would show the page's URL as its title
    const title = path.basename(file, path.extname(file))
    const data = await pdfBytes(await deps.run({ op: 'export', ...given, artboard: o.artboard, title }), deps, out)
    await writeAll([{ to: files[0], data }], toFolder ? path.resolve(o.out!) : null, deps.signal, replacePaths)
    out.files = [files[0]]
    return out
  }
  const notes = new Set<string>()
  const made: { to: string; data: string | Uint8Array }[] = []
  for (const a of boards) {
    if (format === 'gif' || format === 'mp4') {
      deps.signal?.throwIfAborted()
      const width = o.width === undefined ? undefined : Number(o.width)
      const { bytes, notes: videoNotes } = await deps.video!(path.resolve(file), { format, artboard: a.id, width, fps, matte })
      for (const note of videoNotes) notes.add(note)
      made.push({ to: target(a), data: bytes })
      continue
    }
    const r = (await deps.run({ op: 'export', ...given, artboard: a.id })) as Drawn
    for (const l of r.leftOut ?? []) out.leftOut.push({ artboard: r.artboard.name, ...l })
    const data = await artboardBytes(r, format, deps, notes)
    if (o.out === '-') out.content = data as string
    else made.push({ to: target(r.artboard), data })
  }
  await deps.finishVideo?.()
  await writeAll(made, toFolder ? path.resolve(o.out!) : null, deps.signal, replacePaths)
  out.files = made.map(m => m.to)
  out.downgrades = [...notes]
  return out
}

export type VideoSnapshot = DesignFile & { notes?: string[] }

/** Plan and render against the same captured document, even if the user keeps editing. */
export async function exportVideoDesign(file: string, options: ExportOptions, deps: {
  snapshot(): Promise<VideoSnapshot>
  video(snapshot: DesignFile, options: VideoOptions): Promise<VideoResult>
  signal?: AbortSignal
  finishVideo?(): Promise<void>
}): Promise<ExportResult> {
  const snapshot = await deps.snapshot()
  const result = await exportDesign(file, options, {
    signal: deps.signal,
    finishVideo: deps.finishVideo,
    run: async op => (await applyDesignOp(snapshot, op)).result,
    video: (_file, options) => deps.video(snapshot, options)
  })
  if (snapshot.notes?.length) result.downgrades = [...new Set([...snapshot.notes, ...result.downgrades])]
  return result
}
