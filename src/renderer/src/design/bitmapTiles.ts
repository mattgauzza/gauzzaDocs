import type { Box } from '../../../shared/design/geometry'
import type { BoardParts } from '../../../shared/design/render'
import { type Px, TILE, areaSvg, comparePixels, dirtyAreas, layersIn, pixelsOver, tilePixels, tilesOver, unionPx } from './bitmapBoard'
import { marginOf } from './cull'
import type { DragSplit } from './dragLayers'

/** Draws a standalone SVG of `width` x `height` px to straight-alpha RGBA bytes, off this window's thread (lib boardPaint). */
export type Paint = (svg: string, width: number, height: number) => Promise<Uint8Array>

/** The long side, in device pixels, of the sheet that holds the whole artboard under the view's sharper tiles. */
const BASE_SIDE = 2048
/** Rectangles kept apart in one tile's dirty list; more are drawn as one. */
const MAX_RECTS = 12
/** Pixels drawn past an area's edge each way, so filters at its edge see what they draw from (see overdraw). */
const OVERDRAW = 48
/** The largest picture the painter draws, in device pixels each way (lib boardPaint refuses more). */
const MAX_SHEET = 4096
/** Failed drawings in a row after which the bitmap is given up (BitmapTiles options.failed). */
const MAX_FAILURES = 3
/** How far around the moving layers (css px) a drag first shows what lies above them, before the whole view. */
const NEAR = [16, 128]

interface Tile { key: string; px: Px; canvas: HTMLCanvasElement; drawn: boolean; dirty: Px[] }
interface Sheet { scale: number; el: HTMLDivElement; tiles: Map<string, Tile> }
/** What a drag shows in bitmaps: under the moving layers (and over them) while they're dragged; see startDrag. */
interface DragBits { below: HTMLDivElement; above: HTMLDivElement; jobs: (() => Promise<void>)[] }

const area = (r: Px, scale: number, grow = 0): Box =>
  ({ x: r.x / scale - grow, y: r.y / scale - grow, w: r.w / scale + 2 * grow, h: r.h / scale + 2 * grow })
const overlaps = (a: Px, b: Px): boolean => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
const growBox = (b: Box, m: number): Box => ({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m })

