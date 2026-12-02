import type { LayerPart } from '../../../shared/design/render'
import { closeOf, headOf, runBounds } from './cull'

// What changes between two drawings of an artboard, layer by layer, so the canvas touches only those elements. Pure:
// BoardSvg applies the steps to the DOM. A part the drawing reused is the very same object, so an unchanged layer costs
// one comparison however large the artboard.

/**
 * One step of a patch, for a layer's element (id <idPrefix>l-<key>):
 * - keep: it stays as it is; replace: it's swapped for `html`; insert: `html` goes in; remove: it goes.
 * - descend: the group's own markup is unchanged apart from its layers (same opening tag), and `steps` patches those.
 * Removes come first, with `index` in the old list; the rest follow in the new order, with `index` in the new list.
 */
export interface PatchStep {
  kind: 'keep' | 'replace' | 'insert' | 'remove' | 'descend'
  key: string
  index: number
  html?: string
  steps?: PatchStep[]
}

/**
 * The steps that turn the elements drawn from `prev` (siblings, in order) into those of `next`; null `prev` inserts
 * everything. Layers that kept their relative order stay (the longest such run), and any other one present in both is
 * removed and inserted where it now goes, so a kept element is never out of place.
 */
export function planPatch(prev: LayerPart[] | null, next: LayerPart[]): PatchStep[] {
  if (!prev) return next.map((p, index) => ({ kind: 'insert', key: p.key, index, html: p.html }))
  // the common case: the same parts in the same places
  if (prev.length === next.length && prev.every((p, i) => p.key === next[i].key)) {
    return next.map((p, index) => compare(prev[index], p, index))
  }
  const from = staying(prev, next)
  const stays = new Uint8Array(prev.length)
  for (const i of from) if (i >= 0) stays[i] = 1
  const steps: PatchStep[] = []
  prev.forEach((p, index) => {
    if (!stays[index]) steps.push({ kind: 'remove', key: p.key, index })
  })
  next.forEach((p, index) => {
    steps.push(from[index] >= 0 ? compare(prev[from[index]], p, index) : { kind: 'insert', key: p.key, index, html: p.html })
  })
  return steps
}

/**
 * For each layer of `next`, where it was in `prev` when it stays where it is, else -1: the layers that keep their
 * relative order, the longest such run (matched by key). The layers that are the very same objects at the start of both
 * lists, and then at their end, stay as they are without a lookup (keys are unique in a list, so nothing between can
 * match them, and the longest run holds them all the same), so a group of 10,000 with a few layers added or changed
 * looks up only those.
 */
export function staying(prev: LayerPart[], next: LayerPart[]): number[] {
  const n = next.length
  const m = prev.length
  const most = Math.min(n, m)
  let lo = 0
  while (lo < most && prev[lo] === next[lo]) lo++
  let hi = 0
  while (hi < most - lo && prev[m - 1 - hi] === next[n - 1 - hi]) hi++
  const out = new Array<number>(n)
  for (let i = 0; i < lo; i++) out[i] = i
  for (let i = n - hi; i < n; i++) out[i] = i - n + m
  const prevAt = new Map<string, number>()
  for (let i = lo; i < m - hi; i++) prevAt.set(prev[i].key, i)
  matchStats.looked += n - hi - lo
  const from: number[] = []
  for (let i = lo; i < n - hi; i++) from.push(prevAt.get(next[i].key) ?? -1)
  for (let k = 0; k < from.length; k++) out[lo + k] = -1
  for (const k of increasingRun(from)) out[lo + k] = from[k]
  return out
}

/** One layer drawn before and now: kept, patched inside (a group whose own markup held), or replaced. */
function compare(prev: LayerPart, next: LayerPart, index: number): PatchStep {
  if (prev === next || prev.html === next.html) return { kind: 'keep', key: next.key, index }
  const a = prev.children?.length ? layersOf(prev) : null
  const b = a && next.children?.length ? layersOf(next) : null
  if (a && b && a.shell === b.shell) return { kind: 'descend', key: next.key, index, steps: planPatch(a.run, b.run) }
  return { kind: 'replace', key: next.key, index, html: next.html }
}

/** Layers matched by key between two drawings (counted for the tests: an edit should cost what it changed). */
export const matchStats = { looked: 0 }

const HOLE = '\u0000'

/**
 * A group's layers that sit together as the last children of one element (`run`), and the group's markup with them
 * taken out (`shell`). A soft mask's layer is drawn inside the group's mask definition, apart from the others: it stays
 * in the shell, so a change to it changes the shell and replaces the whole group. null when the layers can't be found
 * in order in the group's markup, or aren't last in their element (cull's layerRun finds them).
 */
function layersOf(p: LayerPart): { shell: string; run: LayerPart[] } | null {
  const r = runBounds(p)
  if (!r) return null
  return { shell: headOf(r) + HOLE + closeOf(r), run: r.first ? p.children!.slice(r.first) : p.children! }
}

/** The indexes (into `from`) of a longest run whose values (>= 0) increase: the layers that can stay where they are. */
export function increasingRun(from: number[]): number[] {
  // patience sorting: tails[k] ends the best run of length k + 1 found so far
  const tails: number[] = []
  const back = new Array<number>(from.length).fill(-1)
  for (let i = 0; i < from.length; i++) {
    const v = from[i]
    if (v < 0) continue
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (from[tails[mid]] < v) lo = mid + 1
      else hi = mid
    }
    if (lo > 0) back[i] = tails[lo - 1]
    tails[lo] = i
  }
  const out: number[] = []
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = back[i]) out.push(i)
  return out.reverse()
}
