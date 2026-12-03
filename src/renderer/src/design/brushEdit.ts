import { KIND_FIELDS, withoutMisplaced } from '../../../shared/design/brushes'
import { BRISTLE_DEFAULTS, BRISTLE_RANGES } from '../../../shared/design/bristleMarks'
import type { BrushDef } from '../../../shared/design/types'

/**
 * A copy of a brush with its bristle settings and/or load changed (the fields named in `change` are merged over the
 * brush's own). It keeps the id and name, and drops a field its kind doesn't take; the op that sets a layer's brush gives an edited copy a free id.
 */
export function editedBrush(def: BrushDef, change: Partial<Pick<BrushDef, 'bristle' | 'load'>>): BrushDef {
  const next: BrushDef = { ...withoutMisplaced(def) }
  if (change.bristle) next.bristle = { ...def.bristle, ...change.bristle }
  if (change.load) next.load = { ...def.load, ...change.load } as NonNullable<BrushDef['load']>
  return next
}

/** Whether the panel shows a brush's bristle sliders, and its Ridges and Grooves sliders (KIND_FIELDS says). */
export const takesBristle = (def: BrushDef): boolean => KIND_FIELDS.bristle.kinds.includes(def.kind) && !def.unknownKind
export const takesLoad = (def: BrushDef): boolean => KIND_FIELDS.load.kinds.includes(def.kind) && !def.unknownKind

export { BRISTLE_DEFAULTS, BRISTLE_RANGES }
