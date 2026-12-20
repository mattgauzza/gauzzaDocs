import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fontsFor } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import type { Artboard, Layer, TextLayer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { type Handle, apply, crumbs, handlePoints, hitTarget, hitTest, leafAt, marquee, placeAll, pressAction, resizeBox, resizeProps, rotateHandle, rotationFor, sameStyle } from '../src/renderer/src/design/selection'

// The design canvas's hit testing and handle math: pure, in artboard coordinates.

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const rect = (id: string, x: number, y: number, w: number, h: number, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'rect', x, y, width: w, height: h, fill: { type: 'color', color: '#cccccc' }, ...more }) as Layer
const group = (id: string, children: Layer[], more: Partial<Layer> = {}): Layer => {
  const xs = children.flatMap(c => [c.x, c.x + c.width])
  const ys = children.flatMap(c => [c.y, c.y + c.height])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { ...base, id, name: id, type: 'group', x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, children, ...more } as Layer
}
const board = (...layers: Layer[]): Artboard => ({ id: 'ab', name: 'Board', width: 1000, height: 1000, background: null, layers })
const ids = (ls: Layer[]) => ls.map(l => l.id).sort()
// resizeBox rounds to a millionth of a pixel, so a corner it keeps fixed comes back within that
const close = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-4, `${a} vs ${b}`))

test('sameStyle picks visible, unlocked layers with the same stored paint in scope', () => {
  const red = (id: string, more: Partial<Layer> = {}) =>
    rect(id, 0, 0, 10, 10, { fill: { type: 'color', color: '#ff0000' }, ...more })
  const first = red('first')
  const inner = red('inner')
  const b = board(first, red('second'), red('third'), red('blue', { fill: { type: 'color', color: '#0000ff' } }),
    red('locked', { locked: true }), red('hidden', { visible: false }), group('G', [inner, red('inner match')]),
    group('H', [red('locked child')], { locked: true }))

  assert.deepEqual(sameStyle(b, first, 'fill', null), ['first', 'second', 'third'])
  assert.deepEqual(sameStyle(b, inner, 'fill', 'G'), ['inner', 'inner match'])
  assert.deepEqual(sameStyle(b, first, 'fill', 'H'), [])
  assert.deepEqual(sameStyle(b, first, 'stroke', null), [])
})

test('a double-click reaches the artwork through every group around it', () => {
  const b = board(group('A', [group('B', [group('C', [rect('leaf', 0, 0, 10, 10)])]), rect('other', 20, 0, 10, 10)]), rect('top', 40, 0, 10, 10))
  const at = (x: number) => {
    const f = leafAt(b, [x, 5])
    return f && [f.layer.id, f.parent]
  }
  assert.deepEqual(at(5), ['leaf', 'C'])
  assert.deepEqual(at(25), ['other', 'A'])
  assert.deepEqual(at(45), ['top', null])
  assert.equal(at(35), null)
  assert.equal(leafAt(board(group('L', [rect('x', 0, 0, 10, 10)], { locked: true })), [5, 5]), null)
})

test('a path is picked by what it draws, not by its box', () => {
  const path = (id: string, d: string, more: Partial<Layer> = {}) =>
    rect(id, 100, 100, 100, 100, { type: 'path', d, fill: null, stroke: null, ...more } as Partial<Layer>)
  const red = { type: 'color', color: '#ff0000' } as const
  const back = rect('back', 0, 0, 400, 400)
  const hit = (l: Layer, x: number, y: number, tolerance = 0) => hitTest(board(back, l), [x, y], { tolerance })?.id
  const corner = path('corner', 'M0 0L100 0L0 100Z', { fill: red })
  assert.equal(hit(corner, 120, 120), 'corner')
  assert.equal(hit(corner, 190, 190), 'back', 'the empty half of its box')
  const line = path('line', 'M0 0C50 0 100 50 100 100', { stroke: red, strokeWidth: 10 })
  assert.equal(hit(line, 169, 131), 'line')
  assert.equal(hit(line, 110, 190), 'back')
  assert.equal(hit(line, 100, 106), 'back')
  assert.equal(hit(line, 100, 106, 4), 'line', 'a little reach beside a thin line')
  const ring = path('ring', 'M0 0H100V100H0ZM25 25V75H75V25Z', { fill: red })
  assert.equal(hit(ring, 110, 110), 'ring')
  assert.equal(hit(ring, 150, 150), 'back', 'its hole')
  const big = path('big', 'M0 0L100 0L0 100Z', { fill: red, scaleX: 2, scaleY: 2 })
  assert.equal(hit(big, 60, 60), 'big')
  assert.equal(hit(big, 240, 240), 'back')
})

