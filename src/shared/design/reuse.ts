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

export class LayerReuse {
  stats = { hits: 0, misses: 0 }
  private entries = new WeakMap<object, Map<string, ReuseEntry>>()
  private ids = new WeakMap<object, number>()
  private nextId = 0
  private kinds = new WeakMap<object, number>()
  private kindsFor: unknown
  private comps = new Map<string, Component>()

  constructor() {}

  /** Forgets every drawing kept. */
  clear(): void {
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
    if (l.type === 'group' && Array.isArray(l.children)) for (const k of l.children) kind |= this.kindIn(k, path)
    if (l.type === 'instance') {
      const comp = this.comps.get(l.component)
      // a cycle draws nothing past itself
      if (comp?.root && !path.includes(comp.id)) kind |= this.kindIn(comp.root, [...path, comp.id])
    }
    this.kinds.set(l, kind)
    return kind
  }
}
