import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import JSZip from 'jszip'
import { designIdOf, findKit, kitOf, setProjectKit } from '../src/core/design/kitStore'
import { designZipBytes } from '../src/core/formats/design'
import { addProject, findProject, removeProject, renameProject, touchProject } from '../src/core/projects'
import { linkColor, linkComponent, type KitSource } from '../src/shared/design/kit'
import { newDesign } from '../src/shared/design/model'
import type { Component, DesignFile, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-kit-'))
  const folder = path.join(root, 'project')
  await fs.mkdir(folder)
  addProject(folder, 'Workshop')
  t.after(async () => {
    removeProject(folder)
    await fs.rm(root, { recursive: true, force: true })
  })
  const kit = path.join(folder, 'Kit.gdesign')
  const design = newDesign('640x480')
  await fs.writeFile(kit, await designZipBytes({ design, assets: {} }))
  return { root, folder, kit, design, from: path.join(folder, 'Poster.gdesign') }
}

test('marking a design stores the kit id and path through project updates', async t => {
  const { folder, kit, design, from } = await fixture(t)
  const marked = { path: kit, id: design.id }
  assert.deepEqual(await setProjectKit(kit, true), { project: 'Workshop', id: design.id })
  assert.deepEqual(findProject(folder)?.kit, marked)
  assert.deepEqual(await findKit(from), marked)
  assert.deepEqual((await kitOf(from))?.file.design, design)
  renameProject(folder, 'Workshop 2')
  assert.deepEqual(findProject(folder)?.kit, marked)
  touchProject(folder)
  assert.deepEqual(findProject(folder)?.kit, marked)
  addProject(folder)
  assert.deepEqual(findProject(folder)?.kit, marked)
})

test('breadth-first lookup follows a renamed kit and saves its current path', async t => {
  const { folder, kit, design, from } = await fixture(t)
  await setProjectKit(kit, true)
  const nested = path.join(folder, 'nested')
  const deeper = path.join(nested, 'deeper')
  await fs.mkdir(deeper, { recursive: true })
  const moved = path.join(nested, 'Renamed.GDESIGN')
  await fs.rename(kit, moved)
  await fs.copyFile(moved, path.join(deeper, 'Copy.gdesign'))
  await fs.writeFile(kit, await designZipBytes({ design: newDesign('logo'), assets: {} }))
  assert.deepEqual(await findKit(from), { path: moved, id: design.id })
  assert.deepEqual(findProject(folder)?.kit, { path: moved, id: design.id })
})

test('lookup skips dot and ignored folders and yields null for a kit moved out of the project', async t => {
  const { root, folder, kit, from } = await fixture(t)
  await setProjectKit(kit, true)
  for (const name of ['.hidden', 'node_modules', 'dist']) {
    const dir = path.join(folder, name)
    await fs.mkdir(dir)
    await fs.copyFile(kit, path.join(dir, 'Kit.gdesign'))
  }
  await fs.rename(kit, path.join(root, 'Kit.gdesign'))
  assert.equal(await findKit(from), null)
  assert.equal(await kitOf(from), null)
})

test('marking a design outside any project explains how to add it', async t => {
  const { root, kit } = await fixture(t)
  const outside = path.join(root, 'Outside.gdesign')
  await fs.rename(kit, outside)
  await assert.rejects(setProjectKit(outside, true), {
    message: "Outside.gdesign isn't in a project. Add its folder as a project first."
  })
  assert.equal(await findKit(outside), null)
})

test('unmarking clears only the selected kit id', async t => {
  const { folder, kit, design, from } = await fixture(t)
  await setProjectKit(kit, true)
  await fs.writeFile(from, await designZipBytes({ design: newDesign('logo'), assets: {} }))
  await setProjectKit(from, false)
  assert.deepEqual(findProject(folder)?.kit, { path: kit, id: design.id })
  await setProjectKit(kit, false)
  assert.equal(findProject(folder)?.kit, undefined)
})

test('lookup stops after the first 2,000 of 3,000 design candidates', async t => {
  const { folder, kit, design, from } = await fixture(t)
  await setProjectKit(kit, true)
  const boundary = path.join(folder, 'last')
  await fs.mkdir(boundary)
  await fs.rename(kit, path.join(boundary, 'Kit.gdesign'))
  const other = await designZipBytes({ design: newDesign('logo'), assets: {} })
  for (let i = 0; i < 2999; i += 100) {
    await Promise.all(Array.from({ length: Math.min(100, 2999 - i) }, (_, offset) =>
      fs.writeFile(path.join(folder, 'Candidate-' + (i + offset) + '.gdesign'), other)))
  }
  assert.equal(await findKit(from), null)
  const entries = (await fs.readdir(folder)).filter(name => name.endsWith('.gdesign'))
  await Promise.all(entries.slice(0, 1000).map(name => fs.unlink(path.join(folder, name))))
  assert.deepEqual(await findKit(from), { path: path.join(boundary, 'Kit.gdesign'), id: design.id })
})

