import { listBoardTemplates, readBoardTemplate, removeBoardTemplate, saveBoardTemplate } from '../core/design/boardTemplates'
import { parentPort } from 'node:worker_threads'
import { createFile, designThumbCache, designThumbnail, loadFile, saveFile } from '../core/files'
import { convertContent } from '../core/convert'
import { fontFaceBytes, listFontFaces, systemFontBytes } from '../core/systemFonts'
import { exportLibraryBrushes, importBrushFile, installedPacks, listLibraryEntries, removeLibraryBrush, saveLibraryBrush } from '../core/design/brushLibrary'
import { fallbackFontBytes } from '../core/design/fallbackFont'
import { layoutDiagram } from '../core/design/layout'
import { designIdOf, findKit, kitOf } from '../core/design/kitStore'
import { samePath } from '../core/paths'
import { isPicture, kindOf } from '../shared/kinds'
import { isReadOp } from '../shared/ops/readOps'
import type { AgentOp, FilePayload } from '../shared/types'
import { findInFile, forgetIndex, indexFile, readLines } from '../core/large'
import { pictureDrawing, runOffline } from '../core/ops'
import { referenceFileOp } from '../core/design/imageFile'
import { compactFileBytes } from '../core/design/compact'
import * as plugins from '../core/plugins'
import * as brushPacks from '../core/brushPacks'
import * as projects from '../core/projects'
import { detectAgents, installSkills, refreshInstalledSkills, removeSkills } from '../core/agentSkills'
import { checkOutside, onHistoryPaused, recoverDroppedObjects } from '../core/history'
import { setDocInstructions } from '../core/instructions'
import { historyJobs } from './historyJobs'

/**
 * All file work runs here, on its own thread, never on the main process thread. Windows shows "not responding" as
 * soon as the main thread stalls (it runs the window's message loop), and loading a format library for the first
 * time, converting a big Word file, indexing a 2 GB log or installing a plugin can each take seconds.
 * Main sends { id, fn, args } and gets back { id, result } or { id, error }; long jobs may also post { id, progress }.
 * Things main should hear about unasked are posted as { event, ...data } (see onWorkerEvent in work.ts).
 * This thread is also the app's only version history writer (see historyJobs.ts).
 */
type Fn = (args: any[], progress: (p: unknown) => void) => unknown

const kits = new Map<string, NonNullable<projects.Project['kit']>>()

async function kitSaved(file: string, id?: string) {
  if (kindOf(file) !== 'design') return
  const project = projects.projectFor(file)
  if (!project?.kit || (id ?? await designIdOf(file)) !== project.kit.id) return
  const cached = kits.get(project.path)
  const kit = cached?.id === project.kit.id && samePath(cached.path, project.kit.path) && samePath(cached.path, file)
    ? cached : await findKit(file)
  if (!kit) return
  kits.set(project.path, kit)
  if (samePath(kit.path, file)) parentPort!.postMessage({ event: 'kit-saved', project: project.path })
}