/** blob: pictures as data: URLs, so a drawing taken as an image (which loads nothing) still shows them. */
const inlined = new Map<string, Promise<string>>()
async function inlineBlobs(svg: string): Promise<string> {
  const urls = [...new Set(svg.match(/blob:[^"')\s]+/g) ?? [])]
  if (!urls.length) return svg
  const data = await Promise.all(urls.map(u => {
    let p = inlined.get(u)
    if (!p) {
      p = fetch(u).then(r => r.blob()).then(b => new Promise<string>((done, fail) => {
        const fr = new FileReader()
        fr.onload = () => done(String(fr.result))
        fr.onerror = () => fail(fr.error)
        fr.readAsDataURL(b)
      }))
      inlined.set(u, p)
      p.catch(() => inlined.delete(u))
    }
    return p.catch(() => u)
  }))
  let out = svg
  urls.forEach((u, i) => { out = out.split(u).join(data[i]) })
  return out
}

declare global {
  interface Window {
    /** The bitmap boards on screen, read by the paint benchmark (scripts/bench-design-paint.mjs). */
    __gdBitmapBoards?: Set<BitmapTiles>
  }
}

/**
 * A large artboard shown as bitmap tiles at the screen's device pixel ratio, drawn from its parts (the live SVG stays
 * the source of truth) in software in the painter window (lib boardPaint), so the editor's GPU never rasters the
 * artboard's layers. Two sheets of tiles: the base, the whole artboard at about the first view's scale (at most
 * BASE_SIDE px long), always kept, and the view's, at the zoom's exact scale, for the view and a margin around it.
 * An edit draws again only the pixels its changed layers cover, old and new (dirtyAreas), from the layers there; a tile
 * shows its old pixels until then. One drawing at a time, the view's tiles first; nothing waits on them.
 */
export class BitmapTiles {
  readonly el = document.createElement('div')
  private parts: BoardParts
  /** the parts the tiles' dirty rectangles are counted from (behind `parts` while a drag holds the tiles still) */
  private from: BoardParts
  private base: Sheet | null = null
  private current: Sheet | null = null
  private zoom = 1
  private scale = 1
  /** what the scroller shows, in artboard units (the whole artboard when it can't be told) */
  private view: Box
  private busy = false
  private asked = false
  private gone = false
  private frozen = false
  private drag: DragBits | null = null
  private clean: (() => void)[] = []
  private failedAt = 0
  private failures = 0
  /** for the benchmark: drawings made and their pixels */
  readonly stats = { drawings: 0, pixels: 0, lastDrawnAt: 0 }
  /** for the benchmark: when the last drag started, and when its stacking first showed right around it and over the view */
  dragStats: { started: number; stacked: number | null; full: number | null } | null = null
  private opts: { drawn: () => void; failed: () => void; retryMs: number }

  constructor(
    readonly board: { width: number; height: number }, parts: BoardParts, private paint: Paint,
    /**
     * drawn: told after each drawing lands; failed: told when MAX_FAILURES drawings in a row failed (the painter is gone or
     * hung: the board should show its live SVG); retryMs: the pause after a failed drawing.
     */
    opts: { drawn?: () => void; failed?: () => void; retryMs?: number } = {}
  ) {
    this.opts = { drawn: opts.drawn ?? (() => {}), failed: opts.failed ?? (() => {}), retryMs: opts.retryMs ?? 1000 }
    this.parts = this.from = parts
    this.view = { x: 0, y: 0, w: board.width, h: board.height }
    this.el.className = 'de-tiles'
    this.el.setAttribute('aria-hidden', 'true')
    ;(window.__gdBitmapBoards ??= new Set()).add(this)
  }

  dispose(): void {
    this.gone = true
    this.el.remove()
    this.endDragNow()
    window.__gdBitmapBoards?.delete(this)
    for (const f of this.clean.splice(0)) f()
  }

  /** The artboard's drawing now. Its changes since the tiles were drawn mark their pixels dirty (not while dragging). */
  setParts(parts: BoardParts): void {
    this.parts = parts
    if (this.frozen) return
    const prev = this.from
    this.from = parts
    if (prev === parts) return
    const areas = prev.open === parts.open && prev.background === parts.background ? dirtyAreas(prev.layers, parts.layers) : null
    for (const sheet of this.sheets()) {
      if (!areas) {
        for (const t of sheet.tiles.values()) if (t.drawn) t.dirty = [t.px]
        continue
      }
      for (const a of areas) {
        for (const [i, j] of tilesOver(a, sheet.scale, this.board)) {
          const t = sheet.tiles.get(`${i},${j}`)
          const r = t?.drawn ? pixelsOver(a, sheet.scale, t.px) : null
          if (t && r) addDirty(t, r)
        }
      }
    }
    this.schedule()
  }

  /** Where the view is (artboard units; null: the whole artboard) at what zoom and device pixel ratio. */
  setView(view: Box | null, zoom: number, dpr: number): void {
    const { width: W, height: H } = this.board
    this.view = view ?? { x: 0, y: 0, w: W, h: H }
    const scale = zoom * dpr
    const zoomed = zoom !== this.zoom || scale !== this.scale
    this.zoom = zoom
    this.scale = scale
    if (!this.base) {
      this.base = this.sheet(Math.min(scale, BASE_SIDE / Math.max(W, H, 1)))
      for (const [i, j] of tilesOver({ x: 0, y: 0, w: W, h: H }, this.base.scale, this.board)) this.tile(this.base, i, j)
    }
    if (scale === this.base.scale) this.dropCurrent()
    else if (this.current?.scale !== scale) {
      this.dropCurrent()
      this.current = this.sheet(scale)
    }
    const cur = this.current
    if (cur) {
      const m = marginOf(this.view)
      const keep = new Set(tilesOver(growBox(this.view, 2 * m), scale, this.board).map(([i, j]) => `${i},${j}`))
      for (const [k, t] of cur.tiles) if (!keep.has(k)) { t.canvas.remove(); cur.tiles.delete(k) }
      for (const [i, j] of tilesOver(growBox(this.view, m), scale, this.board)) if (!cur.tiles.has(`${i},${j}`)) this.tile(cur, i, j)
    }
    if (zoomed) for (const s of this.sheets()) for (const t of s.tiles.values()) this.place(s, t)
    this.schedule()
  }

  /** The drawing the tiles are counted from (the one before a drag, while it lasts). */
  get drawing(): BoardParts {
    return this.from
  }

  /** Whether the view is shown from drawn tiles: `exact` at the zoom's own scale, `shown` at least at the base's. */
  coverage(): { exact: boolean; shown: boolean } {
    const at = (s: Sheet | null): boolean =>
      !!s && tilesOver(this.view, s.scale, this.board).every(([i, j]) => s.tiles.get(`${i},${j}`)?.drawn === true)
    const exact = at(this.current ?? this.base)
    return { exact, shown: exact || at(this.base) }
  }

  /** Whether drawings are waiting or under way. */
  pending(): number {
    let n = this.busy ? 1 : 0
    for (const s of this.sheets()) for (const t of s.tiles.values()) if (!t.drawn || t.dirty.length) n++
    return n + (this.drag?.jobs.length ?? 0)
  }

  /**
   * A drag starts: the tiles keep still (the parts' changes are counted when it ends, and tiles drawn meanwhile draw the
   * drawing from before it) and bitmaps are drawn for it at the view's scale, its jobs before any tile's:
   * - nothing above the moving layers: what's under them where they were (all but them), so they don't show twice;
   * - else pairs of pictures, what lies below them (with the background) and what lies above them (see-through), the
   *   moving layers drawn live between them (BoardSvg): NEAR css px around them first (a few layers, so the stacking is
   *   right there within a frame or two), then wider, then over the whole view. Each pair shows once both are drawn,
   *   in place of the one before.
   * Until the first lands the tiles show, the moving layers over them.
   */
  startDrag(split: DragSplit, moving: Box | null): { below: HTMLElement; above: HTMLElement } {
    this.endDragNow()
    this.frozen = true
    const below = document.createElement('div')
    const above = document.createElement('div')
    below.className = above.className = 'de-drag de-drag-bits'
    const bits: DragBits = { below, above, jobs: [] }
    this.drag = bits
    const stats = (this.dragStats = { started: performance.now(), stacked: null as number | null, full: null as number | null })
    const scale = this.scale
    const parts = this.from
    const whole = this.whole(scale)
    const fits = (px: Px | null): px is Px => !!px && px.w <= MAX_SHEET - 2 * OVERDRAW && px.h <= MAX_SHEET - 2 * OVERDRAW
    const draw = async (px: Px, body: string, background: boolean): Promise<HTMLCanvasElement> => {
      const canvas = this.canvas(px, scale)
      const bound = this.overdraw(px, scale)
      const bytes = await this.paint(await inlineBlobs(areaSvg(parts, body, bound, scale, background)), bound.w, bound.h)
      put(canvas, bytes, px, bound, [px])
      return canvas
    }
    if (!split.above.length) {
      const under = moving ? pixelsOver(moving, scale, whole) : null
      if (fits(under)) {
        bits.jobs.push(async () => {
          const c = await draw(under, layersIn(split.below, area(under, scale, 1 / scale)), true)
          if (this.drag === bits) below.replaceChildren(c)
        })
      }
      stats.stacked = stats.full = stats.started
    } else {
      const pair = (px: Px, last: boolean) => async () => {
        const a = area(px, scale, 1 / scale)
        const low = await draw(px, layersIn(split.below, a), true)
        if (this.drag !== bits) return
        const high = await draw(px, layersIn(split.above, a), false)
        if (this.drag !== bits) return
        below.replaceChildren(low)
        above.replaceChildren(high)
        stats.stacked ??= performance.now()
        if (last) stats.full = performance.now()
      }
      if (moving) {
        for (const g of NEAR) {
          const px = pixelsOver(growBox(moving, g / this.zoom), scale, whole)
          if (fits(px)) bits.jobs.push(pair(px, false))
        }
      }
      const view = pixelsOver(this.view, scale, whole)
      if (fits(view)) bits.jobs.push(pair(view, true))
    }
    this.schedule()
    return { below, above }
  }

  /**
   * The drag ends: the tiles take the parts given since (old and new places of what moved are drawn again). Resolves
   * once the tiles in view show them, when the drag's sheets can go.
   */
  endDrag(): Promise<void> {
    this.frozen = false
    if (this.drag) this.drag.jobs = []
    this.setParts(this.parts)
    return this.whenClean()
  }

  /** The drag's bitmaps go now. */
  endDragNow(): void {
    const d = this.drag
    if (!d) return
    this.drag = null
    d.below.remove()
    d.above.remove()
    if (this.frozen) {
      this.frozen = false
      this.setParts(this.parts)
    }
  }

  /** Resolves when no tile in view waits to be drawn (at once when none does). */
  whenClean(): Promise<void> {
    if (!this.viewWaits()) return Promise.resolve()
    return new Promise(done => this.clean.push(done))
  }

  /**
   * For the benchmark: the view's sheet over the whole artboard, against the artboard drawn whole at the same scale in
   * the painter (the full redraw), pixel by pixel. Null when that sheet doesn't cover the artboard yet.
   */
  async compareWithFull(tolerance: number): Promise<{
    pixels: number; differing: number; worst: number; scale: number
    /** of the pixels past `tolerance`: how many lie within 3 px of a tile's edge (a seam), and the first few [x, y, by] */
    seams: number; where: number[][]
  } | null> {
    const s = this.current ?? this.base
    if (!s) return null
    const scale = s.scale
    const whole = this.whole(scale)
    const keys = tilesOver({ x: 0, y: 0, w: this.board.width, h: this.board.height }, scale, this.board)
    if (keys.some(([i, j]) => !s.tiles.get(`${i},${j}`)?.drawn) || this.pending()) return null
    const ours = new Uint8ClampedArray(whole.w * whole.h * 4)
    for (const t of s.tiles.values()) {
      const got = t.canvas.getContext('2d')!.getImageData(0, 0, t.px.w, t.px.h).data
      for (let y = 0; y < t.px.h; y++) ours.set(got.subarray(y * t.px.w * 4, (y + 1) * t.px.w * 4), ((t.px.y + y) * whole.w + t.px.x) * 4)
    }
    const svg = areaSvg(this.parts, layersIn(this.parts.layers, area(whole, scale)), whole, scale)
    const full = await this.paint(await inlineBlobs(svg), whole.w, whole.h)
    const where: number[][] = []
    let seams = 0
    for (let i = 0; i < ours.length; i += 4) {
      let d = 0
      for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(ours[i + k] - full[i + k]))
      if (d <= tolerance) continue
      const x = (i / 4) % whole.w
      const y = Math.floor(i / 4 / whole.w)
      if (Math.min(x % TILE, TILE - 1 - (x % TILE), y % TILE, TILE - 1 - (y % TILE)) < 3) seams++
      if (where.length < 12) where.push([x, y, d])
    }
    return { pixels: whole.w * whole.h, ...comparePixels(ours, full, tolerance), scale, seams, where }
  }

  // ---------- drawing ----------

  /**
   * `px` drawn OVERDRAW pixels wider each way (inside the artboard), of which only `px` is kept: the browser draws a
   * filter (Bristle's displacement) only from what's inside the picture, so a stroke cut at its edge would come out
   * different there than in the whole artboard's drawing (a seam).
   */
  private overdraw(px: Px, scale: number): Px {
    const { w: W, h: H } = this.whole(scale)
    const x = Math.max(0, px.x - OVERDRAW)
    const y = Math.max(0, px.y - OVERDRAW)
    return { x, y, w: Math.min(W, px.x + px.w + OVERDRAW) - x, h: Math.min(H, px.y + px.h + OVERDRAW) - y }
  }

  /** The artboard's pixels at a scale. */
  private whole(scale: number): Px {
    return { x: 0, y: 0, w: Math.ceil(this.board.width * scale - 1e-6), h: Math.ceil(this.board.height * scale - 1e-6) }
  }

  private *sheets(): Iterable<Sheet> {
    if (this.base) yield this.base
    if (this.current) yield this.current
  }

  private sheet(scale: number): Sheet {
    const el = document.createElement('div')
    el.className = 'de-tile-sheet'
    this.el.append(el)
    return { scale, el, tiles: new Map() }
  }

  private dropCurrent(): void {
    this.current?.el.remove()
    this.current = null
  }

  private canvas(px: Px, scale: number): HTMLCanvasElement {
    const c = document.createElement('canvas')
    c.width = px.w
    c.height = px.h
    const k = this.zoom / scale
    Object.assign(c.style, { left: `${px.x * k}px`, top: `${px.y * k}px`, width: `${px.w * k}px`, height: `${px.h * k}px` })
    return c
  }

  private tile(sheet: Sheet, i: number, j: number): void {
    const px = tilePixels(i, j, sheet.scale, this.board)
    if (!px.w || !px.h) return
    const t: Tile = { key: `${i},${j}`, px, canvas: this.canvas(px, sheet.scale), drawn: false, dirty: [] }
    sheet.tiles.set(t.key, t)
    sheet.el.append(t.canvas)
  }

  private place(sheet: Sheet, t: Tile): void {
    const k = this.zoom / sheet.scale
    Object.assign(t.canvas.style, { left: `${t.px.x * k}px`, top: `${t.px.y * k}px`, width: `${t.px.w * k}px`, height: `${t.px.h * k}px` })
  }

  private schedule(): void {
    if (this.asked || this.busy || this.gone) return
    this.asked = true
    queueMicrotask(() => {
      this.asked = false
      this.pump()
    })
  }

  private pump(): void {
    if (this.busy || this.gone) return
    const job = this.next()
    if (!job) {
      for (const f of this.clean.splice(0)) f()
      return
    }
    this.busy = true
    job()
      .then(() => { this.failures = 0 })
      .catch(e => {
        // the painter failed (crashed, hung, or out of memory): try again after a pause, not in a loop. Whoever waits for
        // clean tiles (a drag's end) stops waiting; after a few in a row the bitmap is given up.
        if (Date.now() - this.failedAt > 5000) console.warn('A board tile could not be drawn:', e)
        this.failedAt = Date.now()
        for (const f of this.clean.splice(0)) f()
        if (++this.failures === MAX_FAILURES) this.opts.failed()
        return new Promise(r => setTimeout(r, this.opts.retryMs))
      })
      .finally(() => {
        this.busy = false
        if (this.gone) return
        this.stats.lastDrawnAt = performance.now()
        this.opts.drawn()
        if (!this.viewWaits()) for (const f of this.clean.splice(0)) f()
        this.pump()
      })
  }

  private viewWaits(): boolean {
    const s = this.current ?? this.base
    if (!s) return false
    return tilesOver(this.view, s.scale, this.board).some(([i, j]) => {
      const t = s.tiles.get(`${i},${j}`)
      return !!t && (!t.drawn || t.dirty.length > 0)
    })
  }

  /** The next drawing: a drag's first, then the view's tiles, the base's under the view, the margin, the rest. */
  private next(): (() => Promise<void>) | null {
    const d = this.drag?.jobs.shift()
    if (d) return d
    const waits = (t: Tile | undefined): t is Tile => !!t && (!t.drawn || t.dirty.length > 0)
    const cx = this.view.x + this.view.w / 2
    const cy = this.view.y + this.view.h / 2
    const nearest = (s: Sheet, ts: Tile[]): Tile | undefined => {
      let best: Tile | undefined
      let bd = Infinity
      for (const t of ts) {
        const dx = (t.px.x + t.px.w / 2) / s.scale - cx
        const dy = (t.px.y + t.px.h / 2) / s.scale - cy
        const dd = dx * dx + dy * dy
        if (dd < bd) { bd = dd; best = t }
      }
      return best
    }
    const inView = (s: Sheet): Tile[] =>
      tilesOver(this.view, s.scale, this.board).map(([i, j]) => s.tiles.get(`${i},${j}`)).filter(waits)
    const order: [Sheet | null, (s: Sheet) => Tile[]][] = [
      [this.current ?? this.base, inView],
      [this.current ? this.base : null, inView],
      [this.current, s => [...s.tiles.values()].filter(waits)],
      [this.base, s => [...s.tiles.values()].filter(waits)]
    ]
    for (const [s, pick] of order) {
      if (!s) continue
      const t = nearest(s, pick(s))
      if (t) return this.tileJob(s, t)
    }
    return null
  }

  private tileJob(sheet: Sheet, t: Tile): () => Promise<void> {
    const rects = t.drawn ? t.dirty : [t.px]
    const wasDrawn = t.drawn
    t.dirty = []
    t.drawn = true
    const scale = sheet.scale
    const bound = this.overdraw(rects.reduce(unionPx), scale)
    // what the tiles are counted from: during a drag, the drawing from before it (never a preview, which would stay)
    const parts = this.from
    // a layer just outside a rectangle can still reach its edge pixels with its antialiasing
    const svg = areaSvg(parts, layersIn(parts.layers, rects.map(r => area(r, scale, 1 / scale))), bound, scale)
    return async () => {
      let bytes: Uint8Array
      try {
        bytes = await this.paint(await inlineBlobs(svg), bound.w, bound.h)
      } catch (e) {
        if (!wasDrawn) t.drawn = false
        else for (const r of rects) addDirty(t, r)
        throw e
      }
      if (this.gone || sheet.tiles.get(t.key) !== t) return
      put(t.canvas, bytes, t.px, bound, rects)
      this.stats.drawings++
      this.stats.pixels += bound.w * bound.h
    }
  }
}

/** Puts `rects` (tile pixels) of a drawing of `bound` into the canvas of `tile`. */
function put(canvas: HTMLCanvasElement, bytes: Uint8Array, tile: Px, bound: Px, rects: Px[]): void {
  const img = new ImageData(new Uint8ClampedArray(bytes.buffer as ArrayBuffer, bytes.byteOffset, bound.w * bound.h * 4), bound.w, bound.h)
  const ctx = canvas.getContext('2d')!
  for (const r of rects) ctx.putImageData(img, bound.x - tile.x, bound.y - tile.y, r.x - bound.x, r.y - bound.y, r.w, r.h)
}

/** Adds a rectangle to a tile's dirty ones, joined with those it overlaps; past MAX_RECTS they all become one. */
function addDirty(t: Tile, r: Px): void {
  let rect = r
  let rest = t.dirty
  for (let joined = true; joined;) {
    joined = false
    const keep: Px[] = []
    for (const d of rest) {
      if (overlaps(d, rect)) {
        rect = unionPx(d, rect)
        joined = true
      } else keep.push(d)
    }
    rest = keep
  }
  rest.push(rect)
  t.dirty = rest.length > MAX_RECTS ? [rest.reduce(unionPx)] : rest
}

