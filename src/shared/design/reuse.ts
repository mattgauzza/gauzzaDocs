import type { Box } from './geometry'
import type { Downgrade } from './render'
import type { Component, Layer } from './types'

// What the editor's drawing keeps between drawings, so an edit costs about the same at 10,000 layers as at 100. An op
// gives back the very objects it didn't change (keepUnchanged), so a layer object, with what else its drawing reads,
// says its markup is still what it was.

/**
 * One layer's drawing as the editor patches it: its key (its element is l-<key>), its markup, the parts of a group's
 * layers, and where it draws in artboard coordinates (null when unknown).
 */
export interface LayerPart { key: string; html: string; children?: LayerPart[]; box: Box | null }
/** A drawing in parts: joined in order they make the whole SVG. */
export interface BoardParts { open: string; background: string; layers: LayerPart[]; close: string }

/** What one layer's drawing added to the drawing, so a reused layer adds it all again (budgets and downgrades match). */
export interface ReuseEntry {
  /** null for a layer that drew nothing (hidden, or left out for good) */
  part: LayerPart | null
  used: number; paintings: number; fragmentElements: number; svgs: number; instances: number
  downgrades: Downgrade[]
  /** what it added to the extent of the scope it was drawn in */
  extent: Box | undefined
}

/** A layer that draws with timing, itself or anything it holds. */
export const TIMED = 1
/** A layer that is or holds a connector, whose drawing depends on other layers. */
export const CONNECTED = 2

/** Signatures kept per layer object: a component's layers are drawn once per instance, each with its own. */
const MAX_SIGS = 64
/** Lists (a group's layers, an artboard's) whose last drawing is kept (RunMemo), the least recently drawn let go. */
const MAX_RUNS = 32

/**
 * A list of layers as last drawn in one scope (render.ts renderRun): the layer objects, the cache entry each was drawn
 * from (null for one drawn afresh and not kept), the scope's signature, and their markup joined. `acc` holds running
 * totals of the entries, ACC numbers a row, row i for entries [0, i) (see ACC_*); `nonneg` says no entry has negative
 * characters or instances (then a range that fits the budget as a whole fits it at every layer); `downs` lists the
 * entries with downgrades; `folds` is partsBox's fold over the list's parts, one per part (null when not kept).
 */
export interface RunMemo {
  sig: string
  layers: Layer[]
  entries: (ReuseEntry | null)[]
  html: string | null
  acc: Float64Array
  nonneg: boolean
  downs: number[]
  folds: (Box | null)[] | null
}
/** The running totals in RunMemo.acc: characters, paintings, fragment elements, svgs, instances, entries missing, parts. */
export const ACC = 7
export const ACC_USED = 0
export const ACC_PAINTINGS = 1
export const ACC_FRAGMENTS = 2
export const ACC_SVGS = 3
export const ACC_INSTANCES = 4
export const ACC_MISSING = 5
export const ACC_PARTS = 6

/**
 * Where a group part's layers sit in its markup, noted when the part is made (render.ts, cull.ts): its children from
 * `first` on lie one after another at the end of its markup, followed by `tail` characters (only closing tags), and
 * when known the markup before them (`head`) and after them (`close`). The markup needn't be searched to find them,
 * nor copied to compare what holds them (layerRun, runBounds).
 */
export interface NotedRun { first: number; tail: number; head?: string; close?: string }
const RUN_AT = new WeakMap<LayerPart, NotedRun>()
export function noteRun(part: LayerPart, run: NotedRun): void {
  RUN_AT.set(part, run)
}
export function notedRun(part: LayerPart): NotedRun | undefined {
  return RUN_AT.get(part)
}

/** Groups this long keep what their layers draw with (kindOf), so a new copy of one checks only what changed in it. */
const KIND_LIST_MIN = 64

export class LayerReuse {
  stats = { hits: 0, misses: 0 }
  /** layers looked up in the cache (renderRun takes a long list's unchanged layers without a lookup), for the tests */
  looked = 0
  private entries = new WeakMap<object, Map<string, ReuseEntry>>()
  private ids = new WeakMap<object, number>()
  private nextId = 0
  private kinds = new WeakMap<object, number>()
  private kindsFor: unknown
  private comps = new Map<string, Component>()
  private runs = new Map<string, RunMemo>()
  /** for long groups, by id: their children when last checked, and the kinds among them (index and kind) */
  private listKinds = new Map<string, { kids: Layer[]; kinds: [number, number][] }>()

  constructor() {}

