import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const folder = path.resolve('plugins', 'brush-packs', 'oil')
const read = (name: string) => fs.readFileSync(path.join(folder, name), 'utf8')
const brushes = () => (JSON.parse(read('oil.gbrush')) as { brushes: { id: string; name: string; kind: string; art?: { variants?: unknown[] } }[] }).brushes

const oneZero = ['oil-filbert', 'oil-ridges', 'oil-drag', 'oil-scumble']

test('the Oil pack 2.0 keeps the 1.0 brushes and adds the loaded filbert and flat', () => {
  const pack = JSON.parse(read('pack.json'))
  assert.equal(pack.id, 'oil')
  assert.equal(pack.name, 'Oil')
  assert.equal(pack.version, '2.0.0')
  assert.equal(pack.minApp, '0.5.0')
  const all = brushes() as unknown as Record<string, any>[]
  assert.deepEqual(all.map(b => [b.id, b.name, b.kind, 1 + (b.art?.variants?.length ?? 0)]), [
    ['oil-filbert', 'Oil filbert', 'art', 5],
    ['oil-ridges', 'Oil ridges', 'art', 5],
    ['oil-drag', 'Oil drag', 'art', 3],
    ['oil-scumble', 'Oil scumble', 'art', 4],
    ['oil-filbert-loaded', 'Oil filbert, loaded', 'art', 5],
    ['oil-flat', 'Oil flat', 'bristle-curve', 1]
  ])
  // the four 1.0 brushes are exactly what 1.0 shipped (its file, as of the commit before this pack)
  const was = JSON.parse(fs.readFileSync(path.resolve('test', 'fixtures', 'oil-1.0.gbrush'), 'utf8')).brushes
  assert.deepEqual(all.slice(0, 4), was)
  assert.deepEqual(oneZero, all.slice(0, 4).map(b => b.id))
  const filbert = all[0], loadedFilbert = all[4]
  assert.deepEqual(loadedFilbert.load, { ridges: 0.45, grooves: 0.35 })
  assert.deepEqual({ ...loadedFilbert, id: filbert.id, name: filbert.name, load: undefined }, { ...filbert, load: undefined })
  assert.deepEqual(all[5], { id: 'oil-flat', name: 'Oil flat', kind: 'bristle-curve', bristle: { density: 0.7, length: 0.8, coverage: 0.75, edge: 0.35 }, load: { ridges: 0.4, grooves: 0.3 }, pressure: true })
  assert.equal(fs.existsSync(path.join(folder, 'source.gbrush')), false, 'the source file is not shipped')
})

test('an app older than minApp lists Oil 2.0 as needing a newer gauzzaDocs', async () => {
  const { compatible } = await import('../src/core/brushPacks')
  const { minApp } = JSON.parse(read('pack.json'))
  assert.equal(compatible(minApp, '0.4.4'), false)
  assert.equal(compatible(minApp, '0.5.0'), true)
  assert.equal(compatible(minApp), true, 'this build is 0.5.0 or later')
})

test('the Oil pack 2.0 passes the pack check and its preview is current', async () => {
  const { checkPackFolder } = await import('../src/core/brushPacks')
  assert.deepEqual((await checkPackFolder(folder)).errors, [])
  const { brushPreviewSvg } = await import('../src/core/brushPreview')
  assert.equal(read('preview.svg'), brushPreviewSvg(brushes() as never))
})

test('the Oil pack is in the marketplace with matching hashes', () => {
  const market = JSON.parse(fs.readFileSync(path.resolve('plugins', 'marketplace.json'), 'utf8'))
  const entry = market.brushPacks.find((p: { id: string }) => p.id === 'oil')
  assert.ok(entry, 'oil is listed')
  assert.equal(entry.version, '2.0.0')
  assert.equal(entry.minApp, '0.5.0')
  assert.deepEqual(entry.files.map((f: { path: string }) => f.path).sort(), ['oil.gbrush', 'pack.json', 'preview.svg'])
  for (const f of entry.files) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, f.path))).digest('hex'), f.sha256, f.path)
})
