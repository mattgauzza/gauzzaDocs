import type { Design, Layer } from '../../../shared/design/types'
import { styleProps } from '../../../shared/ops/designLayers'

// The style Edit > Copy style (Ctrl+Alt+C) holds for Paste style (Ctrl+Alt+V), R24: in memory for this window, shared
// by every design tab (so it's module state, not one editor's), and never on the system clipboard.

interface Held {
  /** the design it was copied from */
  designId: string
  /** the style as it is, style references and all */
  props: Record<string, unknown>
  /** with color styles turned into their colors, for a design that lacks those styles */
  resolved: Record<string, unknown>
}
let held: Held | null = null

/** Holds a layer's style for pasting. */
export function copyStyle(design: Design, l: Layer): void {
  held = { designId: design.id, props: styleProps(design, l, { resolve: false }), resolved: styleProps(design, l, { resolve: true }) }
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
    if (ref === null || ref.startsWith('kit/') || names.has(ref)) out[k] = structuredClone(v)
    else if (typeof held.resolved[k] === 'string' && !(held.resolved[k] as string).startsWith('style:')) out[k] = held.resolved[k]
  }
  return out
}

/** Forgets the held style (tests). */
export function clearStyle(): void {
  held = null
}
