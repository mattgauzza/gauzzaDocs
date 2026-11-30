import assert from 'node:assert/strict'
import { test } from 'node:test'
import { kitPanel } from '../src/shared/design/kit'
import { newDesign } from '../src/shared/design/model'
import type { Component, DesignFile } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { copyStyle, styleToPaste } from '../src/renderer/src/design/styleClipboard'

const file = (): DesignFile => ({ design: newDesign('logo'), assets: {} })
const style = (ref: string) => ({ type: 'style', ref } as const)
const box = {
  x: 0, y: 0, width: 100, height: 100, rotation: 0, scaleX: 1, scaleY: 1,
  visible: true, locked: false, opacity: 1, blend: 'normal'
} as const
const component = (id: string, name: string): Component => ({
  id, name, root: { ...box, id: id + '-root', name, type: 'group', children: [] }
})

function source(id = 'source') {
  const kit = file()
  kit.design.styles.colors.push({ id: id + '-color', name: 'Brand', color: '#123456' })
  kit.design.components.push(component(id, 'Card'))
  return kit
}

test('explicit kit paint bypasses a legacy prefixed style while stored paints and ordinary names keep their bindings', async () => {
  const kit = source()
  const target = file()
  target.design.styles.colors.push({ name: 'Brand', color: '#888888' }, { name: 'kit/Brand', color: '#eeeeee' })
  const legacy = { ...box, id: 'legacy', name: 'Legacy', type: 'rect', fill: style('kit/Brand') } as const
  target.design.artboards[0].layers.push(legacy)
  const add = (fill: unknown) => ({ op: 'add', type: 'rect', props: { fill } })

  const linked = (await applyDesignOp(target, add('style:kit/Brand'), { kit })).file!
  const layers = linked.design.artboards[0].layers
  const alias = kitPanel(linked.design, kit).colors[0].ref!
  assert.equal(alias, 'kit/Brand 2')
  assert.deepEqual(layers[1].fill, style(alias))
  assert.equal(linked.design.styles.colors.find(c => c.name === alias)?.color, '#123456')
  assert.deepEqual(layers[0].fill, legacy.fill)
  assert.equal(linked.design.styles.colors.find(c => c.name === legacy.fill.ref)?.color, '#eeeeee')

  for (const [paint, expected] of [
    ['style:Brand', 'Brand'], [legacy.fill, 'kit/Brand'], ['style:' + alias, alias]
  ] as const) {
    const result = (await applyDesignOp(linked, add(paint), { kit })).file!
    assert.deepEqual(result.design.artboards[0].layers.at(-1)?.fill, style(expected))
  }

  const edited = (await applyDesignOp(linked, { op: 'style', color: 'kit/Brand=#abcdef' }, { kit })).file!
  assert.equal(edited.design.styles.colors.find(c => c.name === legacy.fill.ref)?.color, '#abcdef')
  assert.equal(edited.design.styles.colors.find(c => c.name === alias)?.color, '#123456')
})

test('pasting an existing style preserves its exact prefixed local paint', async () => {
  const kit = source()
  const target = file()
  target.design.styles.colors.push({ name: 'kit/Brand', color: '#eeeeee' })
  const legacy = { ...box, id: 'legacy', name: 'Legacy', type: 'rect', fill: style('kit/Brand') } as const
  target.design.artboards[0].layers.push(legacy, { ...box, id: 'dest', name: 'Destination', type: 'rect' })

  copyStyle(target.design, legacy)
  for (const input of [{ from: 'legacy' }, { style: styleToPaste(target.design) }]) {
    const pasted = (await applyDesignOp(target, { op: 'pasteStyle', layers: ['dest'], ...input }, { kit })).file!
    assert.deepEqual(pasted.design.artboards[0].layers[1].fill, legacy.fill)
    assert.equal(pasted.design.kit, undefined)
  }
})

