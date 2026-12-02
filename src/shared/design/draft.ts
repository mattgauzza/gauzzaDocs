// Copy-on-write drafts of a design, so an edit costs what it changes rather than what the design holds.
//
// An op edits a draft: a proxy over the design that reads through to it and copies an object (and its ancestors) only
// when the op writes to it. Finishing the draft gives the edited design, in which every object the op didn't change is
// the very object it started from, unchanged and shared (render caches and undo rely on that), and nothing the design
// started from was written to. Objects the op makes are kept as they are; one that comes out equal to the object it
// replaced (matched as keepUnchanged matches: by position, or by id in a list) is swapped back for that object.
//
// Along the way the draft notes what an edit to a layer list removed and added (DELTAS), so a total kept for a list
// (validation's usage, the editor's undo weight) can follow the edit instead of being counted again, and which groups'
// boxes are exactly what their children draw (FITTED), so adding to a group can grow its box instead of measuring every
// child again.

const STATE = Symbol('draft')

/**
 * What a write did to the layers, in order, for an index to follow (designIndex): a layer went into a list ('in', with
 * the group or artboard holding the list), came out of one ('out'), or was renamed ('name').
 */
export interface LayerEvent { kind: 'in' | 'out' | 'name'; item: unknown; owner?: unknown }

interface Scope {
  /**
   * bumped on a write an index can't follow: an id, a type, or a whole list (children, layers, artboards) replaced
   */
  version: number
  /** what writes did to layer lists and names, in order */
  log: LayerEvent[]
  /** how many objects the op made went into a layer list (an op may go on writing to them directly, unseen) */
  freshIn: number
  /** values the op put into the draft (new objects, or ones from outside the design) */
  assigned: WeakSet<object>
  /** what finishing made of drafts over such values */
  freshOut: WeakSet<object>
  revokers: (() => void)[]
}

interface State {
  base: any
  /** the shallow copy writes go to (made on the first write, or when a child draft is kept in it) */
  copy: any
  modified: boolean
  /** where the draft sits now: it moves with the value */
  parent: State | null
  scope: Scope
  proxy: any
  /** an object the op put in (or one inside it), not one from the design it started from */
  fresh: boolean
  /** an artboard's layers or a group's children */
  list: boolean
  /** whether this group's box is what its children draw: unknown (FITTED says) until a write or refit says */
  fit?: boolean
  /** what writes took out of and put into an array, in any order (DELTAS) */
  removed?: unknown[]
  added?: unknown[]
  /**
   * For a layer list: every draft or new object that went into its copy (through a read, a write or a splice), so
   * finishing it looks at what the op touched rather than at every layer it holds; and which of those drafts stand for
   * one of the layers it started with.
   */
  kids?: Set<unknown>
  own?: Set<unknown>
  done?: { value: any }
}

/** For a layer list an edit made: the list it replaced (while still held elsewhere), and what left it and what joined it. */
export interface Delta { base: WeakRef<readonly unknown[]>; removed: unknown[]; added: unknown[] }
export const DELTAS = new WeakMap<readonly unknown[], Delta>()

/** Groups whose box is exactly what refit would make of their children. Design objects are never changed in place. */
export const FITTED = new WeakSet<object>()

const STRUCTURAL = new Set<PropertyKey>(['children', 'layers', 'id', 'type', 'artboards'])

const own = (o: object, k: PropertyKey): boolean => Object.prototype.hasOwnProperty.call(o, k)

export function isDraft(v: unknown): boolean {
  return !!v && typeof v === 'object' && !!(v as Record<symbol, unknown>)[STATE]
}

const stateOf = (v: unknown): State => (v as Record<symbol, State>)[STATE]

/** Plain data a draft can wrap: arrays and plain objects, not typed arrays, maps or class instances. */
function draftable(v: unknown): v is object {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v)) return false
  if (Array.isArray(v)) return true
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}

const source = (s: State): any => s.copy ?? s.base

