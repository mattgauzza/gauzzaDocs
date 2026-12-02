import { doneOf, isDraft, isFit, logOf, markFit, peek, settledIn, versionOf, within } from '../design/draft'
import { type Box, boxOf, fin, transformedBounds, union } from '../design/geometry'
import type { Artboard, Layer } from '../design/types'

// Finding layers on a drafted artboard, naming new ones, and fitting groups to what they hold, at the cost of what an
// edit changes. An index of the board (by id, by name, and the "<Type> <n>" numbers taken) is built from what the draft
// reads as now, without making drafts of every layer, and then follows the draft's log of what writes did to layer
// lists and names (a layer in, out, or renamed). A write it can't follow (an id or type changed, a whole list replaced,
// or an op that wrote straight to objects it made: forgetIndexes) makes the next lookup build it again. An index still
// current when the edit finishes is handed to the artboard it finished as, so the next edit of that artboard starts
// from it instead of building it again. Every layer an index finds is checked against the board (resolve).

/**
 * How many layers boundsOf has measured, and how many places in layer lists the index looked at to find a layer that
 * moved (scanned), for tests that check an edit doesn't go over what it didn't touch.
 */
export const measured = { boundsOf: 0, scanned: 0 }

/** Where a layer draws, as an upright box: its box after its own rotation and scale. */
export const boundsOf = (l: Layer): Box => {
  measured.boundsOf++
  return transformedBounds(boxOf(l), l)
}
/**
 * The layers' boundsOf folded together with union, first to last: the very same arithmetic (so the same box to the
 * bit), done on numbers instead of boxes and corner lists, since fitting a group measures every layer it holds.
 */
export function boundsOfLayers(ls: Layer[]): Box {
  if (!ls.length) throw new TypeError('Reduce of empty array with no initial value')
  const st = new Float64Array(4)
  foldRun(ls, 0, ls.length, st, false)
  return { x: st[0], y: st[1], w: st[2], h: st[3] }
}

/**
 * boundsOfLayers' fold over `ls[from..to)`, going on from the state in `st` (x, y, w, h: the fold of the first `from`
 * layers; nothing when `from` is 0), and left there. `drafts`: the list may hold drafts, each measured as it reads now.
 */
function foldRun(ls: readonly unknown[], from: number, to: number, st: Float64Array, drafts: boolean): void {
  let x = st[0], y = st[1], w = st[2], h = st[3]
  for (let i = from; i < to; i++) {
    const l = (drafts ? peek(ls[i]) : ls[i]) as Layer
    measured.boundsOf++
    // boxOf(l), and transformedBounds of it: its corners turned and scaled about its center, as an upright box
    let bx = fin(l.x, 0), by = fin(l.y, 0), bw = fin(l.width, 0), bh = fin(l.height, 0)
    if (bw < 0) [bx, bw] = [bx + bw, -bw]
    if (bh < 0) [by, bh] = [by + bh, -bh]
    const cx = bx + bw / 2
    const cy = by + bh / 2
    const sx = fin(l.scaleX, 1)
    const sy = fin(l.scaleY, 1)
    const r = (fin(l.rotation, 0) * Math.PI) / 180
    // unturned (r is 0 or -0): Math.cos gives exactly 1 and Math.sin gives r itself, so the same numbers without the calls
    const cos = r === 0 ? 1 : Math.cos(r)
    const sin = r === 0 ? r : Math.sin(r)
    const x0 = (bx - cx) * sx, x1 = (bx + bw - cx) * sx
    const y0 = (by - cy) * sy, y1 = (by + bh - cy) * sy
    // the corners in transformedBounds' order: (x0, y0), (x1, y0), (x0, y1), (x1, y1)
    const p0 = cx + x0 * cos - y0 * sin, q0 = cy + x0 * sin + y0 * cos
    const p1 = cx + x1 * cos - y0 * sin, q1 = cy + x1 * sin + y0 * cos
    const p2 = cx + x0 * cos - y1 * sin, q2 = cy + x0 * sin + y1 * cos
    const p3 = cx + x1 * cos - y1 * sin, q3 = cy + x1 * sin + y1 * cos
    const lx = Math.min(p0, p1, p2, p3)
    const ly = Math.min(q0, q1, q2, q3)
    const lw = Math.max(p0, p1, p2, p3) - lx
    const lh = Math.max(q0, q1, q2, q3) - ly
    if (i === 0) {
      x = lx, y = ly, w = lw, h = lh
      continue
    }
    // union: the bounds of both boxes' corners
    const ax = x, ay = y, ar = x + w, ab = y + h, br = lx + lw, bb = ly + lh
    x = Math.min(ax, ar, lx, br)
    y = Math.min(ay, ab, ly, bb)
    w = Math.max(ax, ar, lx, br) - x
    h = Math.max(ay, ab, ly, bb) - y
  }
  st[0] = x, st[1] = y, st[2] = w, st[3] = h
}

