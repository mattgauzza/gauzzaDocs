import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Paint } from '../src/shared/design/types'
import { addStop, moveStop, paintAs, removeStop, setAngle, setStopColor, stopDrag } from '../src/renderer/src/design/gradient'

// The panel's gradient editing: pure paint changes, each sent as one set.

const lin = (stops: [number, string][], angle?: number): Paint => ({
  type: 'linear', stops: stops.map(([offset, color]) => ({ offset, color })), ...(angle === undefined ? {} : { angle })
})

test('paintAs: a color becomes a linear gradient from it to clear, at 90 degrees', () => {
  assert.deepEqual(paintAs({ type: 'color', color: '#ff0000' }, 'linear', '#000000'), {
    type: 'linear', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#ff000000' }], angle: 90
  })
  // a see-through color keeps its color and fades to clear
  assert.deepEqual(paintAs({ type: 'color', color: '#00ff0080' }, 'radial', '#000000'), {
    type: 'radial', stops: [{ offset: 0, color: '#00ff0080' }, { offset: 1, color: '#00ff0000' }]
  })
  // nothing yet starts from the fallback
  assert.deepEqual(paintAs(null, 'color', '#123456'), { type: 'color', color: '#123456' })
})

test('paintAs: linear to radial keeps the stops and drops the angle; a gradient to color takes its first stop', () => {
  const p = lin([[0, '#000000'], [1, '#ffffff']], 45)
  assert.deepEqual(paintAs(p, 'radial', '#000000'), { type: 'radial', stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }] })
  assert.deepEqual(paintAs(p, 'color', '#ff0000'), { type: 'color', color: '#000000' })
  // the same type is the same paint
  assert.equal(paintAs(p, 'linear', '#000000'), p)
})

test('paintAs: a style resolves to its color first', () => {
  const colorOf = (ref: string) => (ref === 'Brand' ? '#0000ff' : null)
  const got = paintAs({ type: 'style', ref: 'Brand' }, 'linear', '#000000', colorOf)
  assert.deepEqual(got, { type: 'linear', stops: [{ offset: 0, color: '#0000ff' }, { offset: 1, color: '#0000ff00' }], angle: 90 })
  // asking for a color keeps the style (it already is one)
  assert.deepEqual(paintAs({ type: 'style', ref: 'Brand' }, 'color', '#000000', colorOf), { type: 'style', ref: 'Brand' })
})

test('addStop puts the color between its neighbours, alpha included, in offset order', () => {
  const r = addStop(lin([[0, '#000000'], [1, '#ffffff']]), 0.5)
  assert.equal(r.index, 1)
  assert.deepEqual(r.paint, lin([[0, '#000000'], [0.5, '#808080'], [1, '#ffffff']]))
  const fade = addStop(lin([[0, '#ff0000ff'], [1, '#ff000000']]), 0.25)
  assert.equal(fade.paint.type === 'linear' && fade.paint.stops[1].color, '#ff0000bf')
  // past the ends takes the end's color
  const before = addStop(lin([[0.2, '#000000'], [1, '#ffffff']]), 0)
  assert.equal(before.index, 0)
  assert.equal(before.paint.type === 'linear' && before.paint.stops[0].color, '#000000')
})

test('moveStop keeps the stops in offset order and says where the stop went', () => {
  const r = moveStop(lin([[0, '#000000'], [0.5, '#ffffff']]), 0, 0.7)
  assert.equal(r.index, 1)
  assert.deepEqual(r.paint.type === 'linear' && r.paint.stops.map(s => s.offset), [0.5, 0.7])
  assert.deepEqual(r.paint.type === 'linear' && r.paint.stops.map(s => s.color), ['#ffffff', '#000000'])
  // held to 0..1
  assert.equal(moveStop(lin([[0, '#000000'], [0.5, '#ffffff']]), 1, 3).paint.type === 'linear', true)
  const far = moveStop(lin([[0, '#000000'], [0.5, '#ffffff']]), 1, 3).paint
  assert.deepEqual(far.type === 'linear' && far.stops.map(s => s.offset), [0, 1])
})

test('removeStop is null below two stops; setStopColor and setAngle', () => {
  assert.equal(removeStop(lin([[0, '#000000'], [1, '#ffffff']]), 0), null)
  assert.deepEqual(removeStop(lin([[0, '#000000'], [0.5, '#ff0000'], [1, '#ffffff']]), 1), lin([[0, '#000000'], [1, '#ffffff']]))
  assert.deepEqual(setStopColor(lin([[0, '#000000'], [1, '#ffffff']]), 1, '#00ff00'), lin([[0, '#000000'], [1, '#00ff00']]))
  const a = setAngle(lin([[0, '#000000'], [1, '#ffffff']], 90), -90)
  assert.equal(a.type === 'linear' && a.angle, 270)
  const b = setAngle(lin([[0, '#000000'], [1, '#ffffff']]), 720)
  assert.equal(b.type === 'linear' && b.angle, 0)
  // a radial gradient has no angle
  const radial: Paint = { type: 'radial', stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }] }
  assert.deepEqual(setAngle(radial, 30), radial)
})

test('a stop drag previews every move and gives one paint to set on release, and none when cancelled', () => {
  const start = lin([[0, '#000000'], [0.5, '#ffffff']])
  const d = stopDrag(start, 0)
  assert.deepEqual(d.move(0.2), lin([[0.2, '#000000'], [0.5, '#ffffff']]))
  // passing its neighbour, it changes places, and the drag follows it
  assert.deepEqual(d.move(0.7), lin([[0.5, '#ffffff'], [0.7, '#000000']]))
  assert.equal(d.index, 1)
  assert.deepEqual(d.release(), lin([[0.5, '#ffffff'], [0.7, '#000000']]))
  // the paint it started from is never changed
  assert.deepEqual(start, lin([[0, '#000000'], [0.5, '#ffffff']]))
  // cancelled: nothing to set, and a release after it sets nothing either
  const c = stopDrag(start, 1)
  c.move(0.9)
  c.cancel()
  assert.equal(c.release(), null)
  assert.equal(c.index, 1)
  // a press with no move, or a drag back to where it began, sets nothing (no undo step)
  assert.equal(stopDrag(start, 0).release(), null)
  const back = stopDrag(start, 0)
  back.move(0.3)
  back.move(0)
  assert.equal(back.release(), null)
})