test('design id lookup reads just design.json and rejects malformed or oversized JSON', async t => {
  const { kit } = await fixture(t)
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify({ id: 'manifest-id' }))
  zip.file('assets/unused.txt', 'unused')
  await fs.writeFile(kit, await zip.generateAsync({ type: 'nodebuffer' }))
  assert.equal(await designIdOf(kit), 'manifest-id')
  zip.file('design.json', '{')
  await fs.writeFile(kit, await zip.generateAsync({ type: 'nodebuffer' }))
  assert.equal(await designIdOf(kit), null)
  zip.file('design.json', JSON.stringify({ id: 'oversized', padding: ' '.repeat(64 * 1024 * 1024) }))
  await fs.writeFile(kit, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  assert.equal(await designIdOf(kit), null)
})


const font = { family: 'Inter', weight: 400, style: 'normal' as const }
const idPattern = /^[A-Za-z0-9_-]{1,64}$/

test('style creation assigns permanent ids to new color and text styles', async () => {
  const file = { design: newDesign('instagram'), assets: {} }
  const color = await applyDesignOp(file, { op: 'style', color: 'Brand=#1a73e8' })
  assert.ok(color.file)
  const brand = color.file.design.styles.colors[0]
  assert.match(brand.id ?? '', idPattern)
  const text = await applyDesignOp(color.file, { op: 'style', text: { name: 'Heading', run: { font, size: 42 } } })
  assert.ok(text.file)
  const heading = text.file.design.styles.text[0]
  assert.match(heading.id ?? '', idPattern)
  assert.notEqual(heading.id, brand.id)
  const edit = await applyDesignOp(text.file, { op: 'style', color: 'Brand=#aabbcc', rename: { from: 'Heading', to: 'Title' } })
  assert.equal(edit.file?.design.styles.colors[0].id, brand.id)
  assert.equal(edit.file?.design.styles.text[0].id, heading.id)
})

test('style ids backfills legacy styles as one undo step and then makes no change', async () => {
  const design = newDesign('instagram')
  design.styles = {
    colors: [{ id: 'stable', name: 'Brand', color: '#1a73e8' }, { name: 'Accent', color: '#aa3355' }],
    text: [{ name: 'Body', run: { font, size: 18 } }]
  }
  const file = { design, assets: {} }
  const filled = await applyDesignOp(file, { op: 'style', ids: true })
  assert.ok(filled.file)
  assert.equal(filled.summary, 'gave styles ids')
  const { colors, text } = filled.file.design.styles
  assert.equal(colors[0].id, 'stable')
  assert.match(colors[1].id ?? '', idPattern)
  assert.match(text[0].id ?? '', idPattern)
  assert.equal(new Set([...colors, ...text].map(s => s.id)).size, 3)
  assert.equal(file.design.styles.colors[1].id, undefined)
  assert.equal(file.design.styles.text[0].id, undefined)
  assert.equal((await applyDesignOp(filled.file, { op: 'style', ids: true })).file, undefined)
})

const layer = {
  x: 0, y: 0, width: 120, height: 80, rotation: 0, scaleX: 1, scaleY: 1,
  visible: true, locked: false, opacity: 1, blend: 'normal'
} as const
const component = (id: string, name: string, children: Layer[]): Component => ({
  id, name, root: { ...layer, type: 'group', id: `${id}-root`, name, children }
})
const packedFont = 'assets/1111111111111111.ttf'
const packedImage = 'assets/2222222222222222.png'

function brandKit(): KitSource {
  const design = newDesign('instagram')
  design.styles.colors = [{ id: 'c1', name: 'Brand', color: '#1a73e8' }]
  design.components = [component('card1', 'Card', [
    { ...layer, type: 'rect', id: 'card-border', name: 'Border', fill: { type: 'style', ref: 'Brand' } },
    { ...layer, type: 'text', id: 'card-label', name: 'Label', mode: 'box', align: 'left', valign: 'middle',
      runs: [{ text: 'Hello', font: { ...font, asset: packedFont }, size: 14, color: { type: 'style', ref: 'Brand' } }] },
    { ...layer, type: 'image', id: 'card-image', name: 'Image', asset: packedImage },
    { ...layer, type: 'connector', id: 'card-line', name: 'Line', route: 'straight', arrow: 'none',
      from: { layer: 'card-border' }, to: { layer: 'card-label' } }
  ])]
  return { design, assets: { [packedFont]: Uint8Array.of(1, 2, 3), [packedImage]: Uint8Array.of(4, 5, 6) } }
}