/**
 * What a group's last fit folded, so the next fit of it folds only from where its children changed. The fold is the
 * same function of the same layers: where the new list's fold has the old one's state after the same layer, and the
 * same layers follow to the end, it ends where the old one ended, to the bit.
 */
interface Folded {
  /** the children folded: each a layer of a design as it was (settledIn: never written again), or null */
  items: unknown[]
  /** where states were kept, ascending: states[4k..4k+3] is the fold of the first at[k] children (at[k] > 0) */
  at: number[]
  states: number[]
  box: Box
}

/** The last few groups fitted, by id (what's kept is used only where the layers are the very same objects). */
const FOLDED = new Map<unknown, Folded>()
const FOLDS_KEPT = 32
/** How many children apart a fit keeps the fold's state. */
const EVERY = 64
const sameState = (st: Float64Array, s: number[], k: number): boolean =>
  Object.is(st[0], s[4 * k]) && Object.is(st[1], s[4 * k + 1]) && Object.is(st[2], s[4 * k + 2]) && Object.is(st[3], s[4 * k + 3])

/**
 * boundsOfLayers of a group draft's children (`kids`, which may hold drafts), folding only what changed since the
 * group's last fit (FOLDED): from the last state kept before the first child that differs, until the fold has the last
 * fit's state after a child the two share from there to the end. Keeps this fit for the next.
 */
function refold(owner: Layer, id: unknown, kids: readonly unknown[]): Box {
  const n = kids.length
  const old = FOLDED.get(id)
  const st = new Float64Array(4)
  const at: number[] = []
  const states: number[] = []
  let start = 0
  let pre = 0
  let suf = 0
  let shift = 0
  // the old state to meet next: the first kept in the shared tail, at old place = new place + shift
  let meet = 0
  if (old) {
    const m = old.items.length
    const lim = Math.min(n, m)
    while (pre < lim && kids[pre] === old.items[pre]) pre++
    while (suf < lim - pre && kids[n - 1 - suf] === old.items[m - 1 - suf]) suf++
    shift = m - n
    // the old states within the shared head hold for this list too
    let kept = 0
    while (kept < old.at.length && old.at[kept] <= pre) kept++
    if (kept) {
      start = old.at[kept - 1]
      for (let c = 0; c < 4; c++) st[c] = old.states[4 * (kept - 1) + c]
      at.push(...old.at.slice(0, kept))
      states.push(...old.states.slice(0, 4 * kept))
    }
    meet = kept
    while (meet < old.at.length && old.at[meet] - shift < Math.max(n - suf, start + 1)) meet++
  }
  let met = -1
  let keep = start + EVERY
  let i = start
  while (i < n) {
    if (old && meet < old.at.length && old.at[meet] - shift === i) {
      if (sameState(st, old.states, meet)) {
        met = meet
        break
      }
      meet++
    }
    if (i === keep) {
      at.push(i)
      states.push(st[0], st[1], st[2], st[3])
      keep += EVERY
    }
    let stop = Math.min(n, keep)
    if (old && meet < old.at.length) stop = Math.min(stop, old.at[meet] - shift)
    foldRun(kids, i, stop, st, true)
    i = stop
  }
  let box: Box
  if (old && met >= 0) {
    box = old.box
    for (let k = met; k < old.at.length; k++) {
      at.push(old.at[k] - shift)
      states.push(old.states[4 * k], old.states[4 * k + 1], old.states[4 * k + 2], old.states[4 * k + 3])
    }
  } else box = { x: st[0], y: st[1], w: st[2], h: st[3] }
  // what was folded: the shared head and tail as the old fit had them (the same objects), the rest each checked
  const items = new Array<unknown>(n)
  for (let k = 0; k < pre; k++) items[k] = old!.items[k]
  for (let k = pre; k < n - suf; k++) items[k] = settledIn(owner, kids[k]) ? kids[k] : null
  for (let k = n - suf; k < n; k++) items[k] = old!.items[k + shift]
  FOLDED.delete(id)
  FOLDED.set(id, { items, at, states, box })
  if (FOLDED.size > FOLDS_KEPT) FOLDED.delete(FOLDED.keys().next().value)
  return box
}

