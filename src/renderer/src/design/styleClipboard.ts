import type { Design, Layer } from '../../../shared/design/types'
import { styleProps } from '../../../shared/ops/designLayers'

// The style Edit > Copy style (Ctrl+Alt+C) holds for Paste style (Ctrl+Alt+V), R24: in memory for this window, shared
// by every design tab (so it's module state, not one editor's), and never on the system clipboard.

interface Held {
  /** the design it was copied from */
  designId: string
  /** the style as it is, style references and all, for the same design */
  props: Record<string, unknown>
  /** with color styles turned into their colors, for another design (which may not have those styles) */
  resolved: Record<string, unknown>
}
let held: Held | null = null

/** Holds a layer's style for pasting. */
export function copyStyle(design: Design, l: Layer): void {
  held = { designId: design.id, props: styleProps(design, l, { resolve: false }), resolved: styleProps(design, l, { resolve: true }) }
}

/** The held style as props for pasteStyle into `design`: as copied into the same design, resolved into another; null with none. */
export function styleToPaste(design: Design): Record<string, unknown> | null {
  if (!held) return null
  return structuredClone(held.designId === design.id ? held.props : held.resolved)
}

/** Forgets the held style (tests). */
export function clearStyle(): void {
  held = null
}
