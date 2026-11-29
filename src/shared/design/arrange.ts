import type { Layer } from './types'

export type ArrangeDirection = 'forward' | 'backward' | 'front' | 'back'

export function isArrangeDirection(value: unknown): value is ArrangeDirection {
  return value === 'forward' || value === 'backward' || value === 'front' || value === 'back'
}

/** Reports each changed sibling list and its moved layers, in the order single-layer ops would run. */
export function arrangeRows(
  siblings: Layer[], selected: ReadonlySet<string>, to: ArrangeDirection,
  update: (siblings: Layer[], ordered: Layer[], moved: Layer[]) => void
): void {
  const picked: Layer[] = []
  const rest: Layer[] = []
  const moved: Layer[] = []
  const toEnd = to === 'front' || to === 'back'
  const ordered = toEnd ? null : siblings.slice()
  const forward = to === 'forward'
  let gap = -1
  let needsPacking = false
  for (let step = 0; step < siblings.length; step++) {
    const i = forward ? siblings.length - step - 1 : step
    const row = siblings[i]
    if (selected.has(row.id)) {
      if (!ordered) {
        if (to === 'back' && rest.length) needsPacking = true
        picked.push(row)
      } else if (gap !== -1) {
        ordered[i] = ordered[gap]
        ordered[gap] = row
        gap = i
        moved.push(row)
      }
    } else {
      if (!ordered) {
        if (to === 'front' && picked.length) needsPacking = true
        rest.push(row)
      } else {
        gap = i
      }
      if (row.type === 'group') arrangeRows(row.children, selected, to, update)
    }
  }
  if (ordered && moved.length) update(siblings, ordered, moved)
  if (needsPacking) {
    // Each move to an end inserts there, so run from the opposite end to keep the selection's order.
    if (to === 'front') update(siblings, rest.concat(picked), picked)
    else update(siblings, picked.concat(rest), picked.reverse())
  }
}