  /** Forgets every drawing kept. */
  clear(): void {
    this.runs.clear()
    this.listKinds.clear()
    this.entries = new WeakMap()
    this.kinds = new WeakMap()
    this.kindsFor = undefined
  }

  /** A number for an object's identity (0 for none), for signatures. */
  idOf(o: unknown): number {
    if (!o || (typeof o !== 'object' && typeof o !== 'function')) return 0
    let id = this.ids.get(o)
    if (id === undefined) this.ids.set(o, (id = ++this.nextId))
    return id
  }

  get(layer: object, sig: string): ReuseEntry | undefined {
    const sigs = this.entries.get(layer)
    const entry = sigs?.get(sig)
    if (entry && sigs) {
      // most recently used last, so the one let go when full is the stalest
      sigs.delete(sig)
      sigs.set(sig, entry)
    }
    return entry
  }

  /** A list's last drawing under `key` (see RunMemo). */
  run(key: string): RunMemo | undefined {
    return this.runs.get(key)
  }

  setRun(key: string, memo: RunMemo): void {
    this.runs.delete(key)
    if (this.runs.size >= MAX_RUNS) this.runs.delete(this.runs.keys().next().value!)
    this.runs.set(key, memo)
  }

  set(layer: object, sig: string, entry: ReuseEntry): void {
    let sigs = this.entries.get(layer)
    if (!sigs) this.entries.set(layer, (sigs = new Map()))
    sigs.delete(sig)
    if (sigs.size >= MAX_SIGS) sigs.delete(sigs.keys().next().value!)
    sigs.set(sig, entry)
  }

  /**
   * TIMED and CONNECTED for a layer, through its groups and its instances' components. Kept per layer object while the
   * components are the same objects (an instance's object stays the same when its component changes).
   */
  kindOf(l: Layer, components: Component[] | undefined): number {
    if (this.kindsFor !== components) {
      this.kinds = new WeakMap()
      this.listKinds.clear()
      this.kindsFor = components
      this.comps = new Map()
      for (const c of Array.isArray(components) ? components : []) if (c && !this.comps.has(c.id)) this.comps.set(c.id, c)
    }
    return this.kindIn(l, [])
  }

  private kindIn(l: Layer, path: string[]): number {
    if (!l || typeof l !== 'object') return 0
    const known = this.kinds.get(l)
    if (known !== undefined) return known
    let kind = (l.timing ? TIMED : 0) | (l.type === 'connector' ? CONNECTED : 0)
    if (l.type === 'group' && Array.isArray(l.children)) {
      if (l.children.length >= KIND_LIST_MIN && typeof l.id === 'string') kind |= this.listKind(l.id, l.children, path)
      else for (const k of l.children) kind |= this.kindIn(k, path)
    }
    if (l.type === 'instance') {
      const comp = this.comps.get(l.component)
      // a cycle draws nothing past itself
      if (comp?.root && !path.includes(comp.id)) kind |= this.kindIn(comp.root, [...path, comp.id])
    }
    this.kinds.set(l, kind)
    return kind
  }

  /**
   * The kinds of a long group's children ORed, from what they were when this group (by id) was last checked: the
   * children that are the same objects at the start and the end of the list keep the kinds they had (a layer object's
   * kind never changes while the components are the same), and only those between are checked.
   */
  private listKind(id: string, kids: Layer[], path: string[]): number {
    const was = this.listKinds.get(id)
    const n = kids.length
    let lo = 0
    let hi = 0
    if (was) {
      const m = was.kids.length
      const most = Math.min(n, m)
      while (lo < most && kids[lo] === was.kids[lo]) lo++
      while (hi < most - lo && kids[n - 1 - hi] === was.kids[m - 1 - hi]) hi++
    }
    const kinds: [number, number][] = []
    let kind = 0
    const m = was ? was.kids.length : 0
    for (const [i, k] of was?.kinds ?? []) {
      if (i < lo) kinds.push([i, k])
    }
    for (let i = lo; i < n - hi; i++) {
      const k = this.kindIn(kids[i], path)
      if (k) kinds.push([i, k])
    }
    for (const [i, k] of was?.kinds ?? []) {
      if (i >= m - hi) kinds.push([i - m + n, k])
    }
    for (const [, k] of kinds) kind |= k
    this.listKinds.delete(id)
    if (this.listKinds.size >= MAX_RUNS) this.listKinds.delete(this.listKinds.keys().next().value!)
    this.listKinds.set(id, { kids: kids.slice(), kinds })
    return kind
  }
}
