import { type Box, fin } from './geometry'
import { sha256Hex } from './sha256'
import type { Artboard, Design, Layer } from './types'

// Compact: finding the layers nothing shows of (strokes later strokes cover completely), so they can go as one undo
// step. These are the rules and the scan, pure and testable without a window: the hidden look window draws each layer's
// ink (renderer/src/look/compactRun.ts) and checks the drawing compares identical before anything is removed, and the
// `compact` op (ops/design.ts) removes what it was given, refusing when the artboard changed since the scan.

/** One leaf layer of an artboard, in paint order: whether Compact may remove it, and whether it counts as cover. */
export interface CompactEntry { id: string; candidate: boolean; coverer: boolean }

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
 * and unlocked (in visible, unlocked groups), with no animation timing, not an instance or connector, not a group's
 * mask, not a connector end or part of a diagram, with no ancestor group that is timed, blurred or shadowed; and only
 * inside the scope (the whole artboard without one). A **coverer** counts as cover above what it hides: visible, at
 * full opacity with normal blending, untimed and unblurred, in groups that are all the same and neither clip nor mask.
 * Coverers are judged on the whole artboard, so layers above a group still cover what it holds.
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
        const covers = up.covers && opaque(l) && !masks(l) && !l.timing && !effects(l) && !shadowed(l)
        const plain = up.plain && !l.timing && !effects(l) && !shadowed(l) && !isMask
        go(l.children, { shows, free, covers, plain, scoped }, masks(l) ? l : null)
        return
      }
      const candidate =
        scoped && shows && free && up.plain && !l.timing && !isMask && l.type !== 'instance' && l.type !== 'connector' && !guarded.has(l.id)
      const coverer = shows && up.covers && opaque(l) && !l.timing && !effects(l)
      out.push({ id: l.id, candidate, coverer })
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
 * The candidates nothing shows of, in paint order. Walks the layers top first keeping a mask of the pixels opaque ink
 * above has covered: a candidate is hidden when every pixel its ink touches (alpha above 0) is covered, and a coverer
 * that isn't hidden adds its fully opaque pixels (alpha 255). Only those count: paint that is opaque only where several
 * grainy strokes stack (Bristle) doesn't composite to exactly the same bytes, so it never counts as cover. `ink` gives
 * a layer's alpha over `rect`, one byte per pixel, row-major; it's asked only for a layer that is a candidate or a
 * coverer, and not for one whose whole rectangle is covered already (nothing it draws could show).
 */
export async function scanHidden(
  entries: CompactEntry[],
  rects: Map<string, PixelRect>,
  size: { w: number; h: number },
  ink: (id: string, rect: PixelRect) => Promise<Uint8Array>,
  onProgress?: (done: number, total: number) => void
): Promise<string[]> {
  const mask = new Uint8Array(size.w * size.h)
  const covered = (i: number): boolean => mask[i] === 1
  const hidden: string[] = []
  const total = entries.length
  const allCovered = (r: PixelRect): boolean => {
    for (let y = r.y; y < r.y + r.h; y++) {
      const row = y * size.w
      for (let x = r.x; x < r.x + r.w; x++) if (!covered(row + x)) return false
    }
    return true
  }
  for (let i = total - 1; i >= 0; i--) {
    const e = entries[i]
    onProgress?.(total - 1 - i, total)
    if (!e.candidate && !e.coverer) continue
    const r = rects.get(e.id) ?? { x: 0, y: 0, w: 0, h: 0 }
    if (r.w <= 0 || r.h <= 0 || allCovered(r)) {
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
          if (alpha[at + x] > 0 && !covered(row + x)) {
            shows = true
            break
          }
        }
      }
      if (!shows) {
        hidden.push(e.id)
        continue
      }
    }
    if (e.coverer) {
      for (let y = 0; y < r.h; y++) {
        const row = (r.y + y) * size.w + r.x
        const at = y * r.w
        for (let x = 0; x < r.w; x++) if (alpha[at + x] === 255) mask[row + x] = 1
      }
    }
  }
  onProgress?.(total, total)
  return hidden.reverse()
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
  /** layers the scan found hidden but the exact check kept, since removing them changed the drawing */
  kept: number
  layers: { before: number; after: number }
  /** the .gdesign as saved, before and after */
  fileBytes: { before: number; after: number }
  /** the design model and the canvas drawing the editor holds for the artboard, before and after */
  memoryBytes: { before: number; after: number }
  identical: true
  dryRun: boolean
  /** how long finding them (scan) and checking the drawing (check) took, and how many layers' ink the scan drew */
  timing?: { scanSeconds: number; checkSeconds: number; inked: number }
}

const mb = (bytes: number, digits: number): string => `${(bytes / (1024 * 1024)).toFixed(digits)} MB`

/** The report as one line, as the CLI and the editor's notice say it. */
export function compactLine(r: CompactReport): string {
  if (!r.removed) {
    return r.kept
      ? `Nothing to remove: the ${r.kept.toLocaleString('en-US')} layer${r.kept === 1 ? '' : 's'} that looked hidden changed the drawing, so they were kept.`
      : 'Nothing to remove: every layer shows.'
  }
  const kept = r.kept ? `, and kept ${r.kept.toLocaleString('en-US')} that changed the drawing` : ''
  return (
    `${r.dryRun ? 'Would remove' : 'Removed'} ${r.removed.toLocaleString('en-US')} of ${r.layers.before.toLocaleString('en-US')} ` +
    `layers that nothing showed of${kept}. File ${mb(r.fileBytes.before, 2)} -> ${mb(r.fileBytes.after, 2)}. ` +
    `Memory ${mb(r.memoryBytes.before, 1)} -> ${mb(r.memoryBytes.after, 1)}. The drawing compares identical.`
  )
}
