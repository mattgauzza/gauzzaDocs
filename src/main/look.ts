import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BrowserWindow, type WebContents } from 'electron'
import { docId } from '../shared/docId'
import type { Kind } from '../shared/kinds'
import { planLook, type LookShot } from '../shared/look'
import type { FilePayload } from '../shared/types'
import { NO_MP4, VIDEO_EXPORT_TIMEOUT_MS, type NoH264 } from '../shared/design/videoExport'
import type { DesignFile } from '../shared/design/types'
import { SLIDE_W } from '../shared/slides/model'
import type { SlideVideoPlan } from '../shared/slides/video'
import type { FrameStream } from '../core/design/ffmpeg'
import type { VideoOptions, VideoResult } from '../core/design/export'

/**
 * `gdocs look`: lets an agent see a file the way the app shows it. A hidden offscreen window runs the same editors
 * (renderer #look, see renderer/src/look/Look.tsx), gets the content, and is captured one slide, design artboard or
 * screen at a time into PNGs the agent opens with its image tool. PNG export draws designs in the same window. The
 * window is reused for a minute and a half, then closed.
 */
export type Ask = (wc: WebContents, channel: string, payload: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>

export interface LookRequest {
  path: string
  kind: Kind
  payload: FilePayload
  from?: number
  count?: number
  width?: number
  height?: number
  theme?: string
  out?: string
  at?: string
  frames?: number
}
export interface LookImage { n: number; file: string; width: number; height: number; seconds?: number }
export interface LookResult { path: string; unit: 'slide' | 'screen' | 'artboard'; total: number; images: LookImage[]; notes: string[] }

interface Rect { x: number; y: number; width: number; height: number }

export const LOOK_MAX = 30
const LOOK_DEADLINE_MS = 90_000
/** The long side a design's artboard is shown at, at most (a smaller one is shown at its own size). */
const ARTBOARD_SIDE = 1600
const IDLE_MS = 90_000
const DIR = path.join(os.tmpdir(), 'gauzzadocs-look')

let w: BrowserWindow | null = null
let idle: NodeJS.Timeout | undefined
let queue: Promise<unknown> = Promise.resolve()

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)))
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const timeoutError = () => new Error('Looking took too long. Try again with fewer images.')

function remaining(deadline: number, max = Infinity): number {
  const time = deadline - Date.now()
  if (time <= 0) throw timeoutError()
  return Math.min(max, time)
}

function untilDeadline<T>(work: Promise<T>, deadline: number, error = timeoutError): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expiry = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(error()), Math.max(0, deadline - Date.now()))))
  return Promise.race([work, expiry]).finally(() => clearTimeout(timer))
}

/** One look at a time: they share the window. */
export function look(req: LookRequest, ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>): Promise<LookResult> {
  const deadline = Date.now() + LOOK_DEADLINE_MS
  const run = queue.then(async () => {
    remaining(deadline)
    try {
      return await untilDeadline(shoot(req, ask, preload, load, deadline), deadline)
    } catch (e) {
      if (Date.now() >= deadline) closeLook()
      throw e
    }
  })
  queue = run.catch(() => undefined)
  return untilDeadline(run, deadline)
}

/** The look window goes (idle, a look past its time, a video stopped). The board painter keeps its own time (closePainter). */
export function closeLook() {
  clearTimeout(idle)
  if (w && !w.isDestroyed()) w.destroy()
  w = null
}

/** Both hidden windows go: the app's window closed, or the app quits. */
export function closeLookWindows() {
  closeLook()
  closePainter()
}

/** The hidden window, made (or resized) to `size`; with no size, as it is (made at the default look size). */
async function windowFor(size: { width: number; height: number } | null, preload: string, load: (w: BrowserWindow) => Promise<void>) {
  clearTimeout(idle)
  if (w && !w.isDestroyed()) {
    if (size) w.setContentSize(size.width, size.height)
    return w
  }
  const win = new BrowserWindow({
    show: false,
    width: size?.width ?? 1200,
    height: size?.height ?? 1400,
    useContentSize: true,
    webPreferences: { preload, sandbox: false, offscreen: true, spellcheck: false, backgroundThrottling: false }
  })
  w = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.on('closed', () => { if (w === win) w = null })
  await load(win)
  // Wait for the page to start listening (React mounts after load).
  for (let i = 0; i < 100 && !win.isDestroyed(); i++) {
    if (await win.webContents.executeJavaScript('!!document.querySelector(".look-host")').catch(() => false)) break
    await sleep(100)
  }
  await sleep(50)
  return win
}