test('crumbs lists the artboard and the entered groups from outermost to innermost', () => {
  const b = { ...board(group('G', [group('H', [rect('leaf', 0, 0, 10, 10)])])), name: 'Artboard' }
  assert.deepEqual(crumbs(b, 'H'), [
    { id: null, name: 'Artboard' }, { id: 'G', name: 'G' }, { id: 'H', name: 'H' }
  ])
  assert.deepEqual(crumbs(b, null), [{ id: null, name: 'Artboard' }])
})

test('sameStyle matches stroke references by stored reference', () => {
  const first = rect('first', 0, 0, 10, 10, { stroke: { type: 'style', ref: 'Red' } })
  const match = rect('match', 0, 0, 10, 10, { stroke: { type: 'style', ref: 'Red' } })
  const other = rect('other', 0, 0, 10, 10, { stroke: { type: 'style', ref: 'Other red' } })
  const literal = rect('literal', 0, 0, 10, 10, { stroke: { type: 'color', color: '#ff0000' } })
  assert.deepEqual(sameStyle(board(first, match, other, literal), first, 'stroke', null), ['first', 'match'])
})

test('the hit test respects rotation: inside the rotated box hits, the unrotated corner does not', () => {
  // a 100 x 100 square at 100,100 turned 45 degrees: a diamond reaching 79.3 up and down from its center at 150,150
  const b = board(rect('sq', 100, 100, 100, 100, { rotation: 45 }))
  assert.equal(hitTest(b, [150, 85])?.id, 'sq') // above the unrotated box, inside the diamond
  assert.equal(hitTest(b, [105, 105]), null) // inside the unrotated box's corner, outside the diamond
  assert.equal(hitTest(b, [150, 150])?.id, 'sq')
})

test("a group's rotation turns its children too", () => {
  // children are stored in artboard coordinates and drawn through the group's transform (rotation about its center)
  const g = group('g', [rect('a', 0, 0, 100, 20), rect('b', 0, 80, 100, 20)], { rotation: 90 })
  const b = board(g)
  // turned a quarter about 50,50: a (top strip) now runs down the right side, b down the left
  assert.equal(hitTest(b, [90, 50], { scope: 'g' })?.id, 'a')
  assert.equal(hitTest(b, [10, 50], { scope: 'g' })?.id, 'b')
  assert.equal(hitTest(b, [50, 10], { scope: 'g' }), null) // where a was before the turn
})

test('the topmost layer wins, and hidden and locked layers are skipped', () => {
  const back = rect('back', 0, 0, 200, 200)
  const front = rect('front', 100, 100, 200, 200)
  assert.equal(hitTest(board(back, front), [150, 150])?.id, 'front')
  assert.equal(hitTest(board(back, front), [50, 50])?.id, 'back')
  assert.equal(hitTest(board(back, rect('front', 100, 100, 200, 200, { visible: false })), [150, 150])?.id, 'back')
  assert.equal(hitTest(board(back, rect('front', 100, 100, 200, 200, { locked: true })), [150, 150])?.id, 'back')
  // a hidden or locked group hides or locks what it holds
  assert.equal(hitTest(board(back, group('g', [front], { visible: false })), [150, 150])?.id, 'back')
  assert.equal(hitTest(board(back, group('g', [front], { locked: true })), [150, 150])?.id, 'back')
  assert.equal(hitTest(board(rect('x', 0, 0, 10, 10, { locked: true })), [5, 5]), null)
})

test('a click picks the layer at the level of the group entered, or the top level', () => {
  const inner = group('inner', [rect('leaf', 0, 0, 50, 50)])
  const outer = group('outer', [inner, rect('side', 100, 0, 50, 50)])
  const b = board(outer, rect('other', 300, 0, 50, 50))
  assert.equal(hitTest(b, [10, 10])?.id, 'outer')
  assert.equal(hitTest(b, [10, 10], { scope: 'outer' })?.id, 'inner')
  assert.equal(hitTest(b, [10, 10], { scope: 'inner' })?.id, 'leaf')
  // outside the group entered: the top-level layer there
  assert.equal(hitTest(b, [310, 10], { scope: 'inner' })?.id, 'other')
  assert.equal(hitTest(b, [75, 25]), null) // the gap between the group's children draws nothing
})

test("a clipping group's mask isn't drawn and cuts off what it holds", () => {
  const g = group('g', [rect('mask', 0, 0, 100, 100), rect('photo', 0, 0, 300, 300)], { clip: true } as Partial<Layer>)
  const b = board(g)
  assert.equal(hitTest(b, [50, 50], { scope: 'g' })?.id, 'photo')
  assert.equal(hitTest(b, [200, 200], { scope: 'g' }), null)
})