interface Entry {
  id: unknown
  name: unknown
  parent: Entry | null
  group: boolean
  /** where it was in its list when indexed (a hint: inserts before it move it) */
  pos: number
  /** taken out of its list and not put back: it has left the maps, and nothing under it resolves */
  out?: boolean
}

interface BoardIndex {
  version: number
  epoch: number
  /** how much of the draft's layer log (logOf) the index has followed */
  logAt: number
  byId: Map<unknown, Entry[]>
  byName: Map<unknown, Entry[]>
  /** the names "<base> <n>" there are, by base: how many of each n, and the highest (null: count it again) */
  numbers: Map<string, { counts: Map<number, number>; top: number | null }>
  /** entries taken out, by id, so a layer moved elsewhere goes back in as the same entry (with those under it) */
  taken: Map<unknown, Entry>
}

/** How many times a board's index was built by walking the board, for tests that check an edit doesn't rebuild it. */
export const indexed = { builds: 0 }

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
    idx.logAt = logOf(board).length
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
    if (!idx || idx.version !== versionOf(board) || idx.epoch !== epoch || !follow(idx, board)) continue
    const done = doneOf(board)
    if (!done) continue
    idx.taken.clear()
    CARRIED.set(done as Artboard, idx)
  }
}

/** Forgets every index, after an op that may have changed layers in ways the draft doesn't see. */
export function forgetIndexes(): void {
  epoch++
}

const NUMBERED = /^([\s\S]*) (\d+)$/

function count(idx: BoardIndex, name: unknown, by: 1 | -1): void {
  if (typeof name !== 'string') return
  const m = NUMBERED.exec(name)
  if (!m) return
  let taken = idx.numbers.get(m[1])
  if (!taken) idx.numbers.set(m[1], (taken = { counts: new Map(), top: 0 }))
  const n = Number(m[2])
  const now = (taken.counts.get(n) ?? 0) + by
  if (now > 0) taken.counts.set(n, now)
  else taken.counts.delete(n)
  if (by > 0 && taken.top !== null && n > taken.top) taken.top = n
  if (by < 0 && now <= 0 && n === taken.top) taken.top = null
}

/** The highest n taken in "<base> <n>", or 0. */
function topNumber(idx: BoardIndex, base: string): number {
  const taken = idx.numbers.get(base)
  if (!taken) return 0
  if (taken.top === null) {
    taken.top = 0
    for (const n of taken.counts.keys()) if (n > taken.top) taken.top = n
  }
  return taken.top
}

const listAdd = (m: Map<unknown, Entry[]>, k: unknown, e: Entry): void => {
  const list = m.get(k)
  if (list) list.push(e)
  else m.set(k, [e])
}
const listDrop = (m: Map<unknown, Entry[]>, k: unknown, e: Entry): void => {
  const list = m.get(k)
  if (!list) return
  const i = list.indexOf(e)
  if (i >= 0) list.splice(i, 1)
  if (!list.length) m.delete(k)
}

function note(idx: BoardIndex, e: Entry): void {
  listAdd(idx.byId, e.id, e)
  listAdd(idx.byName, e.name, e)
  count(idx, e.name, 1)
}

function unnote(idx: BoardIndex, e: Entry): void {
  listDrop(idx.byId, e.id, e)
  listDrop(idx.byName, e.name, e)
  count(idx, e.name, -1)
}

/** Indexes `list` (a draft or plain) and what its groups hold, as entries under `parent`. */
function noteList(idx: BoardIndex, list: unknown, parent: Entry | null): void {
  const raw = peek(list) as unknown[]
  if (!Array.isArray(raw)) return
  for (let pos = 0; pos < raw.length; pos++) noteLayer(idx, raw[pos], parent, pos)
}

