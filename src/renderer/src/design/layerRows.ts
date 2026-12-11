import { arrangeRows, type ArrangeDirection } from '../../../shared/design/arrange'
import { BUILTIN_BRUSHES, brushWithFreeId, sameBrush } from '../../../shared/design/brushes'
import { walk } from '../../../shared/design/model'
import type { Artboard, BrushDef, Design, Layer } from '../../../shared/design/types'
import { contains, locate } from '../../../shared/ops/designLayers'
import type { AgentOp } from '../../../shared/types'

export type BrushChoice = { def: BrushDef; source: 'built-in' | 'library' | 'design' }

export function brushChoices(design: Design, library: BrushDef[]): BrushChoice[] {
  const choices = new Map<string, BrushChoice>()
  for (const def of BUILTIN_BRUSHES) choices.set(def.id, { def, source: 'built-in' })
  for (const def of library) {
    if (!choices.has(def.id)) choices.set(def.id, { def, source: 'library' })
  }
  for (const def of design.brushes ?? []) {
    choices.delete(def.id)
    // a brush from a newer release can't be picked here: it draws as a plain stroke
    if (!def.unknownKind) choices.set(def.id, { def, source: 'design' })
  }
  return [...choices.values()]
}

export type BrushRow = { def: BrushDef; removable: boolean; shadowed: boolean; pack?: string }

/**
 * Keep an app brush with a conflicting definition visible so its preview and Delete target agree. `packs` maps a
 * library brush id to the name of the pack it came with: that row says so and is never removable (the pack is).
 */
export function brushLibraryRows(choices: BrushChoice[], library: BrushDef[], packs: ReadonlyMap<string, string> = new Map()): BrushRow[] {
  const byId = new Map(library.map(def => [def.id, def]))
  const row = (def: BrushDef, removable: boolean, shadowed: boolean): BrushRow => {
    const pack = removable ? packs.get(def.id) : undefined
    return { def, removable: removable && !pack, shadowed, ...(pack ? { pack } : {}) }
  }
  const rows = choices.map(({ def }) => {
    const stored = byId.get(def.id)
    const stock = !!stored && (def === stored || sameBrush(def, stored))
    if (stock) byId.delete(def.id)
    return row(def, stock, false)
  })
  for (const def of byId.values()) rows.push(row(def, true, true))
  return rows
}

/**
 * The brush the Pencil keeps: the listed brush it holds (so the picker shows it pressed), or its own edited copy of a
 * listed brush (same id, other settings, from the sliders). A brush no row has by id any more is dropped.
 */
export function pencilBrush(chosen: BrushDef | undefined, rows: { def: BrushDef }[]): BrushDef | undefined {
  if (!chosen) return undefined
  const same = rows.find(({ def }) => def.id === chosen.id && (def === chosen || sameBrush(def, chosen)))
  if (same) return same.def
  return rows.some(({ def }) => def.id === chosen.id) ? chosen : undefined
}

export function brushForDesign(design: Design, def: BrushDef): BrushDef {
  const saved = new Map([...(design.brushes ?? [])].map(brush => [brush.id, brush]))
  return brushWithFreeId(def, id => saved.get(id) ?? BUILTIN_BRUSHES.find(brush => brush.id === id))
}

export type LayerRow = {
  layer: Layer
  depth: number
  role: 'layer' | 'masked' | 'mask' | 'clipped'
  parent: string | null
}

export function layerRows(board: Artboard, open: Set<string>): LayerRow[] {
  const rows: LayerRow[] = []
  function visit(layer: Layer, depth: number, parent: string | null, role: LayerRow['role']) {
    const masked = layer.type === 'group' && !!layer.clip
    rows.push({ layer, depth, role: masked && role !== 'mask' ? 'masked' : role, parent })
    if (layer.type !== 'group' || !open.has(layer.id)) return

    const children = layer.children
    if (masked && children.length) visit(children[0], depth + 1, layer.id, 'mask')
    for (let i = children.length - 1; i >= (masked ? 1 : 0); i--) {
      visit(children[i], depth + (masked ? 2 : 1), layer.id, masked ? 'clipped' : 'layer')
    }
  }
  for (let i = board.layers.length - 1; i >= 0; i--) visit(board.layers[i], 0, null, 'layer')
  return rows
}

export type RowDropZone = 'before' | 'after' | 'into'

