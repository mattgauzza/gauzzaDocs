import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NO_UPDATE, nextUpdate } from '../src/shared/updateState'

test('an update downloads, shows whole percents, and ends up ready', () => {
  const a = nextUpdate(NO_UPDATE, { type: 'available', version: '1.2.0' })
  assert.deepEqual(a, { phase: 'downloading', version: '1.2.0', percent: 0 })
  const b = nextUpdate(a, { type: 'progress', percent: 41.9 })
  assert.equal(b.percent, 41)
  assert.equal(nextUpdate(b, { type: 'progress', percent: 41.95 }), b, 'the same percent is not a change')
  assert.equal(nextUpdate(b, { type: 'progress', percent: NaN }).percent, 0)
  assert.deepEqual(nextUpdate(b, { type: 'downloaded', version: '1.2.0' }), { phase: 'ready', version: '1.2.0', percent: 100 })
})

test('a failed check is quiet, a failed download is not, and a later check starts it again', () => {
  assert.equal(nextUpdate(NO_UPDATE, { type: 'error' }), NO_UPDATE)
  const failed = nextUpdate({ phase: 'downloading', version: '1.2.0', percent: 30 }, { type: 'error' })
  assert.equal(failed.phase, 'failed')
  assert.equal(nextUpdate(failed, { type: 'available', version: '1.2.0' }).phase, 'downloading')
})

test('an update that is ready stays ready when checks find it again or fail', () => {
  const ready = { phase: 'ready' as const, version: '1.2.0', percent: 100 }
  assert.equal(nextUpdate(ready, { type: 'available', version: '1.2.0' }), ready)
  assert.equal(nextUpdate(ready, { type: 'progress', percent: 3 }), ready)
  assert.equal(nextUpdate(ready, { type: 'error' }), ready)
  assert.equal(nextUpdate(ready, { type: 'available', version: '1.3.0' }).phase, 'downloading')
})