test('lines hit within the tolerance of their stroke', () => {
  const line = { ...base, id: 'ln', name: 'ln', type: 'line', x: 0, y: 0, width: 100, height: 100, strokeWidth: 2 } as Layer
  const b = board(line)
  assert.equal(hitTest(b, [50, 51], { tolerance: 3 })?.id, 'ln')
  assert.equal(hitTest(b, [80, 20], { tolerance: 3 }), null)
})

test('resizing from the left handle keeps the right edge fixed', () => {
  const l = rect('r', 100, 100, 200, 100)
  assert.deepEqual(resizeBox(l, 'w', [100, 150], [60, 150], false), { x: 60, y: 100, w: 240, h: 100 })
  assert.deepEqual(resizeBox(l, 'w', [100, 150], [140, 170], false), { x: 140, y: 100, w: 160, h: 100 })
  // turned 30 degrees: the right edge's middle stays where it was on the artboard
  const t = rect('t', 100, 100, 200, 100, { rotation: 30 })
  const right = (layer: Layer) => apply(placeAll([layer])[0].matrix, [layer.x + layer.width, layer.y + layer.height / 2])
  const before = right(t)
  const h = handlePoints(placeAll([t])[0])
  const box = resizeBox(t, 'w', h.w, [h.w[0] - 40, h.w[1] - 10], false)
  const after = right({ ...t, x: box.x, y: box.y, width: box.w, height: box.h } as Layer)
  close(after, before)
  assert.ok(box.w > 200)
  assert.ok(Math.abs(box.h - 100) < 1e-9)
})

test('every handle keeps the opposite one fixed, and Shift keeps the ratio', () => {
  const l = rect('r', 100, 100, 200, 100, { rotation: -20, scaleX: 1.5 } as Partial<Layer>)
  const opposite: Record<Handle, Handle> = { nw: 'se', n: 's', ne: 'sw', e: 'w', se: 'nw', s: 'n', sw: 'ne', w: 'e' }
  const h0 = handlePoints(placeAll([l])[0])
  for (const k of Object.keys(opposite) as Handle[]) {
    const box = resizeBox(l, k, h0[k], [h0[k][0] + 30, h0[k][1] + 25], false)
    const h1 = handlePoints(placeAll([{ ...l, x: box.x, y: box.y, width: box.w, height: box.h } as Layer])[0])
    close(h1[opposite[k]], h0[opposite[k]])
  }
  const s = rect('s', 100, 100, 200, 100)
  const box = resizeBox(s, 'se', [300, 200], [350, 210], true)
  assert.ok(Math.abs(box.w / box.h - 2) < 1e-9, `ratio ${box.w / box.h}`)
  assert.equal(box.x, 100)
  assert.equal(box.y, 100)
  assert.ok(box.w > 200)
  // a side handle with Shift grows the other side too, about the middle
  const side = resizeBox(s, 'e', [300, 150], [400, 150], true)
  assert.ok(Math.abs(side.w / side.h - 2) < 1e-9)
  assert.equal(side.x, 100)
  assert.equal(side.y + side.h / 2, 150)
})

test('a resize never makes a side smaller than 1 px', () => {
  const box = resizeBox(rect('r', 100, 100, 200, 100), 'w', [100, 150], [500, 150], false)
  assert.equal(box.w, 1)
  assert.equal(box.x + box.w, 300)
})

test('select presses reserve Ctrl+Shift and locked layers for marquee, single modifiers for toggle', () => {
  const [unlocked, locked] = placeAll([rect('unlocked', 0, 0, 20, 20), rect('locked', 20, 0, 20, 20, { locked: true })])
  const none = { ctrl: false, shift: false }
  const ctrl = { ctrl: true, shift: false }
  const shift = { ctrl: false, shift: true }
  const both = { ctrl: true, shift: true }
  const cases = [
    [null, none, 'marquee'],
    [unlocked, both, 'marquee'],
    [locked, none, 'marquee'],
    [locked, ctrl, 'marquee'],
    [unlocked, shift, 'toggle'],
    [unlocked, ctrl, 'toggle'],
    [unlocked, none, 'move']
  ] as const
  for (const [hit, mods, action] of cases) {
    assert.equal(pressAction(hit, mods), action)
    const withAlt = { ...mods, alt: true }
    assert.equal(pressAction(hit, withAlt), action)
  }
})

