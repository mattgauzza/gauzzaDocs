import assert from 'node:assert/strict'
import { test } from 'node:test'
import { arrowStep, edgeSpeed, scrollToShow } from '../src/renderer/src/shell/tabScroll'

test('the active tab is scrolled just enough to show, clear of the arrows', () => {
  // viewport 600 wide, scrolled to 300: shows 300..900
  assert.equal(scrollToShow(300, 600, 400, 150, 24), 300, 'already showing: stays put')
  assert.equal(scrollToShow(300, 600, 100, 150, 24), 76, 'off to the left: its left edge lands just inside')
  assert.equal(scrollToShow(300, 600, 1000, 150, 24), 574, 'off to the right: its right edge lands just inside')
  assert.equal(scrollToShow(300, 600, 10, 150, 24), 0, 'never past the start')
  assert.equal(scrollToShow(0, 100, 500, 150, 24), 500, 'wider than the strip: its start shows')
})

test('an arrow click moves about three tabs, bounded by the strip', () => {
  assert.equal(arrowStep(400), 300)
  assert.equal(arrowStep(100), 120)
  assert.equal(arrowStep(2000), 420)
})

test('a dragged tab held near an end scrolls the strip toward it, faster the closer it is', () => {
  // strip shows 100..700, zone 56, max 16
  assert.equal(edgeSpeed(400, 100, 700), 0, 'the middle: no scrolling')
  assert.equal(edgeSpeed(160, 100, 700), 0, 'just outside the zone')
  assert.equal(edgeSpeed(128, 100, 700), -8, 'halfway into the left zone: half speed, leftward')
  assert.equal(edgeSpeed(100, 100, 700), -16, 'at the left end: full speed')
  assert.equal(edgeSpeed(40, 100, 700), -16, 'past the left end: still full speed')
  assert.equal(edgeSpeed(672, 100, 700), 8, 'halfway into the right zone: half speed, rightward')
  assert.equal(edgeSpeed(760, 100, 700), 16, 'past the right end: full speed')
})
