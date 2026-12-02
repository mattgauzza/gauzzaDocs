import type { Box } from '../../../shared/design/geometry'
import type { LayerPart } from '../../../shared/design/render'
import { type NotedRun, noteRun, notedRun } from '../../../shared/design/reuse'

// Layers outside the view are drawn as empty placeholders (same id, so planPatch and BoardSvg find and swap them), so
// a huge artboard costs the browser only what is on screen. Pure.

/** Only closing tags: what follows a group's layers when they're the last children of their element. */
const CLOSING = /^(?:<\/[a-zA-Z]+>)*$/

const outside = (b: Box, v: Box, m: number): boolean =>
  b.x > v.x + v.w + m || b.x + b.w < v.x - m || b.y > v.y + v.h + m || b.y + b.h < v.y - m

const placeholder = (p: LayerPart, prefix: string): LayerPart => ({
  key: p.key, html: `<g id="${prefix}l-${p.key}" data-offscreen=""></g>`, box: p.box
})

/** Layers this far (half the view's larger side) beyond the view stay drawn, so a short scroll shows no gaps. */
export const marginOf = (v: Box): number => Math.max(v.w, v.h) / 2

/**
 * Whether the view `now` has moved (or grown, or shrunk) far enough from `was`, the view last culled for, to cull
 * again: by a quarter of the margin, so layers come in before the margin's edge reaches the view; or one of them can't
 * be told.
 */
export function viewMoved(now: Box | null, was: Box | null): boolean {
  if (!now || !was) return now !== was
  const q = marginOf(now) / 4
  return Math.abs(now.x - was.x) > q || Math.abs(now.y - was.y) > q || Math.abs(now.w - was.w) > q || Math.abs(now.h - was.h) > q
}

/**
 * `parts` with each one lying wholly outside `view` grown by `margin` swapped for a placeholder in the same place.
 * Unknown boxes stay. A group is culled whole, or when it straddles the edge keeps its own wrapper with its layers
 * culled one by one. A part that needs no change comes back as the same object, so planPatch skips it.
 */
export function cullParts(parts: LayerPart[], view: Box, margin: number, idPrefix = ''): LayerPart[] {
  let changed = false
  const out = parts.map(p => {
    const q = cullPart(p, view, margin, idPrefix)
    if (q !== p) changed = true
    return q
  })
  return changed ? out : parts
}

function cullPart(p: LayerPart, view: Box, margin: number, prefix: string): LayerPart {
  if (!p.box) return p
  if (outside(p.box, view, margin)) return placeholder(p, prefix)
  if (!p.children?.length) return p
  const at = runBounds(p)
  if (!at) return p
  // nothing is made unless a layer is culled
  const all = p.children
  let kids: LayerPart[] | null = null
  for (let i = at.first; i < all.length; i++) {
    const k = cullPart(all[i], view, margin, prefix)
    if (!kids && k !== all[i]) kids = all.slice(at.first, i)
    kids?.push(k)
  }
  if (!kids) return p
  const run = layerRun(p)!
  // the layers' markup is swapped in place, in order; a soft mask's layer before `first` stays as it is
  const head = p.html.slice(0, run.starts[0])
  const close = p.html.slice(run.tail)
  let html = head
  let together = true
  for (let i = 0; i < kids.length; i++) {
    html += kids[i].html
    const between = p.html.slice(run.ends[i], run.starts[i + 1] ?? run.tail)
    if (between && i < kids.length - 1) together = false
    html += between
  }
  const out = { ...p, html: html + close, children: [...p.children.slice(0, run.first), ...kids] }
  if (together) noteRun(out, { first: run.first, tail: close.length, head, close })
  return out
}

/**
 * Where the group's layers that sit together as the last children of one element are in its markup (`first` is the
 * first of them; those before it, a soft mask's layer, live apart and are never touched). null when they can't be found
 * in order or aren't last in their element. A part whose run was noted when it was made (noteRun) is measured from its
 * layers' lengths, without reading its markup: a group of 10,000 layers costs no search.
 */
export function layerRun(p: LayerPart): Run | null {
  const kids = p.children!
  const noted = notedRun(p)
  if (noted && noted.first < kids.length) {
    const count = kids.length - noted.first
    const starts = new Array<number>(count)
    const ends = new Array<number>(count)
    const tail = p.html.length - noted.tail
    let at = tail
    for (let i = count - 1; i >= 0; i--) {
      ends[i] = at
      at -= kids[noted.first + i].html.length
      starts[i] = at
    }
    if (at >= 0) return { first: noted.first, starts, ends, tail }
  }
  // searched for once per part (a part never changes)
  const known = SEARCHED.get(p)
  if (known !== undefined) return known
  const found = searchRun(p)
  SEARCHED.set(p, found)
  return found
}

type Run = { first: number; starts: number[]; ends: number[]; tail: number }
const SEARCHED = new WeakMap<LayerPart, Run | null>()

/**
 * layerRun's first layer, where the run's markup starts (`start`) and ends (`tail`), without each layer's place: from
 * the noted run, a sum of the layers' lengths.
 */
export function runBounds(p: LayerPart): RunBounds | null {
  const kids = p.children!
  const noted = notedRun(p)
  if (noted && noted.first < kids.length) {
    const tail = p.html.length - noted.tail
    let start = tail
    for (let i = kids.length - 1; i >= noted.first; i--) start -= kids[i].html.length
    if (start >= 0) return { first: noted.first, start, tail, p, noted }
  }
  const r = layerRun(p)
  return r && { first: r.first, start: r.starts[0], tail: r.tail, p }
}
type RunBounds = { first: number; start: number; tail: number; p: LayerPart; noted?: NotedRun }

/**
 * The markup before a group's layers and after them (runBounds), as noted when the part was made where it was (so a
 * group of 10,000 layers' markup isn't copied to read its opening).
 */
export const headOf = (r: RunBounds): string => r.noted?.head ?? r.p.html.slice(0, r.start)
export const closeOf = (r: RunBounds): string => r.noted?.close ?? r.p.html.slice(r.tail)

/** layerRun by searching the markup for each layer's, in order. */
function searchRun(p: LayerPart): Run | null {
  const kids = p.children!
  const starts: number[] = []
  const ends: number[] = []
  let at = 0
  let first = 0
  for (let i = 0; i < kids.length; i++) {
    const s = p.html.indexOf(kids[i].html, at)
    if (s < 0) return null
    if (i > 0 && s !== at) first = i
    starts.push(s)
    at = s + kids[i].html.length
    ends.push(at)
  }
  if (!CLOSING.test(p.html.slice(at))) return null
  return { first, starts: starts.slice(first), ends: ends.slice(first), tail: at }
}
