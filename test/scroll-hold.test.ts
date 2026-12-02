import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HOLD_MS, holdScroll, isManualScroll, scrollHeld } from '../src/renderer/src/shell/scrollHold'

test('a hold keeps agents from scrolling for a while, and a later one never shortens it', () => {
  const t = 1_000_000_000_000
  assert.equal(scrollHeld(t), false)
  holdScroll(HOLD_MS, t)
  assert.equal(scrollHeld(t + HOLD_MS - 1), true)
  assert.equal(scrollHeld(t + HOLD_MS), false)
  holdScroll(30_000, t)
  holdScroll(1_000, t)
  assert.equal(scrollHeld(t + 29_999), true)
})

test('what counts as the person scrolling', () => {
  const key = (key: string, target: unknown = null) => ({ type: 'keydown', key, target }) as unknown as Event
  const typing = { closest: () => ({}) }
  assert.equal(isManualScroll({ type: 'wheel' } as Event), true)
  assert.equal(isManualScroll({ type: 'touchmove' } as Event), true)
  assert.equal(isManualScroll(key('PageDown')), true)
  assert.equal(isManualScroll(key(' ')), true)
  assert.equal(isManualScroll(key(' ', typing)), false, 'a space typed in the text')
  assert.equal(isManualScroll(key('a')), false)
  assert.equal(isManualScroll({ type: 'click' } as Event), false)
})
