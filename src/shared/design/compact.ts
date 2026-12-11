import { type Box, fin } from './geometry'
import { sha256Hex } from './sha256'
import type { Artboard, Design, Layer, Timing } from './types'

// Compact: finding the layers nothing shows of (strokes later strokes cover), so they can go as one undo step. The rule
// is what shows: a layer that shows stays, one nobody could see goes, and in an animation a layer that shows at any
// moment stays. These are the rules and the scan, pure and testable without a window: the hidden look window draws each
// layer's ink (renderer/src/look/compactRun.ts) and checks no pixel of the drawing changes by more than INVISIBLE, still
// or at any moment of its animation, before anything is removed; the `compact` op (ops/design.ts) removes what it was
// given, refusing when the artboard changed since the scan.

/**
 * The most any pixel may change, in levels of 255 on any channel (color counted as it shows, times its alpha): less
 * than anyone can see. Drawing the same painting twice on the graphics card moves edge pixels by more than this.
 */
export const INVISIBLE = 2
/** What the scan lets one pixel's removed layers add up to, below INVISIBLE: drawing rounds each layer to whole levels. */
export const SCAN_BUDGET = 1

/**
 * One leaf layer of an artboard, in paint order: whether Compact may remove it, whether it counts as cover, and from
 * when in the animation it shows (seconds; left out is from the start, as an untimed layer). A coverer that starts late
 * covers only layers that start no earlier than it does: what's beneath shows until it comes.
 */
export interface CompactEntry { id: string; candidate: boolean; coverer: boolean; from?: number }

/** What a Compact is aimed at: a group by id, or layers by id (with what they hold). Neither: the whole artboard. */
export interface CompactScope { layer?: string; ids?: string[] }

/** The one undo step a Compact makes. */
export const COMPACT_SUMMARY = (n: number): string => `Compacted: removed ${n} hidden layer${n === 1 ? '' : 's'}`

/** Why the op refuses: the artboard isn't what was scanned. */
export const COMPACT_STALE = 'The design changed while it was being compacted. Run Compact again.'

const effects = (l: Layer): boolean => l.blur !== undefined && fin(l.blur, 0) > 0
const shadowed = (l: Layer): boolean => !!l.shadow || !!l.shadows?.length
const masks = (g: Layer): boolean => g.type === 'group' && (!!g.clip || g.maskMode !== undefined)
const opaque = (l: Layer): boolean => fin(l.opacity, 1) === 1 && (l.blend === undefined || l.blend === 'normal')
const moves = (t: Timing): boolean => !!t.tracks?.length || !!t.text

/**
 * Timing that only shows and hides a layer, or fades it, so that at any moment it draws at most what it draws still:
 * its ink still is the most it could show. Tracks (motion, scale, fill), text effects and entrances that move don't.
 */
export function quietTiming(t: Timing | undefined): boolean {
  if (!t) return true
  return !moves(t) && (t.in === undefined || t.in === 'fade') && (t.out === undefined || t.out === 'fade')
}

/** Timing that changes nothing: the layer is there, still, from the first moment of the animation to the last. */
export function steadyTiming(t: Timing | undefined): boolean {
  return arrivesAt(t) === 0
}

/**
 * When a layer comes to stay: it appears at once (no entrance), never leaves and never moves, from its start on (0 for
 * an untimed one). Undefined when it comes in with an effect, leaves, or moves: then it doesn't count as cover.
 */
export function arrivesAt(t: Timing | undefined): number | undefined {
  if (!t) return 0
  if (moves(t) || t.in !== undefined || t.out !== undefined || t.end !== undefined) return undefined
  return Math.max(0, fin(t.start ?? 0, 0))
}

/**
 * The ids of the layers the artboard's connectors join and its diagrams are made of (each one's group, its nodes,
 * containers and links): Compact never removes them, since moving or deleting them redraws something else.
 */
export function compactProtected(board: Artboard): Set<string> {
  const ids = new Set<string>()
  for (const x of board.diagrams ?? []) {
    if (typeof x.layer === 'string') ids.add(x.layer)
    for (const part of [...(x.nodes ?? []), ...(x.links ?? []), ...(x.containers ?? [])]) if (typeof part?.layer === 'string') ids.add(part.layer)
  }
  const ends = (ls: Layer[]): void => {
    for (const l of ls) {
      if (l.type === 'connector') {
        if (typeof l.from?.layer === 'string') ids.add(l.from.layer)
        if (typeof l.to?.layer === 'string') ids.add(l.to.layer)
      } else if (l.type === 'group') ends(l.children)
    }
  }
  ends(board.layers)
  return ids
}

