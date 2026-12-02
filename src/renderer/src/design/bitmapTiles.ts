import type { Box } from '../../../shared/design/geometry'
import type { BoardParts } from '../../../shared/design/render'
import {
  type DragAims, type Px, TILE, areaSvg, boxTouches, boxesIn, cellPixels, cellsBox, cellsIn, comparePixels, dirtyAreas, headingTo,
  layersIn, nextCells, pixelsOver, tilePixels, tilesOver, unionPx
} from './bitmapBoard'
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
/** The longest a drag's pictures stay after it's let go, ms, while edits keep tiles dirty (BitmapTiles.endDrag). */
const RELEASE_MS = 1000
/** How far around the moving layers (css px) a drag's cells are drawn first (their edges, their effects). */
const AROUND = 4
/** The cells ahead of moving layers: as far as this many more steps like their last one go, at most LEAD_MOST css px. */
const LEAD_STEPS = 10
const LEAD_MOST = 300
/** How far all around the moving layers (css px) cells are drawn next, before the rest of the view. */
const NEAR = 48

/** since: when its pixels first went dirty after its last drawing (an edit count; the oldest is drawn first) */
interface Tile { key: string; px: Px; canvas: HTMLCanvasElement; drawn: boolean; dirty: Px[]; since: number }
interface Sheet { scale: number; el: HTMLDivElement; tiles: Map<string, Tile> }
/** What a drag shows in bitmaps: under the moving layers (and over them) while they're dragged; see startDrag. */
interface DragBits {
  below: HTMLDivElement
  above: HTMLDivElement
  split: DragSplit
  /** the drawing from before the drag, the scale its cells are drawn at, and the artboard's pixels at it */
  parts: BoardParts
  scale: number
  whole: Px
  /** whether layers lie above the moving ones (else only where they started is drawn, under them) */
  over: boolean
  /** where the moving layers started (pixels, with AROUND), are now and were a step ago (artboard units) */
  start: Px | null
  now: Box | null
  last: Box | null
  /** the cells shown, under way, or with nothing to draw (no layer above the moving ones there, not where they started) */
  cells: Map<string, 'busy' | 'shown' | 'clear'>
  /** let go: no more cells, and those under way aren't shown */
  ending: boolean
}

/** For the benchmark: a drag's stacking (moving layers under those above them) and its end, performance.now() times. */
export interface DragStats {
  started: number
  /** when the stacking was first right under the moving layers, and right over the whole view */
  stacked: number | null
  full: number | null
  /** the longest the moving layers were drawn over a layer above them (the cells under them not shown yet), ms */
  worstWrong: number
  wrongSince: number | null
  /** when the drag was let go, and when its pictures went */
  released: number | null
  gone: number | null
}

const area = (r: Px, scale: number, grow = 0): Box =>
  ({ x: r.x / scale - grow, y: r.y / scale - grow, w: r.w / scale + 2 * grow, h: r.h / scale + 2 * grow })
const overlaps = (a: Px, b: Px): boolean => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
const growBox = (b: Box, m: number): Box => ({ x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m })

