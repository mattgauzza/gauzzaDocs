import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { diffLines } from '../src/renderer/src/shell/diff'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-cm-home-'))
process.env.GAUZZADOCS_HOME = home

test('comment threads: add, reply, resolve, reopen on reply, rename, delete', async () => {
  const c = await import('../src/core/comments')
  const file = path.join(home, 'Plan.md')
  const t = c.add(file, { text: 'Make this friendlier', quote: 'We ship in Q4.', author: 'Matt', by: 'user' })
  assert.equal(c.list(file).length, 1)
  const r = c.reply(file, t.id, { text: 'Rewrote it, have a look', author: 'Claude', by: 'agent' })
  assert.equal(r.thread.replies[0].by, 'agent')
  c.resolve(file, t.id)
  assert.equal(c.list(file).length, 0)
  assert.equal(c.list(file, { all: true }).length, 1)
  c.reply(file, r.reply.id, { text: 'One more tweak', author: 'Matt', by: 'user' }) // replying by reply id works too
  assert.equal(c.list(file).length, 1, 'a reply reopens the thread')
  const moved = path.join(home, 'Plan v2.md')
  c.renameComments(file, moved)
  assert.equal(c.list(moved)[0].replies.length, 2)
  assert.equal(c.list(file).length, 0)
  c.remove(moved, t.id)
  assert.equal(c.list(moved, { all: true }).length, 0)
  assert.throws(() => c.add(moved, { text: '  ', author: 'x', by: 'user' }))
})

test("a design comment keeps its anchor, and gdocs comments prints the layer and artboard ids", async () => {
  const c = await import('../src/core/comments')
  const { showThread } = await import('../src/cli/comments')
  const file = path.join(home, 'Poster.gdesign')
  c.add(file, { text: 'Make the sun smaller', quote: 'Sun', anchor: { artboard: 'ab12cd34', layer: 'ly56ef78' }, author: 'Matt', by: 'user' })
  const [t] = c.list(file)
  // what --json prints: the stored thread, anchor included
  assert.deepEqual(JSON.parse(JSON.stringify(t)).anchor, { artboard: 'ab12cd34', layer: 'ly56ef78' })
  assert.equal(showThread(t).split('\n')[0], `[${t.id}] Matt on "Sun" (layer ly56ef78 on artboard ab12cd34)`)
  // comments on other files print as before
  const plain = c.add(path.join(home, 'Notes.md'), { text: 'Typo', quote: 'teh', author: 'Matt', by: 'user' })
  assert.equal(showThread(plain).split('\n')[0], `[${plain.id}] Matt on "teh"`)
})

test('markup on a design: strokes are thinned, kept with the comment, and told to agents', async () => {
  const c = await import('../src/core/comments')
  const { showThread } = await import('../src/cli/comments')
  const { cleanStroke, marksArea } = await import('../src/shared/design/marks')
  const { describeEvent } = await import('../src/core/subscriptions')
  assert.equal(cleanStroke([[5, 5]], 1), null, 'a click is not a mark')
  assert.equal(cleanStroke([[5, 5], [6, 5]], 1), null)
  const long = cleanStroke(Array.from({ length: 5000 }, (_, i) => [i * 2, Math.sin(i) * 3]), 1)!
  assert.ok(long.length <= 400)
  assert.deepEqual([long[0], long.at(-1)![0]], [[0, 0], 9998], 'the ends stay')
  const stroke = cleanStroke([[10.04, 20], [10.5, 20], [60, 45.26]], 1)!
  assert.deepEqual(stroke, [[10, 20], [60, 45.3]])
  assert.equal(marksArea([]), null)
  const file = path.join(home, 'Icon.gdesign')
  const t = c.add(file, { text: 'Wrong thumb', quote: 'Markup on E', anchor: { artboard: 'ab12cd34', marks: [stroke] }, author: 'Matt', by: 'user' })
  assert.deepEqual(c.list(file)[0].anchor?.marks, [stroke])
  assert.match(showThread(t), /artboard ab12cd34, marked up by hand at x 10, y 20, 50 x 26/)
  const said = describeEvent({ type: 'comment', by: 'user', author: 'Matt', path: file, thread: { ...t, images: [{ id: 'f00d' }] } })
  assert.match(said, /Wrong thumb\n    with a screenshot, look at it first: gdocs comment-image ".*Icon\.gdesign" f00d --out/)
})