test('select presses use the painted child lock while still picking the group outside its scope', () => {
  const locked = rect('locked', 0, 0, 20, 20, { locked: true })
  const unlocked = rect('unlocked', 40, 0, 20, 20)
  const b = board(group('group', [locked, unlocked]))
  const opts = { includeLocked: true }
  const none = { ctrl: false, shift: false }
  const both = { ctrl: true, shift: true }
  const lockedHit = hitTarget(b, [10, 10], opts)
  assert.equal(lockedHit?.layer.id, 'group')
  assert.equal(pressAction(lockedHit, none), 'marquee')
  assert.equal(pressAction(lockedHit, both), 'marquee')
  assert.equal(hitTest(b, [10, 10], opts)?.id, 'group')
  assert.equal(hitTarget(b, [10, 10], { ...opts, scope: 'group' })?.layer.id, 'locked')
  const unlockedHit = hitTarget(b, [50, 10], opts)
  assert.equal(unlockedHit?.layer.id, 'group')
  assert.equal(pressAction(unlockedHit, none), 'move')
})

test('the marquee selects layers whose boxes intersect it', () => {
  const a = rect('a', 0, 0, 100, 100)
  const b = rect('b', 200, 0, 100, 100)
  // a 100 x 100 square turned 45 degrees about 550,550: its upright bounds reach 479.3, its corners don't
  const c = rect('c', 500, 500, 100, 100, { rotation: 45 })
  const hidden = rect('h', 0, 0, 50, 50, { visible: false })
  const locked = rect('l', 0, 0, 50, 50, { locked: true })
  const all = board(a, b, c, hidden, locked)
  assert.deepEqual(ids(marquee(all, { x: 90, y: 10, w: 20, h: 20 })), ['a'])
  assert.deepEqual(ids(marquee(all, { x: 50, y: 50, w: 200, h: 10 })), ['a', 'b'])
  assert.deepEqual(ids(marquee(all, { x: 480, y: 480, w: 10, h: 10 })), []) // inside c's upright bounds only
  assert.deepEqual(ids(marquee(all, { x: 540, y: 540, w: 5, h: 5 })), ['c'])
  assert.deepEqual(ids(marquee(all, { x: 120, y: 120, w: 20, h: 20 })), [])
  // inside a group entered, its children; otherwise the group as one
  const g = group('g', [rect('g1', 0, 0, 40, 40), rect('g2', 60, 0, 40, 40)])
  assert.deepEqual(ids(marquee(board(g), { x: 50, y: 0, w: 60, h: 10 })), ['g'])
  assert.deepEqual(ids(marquee(board(g), { x: 50, y: 0, w: 60, h: 10 }, 'g')), ['g2'])
})

test('resize props send only what changed, rounded', () => {
  const r = rect('r', 100, 100, 200, 100)
  assert.deepEqual(resizeProps(r, resizeBox(r, 'e', [300, 150], [340.004, 150], false)), { width: 240 })
  assert.deepEqual(resizeProps(r, resizeBox(r, 'w', [100, 150], [59.996, 150], false)), { x: 60, width: 240 })
  assert.deepEqual(resizeProps(r, resizeBox(r, 'se', [300, 200], [300.001, 200.002], false)), {})
})

test('resizing point text makes it box text at the dragged width, and the op keeps it there', async () => {
  const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const design = newDesign('instagram')
  const services = { fonts: await fontsFor(design, {}, async () => liberation, liberation) }
  let file = { design, assets: {} }
  const added = await applyDesignOp(file, { op: 'add', type: 'text', props: { name: 'Title', x: 100, y: 100, text: 'Summer market on the green', size: 40 } }, services)
  file = added.file!
  const text = () => file.design.artboards[0].layers[0] as TextLayer
  const point = text()
  assert.equal(point.mode, 'point')
  const oneLine = point.height
  assert.ok(point.width > 300, `one line is ${point.width} wide`)

  // the right handle, dragged in to 300 px: the width it was dragged to, and no height (it fits the wrapped lines)
  const h = handlePoints(placeAll([point])[0])
  const props = resizeProps(point, resizeBox(point, 'e', h.e, [100 + 300, h.e[1]], false))
  assert.deepEqual(props, { mode: 'box', width: 300 })
  const r = await applyDesignOp(file, { op: 'set', layer: point.id, props }, services)
  const box = r.file!.design.artboards[0].layers[0] as TextLayer
  assert.equal(box.mode, 'box')
  assert.equal(box.width, 300) // not fitted back to its one line
  assert.equal(box.x, 100)
  assert.ok(box.height > oneLine * 1.5, `wrapped: ${box.height} vs one line ${oneLine}`)
  assert.equal(r.summary, 'set mode and width on Title')

  // a corner sets the height too, and the left handle moves x with the right edge fixed
  const c = resizeProps(point, resizeBox(point, 'sw', h.sw, [h.sw[0] + 50, h.sw[1] + 100], false))
  assert.deepEqual(Object.keys(c), ['mode', 'x', 'width', 'height'])
  assert.equal(c.x, 150)
  assert.ok(Math.abs(Number(c.x) + Number(c.width) - (100 + point.width)) < 0.011, 'the right edge stays')
  const cr = await applyDesignOp(file, { op: 'set', layer: point.id, props: c }, services)
  const cb = cr.file!.design.artboards[0].layers[0] as TextLayer
  assert.equal(cb.mode, 'box')
  assert.equal(cb.height, c.height)
  assert.equal(cb.width, c.width)

  // box text and other layers keep their mode: a width alone
  assert.deepEqual(resizeProps(box, resizeBox(box, 'e', [400, 150], [420, 150], false)), { width: 320 })

  // text along a path stays point text: its path scales with the box (R28)
  const along = { ...point, width: 200, height: 0, onPath: { d: 'M0 0L200 0' } }
  const ap = resizeProps(along, resizeBox(along, 'e', [300, 100], [400, 100], false))
  assert.deepEqual(ap, { width: 300 })
})

