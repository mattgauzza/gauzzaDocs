import type { Artboard, Component, Design, Layer } from '../design/types'

/**
 * After an op edits a copy of a design, swaps every part that came out equal back to the original's object. A later cache
 * keyed by layer object then only redraws what the edit really changed. A parent is the original too when its own fields
 * and all its children are. Layers match by id within the same parent, artboards and components by id.
 */
export function keepUnchanged(before: Design, after: Design): Design {
  const artboards = reuseList(before.artboards, after.artboards, reuseArtboard)
  const components = reuseList(before.components, after.components, reuseComponent)
  const styles = same(before.styles, after.styles) ? before.styles : after.styles
  const brushes = same(before.brushes, after.brushes) ? before.brushes : after.brushes
  const next: Design = { ...after, artboards, components, styles }
  if (brushes === undefined) delete next.brushes
  else next.brushes = brushes
  return artboards === before.artboards && components === before.components && same(before, next, ['artboards', 'components']) ? before : next
}

function reuseArtboard(before: Artboard, after: Artboard): Artboard {
  const layers = reuseList(before.layers, after.layers, reuseLayer)
  return layers === before.layers && same(before, after, ['layers']) ? before : { ...after, layers }
}

function reuseComponent(before: Component, after: Component): Component {
  const root = reuseLayer(before.root, after.root) as Component['root']
  return root === before.root && same(before, after, ['root']) ? before : { ...after, root }
}

function reuseLayer(before: Layer, after: Layer): Layer {
  if (before.type !== 'group' || after.type !== 'group') return same(before, after) ? before : after
  const children = reuseList(before.children, after.children, reuseLayer)
  return children === before.children && same(before, after, ['children']) ? before : { ...after, children }
}

/** The `before` array itself when every item came back as its original in the same order, else a new one of reused items. */
function reuseList<T extends { id: string }>(before: T[], after: T[], reuse: (b: T, a: T) => T): T[] {
  const byId = new Map<string, T>()
  for (const b of before) if (!byId.has(b.id)) byId.set(b.id, b)
  const items = after.map(a => {
    const b = byId.get(a.id)
    return b ? reuse(b, a) : a
  })
  return items.length === before.length && items.every((x, i) => x === before[i]) ? before : items
}

/** Deep equality for plain data and typed arrays, leaving at the first difference. `skip` names top-level keys to ignore. */
function same(a: unknown, b: unknown, skip?: string[]): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  if (ArrayBuffer.isView(a) || ArrayBuffer.isView(b)) {
    if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
    return true
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!same(a[i], b[i])) return false
    return true
  }
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  let count = 0
  for (const k in x) {
    if (skip?.includes(k)) continue
    count++
    if (!Object.prototype.hasOwnProperty.call(y, k) || !same(x[k], y[k])) return false
  }
  let other = 0
  for (const k in y) if (!skip?.includes(k)) other++
  return count === other
}

/**
 * The `before` asset map itself when the op left every asset as it was (same names, same byte arrays): the editor's
 * drawing cache reads the map's identity, so a fresh copy on every edit would redraw every layer.
 */
export function keepAssets<T>(before: Record<string, T>, after: Record<string, T>): Record<string, T> {
  let count = 0
  for (const k in after) {
    if (!Object.prototype.hasOwnProperty.call(before, k) || before[k] !== after[k]) return after
    count++
  }
  return count === Object.keys(before).length ? before : after
}
