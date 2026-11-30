import { BUILTIN_BRUSHES } from '../src/shared/design/brushes'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitStroke } from '../src/shared/design/fit'
import { invert, mul, parsePath, parseTransform, pathBounds, pathMeasure, pathToString, transformPath, translate } from '../src/shared/design/path'
import type { Point } from '../src/shared/design/geometry'
import { newDesign } from '../src/shared/design/model'
import type { Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { TOOLS, TOOL_KEYS, TOOL_LABELS, type Tool, boardInView, fitPencilPath, handlesFor, parentSpace, shapeFromDrag } from '../src/renderer/src/design/tools'
import { corners, placeAll } from '../src/renderer/src/design/selection'
import { ICONS as ICON_MARKUP } from '../src/shared/design/icons'
import { PEN_ICON } from '../src/renderer/src/design/ToolStrip'

test('the pen tool draws the pen-tool nib', () => {
  const nib = ICON_MARKUP['pen-tool']
  assert.equal(typeof nib, 'string')
  assert.ok(nib.length > 0)
  assert.ok(nib.includes('<path'))
  assert.equal(PEN_ICON, nib)
})

// The drawing tools' pure part: which key picks which tool, and the shape a drag (or a click) draws.

const same = (p: [number, number]) => p
const none = { shift: false, alt: false }
const box = (s: { props: Record<string, unknown> }) => [s.props.x, s.props.y, s.props.width, s.props.height]

test('a rectangle drag draws the box between its corners, with the default fill', () => {
  const s = shapeFromDrag('rect', [10, 10], [110, 60], none, same)
  assert.equal(s.type, 'rect')
  assert.deepEqual(box(s), [10, 10, 100, 50])
  assert.equal(s.props.fill, '#d9d9d9')
})

test('dragging up and to the left still draws from the upper left corner', () => {
  assert.deepEqual(box(shapeFromDrag('rect', [110, 60], [10, 10], none, same)), [10, 10, 100, 50])
})

test('Shift keeps a rectangle square, growing toward the pointer', () => {
  assert.deepEqual(box(shapeFromDrag('rect', [10, 10], [110, 60], { shift: true, alt: false }, same)), [10, 10, 100, 100])
  assert.deepEqual(box(shapeFromDrag('rect', [110, 60], [10, 10], { shift: true, alt: false }, same)), [10, -40, 100, 100])
})

test('Alt draws from the center', () => {
  assert.deepEqual(box(shapeFromDrag('rect', [100, 100], [150, 120], { shift: false, alt: true }, same)), [50, 80, 100, 40])
})

test('Shift and Alt together draw a square from the center', () => {
  assert.deepEqual(box(shapeFromDrag('ellipse', [100, 100], [150, 120], { shift: true, alt: true }, same)), [50, 50, 100, 100])
})

test('a click with no drag makes a 100 x 100 shape centered on it', () => {
  const s = shapeFromDrag('ellipse', [200, 200], [200, 200], none, same)
  assert.equal(s.type, 'ellipse')
  assert.deepEqual(box(s), [150, 150, 100, 100])
  assert.equal(s.props.fill, '#d9d9d9')
})

test('a line drag runs corner to corner of its box, black and 2 wide', () => {
  const s = shapeFromDrag('line', [0, 0], [100, 40], none, same)
  assert.equal(s.type, 'line')
  assert.deepEqual(box(s), [0, 0, 100, 40])
  assert.equal(s.props.stroke, '#000000')
  assert.equal(s.props.strokeWidth, 2)
  assert.equal(s.props.scaleY, undefined)
})

test('a line drawn up and to the right is a down-right box flipped', () => {
  const s = shapeFromDrag('line', [0, 40], [100, 0], none, same)
  assert.deepEqual(box(s), [0, 0, 100, 40])
  assert.equal(s.props.scaleY, -1)
})

test('a line drawn up and to the left is the same line as down and to the right', () => {
  const s = shapeFromDrag('line', [100, 40], [0, 0], none, same)
  assert.deepEqual(box(s), [0, 0, 100, 40])
  assert.equal(s.props.scaleY, undefined)
})

test('Shift turns a line to the nearest 45 degrees, keeping its length', () => {
  // 38.7 degrees is nearer 45 than 0
  const d = shapeFromDrag('line', [0, 0], [100, 80], { shift: true, alt: false }, same)
  const side = Math.round((Math.hypot(100, 80) / Math.SQRT2) * 100) / 100
  assert.deepEqual(box(d), [0, 0, side, side])
  // 21.8 degrees is nearer 0
  const h = shapeFromDrag('line', [0, 0], [100, 40], { shift: true, alt: false }, same)
  assert.deepEqual(box(h), [0, 0, Math.round(Math.hypot(100, 40) * 100) / 100, 0])
  // 80 degrees is nearer 90
  const v = shapeFromDrag('line', [0, 0], [20, 110], { shift: true, alt: false }, same)
  assert.equal(v.props.width, 0)
})

test('Alt draws a line out from its start both ways', () => {
  assert.deepEqual(box(shapeFromDrag('line', [50, 50], [80, 60], { shift: false, alt: true }, same)), [20, 40, 60, 20])
})

test('a click makes a line 100 long to the right', () => {
  assert.deepEqual(box(shapeFromDrag('line', [30, 70], [30, 70], none, same)), [30, 70, 100, 0])
})

test('coordinates are rounded to 0.01', () => {
  const s = shapeFromDrag('rect', [10.123456, 10.987654], [110.5551, 60.4449], none, same)
  assert.deepEqual(box(s), [10.12, 10.99, 100.43, 49.46])
})

// the whole way: place the layers, derive the group's space, draw, add it with its parent through the op, place again
const layerBase = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
async function drawnInside(tool: 'rect' | 'ellipse' | 'line', turn: Partial<Layer>, from: Point, to: Point) {
  const design = newDesign('instagram')
  const kid = { ...layerBase, id: 'kid', name: 'kid', type: 'rect', x: 100, y: 100, width: 200, height: 100, fill: { type: 'color', color: '#cccccc' } } as Layer
  const g = { ...layerBase, ...turn, id: 'g', name: 'g', type: 'group', x: 100, y: 100, width: 200, height: 100, children: [kid] } as Layer
  design.artboards[0].layers = [g]
  const file = { design, assets: {} }
  const board = file.design.artboards[0]
  const entered = placeAll(board.layers, board).find(p => p.layer.id === 'g')
  const { parent, toParent } = parentSpace(entered)
  const shape = shapeFromDrag(tool, from, to, none, toParent)
  const r = await applyDesignOp(file, { op: 'add', artboard: board.id, type: shape.type, props: shape.props, ...(parent ? { parent } : {}) }, {})
  const after = r.file!.design.artboards[0]
  const id = (r.result as { ids: string[] }).ids[0]
  const placed = placeAll(after.layers, after).find(p => p.layer.id === id)!
  assert.deepEqual(placed.ancestors.map(a => a.id), ['g'])
  return corners(placed)
}
const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05

test('a rectangle drawn inside a group turned 90 degrees lands on the drag points', async () => {
  const [from, to]: [Point, Point] = [[170, 90], [230, 160]]
  const c = await drawnInside('rect', { rotation: 90 }, from, to)
  assert.ok(c.some(p => near(p, from)), `${c} has no corner at ${from}`)
  assert.ok(c.some(p => near(p, to)), `${c} has no corner at ${to}`)
})

test('a rectangle drawn inside a group turned 30 degrees and scaled lands on the drag points', async () => {
  const [from, to]: [Point, Point] = [[160, 120], [260, 190]]
  const c = await drawnInside('rect', { rotation: 30, scaleX: 1.5, scaleY: 0.8 }, from, to)
  assert.ok(c.some(p => near(p, from)), `${c} has no corner at ${from}`)
  assert.ok(c.some(p => near(p, to)), `${c} has no corner at ${to}`)
})

test('a line drawn inside a turned and scaled group runs from the start to the end of the drag', async () => {
  const [from, to]: [Point, Point] = [[160, 120], [260, 90]]
  const c = await drawnInside('line', { rotation: 30, scaleX: 1.5, scaleY: 0.8 }, from, to)
  assert.ok(c.some(p => near(p, from)) && c.some(p => near(p, to)))
})

test('the artboard in view covers the middle of the viewport, else shows the most, else is the selected one', () => {
  const view = { left: 0, top: 0, right: 100, bottom: 100 }
  const a = { id: 'a', rect: { left: -300, top: 0, right: 60, bottom: 100 } }
  const b = { id: 'b', rect: { left: 80, top: 0, right: 400, bottom: 100 } }
  assert.equal(boardInView([a, b], view, 'b'), 'a') // the middle (50,50) is on a
  // nothing covers the middle (50,50): b shows 45 across, a 40
  assert.equal(boardInView([{ id: 'a', rect: { left: -300, top: 0, right: 40, bottom: 100 } }, { id: 'b', rect: { left: 55, top: 0, right: 400, bottom: 100 } }], view, 'a'), 'b')
  const c = { id: 'c', rect: { left: 70, top: 0, right: 500, bottom: 100 } }
  assert.equal(boardInView([{ id: 'a', rect: { left: -300, top: 0, right: 40, bottom: 100 } }, c], view, 'c'), 'a') // 40 shown vs 30
  const away = { left: 500, top: 500, right: 600, bottom: 600 }
  assert.equal(boardInView([{ id: 'a', rect: away }, { id: 'b', rect: away }], view, 'b'), 'b')
  assert.equal(boardInView([{ id: 'a', rect: away }], view, 'zzz'), 'a')
  assert.equal(boardInView([], view, null), null)
})

test('the keys and labels', () => {
  assert.equal(TOOL_KEYS.r, 'rect')
  const keys: Record<string, Tool> = { v: 'select', o: 'ellipse', l: 'line', p: 'pen', t: 'text', x: 'connector', i: 'eyedropper', h: 'hand', y: 'polygon', s: 'star' }
  for (const [k, t] of Object.entries(keys)) assert.equal(TOOL_KEYS[k], t)
  assert.equal(TOOL_LABELS.rect, 'Rectangle (R)')
  assert.equal(TOOL_LABELS.image, 'Picture (Ctrl+Shift+K)')
  assert.equal(Object.keys(TOOL_LABELS).length, 13)
})

test('only the select tool shows resize and rotate handles and takes a press on an artboard label', () => {
  assert.equal(handlesFor('select'), true)
  for (const t of TOOLS.filter(t => t !== 'select')) assert.equal(handlesFor(t), false, t)
})

// ---------- Task 12d: polygon and star tools ----------

test('Y picks the polygon tool and S the star tool, and they are in the strip with labels', () => {
  assert.equal(TOOL_KEYS.y, 'polygon')
  assert.equal(TOOL_KEYS.s, 'star')
  assert.equal(TOOL_LABELS.polygon, 'Polygon (Y)')
  assert.equal(TOOL_LABELS.star, 'Star (S)')
  assert.ok(TOOLS.includes('polygon' as Tool) && TOOLS.includes('star' as Tool))
  assert.equal(handlesFor('polygon'), false)
  assert.equal(handlesFor('star'), false)
})

test('a star drag draws the box between its corners as a star add, and a click draws 100 x 100', () => {
  const s = shapeFromDrag('star', [10, 10], [110, 60], none, same)
  assert.equal(s.type, 'star')
  assert.deepEqual(box(s), [10, 10, 100, 50])
  assert.equal(s.props.fill, '#d9d9d9')
  const p = shapeFromDrag('polygon', [200, 100], [200, 100], none, same)
  assert.equal(p.type, 'polygon')
  assert.deepEqual(box(p), [150, 50, 100, 100])
  // Shift makes it square, Alt draws from the center
  assert.deepEqual(box(shapeFromDrag('polygon', [0, 0], [100, 40], { shift: true, alt: false }, same)), [0, 0, 100, 100])
  assert.deepEqual(box(shapeFromDrag('star', [50, 50], [70, 60], { shift: false, alt: true }, same)), [30, 40, 40, 20])
})

test('the add op takes a drawn polygon or star', async () => {
  const file = { design: newDesign('instagram'), assets: {} }
  const s = shapeFromDrag('star', [10, 10], [110, 60], none, same)
  const out = await applyDesignOp(file, { op: 'add', type: s.type, props: s.props }, {})
  const l = out.file!.design.artboards[0].layers[0] as Layer & { shape?: unknown }
  assert.equal(l.type, 'path')
  assert.equal(l.name, 'Star 1')
  assert.deepEqual([l.x, l.y, l.width, l.height], [10, 10, 100, 50])
})

test('N picks Pencil and Pencil follows Pen in the tool strip', () => {
  assert.equal(TOOL_KEYS.n, 'pencil')
  assert.equal(TOOL_LABELS.pencil, 'Pencil (N)')
  assert.deepEqual(Object.keys(TOOL_KEYS).filter(key => TOOL_KEYS[key] === 'pencil'), ['n'])
  assert.equal(TOOLS[TOOLS.indexOf('pen') + 1], 'pencil')
})

test('Pencil retains its artboard fit inside a rotated, heavily scaled group', () => {
  const points = [{ x: 201.3, y: 300.4 }, { x: 211.7, y: 300.4 }, { x: 221.3, y: 300.4 }]
  const artboard = fitStroke(points, 2.5)!
  const matrix = parseTransform('rotate(17 0 0) scale(10000 3700)')!
  const { d, x, y } = fitPencilPath(points, 2.5, invert(matrix))!
  assert.equal(Number(x.toFixed(2)), x)
  assert.equal(Number(y.toFixed(2)), y)
  const local = parsePath(d)
  const box = pathBounds(local)!
  assert.ok(box.x >= -1e-12 && box.y >= -1e-12)
  const rendered = pathMeasure(pathToString(transformPath(local, mul(matrix, translate(x, y)))))!
  assert.ok(Math.abs(rendered.length - artboard.length) < 0.01)
  for (const at of [0, artboard.length / 2, artboard.length]) {
    const a = pathMeasure(artboard.d)!.at(at)
    const b = rendered.at(at)
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.01)
  }
})


test('a pencil path carries its brush and only records pressure for a pressure brush with pen samples', () => {
  const pressureBrush = BUILTIN_BRUSHES.find(brush => brush.id === 'pressure-taper')!
  const taper = BUILTIN_BRUSHES.find(brush => brush.id === 'taper')!
  const mouse = [{ x: 0, y: 0 }, { x: 100, y: 0 }]
  const pen = [{ ...mouse[0], p: 0.2 }, { ...mouse[1], p: 0.8 }]
  const plain = fitPencilPath(mouse, 2.5, null)!
  assert.deepEqual(fitPencilPath(pen, 2.5, null), plain)
  assert.deepEqual(fitPencilPath(pen, 2.5, null, taper), { ...plain, brush: taper })
  assert.deepEqual(fitPencilPath(mouse, 2.5, null, pressureBrush), { ...plain, brush: pressureBrush })
  const { pressure, ...brushed } = fitPencilPath(pen, 2.5, null, pressureBrush)!
  assert.deepEqual(brushed, { ...plain, brush: pressureBrush })
  assert.equal(pressure?.length, 64)
  assert.equal(pressure?.[0], 0.2)
  assert.equal(pressure?.at(-1), 0.8)
})
