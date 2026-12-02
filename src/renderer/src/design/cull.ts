import type { Box } from '../../../shared/design/geometry'
import type { LayerPart } from '../../../shared/design/render'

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
  const run = layerRun(p)
  if (!run) return p
  const kids = p.children.slice(run.first).map(k => cullPart(k, view, margin, prefix))
  if (kids.every((k, i) => k === p.children![run.first + i])) return p
  // the layers' markup is swapped in place, in order; a soft mask's layer before `first` stays as it is
  let html = p.html.slice(0, run.starts[0])
  for (let i = 0; i < kids.length; i++) {
    html += kids[i].html
    html += p.html.slice(run.ends[i], run.starts[i + 1] ?? run.tail)
  }
  return { ...p, html: html + p.html.slice(run.tail), children: [...p.children.slice(0, run.first), ...kids] }
}

/**
 * Where the group's layers that sit together as the last children of one element are in its markup (`first` is the
 * first of them; those before it, a soft mask's layer, live apart and are never touched). null when they can't be found
 * in order or aren't last in their element.
 */
export function layerRun(p: LayerPart): { first: number; starts: number[]; ends: number[]; tail: number } | null {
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
