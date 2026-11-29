import { fitStroke, type StrokePoint } from '../../../shared/design/fit'
import { type Matrix as PathMatrix, parsePath, pathBounds, pathToString, transformPath, translate } from '../../../shared/design/path'
import type { Point } from '../../../shared/design/geometry'
import { type Matrix, type Placed, apply, invert } from './selection'

// The design editor's drawing tools: their keys and labels, and the shape a drag draws. Pure.

export type Tool = 'select' | 'rect' | 'ellipse' | 'polygon' | 'star' | 'line' | 'pen' | 'pencil' | 'text' | 'image' | 'connector' | 'eyedropper' | 'hand'

/** The tools in the order the strip shows them. */
export const TOOLS: Tool[] = ['select', 'hand', 'rect', 'ellipse', 'polygon', 'star', 'line', 'pen', 'pencil', 'text', 'image', 'connector', 'eyedropper']

/** One key picks a tool, while focus isn't in a field. The picture tool is Ctrl+Shift+K. */
export const TOOL_KEYS: Record<string, Tool> = {
  v: 'select', r: 'rect', o: 'ellipse', y: 'polygon', s: 'star', l: 'line', p: 'pen', n: 'pencil', t: 'text', x: 'connector', i: 'eyedropper', h: 'hand'
}

export const TOOL_LABELS: Record<Tool, string> = {
  select: 'Move (V)',
  rect: 'Rectangle (R)',
  ellipse: 'Ellipse (O)',
  polygon: 'Polygon (Y)',
  star: 'Star (S)',
  line: 'Line (L)',
  pen: 'Pen (P)',
  pencil: 'Pencil (N)',
  text: 'Text (T)',
  image: 'Picture (Ctrl+Shift+K)',
  connector: 'Connector (X)',
  eyedropper: 'Eyedropper (I)',
  hand: 'Hand (H)'
}

/** Pencil fit tolerance in screen pixels. */
export const PENCIL_SMOOTHING = { low: 1, medium: 2.5, high: 5 } as const

export interface PencilSettings {
  size: number
  smoothing: keyof typeof PENCIL_SMOOTHING
}

/** Fit at artboard precision before mapping the curves through the group's rendered transform. */
export function fitPencilPath(points: StrokePoint[], tolerance: number, toParent: PathMatrix | null): { d: string; x: number; y: number } | null {
  const fit = fitStroke(points, tolerance)
  if (!fit) return null
  const artboard = parsePath(fit.d)
  const local = toParent ? transformPath(artboard, toParent) : artboard
  const box = pathBounds(local)
  if (!box) return null

  // The SVG renderer translates paths in hundredths. Use an origin it can represent and keep the remainder
  // in the curves so even a heavily magnified group renders the same stroke and its box still contains it.
  const x = Math.floor(box.x * 100) / 100
  const y = Math.floor(box.y * 100) / 100
  const inBox = transformPath(local, translate(-x, -y))
  return { d: pathToString(inBox, toParent ? String : undefined), x, y }
}

/**
 * Whether the selection's resize and rotate handles show (and an artboard's label takes a press) with this tool in hand.
 * Only the select tool uses them; every other tool gets the press, so it draws, pans or picks instead.
 */
export const handlesFor = (tool: Tool): boolean => tool === 'select'

/** The size of a shape made by a click, and the length of a line. */
const CLICK_SIZE = 100
const SHAPE_FILL = '#d9d9d9'

/** Rounded to 0.01 (and never -0). */
const r2 = (v: number): number => Math.round(v * 100) / 100 + 0

/**
 * The shape a drag draws, as the type and props an `add` op takes. `from` and `to` are artboard points; `toParent` maps
 * them into the space the shape is added to (the inverse of the entered group's `outer`, or the identity), and the box
 * is worked out there, since that is where x, y, width and height are read. Shift keeps a rectangle, ellipse, polygon or star square
 * and turns a line to the nearest 45 degrees. Alt draws from the center (a line out from its start both ways). A click
 * with no drag (`to` the same as `from`) makes a 100 x 100 shape centered on it, or a line 100 long to the right. A line
 * runs corner to corner of its box, so one drawn up and to the right is the down and right box, flipped.
 */
export function shapeFromDrag(
  tool: 'rect' | 'ellipse' | 'polygon' | 'star' | 'line',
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

/**
 * Where a shape drawn inside the entered group goes: its id (the add op's `parent`) and `toParent`, which maps artboard
 * points into the space the group's children are placed in (the inverse of the group's own matrix, as drawn). With no
 * group, or one that can't be inverted (scaled to nothing), it's the artboard itself.
 */
export function parentSpace(group: Placed | null | undefined): { parent: string | null; matrix: Matrix | null; toParent: (p: Point) => Point } {
  const inv = group?.layer.type === 'group' ? invert(group.matrix) : null
  if (!group || !inv) return { parent: null, matrix: null, toParent: p => p }
  return { parent: group.layer.id, matrix: group.matrix, toParent: p => apply(inv, p) }
}

/** An axis-aligned rectangle on the screen. */
export interface Rect { left: number; top: number; right: number; bottom: number }

/**
 * The artboard "in view": the one whose drawn rectangle covers the middle of the viewport; failing that the one with the
 * most of itself showing; failing that the `selected` one, else the first. null when there are none.
 */
export function boardInView(boards: { id: string; rect: Rect }[], view: Rect, selected: string | null): string | null {
  if (!boards.length) return null
  const cx = (view.left + view.right) / 2
  const cy = (view.top + view.bottom) / 2
  const at = boards.find(b => cx >= b.rect.left && cx <= b.rect.right && cy >= b.rect.top && cy <= b.rect.bottom)
  if (at) return at.id
  let best: { id: string; area: number } | null = null
  for (const b of boards) {
    const w = Math.min(b.rect.right, view.right) - Math.max(b.rect.left, view.left)
    const h = Math.min(b.rect.bottom, view.bottom) - Math.max(b.rect.top, view.top)
    const area = w > 0 && h > 0 ? w * h : 0
    if (area > 0 && (!best || area > best.area)) best = { id: b.id, area }
  }
  if (best) return best.id
  return boards.find(b => b.id === selected)?.id ?? boards[0].id
}