function prepareCopy(s: State): any {
  if (!s.copy) s.copy = Array.isArray(s.base) ? s.base.slice() : Object.assign(Object.create(Object.getPrototypeOf(s.base)), s.base)
  return s.copy
}

/** A value going into the draft: a draft moves to its new place, and a new object is remembered as the op's own. */
function noteIn(s: State, v: unknown): void {
  if (isDraft(v)) stateOf(v).parent = s
  else if (draftable(v)) s.scope.assigned.add(v)
  else return
  if (s.list) (s.kids ??= new Set()).add(v)
}

function changed(s: State, key: PropertyKey | null): void {
  if (key !== null && !Array.isArray(s.base) && STRUCTURAL.has(key)) s.scope.version++
  for (let t: State | null = s; t; t = t.parent) {
    t.modified = true
    t.fit = false
  }
}

const isIndex = (k: PropertyKey): boolean => typeof k === 'string' && k !== '' && String(Number(k) >>> 0) === k

function track(s: State, removed: unknown[], added: unknown[]): void {
  if (!s.list) return
  if (removed.length) (s.removed ??= []).push(...removed)
  if (added.length) (s.added ??= []).push(...added)
  const { log } = s.scope
  for (const v of removed) log.push({ kind: 'out', item: v })
  const owner = s.parent?.proxy
  for (const v of added) {
    log.push({ kind: 'in', item: v, owner })
    if (!isDraft(v)) s.scope.freshIn++
  }
}

function childDraft(s: State, v: object, key: PropertyKey | null): any {
  const parentIsArray = Array.isArray(s.base)
  const list = !parentIsArray && Array.isArray(v) && (key === 'children' || key === 'layers')
  return create(v, s, s.scope, s.fresh || s.scope.assigned.has(v), list)
}

/** Array edits that would otherwise go one element at a time through the proxy (a 10,000-layer list shifts in place). */
const LIST_METHODS = new Set(['splice', 'push', 'unshift', 'pop', 'shift'])

function listMethod(s: State, name: string): ((...args: any[]) => any) | undefined {
  if (!LIST_METHODS.has(name)) return undefined
  const splice = (start: number, count: number | undefined, items: unknown[], all: boolean): unknown[] => {
    const copy = prepareCopy(s)
    for (const v of items) noteIn(s, v)
    const out: unknown[] = all ? copy.splice(start) : copy.splice(start, count, ...items)
    if (out.length || items.length) {
      track(s, out, items)
      changed(s, null)
    }
    // what came out may be edited or put back elsewhere, so it comes back as drafts
    return out.map(v => (draftable(v) && !isDraft(v) ? childDraft(s, v, null) : v))
  }
  switch (name) {
    case 'splice':
      return (...a: any[]) => (a.length === 0 ? [] : splice(a[0], a[1], a.slice(2), a.length === 1))
    case 'push':
      return (...items: unknown[]) => {
        splice(source(s).length, 0, items, false)
        return source(s).length
      }
    case 'unshift':
      return (...items: unknown[]) => {
        splice(0, 0, items, false)
        return source(s).length
      }
    case 'pop':
      return () => (source(s).length ? splice(source(s).length - 1, 1, [], false)[0] : undefined)
    case 'shift':
      return () => (source(s).length ? splice(0, 1, [], false)[0] : undefined)
  }
  return undefined
}

