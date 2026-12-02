import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LayerPart } from '../src/shared/design/render'
import { cullParts } from '../src/renderer/src/design/cull'
import { planPatch } from '../src/renderer/src/design/boardPatch'

const part = (key: string, x: number, more: Partial<LayerPart> = {}): LayerPart => ({
  key, html: `<g id="l-${key}"><rect x="${x}"/></g>`, box: { x, y: 0, w: 10, h: 10 }, ...more
})
const view = { x: 0, y: 0, w: 100, h: 100 }
const off = (key: string) => `<g id="l-${key}" data-offscreen=""></g>`

test('parts fully outside the grown view become placeholders', () => {
  const parts = [part('a', 10), part('b', 500), part('c', 20)]
  const out = cullParts(parts, view, 50)
  assert.deepEqual(out.map(p => p.key), ['a', 'b', 'c'])
  assert.equal(out[1].html, off('b'))
  assert.deepEqual(out[1].box, parts[1].box)
  assert.equal(out[0], parts[0])
})

test('parts touching the margin stay', () => {
  const parts = [part('a', 150), part('b', 151), part('c', -60), part('d', -61)]
  const out = cullParts(parts, view, 50)
  assert.equal(out[0], parts[0])
  assert.equal(out[1].html, off('b'))
  assert.equal(out[2], parts[2])
  assert.equal(out[3].html, off('d'))
})

test('the editor id prefix is kept on placeholders', () => {
  assert.equal(cullParts([{ ...part('a', 900), html: '<g id="p-l-a"></g>' }], view, 0, 'p-')[0].html, '<g id="p-l-a" data-offscreen=""></g>')
})

test('unknown boxes are never culled', () => {
  const p = part('a', 900, { box: null })
  assert.equal(cullParts([p], view, 0)[0], p)
})

const grouped = (kids: LayerPart[], pre = ''): LayerPart => ({
  key: 'g', html: `<g id="l-g">${pre}${kids.map(k => k.html).join('')}</g>`, children: kids, box: { x: 0, y: 0, w: 1000, h: 10 }
})

test('a straddling group keeps its visible children and placeholders the rest', () => {
  const kids = [part('a', 10), part('b', 600), part('c', 20)]
  const g = grouped(kids)
  const out = cullParts([g], view, 0)[0]
  assert.equal(out.html, `<g id="l-g">${kids[0].html}${off('b')}${kids[2].html}</g>`)
  assert.equal(out.children![1].html, off('b'))
  assert.equal(cullParts([g], { x: 0, y: 0, w: 1000, h: 100 }, 0)[0], g)
})

test('a group wholly outside is culled whole', () => {
  const g = { ...grouped([part('a', 600)]), box: { x: 600, y: 0, w: 10, h: 10 } }
  const out = cullParts([g], view, 0)[0]
  assert.equal(out.html, off('g'))
  assert.equal(out.children, undefined)
})

test('a soft mask layer, drawn apart from the others, is never culled', () => {
  const mask = part('m', 900)
  const kids = [mask, part('a', 10), part('b', 600)]
  const g: LayerPart = {
    key: 'g', box: { x: 0, y: 0, w: 1000, h: 10 }, children: kids,
    html: `<g id="l-g"><mask>${mask.html}</mask><g>${kids[1].html}${kids[2].html}</g></g>`
  }
  const out = cullParts([g], view, 0)[0]
  assert.ok(out.html.includes(mask.html))
  assert.ok(out.html.includes(off('b')))
  assert.equal(out.children![0], mask)
})

test('moving the view back restores the original html', () => {
  const parts = [part('a', 10), part('b', 600), grouped([part('c', 10), part('d', 700)])]
  const away = { x: 500, y: 0, w: 100, h: 100 }
  const first = cullParts(parts, view, 0)
  const second = cullParts(parts, away, 0)
  const steps = planPatch(first, second)
  assert.ok(steps.some(s => s.kind === 'replace' && s.key === 'b') || steps.some(s => s.key === 'b' && s.kind !== 'keep'))
  const back = planPatch(second, cullParts(parts, view, 0))
  const b = back.find(s => s.key === 'b')!
  assert.equal(b.kind, 'replace')
  assert.equal(b.html, off('b'))
  const full = planPatch(first, cullParts(parts, { x: 0, y: 0, w: 2000, h: 100 }, 0))
  assert.equal(full.find(s => s.key === 'b')!.html, parts[1].html)
})

test('the view is culled again once it has moved or grown by a quarter of the margin, whether or not a drag is on', async () => {
  const { marginOf, viewMoved } = await import('../src/renderer/src/design/cull')
  const was = { x: 100, y: 100, w: 400, h: 300 }
  // the margin is half the larger side (200), so a quarter of it is 50
  assert.equal(marginOf(was), 200)
  assert.equal(viewMoved(was, was), false)
  assert.equal(viewMoved({ ...was, x: 150 }, was), false)
  assert.equal(viewMoved({ ...was, x: 151 }, was), true)
  assert.equal(viewMoved({ ...was, y: 49 }, was), true)
  // grown: the margin is the new view's (at 460 wide, 230, a quarter of it 57.5)
  assert.equal(viewMoved({ ...was, w: 457 }, was), false)
  assert.equal(viewMoved({ ...was, w: 460 }, was), true)
  // a view first told, or no longer told, is drawn for
  assert.equal(viewMoved(was, null), true)
  assert.equal(viewMoved(null, was), true)
  assert.equal(viewMoved(null, null), false)
})