async function shoot(req: LookRequest, ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>, deadline: number): Promise<LookResult> {
  const slides = req.kind === 'slides'
  // Slides are 13.333 x 7.5 in, which is 1280 x 720 at 96 dpi. A design shows each artboard at its own size up to
  // ARTBOARD_SIDE on its long side, so the window holds the largest. Other files get a tall, page-like window.
  const design = req.kind === 'design'
  const width = design ? ARTBOARD_SIDE : clamp(req.width ?? (slides ? 1280 : 1200), 480, 2400)
  const height = design ? ARTBOARD_SIDE : clamp(req.height ?? (slides ? 720 : 1400), 360, 3000)
  const win = await windowFor({ width, height }, preload, load)
  const wc = win.webContents
  try {
    const count = clamp(req.count ?? 3, 1, LOOK_MAX)
    const designFrom = req.payload.kind === 'design'
      ? clamp(req.from ?? 1, 1, Math.max(1, req.payload.file.design.artboards.length))
      : undefined
    const prep = (await ask(
      wc, 'look-prepare', {
        path: req.path, kind: req.kind, payload: req.payload, theme: req.theme, side: ARTBOARD_SIDE,
        from: designFrom, count, limit: LOOK_MAX, at: req.at, frames: req.frames
      }, remaining(deadline, 45_000)
    )) as { unit: LookResult['unit']; total: number; notes?: string[]; shots?: LookShot[] }
    const total = Math.max(1, prep.total)
    const from = designFrom ?? clamp(req.from ?? 1, 1, total)
    const dir = req.out ? path.resolve(req.out) : DIR
    fs.mkdirSync(dir, { recursive: true })
    const tag = docId(req.path).slice(4)
    // Old shots of this file would be confusing next to new ones (only in our own folder; --out is the agent's).
    if (!req.out) for (const f of fs.readdirSync(dir)) if (f.startsWith(`${tag}-`)) fs.rmSync(path.join(dir, f), { force: true })

    const images: LookImage[] = []
    const shots = prep.shots ?? planLook(from - 1, Math.min(count, total - from + 1), LOOK_MAX, () => null)
    for (const { index, seconds, suffix } of shots) {
      const rect = (await ask(wc, 'look-shot', { index, seconds }, remaining(deadline, 20_000))) as Rect
      let img = await wc.capturePage(rect)
      if (img.isEmpty()) {
        wc.invalidate()
        await sleep(300)
        img = await wc.capturePage(rect)
      }
      if (img.isEmpty()) throw new Error('Could not capture the page. Try again in a moment.')
      remaining(deadline)
      const file = path.join(dir, `${tag}-${prep.unit}-${index + 1}${suffix}.png`)
      await fs.promises.writeFile(file, img.toPNG())
      const size = img.getSize()
      images.push({ n: index + 1, file, width: size.width, height: size.height, ...(seconds !== undefined && { seconds }) })
    }
    const fileNotes = req.payload.kind === 'design' ? req.payload.notes ?? [] : []
    return { path: req.path, unit: prep.unit, total, images, notes: [...new Set([...fileNotes, ...(prep.notes ?? [])])] }
  } finally {
    if (Date.now() < deadline) idle = setTimeout(closeLook, IDLE_MS)
  }
}

/**
 * Draws SVG (a design in raster mode) to PNG bytes at a size in the hidden window, over its 'design-raster' channel
 * (renderer/src/design/raster.ts), for PNG export. It shares the window and its queue with looks. `software`: drawn
 * without the GPU (a thumbnail in the background, which then never holds up the editor's own frames).
 */
export function rasterize(
  svg: string, width: number, height: number, ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>,
  region?: import('../shared/design/sample').SampleRegion, software?: boolean
): Promise<Uint8Array> {
  const run = queue.then(async () => {
    let win: BrowserWindow
    try {
      win = await windowFor(null, preload, load)
    } catch (e) {
      throw new Error(`gauzzaDocs couldn't open a window to draw in: ${(e as Error)?.message || e}`)
    }
    try {
      const bytes = (await ask(win.webContents, 'design-raster', { svg, width, height, region, ...(software ? { software } : {}) }, 120_000)) as Uint8Array
      return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>)
    } finally {
      idle = setTimeout(closeLook, IDLE_MS)
    }
  })
  queue = run.catch(() => undefined)
  return run
}

/**
 * GIF and MP4 export of a deck, in the look window and its queue: each slide drawn as `gdocs look` draws it, zoomed so
 * it fills `size` exactly, captured to PNG, then blended and encoded there (renderer/src/slides/video.ts). Throws an
 * Error with code NO_H264 when the PC can't make MP4: main falls back to ffmpeg with the pictures it was given.
 */
