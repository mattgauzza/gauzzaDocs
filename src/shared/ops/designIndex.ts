import { doneOf, isDraft, isFit, markFit, peek, versionOf } from '../design/draft'
import { type Box, boxOf, fin, transformedBounds, union } from '../design/geometry'
import type { Artboard, Layer } from '../design/types'

// Finding layers on a drafted artboard, naming new ones, and fitting groups to what they hold, at the cost of what an
// edit changes. An index of the board (by id, by name, and the highest "<Type> <n>" number taken) is built from what
// the draft reads as now, without making drafts of every layer; an add updates it. Anything else that can move, add or
// rename layers makes the next lookup build it again (the draft counts such writes, and each op in a batch other than
// add forgets it). An index still current when the edit finishes is handed to the artboard it finished as, so the next
// edit of that artboard starts from it instead of building it again.

/** How many layers boundsOf has measured, for tests that check an edit doesn't re-measure what it didn't touch. */
export const measured = { boundsOf: 0 }

/** Where a layer draws, as an upright box: its box after its own rotation and scale. */
export const boundsOf = (l: Layer): Box => {
  measured.boundsOf++
  return transformedBounds(boxOf(l), l)
}
export const boundsOfLayers = (ls: Layer[]): Box => ls.map(boundsOf).reduce((a, b) => union(a, b))

interface Entry {
  id: unknown
  name: unknown
  parent: Entry | null
  depth: number
  group: boolean
  /** where it was in its list when indexed (a hint: inserts before it move it) */
  pos: number
}

interface BoardIndex {
  version: number
  epoch: number
  byId: Map<unknown, Entry[]>
  byName: Map<unknown, Entry[]>
  /** the highest n in a name "<base> <n>", by base */
  numbers: Map<string, number>
}

const INDEXES = new WeakMap<object, BoardIndex>()
let epoch = 0

/**
 * Indexes handed on to the artboard an edit finished as (ids are unique in a design, so entries find their layers by
 * id). The next edit takes one over, so an index is only ever changed by the one edit that holds it.
 */
const CARRIED = new WeakMap<Artboard, BoardIndex>()

const idOf = (v: unknown): unknown => (peek(v) as Layer | null)?.id

/** The drafted artboards of a design draft (the ones an op has read), taken before the draft is finished. */
export function draftedBoards(design: unknown): Artboard[] {
  const boards = peek((peek(design) as { artboards?: unknown }).artboards)
  return Array.isArray(boards) ? boards.filter(isDraft) : []
}

/**
 * Starts an edit's draft from the indexes its artboards were handed (before the op writes anything): each artboard
 * that has one is drafted and takes it over.
 */
export function takeIndexes(design: { artboards: Artboard[] }): void {
  const boards = peek(design.artboards)
  for (let i = 0; i < boards.length; i++) {
    const idx = CARRIED.get(boards[i])
    if (!idx) continue
    CARRIED.delete(boards[i])
    const board = design.artboards[i]
    idx.version = versionOf(board)
    idx.epoch = epoch
    INDEXES.set(board, idx)
  }
}

/**
 * Hands each index still current at the end of an edit to the artboard its draft finished as: `boards` are the
 * edit's drafted artboards (draftedBoards), and the draft has been finished since.
 */
export function handIndexes(boards: Artboard[]): void {
  for (const board of boards) {
    const idx = INDEXES.get(board)
    if (!idx || idx.version !== versionOf(board) || idx.epoch !== epoch) continue
    const done = doneOf(board)
    if (done) CARRIED.set(done as Artboard, idx)
  }
}

/** Forgets every index, after an op that may have changed layers in ways the draft doesn't count. */
export function forgetIndexes(): void {
  epoch++
}

const NUMBERED = /^([\s\S]*) (\d+)$/

