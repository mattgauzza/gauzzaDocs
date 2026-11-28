import type { Point } from '../../../shared/design/geometry'

// The design editor's drawing tools: their keys and labels, and the shape a drag draws. Pure.

export type Tool = 'select' | 'rect' | 'ellipse' | 'line' | 'pen' | 'text' | 'image' | 'connector' | 'eyedropper' | 'hand'

/** The tools in the order the strip shows them. */
export const TOOLS: Tool[] = ['select', 'hand', 'rect', 'ellipse', 'line', 'pen', 'text', 'image', 'connector', 'eyedropper']

/** One key picks a tool, while focus isn't in a field. The picture tool is Ctrl+Shift+K. */
export const TOOL_KEYS: Record<string, Tool> = {
  v: 'select', r: 'rect', o: 'ellipse', l: 'line', p: 'pen', t: 'text', x: 'connector', i: 'eyedropper', h: 'hand'
}

export const TOOL_LABELS: Record<Tool, string> = {
  select: 'Move (V)',
  rect: 'Rectangle (R)',
  ellipse: 'Ellipse (O)',
  line: 'Line (L)',
  pen: 'Pen (P)',
  text: 'Text (T)',
  image: 'Picture (Ctrl+Shift+K)',
  connector: 'Connector (X)',
  eyedropper: 'Eyedropper (I)',
  hand: 'Hand (H)'
}

/** The size of a shape made by a click, and the length of a line. */
const CLICK_SIZE = 100
const SHAPE_FILL = '#d9d9d9'

/** Rounded to 0.01 (and never -0). */
const r2 = (v: number): number => Math.round(v * 100) / 100 + 0

/**
 * The shape a drag draws, as the type and props an `add` op takes. `from` and `to` are artboard points; `toParent` maps
 * them into the space the shape is added to (the inverse of the entered group's `outer`, or the identity), and the box
 * is worked out there, since that is where x, y, width and height are read. Shift keeps a rectangle or ellipse square
 * and turns a line to the nearest 45 degrees. Alt draws from the center (a line out from its start both ways). A click
 * with no drag (`to` the same as `from`) makes a 100 x 100 shape centered on it, or a line 100 long to the right. A line
 * runs corner to corner of its box, so one drawn up and to the right is the down and right box, flipped.
 */
export function shapeFromDrag(
  tool: 'rect' | 'ellipse' | 'line',
  from: Point,
  to: Point,
  mods: { shift: boolean; alt: boolean },
  toParent: (p: Point) => Point
): { type: string; props: Record<string, unknown> } {
  const a = toParent(from)
  const b = toParent(to)
  const click = a[0] === b[0] && a[1] === b[1]
  let dx = b[0] - a[0]
  let dy = b[1] - a[1]
  if (tool === 'line') {
    if (click) [dx, dy] = [CLICK_SIZE, 0]
    else if (mods.shift) {
      const step = Math.PI / 4
      const angle = Math.round(Math.atan2(dy, dx) / step) * step
      const len = Math.hypot(dx, dy)
      ;[dx, dy] = [len * Math.cos(angle), len * Math.sin(angle)]
    }
    const [px, py] = mods.alt && !click ? [a[0] - dx, a[1] - dy] : a
    const [qx, qy] = [a[0] + dx, a[1] + dy]
    const props: Record<string, unknown> = {
      x: r2(Math.min(px, qx)), y: r2(Math.min(py, qy)), width: r2(Math.abs(qx - px)), height: r2(Math.abs(qy - py)),
      stroke: '#000000', strokeWidth: 2
    }
    if ((qx - px) * (qy - py) < 0) props.scaleY = -1
    return { type: 'line', props }
  }
  let box: [number, number, number, number]
  if (click) box = [a[0] - CLICK_SIZE / 2, a[1] - CLICK_SIZE / 2, CLICK_SIZE, CLICK_SIZE]
  else {
    if (mods.shift) {
      const side = Math.max(Math.abs(dx), Math.abs(dy))
      ;[dx, dy] = [(dx < 0 ? -1 : 1) * side, (dy < 0 ? -1 : 1) * side]
    }
    const [x0, y0] = mods.alt ? [a[0] - dx, a[1] - dy] : a
    const [x1, y1] = [a[0] + dx, a[1] + dy]
    box = [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)]
  }
  return { type: tool, props: { x: r2(box[0]), y: r2(box[1]), width: r2(box[2]), height: r2(box[3]), fill: SHAPE_FILL } }
}
