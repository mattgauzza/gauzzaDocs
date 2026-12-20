import type { BrushImportOptions } from '../shared/design/brushes'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BrowserWindow, type WebContents, app, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, shell } from 'electron'
import { inFile, instructionsFor, renameInstructions, setDocInstructions, setGlobal } from '../core/instructions'
import type { HistoryEventType, WriteContext } from '../core/history'
import {
  HOME, PLUGINS_DIR, addRecent, freeName, getRecent, getSettings, removeRecent, renameRecent, samePath, setSettings
} from '../core/paths'
import type { BrushDef, DesignFile } from '../shared/design/types'
import { withPrintPolicy, wrapHtml } from '../shared/convert'
import { describeOps, historyOp } from '../shared/history/describe'
import { type Kind, OPEN_FILTERS, extOf, isPicture, kindOf, stem } from '../shared/kinds'
import type { AgentInfo, AgentOp, FilePayload, OpenFile } from '../shared/types'
import * as comments from '../core/comments'
import { type Bridge, type Listener, startBridge } from './server'
import { AgentRunner, type AgentStatus, writeLaunchers } from './agents'
import * as subs from '../core/subscriptions'
import { attachWorkflow, type WorkflowOptions } from '../core/workflows'
import { attachContextMenu, setupSpelling } from './contextMenu'
import { onWorkerEvent, stopWorker, warmUp, work } from './work'
import { stopWatching, watchFolders } from './folders'
import { boardAlone } from '../shared/ops/designLink'
import { stopWatchingLinked, watchLinked } from './linkedFiles'
import { bakeLinks } from '../shared/sheet/docChart'
import { closeSettings, defaultsPageUrl, defaultsStatus, registerWithWindows } from './winAssoc'
import { installUpdate, retryUpdate, updateState, watchForUpdates } from './updates'
import { listPrinters, printerProblem } from './printers'
import { type ActivityKind, addActivity, clearActivity, listActivity, markActivityRead, markThreadRead } from '../core/activity'
import { LOOK_MAX, closeLookWindows, compactInLook, look, paintBoard, rasterize, slideVideo, withVideo } from './look'
import { planSlideVideo, type SlideVideoOptions } from '../shared/slides/video'
import { designImage, exportDesign, exportTargets, exportVideoDesign, replaceDetail, type ExportOptions, type VideoSnapshot } from '../core/design/export'
import { installedFfmpeg, runFfmpeg, slidesWithFfmpeg, withFfmpegFallback } from '../core/design/ffmpeg'
import { setProjectKit } from '../core/design/kitStore'
import { personName } from '../core/person'
import { BlankNewFiles } from '../core/blankNew'
import { mentionsName } from '../shared/mentions'
import { sampleRegion } from '../shared/design/sample'
import { isReadOp } from '../shared/ops/readOps'
import { applyDesignOp } from '../shared/ops/design'
import type { CompactReport } from '../shared/design/compact'
import { VIDEO_EXPORT_TIMEOUT_MS, videoTimeoutError } from '../shared/design/videoExport'

app.setAppUserModelId('app.gauzzadocs.desktop')
protocol.registerSchemesAsPrivileged([
  { scheme: 'gdplugin', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'gdfile', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
])

let win: BrowserWindow | null = null
let bridge: Bridge | null = null
/** Bundled copy of the plugin library, used when GitHub cannot be reached. */
const BUNDLED_PLUGINS = path.join(app.getAppPath(), 'plugins')

// ---------- what the window has open (it tells us; we answer the CLI from this) ----------
interface TabInfo { path: string; kind: Kind; dirty: boolean; active?: boolean; large?: boolean }
let tabs: TabInfo[] = []
// Large-file tabs are views, not editors: agent ops on them go straight to the file on disk.
const isOpen = (file: string) => tabs.some(t => !t.large && samePath(t.path, file))
const isShown = (file: string) => tabs.some(t => samePath(t.path, file)) || openingNow.has(file.toLowerCase()) || lookingAt.has(file.toLowerCase())
const openingNow = new Set<string>()
/** PDFs `gdocs look` is drawing while they aren't open: its hidden window streams their pages through gdfile: too. */
const lookingAt = new Map<string, number>()

/** URL the window reads an open file through, by byte range (PDFs stream their pages from it). */
const fileUrl = (file: string, mtime: number) => `gdfile://f/${encodeURIComponent(file)}?v=${Math.round(mtime)}`

// ---------- requests to the window (agent ops), answered over 'agent:reply' ----------
let seq = 0
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
/**
 * Resolves once the window's page has mounted and listens for requests (its first tab list arrives then). The bridge
 * answers pings before that, so a CLI that just started the app would otherwise ask a page that isn't listening yet.
 */
let windowListening: Promise<void> = Promise.resolve()
let markListening = () => {}
function resetListening() {
  windowListening = new Promise(resolve => (markListening = resolve))
}
async function askWindow(channel: string, payload: Record<string, unknown>, timeoutMs = 60_000): Promise<unknown> {
  if (!win) throw new Error('The app window is not open')
  const wc = win.webContents
  let timer: NodeJS.Timeout | undefined
  await Promise.race([windowListening, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('The app window did not load in time')), 30_000)))])
    .finally(() => clearTimeout(timer))
  return askWeb(wc, channel, payload, timeoutMs)
}
/** The same request and reply, to any of our windows (the app window, or the hidden one `gdocs look` renders in). */
function askWeb(wc: WebContents, channel: string, payload: Record<string, unknown>, timeoutMs = 60_000): Promise<unknown> {
  const id = ++seq
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      pending.delete(id)
      clearTimeout(timer)
      wc.off('destroyed', closed)
      wc.off('render-process-gone', closed)
    }
    const fail = (e: Error) => {
      cleanup()
      reject(e)
    }
    const closed = () => fail(new Error('The app window closed before answering.'))
    const timer = setTimeout(() => fail(new Error('The app did not answer in time')), timeoutMs)
    pending.set(id, { resolve: value => { cleanup(); resolve(value) }, reject: fail, timer })
    wc.once('destroyed', closed)
    wc.once('render-process-gone', closed)
    try {
      wc.send(channel, { id, ...payload })
    } catch (error) {
      fail(error as Error)
    }
  })
}
ipcMain.handle('agent:reply', (_e, id: number, reply: { result?: unknown; error?: string; code?: string }) => {
  const p = pending.get(id)
  if (!p) return
  pending.delete(id)
  clearTimeout(p.timer)
  if (reply.error) p.reject(Object.assign(new Error(reply.error), reply.code === undefined ? {} : { code: reply.code }))
  else p.resolve(reply.result)
})

/** Opens a file in the window (or focuses its tab) and waits until its editor is ready for agent ops. */
async function openInWindow(file: string, opts: { focus?: boolean } = {}) {
  const p = path.resolve(file)
  if (!fs.existsSync(p)) throw new Error(`No such file: ${p}`)
  if (!win) createWindow()
  if (opts.focus !== false) {
    if (win!.isMinimized()) win!.restore()
    win!.show()
    win!.focus()
  }
  await askWindow('open', { path: p }, 30_000)
  return p
}

/** New files the person made this run, so closing one untouched can put it in the trash (see dropIfBlank). */
const blankNew = new BlankNewFiles()

/** `ctx` says who created it: its first version is theirs. `preset` is a new design's size (a PRESETS name or <w>x<h>). */
async function newFilePath(kind: Kind, ext: string | undefined, name: string | undefined, dir: string | undefined, ctx: WriteContext, preset?: string) {
  const s = getSettings()
  const e = ext || { doc: s.newDocFormat, sheet: 'xlsx', text: 'txt', pdf: 'pdf', slides: 'pptx', design: 'gdesign' }[kind]
  const base = name || { doc: 'Untitled document', sheet: 'Untitled spreadsheet', text: 'Untitled', pdf: 'Untitled', slides: 'Untitled presentation', design: 'Untitled design' }[kind]
  const file = freeName(dir || s.docsDir, base, e)
  await work('createFile', [file, ctx, preset])
  return file
}

// ---------- the hidden window `gdocs look` and PNG export draw in (see look.ts) ----------
const lookPreload = path.join(__dirname, '../preload/index.js')
const loadLook = (w: BrowserWindow) =>
  process.env.ELECTRON_RENDERER_URL ? w.loadURL(process.env.ELECTRON_RENDERER_URL + '#look') : w.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: 'look' })
const drawDesign = (svg: string, width: number, height: number) => rasterize(svg, width, height, askWeb, lookPreload, loadLook)

/**
 * A design saved into a picture file (PNG or JPG) is drawn flat first: the first artboard at its own pixel size, a JPG
 * over white. The worker writes the drawing (`picture`); any other save passes through as it is.
 */
async function withPicture(file: string, payload: FilePayload): Promise<FilePayload> {
  if (payload.kind !== 'design' || !isPicture(file)) return payload
  // the drawing needs every asset, and a picture file holds none of them
  if (payload.partial) throw new Error('A picture is saved whole.')
  const jpg = extOf(file) !== 'png'
  const r = await work<{ svg: string; width: number; height: number }>('pictureDrawing', [payload.file, jpg])
  const png = await drawDesign(r.svg, r.width, r.height)
  const picture = jpg ? new Uint8Array(nativeImage.createFromBuffer(Buffer.from(png)).toJPEG(92)) : png
  if (!picture.length) throw new Error(`Couldn't draw ${path.basename(file)}.`)
  return { ...payload, picture }
}

/**
 * A design op that only looks (isReadOp), for the window itself (Insert > Design): in the design's tab when it's open,
 * unsaved changes and all, else on disk, as an agent's op would run. It isn't logged, and the tab shows no one reading.
 */
async function readDesign(file: string, op: AgentOp): Promise<unknown> {
  const p = path.resolve(file)
  if (!isReadOp(op)) throw new Error(`"${op.op}" would change the design`)
  if (kindOf(p) !== 'design') throw new Error(`${path.basename(p)} isn't a design.`)
  if (!fs.existsSync(p)) throw new Error(`No such file: ${p}`)
  if (isOpen(p)) return askWindow('agent', { path: p, op, agent: { name: userName() }, own: true })
  return work('runOffline', [p, op])
}

