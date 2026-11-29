import assert from 'node:assert/strict'
import { test } from 'node:test'
import { confirmSlot } from '../src/renderer/src/shell/confirmSlot'

test('a question replaced by another is answered no, so its promise settles', async () => {
  const shown: (string | null)[] = []
  const slot = confirmSlot<string>(q => shown.push(q))
  // an editor's question, then a quit's before it's answered
  const first = new Promise<boolean>(resolve => slot.open('Place as one layer?', () => resolve(false)))
  let second: boolean | undefined
  slot.open('Save changes?', () => (second = false))
  assert.equal(await first, false)
  assert.deepEqual(shown, ['Place as one layer?', 'Save changes?'])
  // answering the open one doesn't answer it no as well, and closes the dialog
  slot.done()
  assert.equal(second, undefined)
  assert.deepEqual(shown, ['Place as one layer?', 'Save changes?', null])
})

test('a question answered and closed is not answered again by the next', () => {
  const answers: boolean[] = []
  const slot = confirmSlot<string>(() => {})
  slot.open('a', () => answers.push(false))
  slot.done()
  slot.open('b', () => answers.push(false))
  assert.deepEqual(answers, [])
})
