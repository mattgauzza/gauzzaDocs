import { walk } from '../../../shared/design/model'
import type { Artboard, Layer } from '../../../shared/design/types'
import type { AgentOp } from '../../../shared/types'

export function drawTarget(board: Artboard, sel: { ids: string[]; scope: string | null }): string | null {
  const selected = sel.ids.length === 1 ? sel.ids[0] : null
  if (!sel.scope && !selected) return null
  let entered: string | null = null
  let plain: string | null = null
  walk(board.layers, layer => {
    if (layer.type !== 'group') return
    if (layer.id === sel.scope) entered = layer.id
    if (layer.id === selected && !layer.clip) plain = layer.id
  })
  return entered ?? plain
}

export function duplicateOps(ids: string[], inPlace: boolean, offset: number): AgentOp[] {
  return ids.map(layer => ({ op: 'duplicate', layer, ...(inPlace ? {} : { dx: offset, dy: offset }) }))
}

/** Move each selected run one row, keeping it in its own sibling list. */
export function moveRowOps(board: Artboard, ids: string[], to: 'forward' | 'backward'): AgentOp[] {
  const selected = new Set(ids)
  const ops: AgentOp[] = []
  const visit = (siblings: Layer[]) => {
    const rows = to === 'forward' ? [...siblings].reverse() : siblings
    let room = false
    for (const row of rows) {
      if (selected.has(row.id)) {
        if (room) ops.push({ op: 'move', layer: row.id, to })
      } else {
        room = true
        if (row.type === 'group') visit(row.children)
      }
    }
  }
  if (selected.size) visit(board.layers)
  return ops
}

export function rowFlags(layer: Layer): { eye: 'shown' | 'hover'; lock: 'shown' | 'hover' } {
  return { eye: layer.visible ? 'hover' : 'shown', lock: layer.locked ? 'shown' : 'hover' }
}

export function sharedValue<T>(layers: Layer[], read: (layer: Layer) => T): T | 'mixed' | null {
  if (!layers.length) return null
  const first = read(layers[0])
  return layers.every(layer => Object.is(read(layer), first)) ? first : 'mixed'
}

export function opacityEdit(draft: string | null, value: number | 'mixed' | null): number | null {
  if (!draft?.trim() || value === null) return null
  const percent = Number(draft)
  if (!Number.isFinite(percent)) return null
  const next = Math.min(100, Math.max(0, percent)) / 100
  return next === value ? null : next
}
