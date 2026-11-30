import { KIT_PREFIX, kitColorRef, kitName } from '../../../shared/design/kit'
import type { Design, Layer } from '../../../shared/design/types'
import { styleProps } from '../../../shared/ops/designLayers'

// The style Edit > Copy style (Ctrl+Alt+C) holds for Paste style (Ctrl+Alt+V), R24: in memory for this window, shared
// by every design tab (so it's module state, not one editor's), and never on the system clipboard.

interface Held {
  /** the style as it is, style references and all */
  props: Record<string, unknown>
  kitId?: string
  linked: Map<string, string>
  /** with named colors and definitions for pasting between designs */
  resolved: Record<string, unknown>
}
let held: Held | null = null

/** Holds a layer's style for pasting. */
export function copyStyle(design: Design, l: Layer): void {
  held = {
    props: styleProps(design, l, { resolve: false }), resolved: styleProps(design, l, { resolve: true }),
    kitId: design.kit?.kitId,
    linked: new Map(design.kit?.items.filter(i => i.kind === 'color').map(i => [kitColorRef(i), i.itemId]))
  }
}

/**
 * The held style as props for pasteStyle into `design`, null with none. Each paint is decided on its own, whatever the
 * design ids (Ruling 18, R24): a `style:<name>` stays only where `design` has a color style of that name, else it's
 * the color it had when copied. A paint whose style had no color even then (it was already missing) is left out.
 */
export function styleToPaste(design: Design): Record<string, unknown> | null {
  if (!held) return null
  const names = new Set((design.styles?.colors ?? []).map(c => c.name))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(held.props)) {
    const ref = typeof v === 'string' && v.startsWith('style:') ? v.slice(6) : null
    const id = ref === null ? undefined : held.linked.get(ref)
    const linked = id !== undefined && design.kit?.kitId === held.kitId
      ? design.kit?.items.find(i => i.kind === 'color' && i.itemId === id) : undefined
    if (linked && names.has(kitColorRef(linked))) {
      const saved = kitColorRef(linked)
      out[k] = saved === kitName(linked.name) ? 'style:' + saved : { type: 'style', ref: saved }
    } else if (ref !== null && id === undefined && names.has(ref)) {
      out[k] = ref.startsWith(KIT_PREFIX) ? { type: 'style', ref } : v
    } else if (ref === null) out[k] = structuredClone(v)
    else if (typeof held.resolved[k] === 'string' && !(held.resolved[k] as string).startsWith('style:')) out[k] = held.resolved[k]
  }
  if (held.resolved.brushDef) out.brush = structuredClone(held.resolved.brushDef)
  return out
}

/** Forgets the held style (tests). */
export function clearStyle(): void {
  held = null
}