function create(base: any, parent: State | null, scope: Scope, fresh: boolean, list: boolean): any {
  const s: State = { base, copy: null, modified: false, parent, scope, proxy: null, fresh, list }
  const array = Array.isArray(base)
  const handler: ProxyHandler<any> = {
    get(_t, key) {
      if (key === STATE) return s
      if (array && typeof key === 'string') {
        const m = listMethod(s, key)
        if (m) return m
      }
      const src = source(s)
      if (!own(src, key)) return Reflect.get(src, key)
      const v = src[key]
      // a draft already made for this place (kept in the copy, or put inside an object the op made) comes back as it
      // is, never wrapped in another; this draft gets a copy, since an edit through that one marks it changed
      if (isDraft(v)) {
        prepareCopy(s)
        stateOf(v).parent = s
        return v
      }
      if (!draftable(v)) return v
      // kept in the copy, so the same draft comes back each time and moves with the array's elements
      const child = childDraft(s, v, key)
      prepareCopy(s)[key] = child
      if (s.list) {
        ;(s.kids ??= new Set()).add(child)
        if (!s.fresh && !s.scope.assigned.has(v)) (s.own ??= new Set()).add(child)
      }
      return child
    },
    set(_t, key, value) {
      const src = source(s)
      if (array && key === 'length') {
        if (value === src.length) return true
        const copy = prepareCopy(s)
        const out = copy.slice(value)
        copy.length = value
        track(s, out, [])
        changed(s, null)
        return true
      }
      const has = own(src, key)
      const old = has ? src[key] : undefined
      if (has && Object.is(old, value)) return true
      noteIn(s, value)
      prepareCopy(s)[key] = value
      if (array && isIndex(key)) track(s, has && old !== undefined ? [old] : [], [value])
      if (key === 'name' && !array) s.scope.log.push({ kind: 'name', item: s.proxy })
      changed(s, key)
      return true
    },
    deleteProperty(_t, key) {
      const src = source(s)
      if (!own(src, key)) return true
      const old = src[key]
      delete prepareCopy(s)[key]
      if (array && isIndex(key) && old !== undefined) track(s, [old], [])
      changed(s, key)
      return true
    },
    has: (_t, key) => key === STATE || key in source(s),
    ownKeys: () => Reflect.ownKeys(source(s)),
    getOwnPropertyDescriptor(_t, key) {
      const src = source(s)
      const d = Reflect.getOwnPropertyDescriptor(src, key)
      if (!d) return undefined
      if (array && key === 'length') return { value: src.length, writable: true, enumerable: false, configurable: false }
      return { value: handler.get!(_t, key, undefined), writable: true, enumerable: d.enumerable, configurable: true }
    },
    defineProperty(_t, key, desc) {
      return 'value' in desc ? handler.set!(_t, key, desc.value, undefined) : false
    },
    getPrototypeOf: () => Object.getPrototypeOf(base),
    setPrototypeOf: () => false,
    preventExtensions: () => false
  }
  const { proxy, revoke } = Proxy.revocable(array ? [] : {}, handler)
  s.proxy = proxy
  scope.revokers.push(revoke)
  return proxy
}

/**
 * A draft of `base` for one edit. `finish(v)` gives what `v` (the root, or anything holding drafts) comes to with the
 * edit: drafts as the objects they finish as; `revoke` (after finishing) retires every draft.
 */
export function draftOf<T extends object>(base: T): { root: T; finish: <V>(value: V) => V; revoke: () => void } {
  const scope: Scope = { version: 0, log: [], freshIn: 0, assigned: new WeakSet(), freshOut: new WeakSet(), revokers: [] }
  const root = create(base, null, scope, false, false)
  return {
    root,
    finish: <V>(value: V): V => finalizeValue(value, scope) as V,
    revoke: () => {
      for (const r of scope.revokers) r()
      scope.revokers.length = 0
    }
  }
}

function finalizeValue(v: unknown, scope: Scope): unknown {
  if (isDraft(v)) return finalize(stateOf(v))
  if (draftable(v)) return finalizeFresh(v, new Set())
  return v
}

/** A value the op made, with the drafts inside it swapped for what they finish as (it's the op's own, so in place). */
function finalizeFresh(v: object, seen: Set<object>): object {
  if (seen.has(v)) return v
  seen.add(v)
  const o = v as Record<string, unknown>
  const visit = (k: string | number): void => {
    const x = (o as any)[k]
    if (isDraft(x)) (o as any)[k] = finalize(stateOf(x))
    else if (draftable(x)) finalizeFresh(x, seen)
  }
  if (Array.isArray(o)) for (let i = 0; i < o.length; i++) visit(i)
  else for (const k of Object.keys(o)) visit(k)
  return v
}