function note(idx: BoardIndex, e: Entry): void {
  const add = (m: Map<unknown, Entry[]>, k: unknown) => {
    const list = m.get(k)
    if (list) list.push(e)
    else m.set(k, [e])
  }
  add(idx.byId, e.id)
  add(idx.byName, e.name)
  if (typeof e.name === 'string') {
    const m = NUMBERED.exec(e.name)
    if (m) idx.numbers.set(m[1], Math.max(idx.numbers.get(m[1]) ?? 0, Number(m[2])))
  }
}

/** Indexes `list` (a draft or plain) and what its groups hold, as entries under `parent`. */
function noteList(idx: BoardIndex, list: unknown, parent: Entry | null, depth: number): void {
  const raw = peek(list) as unknown[]
  if (!Array.isArray(raw)) return
  for (let pos = 0; pos < raw.length; pos++) {
    const el = raw[pos]
    const l = peek(el) as Layer
    if (!l || typeof l !== 'object') continue
    const e: Entry = { id: l.id, name: l.name, parent, depth, pos, group: l.type === 'group' }
    note(idx, e)
    if (l.type === 'group') noteList(idx, l.children, e, depth + 1)
  }
}

/** The board's index, built again when the draft says layers moved, came or went, or were renamed since. */
function indexOf(board: Artboard): BoardIndex | null {
  if (!isDraft(board)) return null
  const version = versionOf(board)
  const known = INDEXES.get(board)
  if (known && known.version === version && known.epoch === epoch) return known
  const idx: BoardIndex = { version, epoch, byId: new Map(), byName: new Map(), numbers: new Map() }
  noteList(idx, peek(board).layers, null, 1)
  INDEXES.set(board, idx)
  return idx
}

/** The draft of an indexed layer, found from the board down; null when the index no longer matches the board. */
function resolve(board: Artboard, entry: Entry): Layer | null {
  const chain: Entry[] = []
  for (let e: Entry | null = entry; e; e = e.parent) chain.unshift(e)
  let list: Layer[] = board.layers
  let node: Layer | null = null
  for (const e of chain) {
    const raw = peek(list)
    if (!Array.isArray(raw)) return null
    let i = e.pos
    if (!(i < raw.length && idOf(raw[i]) === e.id)) {
      i = -1
      for (let k = 0; k < raw.length; k++) {
        if (idOf(raw[k]) === e.id) {
          i = k
          break
        }
      }
      if (i < 0) return null
      e.pos = i
    }
    node = list[i]
    if (e !== entry) {
      if (node.type !== 'group') return null
      list = node.children
    }
  }
  const now = peek(node) as Layer | null
  return now && now.id === entry.id && now.name === entry.name ? node : null
}

const pathOf = (e: Entry): unknown[] => {
  const names: unknown[] = []
  for (let x: Entry | null = e; x; x = x.parent) names.unshift(x.name)
  return names
}

/**
 * The one layer on a drafted board that `ref` names (as hits finds it: by id, else name, else Group/Child path), or
 * null when that takes the full walk: no draft, several or none found, or the index no longer matching the board.
 */
export function oneHit(board: Artboard, ref: string): Layer | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    const idx = indexOf(board)
    if (!idx) return null
    let found = idx.byId.get(ref) ?? idx.byName.get(ref)
    if (!found?.length && ref.includes('/')) {
      const want = ref.split('/')
      found = (idx.byName.get(want[want.length - 1]) ?? []).filter(e => {
        if (e.depth !== want.length) return false
        const names = pathOf(e)
        return names.every((n, i) => n === want[i])
      })
    }
    if (!found || found.length !== 1) return null
    const layer = resolve(board, found[0])
    if (layer) return layer
    // the board changed in a way the index didn't see: build it again once
    INDEXES.delete(board)
  }
  return null
}

/** The next free "<base> <n>" on a drafted board, or null when it isn't a draft. */
export function nextNumber(board: Artboard, base: string): number | null {
  const idx = indexOf(board)
  return idx ? (idx.numbers.get(base) ?? 0) + 1 : null
}