export function slideVideo(
  req: { path: string; payload: FilePayload; plan: SlideVideoPlan }, signal: AbortSignal,
  ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>
): Promise<{ pngs: Uint8Array[]; result: { bytes: Uint8Array; notes: string[] } | null }> {
  const run = queue.then(async () => {
    signal.throwIfAborted()
    const { width, height } = req.plan
    const stop = () => closeLook()
    signal.addEventListener('abort', stop, { once: true })
    let css: string | undefined
    let win: BrowserWindow | undefined
    try {
      win = await windowFor({ width, height }, preload, load)
      const wc = win.webContents
      signal.throwIfAborted()
      // Slides are 1280 px across at 96 dpi: zoom each so it fills the window, with no scroll bar taking any of it. CSS
      // zoom, not the page's zoom factor: Chromium shares that with every window of the same origin, the app's own too.
      css = await wc.insertCSS(`.look-slides { scrollbar-width: none } .look-slides::-webkit-scrollbar { display: none }
.look-slides .look-unit { zoom: ${width / (SLIDE_W * 96)} }`)
      await ask(wc, 'look-prepare', { path: req.path, kind: 'slides', payload: req.payload }, 45_000)
      const pngs: Uint8Array[] = []
      for (const index of req.plan.slides) {
        signal.throwIfAborted()
        await ask(wc, 'look-shot', { index }, 20_000)
        const rect = { x: 0, y: 0, width, height }
        let img = await wc.capturePage(rect)
        if (img.isEmpty()) {
          wc.invalidate()
          await sleep(300)
          img = await wc.capturePage(rect)
        }
        if (img.isEmpty()) throw new Error(`Could not capture slide ${index + 1}. Try again in a moment.`)
        const got = img.getSize()
        if (got.width !== width || got.height !== height) img = img.resize({ width, height, quality: 'best' })
        pngs.push(new Uint8Array(img.toPNG()))
      }
      signal.throwIfAborted()
      const reply = await ask(wc, 'slides-video', {
        pngs, plan: req.plan, noH264: process.env.GAUZZADOCS_NO_H264 === '1'
      }, VIDEO_EXPORT_TIMEOUT_MS) as { bytes: Uint8Array; notes: string[] } | NoH264
      if ('noH264' in reply) return { pngs, result: null }
      return { pngs, result: { bytes: reply.bytes instanceof Uint8Array ? reply.bytes : new Uint8Array(reply.bytes), notes: reply.notes } }
    } finally {
      signal.removeEventListener('abort', stop)
      if (win && !win.isDestroyed()) {
        if (css) await win.webContents.removeInsertedCSS(css).catch(() => {})
        idle = setTimeout(closeLook, IDLE_MS)
      }
    }
  })
  queue = run.catch(() => undefined)
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    void run.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

/** The longest Compact's scan and check may take: a painting of thousands of strokes draws each one alone. */
const COMPACT_TIMEOUT_MS = 15 * 60_000

/**
 * Compact's scan and exact check (renderer/src/look/compactRun.ts) in the hidden window, in the queue it shares with
 * looks and exports: which layers nothing shows of, checked to change nothing anyone can see. Nothing is removed here.
 */
export function compactInLook<T>(
  req: { file: DesignFile; artboard?: string; layer?: string; ids?: string[] }, ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>
): Promise<T> {
  const run = queue.then(async () => {
    let win: BrowserWindow
    try {
      win = await windowFor(null, preload, load)
    } catch (e) {
      throw new Error(`gauzzaDocs couldn't open a window to draw in: ${(e as Error)?.message || e}`)
    }
    try {
      return (await ask(win.webContents, 'design-compact', req, COMPACT_TIMEOUT_MS)) as T
    } catch (e) {
      // past its time the window would go on drawing for a scan no one waits for, ahead of every look and export
      if (/in time/.test((e as Error)?.message ?? '')) closeLook()
      throw e
    } finally {
      if (w) idle = setTimeout(closeLook, IDLE_MS)
    }
  })
  queue = run.catch(() => undefined)
  return run
}

// ---------- the board painter: a large artboard's bitmap tiles for the editor (renderer/src/design/bitmapTiles.ts) ----------
/** A second hidden window of its own, so a look, an export or a video in the look window never holds up the tiles. */
let painter: BrowserWindow | null = null
let painterReady: Promise<BrowserWindow> | null = null
let painterIdle: NodeJS.Timeout | undefined
/** Kept a while between edits: opening it again takes about half a second. */
const PAINTER_IDLE_MS = 10 * 60_000
/** The longest one drawing may take (a whole 4096 px area of thousands of filtered strokes takes some seconds). */
const PAINT_TIMEOUT_MS = 60_000

function painterWindow(preload: string, load: (w: BrowserWindow) => Promise<void>): Promise<BrowserWindow> {
  if (painter && !painter.isDestroyed() && painterReady) return painterReady
  const win = new BrowserWindow({
    show: false, width: 64, height: 64,
    webPreferences: { preload, sandbox: false, offscreen: true, spellcheck: false, backgroundThrottling: false }
  })
  painter = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.on('closed', () => {
    if (painter !== win) return
    painter = null
    painterReady = null
  })
  // a crashed or hung painter is let go (askWeb fails what it was asked); the next drawing opens a new one
  win.webContents.on('render-process-gone', () => { if (painter === win) closePainter() })
  win.on('unresponsive', () => { if (painter === win) closePainter() })
  const ready = (async () => {
    await load(win)
    for (let i = 0; i < 100 && !win.isDestroyed(); i++) {
      if (await win.webContents.executeJavaScript('!!document.querySelector(".look-host")').catch(() => false)) break
      await sleep(100)
    }
    return win
  })()
  painterReady = ready
  ready.catch(() => {
    if (painter === win) closePainter()
  })
  return ready
}

function closePainter() {
  clearTimeout(painterIdle)
  if (painter && !painter.isDestroyed()) painter.destroy()
  painter = null
  painterReady = null
}

/**
 * One area of a large artboard (a raster-mode SVG of just that area) drawn to straight-alpha RGBA bytes, in software, in
 * the painter window: never on the editor's thread or the GPU the editor composites on. Requests are answered in turn.
 */
export async function paintBoard(
  svg: string, width: number, height: number, ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>
): Promise<Uint8Array> {
  const win = await painterWindow(preload, load)
  clearTimeout(painterIdle)
  try {
    const region = { x: 0, y: 0, width, height }
    const bytes = (await ask(win.webContents, 'design-raster', { svg, width, height, region, software: true }, PAINT_TIMEOUT_MS)) as Uint8Array
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>)
  } catch (e) {
    // no answer in time, or the window went: a new painter for the next drawing (a drawing it refused keeps it)
    if (painter === win && (win.isDestroyed() || win.webContents.isCrashed() || !(e instanceof Error) || /in time|closed/.test(e.message))) closePainter()
    throw e
  } finally {
    clearTimeout(painterIdle)
    if (painter) painterIdle = setTimeout(closePainter, PAINTER_IDLE_MS)
  }
}

