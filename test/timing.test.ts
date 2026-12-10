import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bestOf } from './fixtures/timing'

test('timing gates: a slow run is tried again, and only missing every run fails', async () => {
  let runs = 0
  await bestOf('one slow run', 100, () => (++runs === 1 ? 500 : 50))
  assert.equal(runs, 2, 'stops at the first run under the limit')

  runs = 0
  await assert.rejects(bestOf('always slow', 100, () => (++runs, 500 + runs)), /always slow missed 100 ms on all 3 runs: 501, 502, 503 ms/)
  assert.equal(runs, 3)

  await assert.rejects(bestOf('broken', 100, () => assert.fail('wrong answer')), /wrong answer/, 'a failed assertion fails at once')
})