test('comment screenshots stay readable across replies and file renames, with metadata only in the store', async () => {
  const c = await import('../src/core/comments')
  const file = path.join(home, 'Screenshots.md')
  const moved = path.join(home, 'Moved screenshots.md')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const image = { type: 'image/png' as const, bytes: png }
  const thread = c.add(file, { text: '', images: [image, image], author: 'Matt', by: 'user' })
  const { reply } = c.reply(file, thread.id, { text: '', images: [image], author: 'Matt', by: 'user' })
  assert.equal(thread.images?.length, 2)
  assert.equal(reply.images?.length, 1)
  const attachments = [...thread.images!, ...reply.images!]
  assert.equal(new Set(attachments.map(i => i.id)).size, 3)
  assert.ok(attachments.every(i => i.size === png.length && i.type === 'image/png'))
  assert.ok(!fs.readFileSync(path.join(home, 'comments.json'), 'utf8').includes(png.toString('base64')))
  for (const i of attachments) {
    assert.deepEqual(Object.keys(i).sort(), ['id', 'size', 'type'])
    assert.deepEqual(c.readImage(file, i.id).bytes, png)
    assert.throws(() => c.readImage(path.join(home, 'Other.md'), i.id))
  }
  c.renameComments(file, moved)
  assert.deepEqual(c.readImage(moved, attachments[0].id).bytes, png)
  assert.throws(() => c.readImage(file, attachments[0].id))
  const before = c.list(moved)
  assert.throws(() => c.reply(moved, thread.id, { text: 'invalid image', images: [image, { ...image, bytes: Buffer.from('<svg/>') }], author: 'Matt', by: 'user' }))
  assert.deepEqual(c.list(moved), before)
  c.remove(moved, thread.id)
  assert.throws(() => c.readImage(moved, attachments[0].id))
  assert.equal(fs.readdirSync(path.join(home, 'comment-images')).length, 0)
})

test('edit diffs: changed lines only, capped', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nB\nc'), { line: 2, removed: ['b'], added: ['B'] })
  assert.deepEqual(diffLines('a\nc', 'a\nb\nc'), { line: 2, removed: [], added: ['b'] })
  const big = diffLines('x', Array.from({ length: 100 }, (_, i) => `l${i}`).join('\n'), 10)
  assert.equal(big.added.length, 10)
  assert.equal(big.truncated, true)
  assert.equal(big.addedCount, 100)
})

test('requote changes what a thread is about and nothing else', async () => {
  const c = await import('../src/core/comments')
  const file = path.join(home, 'Quote.md')
  const t = c.add(file, { text: 'Is this true?', quote: 'a long sentence', author: 'Claude', by: 'agent' })
  c.reply(file, t.id, { text: 'Yes', author: 'Matt', by: 'user' })
  c.requote(file, t.id, { quote: ' long ', before: 'x'.repeat(80) })
  const [now] = c.list(file)
  assert.equal(now.quote, 'long')
  assert.equal(now.before!.length, 60)
  assert.equal(now.text, 'Is this true?')
  assert.equal(now.replies.length, 1)
  assert.throws(() => c.requote(file, t.id, { quote: '  ' }))
  assert.throws(() => c.requote(file, t.id, { quote: 'x'.repeat(10_001) }))
  assert.throws(() => c.requote(file, 'nope', { quote: 'x' }))
  assert.equal(c.list(file)[0].quote, 'long')
})

test('an agent pins a repeated quote with the words before it', async () => {
  const c = await import('../src/core/comments')
  const file = path.join(home, 'Twice.md')
  const t = c.add(file, { text: 'This one', quote: 'the plan', before: 'Second, ', author: 'Claude', by: 'agent' })
  assert.equal(t.before, 'Second, ')
  assert.equal(c.add(file, { text: 'Whole file', before: 'ignored', author: 'Claude', by: 'agent' }).before, undefined)
})
