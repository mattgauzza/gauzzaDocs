import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NOTICE_MS, noticeSpec, problemTitle } from '../src/renderer/src/shell/noticeKind'

test('common problems get a short title', () => {
  assert.equal(problemTitle("Images over 50 megapixels can't be placed."), 'Picture too large')
  assert.equal(problemTitle('big.jpg is 70 megapixels. Pictures can be up to 50.'), 'Picture too large')
  assert.equal(problemTitle('Artboards can be at most 8192 px per side.'), 'File too large')
  assert.equal(problemTitle('No such file: report.docx'), 'File not found')
  assert.equal(problemTitle("data.bin isn't a document, spreadsheet, presentation, design, PDF or text file, so gauzzaDocs can't open it."), "Can't open this file")
  assert.equal(problemTitle('Changed by someone else; reload to see it'), 'Changed somewhere else')
  assert.equal(problemTitle("Can't save here: this folder doesn't allow new files."), 'No permission')
  assert.equal(problemTitle('Something odd'), undefined)
})

test("a notice's tone, title and time come from how it was asked for", () => {
  assert.deepEqual(noticeSpec('Saved'), { tone: 'info', ms: NOTICE_MS.info })
  assert.deepEqual(noticeSpec('Saved', 9000), { tone: 'info', ms: 9000 })
  assert.deepEqual(noticeSpec('Saved a.pdf', { tone: 'good', title: 'Exported' }), { tone: 'good', title: 'Exported', ms: NOTICE_MS.good })
  // a problem with no title of its own gets one from its kind; a caller's own title wins
  assert.deepEqual(noticeSpec("Images over 50 megapixels can't be placed.", 'problem'), { tone: 'problem', title: 'Picture too large', ms: 6000 })
  assert.equal(noticeSpec("Images over 50 megapixels can't be placed.", { tone: 'problem', title: "Couldn't place it" }).title, "Couldn't place it")
  assert.equal(noticeSpec('Something odd', 'problem').title, undefined)
  assert.equal(noticeSpec('No such file: x', 'info').title, undefined, 'only warnings and problems are titled for you')
})
