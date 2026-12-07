import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { MAX, addActivity, clearActivity, listActivity, markActivityRead, markThreadRead, reloadActivity } from '../src/core/activity'
import { HOME } from '../src/core/paths'

test('the bell keeps comments unread and the person\'s own history read, newest first, across runs', () => {
  clearActivity()
  const file = path.join(HOME, 'Plan.md')
  addActivity({ kind: 'ask', file, thread: 't1', by: 'Claude', text: '@Matt   which   date?' })
  addActivity({ kind: 'printed', file, by: '', text: 'Printed on Brother' })
  const list = listActivity()
  assert.deepEqual(list.map(a => [a.kind, a.unread]), [['printed', false], ['ask', true]])
  assert.equal(list[1].text, '@Matt which date?', 'spaces folded')
  reloadActivity()
  assert.equal(listActivity().length, 2, 'kept in the data folder')
  assert.ok(fs.existsSync(path.join(HOME, 'activity.json')))
})

test('answering a thread or opening the bell marks entries read', () => {
  clearActivity()
  const file = path.join(HOME, 'Plan.md')
  addActivity({ kind: 'ask', file, thread: 't1', by: 'Claude', text: 'one' })
  const b = addActivity({ kind: 'comment', file, thread: 't2', by: 'Claude', text: 'two' })
  assert.ok(markThreadRead(file.toUpperCase(), 't1'))
  assert.deepEqual(listActivity().map(a => a.unread), [true, false])
  assert.ok(markActivityRead([b.id]))
  assert.ok(!markActivityRead(), 'nothing left unread')
})

test('only the newest entries are kept', () => {
  clearActivity()
  for (let i = 0; i < MAX + 5; i++) addActivity({ kind: 'exported', file: path.join(HOME, 'a.md'), by: '', text: String(i) })
  const list = listActivity()
  assert.equal(list.length, MAX)
  assert.equal(list[0].text, String(MAX + 4))
})