/** The editor supplies the whole design, including its unsaved assets. */
async function videoSnapshot(file: string, agent?: AgentInfo, opened = false): Promise<VideoSnapshot> {
  const snapshot = opened || isOpen(file)
    ? await askWindow('snapshot', { path: file, agent }, 30_000) as { payload: FilePayload } | null
    : null
  const { payload } = snapshot ?? await work<OpenFile>('loadFile', [file, true])
  if (payload.kind !== 'design') throw new Error(`${path.basename(file)} isn't a design.`)
  return { ...payload.file, notes: payload.notes }
}

/**
 * Compact (`gdocs design compact`, Object > Compact): finds the layers nothing shows of in the design as it is now (the
 * open tab's, unsaved changes and all, else the file), checked in the hidden window to change nothing anyone can see,
 * and measures what removing them saves. An agent's request removes them as its one op (in the open editor, else on
 * disk) unless it's a dry run. The editor's (`forEditor`) gets the op back to apply as the person's own undo step.
 */
async function designCompact(
  file: string, req: { artboard?: string; layer?: string; ids?: string[]; dryRun?: boolean }, agent: AgentInfo | undefined, forEditor = false
): Promise<CompactReport & { op?: AgentOp }> {
  if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`)
  if (kindOf(file) !== 'design' || isPicture(file)) throw new Error(`${path.basename(file)} isn't a design.`)
  const snap = await videoSnapshot(file, agent)
  const design: DesignFile = { design: snap.design, assets: snap.assets }
  const found = await compactInLook<{
    artboard: string; ids: string[]; kept: number; change: number; moments: number[]; fingerprint: string
    memory: CompactReport['memoryBytes']; layers: CompactReport['layers']; timing: CompactReport['timing']
  }>({ file: design, artboard: req.artboard, layer: req.layer, ids: req.ids }, askWeb, lookPreload, loadLook)
  const op: AgentOp | null = found.ids.length ? { op: 'compact', artboard: found.artboard, ids: found.ids, fingerprint: found.fingerprint } : null
  const fileBytes = await work<CompactReport['fileBytes']>('compactFileBytes', [file, design, op])
  const report: CompactReport = {
    removed: found.ids.length, kept: found.kept, layers: found.layers, fileBytes, memoryBytes: found.memory, change: found.change,
    moments: found.moments, dryRun: !!req.dryRun,
    timing: found.timing
  }
  if (!op || req.dryRun) return report
  if (forEditor) return { ...report, op }
  await rpc('op', { path: file, op, agent })
  return report
}

async function renderVideoExport(file: string, options: ExportOptions, snapshot: (signal: AbortSignal) => Promise<VideoSnapshot>, request?: AbortSignal) {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(videoTimeoutError()), VIDEO_EXPORT_TIMEOUT_MS)
  const signal = request ? AbortSignal.any([deadline.signal, request]) : deadline.signal
  try {
    return await withVideo(session => exportVideoDesign(file, options, {
      signal,
      snapshot: () => {
        signal.throwIfAborted()
        return snapshot(signal)
      },
      video: withFfmpegFallback(session.render, {
        find: () => installedFfmpeg(getSettings().ffmpegPath),
        renderFrames: session.renderFrames,
        run: runFfmpeg(signal),
        signal
      }),
      finishVideo: session.finish
    }), signal, askWeb, lookPreload, loadLook)
  } finally {
    clearTimeout(timer)
  }
}

export interface SlidesVideoResult { file: string; format: 'gif' | 'mp4'; width: number; height: number; slides: number; seconds: number; notes: string[] }

/**
 * A deck as a GIF or MP4 (File > Export, `gdocs slides export`): its slides captured and encoded in the look window,
 * or, where the PC can't make MP4 itself, put together by ffmpeg. Written whole to a temp file beside `out`, then moved.
 */
async function slidesVideoExport(
  file: string, payload: FilePayload, options: SlideVideoOptions, out: string, request?: AbortSignal
): Promise<SlidesVideoResult> {
  if (payload.kind !== 'slides') throw new Error(`${path.basename(file)} isn't a presentation.`)
  const plan = planSlideVideo(payload.deck.slides.length, options)
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(videoTimeoutError()), VIDEO_EXPORT_TIMEOUT_MS)
  const signal = request ? AbortSignal.any([deadline.signal, request]) : deadline.signal
  try {
    const { pngs, result } = await slideVideo({ path: file, payload, plan }, signal, askWeb, lookPreload, loadLook)
    let bytes: Uint8Array
    let notes: string[]
    if (result) ({ bytes, notes } = result)
    else {
      bytes = await slidesWithFfmpeg(installedFfmpeg(getSettings().ffmpegPath), pngs, plan.seconds, plan.fps, { run: runFfmpeg(signal), signal })
      notes = [plan.fade > 0 ? 'The MP4 was made with ffmpeg, so slides cut without fading.' : 'The MP4 was made with ffmpeg.']
    }
    signal.throwIfAborted()
    await fs.promises.mkdir(path.dirname(out), { recursive: true })
    const temp = path.join(path.dirname(out), `.${path.basename(out)}.${process.pid}.${Date.now().toString(36)}.tmp`)
    try {
      await fs.promises.writeFile(temp, bytes, { flag: 'wx' })
      await fs.promises.rename(temp, out)
    } catch (e) {
      await fs.promises.rm(temp, { force: true })
      throw e
    }
    const seconds = Math.round(plan.duration * 10) / 10
    return { file: out, format: plan.format, width: plan.width, height: plan.height, slides: plan.slides.length, seconds, notes }
  } finally {
    clearTimeout(timer)
  }
}

