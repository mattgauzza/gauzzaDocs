import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getSchema } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import StarterKit from '@tiptap/starter-kit'
import { findQuoteInDoc, outline, quoteInDoc, searchDoc } from '../src/renderer/src/doc/live'

const schema = getSchema([StarterKit])
const doc = schema.nodeFromJSON({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Plan' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Hello ' },
        { type: 'text', text: 'wor', marks: [{ type: 'bold' }] },
        { type: 'text', text: 'ld' },
        { type: 'hardBreak' },
        { type: 'text', text: 'world again' }
      ]
    }
  ]
})

test('searchDoc maps matches across marks to document positions', () => {
  const hits = searchDoc(doc, 'world', { ignoreCase: true })
  assert.equal(hits.length, 2)
  for (const [a, b] of hits) assert.equal(doc.textBetween(a, b), 'world')
})

test('searchDoc regex and case', () => {
  assert.equal(searchDoc(doc, 'WORLD').length, 0)
  assert.equal(searchDoc(doc, 'w.rld', { regex: true }).length, 2)
  assert.deepEqual(searchDoc(doc, '(', { regex: true }), [])
})

test('outline lists headings with positions', () => {
  assert.deepEqual(outline(doc), [{ level: 1, text: 'Plan', pos: 0 }])
})

const quoted = getSchema([StarterKit, Image]).nodeFromJSON({
  type: 'doc',
  content: [
    { type: 'image', attrs: { src: 'x.png', alt: 'IMAGE NEEDED: a board with a card' } },
    { type: 'paragraph', content: [{ type: 'text', text: 'I’m using ' }, { type: 'text', text: 'the board', marks: [{ type: 'bold' }] }, { type: 'text', text: ' to start  an agent.' }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See the docs now' }] }] }] }
  ]
})
const found = (q: string) => {
  const hit = findQuoteInDoc(quoted, q)
  return hit && (hit.node ? quoted.nodeAt(hit.from)!.type.name : quoted.textBetween(hit.from, hit.to))
}

test('findQuoteInDoc finds a comment quote: exact, loosely, or an image by its description', () => {
  assert.equal(found('to start'), 'to start')
  assert.equal(found("I'm using **the board** to start an agent."), 'I’m using the board to start  an agent.')
  assert.equal(found('- See [the docs](https://example.com/a) now'), 'See the docs now')
  assert.equal(found('IMAGE NEEDED: a board with a card'), 'image')
  assert.equal(found('![IMAGE NEEDED: a board with a card](x.png)'), 'image')
  assert.equal(found('words that were edited away'), null)
  assert.equal(found('**'), null)
})

test('quoteInDoc and findQuoteInDoc agree: repeated words, several blocks, line breaks', () => {
  const p = (...content: unknown[]) => ({ type: 'paragraph', content })
  const t = (text: string) => ({ type: 'text', text })
  const d = schema.nodeFromJSON({ type: 'doc', content: [p(t('the cat and the dog')), p(t('one'), { type: 'hardBreak' }, t('two the end'))] })
  for (let from = 0; from < d.content.size; from++) {
    for (let to = from + 1; to <= d.content.size; to++) {
      const q = quoteInDoc(d, from, to)
      if (!q) continue
      const hit = findQuoteInDoc(d, q.quote, q.before)!
      // The same stretch, give or take the space around its words.
      assert.ok(hit.from >= from && hit.to <= to, `${from}-${to} ${JSON.stringify(q)} found at ${hit.from}-${hit.to}`)
      assert.deepEqual(quoteInDoc(d, hit.from, hit.to), q)
    }
  }
})
