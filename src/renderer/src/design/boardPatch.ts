import type { LayerPart } from '../../../shared/design/render'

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
  const prevAt = new Map<string, number>()
  prev.forEach((p, i) => prevAt.set(p.key, i))
  const from = next.map(p => prevAt.get(p.key) ?? -1)
  const stays = increasingRun(from)
  const staying = new Set<number>()
  for (const i of stays) staying.add(from[i])
  const steps: PatchStep[] = []
  prev.forEach((p, index) => {
    if (!staying.has(index)) steps.push({ kind: 'remove', key: p.key, index })
  })
  const kept = new Set(stays)
  next.forEach((p, index) => {
    steps.push(kept.has(index) ? compare(prev[from[index]], p, index) : { kind: 'insert', key: p.key, index, html: p.html })
  })
  return steps
}

/** One layer drawn before and now: kept, patched inside (a group whose own markup held), or replaced. */
function compare(prev: LayerPart, next: LayerPart, index: number): PatchStep {
  if (prev === next || prev.html === next.html) return { kind: 'keep', key: next.key, index }
  const a = prev.children?.length ? layersOf(prev) : null
  const b = a && next.children?.length ? layersOf(next) : null
  if (a && b && a.shell === b.shell) return { kind: 'descend', key: next.key, index, steps: planPatch(a.run, b.run) }
  return { kind: 'replace', key: next.key, index, html: next.html }
}

const HOLE = '\u0000'
/** Only closing tags: what follows a group's layers when they're the last children of their element. */
const CLOSING = /^(?:<\/[a-zA-Z]+>)*$/

/**
 * A group's layers that sit together as the last children of one element (`run`), and the group's markup with them
 * taken out (`shell`). A soft mask's layer is drawn inside the group's mask definition, apart from the others: it stays
 * in the shell, so a change to it changes the shell and replaces the whole group. null when the layers can't be found
 * in order in the group's markup, or aren't last in their element.
 */
function layersOf(p: LayerPart): { shell: string; run: LayerPart[] } | null {
  const kids = p.children!
  const starts: number[] = []
  let at = 0
  let first = 0
  for (let i = 0; i < kids.length; i++) {
    const s = p.html.indexOf(kids[i].html, at)
    if (s < 0) return null
    // something between two layers: those before it aren't siblings of those after
    if (i > 0 && s !== at) first = i
    starts.push(s)
    at = s + kids[i].html.length
  }
  const tail = p.html.slice(at)
  if (!CLOSING.test(tail)) return null
  return { shell: p.html.slice(0, starts[first]) + HOLE + tail, run: kids.slice(first) }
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
