import type { Layer } from './types'

export type ArrangeDirection = 'forward' | 'backward' | 'front' | 'back'

export function isArrangeDirection(value: unknown): value is ArrangeDirection {
  return value === 'forward' || value === 'backward' || value === 'front' || value === 'back'
}

/** Reports each changed sibling list and its moved layers, in the order single-layer ops would run. */
export function arrangeRows(
  siblings: Layer[], selected: ReadonlySet<string>, to: ArrangeDirection,
  update: (siblings: Layer[], ordered: Layer[], moved: Layer[], first: number) => void,
  preserveMaskOrder = false
): void {
  arrange(siblings, 0)

  function arrange(siblings: Layer[], first: number) {
    const picked: Layer[] = []
    const rest: Layer[] = []
    const moved: Layer[] = []
    const toEnd = to === 'front' || to === 'back'
    const ordered = toEnd ? null : siblings.slice()
    const forward = to === 'forward'
    let gap = -1
    let needsPacking = false
    for (let step = 0; step < siblings.length - first; step++) {
      const i = forward ? siblings.length - step - 1 : step + first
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
        descend(row)
      }
    }
    if (first && !selected.has(siblings[0].id)) descend(siblings[0])
    if (ordered && moved.length) update(siblings, ordered, moved, first)
    if (needsPacking) {
      // Each move to an end inserts there, so run from the opposite end to keep the selection's order.
      if (to === 'front') update(siblings, siblings.slice(0, first).concat(rest, picked), picked, first)
      else update(siblings, siblings.slice(0, first).concat(picked, rest), picked.reverse(), first)
    }
  }

  function descend(row: Layer) {
    if (row.type !== 'group') return
    const first = preserveMaskOrder && row.clip && row.children.length ? 1 : 0
    arrange(row.children, first)
  }
}