/**
 * Every leaf (non-group) layer on the artboard, in paint order, bottom first. A **candidate** may be removed: visible
 * and unlocked (in visible, unlocked groups), timed only to show, hide or fade (quietTiming), not an instance or
 * connector, not a group's mask, not a connector end or part of a diagram, with no ancestor group that is animated,
 * blurred or shadowed; and only inside the scope (the whole artboard without one). A **coverer** counts as cover above
 * what it hides: visible, at full opacity with normal blending, still and staying once it comes (arrivesAt) and
 * unblurred, in groups that are all the same, there the whole animation (steadyTiming), and neither clip nor mask.
 * Coverers are judged on the whole artboard, so layers above a group still cover what it holds. A coverer that fades
 * in, leaves or moves covers nothing, and one that starts late covers only what starts no earlier (`from`).
 */
export function compactEntries(design: Design, boardId: string, scope?: CompactScope): CompactEntry[] {
  const board = design.artboards.find(a => a.id === boardId)
  if (!board) return []
  const guarded = compactProtected(board)
  const inScope = scopeIds(board, scope)
  const out: CompactEntry[] = []
  interface Up { shows: boolean; free: boolean; covers: boolean; plain: boolean; scoped: boolean }
  const go = (ls: Layer[], up: Up, maskOwner: Layer | null): void => {
    ls.forEach((l, i) => {
      const shows = up.shows && l.visible !== false
      const free = up.free && l.locked !== true
      const scoped = up.scoped || (inScope?.has(l.id) ?? true)
      const isMask = i === 0 && !!maskOwner
      if (l.type === 'group') {
        const covers = up.covers && opaque(l) && !masks(l) && steadyTiming(l.timing) && !effects(l) && !shadowed(l)
        const plain = up.plain && steadyTiming(l.timing) && !effects(l) && !shadowed(l) && !isMask
        go(l.children, { shows, free, covers, plain, scoped }, masks(l) ? l : null)
        return
      }
      const candidate =
        scoped && shows && free && up.plain && quietTiming(l.timing) && !isMask && l.type !== 'instance' && l.type !== 'connector' && !guarded.has(l.id)
      const arrives = arrivesAt(l.timing)
      const coverer = shows && up.covers && opaque(l) && arrives !== undefined && !effects(l)
      const from = Math.max(0, fin(l.timing?.start ?? 0, 0))
      out.push(from ? { id: l.id, candidate, coverer, from } : { id: l.id, candidate, coverer })
    })
  }
  go(board.layers, { shows: true, free: true, covers: true, plain: true, scoped: !inScope }, null)
  return out
}

/** The ids a scope names directly: the group itself, or the listed ids. Null: the whole artboard. */
function scopeIds(board: Artboard, scope?: CompactScope): Set<string> | null {
  if (!scope) return null
  const ids = new Set<string>()
  if (scope.layer !== undefined) ids.add(scope.layer)
  for (const id of scope.ids ?? []) ids.add(id)
  return scope.layer === undefined && scope.ids === undefined ? null : ids
}

/** The artboard as it is now, as a hash of its layers: what the op checks so it never removes from a changed drawing. */
export function boardFingerprint(board: Artboard): string {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(board.layers)))
}

/** Every layer on the artboard, groups included. */
export function layerCount(board: Artboard): number {
  let n = 0
  const go = (ls: Layer[]): void => {
    for (const l of ls) {
      n++
      if (l.type === 'group') go(l.children)
    }
  }
  go(board.layers)
  return n
}

// ---------- the scan ----------

/** A rectangle of whole pixels, at the scan's scale (2x the artboard). */
export interface PixelRect { x: number; y: number; w: number; h: number }

