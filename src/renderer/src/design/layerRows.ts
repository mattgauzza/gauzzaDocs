import { arrangeRows, type ArrangeDirection } from '../../../shared/design/arrange'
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

export function scopeAfterDuplicate(scope: string | null, originals: string[], copies: string[]): string | null {
  if (!scope || !originals.includes(scope)) return scope
  return copies.length === 1 ? copies[0] : null
}

/** An explicitly selected group already carries all of its descendants. */
export function groupTargets(board: Artboard, ids: string[]): string[] {
  if (ids.length < 2) return []
  const selected = new Set(ids)
  const targets = new Set<string>()
  const parents = new Set<Layer | null>()
  const visit = (siblings: Layer[], parent: Layer | null) => {
    for (const layer of siblings) {
      if (selected.has(layer.id)) {
        targets.add(layer.id)
        parents.add(parent)
      } else if (layer.type === 'group') {
        visit(layer.children, layer)
      }
    }
  }
  visit(board.layers, null)
  return targets.size >= 2 && parents.size === 1 ? ids.filter(id => targets.has(id)) : []
}

export const ARRANGE_KEYS: { code: 'BracketRight' | 'BracketLeft'; shift: boolean; to: ArrangeDirection }[] = [
  { code: 'BracketRight', shift: false, to: 'forward' },
  { code: 'BracketRight', shift: true, to: 'front' },
  { code: 'BracketLeft', shift: false, to: 'backward' },
  { code: 'BracketLeft', shift: true, to: 'back' }
]

/** Move selected runs one row or pack them at an end of their own sibling list. */
export function moveRowOps(board: Artboard, ids: string[], to: ArrangeDirection): AgentOp[] {
  const ops: AgentOp[] = []
  if (ids.length) {
    arrangeRows(board.layers, new Set(ids), to, (_siblings, _ordered, moved) => {
      for (const row of moved) ops.push({ op: 'move', layer: row.id, to })
    })
  }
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
