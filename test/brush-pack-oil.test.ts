import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const folder = path.resolve('plugins', 'brush-packs', 'oil')
const read = (name: string) => fs.readFileSync(path.join(folder, name), 'utf8')
const brushes = () => (JSON.parse(read('oil.gbrush')) as { brushes: { id: string; name: string; kind: string; art?: { variants?: unknown[] } }[] }).brushes

test('the Oil pack holds four brushes with their variants', () => {
  const pack = JSON.parse(read('pack.json'))
  assert.equal(pack.id, 'oil')
  assert.equal(pack.name, 'Oil')
  assert.equal(pack.version, '1.0.0')
  assert.equal('minApp' in pack, false)
  assert.deepEqual(brushes().map(b => [b.id, b.name, b.kind, 1 + (b.art?.variants?.length ?? 0)]), [
    ['oil-filbert', 'Oil filbert', 'art', 5],
    ['oil-ridges', 'Oil ridges', 'art', 5],
    ['oil-drag', 'Oil drag', 'art', 3],
    ['oil-scumble', 'Oil scumble', 'art', 4]
  ])
  assert.equal(fs.existsSync(path.join(folder, 'source.gbrush')), false, 'the source file is not shipped')
})

test('the Oil pack passes the pack check', async () => {
  const { checkPackFolder } = await import('../src/core/brushPacks')
  assert.deepEqual((await checkPackFolder(folder)).errors, [])
})

test('the Oil preview is current', async () => {
  const { brushPreviewSvg } = await import('../src/core/brushPreview')
  assert.equal(read('preview.svg'), brushPreviewSvg(brushes() as never))
})

test('the Oil pack is in the marketplace with matching hashes', () => {
  const market = JSON.parse(fs.readFileSync(path.resolve('plugins', 'marketplace.json'), 'utf8'))
  const entry = market.brushPacks.find((p: { id: string }) => p.id === 'oil')
  assert.ok(entry, 'oil is listed')
  assert.equal(entry.version, '1.0.0')
  assert.deepEqual(entry.files.map((f: { path: string }) => f.path).sort(), ['oil.gbrush', 'pack.json', 'preview.svg'])
  for (const f of entry.files) assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, f.path))).digest('hex'), f.sha256, f.path)
})