function finalize(s: State): any {
  if (s.done) return s.done.value
  let out: any
  if (!s.modified) out = s.fresh ? finalizeFresh(s.base, new Set()) : s.base
  else if (s.list && !s.fresh) out = finalizeList(s)
  else {
    const copy = prepareCopy(s)
    const visit = (k: string | number): void => {
      const x = copy[k]
      if (isDraft(x)) copy[k] = finalize(stateOf(x))
      else if (draftable(x) && (s.fresh || s.scope.assigned.has(x))) copy[k] = finalizeFresh(x, new Set())
    }
    if (Array.isArray(copy)) for (let i = 0; i < copy.length; i++) visit(i)
    else for (const k of Object.keys(copy)) visit(k)
    if (s.fresh) out = copy
    else out = reuseIn(s, copy)
    if (s.fresh) s.scope.freshOut.add(out)
  }
  if (s.fit === true) FITTED.add(out)
  s.done = { value: out }
  return out
}

const candidate = (s: State, v: unknown): boolean => draftable(v) && (s.scope.assigned.has(v) || s.scope.freshOut.has(v))

/**
 * The copy of an object from the design, finished: what the op put in that comes out equal to what was there goes back
 * to the old object, and so does the object itself when nothing in it changed.
 */
function reuseIn(s: State, copy: any): any {
  const base = s.base
  if (Array.isArray(copy)) {
    let byId: Map<string, unknown> | null = null
    for (let i = 0; i < copy.length; i++) {
      const v = copy[i]
      if (v === base[i] || !candidate(s, v)) continue
      const id = (v as { id?: unknown }).id
      if (typeof id === 'string' && Array.isArray(base)) {
        byId ??= idMap(base)
        const b = byId.get(id)
        if (b !== undefined) copy[i] = reuse(b, v)
      } else if (i < base.length) copy[i] = reuse(base[i], v)
    }
    if (copy.length !== base.length) return copy
    for (let i = 0; i < copy.length; i++) if (copy[i] !== base[i]) return copy
    return base
  }
  const keys = Object.keys(copy)
  let same = keys.length === Object.keys(base).length
  for (const k of keys) {
    const v = copy[k]
    if (v !== base[k] && candidate(s, v) && own(base, k)) copy[k] = reuse(base[k], v)
    if (copy[k] !== base[k] || !own(base, k)) same = false
  }
  return same ? base : copy
}

function idMap(list: readonly unknown[]): Map<string, unknown> {
  const m = new Map<string, unknown>()
  for (const x of list) {
    const id = x && typeof x === 'object' ? (x as { id?: unknown }).id : undefined
    if (typeof id === 'string' && !m.has(id)) m.set(id, x)
  }
  return m
}

/**
 * `after` (something the op made) as keepUnchanged would keep it against `before`: `before` itself when equal, else
 * `after` with each part that's equal to `before`'s swapped for it (list items matched by id).
 */
export function reuse(before: unknown, after: unknown): unknown {
  if (before === after) return before
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return after
  if (ArrayBuffer.isView(before) || ArrayBuffer.isView(after)) return sameValue(before, after) ? before : after
  if (Array.isArray(before) !== Array.isArray(after) || !draftable(after)) return after
  if (Array.isArray(after)) {
    const b = before as unknown[]
    const byId = after.every(x => x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string') ? idMap(b) : null
    const items = after.map((x, i) => {
      if (byId) {
        const m = byId.get((x as { id: string }).id)
        return m === undefined ? x : reuse(m, x)
      }
      return i < b.length ? reuse(b[i], x) : x
    })
    if (items.length === b.length && items.every((x, i) => x === b[i])) return before
    return items.some((x, i) => x !== after[i]) ? items : after
  }
  const a = after as Record<string, unknown>
  const b = before as Record<string, unknown>
  const keys = Object.keys(a)
  let same = keys.length === Object.keys(b).length
  let any = false
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const v = own(b, k) ? reuse(b[k], a[k]) : a[k]
    out[k] = v
    if (v !== a[k]) any = true
    if (!own(b, k) || v !== b[k]) same = false
  }
  if (same) return before
  return any ? Object.assign(Object.create(Object.getPrototypeOf(a)), out) : after
}