interface VideoSession {
  render(file: DesignFile, options: VideoOptions): Promise<VideoResult>
  renderFrames(file: DesignFile, options: VideoOptions): Promise<FrameStream>
  finish(): Promise<void>
}

/** An export owns the shared look window until it has rendered all its artboards. */
export function withVideo<T>(
  task: (session: VideoSession) => Promise<T>, signal: AbortSignal, ask: Ask, preload: string, load: (w: BrowserWindow) => Promise<void>
): Promise<T> {
  const run = queue.then(async () => {
    signal.throwIfAborted()
    let started = false
    let wc: WebContents | undefined
    const stop = () => { if (started) closeLook() }
    signal.addEventListener('abort', stop, { once: true })
    const finish = async () => {
      if (!wc || wc.isDestroyed()) return
      await ask(wc, 'design-video', { action: 'finish' })
      wc = undefined
    }
    const prepare = async (file: DesignFile) => {
      signal.throwIfAborted()
      if (!wc) {
        started = true
        const win = await windowFor(null, preload, load)
        signal.throwIfAborted()
        wc = win.webContents
        await ask(wc, 'design-video', { action: 'prepare', file })
      }
      signal.throwIfAborted()
      return wc
    }
    try {
      return await task({
        render: async (file, options) => {
          const contents = await prepare(file)
          const reply = await ask(contents, 'design-video', {
            action: 'render', options, noH264: process.env.GAUZZADOCS_NO_H264 === '1'
          }, VIDEO_EXPORT_TIMEOUT_MS) as VideoResult | NoH264
          if ('noH264' in reply) throw Object.assign(new Error(NO_MP4), { code: 'NO_H264' })
          return reply
        },
        renderFrames: async (file, options) => {
          const contents = await prepare(file)
          const metadata = await ask(contents, 'design-frames', { action: 'start', options }) as Omit<FrameStream, 'frames'>
          async function* frames() {
            // Each request goes out after main has written the previous PNG to disk.
            while (true) {
              signal.throwIfAborted()
              const bytes = await ask(contents, 'design-frames', { action: 'next' }, VIDEO_EXPORT_TIMEOUT_MS) as Uint8Array | null
              if (bytes === null) return
              yield bytes
            }
          }
          return { ...metadata, frames: frames() }
        },
        finish
      })
    } finally {
      try {
        await finish()
      } catch {
        if (started) closeLook()
      } finally {
        signal.removeEventListener('abort', stop)
        if (started && !signal.aborted) idle = setTimeout(closeLook, IDLE_MS)
      }
    }
  })
  queue = run.catch(() => undefined)
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    void run.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