/** A box in artboard units as the pixels it touches at `scale`: the start floored, the end ceiled, kept on the artboard. */
export function pixelRect(box: Box, boardW: number, boardH: number, scale = 2): PixelRect {
  const W = Math.round(boardW * scale)
  const H = Math.round(boardH * scale)
  const clamp = (v: number, hi: number) => Math.min(hi, Math.max(0, v))
  const ok = [box.x, box.y, box.w, box.h].every(Number.isFinite)
  if (!ok) return { x: 0, y: 0, w: 0, h: 0 }
  const x0 = clamp(Math.floor(box.x * scale), W)
  const y0 = clamp(Math.floor(box.y * scale), H)
  const x1 = clamp(Math.ceil((box.x + box.w) * scale), W)
  const y1 = clamp(Math.ceil((box.y + box.h) * scale), H)
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
}

/**
 * The candidates nothing shows of, in paint order. Walks the layers top first keeping, for each pixel, how much of
 * what lies below still shows through the coverers above (`through`, 1 to 0: an opaque pixel of a coverer makes it 0,
 * one at half alpha halves it), and how much the candidates found hidden there could have shown between them (`spent`,
 * in levels of 255). A candidate is hidden when, at every pixel its ink touches, its ink alpha times what shows through
 * there, added to what's spent, stays within `budget`; then that is spent there, and it covers nothing (it's going). A
 * coverer that isn't hidden lets through only what its alpha leaves. With a budget of 0 only opaque cover hides. `ink`
 * gives a layer's alpha over `rect`, one byte per pixel, row-major; it's asked only for a layer that is a candidate or
 * a coverer, and not for one whose whole rectangle already shows nothing through (nothing it draws could show).
 *
 * In an animation a coverer that starts late (`from`) covers only with its opaque pixels, and only layers that start no
 * earlier: each pixel keeps the earliest start of opaque cover over it (`coverFrom`), and a layer starting then or
 * later shows nothing there. Its see-through pixels count for nothing.
 */
export async function scanHidden(
  entries: CompactEntry[],
  rects: Map<string, PixelRect>,
  size: { w: number; h: number },
  ink: (id: string, rect: PixelRect) => Promise<Uint8Array>,
  budget = SCAN_BUDGET,
  onProgress?: (done: number, total: number) => void
): Promise<string[]> {
  const through = new Float32Array(size.w * size.h).fill(1)
  const spent = new Float32Array(size.w * size.h)
  // a hair over the budget, so float rounding of exactly one level (1/255 through times 255) isn't over it
  const limit = budget + 1e-4
  const coverFrom = new Float32Array(size.w * size.h).fill(Infinity)
  const hidden: string[] = []
  const total = entries.length
  const shut = (r: PixelRect, from: number): boolean => {
    for (let y = r.y; y < r.y + r.h; y++) {
      const row = y * size.w
      for (let x = r.x; x < r.x + r.w; x++) if (through[row + x] > 0 && coverFrom[row + x] > from) return false
    }
    return true
  }
  for (let i = total - 1; i >= 0; i--) {
    const e = entries[i]
    onProgress?.(total - 1 - i, total)
    if (!e.candidate && !e.coverer) continue
    const r = rects.get(e.id) ?? { x: 0, y: 0, w: 0, h: 0 }
    const from = e.from ?? 0
    if (r.w <= 0 || r.h <= 0 || shut(r, from)) {
      if (e.candidate) hidden.push(e.id)
      continue
    }
    const alpha = await ink(e.id, r)
    if (e.candidate) {
      let shows = false
      for (let y = 0; y < r.h && !shows; y++) {
        const row = (r.y + y) * size.w + r.x
        const at = y * r.w
        for (let x = 0; x < r.w; x++) {
          const a = alpha[at + x]
          if (a > 0 && coverFrom[row + x] > from && spent[row + x] + a * through[row + x] > limit) {
            shows = true
            break
          }
        }
      }
      if (!shows) {
        for (let y = 0; y < r.h; y++) {
          const row = (r.y + y) * size.w + r.x
          const at = y * r.w
          for (let x = 0; x < r.w; x++) {
            if (alpha[at + x] > 0 && coverFrom[row + x] > from) spent[row + x] += alpha[at + x] * through[row + x]
          }
        }
        hidden.push(e.id)
        continue
      }
    }
    if (e.coverer) {
      for (let y = 0; y < r.h; y++) {
        const row = (r.y + y) * size.w + r.x
        const at = y * r.w
        for (let x = 0; x < r.w; x++) {
          const a = alpha[at + x]
          if (from > 0) {
            if (a === 255 && from < coverFrom[row + x]) coverFrom[row + x] = from
          } else if (a === 255) through[row + x] = 0
          else if (a > 0) through[row + x] *= 1 - a / 255
        }
      }
    }
  }
  onProgress?.(total, total)
  return hidden.reverse()
}