/** Deep equality of plain data and typed arrays. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false
    return true
  }
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  let count = 0
  for (const k in x) {
    count++
    if (!own(y, k) || !sameValue(x[k], y[k])) return false
  }
  let other = 0
  for (const _k in y) other++
  return count === other
}

/**
 * A layer list from the design, finished at the cost of what the op touched in it (its kids), not of every layer it
 * holds: each draft or new object in it is finished where it now sits, one that comes out equal to the layer it
 * replaced (by id, among those that left the list) goes back to that layer, and the list itself goes back to the old
 * one when every place holds what it held. A list that changed notes what it lost and gained (DELTAS).
 */
function finalizeList(s: State): any {
  const copy: unknown[] = s.copy
  const base: unknown[] = s.base
  const ident = (v: unknown): unknown => (isDraft(v) ? stateOf(v).base : v)
  let byId: Map<string, unknown> | null = null
  // what each kid finished as where it sits now, by the object it stands for (a new layer may be in the list as itself
  // or as a draft over it); a kid moved out of the list isn't found in it
  const placed = new Map<unknown, unknown>()
  const finished = new Map<unknown, unknown>()
  for (const v of s.kids ?? []) {
    if (isDraft(v)) finished.set(v, finalize(stateOf(v)))
    else if (draftable(v) && s.scope.assigned.has(v)) finished.set(v, finalizeFresh(v, new Set()))
  }
  const put = (i: number, v: unknown): void => {
    let out = finished.get(v)
    if (out !== base[i] && candidate(s, out)) {
      const id = (out as { id?: unknown }).id
      if (typeof id === 'string') {
        byId ??= idMap((s.removed ?? []).map(ident))
        const b = byId.get(id)
        if (b !== undefined) out = reuse(b, out)
      } else if (i < base.length) out = reuse(base[i], out)
    }
    copy[i] = out
    placed.set(ident(v), out)
  }
  // a few kids are found where they sit; many (an op that read every layer) in one pass over the list
  if (finished.size <= 16) {
    for (const v of finished.keys()) for (let i = copy.indexOf(v); i >= 0; i = copy.indexOf(v, i + 1)) put(i, v)
  } else {
    for (let i = 0; i < copy.length; i++) if (finished.has(copy[i])) put(i, copy[i])
  }
  if (copy.length === base.length) {
    let same = true
    for (let i = 0; i < copy.length && same; i++) same = copy[i] === base[i]
    if (same) return base
  }
  noteDelta(s, copy, placed, ident)
  return copy
}

/**
 * What a finished layer list lost and gained against the list it was copied from (its base), as a multiset: what
 * writes took out and put in, and each of its own layers edited in place as its old object out and its new one in.
 * Worked out from what the op touched; when the counts don't add up to the list, no delta is kept (totals are then
 * counted again in full).
 */
function noteDelta(s: State, out: unknown[], placed: Map<unknown, unknown>, ident: (v: unknown) => unknown): void {
  const joined = new Map<unknown, unknown[]>()
  for (const v of s.added ?? []) {
    const k = ident(v)
    const list = joined.get(k)
    if (list) list.push(v)
    else joined.set(k, [v])
  }
  const removed: unknown[] = []
  for (const v of s.removed ?? []) {
    const k = ident(v)
    const list = joined.get(k)
    if (list?.length) list.pop()
    else removed.push(k)
  }
  const added: unknown[] = []
  for (const [k, list] of joined) for (const v of list) added.push(placed.get(k) ?? v)
  for (const v of s.own ?? []) {
    const k = ident(v)
    if (!placed.has(k) || joined.get(k)?.length) continue
    const now = placed.get(k)
    if (now === k) continue
    removed.push(k)
    added.push(now)
  }
  if (out.length !== (s.base as unknown[]).length - removed.length + added.length) return
  DELTAS.set(out, { base: new WeakRef(s.base), removed, added })
}

