import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'
import { templateOf } from '../src/renderer/src/design/boardTemplate'
import { listBoardTemplates, readBoardTemplate, removeBoardTemplate, saveBoardTemplate } from '../src/core/design/boardTemplates'

const home = process.env.GAUZZADOCS_HOME
assert.ok(home, 'Run this test with the isolated test runner.')
const dir = path.join(home, 'artboard-templates')

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1, x: 10, y: 20, width: 100, height: 50 }
const PIC = 'assets/' + 'a'.repeat(64) + '.png'
const OTHER = 'assets/' + 'b'.repeat(64) + '.png'
const icon = (): DesignFile => {
  const design = newDesign('1024x1024')
  design.styles.colors = [{ name: 'Sky', color: '#aaccff' }]
  Object.assign(design.artboards[0], {
    name: 'Icon', background: { type: 'style', ref: 'Sky' }, guides: [{ axis: 'x', at: 512 }], grid: { size: 64 },
    reference: { asset: OTHER, placement: 'beside', opacity: 1 },
    layers: [
      { ...base, id: 'm', name: 'Mountains', type: 'rect', fill: { type: 'style', ref: 'Sky' } },
      { ...base, id: 'p', name: 'Photo', type: 'image', asset: PIC }
    ] as Layer[]
  })
  return { design, assets: { [PIC]: new Uint8Array([1, 2]), [OTHER]: new Uint8Array([3]) } }
}
const add = async (f: DesignFile, source: DesignFile, name?: string) =>
  (await applyDesignOp(f, { op: 'artboard', action: 'add', source, ...(name ? { name } : {}) })).file!

test('a template keeps the size, background, guides, grid and layers, and leaves the reference behind', async () => {
  const f = icon()
  const t = await templateOf(f, f.design.artboards[0], 'WeClimb icon')
  assert.equal(t.design.artboards.length, 1)
  const a = t.design.artboards[0]
  assert.deepEqual([a.name, a.width, a.height, a.guides, a.grid], ['WeClimb icon', 1024, 1024, [{ axis: 'x', at: 512 }], { size: 64 }])
  assert.deepEqual(a.background, { type: 'color', color: '#aaccff' })
  assert.equal(a.reference, undefined)
  assert.deepEqual(a.layers.map(l => l.name), ['Mountains', 'Photo'])
  assert.deepEqual(Object.keys(t.assets), [PIC])
  const some = await templateOf(f, f.design.artboards[0], 'x', f.design.artboards[0].layers.slice(0, 1))
  assert.deepEqual(some.design.artboards[0].layers.map(l => l.name), ['Mountains'])
  assert.deepEqual(Object.keys(some.assets), [])
  assert.deepEqual((await templateOf(f, f.design.artboards[0], 'Empty', [])).design.artboards[0].layers, [])
})

test('artboards made from it are copies with ids and names of their own', async () => {
  const f = icon()
  const t = await templateOf(f, f.design.artboards[0], 'Icon')
  const before = JSON.stringify(t)
  let into: DesignFile = { design: newDesign('a4'), assets: {} }
  into = await add(into, t)
  into = await add(into, t)
  into = await add(into, t, 'K New idea')
  assert.deepEqual(into.design.artboards.slice(1).map(a => a.name), ['Icon', 'Icon 2', 'K New idea'])
  const ids = into.design.artboards.flatMap(a => [a.id, ...a.layers.map(l => l.id)])
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(into.assets[PIC])
  assert.equal(JSON.stringify(t), before)
  const notes: string[] = []
  validateDesign(JSON.parse(JSON.stringify(into.design)), notes)
  assert.deepEqual(notes, [])
  await assert.rejects(add(into, t, 'Icon'), /already an artboard/)
  await assert.rejects(applyDesignOp(into, { op: 'artboard', action: 'add', source: {} } as never), /no artboard to copy/)
})

test('templates are saved, listed, replaced by name and removed', async () => {
  assert.deepEqual(await listBoardTemplates(), [])
  const f = icon()
  const save = async (name: string) => saveBoardTemplate({ ...(await templateOf(f, f.design.artboards[0], name)), thumbnail: new Uint8Array([9]) })
  const id = await save('Icon')
  await save('Another')
  assert.equal(await save('ICON'), id)
  fs.writeFileSync(path.join(dir, '0123456789abcdef.gdesign'), 'not a zip')
  const list = await listBoardTemplates()
  assert.deepEqual(list.map(t => [t.name, t.width, t.height]), [['Another', 1024, 1024], ['ICON', 1024, 1024]])
  const back = await readBoardTemplate(id)
  assert.deepEqual(back.design.artboards[0].layers.map(l => l.name), ['Mountains', 'Photo'])
  assert.deepEqual([...back.assets[PIC]], [1, 2])
  await removeBoardTemplate(id)
  assert.deepEqual((await listBoardTemplates()).map(t => t.name), ['Another'])
  await assert.rejects(readBoardTemplate(id), /is gone/)
  await assert.rejects(readBoardTemplate('../settings'), /not an artboard template/)
  await assert.rejects(removeBoardTemplate('../settings'), /not an artboard template/)
  assert.ok(fs.readdirSync(dir).every(n => !n.endsWith('.tmp')))
})
