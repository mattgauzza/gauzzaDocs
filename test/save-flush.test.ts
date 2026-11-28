import assert from 'node:assert/strict'
import { test } from 'node:test'
import { finish, fullPayload } from '../src/renderer/src/shell/savePayload'
import type { FilePayload } from '../src/shared/types'

/** A handle whose flush puts what was under way into what getPayload and peekPayload give, after a moment. */
function handle(kind: 'design' | 'text', partial: boolean) {
  const log: string[] = []
  let text = 'saved'
  const payload = (full: boolean) => (kind === 'design' ? { kind, partial: partial && !full, text } : { kind, text }) as unknown as FilePayload
  return {
    log,
    flush: async () => {
      await new Promise(r => setTimeout(r, 10))
      text = 'saved + typed'
      log.push('flush')
    },
    getPayload: async () => (log.push('get'), payload(false)),
    peekPayload: async () => (log.push('peek'), payload(true))
  }
}

test("Save as's payload: what's under way goes in first, then the whole content", async () => {
  const h = handle('design', true)
  const p = (await fullPayload(h)) as unknown as { partial: boolean; text: string }
  assert.deepEqual(h.log, ['flush', 'get', 'peek'])
  assert.equal(p.text, 'saved + typed')
  assert.equal(p.partial, false, 'a new file gets every asset')
  const t = handle('text', false)
  const q = (await fullPayload(t)) as unknown as { text: string }
  assert.deepEqual(t.log, ['flush', 'get'])
  assert.equal(q.text, 'saved + typed')
})

test('finish waits for flush, does nothing for an editor without one, and a failing flush stops nothing', async () => {
  const h = handle('design', false)
  await finish(h)
  assert.deepEqual(h.log, ['flush'])
  await finish({})
  await finish(null)
  await finish({ flush: async () => { throw new Error('refused') } })
  const p = await fullPayload({ flush: async () => { throw new Error('refused') }, getPayload: async () => ({ kind: 'text' }) as unknown as FilePayload })
  assert.equal((p as unknown as { kind: string }).kind, 'text')
})