const turned = (l: Layer): boolean => !!fin(l.rotation, 0) || fin(l.scaleX, 1) !== 1 || fin(l.scaleY, 1) !== 1

/** Fits a group's box to its children (refit's rule: not when it's rotated or scaled, or empty). */
function fitGroup(g: Layer): void {
  const raw = peek(g) as Layer
  if (raw.type !== 'group' || turned(raw)) return
  const kids = peek(raw.children)
  if (!Array.isArray(kids) || !kids.length) return
  const b = boundsOfLayers(kids.map(k => peek(k)))
  Object.assign(g, { x: b.x, y: b.y, width: b.w, height: b.h })
  markFit(g)
}

/**
 * refit on a drafted board: fits every group holding one of `ids` (and the groups themselves) once, innermost first,
 * finding them by the index. False when the board isn't a draft or the index doesn't match it (refit walks instead).
 */
export function refitIndexed(board: Artboard, ids: Set<string>): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    const idx = indexOf(board)
    if (!idx) return false
    const groups = new Set<Entry>()
    for (const id of ids) {
      for (const e of idx.byId.get(id) ?? []) for (let g: Entry | null = e.group ? e : e.parent; g; g = g.parent) groups.add(g)
    }
    const order = [...groups].sort((a, b) => b.depth - a.depth)
    const nodes = order.map(e => resolve(board, e))
    if (nodes.every(n => n)) {
      for (const n of nodes) fitGroup(n!)
      return true
    }
    INDEXES.delete(board)
  }
  return false
}

/**
 * Puts a new layer into `parent` (a group draft, or the top of the board) at `at`, and fits the groups now holding it:
 * a group whose box was fitted grows by the new layer's bounds when it goes in last (what refit would make of it, to
 * the bit); otherwise it's fitted again, as are the groups around it. The index learns the layer.
 */
export function addLayer(board: Artboard, layer: Layer, parent: Layer | null, at: number, refit: (board: Artboard, ids: Set<string>) => void): void {
  const into = parent?.type === 'group' ? parent.children : board.layers
  const count = peek(into).length
  const pos = Math.min(at, count)
  // whether the group's box was what its children drew, read before the insert (a write forgets it)
  const grow = !!parent && count > 0 && pos === count && isFit(parent)
  const idx = indexOf(board)
  into.splice(pos, 0, layer)
  if (layer.type === 'group' && layer.children?.length && !turned(layer)) {
    const b = boundsOfLayers(layer.children)
    Object.assign(layer, { x: b.x, y: b.y, width: b.w, height: b.h })
  }
  let parentEntry: Entry | null = null
  if (idx && parent) {
    const found = idx.byId.get(peek(parent).id) ?? []
    parentEntry = found.length === 1 ? found[0] : null
  }
  if (idx && (!parent || parentEntry)) {
    const e: Entry = { id: layer.id, name: layer.name, parent: parentEntry, depth: (parentEntry?.depth ?? 0) + 1, pos, group: layer.type === 'group' }
    note(idx, e)
    if (layer.type === 'group') noteList(idx, layer.children, e, e.depth + 1)
    // the insert was this add's own change, which the index now holds
    idx.version = versionOf(board)
  }
  if (!parent) return
  if (grow && !turned(peek(parent))) {
    const g = peek(parent) as Layer
    const b = union({ x: g.x, y: g.y, w: g.width, h: g.height }, boundsOf(layer))
    Object.assign(parent, { x: b.x, y: b.y, width: b.w, height: b.h })
    markFit(parent)
  } else fitGroup(parent)
  // the groups around it: fitted again, found by the index (or by refit's walk when it doesn't match)
  if (parentEntry) {
    const outer: Layer[] = []
    for (let e = parentEntry.parent; e; e = e.parent) {
      const n = resolve(board, e)
      if (!n) return refit(board, new Set([peek(parent).id]))
      outer.push(n)
    }
    for (const n of outer) fitGroup(n)
  } else refit(board, new Set([peek(parent).id]))
}