/**
 * The most any pixel differs between two straight-alpha RGBA drawings of one size, in levels of 255: each channel's
 * color counted as it shows (times its alpha), and alpha itself. Stops early once past `limit`.
 */
export function largestChange(a: Uint8Array, b: Uint8Array, limit = 255): number {
  if (a.length !== b.length) return 255
  let most = 0
  for (let i = 0; i < a.length; i += 4) {
    const aa = a[i + 3]
    const ba = b[i + 3]
    let d = Math.abs(aa - ba)
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a[i + c] * aa - b[i + c] * ba) / 255)
    if (d > most) {
      most = d
      if (most > limit) return most
    }
  }
  return most
}

/**
 * The largest set of `ids` found, by halving, whose removal `same` approves: every id outside it is kept. All of them
 * first; when that fails, each half is narrowed the same way and their union checked once more (else the larger half
 * is kept). `same` is asked at most `maxChecks` times, and a set it wasn't asked about, or refused, is never returned.
 */
export async function safeSubset(ids: string[], same: (remove: string[]) => Promise<boolean>, maxChecks = 32): Promise<string[]> {
  let checks = 0
  const ask = async (set: string[]): Promise<boolean | null> => {
    if (checks >= maxChecks) return null
    checks++
    return same(set)
  }
  const go = async (set: string[]): Promise<string[]> => {
    if (!set.length) return []
    const ok = await ask(set)
    if (ok) return set
    if (ok === null || set.length === 1) return []
    const mid = set.length >> 1
    const a = await go(set.slice(0, mid))
    const b = await go(set.slice(mid))
    if (!a.length || !b.length) return a.length ? a : b
    if (await ask([...a, ...b])) return [...a, ...b]
    return a.length >= b.length ? a : b
  }
  return go(ids)
}

// ---------- the report ----------

/** What a Compact saved (or would save, on a dry run), as measured. */
export interface CompactReport {
  removed: number
  /** layers the scan found hidden but the check kept, since removing them changed the drawing where it shows */
  kept: number
  layers: { before: number; after: number }
  /** the .gdesign as saved, before and after */
  fileBytes: { before: number; after: number }
  /** the design model and the canvas drawing the editor holds for the artboard, before and after */
  memoryBytes: { before: number; after: number }
  /** the most any pixel changed, in levels of 255 (at most INVISIBLE), still and at every moment checked */
  change: number
  /** the moments of the animation, in seconds, checked as well as the still drawing (none when nothing is timed) */
  moments: number[]
  dryRun: boolean
  /** how long finding them (scan) and checking the drawing (check) took, and how many layers' ink the scan drew */
  timing?: { scanSeconds: number; checkSeconds: number; inked: number }
}

const mb = (bytes: number, digits: number): string => `${(bytes / (1024 * 1024)).toFixed(digits)} MB`

/** The report as one line, as the CLI and the editor's notice say it. */
export function compactLine(r: CompactReport): string {
  if (!r.removed) {
    return r.kept
      ? `Nothing to remove: the ${r.kept.toLocaleString('en-US')} layer${r.kept === 1 ? '' : 's'} that looked hidden showed after all, so they were kept.`
      : 'Nothing to remove: every layer shows.'
  }
  const kept = r.kept ? `, and kept ${r.kept.toLocaleString('en-US')} that showed after all` : ''
  const still = r.change === 0 ? 'The drawing compares identical' : `No pixel changes by more than ${r.change} of 255 levels`
  const moving = r.moments.length ? `, still or at any of ${r.moments.length} moment${r.moments.length === 1 ? '' : 's'} of the animation` : ''
  return (
    `${r.dryRun ? 'Would remove' : 'Removed'} ${r.removed.toLocaleString('en-US')} of ${r.layers.before.toLocaleString('en-US')} ` +
    `layers that nothing showed of${kept}. File ${mb(r.fileBytes.before, 2)} -> ${mb(r.fileBytes.after, 2)}. ` +
    `Memory ${mb(r.memoryBytes.before, 1)} -> ${mb(r.memoryBytes.after, 1)}. ${still}${moving}.`
  )
}