/** Indexes one layer (a draft or plain) and what it holds, under `parent`. */
function noteLayer(idx: BoardIndex, el: unknown, parent: Entry | null, pos: number): Entry | null {
  const l = peek(el) as Layer
  if (!l || typeof l !== 'object') return null
  const e: Entry = { id: l.id, name: l.name, parent, pos, group: l.type === 'group' }
  note(idx, e)
  if (l.type === 'group') noteList(idx, l.children, e)
  return e
}

/** The entry for a layer by its id, when there's exactly one. */
function entryOf(idx: BoardIndex, id: unknown): Entry | null {
  const found = idx.byId.get(id)
  return found?.length === 1 ? found[0] : null
}

/**
 * Brings the index up to what the draft's writes since did to the board's layers (logOf): a layer taken out leaves the
 * maps; one put in goes in under the group (or board) now holding it, as the entry it had when it was taken out (so
 * what it holds comes with it), else indexed with what it holds; a rename moves its name. False when a write can't be
 * followed, and the index is built again.
 */
function follow(idx: BoardIndex, board: Artboard): boolean {
  const log = logOf(board)
  for (; idx.logAt < log.length; idx.logAt++) {
    const ev = log[idx.logAt]
    const id = idOf(ev.item)
    if (ev.kind === 'out') {
      const e = entryOf(idx, id)
      if (e) takeOut(idx, ev.item, e)
    } else if (ev.kind === 'name') {
      const e = entryOf(idx, id)
      if (!e) continue
      const name = (peek(ev.item) as Layer).name
      listDrop(idx.byName, e.name, e)
      count(idx, e.name, -1)
      e.name = name
      listAdd(idx.byName, name, e)
      count(idx, name, 1)
    } else {
      // only lists on this board: the board's own, or a group's on it
      const owner = ev.owner
      if (owner !== board && !within(owner, board)) {
        idx.taken.delete(id)
        continue
      }
      let parent: Entry | null = null
      if (owner !== board) {
        parent = entryOf(idx, idOf(owner))
        if (!parent) return false
      }
      // ids are unique in a design: one already indexed is this layer, noted with a new group holding it, or the index
      // has lost track
      const known = idx.byId.get(id)
      if (known?.length) {
        if (known.length === 1 && known[0].parent === parent) continue
        return false
      }
      const was = idx.taken.get(id)
      if (was) putIn(idx, ev.item, parent, was)
      else noteLayer(idx, ev.item, parent, 0)
    }
  }
  return true
}

/** Takes a layer's entry, and those of what it holds, out of the maps, kept by id for a move to put back. */
function takeOut(idx: BoardIndex, item: unknown, e: Entry): void {
  unnote(idx, e)
  e.out = true
  idx.taken.set(e.id, e)
  if (!e.group) return
  const kids = peek((peek(item) as { children?: unknown }).children)
  if (!Array.isArray(kids)) return
  for (const k of kids) {
    const ke = entryOf(idx, idOf(k))
    if (ke && ke.parent === e) takeOut(idx, k, ke)
  }
}

/** Puts a taken-out entry back under `parent`, and what the layer holds now (as its old entries where there are some). */
function putIn(idx: BoardIndex, item: unknown, parent: Entry | null, e: Entry): void {
  idx.taken.delete(e.id)
  e.out = false
  e.parent = parent
  note(idx, e)
  if (!e.group) return
  const kids = peek((peek(item) as { children?: unknown }).children)
  if (!Array.isArray(kids)) return
  for (let pos = 0; pos < kids.length; pos++) {
    const k = kids[pos]
    const was = idx.taken.get(idOf(k))
    if (was) putIn(idx, k, e, was)
    else if (!idx.byId.get(idOf(k))?.length) noteLayer(idx, k, e, pos)
  }
}

/** The board's index, built when there's none, or when a write it can't follow came since. */
function indexOf(board: Artboard): BoardIndex | null {
  if (!isDraft(board)) return null
  const version = versionOf(board)
  const known = INDEXES.get(board)
  if (known && known.version === version && known.epoch === epoch && follow(known, board)) return known
  const idx: BoardIndex = {
    version, epoch, logAt: logOf(board).length, byId: new Map(), byName: new Map(), numbers: new Map(), taken: new Map()
  }
  indexed.builds++
  noteList(idx, peek(board).layers, null)
  INDEXES.set(board, idx)
  return idx
}

interface Place { list: Layer[]; index: number; parent: Layer | null; layer: Layer }

