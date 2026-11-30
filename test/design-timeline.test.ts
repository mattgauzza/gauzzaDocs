import assert from 'node:assert/strict'
import { test } from 'node:test'
import { playheadAt, snapTime, timeScale } from '../src/renderer/src/design/timeline'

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
