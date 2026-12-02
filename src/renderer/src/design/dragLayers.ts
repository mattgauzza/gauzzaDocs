import type { LayerPart } from '../../../shared/design/render'
import { layerRun } from './cull'

// While layers are dragged on a large artboard, the board keeps still what lies below them, the moving layers draw in
// an SVG of their own on top, and what lies above them draws over that, so stacking stays right and the board is never
// painted again until the drag ends. Pure: which parts go where. BoardSvg does the drawing.

/** The parts of an artboard's drawing split around the layers being dragged. */
export interface DragSplit {
  /** what stays on the board: everything drawn before the first moving layer */
  below: LayerPart[]
  /** the moving layers, each inside pieces of the groups that hold it */
  moving: LayerPart[]
  /** everything drawn after the first moving layer that isn't moving, inside pieces of its groups */
  above: LayerPart[]
  /** the keys of the layers whose elements leave the board (moving or above, at any depth), in drawing order */
  lifted: string[]
}

/**
 * Splits `parts` (an artboard's top layers, in drawing order) around the layers whose keys are in `moving`. A layer at
 * the top goes to one list whole (the same object). A group holding a moving layer is cut into pieces, each its own
 * markup with only some of its layers (a soft mask's layer stays in every piece), so each list draws in order and the
 * group's clip, mask and transform hold for every piece; a group whose layers can't be found in its markup moves
 * whole. Layers between two moving ones go above: the overlay holds all the moving layers in one place.
 */
export function splitForDrag(parts: LayerPart[], moving: ReadonlySet<string>): DragSplit {
  const lifted: string[] = []
  let started = false
  const holds = (p: LayerPart): boolean => !!p.children?.some(k => moving.has(k.key) || holds(k))
  const split = (list: LayerPart[]): { below: LayerPart[]; moving: LayerPart[]; above: LayerPart[] } => {
    const here = { below: [] as LayerPart[], moving: [] as LayerPart[], above: [] as LayerPart[] }
    for (const p of list) {
      if (moving.has(p.key)) {
        here.moving.push(p)
        lifted.push(p.key)
        started = true
        continue
      }
      if (started) {
        here.above.push(p)
        lifted.push(p.key)
        continue
      }
      if (!holds(p)) {
        here.below.push(p)
        continue
      }
      const run = layerRun(p)
      if (!run) {
        here.moving.push(p)
        lifted.push(p.key)
        started = true
        continue
      }
      const kids = p.children!
      const inner = split(kids.slice(run.first))
      const piece = (some: LayerPart[]): LayerPart => ({
        ...p,
        html: p.html.slice(0, run.starts[0]) + some.map(k => k.html).join('') + p.html.slice(run.tail),
        children: [...kids.slice(0, run.first), ...some]
      })
      if (inner.below.length) here.below.push(piece(inner.below))
      if (inner.moving.length) here.moving.push(piece(inner.moving))
      if (inner.above.length) here.above.push(piece(inner.above))
    }
    return here
  }
  const top = split(parts)
  // nothing moving: the very list
  if (!top.moving.length) return { below: parts, moving: [], above: [], lifted: [] }
  return { ...top, lifted }
}
