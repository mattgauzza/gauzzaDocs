import { BUILTIN_BRUSHES } from '../design/brushes'
import type { Design } from '../design/types'
import type { AgentOp } from '../types'

/**
 * The brush ids an op names for a stroke: `props.brush` (add and set, which is where the flags and the Pencil put it),
 * `style.brush` and a string `style.brushDef` (pasteStyle) and a top-level `brush`, in the op and in each op of an `apply` batch. These are every way a
 * brush id reaches brushIdFor: writeProps (add, set, pasteStyle) and the brush op's own `def`, which isn't an id. Only these fields, so a brush op's own `id` or `def`
 * and any other property called "brush" are not taken for a stroke's brush.
 */
export function strokeBrushIds(op: AgentOp, found = new Set<string>()): Set<string> {
  const { brush, props, style, ops } = op as { brush?: unknown; props?: { brush?: unknown } | null; style?: { brush?: unknown; brushDef?: unknown } | null; ops?: unknown }
  if (typeof brush === 'string') found.add(brush)
  // pasteStyle takes brushDef as brush too, and a string there is an id like any other
  if (style && typeof style === 'object') for (const v of [style.brush, style.brushDef]) if (typeof v === 'string') found.add(v)
  if (props && typeof props === 'object' && typeof props.brush === 'string') found.add(props.brush)
  if (Array.isArray(ops)) for (const item of ops) if (item && typeof item === 'object') strokeBrushIds(item as AgentOp, found)
  return found
}

/**
 * True when the op names a brush that isn't built in, isn't in the design and isn't in `loadedIds` (the library as it was
 * last read), so the library should be read again before the op is worked out. Reading only for unknown ids keeps plain
 * ops from touching the library folder.
 */
export function needsLibraryRefresh(design: Design, op: AgentOp, loadedIds: Iterable<string>): boolean {
  const known = new Set<string>([...BUILTIN_BRUSHES.map(b => b.id), ...(design.brushes ?? []).map(b => b.id), ...loadedIds, 'none'])
  for (const id of strokeBrushIds(op)) if (!known.has(id)) return true
  return false
}
