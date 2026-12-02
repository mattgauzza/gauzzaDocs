import { DELTAS } from './draft'

// Counts kept with each layer object and layer list (design objects are never changed in place), so something worked
// out over a whole design is redone only for what an edit changed: a list an edit made (draft DELTAS) is the list it
// replaced, less what left and plus what joined.

export interface Tally {
  /** What a layer, with everything inside it, holds of each key. */
  ofLayer(layer: unknown): ReadonlyMap<string, number>
  /** What a list of layers, with everything inside their groups, holds of each key. */
  ofList(list: readonly unknown[]): ReadonlyMap<string, number>
}

const NONE: ReadonlyMap<string, number> = new Map()

function add(into: Map<string, number>, from: ReadonlyMap<string, number>, sign: 1 | -1): void {
  for (const [k, n] of from) {
    const now = (into.get(k) ?? 0) + sign * n
    if (now) into.set(k, now)
    else into.delete(k)
  }
}

/** A tally of the keys `own` finds on each layer (not counting what a group holds), over layers and lists. */
export function tally(own: (layer: Record<string, unknown>) => readonly string[]): Tally {
  const kept = new WeakMap<object, ReadonlyMap<string, number>>()
  const ofLayer = (l: unknown): ReadonlyMap<string, number> => {
    if (!l || typeof l !== 'object') return NONE
    const known = kept.get(l)
    if (known) return known
    const o = l as Record<string, unknown>
    const m = new Map<string, number>()
    for (const k of own(o)) m.set(k, (m.get(k) ?? 0) + 1)
    if (o.type === 'group' && Array.isArray(o.children)) add(m, ofList(o.children), 1)
    const out = m.size ? m : NONE
    kept.set(l, out)
    return out
  }
  const ofList = (list: readonly unknown[]): ReadonlyMap<string, number> => {
    const known = kept.get(list)
    if (known) return known
    const delta = DELTAS.get(list)
    const base = delta?.base.deref()
    const was = base && kept.get(base)
    const m = new Map<string, number>(was ?? [])
    if (delta && was) {
      for (const x of delta.removed) add(m, ofLayer(x), -1)
      for (const x of delta.added) add(m, ofLayer(x), 1)
    } else for (const x of list) add(m, ofLayer(x), 1)
    const out = m.size ? m : NONE
    kept.set(list, out)
    return out
  }
  return { ofLayer, ofList }
}
