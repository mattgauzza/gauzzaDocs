import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KIT_NOT_FOUND, detachKitItem, kitPanel, linkColor, linkComponent } from '../src/shared/design/kit'
import { newDesign } from '../src/shared/design/model'
import type { Component } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'

function palette() {
  const design = newDesign('instagram')
  design.styles.colors = [{ id: 'brand', name: 'Brand', color: '#1a73e8' }]
  design.styles.text = [{ name: 'Heading', run: { font: { family: 'Inter', style: 'normal', weight: 700 }, size: 42 } }]
  design.components = [{
    id: 'card', name: 'Card',
    root: {
      id: 'root', name: 'Card', type: 'group', children: [], visible: true, locked: false, opacity: 1, blend: 'normal',
      x: 0, y: 0, width: 100, height: 50, rotation: 0, scaleX: 1, scaleY: 1
    }
  } satisfies Component]
  return { design, assets: {} }
}

test('the brand kit panel displays live items and marks the saved color link', () => {
  const kit = palette()
  const target = linkColor({ design: newDesign('instagram'), assets: {} }, kit, 'Brand').file
  assert.deepEqual(kitPanel(target.design, kit), {
    colors: [{ name: 'Brand', color: '#1a73e8', linked: true }],
    text: [{ name: 'Heading' }],
    components: [{ name: 'Card', linked: false }],
    note: null
  })
  assert.deepEqual(kitPanel(target.design, null), {
    colors: [{ name: 'Brand', color: '#1a73e8', linked: true }], text: [], components: [], note: KIT_NOT_FOUND
  })
})

test('a kit panel detach action distinguishes a color and a component with the same name', async () => {
  const kit = palette()
  kit.design.components[0].name = 'Brand'
  const target = linkColor({ design: newDesign('instagram'), assets: {} }, kit, 'Brand').file
  const linked = linkComponent(target, kit, 'Brand').file
  const detached = detachKitItem(linked, 'Brand', 'component')
  assert.equal(detached.design.components[0].name, 'Brand')
  assert.equal(detached.design.styles.colors[0].name, 'kit/Brand')
  assert.deepEqual(detached.design.kit?.items, [{ kind: 'color', itemId: 'brand', name: 'Brand' }])
  const op = await applyDesignOp(linked, { op: 'kit', action: 'detach', kind: 'component', name: 'Brand' })
  assert.deepEqual(op.file, detached)
  assert.deepEqual(op.result, { name: 'Brand' })
})
