import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { validateDesign } from '../src/shared/design/validate'
import { clearLayers, heldLayers, holdLayers, pasteOp } from '../src/renderer/src/design/layerClipboard'
import { corners, placedOn } from '../src/renderer/src/design/selection'

// Copy, cut and paste of design layers, on one artboard, between artboards and between files.

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const rect = (id: string, x: number, y: number, more: object = {}): Layer =>
  ({ ...base, id, name: id, type: 'rect', x, y, width: 100, height: 50, fill: { type: 'color', color: '#cccccc' }, ...more }) as Layer
const group = (id: string, children: Layer[], more: object = {}): Layer => ({ ...base, id, name: id, type: 'group', x: 0, y: 0, width: 200, height: 200, children, ...more }) as Layer
const fileOf = (...layers: Layer[]): DesignFile => {
  const design = newDesign('instagram')
  design.artboards[0].layers = layers
  return { design, assets: {} }
}
const hold = (f: DesignFile, ids: string[], cut = false) => {
  const b = f.design.artboards[0]
  return holdLayers(f, b.id, [...placedOn(b).values()].filter(p => ids.includes(p.layer.id)), cut)
}
async function paste(f: DesignFile, scope: string | null = null, board = 0) {
  const b = f.design.artboards[board]
  const p = pasteOp(f, b, scope)!
  const r = await applyDesignOp(f, { ...p.op, artboard: b.id })
  const file = r.file!
  assert.equal(validateDesign(JSON.parse(JSON.stringify(file.design))).artboards[board].layers.length, file.design.artboards[board].layers.length)
  const ids = (r.result as { ids: string[] }).ids
  return { file, ids, parent: p.parent, summary: r.summary, at: ids.map(id => placedOn(file.design.artboards[board]).get(id)!) }
}

test('paste beside the original, a step further each time; a cut comes back in place', async () => {
  const f = fileOf(rect('a', 10, 20), rect('b', 300, 20))
  hold(f, ['b', 'a'])
  const one = await paste(f)
  assert.deepEqual(one.at.map(p => [p.layer.name, p.layer.x, p.layer.y]), [['a', 20, 30], ['b', 310, 30]])
  assert.ok(one.ids.every(id => id !== 'a' && id !== 'b'))
  assert.equal(one.summary, 'pasted 2 layers')
  const two = await paste(one.file)
  assert.equal(two.at[0].layer.x, 30)
  assert.equal(new Set(two.file.design.artboards[0].layers.map(l => l.id)).size, 6)
  hold(f, ['a'], true)
  const cut = (await applyDesignOp(f, { op: 'delete', layer: 'a' })).file!
  assert.equal((await paste(cut)).at[0].layer.x, 10)
})

test('into the entered group, or out of a turned one looking the same', async () => {
  const f = fileOf(group('turned', [rect('a', 20, 20)], { rotation: 90, scaleX: 2 }), group('flat', [rect('c', 500, 500)], { x: 500, y: 500, width: 100, height: 50 }))
  const was = corners(placedOn(f.design.artboards[0]).get('a')!)
  hold(f, ['a'])
  const back = await paste(f, 'turned')
  assert.equal(back.parent, 'turned')
  assert.equal(back.at[0].layer.rotation, 0)
  hold(f, ['a'], true)
  for (const scope of [null, 'flat']) {
    hold(f, ['a'], true)
    const out = await paste(f, scope)
    assert.equal(out.parent, scope)
    corners(out.at[0]).forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - was[i][k]) < 1e-3)))
  }
  hold(f, ['c'])
  assert.equal((await paste(f, 'turned')).parent, null)
})

test('connectors follow the copies, and one that would join nothing stays behind', async () => {
  const line = { ...rect('l', 0, 0), type: 'connector', from: { layer: 'a' }, to: { layer: 'b' }, route: 'straight', arrow: 'end' } as unknown as Layer
  const f = fileOf(rect('a', 10, 20), rect('b', 300, 20), line)
  hold(f, ['a', 'b', 'l'])
  const other = await paste(fileOf())
  const l = other.file.design.artboards[0].layers.find(x => x.type === 'connector') as Layer & { type: 'connector' }
  assert.deepEqual([l.from.layer, l.to.layer], other.ids.slice(0, 2))
  hold(f, ['a', 'l'])
  assert.deepEqual((await paste(fileOf())).at.map(p => p.layer.name), ['a'])
  hold(f, ['l'])
  await assert.rejects(paste(fileOf()), /copy them with it/)
})

test('into another design: colors, brushes, components and pictures come along', async () => {
  const part = rect('part', 0, 0, { fill: { type: 'style', ref: 'Mint' } })
  const pic = 'a'.repeat(64) + '.png'
  const f = fileOf(
    rect('named', 10, 10, { fill: { type: 'style', ref: 'Mint' }, stroke: { type: 'style', ref: 'Ink' } }),
    { ...rect('p', 0, 0), type: 'path', d: 'M0 0L100 50', brush: 'mine' } as Layer,
    { ...rect('img', 0, 0), type: 'image', asset: pic } as Layer,
    { ...rect('i', 0, 0), type: 'instance', component: 'comp', overrides: { part: { stroke: { type: 'style', ref: 'Mint' } } } } as Layer
  )
  f.design.styles.colors = [{ name: 'Mint', color: '#37cdb5' }, { name: 'Ink', color: '#111111' }]
  f.design.brushes = [{ id: 'mine', name: 'Mine', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }]
  f.design.components = [{ id: 'comp', name: 'Badge', root: group('root', [part]) as never }]
  f.assets[pic] = new Uint8Array([1])
  const to = fileOf()
  to.design.styles.colors = [{ name: 'Ink', color: '#222222' }]
  to.design.components = [{ id: 'other', name: 'Badge', root: group('root', [rect('part', 0, 0)]) as never }]
  hold(f, ['named', 'p', 'img', 'i'])
  const { file, at } = await paste(to)
  const [named, p, , inst] = at.map(x => x.layer) as any[]
  assert.deepEqual(named.fill, { type: 'color', color: '#37cdb5' })
  assert.deepEqual(named.stroke, { type: 'style', ref: 'Ink' }, "the design's own style of that name")
  assert.ok(file.design.brushes?.some(b => b.id === p.brush))
  assert.ok(file.assets[pic])
  const c = file.design.components.find(x => x.id === inst.component)!
  assert.equal(c.name, 'Badge 2')
  const copy = c.root.children[0]
  assert.notEqual(copy.id, 'part')
  assert.deepEqual(copy.fill, { type: 'color', color: '#37cdb5' })
  assert.deepEqual(Object.keys(inst.overrides), [copy.id])
  // within its own design an instance stays one of the same component
  hold(f, ['i'])
  const own = await paste(f)
  assert.equal((own.at[0].layer as any).component, 'comp')
  assert.equal(own.file.design.components.length, 1)
})

test('off the other artboard it is centered; nothing held gives nothing', async () => {
  const f = fileOf(rect('a', 900, 900))
  const small = fileOf()
  Object.assign(small.design.artboards[0], { width: 200, height: 200 })
  hold(f, ['a'])
  const r = await paste(small)
  assert.deepEqual([r.at[0].layer.x, r.at[0].layer.y], [50, 75])
  clearLayers()
  assert.equal(heldLayers(), null)
  assert.equal(pasteOp(f, f.design.artboards[0], null), null)
})