/** blob: pictures as data: URLs, so a drawing taken as an image (which loads nothing) still shows them. */
const inlined = new Map<string, Promise<string>>()
/** Lets go of a blob: URL's data: URL once the URL is revoked (the editor makes a new URL if the picture comes back). */
export function forgetInlined(url: string): void {
  inlined.delete(url)
}
/** How many blob: URLs have a data: URL kept (for tests). */
export const inlinedCount = (): number => inlined.size
export async function inlineBlobs(svg: string): Promise<string> {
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
  /** who waits for tiles in view to be drawn: `waits` tells whether they still do */
  private waiters: { waits: () => boolean; done: () => void }[] = []
  private failedAt = 0
  private failures = 0
  /** for the benchmark: drawings made and their pixels */
  readonly stats = { drawings: 0, pixels: 0, lastDrawnAt: 0 }
  /** for the benchmark: when the last drag started, and when its stacking first showed right around it and over the view */
  dragStats: DragStats | null = null
  private opts: { drawn: () => void; failed: () => void; retryMs: number; releaseMs: number }

  constructor(
    readonly board: { width: number; height: number }, parts: BoardParts, private paint: Paint,
    /**
     * drawn: told after each drawing lands; failed: told when MAX_FAILURES drawings in a row failed (the painter is gone or
     * hung: the board should show its live SVG); retryMs: the pause after a failed drawing; releaseMs: the longest a
     * drag's pictures stay after it's let go (endDrag).
     */
    opts: { drawn?: () => void; failed?: () => void; retryMs?: number; releaseMs?: number } = {}
  ) {
    this.opts = {
      drawn: opts.drawn ?? (() => {}), failed: opts.failed ?? (() => {}), retryMs: opts.retryMs ?? 1000, releaseMs: opts.releaseMs ?? RELEASE_MS
    }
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
    this.release(true)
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
        for (const t of sheet.tiles.values()) if (t.drawn) setDirty(t, [t.px])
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
    const d = this.drag
    return n + (d && !d.ending && nextCells(this.aims(d), d.cells, d.whole) ? 1 : 0)
  }

  /**
   * A drag starts: the tiles keep still (the parts' changes are counted when it ends, and tiles drawn meanwhile draw the
   * drawing from before it) and pictures are drawn for it at the view's scale, kept in CELL square cells (bitmapBoard
   * nextCells), before any tile:
   * - nothing above the moving layers: what's under them where they were (all but them), so they don't show twice;
   * - else a pair in each cell, what lies below the moving layers (with the background, over the tiles there) and what
   *   lies above them (see-through), the moving layers drawn live between them (BoardSvg). The cells under the layers
   *   where they are now come first (dragAt tells where), then those they're heading for, those around them, where
   *   they started, and the rest of the view. A cell shows once both of its pictures are drawn, and stays: going back there costs nothing.
   *   A cell no layer above them reaches needs neither (the tiles show it right), unless they started there. A picture
   *   covers a rectangle of cells, and only those not shown yet are put into it: no pixel shows twice.
   */
  startDrag(split: DragSplit, moving: Box | null): { below: HTMLElement; above: HTMLElement } {
    this.endDragNow()
    this.frozen = true
    const below = document.createElement('div')
    const above = document.createElement('div')
    below.className = above.className = 'de-drag de-drag-bits'
    const scale = this.scale
    const whole = this.whole(scale)
    const started = performance.now()
    const over = split.above.length > 0
    this.drag = {
      below, above, split, parts: this.from, scale, whole, over,
      start: moving ? pixelsOver(growBox(moving, AROUND / this.zoom), scale, whole) : null,
      now: moving, last: null, cells: new Map(), ending: false
    }
    this.dragStats = {
      started, stacked: over ? null : started, full: over ? null : started, worstWrong: 0, wrongSince: null, released: null, gone: null
    }
    this.checkStacking()
    this.schedule()
    return { below, above }
  }

  /** Where the moving layers are now (artboard units, their effects included; null when not known). */
  dragAt(box: Box | null): void {
    const d = this.drag
    if (!d || d.ending) return
    const n = d.now
    if (box && n && box.x === n.x && box.y === n.y && box.w === n.w && box.h === n.h) return
    d.last = n
    d.now = box
    this.checkStacking()
    this.schedule()
  }

  /**
   * The drag ends: no more of its cells are drawn (one under way isn't shown), and the tiles take the parts given since
   * (old and new places of what moved are drawn again) at once. Resolves once the tiles in view that waited then are
   * drawn, when the drag's sheets can go (until then they show the same as the tiles will), or after releaseMs at most:
   * edits that keep coming (an agent streaming strokes) keep tiles dirty, and the sheets would hide them all along.
   */
  endDrag(): Promise<void> {
    this.frozen = false
    const d = this.drag
    const s = this.dragStats
    if (d && !d.ending) {
      d.ending = true
      if (s) {
        const t = performance.now()
        if (s.wrongSince !== null) s.worstWrong = Math.max(s.worstWrong, t - s.wrongSince)
        s.wrongSince = null
        s.released = t
      }
    }
    this.setParts(this.parts)
    const upTo = edits
    return this.wait(() => this.viewWaits(upTo), this.opts.releaseMs)
  }

  /** The drag's bitmaps go now. */
  endDragNow(): void {
    const d = this.drag
    if (!d) return
    this.drag = null
    d.ending = true
    d.below.remove()
    d.above.remove()
    if (this.dragStats?.released != null) this.dragStats.gone = performance.now()
    if (this.frozen) {
      this.frozen = false
      this.setParts(this.parts)
    }
  }

  /** Where a drag wants its cells now (see nextCells). */
  private aims(d: DragBits): DragAims {
    const px = (b: Box | null, grow = AROUND): Px | null => (b ? pixelsOver(growBox(b, grow / this.zoom), d.scale, d.whole) : null)
    if (!d.over) return { now: null, ahead: null, near: null, start: d.start, view: null }
    const ahead = d.now ? headingTo(d.last, d.now, LEAD_STEPS, LEAD_MOST / this.zoom) : null
    return { now: px(d.now), ahead: px(ahead), near: px(d.now, NEAR), start: d.start, view: pixelsOver(this.view, d.scale, d.whole) }
  }

  /** For the benchmark: whether the cells under the moving layers are all shown (or need nothing), timed. */
  private checkStacking(): void {
    const d = this.drag
    const s = this.dragStats
    if (!d || !s || d.ending || !d.over) return
    const ok = ([i, j]: [number, number]): boolean => {
      const c = d.cells.get(`${i},${j}`)
      return c === 'shown' || c === 'clear'
    }
    const t = performance.now()
    if (cellsIn(d.now ? pixelsOver(d.now, d.scale, d.whole) : null, d.whole).every(ok)) {
      if (s.wrongSince !== null) s.worstWrong = Math.max(s.worstWrong, t - s.wrongSince)
      s.wrongSince = null
      s.stacked ??= t
    } else s.wrongSince ??= t
    if (s.full === null && cellsIn(pixelsOver(this.view, d.scale, d.whole), d.whole).every(ok)) s.full = t
  }

  /** The drawing of some cells of a drag, in one picture each side; null when they need none (marked so). */
  private cellsJob(d: DragBits, cells: [number, number][]): (() => Promise<void>) | null {
    const st = d.start
    const meets = (a: Px, b: Px): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    const all = cellsBox(cells, d.whole)
    const boxes = d.over ? boxesIn(d.split.above, area(all, d.scale, 1 / d.scale)) : []
    const need: [number, number][] = []
    let high = false
    for (const [i, j] of cells) {
      const px = cellPixels(i, j, d.whole)
      const a = area(px, d.scale, 1 / d.scale)
      const here = boxes.some(b => boxTouches(b, a))
      if (px.w && px.h && (here || (!!st && meets(px, st)))) {
        need.push([i, j])
        high ||= here
      } else d.cells.set(`${i},${j}`, 'clear')
    }
    if (!need.length) {
      this.checkStacking()
      return null
    }
    for (const [i, j] of need) d.cells.set(`${i},${j}`, 'busy')
    const px = cellsBox(need, d.whole)
    const rects = need.map(([i, j]) => cellPixels(i, j, d.whole))
    const a = area(px, d.scale, 1 / d.scale)
    const live = (): boolean => this.drag === d && !d.ending
    return async () => {
      try {
        const low = await this.picture(d, px, rects, layersIn(d.split.below, a), true)
        if (!live()) return
        const top = high ? await this.picture(d, px, rects, layersIn(d.split.above, a), false) : null
        if (!live()) return
        d.below.append(low)
        if (top) d.above.append(top)
        for (const [i, j] of need) d.cells.set(`${i},${j}`, 'shown')
        this.checkStacking()
      } catch (e) {
        for (const [i, j] of need) if (d.cells.get(`${i},${j}`) === 'busy') d.cells.delete(`${i},${j}`)
        throw e
      }
    }
  }

  /** A picture of `body` over `px` at a drag's scale, from the drawing before it, in a canvas placed there: `rects` of it. */
  private async picture(d: DragBits, px: Px, rects: Px[], body: string, background: boolean): Promise<HTMLCanvasElement> {
    const bound = this.overdraw(px, d.scale)
    const bytes = await this.paint(await inlineBlobs(areaSvg(d.parts, body, bound, d.scale, background)), bound.w, bound.h)
    const canvas = this.canvas(px, d.scale)
    put(canvas, bytes, px, bound, rects)
    this.stats.drawings++
    this.stats.pixels += bound.w * bound.h
    return canvas
  }

  /** Resolves when no tile in view waits to be drawn (at once when none does). */
  whenClean(): Promise<void> {
    return this.wait(() => this.viewWaits())
  }

  /** Resolves once `waits` says no (checked after each drawing), the bitmap is given up, or after `most` ms. */
  private wait(waits: () => boolean, most?: number): Promise<void> {
    if (!waits() || this.failures >= MAX_FAILURES || this.gone) return Promise.resolve()
    return new Promise(done => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const w = {
        waits,
        done: () => {
          if (timer !== undefined) clearTimeout(timer)
          done()
        }
      }
      this.waiters.push(w)
      if (most !== undefined) {
        timer = setTimeout(() => {
          const i = this.waiters.indexOf(w)
          if (i >= 0) this.waiters.splice(i, 1)
          done()
        }, most)
      }
    })
  }

  /** Tells the waiters whose tiles are drawn (all of them with `all`). */
  private release(all = false): void {
    const keep: typeof this.waiters = []
    const ready: (() => void)[] = []
    for (const w of this.waiters) (all || !w.waits() ? ready.push(w.done) : keep.push(w))
    this.waiters = keep
    for (const f of ready) f()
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
    const t: Tile = { key: `${i},${j}`, px, canvas: this.canvas(px, sheet.scale), drawn: false, dirty: [], since: 0 }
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
      this.release(true)
      return
    }
    this.busy = true
    job()
      .then(() => { this.failures = 0 })
      .catch(e => {
        // the painter failed (crashed, hung, or out of memory): try again after a pause, not in a loop. After a few in a
        // row the bitmap is given up, and whoever waits for clean tiles (a drag's end) stops waiting: until then they
        // wait for the drawing to land (the tiles show the drawing from before)
        if (Date.now() - this.failedAt > 5000) console.warn('A board tile could not be drawn:', e)
        this.failedAt = Date.now()
        if (++this.failures === MAX_FAILURES) {
          this.opts.failed()
          this.release(true)
        }
        return new Promise(r => setTimeout(r, this.opts.retryMs))
      })
      .finally(() => {
        this.busy = false
        if (this.gone) return
        this.stats.lastDrawnAt = performance.now()
        this.opts.drawn()
        this.release()
        this.pump()
      })
  }

  /** Whether a tile in view waits to be drawn (with `upTo`: one not drawn yet, or dirty since that edit count or before). */
  private viewWaits(upTo?: number): boolean {
    const s = this.current ?? this.base
    if (!s) return false
    return tilesOver(this.view, s.scale, this.board).some(([i, j]) => {
      const t = s.tiles.get(`${i},${j}`)
      return !!t && (!t.drawn || (t.dirty.length > 0 && (upTo === undefined || t.since <= upTo)))
    })
  }

  /** The next drawing: a drag's cells first, then the view's tiles, the base's under the view, the margin, the rest. */
  private next(): (() => Promise<void>) | null {
    const d = this.drag
    if (d && !d.ending) {
      const aims = this.aims(d)
      for (let c = nextCells(aims, d.cells, d.whole); c; c = nextCells(aims, d.cells, d.whole)) {
        const job = this.cellsJob(d, c)
        if (job) return job
      }
    }
    const waits = (t: Tile | undefined): t is Tile => !!t && (!t.drawn || t.dirty.length > 0)
    const cx = this.view.x + this.view.w / 2
    const cy = this.view.y + this.view.h / 2
    // a tile not drawn yet first (nearest the view's middle), else the one dirty the longest: edits that keep
    // dirtying one tile (a stream of strokes) never hold up the others, so the view comes to show as tiles
    const nearest = (s: Sheet, ts: Tile[]): Tile | undefined => {
      let best: Tile | undefined
      let bd = Infinity
      for (const t of ts) {
        const dx = (t.px.x + t.px.w / 2) / s.scale - cx
        const dy = (t.px.y + t.px.h / 2) / s.scale - cy
        const dd = dx * dx + dy * dy
        const first = !best || (best.drawn ? !t.drawn || t.since < best.since || (t.since === best.since && dd < bd) : !t.drawn && dd < bd)
        if (first) { bd = dd; best = t }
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
    setDirty(t, [])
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
  setDirty(t, rest.length > MAX_RECTS ? [rest.reduce(unionPx)] : rest)
}

/** Edits counted, for when a tile went dirty (Tile.since). */
let edits = 0
function setDirty(t: Tile, rects: Px[]): void {
  if (rects.length && !t.dirty.length) t.since = ++edits
  t.dirty = rects
}