export function canDropBelow(row: LayerRow): boolean {
  return row.role !== 'mask'
}

export function rowDropZone(row: LayerRow, next: LayerRow | undefined, open: Set<string>, fraction: number): RowDropZone | null {
  if (fraction >= 0.75 && !canDropBelow(row)) return null
  if (row.layer.type === 'group' && ((fraction > 0.25 && fraction < 0.75) || (fraction >= 0.75 && open.has(row.layer.id)))) {
    return 'into'
  }
  if (fraction < 0.5) return next?.role === 'mask' ? null : 'before'
  return canDropBelow(row) ? 'after' : null
}

export function layerDragSource(board: Artboard, id: string | null) {
  if (!id) return null
  try {
    const src = locate(board, id)
    return src.parent?.clip && src.index === 0 ? null : src
  } catch {
    return null
  }
}

export type LayerDropTarget = { id: string; zone: RowDropZone }

/** Resolve a row drop by ID on the board that will receive the move. */
export function layerDropOps(board: Artboard, from: string, target: LayerDropTarget | null, open: Set<string>): AgentOp[] {
  const src = layerDragSource(board, from)
  if (!src) return []

  let parent = ''
  let index = 0
  if (target) {
    const rows = layerRows(board, open)
    const at = rows.findIndex(row => row.layer.id === target.id)
    const row = rows[at]
    if (!row || contains(src.list[src.index], row.layer.id)) return []
    if (target.zone === 'into') {
      if (row.layer.type !== 'group') return []
      parent = row.layer.id
      index = row.layer.children.length
    } else {
      if (target.zone === 'after' ? !canDropBelow(row) : rows[at + 1]?.role === 'mask') return []
      const destination = locate(board, target.id)
      parent = destination.parent?.id ?? ''
      index = destination.index + (target.zone === 'before' ? 1 : 0)
    }
  }
  if ((src.parent?.id ?? '') === parent) {
    // The move removes its subject before inserting at the destination.
    if (src.index < index) index--
    if (src.index === index) return []
  }
  return [{ op: 'move', layer: from, to: { parent, index } }]
}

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

type LayerAction = 'rename' | 'duplicate' | 'delete' | 'group' | 'ungroup' | 'visible' | 'locked'
  | 'forward' | 'backward' | 'component' | 'mask' | 'unmask' | 'compact'

export function layerMenu(sel: Layer[], siblings: boolean): { label: string; id: LayerAction | '-'; enabled: boolean }[] {
  const any = sel.length > 0
  const one = sel.length === 1
  const canGroup = sel.length >= 2 && siblings
  const group = sel.some(layer => layer.type === 'group')
  const show = sel.every(layer => !layer.visible)
  const unlock = sel.every(layer => layer.locked)
  const sep = { id: '-', label: '', enabled: false } as const
  return [
    { id: 'rename', label: 'Rename', enabled: one },
    { id: 'duplicate', label: 'Duplicate', enabled: any },
    { id: 'delete', label: 'Delete', enabled: any },
    sep,
    { id: 'group', label: 'Group', enabled: canGroup },
    { id: 'ungroup', label: 'Ungroup', enabled: group },
    sep,
    { id: 'visible', label: show ? 'Show' : 'Hide', enabled: any },
    { id: 'locked', label: unlock ? 'Unlock' : 'Lock', enabled: any },
    sep,
    { id: 'forward', label: 'Bring forward', enabled: any },
    { id: 'backward', label: 'Send backward', enabled: any },
    sep,
    { id: 'component', label: 'Create component', enabled: one || canGroup },
    { id: 'mask', label: 'Use as mask', enabled: canGroup },
    { id: 'unmask', label: 'Release mask', enabled: sel.some(layer => layer.type === 'group' && !!layer.clip) },
    sep,
    // the layers in the group nothing shows of, removed once the drawing checks the same to the eye (Object > Compact)
    { id: 'compact', label: 'Compact', enabled: one && sel[0].type === 'group' }
  ]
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
    arrangeRows(board.layers, new Set(ids), to, (_siblings, _ordered, moved, first) => {
      const destination = first && to === 'back'
        ? { parent: locate(board, moved[0].id).parent?.id, index: first }
        : to
      for (const row of moved) ops.push({ op: 'move', layer: row.id, to: destination })
    }, true)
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
