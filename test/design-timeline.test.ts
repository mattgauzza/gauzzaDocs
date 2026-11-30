import assert from 'node:assert/strict'
import { test } from 'node:test'
import { barDrag, playheadAt, snapTime, timelineRows, timeScale } from '../src/renderer/src/design/timeline'
import type { Artboard, Layer } from '../src/shared/design/types'

test('a four-second ruler positions seconds and marks each second as major', () => {
  const scale = timeScale(4, 400)
  assert.equal(scale.toX(2), 200)
  assert.equal(scale.toS(150), 1.5)
  assert.deepEqual(scale.ticks.filter(tick => tick.major).map(tick => tick.s), [0, 1, 2, 3, 4])
  assert.equal(scale.ticks.find(tick => tick.s === 1.5)?.label, '1.5s')
})

test('a minute-long ruler at 400 pixels labels ten-second intervals', () => {
  const scale = timeScale(60, 400)
  assert.deepEqual(scale.ticks.filter(tick => tick.major).map(tick => tick.s), [0, 10, 20, 30, 40, 50, 60])
})

test('scrubbing rounds to the nearest frame', () => {
  assert.equal(snapTime(1.01, 30), 1)
  assert.equal(snapTime(1.02, 30), 31 / 30)
})

test('the playback clock wraps at the end while looping', () => {
  assert.deepEqual(playheadAt(0, 1000, 5500, 4, true), { s: 0.5, done: false })
})

test('the playback clock stops on the last pose when loop is off', () => {
  assert.deepEqual(playheadAt(0, 1000, 5500, 4, false), { s: 4, done: true })
})

test('moving a bar clamps at either edge without changing its length', () => {
  assert.deepEqual(barDrag({ start: 1, end: 3 }, 'move', 2.5, 4), { start: 2, end: 4 })
  assert.deepEqual(barDrag({ start: 1, end: 3 }, 'move', -2.5, 4), { start: 0, end: 2 })
})

test('the starting and ending edges maintain one frame of separation', () => {
  assert.deepEqual(barDrag({ start: 1, end: 3 }, 'start', 5, 4), { start: 3 - 1 / 30, end: 3 })
  assert.deepEqual(barDrag({ start: 1, end: 3 }, 'end', -5, 4, 24), { start: 1, end: 1 + 1 / 24 })
})

test('missing timing fills the artboard and saved values may extend beyond a shortened duration', () => {
  assert.deepEqual(barDrag(undefined, 'end', -1, 4), { start: 0, end: 3 })
  assert.deepEqual(barDrag({ start: 3, end: 5 }, 'move', -1, 4), { start: 2, end: 4 })
})

test('timeline rows follow the Layers panel order and descend only into open groups', () => {
  const rect = (id: string): Layer => ({
    id, name: id, type: 'rect', visible: true, locked: false, opacity: 1, blend: 'normal',
    x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1
  })
  const board: Artboard = {
    id: 'board', name: 'Board', width: 100, height: 100, background: null,
    layers: [rect('behind'), { ...rect('group'), type: 'group', clip: true, children: [rect('mask'), rect('back'), rect('front')] }]
  }
  const ids = (open: string[]) => timelineRows(board, new Set(open)).map(({ layer, depth }) => [layer.id, depth])
  assert.deepEqual(ids([]), [['group', 0], ['behind', 0]])
  assert.deepEqual(ids(['group']), [['group', 0], ['mask', 1], ['front', 2], ['back', 2], ['behind', 0]])
})