const fns: Record<string, Fn> = {
  // An outside change (another program wrote the file) is kept as a version before the file is shown.
  loadFile: async ([file, refreshLinks]) => {
    await checkOutside(file)
    return loadFile(file, { refreshLinks })
  },
  // ctx: who made the change ({ authors, summary }), for the version this save keeps.
  saveFile: ([file, payload, ctx]) => saveFile(file, payload, ctx),
  // File > Convert to… and `gdocs convert` on an open file: payload is what's on screen (null: the file on disk).
  convert: ([file, payload, opts]) => convertContent(file, payload, opts),
  systemFont: ([name]) => systemFontBytes(name),
  // Designs in the window: installed font faces by family, weight and style (the first call scans every font file, so
  // only ever here), the fallback font, and diagram layout (ELK runs generated code the window's policy refuses).
  designFontBytes: ([ref]) => fontFaceBytes(ref),
  designFallbackFont: () => fallbackFontBytes(),
  designLayout: ([graph]) => layoutDiagram(graph),
  designKit: ([file]) => kitOf(file),
  // A design's card on the Home screen: its thumbnail as a data URL, or null for the kind's icon.
  designThumbnail: ([file]) => designThumbnail(file),
  // The thumbnail the editor drew for a design whose own was stale, kept under the home folder (never in the file).
  designThumbCache: ([file, png, opened]) => designThumbCache(file, png, opened),
  boardTemplates: () => listBoardTemplates(),
  boardTemplate: ([id]) => readBoardTemplate(id),
  saveBoardTemplate: ([file]) => saveBoardTemplate(file),
  removeBoardTemplate: ([id]) => removeBoardTemplate(id),
  brushes: () => listLibraryEntries(),
  exportBrush: ([id, file]) => exportLibraryBrushes([id], file, { overwrite: true }),
  saveBrush: ([def]) => saveLibraryBrush(def),
  removeBrush: ([id]) => removeLibraryBrush(id),
  importBrush: ([file, opts]) => importBrushFile(file, opts),
  // The font picker: every face by family, weight, style and PostScript name (where its file is stays here).
  fontFaces: async () => (await listFontFaces()).map(({ family, weight, style, postscript }) => ({ family, weight, style, postscript })),
  // preset: a new design's size (a PRESETS name or <w>x<h>); other kinds ignore it
  createFile: ([file, ctx, preset]) => createFile(file, ctx, preset),
  setDocInstructions: ([file, text, ctx]) => setDocInstructions(file, text, ctx),
  referenceFileOp: ([op]) => referenceFileOp(op),
  runOffline: ([file, op, ctx]) => runOffline(file, op, ctx),
  pictureDrawing: ([file, opaque]) => pictureDrawing(file, opaque),
  // Compact's report: the design's bytes as saved, before and after its op
  compactFileBytes: ([file, design, op]) => compactFileBytes(file, design, op),
  largeIndex: async ([file], progress) => {
    const i = await indexFile(file, f => progress(f))
    return { lines: i.lines, size: i.size, crlf: i.crlf }
  },
  largeLines: ([file, from, count]) => readLines(file, from, count),
  largeFind: ([file, q, opts]) => findInFile(file, q, opts),
  largeForget: ([file]) => forgetIndex(file),
  // Agent detection shells out to `where`, which can take a moment per agent: keep it off the main thread too.
  agentsDetect: () => detectAgents(),
  agentsInstall: ([ids, version]) => installSkills(ids, version),
  agentsRemove: ([ids]) => removeSkills(ids),
  agentsRefresh: ([version]) => refreshInstalledSkills(version),
  pluginsInstalled: () => plugins.installed(),
  pluginsLibrary: ([fallback]) => plugins.library(fallback),
  pluginsInstall: ([id, fallback]) => plugins.install(id, fallback),
  pluginsUpdateAll: ([fallback]) => plugins.updateAll(fallback),
  pluginsRemove: ([id]) => plugins.remove(id),
  brushPacksLibrary: ([fallback]) => brushPacks.brushPackLibrary(fallback),
  brushPacksInstall: ([id, fallback]) => brushPacks.installBrushPack(id, fallback),
  brushPacksRemove: ([id]) => brushPacks.removeBrushPack(id),
  brushPacksPreviews: ([ids, fallback]) => brushPacks.brushPackPreviews(ids, fallback),
  brushPacksInstalled: () => installedPacks(),
  brushPacksInstallFolder: ([dir]) => brushPacks.installPackFolder(dir),
  pluginsSetEnabled: ([id, on]) => plugins.setEnabled(id, on),
  // Projects (folders on the home screen and in the explorer). Listing and search never block the window.
  projectsList: () => projects.listProjects(),
  projectsAdd: ([dir, name]) => projects.addProject(dir, name),
  projectsRemove: ([key]) => projects.removeProject(key),
  projectsRename: ([dir, name]) => projects.renameProject(dir, name),
  projectsTouch: ([dir]) => projects.touchProject(dir),
  projectFor: ([file]) => projects.projectFor(file) || null,
  listFolder: ([dir]) => projects.listFolder(dir),
  searchFolder: ([root, q, opts]) => projects.searchFolder(root, q, opts),
  // Version history: list, compare, restore, name, forget, move, outside checks, work history, cleanup.
  ...historyJobs
}

// A history failure never fails a save; main shows "Version history paused: <reason>" once.
onHistoryPaused(reason => parentPort!.postMessage({ event: 'history-paused', reason }))

// Objects a fold moved aside and could not put back (the app quit in between, or Windows refused) go back now, so the
// versions that use them can be read again without waiting for the next cleanup.
setTimeout(() => void recoverDroppedObjects().catch(() => {}), 500)

parentPort!.on('message', async (msg: { id: number; fn: string; args: unknown[] }) => {
  const progress = (p: unknown) => parentPort!.postMessage({ id: msg.id, progress: p })
  try {
    const fn = fns[msg.fn]
    if (!fn) throw new Error(`Unknown worker job ${msg.fn}`)
    const result = await fn(msg.args, progress)
    parentPort!.postMessage({ id: msg.id, result })
    const file = msg.args[0]
    if (typeof file !== 'string') return
    if (msg.fn === 'saveFile') {
      const payload = msg.args[1] as FilePayload
      if (payload.kind === 'design' && !isPicture(file)) void kitSaved(file, payload.file.design.id).catch(() => {})
    } else if (msg.fn === 'historyRestore') {
      void kitSaved(file).catch(() => {})
    } else if (msg.fn === 'runOffline') {
      const op = msg.args[1] as AgentOp
      if (!op.dryRun && !isReadOp(op)) void kitSaved(file).catch(() => {})
    }
  } catch (e) {
    parentPort!.postMessage({ id: msg.id, error: (e as Error)?.message || String(e) })
  }
})

// Warm up: load the format libraries now, in the background, so the first spreadsheet, Word file or PDF the person
// opens does not wait on (and an antivirus scan of) thousands of small module files.
setTimeout(() => {
  for (const m of [() => import('exceljs'), () => import('mammoth'), () => import('pdf-lib'), () => import('@turbodocx/html-to-docx')]) m().catch(() => {})
}, 1500)