const blank = (): DesignFile => ({ design: newDesign('instagram'), assets: {} })

test('linking a kit component copies the component, its color styles, and its packed assets', () => {
  const kit = brandKit()
  const target = blank()
  const before = structuredClone(kit)
  const { file, local } = linkComponent(target, kit, 'Card')
  assert.notEqual(local, 'card1')
  assert.deepEqual(file.design.styles.colors, [{ name: 'kit/Brand', color: '#1a73e8' }])
  const [card] = file.design.components
  assert.equal(file.design.components.length, 1)
  assert.equal(card.id, local)
  assert.equal(card.name, 'kit/Card')
  assert.deepEqual(card.root.children[0].fill, { type: 'style', ref: 'kit/Brand' })
  const label = card.root.children[1]
  assert.ok(label.type === 'text')
  assert.deepEqual(label.runs[0].color, { type: 'style', ref: 'kit/Brand' })
  assert.equal(label.runs[0].font.asset, packedFont)
  assert.deepEqual(file.assets, kit.assets)
  assert.equal(file.design.kit?.kitId, kit.design.id)
  assert.deepEqual(file.design.kit?.items, [
    { kind: 'component', itemId: 'card1', name: 'Card', local },
    { kind: 'color', itemId: 'c1', name: 'Brand' }
  ])
  assert.deepEqual(kit, before)
  assert.equal(target.design.kit, undefined)
})

test('linking a colliding component part assigns a new id and rewrites connector references', () => {
  const kit = brandKit()
  const target = blank()
  target.design.artboards[0].layers.push(kit.design.components[0].root.children[0])
  const { file } = linkComponent(target, kit, 'Card')
  const [box, label, , connector] = file.design.components[0].root.children
  assert.notEqual(box.id, 'card-border')
  assert.equal(label.id, 'card-label')
  assert.deepEqual(file.design.kit?.items[0].ids, { 'card-border': box.id })
  assert.ok(connector.type === 'connector')
  assert.equal(connector.from.layer, box.id)
  assert.deepEqual(linkComponent(file, kit, 'Card'), { file, local: file.design.components[0].id })
})

test('linking nested kit components remaps overrides and stops at cycles', () => {
  const kit = brandKit()
  const badgePart: Layer = { ...layer, type: 'rect', id: 'badge-face', name: 'Face' }
  const badge = component('badge1', 'Badge', [
    badgePart,
    { ...layer, type: 'instance', id: 'badge-card', name: 'Card', component: 'card1', overrides: {} }
  ])
  kit.design.components.push(badge)
  kit.design.components[0].root.children.push({
    ...layer, type: 'instance', id: 'card-badge', name: 'Badge', component: badge.id,
    overrides: { 'badge-face': { fill: { type: 'style', ref: 'Brand' }, asset: packedImage } }
  })
  const target = blank()
  target.design.artboards[0].layers.push(badgePart)
  const { file, local } = linkComponent(target, kit, 'Card')
  const [card, localBadge] = file.design.components
  assert.equal(file.design.components.length, 2)
  assert.equal(localBadge.name, 'kit/Badge')
  const instance = card.root.children.at(-1)
  const back = localBadge.root.children[1]
  assert.ok(instance?.type === 'instance' && back.type === 'instance')
  assert.equal(instance.component, localBadge.id)
  assert.equal(back.component, local)
  const part = localBadge.root.children[0].id
  assert.notEqual(part, badgePart.id)
  assert.deepEqual(instance.overrides, { [part]: { fill: { type: 'style', ref: 'kit/Brand' }, asset: packedImage } })
})

test('linking a kit color updates its saved copy and keeps one link', () => {
  const kit = brandKit()
  const { file, ref } = linkColor(blank(), kit, 'Brand')
  assert.equal(ref, 'kit/Brand')
  kit.design.styles.colors[0].color = '#ff0000'
  const updated = linkColor(file, kit, 'Brand')
  assert.deepEqual(updated.file.design.styles.colors, [{ name: ref, color: '#ff0000' }])
  assert.deepEqual(updated.file.design.kit?.items, [{ kind: 'color', itemId: 'c1', name: 'Brand' }])
  assert.equal(file.design.styles.colors[0].color, '#1a73e8')
})

test('kit linking reports missing components and colors', () => {
  const kit = brandKit()
  assert.throws(() => linkColor(blank(), kit, 'Missing'), /The brand kit has no color named Missing\./)
  assert.throws(() => linkComponent(blank(), kit, 'Missing'), /The brand kit has no component named Missing\./)
})