test('explicit kit instances bypass a legacy prefixed component and keep existing instances and local edits', async () => {
  const kit = source()
  const target = file()
  target.design.components.push(component('ordinary', 'Card'), component('legacy', 'kit/Card'))
  const add = (component: string) => ({ op: 'add', type: 'instance', props: { component } })
  const withExisting = (await applyDesignOp(target, add('legacy'), { kit })).file!
  const linked = (await applyDesignOp(withExisting, add('kit/Card'), { kit })).file!
  const saved = linked.design.kit?.items.find(i => i.kind === 'component')
  assert.equal(saved?.itemId, 'source')
  assert.ok(saved?.local)
  const [existing, placed] = linked.design.artboards[0].layers
  assert.ok(existing.type === 'instance' && placed.type === 'instance')
  assert.equal(existing.component, 'legacy')
  assert.equal(placed.component, saved.local)
  assert.equal(linked.design.components.find(c => c.id === saved.local)?.name, 'kit/Card 2')

  for (const [name, expected] of [['Card', 'ordinary'], ['kit/Card 2', saved.local]]) {
    const inserted = (await applyDesignOp(linked, add(name), { kit })).file!.design.artboards[0].layers.at(-1)
    assert.ok(inserted?.type === 'instance')
    assert.equal(inserted.component, expected)
  }
  const renamed = (await applyDesignOp(linked, {
    op: 'component', action: 'rename', component: 'kit/Card', name: 'Local card'
  }, { kit })).file!
  assert.equal(renamed.design.components.find(c => c.id === 'legacy')?.name, 'Local card')
})

test('kit place uses the saved component when the replacement project kit has the same name', async () => {
  const kit = source()
  const replacement = source('replacement')
  const target = file()
  target.design.components.push(component('ordinary', 'Card'), component('legacy', 'kit/Card'))
  const link = await applyDesignOp(target, { op: 'kit', action: 'link', kind: 'component', name: 'Card' }, { kit })
  const linked = link.file!
  const saved = linked.design.kit?.items[0].local
  assert.ok(saved)
  for (const name of ['Card', 'kit/Card', 'kit/Card 2']) {
    const placed = (await applyDesignOp(linked, { op: 'kit', action: 'place', component: name }, { kit: replacement })).file!
    const instance = placed.design.artboards[0].layers[0]
    assert.ok(instance.type === 'instance')
    assert.equal(instance.component, saved)
    assert.deepEqual(placed.design.kit, linked.design.kit)
    assert.deepEqual(placed.design.components, linked.design.components)
  }
  const explicit = (await applyDesignOp(linked, {
    op: 'add', type: 'instance', props: { component: 'kit/Card' }
  }, { kit: replacement })).file!.design.artboards[0].layers[0]
  assert.ok(explicit.type === 'instance')
  assert.equal(explicit.component, saved)
})

test('saved references and explicit source names survive a collision introduced by a later kit edit', async () => {
  const kit = source()
  const target = file()
  target.design.styles.colors.push({ name: 'kit/Brand', color: '#eeeeee' })
  target.design.components.push(component('legacy', 'kit/Card'))
  const placed = (await applyDesignOp(target, {
    op: 'add', type: 'instance', props: { component: 'kit/Card' }
  }, { kit })).file!
  const linked = (await applyDesignOp(placed, {
    op: 'kit', action: 'link', kind: 'color', name: 'Brand'
  }, { kit })).file!

  kit.design.styles.colors.push({ id: 'second-color', name: 'Brand 2', color: '#abcdef' })
  kit.design.components.push(component('second-source', 'Card 2'))
  const panel = kitPanel(linked.design, kit)
  const [savedColor, newColor] = panel.colors
  for (const [fill, expected] of [
    [style(savedColor.ref!), savedColor.ref],
    ['style:' + savedColor.ref, newColor.ref],
    ['style:' + newColor.ref, newColor.ref]
  ] as const) {
    const painted = (await applyDesignOp(linked, {
      op: 'add', type: 'rect', props: { fill }
    }, { kit })).file!
    assert.deepEqual(painted.design.artboards[0].layers.at(-1)?.fill, style(expected!))
  }

  const saved = linked.design.kit?.items.find(item => item.kind === 'component')
  assert.ok(saved?.local)
  for (const [component, id] of [
    [saved.local, 'source'], [panel.components[0].ref, 'second-source'], [panel.components[1].ref, 'second-source']
  ]) {
    const placed = (await applyDesignOp(linked, {
      op: 'add', type: 'instance', props: { component }
    }, { kit })).file!
    const instance = placed.design.artboards[0].layers.at(-1)
    assert.ok(instance?.type === 'instance')
    assert.equal(placed.design.kit?.items.find(item => item.local === instance.component)?.itemId, id)
  }
})
