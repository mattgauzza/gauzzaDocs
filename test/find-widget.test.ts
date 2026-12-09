import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorSelection, EditorState } from '@codemirror/state'
import { SearchQuery } from '@codemirror/search'
import { countLabel, countMatches, matchStarts } from '../src/renderer/src/text/findWidget'

const doc = 'SSH_USER=deploy\nSSH_KEY=~/.ssh/id\n# via ssh\n'
const at = (from: number, to: number) => EditorState.create({ doc, selection: EditorSelection.single(from, to) })

test('counts every match and says which one the selection is on', () => {
  const q = new SearchQuery({ search: 'ssh' })
  const second = doc.indexOf('SSH_KEY')
  const c = countMatches(at(second, second + 3), q)
  assert.deepEqual(c, { total: 4, current: 2, capped: false })
  assert.equal(countLabel(q, c), '2 of 4')
})

test('shows a total before a match is picked, and No results when there is none', () => {
  const q = new SearchQuery({ search: 'ssh' })
  assert.equal(countLabel(q, countMatches(at(0, 0), q)), '4 results')
  const none = new SearchQuery({ search: 'sshh' })
  assert.equal(countLabel(none, countMatches(at(0, 0), none)), 'No results')
  assert.equal(countLabel(new SearchQuery({ search: '' }), { total: 0, current: 0, capped: false }), '')
})

test('match case and whole word narrow the count', () => {
  assert.equal(countMatches(at(0, 0), new SearchQuery({ search: 'ssh', caseSensitive: true })).total, 2)
  assert.equal(countMatches(at(0, 0), new SearchQuery({ search: 'ssh', wholeWord: true })).total, 2)
})

test('a broken pattern says so instead of No results', () => {
  const q = new SearchQuery({ search: '(ssh', regexp: true })
  assert.equal(countLabel(q, countMatches(at(0, 0), q)), 'Invalid pattern')
})

test('counting stops at the cap and says so', () => {
  const q = new SearchQuery({ search: 's' })
  const c = countMatches(at(0, 0), q, 3)
  assert.equal(c.capped, true)
  assert.equal(countLabel(q, c), '3+ results')
})

test('match starts feed the scrollbar marks', () => {
  assert.deepEqual(matchStarts(at(0, 0), new SearchQuery({ search: 'ssh', caseSensitive: true })), [doc.indexOf('ssh'), doc.lastIndexOf('ssh')])
})
