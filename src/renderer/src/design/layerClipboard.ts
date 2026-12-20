import { type Box, boundsOf, fin } from '../../../shared/design/geometry'
import { plain } from '../../../shared/design/draft'
import type { Artboard, DesignFile, Layer } from '../../../shared/design/types'
import { carryGroup } from '../../../shared/ops/designLayers'
import type { AgentOp } from '../../../shared/types'
import { type Placed, corners, placedOn } from './selection'

// What Copy and Cut (Ctrl+C, Ctrl+X) hold for Paste in the designer: in memory for this window, shared by every design
// tab, so layers paste between artboards and files. The system clipboard gets only a mark saying they're the newest
// thing copied (and their names as text), so a picture copied elsewhere since then is what pastes.

export const LAYERS_MIME = 'application/x-gauzzadocs-layers'
/** How far each paste beside its original steps, in px. */
const STEP = 10

interface Held {
  id: string
  /** the design they came from, as it was: its styles, brushes, components and assets go along when needed */
  source: DesignFile
  board: string
  parent: string | null
  /** as they were in their own group, and as they were drawn (the turn and scale of the groups around them carried onto them) */
  layers: Layer[]
  drawn: Layer[]
  box: Box
  /** how many steps the next paste on the same artboard is moved */
  steps: number
}
let held: Held | null = null
let copies = 0

/** A layer as it's drawn, outside its groups: their turn, scale, opacity and hiding carried onto a copy of it. */
export function drawnLayer(p: Placed): Layer {
  const l = structuredClone(plain(p.layer))
  for (const g of [...p.ancestors].reverse()) if (g.type === 'group') carryGroup(g, l)
  return l
}

/** Holds layers (back to front, none inside another) for pasting. `cut`: they're leaving, so the first paste lands where they were. */
export function holdLayers(file: DesignFile, board: string, layers: Placed[], cut = false): { id: string; names: string } {
  const own = layers.map(p => plain(p.layer))
  const drawn = layers.map(drawnLayer)
  const parents = new Set(layers.map(p => p.ancestors.at(-1)?.id ?? null))
  held = {
    id: `${Date.now()}-${++copies}`, source: file, board, layers: own, drawn,
    parent: parents.size === 1 ? [...parents][0] : null, box: boundsOf(layers.flatMap(p => corners(p))), steps: cut ? 0 : 1
  }
  return { id: held.id, names: own.map(l => l.name).join('\n') }
}

export const heldLayers = (): string | null => held?.id ?? null
export function clearLayers(): void {
  held = null
}

/**
 * The op that pastes what's held onto an artboard, and the group it goes into: the one entered (`scope`), unless that
 * one is turned or scaled and isn't where the layers came from. On the artboard they were copied from they land a step
 * further each time; on another they keep their place, or are centered when that would put them off it.
 */
export function pasteOp(file: DesignFile, board: Artboard, scope: string | null): { op: AgentOp; parent: string | null } | null {
  if (!held) return null
  const home = file.design.id === held.source.design.id && board.id === held.board
  const at = scope ? placedOn(board).get(scope) : undefined
  const group = at?.layer.type === 'group' && !at.locked ? at : undefined
  const back = home && !!group && group.layer.id === held.parent
  const plainly = group && [...group.ancestors, group.layer].every(g => !fin(g.rotation, 0) && fin(g.scaleX, 1) === 1 && fin(g.scaleY, 1) === 1)
  const parent = group && (back || plainly) ? group.layer.id : null
  const b = held.box
  let [dx, dy] = [0, 0]
  if (home) dx = dy = STEP * held.steps++
  else if (b.x >= board.width || b.y >= board.height || b.x + b.w <= 0 || b.y + b.h <= 0) {
    dx = Math.round(board.width / 2 - b.x - b.w / 2)
    dy = Math.round(board.height / 2 - b.y - b.h / 2)
  }
  return { op: { op: 'paste', source: held.source, layers: back ? held.layers : held.drawn, ...(parent ? { parent } : {}), dx, dy }, parent }
}
