import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Design, Layer, Override } from '../src/shared/design/types'
import { partAt, partsOf, withoutOverride } from '../src/renderer/src/design/parts'

// An instance's overridable parts for the panel: what each shows now and whether this instance changed it.

const base = { visible: true, locked: false, opacity: 1, blend: 'normal', rotation: 0, scaleX: 1, scaleY: 1 }
const font = { family: 'Arial', weight: 400, style: 'normal' as const }
const bg = { ...base, id: 'bg', name: 'CardBg', type: 'rect', x: 0, y: 0, width: 200, height: 100, fill: { type: 'color', color: '#cccccc' } } as Layer
const title = {
  ...base, id: 'tt', name: 'CardText', type: 'text', x: 10, y: 10, width: 180, height: 30, mode: 'box', align: 'left', valign: 'top',
  runs: [{ text: 'Hello', font, size: 20, color: { type: 'color', color: '#112233' } }]
} as Layer
const line = { ...base, id: 'ln', name: 'Rule', type: 'line', x: 0, y: 60, width: 200, height: 0, stroke: { type: 'color', color: '#000000' } } as Layer
const root = { ...base, id: 'root', name: 'Card', type: 'group', x: 0, y: 0, width: 200, height: 100, children: [bg, title, line] } as Layer & { type: 'group' }
const inst = (overrides: Record<string, Override> = {}) =>
  ({ ...base, id: 'in1', name: 'Card 1', type: 'instance', component: 'c1', x: 500, y: 500, width: 200, height: 100, overrides }) as Layer & { type: 'instance' }
const design = {
  components: [{ id: 'c1', name: 'Card', root }],
  styles: { colors: [{ name: 'Brand', color: '#cc3344' }], text: [] },
  artboards: []
} as unknown as Design

test('an instance lists the parts that have text or a fill, with what each shows', () => {
  const parts = partsOf(design, inst())
  assert.deepEqual(parts.map(p => p.id), ['bg', 'tt'])
  const [b, t] = parts
  assert.equal(b.name, 'CardBg')
  assert.equal(b.text, null)
  assert.equal(b.fill, '#cccccc')
  assert.equal(t.text, 'Hello')
  assert.equal(t.fill, '#112233')
  assert.equal(t.textChanged, false)
  assert.equal(t.fillChanged, false)
})

test('overrides show as the part values and as changed', () => {
  const parts = partsOf(design, inst({ tt: { text: 'Bye', fill: { type: 'style', ref: 'Brand' } }, bg: { fill: { type: 'color', color: '#00ff00' } } }))
  const [b, t] = parts
  assert.equal(t.text, 'Bye')
  assert.equal(t.textChanged, true)
  assert.equal(t.fill, '#cc3344')
  assert.equal(t.fillChanged, true)
  assert.equal(b.fill, '#00ff00')
  assert.equal(b.fillChanged, true)
  assert.equal(b.textChanged, false)
})

test('no component, or one with nothing in it, has no parts', () => {
  assert.deepEqual(partsOf({ ...design, components: [] }, inst()), [])
  assert.deepEqual(partsOf({ ...design, components: [{ id: 'c1', name: 'Card' }] } as unknown as Design, inst()), [])
})

test('clearing one field of an override keeps the rest, and drops an override left empty', () => {
  const o = { tt: { text: 'Bye', fill: { type: 'color', color: '#00ff00' } }, bg: { visible: false } } as Record<string, Override>
  assert.deepEqual(withoutOverride(o, 'tt', 'text'), { tt: { fill: { type: 'color', color: '#00ff00' } }, bg: { visible: false } })
  assert.deepEqual(withoutOverride(o, 'tt', 'fill').tt, { text: 'Bye' })
  assert.deepEqual(withoutOverride({ tt: { text: 'Bye' } }, 'tt', 'text'), {})
  assert.deepEqual(withoutOverride(o, 'zz', 'text'), o)
  assert.deepEqual(o.tt, { text: 'Bye', fill: { type: 'color', color: '#00ff00' } }, 'the original is untouched')
})

test('a point in an instance finds the text part under it, mapped from the instance box to the component', () => {
  // unscaled: the part sits where the component has it
  assert.equal(partAt(design, inst(), [520, 520])?.id, 'tt')
  // the background under no text
  assert.equal(partAt(design, inst(), [520, 580])?.id, 'bg')
  // an instance drawn twice as large maps back
  const big = { ...inst(), width: 400, height: 200 } as Layer & { type: 'instance' }
  assert.equal(partAt(design, big, [540, 540])?.id, 'tt')
  assert.equal(partAt(design, big, [800, 690])?.id, 'bg')
  // outside the box
  assert.equal(partAt(design, inst(), [900, 900]), null)
})