/** Where an indexed layer is, found from the board down (as drafts); null when the index no longer matches the board. */
function placeOf(board: Artboard, entry: Entry): Place | null {
  const chain: Entry[] = []
  for (let e: Entry | null = entry; e; e = e.parent) chain.unshift(e)
  let list: Layer[] = board.layers
  let parent: Layer | null = null
  for (const e of chain) {
    if (e.out) return null
    const raw = peek(list)
    if (!Array.isArray(raw)) return null
    let i = e.pos
    if (!(i < raw.length && idOf(raw[i]) === e.id)) {
      i = near(raw, e.id, e.pos)
      if (i < 0) return null
      e.pos = i
    }
    const node = list[i]
    if (e === entry) {
      const now = peek(node) as Layer | null
      return now && now.id === entry.id && now.name === entry.name ? { list, index: i, parent, layer: node } : null
    }
    if (node.type !== 'group') return null
    parent = node
    list = node.children
  }
  return null
}

/**
 * Where the layer with id `id` is in `raw`, looked for outward from `pos`, where it was: layers taken out or put in
 * before it shift it by as many places, so it's found in as many steps as it moved, not by reading the list from the top.
 */
function near(raw: unknown[], id: unknown, pos: number): number {
  const n = raw.length
  const from = Math.min(Math.max(pos, 0), n - 1)
  // a draft gives its id as its source has it (reading it makes nothing), so this is idOf without unwrapping each layer
  const at = (k: number): boolean => {
    measured.scanned++
    return (raw[k] as { id?: unknown } | null)?.id === id
  }
  for (let d = 0; from - d >= 0 || from + d < n; d++) {
    if (from + d < n && at(from + d)) return from + d
    if (d && from - d >= 0 && at(from - d)) return from - d
  }
  return -1
}

/** The draft of an indexed layer, found from the board down; null when the index no longer matches the board. */
const resolve = (board: Artboard, entry: Entry): Layer | null => placeOf(board, entry)?.layer ?? null

/**
 * Where the layer with id `id` is on a drafted board (its list, index and group), found by the index; null when that
 * takes the full walk (no draft, no such layer indexed, or the index no longer matching the board).
 */
export function placed(board: Artboard, id: string): { list: Layer[]; index: number; parent: Layer | null } | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    const idx = indexOf(board)
    if (!idx) return null
    const e = entryOf(idx, id)
    if (!e) return null
    const at = placeOf(board, e)
    if (at) return at
    INDEXES.delete(board)
  }
  return null
}

const depthOf = (e: Entry): number => {
  let n = 0
  for (let x: Entry | null = e; x; x = x.parent) n++
  return n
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
        const names = pathOf(e)
        return names.length === want.length && names.every((n, i) => n === want[i])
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
  return idx ? topNumber(idx, base) + 1 : null
}

const turned = (l: Layer): boolean => !!fin(l.rotation, 0) || fin(l.scaleX, 1) !== 1 || fin(l.scaleY, 1) !== 1

/** Fits a group's box to its children (refit's rule: not when it's rotated or scaled, or empty). */
function fitGroup(g: Layer): void {
  const raw = peek(g) as Layer
  if (raw.type !== 'group' || turned(raw)) return
  const kids = peek(raw.children)
  if (!Array.isArray(kids) || !kids.length) return
  const b = refold(g, raw.id, kids)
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
    // each layer is checked where the index has it, so the groups fitted are the ones holding it now
    let found = true
    for (const id of ids) {
      for (const e of idx.byId.get(id) ?? []) {
        if (!resolve(board, e)) found = false
        for (let g: Entry | null = e.group ? e : e.parent; g; g = g.parent) groups.add(g)
      }
    }
    const order = [...groups].sort((a, b) => depthOf(b) - depthOf(a))
    const nodes = order.map(e => resolve(board, e))
    if (found && nodes.every(n => n)) {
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
  if (layer.type === 'group' && layer.children?.length && !turned(layer)) {
    const b = boundsOfLayers(layer.children)
    Object.assign(layer, { x: b.x, y: b.y, width: b.w, height: b.h })
  }
  into.splice(pos, 0, layer)
  // the index follows the insert from the draft's log
  const idx = indexOf(board)
  const parentEntry = idx && parent ? entryOf(idx, peek(parent).id) : null
  const entry = idx ? entryOf(idx, layer.id) : null
  if (entry) entry.pos = pos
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