const placedOf = (b: Artboard, id: string) => placeAll(b.layers, b).find(p => p.layer.id === id)!

test('rotationFor turns a layer by the angle the pointer sweeps around its center, Shift snapping to 15 degrees', () => {
  const p = placedOf(board(rect('r', 0, 0, 100, 100)), 'r')
  assert.equal(rotationFor(p, [50, 0], [100, 50], false), 90)
  const a = ((-90 + 47) * Math.PI) / 180
  const to: [number, number] = [50 + 100 * Math.cos(a), 50 + 100 * Math.sin(a)]
  assert.equal(rotationFor(p, [50, 0], to, true), 45)
  assert.equal(rotationFor(p, [50, 0], to, false), 47)
})

test("rotationFor nets out a group's turn", () => {
  const p = placedOf(board(group('g', [rect('r', 0, 0, 100, 100)], { rotation: 30 })), 'r')
  const handle = rotateHandle(p, 1)
  const c = apply(p.matrix, [50, 50])
  // the pointer straight right of the center: the layer is drawn at 90, 30 of it the group's
  assert.equal(rotationFor(p, handle, [c[0] + 80, c[1]], false), 60)
})

test('rotationFor wraps into (-180, 180]', () => {
  const p = placedOf(board(rect('r', 0, 0, 100, 100, { rotation: 170 })), 'r')
  const from = rotateHandle(p, 1)
  const c = apply(p.matrix, [50, 50])
  const ang = Math.atan2(from[1] - c[1], from[0] - c[0]) + (20 * Math.PI) / 180
  assert.equal(rotationFor(p, from, [c[0] + 100 * Math.cos(ang), c[1] + 100 * Math.sin(ang)], false), -170)
  const q = placedOf(board(rect('r', 0, 0, 100, 100)), 'r')
  assert.equal(rotationFor(q, [50, 0], [50, 100], false), 180)
})

test('rotateHandle sits 24 screen pixels past the top edge as drawn', () => {
  close(rotateHandle(placedOf(board(rect('r', 0, 0, 100, 100)), 'r'), 1), [50, -24])
  close(rotateHandle(placedOf(board(rect('r', 0, 0, 100, 100)), 'r'), 2), [50, -12])
  close(rotateHandle(placedOf(board(rect('r', 0, 0, 100, 100, { rotation: 90 })), 'r'), 1), [124, 50])
})

test('rotationFor follows the pointer inside a mirrored group', () => {
  const g = group('g', [rect('r', 0, 0, 100, 100)], { scaleX: -1 })
  const b = board(g)
  const p = placedOf(b, 'r')
  const c = apply(p.matrix, [50, 50])
  // the pointer swept a quarter turn clockwise, from above the center to its right
  const rot = rotationFor(p, rotateHandle(p, 1), [c[0] + 80, c[1]], false)
  assert.equal(rot, -90)
  const turned = placeAll([group('g', [rect('r', 0, 0, 100, 100, { rotation: rot })], { scaleX: -1 })])[1]
  const top = apply(turned.matrix, [50, 0])
  assert.ok(top[0] > c[0] + 40 && Math.abs(top[1] - c[1]) < 1e-6, 'the drawn top edge points right: ' + top)
})