/** What a draft reads as now (its copy, or what it started from), without making drafts of what's inside; else `v`. */
export function peek<T>(v: T): T {
  return isDraft(v) ? source(stateOf(v)) : v
}

/** What a finished draft finished as (undefined before it's finished); `v` itself when it isn't a draft. */
export const doneOf = (v: unknown): unknown => (isDraft(v) ? stateOf(v).done?.value : v)

/** What a draft started from (the object it stands for), else `v` itself. */
export const baseOf = (v: unknown): unknown => (isDraft(v) ? stateOf(v).base : v)

/** The scope's count of writes an index can't follow (see Scope.version), or -1 outside a draft. */
export const versionOf = (v: unknown): number => (isDraft(v) ? stateOf(v).scope.version : -1)

/** What the draft's writes did to layer lists and names so far (see LayerEvent); empty outside a draft. */
export const logOf = (v: unknown): readonly LayerEvent[] => (isDraft(v) ? stateOf(v).scope.log : [])

/** How many objects the op made have gone into layer lists so far (see Scope.freshIn), or 0 outside a draft. */
export const freshInOf = (v: unknown): number => (isDraft(v) ? stateOf(v).scope.freshIn : 0)

/** Whether a draft sits inside `holder` (a draft), or is it: followed up through where each draft now sits. */
export function within(v: unknown, holder: unknown): boolean {
  if (!isDraft(v) || !isDraft(holder)) return false
  const target = stateOf(holder)
  for (let s: State | null = stateOf(v); s; s = s.parent) if (s === target) return true
  return false
}

/** Whether a group's box is what its children draw, as far as the draft knows. */
export function isFit(group: object): boolean {
  if (!isDraft(group)) return FITTED.has(group)
  const s = stateOf(group)
  return s.fit ?? FITTED.has(s.base)
}

/**
 * Whether `v`, read from a list inside `owner` (a draft), is a layer of the design the op started from as it was: not a
 * draft, nor anything the op made or put in. Such a value is never written again (writes go to drafts' copies), so the
 * same object later has the same numbers.
 */
export function settledIn(owner: unknown, v: unknown): boolean {
  if (!isDraft(owner) || isDraft(v) || !v || typeof v !== 'object') return false
  const s = stateOf(owner)
  return !s.fresh && !s.scope.assigned.has(v)
}

/** Notes that a group's box was just fitted to its children. */
export function markFit(group: object): void {
  if (isDraft(group)) stateOf(group).fit = true
}

/**
 * `v` with no drafts in it, for what leaves the op (a service that may send it over IPC, which structured-clones it and
 * can't copy a proxy): each draft as a plain copy of what it reads as now; the rest shared, copied only to hold those.
 */
export function plain<T>(v: T): T {
  if (isDraft(v)) return clone(v)
  if (!draftable(v)) return v
  let out: any = null
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const x = plain(v[i])
      if (x !== v[i]) (out ??= v.slice())[i] = x
    }
  } else {
    for (const k of Object.keys(v)) {
      const x = plain((v as Record<string, unknown>)[k])
      if (x !== (v as Record<string, unknown>)[k]) (out ??= Object.assign(Object.create(Object.getPrototypeOf(v)), v))[k] = x
    }
  }
  return out ?? v
}

/**
 * A deep copy of plain data that may hold drafts, as structuredClone copies it (structuredClone can't copy a proxy).
 */
export function clone<T>(v: T): T {
  if (isDraft(v)) return clone(source(stateOf(v)))
  if (!v || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(clone) as T
  if (!draftable(v)) return structuredClone(v)
  const out: Record<string, unknown> = Object.create(Object.getPrototypeOf(v))
  for (const k of Object.keys(v)) out[k] = clone((v as Record<string, unknown>)[k])
  return out as T
}