async function designDownloadDestination(
  file: string, format: ExportOptions['format'], targets: string[], folderTargets: (out: string) => Promise<string[]>
): Promise<{ out: string; replacePaths: Set<string> } | null> {
  let out: string
  let selected: string[]
  if (targets.length === 1) {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: targets[0],
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (r.canceled || !r.filePath) return null
    out = path.resolve(r.filePath)
    selected = [out]
  } else {
    const r = await dialog.showOpenDialog(win!, {
      title: `Choose a folder for the ${targets.length} artboards`,
      buttonLabel: 'Save here',
      defaultPath: path.dirname(file),
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    out = r.filePaths[0] + path.sep
    selected = await folderTargets(out)
  }
  // The save picker returns a path alone. Check and confirm the exact paths we can replace.
  const there = selected.filter(file => {
    const current = fs.lstatSync(file, { throwIfNoEntry: false })
    if (current?.isDirectory()) throw new Error(`${path.basename(file)} is a folder.`)
    return current !== undefined
  })
  if (there.length) {
    const folder = path.dirname(there[0])
    const answer = await dialog.showMessageBox(win!, {
      message: 'Replace these files?',
      detail: replaceDetail(there, path.basename(folder) || folder),
      buttons: ['Replace', 'Cancel'],
      defaultId: 1,
      cancelId: 1
    })
    if (answer.response !== 0) return null
  }
  return { out, replacePaths: new Set(there) }
}

// ---------- the CLI bridge ----------
async function rpc(method: string, params: Record<string, unknown>, request?: AbortSignal): Promise<unknown> {
  const file = typeof params.path === 'string' ? path.resolve(params.path) : ''
  const agent: AgentInfo = (params.agent as AgentInfo) || { name: 'Agent' }
  switch (method) {
    case 'ping':
      return { app: 'gauzzaDocs', version: app.getVersion(), pid: process.pid }
    case 'list':
      return tabs
    case 'open':
      return { path: await openInWindow(file, { focus: params.focus !== false }) }
    case 'new': {
      const preset = typeof params.preset === 'string' ? params.preset : undefined
      const created = await newFilePath(String(params.kind || 'doc') as Kind, params.ext as string, params.name as string, undefined, asAgent(agent), preset)
      if (params.open !== false) await openInWindow(created)
      return { path: created }
    }
    // The CLI asks before an --offline op on a design: one open here takes every op in its editor.
    case 'isOpen':
      return { open: isOpen(file) }
    // ---------- comments: agents read and answer the person's comments ----------
    case 'comments':
      return comments.list(file, { all: !!params.all })
    case 'comment': {
      const t = comments.add(file, { text: String(params.text || ''), quote: params.quote as string, before: params.before as string, anchor: params.anchor as never, author: agent.name, by: 'agent' })
      commentsChanged(file, { type: 'comment', by: 'agent', author: agent.name, thread: t })
      flashIfAsked(t.text)
      return t
    }
    case 'reply': {
      const r = comments.reply(file, String(params.id), { text: String(params.text || ''), author: agent.name, by: 'agent' })
      commentsChanged(file, { type: 'reply', by: 'agent', author: agent.name, thread: r.thread, reply: r.reply })
      flashIfAsked(r.reply.text)
      return r
    }
    case 'resolve': {
      const t = comments.resolve(file, String(params.id), params.reopen ? false : true)
      commentsChanged(file, { type: 'resolved', by: 'agent', author: agent.name, thread: t, resolved: t.resolved })
      return t
    }
    // ---------- agents subscribed to a document ----------
    case 'workflowStart':
      return startWorkflow(file, String(params.id), params.options as WorkflowOptions, agent.name)
    case 'workflowStop':
      if (!file || typeof params.id !== 'string' || !params.id) throw new Error('Choose a document and workflow to stop')
      return stopWorkflow(file, params.id, agent.name)
    case 'subscribe': {
      const sub = subs.subscribe(file, { agent: params.agent_kind as subs.AgentKind, name: params.name as string, role: params.role as subs.Role, brief: params.brief as string })
      if (params.start) runner?.wake(sub.id)
      agentsChanged()
      logHistory(sub.path, 'subscribed', agent.name, `added ${sub.name} as ${sub.role}`)
      return sub
    }
    case 'unsubscribe': {
      const sub = subs.findSubscription(file, String(params.name || ''))
      if (!sub) throw new Error(`No agent called ${params.name} on this document`)
      runner?.stop(sub.id)
      subs.unsubscribe(sub.id)
      agentsChanged()
      logHistory(sub.path, 'unsubscribed', agent.name, `removed ${sub.name}`)
      return { ok: true, removed: sub.name }
    }
    case 'participants':
      return runner?.states(file) || subs.listSubscriptions(file)
    case 'wake': {
      const sub = subs.findSubscription(file, String(params.name || ''))
      if (!sub) throw new Error(`No agent called ${params.name} on this document`)
      if (sub.paused) subs.updateSubscription(sub.id, { paused: false })
      runner?.wake(sub.id, params.note as string | undefined)
      return { ok: true, woke: sub.name }
    }
    case 'listeners':
      return bridge?.listeners() || []
    // ---------- agents seeing the document: screenshots of it as the app shows it ----------
    case 'look': {
      if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`)
      let streaming = false
      let content = isOpen(file) ? ((await askWindow('snapshot', { path: file, agent }, 30_000).catch(() => null)) as { kind: Kind; payload: FilePayload } | null) : null
      if (!content) {
        const st = fs.statSync(file)
        if (kindOf(file) === 'pdf') {
          content = { kind: 'pdf', payload: { kind: 'pdf', bytes: new Uint8Array(0), url: fileUrl(file, st.mtimeMs) } as FilePayload }
          lookingAt.set(file.toLowerCase(), (lookingAt.get(file.toLowerCase()) ?? 0) + 1)
          streaming = true
        }
        else {
          if (st.size > 32 * 1024 * 1024) throw new Error('That file is too big to picture. Use gdocs read or gdocs find to check it instead.')
          const f = await work<OpenFile>('loadFile', [file, true])
          content = { kind: f.kind, payload: f.payload }
        }
      }
      const shown = content
      const done = () => {
        const key = file.toLowerCase()
        const n = (lookingAt.get(key) ?? 0) - 1
        if (n > 0) lookingAt.set(key, n)
        else lookingAt.delete(key)
      }
      return look(
        {
          path: file,
          kind: shown.kind,
          payload: shown.payload,
          from: params.from as number | undefined,
          count: params.all ? LOOK_MAX : (params.count as number | undefined),
          width: params.width as number | undefined,
          height: params.height as number | undefined,
          theme: params.theme as string | undefined,
          out: params.out as string | undefined,
          at: params.at as string | undefined,
          frames: params.frames as number | undefined
        },
        askWeb,
        lookPreload,
        loadLook
      ).finally(() => streaming && done())
    }
    case 'designSample': {
      const region = sampleRegion(params)
      const drawing = await readDesign(file, {
        op: 'sampleDrawing', artboard: params.artboard, references: params.references === true
      }) as { svg: string; width: number; height: number }
      if (region.x + region.width > drawing.width || region.y + region.height > drawing.height)
        throw new Error('The sample extends outside the artboard.')
      const bytes = await rasterize(drawing.svg, drawing.width, drawing.height, askWeb, lookPreload, loadLook, region)
      if (bytes.length !== region.width * region.height * 4) throw new Error('Could not read the full pixel region.')
      if (region.width === 1 && region.height === 1) {
        return { ...region, rgba: Array.from(bytes), hex: '#' + Buffer.from(bytes).toString('hex') }
      }
      return { ...region, format: 'rgba8', encoding: 'base64', data: Buffer.from(bytes).toString('base64') }
    }
    // `gdocs design compact`: the layers nothing shows of, removed as one step once the drawing checks unchanged to the eye
    case 'designCompact': {
      const ids = Array.isArray(params.ids) ? params.ids.map(String) : undefined
      return designCompact(file, {
        artboard: params.artboard as string | undefined, layer: params.layer as string | undefined, ids, dryRun: !!params.dryRun
      }, agent)
    }
    case 'designKit': {
      if (kindOf(file) !== 'design') throw new Error(`${path.basename(file)} isn't a design.`)
      const on = params.on !== false
      const marked = await setProjectKit(file, on, async () => {
        const op: AgentOp = { op: 'style', ids: true }
        if (isOpen(file)) {
          await askWindow('agent', { path: file, op, agent })
          await askWindow('agent', { path: file, op: { op: 'save' }, agent, requireSaved: true })
        } else await work('runOffline', [file, op, { ...asAgent(agent), summary: 'Gave styles IDs' }])
      })
      if (on && !marked) throw new Error(`Cannot read the design id from ${path.basename(file)}.`)
      const project = await work<{ path: string } | null>('projectFor', [file])
      if (project) kitChanged(project.path)
      return { marked: !!marked, ...marked }
    }
    // `gdocs doc design`: one artboard drawn for a document as Insert > Design draws it, its SVG always (the link's hash)
    // and the picture in the format asked for (PNG drawn in the hidden window).
    case 'designImage': {
      if (kindOf(file) !== 'design') throw new Error(`${path.basename(file)} isn't a design.`)
      const format = params.format === 'png' ? 'png' : 'svg'
      const deps = { run: (op: AgentOp) => readDesign(file, op), rasterize: drawDesign }
      const svg = await designImage({ format: 'svg', artboard: params.artboard as string | undefined }, deps)
      const svgText = typeof svg.data === 'string' ? svg.data : Buffer.from(svg.data).toString('utf8')
      const png = format === 'png' ? await designImage({ format: 'png', artboard: svg.artboard.id }, deps) : null
      return {
        svg: svgText,
        src: png ? `data:image/png;base64,${Buffer.from(png.data as Uint8Array).toString('base64')}` : null,
        artboard: svg.artboard, width: svg.width, height: svg.height
      }
    }
    // PNG and PDF export of a design: drawn by the op (in the open editor, unsaved changes and all, else from disk), then
    // to pixels in the hidden look window or printed to PDF, and written here. The CLI runs SVG export itself.
    case 'designExport': {
      if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`)
      if (kindOf(file) !== 'design') throw new Error(`${path.basename(file)} isn't a design.`)
      const opts: ExportOptions = {
        format: String(params.format ?? 'png') as ExportOptions['format'],
        artboard: params.artboard as string | undefined,
        scale: params.scale as string | undefined,
        width: params.width as string | undefined,
        out: params.out as string | undefined,
        fps: params.fps as string | number | undefined,
        matte: params.matte as string | undefined,
        outlines: typeof params.outlines === 'boolean' ? params.outlines : undefined
      }
      if (opts.format === 'gif' || opts.format === 'mp4') {
        return renderVideoExport(file, opts, async signal => {
          const opened = !!params.live && await openInWindow(file, { focus: params.focus !== false })
          signal.throwIfAborted()
          return videoSnapshot(file, agent, !!opened)
        }, request)
      }
      return exportDesign(file, opts, {
        run: async op => ((await rpc('op', { ...params, op })) as { result: unknown }).result,
        rasterize: drawDesign,
        pdf: designPdf
      })
    }
    // GIF or MP4 of a deck (`gdocs slides export`): what's on screen when it's open here, unsaved edits too, else the file
    case 'slidesVideo': {
      if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`)
      if (kindOf(file) !== 'slides') throw new Error(`${path.basename(file)} isn't a presentation.`)
      const format = String(params.format ?? '').toLowerCase()
      if (format !== 'gif' && format !== 'mp4') throw new Error('--format must be gif or mp4')
      const shown = isOpen(file) ? ((await askWindow('snapshot', { path: file, agent }, 30_000).catch(() => null)) as { payload: FilePayload } | null) : null
      const payload = shown?.payload ?? (await work<OpenFile>('loadFile', [file, true])).payload
      const out = typeof params.out === 'string' && params.out ? path.resolve(params.out) : path.join(path.dirname(file), `${stem(file)}.${format}`)
      const r = await slidesVideoExport(file, payload, {
        format, width: params.width as string | undefined, seconds: params.seconds as string | undefined,
        fade: params.fade as string | undefined, slides: params.slides as string | undefined
      }, out, request)
      logHistory(file, 'agent-op', agent.name, `exported as ${path.basename(r.file)}`)
      return r
    }
    // `gdocs print`: open it in front and show the print dialog. The person may take a while to pick a printer.
    case 'print': {
      if (!fs.existsSync(file)) throw new Error(`No such file: ${file}`)
      await openInWindow(file, { focus: true })
      return askWindow('print', { path: file }, 15 * 60_000)
    }
    // `gdocs convert` on a file open here: what's on screen, unsaved edits included, goes into the new file.
    case 'convert': {
      const opts = { to: params.to as string | undefined, out: params.out as string | undefined, force: !!params.force, ctx: asAgent(agent) }
      const payload = isOpen(file) ? await askWindow('payload', { path: file }) : null
      const r = (await work('convert', [file, payload, opts])) as { path?: string; error?: string }
      if (r.path) logHistory(file, 'agent-op', agent.name, `converted to ${path.basename(r.path)}`)
      return r
    }
    case 'close':
      if (!isOpen(file)) return { ok: true, wasOpen: false }
      return askWindow('close', { path: file, force: !!params.force })
    case 'op': {
      const op = params.op as AgentOp
      if (!op?.op) throw new Error('missing op')
      const edits = !isReadOp(op) && op.op !== 'save' && !op.dryRun // what goes in the work history
      // --live: open it, or bring its tab to the front, so the person can watch the edit happen.
      // (Just opened counts as open: the window's tab list can arrive a moment after the editor is ready.)
      let opened = false
      if (params.live) opened = !!(await openInWindow(file, { focus: params.focus !== false }))
      // Replacing text in a PDF needs the page drawn to match its text and background colors: only the app can.
      else if (kindOf(file) === 'pdf' && (op.op === 'replaceText' || op.op === 'replace') && !isOpen(file) && win)
        opened = !!(await openInWindow(file, { focus: false }))
      // A picture's edit is drawn flat when it's saved, which only its editor can do: it opens there, quietly.
      else if (isPicture(file) && !isReadOp(op) && !op.dryRun && !isOpen(file) && win)
        opened = !!(await openInWindow(file, { focus: false }))
      // A stream opened its editor once. Address that editor directly even while its tab list is refreshing.
      // Closing the tab must fail the batch instead of rerouting it to disk or reopening it.
      if (params.liveOnly || opened || isOpen(file)) {
        const liveOp = op.op === 'reference' && op.imagePath !== undefined && kindOf(file) === 'design'
          ? await work<AgentOp>('referenceFileOp', [op]) : op
        const result = await askWindow('agent', { path: file, op: liveOp, agent, requireSaved: !!params.liveOnly && op.op === 'save' })
        if (edits) logHistory(file, 'agent-op', agent.name, historyOp(op))
        return { result, live: true }
      }
      if (op.op === 'save') return { result: { ok: true, note: 'not open; nothing to save' }, live: false }
      // The version this edit keeps is credited to the agent.
      const offline = await work('runOffline', [file, op, { ...asAgent(agent), summary: describeOps([op], kindOf(file)) }])
      // Other agents hear about edits made on disk too (live edits are diffed by the window instead).
      if (!isReadOp(op)) bridge?.emit({ type: 'edit', by: 'agent', author: agent.name, path: file, summary: `${op.op} (on disk)` })
      if (edits) logHistory(file, 'agent-op', agent.name, historyOp(op))
      return { result: offline, live: false }
    }
    // ---------- version history (the CLI reads and writes it directly; these need the app) ----------
    case 'historyRestore': {
      // An open file is restored through its tab, which keeps unsaved edits as a version and then reloads.
      const n = Number(String(params.n ?? '').replace(/^v/i, ''))
      if (!Number.isInteger(n) || n < 1) throw new Error(`Not a version number: ${params.n}`)
      const opts = { discardCurrent: !!params.discardCurrent, authors: asAgent(agent).authors }
      if (win && isOpen(file)) return { version: await askWindow('history-restore', { path: file, n, ...opts }), live: true }
      return { version: await work('historyRestore', [file, n, opts]), live: false }
    }
    case 'historyName':
      return work('historyName', [file, params.n, String(params.name ?? ''), agent.name])
    case 'historyForget':
      await work('historyForget', [file])
      return { ok: true }
    default:
      throw new Error(`Unknown method "${method}"`)
  }
}

// ---------- subscribed agents ----------
let runner: AgentRunner | null = null
/** Listeners the window diffs edits for: agents connected with `gdocs listen`, plus every active subscription. */
function allListeners(): Listener[] {
  const live = bridge?.listeners() || []
  const virtual = subs.listSubscriptions().filter(s => !s.paused).map((s, i) => ({ id: -1 - i, agent: s.name, path: s.path, since: s.created, virtual: true }))
  return [...live, ...virtual] as Listener[]
}
function startWorkflow(file: string, id: string, options: WorkflowOptions, by: string) {
  if (!runner) throw new Error('The agent runner is starting. Try again shortly.')
  const { added, lead } = attachWorkflow(file, id, options)
  for (const member of added) logHistory(file, 'subscribed', by, `added ${member.name} for ${id}`)
  agentsChanged()
  if (!options.listening) runner.wake(added[0].id)
  return { members: added.map(s => s.name), lead: lead.name, instructions: options.listening ? lead.brief : undefined }
}

/** Removes only this workflow's subscribed agents; an external lead listening through gdocs listen is not touched. */
function stopWorkflow(file: string, id: string, by: string) {
  const team = subs.removeWorkflowSubscriptions(file, id)
  for (const member of team) {
    runner?.stop(member.id)
    logHistory(file, 'unsubscribed', by, `removed ${member.name} from ${id}`)
  }
  agentsChanged()
  return team.map(s => s.name)
}

/**
 * The runner pauses and resumes agents by itself too, and the window's listeners must follow. It reports often (every
 * queued event), so they are only sent when who is active changed.
 */
let activeAgents = ''
function agentStates(states: AgentStatus[]) {
  sendToWindow('agents-state', states)
  const active = states.filter(s => s.state !== 'paused').map(s => `${s.id}|${s.path}`).join('\n')
  if (active === activeAgents) return
  activeAgents = active
  sendToWindow('listeners', allListeners())
}

function agentsChanged() {
  win?.webContents.send('listeners', allListeners())
  runner?.publish()
}

/** Tells the window (to redraw the comment panel) and every listening agent that a thread changed, and logs it. */
function commentsChanged(file: string, event: Record<string, unknown>) {
  win?.webContents.send('comments-changed', path.resolve(file))
  bridge?.emit({ ...event, type: String(event.type), path: path.resolve(file) })
  const by = String(event.author || '')
  const thread = event.thread as comments.Thread | undefined
  if (event.type === 'comment' && thread) logHistory(file, 'comment', by, `commented: ${clip(thread.text)}`)
  else if (event.type === 'reply' && event.reply) logHistory(file, 'reply', by, `replied: ${clip((event.reply as comments.Reply).text)}`)
  else if (event.type === 'resolved' && thread) logHistory(file, 'resolved', by, `${event.resolved ? 'resolved' : 'reopened'} a comment: ${clip(thread.text)}`)
  noteActivity(file, event)
}

/**
 * The bell: an agent's comment or reply is a notification (a question when it @mentions the person); the person
 * answering or resolving a thread clears that thread's.
 */
function noteActivity(file: string, event: Record<string, unknown>) {
  const thread = event.thread as comments.Thread | undefined
  if (!thread) return
  let changed = false
  if (event.by === 'agent' && (event.type === 'comment' || event.type === 'reply')) {
    const text = event.type === 'reply' ? (event.reply as comments.Reply).text : thread.text
    const kind = mentionsName(text, userName()) ? 'ask' : event.type === 'reply' ? 'reply' : 'comment'
    addActivity({ kind, file, thread: thread.id, by: String(event.author || 'Agent'), text })
    changed = true
  } else if (event.by === 'user' && (event.type === 'reply' || event.type === 'resolved')) changed = markThreadRead(file, thread.id)
  if (changed) sendToWindow('activity')
}
const userName = personName

/** An agent asked the person something (@Name): flash the taskbar button if gauzzaDocs isn't the window in front. */
function flashIfAsked(text: string) {
  if (win && !win.isDestroyed() && !win.isFocused() && mentionsName(text, userName())) win.flashFrame(true)
}

// ---------- version history and work history (kept by the worker; see src/core/history) ----------
/** What the window saves, restores and creates is the person's. */
const person = (): WriteContext => ({ authors: [{ name: userName(), by: 'person' }] })
const asAgent = (agent: AgentInfo): WriteContext => ({ authors: [{ name: agent.name, by: 'agent' }] })
const clip = (s: string, n = 80) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 3)}...` : t
}

/**
 * A work history event. Main hears about these first; the worker, the app's one history writer, keeps them. Once
 * kept, the window hears 'history-changed' so an open version history panel shows it.
 */
function logHistory(file: string, type: HistoryEventType, by: string, summary: string, at = Date.now()) {
  const p = path.resolve(file)
  work('historyEvent', [p, { at, type, by, summary }]).then(() => sendToWindow('history-changed', p), () => {})
}

/** Tells the window something, unless it is gone (closing during quit): a late history job must not throw then. */
function sendToWindow(channel: string, ...args: unknown[]) {
  try {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...args)
  } catch {
    /* the window went away meanwhile */
  }
}

function kitChanged(project: string) {
  sendToWindow('kit-changed', { project })
}

/** A rename in the app takes the version history of the file (or of every file in the folder) with it, credited to the person. Never fails the rename. */
const carryHistory = (from: string, to: string) => void work('historyMove', [path.resolve(from), path.resolve(to), userName()]).catch(() => {})

/**
 * folders.ts reports each changed file of a folder that settled, all in one go. The window refreshes each folder once,
 * and the worker gets every changed path in one batch: it looks for outside changes in the ones it keeps history for
 * (main does no per-file work here, so a big checkout into a watched folder cannot stall the window).
 */
const changedDirs = new Map<string, [string, string]>()
const changedFiles = new Set<string>()
function folderChanged(root: string, dir: string, file: string) {
  if (!changedDirs.size && !changedFiles.size) {
    setImmediate(() => {
      // Taken and cleared first: if sending throws, later changes still get their own flush.
      const dirs = [...changedDirs.values()]
      const files = [...changedFiles]
      changedDirs.clear()
      changedFiles.clear()
      for (const [r, d] of dirs) sendToWindow('folder-changed', r, d)
      if (files.length) work('historyCheckChanged', [files]).catch(() => {})
    })
  }
  changedDirs.set(`${root}|${dir}`.toLowerCase(), [root, dir])
  changedFiles.add(file)
}

// Agents connected with `gdocs listen` come and go: `listen --once` reconnects after every comment it handles. Only
// arriving and leaving for good belong in the work history, so a departure is logged after a grace period.
const LISTEN_GRACE_MS = 2 * 60_000
let listening = new Map<string, Listener>()
const leaving = new Map<string, { timer: NodeJS.Timeout; log: () => void }>()
const listenKey = (l: Listener) => `${l.agent.toLowerCase()}|${path.resolve(l.path!).toLowerCase()}`
function listenersChanged(list: Listener[]) {
  const now = new Map(list.filter(l => l.path).map(l => [listenKey(l), l]))
  for (const [k, l] of now) {
    if (listening.has(k)) continue
    const away = leaving.get(k)
    if (away) {
      clearTimeout(away.timer) // back within the grace period: the same visit
      leaving.delete(k)
    } else logHistory(l.path!, 'connected', l.agent, 'started listening')
  }
  for (const [k, l] of listening) {
    if (now.has(k) || leaving.has(k)) continue
    const at = Date.now()
    const log = () => {
      leaving.delete(k)
      logHistory(l.path!, 'disconnected', l.agent, 'stopped listening', at)
    }
    leaving.set(k, { timer: setTimeout(log, LISTEN_GRACE_MS), log })
  }
  listening = now
  win?.webContents.send('listeners', allListeners())
}

/** "Version history paused: <reason>": the window hears it once per session, however often the worker reports it. */
let historyPaused: string | null = null
let historyPausedShown = false
function showHistoryPaused() {
  if (!historyPaused || historyPausedShown || !win || win.webContents.isLoading()) return
  historyPausedShown = true
  win.webContents.send('history-paused', historyPaused)
}
onWorkerEvent((name, data) => {
  if (name === 'kit-saved') {
    const project = (data as { project?: unknown })?.project
    if (typeof project === 'string') kitChanged(project)
    return
  }
  if (name !== 'history-paused' || historyPaused) return
  historyPaused = String((data as { reason?: unknown })?.reason || 'unknown error')
  showHistoryPaused()
})

// ---------- window ----------
function windowColors(theme = getSettings().theme) {
  const dark = theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors)
  return {
    backgroundColor: dark ? '#1b1c1f' : '#f9fbfd',
    titleBarOverlay: { color: '#00000000', symbolColor: dark ? '#e3e3e3' : '#444746', height: 40 }
  }
}

function updateWindowColors() {
  if (!win || win.isDestroyed()) return
  const colors = windowColors()
  win.setBackgroundColor(colors.backgroundColor)
  if (process.platform === 'win32' || process.platform === 'linux') win.setTitleBarOverlay(colors.titleBarOverlay)
}

function createWindow() {
  resetListening()
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'gauzzaDocs',
    titleBarStyle: 'hidden',
    ...windowColors(),
    icon: path.join(__dirname, '../../resources/icon.png'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), sandbox: false, spellcheck: true }
  })
  nativeTheme.on('updated', updateWindowColors)
  win.once('ready-to-show', () => win?.show())
  win.on('focus', () => win?.flashFrame(false))
  // A history failure reported before the window could hear it (a moment for its listeners to be set up).
  win.webContents.on('did-finish-load', () => setTimeout(showHistoryPaused, 1000))
  win.on('closed', () => {
    nativeTheme.off('updated', updateWindowColors)
    win = null
    tabs = []
    closeLookWindows()
  })
  // Links in documents open in the browser, never inside the app.
  attachContextMenu(win) // right-click menu with spelling suggestions (see contextMenu.ts)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) {
      e.preventDefault()
      if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url)
    }
  })
  // The window asks before closing when files have unsaved changes.
  win.on('close', e => {
    if (forceQuit || !tabs.some(t => t.dirty)) return
    e.preventDefault()
    win!.webContents.send('confirm-quit')
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
}
let forceQuit = false

/**
 * Loads a print page (HTML for Print or export to PDF) in a hidden window with JavaScript off, and runs `use` on it.
 * The page may load only what a data: URL page could (PRINT_POLICY), however it's loaded.
 */
async function withPrintWindow<T>(html: string, title: string, use: (w: BrowserWindow) => Promise<T>): Promise<T> {
  const w = new BrowserWindow({ show: false, title, webPreferences: { javascript: false, offscreen: true } })
  const page = withPrintPolicy(html.startsWith('<!doctype') ? html : wrapHtml(html, title))
  // Chromium won't load a URL over 2 MB (a design with a picture, a document with big images, a scanned PDF): such a
  // page is read from a file only this user can read, in a folder of its own in temp. Encoding never shortens a page,
  // so one that's too long already isn't encoded at all (a PDF page with embedded fonts and pictures can be tens of MB)
  const url = page.length > 2_000_000 ? null : 'data:text/html;charset=utf-8,' + encodeURIComponent(page)
  let dir: string | null = null
  try {
    if (url === null || url.length > 2_000_000) {
      dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gauzzadocs-print-'))
      const file = path.join(dir, 'page.html')
      await fs.promises.writeFile(file, page, { mode: 0o600, flag: 'wx' })
      await w.loadFile(file)
    } else await w.loadURL(url)
    return await use(w)
  } finally {
    w.destroy()
    if (dir) await fs.promises.rm(dir, { recursive: true, force: true })
  }
}

/** Renders HTML to PDF bytes in a hidden window (Export → PDF for documents, sheets, slides and designs). */
const htmlToPdf = (html: string, title: string): Promise<Uint8Array> =>
  withPrintWindow(html, title, w => w.webContents.printToPDF({ pageSize: 'Letter', printBackground: true, preferCSSPageSize: true })) // slides: @page sets 16:9

/**
 * File > Print: the system print dialog (printer, copies, pages, Microsoft Print to PDF) for a print page.
 * Resolves with printed: false when the person cancels the dialog.
 */
const printPage = (html: string, title: string): Promise<{ printed: boolean }> =>
  withPrintWindow(html, title, w => new Promise((resolve, reject) => {
    w.webContents.print({ silent: false, printBackground: true }, (printed, reason) => {
      if (printed || /cancel/i.test(reason)) resolve({ printed })
      else reject(new Error(reason || 'The printer did not take the job'))
    })
  }))

/** A print scale in percent, as the Print dialog sends it (10 to 200, 100 when not given). */
const clampScale = (v?: number) => Math.round(Math.max(10, Math.min(200, Number(v) || 100)))

/** What the app's Print dialog chose: the printer, and how many of which pages. */
interface PrintChoice { deviceName: string; copies: number; pageRanges: { from: number; to: number }[]; color: boolean; duplex: boolean; scale?: number; landscape?: boolean }

/**
 * The app's Print dialog's Print: the page sent straight to the chosen printer, at the size the preview was drawn at
 * (Letter, or the page's own CSS size), so the pages picked are the pages previewed.
 */
const printTo = (html: string, title: string, c: PrintChoice): Promise<{ printed: boolean }> =>
  withPrintWindow(html, title, w => new Promise((resolve, reject) => {
    w.webContents.print({
      silent: true, printBackground: true, deviceName: c.deviceName, copies: Math.max(1, Math.min(99, c.copies | 0)),
      pageRanges: c.pageRanges, color: c.color, duplexMode: c.duplex ? 'longEdge' : 'simplex', pageSize: 'Letter',
      scaleFactor: clampScale(c.scale), ...(c.landscape != null && { landscape: c.landscape })
    }, (printed, reason) => {
      if (printed) resolve({ printed })
      else reject(new Error(reason || 'The printer did not take the job'))
    })
  }))

/**
 * A design's PDF page (designPdfHtml: a named @page per artboard at its own size, embedded faces as data: fonts, which
 * the print policy's font-src allows) printed as htmlToPdf prints any page, its CSS page sizes preferred.
 */
const designPdf = (html: string): Promise<Uint8Array> => htmlToPdf(html, 'Design')

// ---------- the window's API (window.gd.call(method, ...args)) ----------
const api: Record<string, (...a: any[]) => unknown> = {
  load: async (file: string) => {
    const p = path.resolve(file)
    openingNow.add(p.toLowerCase())
    setTimeout(() => openingNow.delete(p.toLowerCase()), 30_000)
    // PDFs are not read here: the window streams the pages it shows through gdfile:.
    if (kindOf(p) === 'pdf') {
      const st = fs.statSync(p)
      addRecent(p)
      work('historyCheck', [p]).catch(() => {}) // the worker's loadFile does this for every other kind
      return { path: p, kind: 'pdf', payload: { kind: 'pdf', bytes: new Uint8Array(0), url: fileUrl(p, st.mtimeMs) }, mtime: st.mtimeMs }
    }
    const f = await work<OpenFile>('loadFile', [p])
    addRecent(f.path)
    return f
  },
  largeIndex: async (file: string) => {
    return work('largeIndex', [file], f => win?.webContents.send('large-progress', file, f))
  },
  largeLines: (file: string, from: number, count: number) => work('largeLines', [file, from, count]),
  largeFind: (file: string, q: string, opts: { from?: number; limit?: number; regex?: boolean; ignoreCase?: boolean }) => work('largeFind', [file, q, opts]),
  largeForget: (file: string) => work('largeForget', [file]),
  /** An installed font's file for a PDF font name (PDF text edits keep the PDF's own font when it's installed). */
  systemFont: (name: string) => work('systemFont', [name]),
  // ---------- designs: fonts and diagram layout come from the worker (the window can't scan fonts or run ELK) ----------
  /** The installed face closest to a design's font reference ({ family, weight, style, postscript? }), or null. */
  designFontBytes: (ref: unknown) => work('designFontBytes', [ref]),
  /** Liberation Sans Regular, what a design's text falls back to. */
  designFallbackFont: () => work('designFallbackFont'),
  /** Object > Compact: what removing the layers nothing shows of saves, and the op that removes them (the editor applies it). */
  designCompact: (file: string, req: { artboard?: string; layer?: string; ids?: string[] }) =>
    designCompact(path.resolve(file), { ...req, dryRun: false }, undefined, true),
  /** A diagram's graph laid out by ELK. */
  designLayout: (graph: unknown) => work('designLayout', [graph]),
  designKit: (file: string) => work('designKit', [file]),
  markDesignKit: async (file: string, on: boolean) => {
    const pathName = path.resolve(file)
    if (kindOf(pathName) !== 'design') throw new Error(`${path.basename(pathName)} isn't a design.`)
    const marked = await setProjectKit(pathName, on, async () => {
      if (!isOpen(pathName)) throw new Error('Open the design before marking it as the brand kit.')
      await askWindow('agent', { path: pathName, op: { op: 'save' }, agent: { name: userName() }, own: true, requireSaved: true })
    })
    if (on && !marked) throw new Error(`Cannot read the design id from ${path.basename(pathName)}.`)
    const project = await work<{ path: string } | null>('projectFor', [pathName])
    if (project) kitChanged(project.path)
  },
  /** The person's artboard templates (core/design/boardTemplates.ts). */
  boardTemplates: () => work('boardTemplates'),
  boardTemplate: (id: string) => work('boardTemplate', [id]),
  saveBoardTemplate: (file: unknown) => work('saveBoardTemplate', [file]),
  removeBoardTemplate: (id: string) => work('removeBoardTemplate', [id]),
  brushes: () => work('brushes'),
  /** Asks where to save one library brush as a .gbrush file; null when the person cancels. */
  exportBrush: async (id: string, name: string) => {
    const r = await dialog.showSaveDialog(win!, {
      title: 'Export brush',
      defaultPath: (name.replace(/[\\/:*?"<>|]/g, '').trim() || id) + '.gbrush',
      filters: [{ name: 'Brush', extensions: ['gbrush'] }]
    })
    if (r.canceled || !r.filePath) return null
    await work('exportBrush', [id, r.filePath])
    return r.filePath
  },
  saveBrush: (def: BrushDef) => work('saveBrush', [def]),
  removeBrush: (id: string) => work('removeBrush', [id]),
  importBrush: (file: string, opts?: BrushImportOptions) => work('importBrush', [file, opts]),
  /** Every installed font face ({ family, weight, style, postscript }), for a design's font picker. */
  fontFaces: () => work('fontFaces'),
  /** A design's thumbnail as a PNG data URL for its Home card, or null (none, or stale) for the kind's icon. */
  designThumbnail: (file: string) => work('designThumbnail', [file]),
  /** A thumbnail drawn when a design opened, kept in the home folder for its Home card (the file itself isn't written). */
  designThumbCache: (file: string, png: Uint8Array, opened?: { size?: number; mtime: number }) => work('designThumbCache', [file, png, opened]),
  /** A design's thumbnail (a raster-mode SVG) drawn in the hidden window, so the editor's own thread stays free. */
  designRaster: (svg: string, width: number, height: number) => {
    const side = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 4096
    if (typeof svg !== 'string' || !side(width) || !side(height)) throw new Error('A thumbnail needs an SVG and a size.')
    return rasterize(svg, width, height, askWeb, lookPreload, loadLook, undefined, true)
  },
  /** One area of a large artboard to RGBA bytes in the painter window, for the editor's bitmap tiles. */
  boardPaint: (svg: string, width: number, height: number) => {
    const side = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 4096
    if (typeof svg !== 'string' || !side(width) || !side(height)) throw new Error('A board area needs an SVG and a size.')
    return paintBoard(svg, width, height, askWeb, lookPreload, loadLook)
  },
  // ---------- a design into a document (Insert > Design): read-only ops, live when the design is open ----------
  /** A design's artboards, [{ id, name, width, height }]. */
  designArtboards: async (file: string) => ((await readDesign(file, { op: 'read' })) as { artboards: unknown[] }).artboards,
  /** The artboard another design links to, alone with what it draws with (null when it's gone), unsaved changes included. */
  linkedBoard: async (file: string, artboard: string) => {
    const now = await videoSnapshot(file)
    const board = now.design.artboards.find(b => b.id === artboard)
    return { file: board ? boardAlone(now, board) : null }
  },
  /** A linked copy's change, saved back to the artboard it came from: in its tab when it's open, else in the file. */
  linkedReceive: (file: string, op: AgentOp) => {
    if (op?.op !== 'link' || op.action !== 'receive') throw new Error('Not a linked artboard change.')
    if (win && isOpen(file)) return askWindow('link', { path: file, op })
    return work('runOffline', [file, op, { ...person(), summary: `Updated from ${clip(String(op.from ?? 'a linked copy'))}` }])
  },
  /** One artboard drawn for a document, as an export draws it, written nowhere (designImage in core/design/export.ts). */
  designImage: (file: string, artboard: string | undefined, format: 'svg' | 'png') =>
    designImage({ format, artboard }, { run: op => readDesign(file, op), rasterize: drawDesign }),
  /** File > Export for a design. Null when the person cancels. */
  designDownload: async (file: string, format: ExportOptions['format']) => {
    if (format === 'gif' || format === 'mp4') {
      const snapshot = await videoSnapshot(file)
      const deps = { run: async (op: AgentOp) => (await applyDesignOp(snapshot, op)).result }
      const targets = await exportTargets(file, { format }, deps)
      const destination = await designDownloadDestination(file, format, targets, async folder =>
        targets.map(target => path.join(folder, path.basename(target))))
      if (!destination) return null
      const r = await renderVideoExport(file, { format, ...destination }, async () => snapshot)
      return { files: r.files, downgrades: r.downgrades, leftOut: r.leftOut.length }
    }
    const deps = { run: (op: AgentOp) => readDesign(file, op), rasterize: drawDesign, pdf: designPdf }
    const targets = await exportTargets(file, { format }, deps)
    const destination = await designDownloadDestination(file, format, targets, folder => exportTargets(file, { format, out: folder }, deps))
    if (!destination) return null
    const r = await exportDesign(file, { format, ...destination }, deps)
    return { files: r.files, downgrades: r.downgrades, leftOut: r.leftOut.length }
  },
  /** File > Export > GIF or MP4 for slides: what's on screen, at the export's defaults. Null when the person cancels. */
  slidesVideoDownload: async (file: string, payload: FilePayload, format: 'gif' | 'mp4') => {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(path.dirname(file), `${stem(file)}.${format}`),
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (r.canceled || !r.filePath) return null
    return slidesVideoExport(file, payload, { format }, path.resolve(r.filePath))
  },
  /** ctx: who changed it since the last save ({ authors, summary }); the person when the window does not say. */
  save: async (file: string, payload: FilePayload, ctx?: WriteContext) => work<number>('saveFile', [file, await withPicture(file, payload), ctx ?? person()]),
  /** preset: a new design's size (a PRESETS name or <w>x<h>). */
  newFile: async (kind: Kind, ext?: string, dir?: string, preset?: string) => {
    const file = await newFilePath(kind, ext, undefined, dir, person(), preset)
    blankNew.remember(file)
    return file
  },
  /** A tab closed: a file made with New this run that still holds only what it was made with goes to the trash. */
  dropIfBlank: async (file: string) => {
    if (!blankNew.takeUntouched(file)) return false
    // comments and instructions live beside the file, not in it: someone who left either meant to keep it
    if (comments.list(file, { all: true }).length || instructionsFor(file).file) return false
    await shell.trashItem(file)
    removeRecent(file)
    return true
  },
  /** The person's name: comments and versions credit it, and agents @mention it to ask them something. */
  userName: () => userName(),
  // ---------- version history (worker jobs; see historyJobs.ts) ----------
  historyList: (file: string) => work('historyList', [file]),
  historyLog: (file: string) => work('historyLog', [file]),
  historyDiff: (file: string, a: number, b?: number) => work('historyDiff', [file, a, b]),
  /** opts: { unsavedPayload?, unsavedAuthors?, discardCurrent?, authors? }; authors (who asks) default to the person; unsavedAuthors (who made the unsaved edits) to authors. */
  historyRestore: (
    file: string,
    n: number,
    opts: { unsavedPayload?: FilePayload; unsavedAuthors?: WriteContext['authors']; discardCurrent?: boolean; authors?: WriteContext['authors'] } = {}
  ) =>
    work('historyRestore', [file, n, { ...opts, authors: opts.authors?.length ? opts.authors : person().authors }]),
  historyName: (file: string, n: number, name: string) => work('historyName', [file, n, name, userName()]),
  historyForget: (file: string) => work('historyForget', [file]),
  historyMove: (from: string, to: string) => work('historyMove', [from, to, userName()]),
  historyCheck: (file: string) => work('historyCheck', [file]),
  historyEvent: (file: string, event: { type: HistoryEventType; by: string; summary: string; at?: number }) => work('historyEvent', [file, event]),
  historyCleanup: () => work('historyCleanup'),
  /** { bytes, capBytes, overCapBytes?, paused?, dir } (paused: the reason history stopped recording this session; dir: where it is kept). */
  historyStats: async () => ({
    ...(await work<Record<string, unknown>>('historyStats')),
    ...(historyPaused ? { paused: historyPaused } : {}),
    dir: path.join(HOME, 'history')
  }),
  historyFlush: () => work('historyFlush'),
  /** Writes version n to a new file in the docs folder and returns its path (Open as a copy). */
  historyOpenCopy: (file: string, n: number) => work<string>('historyOpenCopy', [file, n]),
  // ---------- projects: folders on the home screen and in the explorer (listing and search run on the worker) ----------
  projectsList: () => work('projectsList'),
  projectsAdd: (dir: string, name?: string) => work('projectsAdd', [dir, name]),
  projectsRemove: (dir: string) => work('projectsRemove', [dir]),
  projectsRename: (dir: string, name: string) => work('projectsRename', [dir, name]),
  projectsTouch: (dir: string) => work('projectsTouch', [dir]),
  projectFor: (file: string) => work('projectFor', [file]),
  listFolder: (dir: string) => work('listFolder', [dir]),
  searchFolder: (root: string, q: string) => work('searchFolder', [root, q, { limit: 300 }]),
  pickFfmpeg: async (current?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose ffmpeg',
      defaultPath: current || undefined,
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Application', extensions: ['exe'] }] : undefined
    })
    return r.canceled ? null : r.filePaths[0] ?? null
  },
  pickFolder: async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  },
  isFolder: (p: string) => fs.promises.stat(p).then(s => s.isDirectory(), () => false),
  /** Folder browser rename: the full name (with extension) of a file or folder. Keeps recent files, comments and instructions with it. */
  renameEntry: async (p: string, name: string) => {
    const clean = name.replace(/[\\/:*?"<>|]/g, '').trim()
    if (!clean) throw new Error('Name cannot be empty')
    const to = path.join(path.dirname(p), clean)
    if (samePath(to, p)) return p
    if (fs.existsSync(to)) throw new Error(`${clean} already exists`)
    await fs.promises.rename(p, to)
    renameRecent(p, to)
    renameInstructions(p, to)
    comments.renameComments(p, to)
    carryHistory(p, to)
    return to
  },
  /** To the Recycle Bin (or the OS trash), never a hard delete. */
  trash: (p: string) => shell.trashItem(p),
  /** Files gauzzaDocs does not edit (images, zips, ...) open in their usual app. */
  openWithSystem: (p: string) => shell.openPath(p),
  /** The window says which project folders it is showing; only those are watched. */
  watchFolders: (roots: string[]) => watchFolders(roots, folderChanged),
  /** The files open documents link to (the sheets behind their charts); 'linked-changed' says when one changes. */
  watchLinked: (files: string[]) => watchLinked(Array.isArray(files) ? files : [], file => sendToWindow('linked-changed', file)),
  openDialog: async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'], filters: OPEN_FILTERS })
    return r.canceled ? [] : r.filePaths
  },
  saveAsDialog: async (file: string) => {
    const ext = extOf(file)
    const kind = kindOf(file)
    const choices: Record<Kind, string[]> = { doc: ['html', 'md', 'docx'], sheet: ['xlsx', 'csv', 'tsv'], pdf: ['pdf'], text: [ext || 'txt'], slides: ['pptx'], design: isPicture(file) ? ['png', 'jpg', 'gdesign'] : ['gdesign'] }
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: file,
      filters: [...new Set([ext, ...choices[kind]])].filter(Boolean).map(e => ({ name: e.toUpperCase(), extensions: [e] }))
    })
    return r.canceled ? null : r.filePath
  },
  /** File > Convert to…: what's on screen, written next to the file as another format of its kind (core/convert.ts). */
  convertFile: (file: string, payload: FilePayload | null, to: string) => work('convert', [file, payload, { to, ctx: person() }]),
  /** Export to another format without changing which file is open. */
  exportFile: async (file: string, payload: FilePayload, format: string, html?: string) => {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(path.dirname(file), `${stem(file)}.${format}`),
      filters: [{ name: format.toUpperCase(), extensions: [format] }]
    })
    if (r.canceled || !r.filePath) return null
    // Charts linked to a sheet go out as the pictures they show now: an exported file isn't linked.
    if (payload.kind === 'doc') payload = { kind: 'doc', html: bakeLinks(payload.html) }
    if (html) html = bakeLinks(html)
    // A save like any other: exporting over an existing file keeps a version of it, credited to the person.
    if (format === 'pdf' && payload.kind !== 'pdf') await work('saveFile', [r.filePath, { kind: 'pdf', bytes: await htmlToPdf(html || '', stem(file)) }, person()])
    else await work('saveFile', [r.filePath, await withPicture(r.filePath, payload), person()])
    return r.filePath
  },
  /**
   * A PDF's pages as PNG pictures (File > Export > PNG): one picture is saved under the chosen name; several are
   * numbered after it ("Report - page 1.png", ...), and the person is asked before any of those replace a file.
   */
  exportImages: async (file: string, images: Uint8Array[]) => {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(path.dirname(file), `${stem(file)}.png`),
      filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    if (r.canceled || !r.filePath) return null
    const base = r.filePath.replace(/\.png$/i, '')
    const outs = images.length === 1 ? [`${base}.png`] : images.map((_, i) => `${base} - page ${i + 1}.png`)
    const there = images.length > 1 ? outs.filter(o => fs.existsSync(o)) : [] // one name: the save dialog already asked
    if (there.length) {
      const answer = await dialog.showMessageBox(win!, {
        type: 'question', buttons: ['Replace', 'Cancel'], defaultId: 0, cancelId: 1,
        message: there.length === 1 ? `${path.basename(there[0])} is already there.` : `${there.length} of these pictures are already there.`,
        detail: 'Replace them?'
      })
      if (answer.response !== 0) return null
    }
    for (let i = 0; i < images.length; i++) await fs.promises.writeFile(outs[i], images[i])
    return outs[0]
  },
  print: (html: string, title: string) => printPage(html, title),
  // landscape given: the person picked a layout, which wins over the page's own CSS size; left out, that size is kept
  printPreview: (html: string, title: string, scale?: number, landscape?: boolean) =>
    withPrintWindow(html, title, w => w.webContents.printToPDF({
      pageSize: 'Letter', printBackground: true, preferCSSPageSize: landscape == null, landscape: !!landscape, scale: clampScale(scale) / 100
    })),
  printers: () => listPrinters(win!.webContents),
  activity: () => listActivity(),
  activityRead: (ids?: string[]) => void (markActivityRead(ids) && sendToWindow('activity')),
  activityClear: () => (clearActivity(), sendToWindow('activity')),
  /** The person's own history in the bell: what they printed or exported. */
  logActivity: (kind: ActivityKind, file: string, text: string) => {
    if (kind !== 'printed' && kind !== 'exported') throw new Error('Only printing and exporting are logged from the window')
    addActivity({ kind, file, by: '', text: String(text) })
    sendToWindow('activity')
  },
  /**
   * The taskbar badge: how many things wait on the person. Windows shows the overlay picture the window drew (a red
   * circle with the number); macOS and Linux draw their own from the count.
   */
  setBadge: (count: number, overlay: string | null) => {
    const n = Math.max(0, Math.floor(Number(count) || 0))
    if (process.platform === 'win32') {
      if (!win || win.isDestroyed()) return
      if (n && overlay?.startsWith('data:image/png;base64,')) win.setOverlayIcon(nativeImage.createFromDataURL(overlay), n === 1 ? '1 thing needs you' : `${n} things need you`)
      else win.setOverlayIcon(null, '')
    } else app.setBadgeCount(n)
  },
  printerProblem: (name: string) => printerProblem(win!.webContents, name),
  printTo: (html: string, title: string, choice: PrintChoice) => printTo(html, title, choice),
  rename: (file: string, newStem: string) => {
    const clean = newStem.replace(/[\\/:*?"<>|]/g, '').trim()
    if (!clean) throw new Error('Name cannot be empty')
    const to = path.join(path.dirname(file), `${clean}${path.extname(file)}`)
    if (samePath(to, file)) return file
    if (fs.existsSync(to)) throw new Error(`${path.basename(to)} already exists`)
    fs.renameSync(file, to)
    renameRecent(file, to)
    renameInstructions(file, to)
    subs.renameSubscriptions(file, to)
    comments.renameComments(file, to)
    carryHistory(file, to)
    return to
  },
  instructions: (file?: string) => instructionsFor(file),
  /**
   * file null = the global instructions. Per-file ones in HTML/Markdown are written into the file itself: a save, so
   * the worker does it and keeps a version credited to the person. Resolves with the file's mtime, so the open tab
   * does not take this for someone else's edit.
   */
  setInstructions: async (file: string | null, text: string) => {
    if (!file) return setGlobal(text), 0
    if (inFile(file)) return work<number>('setDocInstructions', [file, text, person()])
    await setDocInstructions(file, text)
    return fs.statSync(file).mtimeMs
  },
  recent: () => getRecent(),
  removeRecent: (file: string) => removeRecent(file),
  listDir: (dir: string) =>
    fs.readdirSync(dir, { withFileTypes: true })
      .filter(d => !d.name.startsWith('.'))
      .map(d => {
        const p = path.join(dir, d.name)
        let mtime = 0
        try { mtime = fs.statSync(p).mtimeMs } catch { /* vanished */ }
        return { name: d.name, path: p, dir: d.isDirectory(), mtime }
      }),
  stat: (file: string) => {
    try {
      const s = fs.statSync(file)
      return { size: s.size, mtime: s.mtimeMs, created: s.birthtimeMs }
    } catch {
      return null
    }
  },
  mtime: (file: string) => {
    try { return fs.statSync(file).mtimeMs } catch { return 0 }
  },
  settings: () => getSettings(),
  setSettings: (patch: Record<string, unknown>) => {
    const next = setSettings(patch)
    if ('theme' in patch) updateWindowColors()
    if ('spellcheck' in patch) setupSpelling(next.spellcheck !== false) // View > Check spelling
    return next
  },
  reveal: (file: string) => shell.showItemInFolder(file),
  openExternal: (url: string) => (/^https?:/i.test(url) ? shell.openExternal(url) : undefined),
  agentsDetect: () => work('agentsDetect'),
  agentsInstall: (ids: string[]) => work('agentsInstall', [ids, app.getVersion()]),
  agentsRemove: (ids: string[]) => work('agentsRemove', [ids]),
  /** First run: the welcome screen shows until it has been closed once. */
  welcomed: () => fs.existsSync(path.join(HOME, 'welcomed')),
  setWelcomed: () => {
    fs.mkdirSync(HOME, { recursive: true })
    fs.writeFileSync(path.join(HOME, 'welcomed'), app.getVersion())
  },
  pluginsInstalled: () => work('pluginsInstalled'),
  pluginsLibrary: () => work('pluginsLibrary', [BUNDLED_PLUGINS]),
  pluginsInstall: (id: string) => work('pluginsInstall', [id, BUNDLED_PLUGINS]),
  pluginsUpdateAll: () => work('pluginsUpdateAll', [BUNDLED_PLUGINS]),
  pluginsRemove: (id: string) => work('pluginsRemove', [id]),
  brushPacksLibrary: () => work('brushPacksLibrary', [BUNDLED_PLUGINS]),
  brushPacksInstall: (id: string) => work('brushPacksInstall', [id, BUNDLED_PLUGINS]),
  brushPacksRemove: (id: string) => work('brushPacksRemove', [id]),
  /** The packs' preview pictures by id as data: URLs, downloaded and checked here (never a remote address); a pack with none is left out. */
  brushPacksPreviews: (ids: string[]) => work<Record<string, string>>('brushPacksPreviews', [ids, BUNDLED_PLUGINS]),
  brushPacksInstalled: () => work('brushPacksInstalled'),
  /** Asks for a folder holding a pack someone shared and installs it; null when the person cancels. */
  brushPacksInstallFolder: async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a brush pack folder', properties: ['openDirectory'] })
    return r.canceled || !r.filePaths[0] ? null : work('brushPacksInstallFolder', [r.filePaths[0]])
  },
  pluginsSetEnabled: (id: string, on: boolean) => work('pluginsSetEnabled', [id, on]),
  // Comments made in the window are the person's.
  commentsList: (file: string, all?: boolean) => comments.list(file, { all }),
  commentAdd: (file: string, c: Omit<Parameters<typeof comments.add>[1], 'author' | 'by'>) => {
    const t = comments.add(file, { ...c, author: userName(), by: 'user' })
    commentsChanged(file, { type: 'comment', by: 'user', author: t.author, thread: t })
    return t
  },
  commentReply: (file: string, id: string, text: string, images?: Parameters<typeof comments.reply>[2]['images']) => {
    const r = comments.reply(file, id, { text, images, author: userName(), by: 'user' })
    commentsChanged(file, { type: 'reply', by: 'user', author: r.reply.author, thread: r.thread, reply: r.reply })
    return r
  },
  commentImage: (file: string, id: string) => comments.readImage(file, id),
  commentResolve: (file: string, id: string, resolved: boolean) => {
    const t = comments.resolve(file, id, resolved)
    commentsChanged(file, { type: 'resolved', by: 'user', author: userName(), thread: t, resolved })
    return t
  },
  commentRequote: (file: string, id: string, q: Parameters<typeof comments.requote>[2]) => {
    const t = comments.requote(file, id, q)
    // Redraws the window only: it asks nothing of an agent, so it wakes none. They read the new quote with the thread.
    win?.webContents.send('comments-changed', path.resolve(file))
    return t
  },
  commentDelete: (file: string, id: string) => {
    comments.remove(file, id)
    commentsChanged(file, { type: 'deleted', by: 'user', id })
  },
  listenerDisconnect: (id: number) => bridge?.disconnect(id) ?? false,
  listenersBlocked: () => bridge?.blocked() || [],
  listenerUnblock: (agent: string, p?: string) => bridge?.unblock(agent, p),
  listeners: () => allListeners(),
  // Agents subscribed to documents (Add agent, the participant strip).
  agentsOn: (file: string) => runner?.states(file) || [],
  workflowStart: (file: string, id: string, options: WorkflowOptions) => startWorkflow(file, id, options, userName()),
  workflowStop: (file: string, id: string) => stopWorkflow(file, id, userName()),
  agentSubscribe: (file: string, s: { agent: subs.AgentKind; name?: string; role?: subs.Role; brief?: string; start?: boolean }) => {
    const sub = subs.subscribe(file, s)
    if (s.start) runner?.wake(sub.id)
    agentsChanged()
    logHistory(sub.path, 'subscribed', userName(), `added ${sub.name} as ${sub.role}`)
    return sub
  },
  agentUpdate: (id: string, patch: { brief?: string; role?: subs.Role; paused?: boolean }) => {
    const sub = subs.updateSubscription(id, patch)
    if (patch.paused) runner?.stop(id)
    agentsChanged()
    return sub
  },
  agentRemove: (id: string) => {
    const sub = subs.listSubscriptions().find(x => x.id === id)
    runner?.stop(id)
    subs.unsubscribe(id)
    agentsChanged()
    if (sub) logHistory(sub.path, 'unsubscribed', userName(), `removed ${sub.name}`)
  },
  agentWake: (id: string, note?: string) => {
    const s = subs.listSubscriptions().find(x => x.id === id)
    if (s?.paused) subs.updateSubscription(id, { paused: false })
    runner?.wake(id, note)
    agentsChanged()
  },
  agentLog: (id: string) => runner?.lastLog(id) || '',
  cliInfo: () => ({ port: bridge?.port, cli: path.join(app.getAppPath(), 'dist', 'cli.mjs'), home: os.homedir() }),
  updateState: () => updateState(),
  retryUpdate: () => retryUpdate(),
  installUpdate: () => {
    forceQuit = true
    installUpdate()
  },
  /** Windows only lets the person pick default apps; this opens that page (or the OS equivalent). */
  defaultsStatus: () => defaultsStatus(),
  openDefaultApps: () => {
    if (process.platform === 'win32') {
      // Straight to gauzzaDocs' own page (every file type, one click each). Make sure the registration is in place first.
      return (app.isPackaged ? registerWithWindows(process.execPath).catch(() => {}) : Promise.resolve()).then(closeSettings).then(() => shell.openExternal(defaultsPageUrl()))
    }
    if (process.platform === 'darwin') return dialog.showMessageBox(win!, { message: 'In Finder, select a file, press Cmd+I, pick gauzzaDocs under "Open with" and click Change All.' })
    return dialog.showMessageBox(win!, { message: 'Right-click a file in your file manager, choose Open With, pick gauzzaDocs and set it as the default.' })
  },
  openUrl: (url: string) => (/^https:\/\//i.test(url) ? shell.openExternal(url) : undefined),
  quit: () => {
    forceQuit = true
    app.quit()
  }
}

ipcMain.handle('api', async (_e, method: string, args: unknown[]) => {
  const fn = api[method]
  if (!fn) throw new Error(`Unknown api method ${method}`)
  return fn(...args)
})
ipcMain.on('tabs', (_e, list: TabInfo[]) => {
  if (win && _e.sender === win.webContents) markListening()
  const before = new Set(tabs.map(t => t.path))
  tabs = list
  for (const t of list) if (!before.has(t.path)) bridge?.emit({ type: 'opened', path: t.path })
  for (const p of before) if (!list.some(t => t.path === p)) bridge?.emit({ type: 'closed', path: p })
})
ipcMain.on('changed', (_e, file: string, info: Record<string, unknown>) => bridge?.emit({ type: 'changed', path: file, ...info }))

// ---------- CLI launcher (installed copies only), like quickMail ----------
/**
 * Installed copies put the CLI on PATH: `gauzzadocs` always, and the short `gdocs` too unless another program already
 * owns that name (a launcher we did not write is left alone; the long name still works). Rewritten on start so they
 * follow app updates. Windows: the per-user WindowsApps folder, already on PATH. macOS/Linux: ~/.local/bin.
 */
function installCli() {
  if (!app.isPackaged || /[\\/]release[\\/]/i.test(process.execPath)) return
  const cli = path.join(app.getAppPath(), 'dist', 'cli.mjs')
  const ours = (text: string) => text.includes('ELECTRON_RUN_AS_NODE') && /gauzzadocs/i.test(text)
  const put = (file: string, body: string, always: boolean, mode?: number) => {
    try {
      const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
      if (cur === body) return
      if (cur !== null && !always && !ours(cur)) return // someone else's gdocs: keep it
      fs.writeFileSync(file, body, mode ? { mode } : undefined)
    } catch { /* no launcher; the app still works */ }
  }
  if (process.platform === 'win32') {
    if (!process.env.LOCALAPPDATA) return
    const dir = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps')
    const body = `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${cli}" %*\r\n`
    put(path.join(dir, 'gauzzadocs.cmd'), body, true)
    put(path.join(dir, 'gdocs.cmd'), body, false)
    // Git Bash (the shell Claude Code uses on Windows) can't run a .cmd by its bare name; npm writes these too.
    const fwd = (p: string) => p.replace(/\\/g, '/')
    const sh = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${fwd(process.execPath)}" "${fwd(cli)}" "$@"\n`
    put(path.join(dir, 'gauzzadocs'), sh, true)
    put(path.join(dir, 'gdocs'), sh, false)
  } else if (!process.env.APPIMAGE) {
    const bin = path.join(os.homedir(), '.local', 'bin')
    const sh = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${cli}" "$@"\n`
    try { fs.mkdirSync(bin, { recursive: true }) } catch { return }
    put(path.join(bin, 'gauzzadocs'), sh, true, 0o755)
    put(path.join(bin, 'gdocs'), sh, false, 0o755)
  }
}

// ---------- startup ----------
const filesFromArgv = (argv: string[]) => argv.slice(app.isPackaged ? 1 : 2).filter(a => !a.startsWith('-') && fs.existsSync(a) && fs.statSync(a).isFile())

// A home of its own (GAUZZADOCS_HOME: tests, a second copy beside the installed one) runs as a separate app, with its
// own profile and single-instance lock, so it never hands its files to the copy the person has open.
if (process.env.GAUZZADOCS_HOME) app.setPath('userData', path.join(process.env.GAUZZADOCS_HOME, 'profile'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  // macOS hands double-clicked files over as events (possibly before the window exists).
  const pendingOpen: string[] = []
  app.on('open-file', (e, file) => {
    e.preventDefault()
    if (win && app.isReady()) openInWindow(file).catch(() => {})
    else pendingOpen.push(file)
  })
  app.on('second-instance', (_e, argv) => {
    if (!win) createWindow()
    else {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
    for (const f of filesFromArgv(argv)) openInWindow(f).catch(() => {})
  })

  app.whenReady().then(async () => {
    // Byte-range file reads for the window, limited to files it has open.
    protocol.handle('gdfile', async req => {
      const u = new URL(req.url)
      const file = decodeURIComponent(u.pathname.slice(1))
      if (!isShown(file) || !fs.existsSync(file)) return new Response('', { status: 403 })
      const size = fs.statSync(file).size
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') || '')
      const headers = { 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'content-type': 'application/octet-stream' }
      if (!range) return new Response(fs.readFileSync(file), { status: 200, headers: { ...headers, 'content-length': String(size) } })
      const start = Number(range[1])
      const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1)
      if (start >= size || end < start) return new Response('', { status: 416, headers: { 'content-range': `bytes */${size}` } })
      const buf = Buffer.allocUnsafe(end - start + 1)
      const fd = fs.openSync(file, 'r')
      try { fs.readSync(fd, buf, 0, buf.length, start) } finally { fs.closeSync(fd) }
      return new Response(buf, { status: 206, headers: { ...headers, 'content-length': String(buf.length), 'content-range': `bytes ${start}-${end}/${size}` } })
    })
    protocol.handle('gdplugin', req => {
      const u = new URL(req.url)
      const file = path.join(PLUGINS_DIR, u.hostname, decodeURIComponent(u.pathname))
      if (!file.startsWith(path.join(PLUGINS_DIR, u.hostname) + path.sep)) return new Response('', { status: 403 })
      return net.fetch(`file://${file.replace(/\\/g, '/')}`).then(r =>
        new Response(r.body, {
          status: r.status,
          headers: {
            'content-type': file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript',
            'access-control-allow-origin': '*'
          }
        })
      )
    })
    fs.mkdirSync(getSettings().docsDir, { recursive: true })
    warmUp()
    // Version history retention and size cap: at start (once the first file has had time to open) and once a day.
    const cleanHistory = () => void work('historyCleanup').catch(() => {})
    setTimeout(cleanHistory, 30_000)
    setInterval(cleanHistory, 24 * 60 * 60_000)
    if (app.isPackaged) registerWithWindows(process.execPath).catch(() => {}) // Open with + the Default apps page
    if (app.isPackaged) work('agentsRefresh', [app.getVersion()]).catch(() => {}) // keep installed skills current
    setupSpelling(getSettings().spellcheck !== false)
    // Agents subscribed to documents run through their own CLIs; they use launchers that point at this app's CLI.
    const binDir = path.join(HOME, 'bin')
    try {
      writeLaunchers(binDir, process.execPath, path.join(app.getAppPath(), 'dist', 'cli.mjs'))
    } catch { /* agents fall back to the gdocs on PATH */ }
    runner = new AgentRunner({
      binDir,
      notify: agentStates,
      // Every turn a subscribed agent takes (asked for by the person, by `gdocs wake`, or by something on the doc).
      onRunStart: sub => logHistory(sub.path, 'woken', sub.name, 'woke up and took a turn')
    })
    bridge = await startBridge(rpc, listenersChanged, ev => runner?.onEvent(ev as subs.DocEvent))
    installCli()
    createWindow()
    watchForUpdates(() => win)
    const initial = [...filesFromArgv(process.argv), ...pendingOpen.splice(0)]
    if (initial.length) win!.webContents.once('did-finish-load', () => setTimeout(() => initial.forEach(f => openInWindow(f).catch(() => {})), 300))
  })
  // Queued history writes get up to 5 seconds to finish before the worker stops (a slow disk must not hold up quitting).
  let historyFlushed = false
  let flushing = false
  app.on('before-quit', e => {
    forceQuit = true
    if (!historyFlushed) {
      e.preventDefault()
      if (flushing) return
      flushing = true
      for (const away of [...leaving.values()]) {
        clearTimeout(away.timer)
        away.log() // agents that left during the grace period
      }
      Promise.race([work('historyFlush'), new Promise(r => setTimeout(r, 5_000))])
        .catch(() => {})
        .finally(() => {
          historyFlushed = true
          app.quit()
        })
      return
    }
    closeLookWindows()
    runner?.shutdown()
    stopWorker()
    stopWatching()
    stopWatchingLinked()
    bridge?.close()
  })
  app.on('window-all-closed', () => app.quit())
}
