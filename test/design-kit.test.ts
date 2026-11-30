import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import JSZip from 'jszip'
import { designIdOf, findKit, kitOf, setProjectKit } from '../src/core/design/kitStore'
import { loadFile } from '../src/core/files'
import { designZipBytes, readDesignZip } from '../src/core/formats/design'
import { listVersions } from '../src/core/history'
import { runOffline } from '../src/core/ops'
import { addProject, findProject, removeProject, renameProject, touchProject } from '../src/core/projects'
import { fontsFor } from '../src/shared/design/fonts'
import { detachKitItem, KIT_NOT_FOUND, linkColor, linkComponent, kitPanel, refreshKit, type KitSource } from '../src/shared/design/kit'
import { copyStyle, styleToPaste } from '../src/renderer/src/design/styleClipboard'
import { BUILTIN_BRUSHES } from '../src/shared/design/brushes'
import { newDesign } from '../src/shared/design/model'
import { designToSvg } from '../src/shared/design/render'
import type { Component, DesignFile, Layer, Paint } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { isReadOp } from '../src/shared/ops/readOps'
import { describeOps } from '../src/shared/history/describe'
import { kitRefresh } from '../src/renderer/src/design/kitRefresh'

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

test('opening and refreshing linked kit copies updates memory without writing bytes or a version', async t => {
  const { kit, design, from } = await fixture(t)
  design.styles.colors.push({ id: 'brand', name: 'Brand', color: '#123456' })
  const original = { design, assets: {} }
  await fs.writeFile(kit, await designZipBytes(original))
  await setProjectKit(kit, true)
  const target = linkColor({ design: newDesign('logo'), assets: {} }, original, 'Brand').file
  const saved = await designZipBytes(target)
  await fs.writeFile(from, saved)
  const versions = listVersions(from).length
  design.styles.colors[0].color = '#654321'
  await fs.writeFile(kit, await designZipBytes(original))

  const { payload } = await loadFile(from)
  assert.equal(payload.kind, 'design')
  const refreshed = kitRefresh(payload.file, (await kitOf(from))?.file ?? null)
  assert.equal(refreshed.changed, true)
  assert.equal(refreshed.dirty, false)
  assert.equal(refreshed.file.design.styles.colors.find(color => color.name === 'kit/Brand')?.color, '#654321')
  assert.deepEqual(await fs.readFile(from), Buffer.from(saved))
  assert.equal(listVersions(from).length, versions)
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

const style = (ref: string): Paint => ({ type: 'style', ref })

test('refreshing a kit color changes the rendered fill and then leaves the design unchanged', async () => {
  const kit = brandKit()
  const initial = linkColor(blank(), kit, 'Brand').file
  const board = initial.design.artboards[0]
  board.layers.push({ ...layer, type: 'rect', id: 'poster-box', name: 'Box', fill: style('kit/Brand') })
  kit.design.styles.colors[0].color = '#ff0000'
  const refreshed = refreshKit(initial, kit)
  assert.ok(refreshed.changed)
  assert.deepEqual(refreshed.notes, [])
  const fallback = await fs.readFile('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf')
  const fonts = await fontsFor(refreshed.file.design, {}, async () => fallback, fallback)
  const svg = designToSvg(refreshed.file.design, board.id, { fonts, assets: refreshed.file.assets, mode: 'export' })
  assert.match(svg, /fill="#ff0000"/)
  assert.equal(initial.design.styles.colors[0].color, '#1a73e8')
  assert.deepEqual(refreshKit(refreshed.file, kit), { file: refreshed.file, notes: [], changed: false })
})

test('a kit color rename follows references in layers, components, overrides, and style runs', async () => {
  const kit = brandKit()
  const { file, local } = linkComponent(blank(), kit, 'Card')
  const board = file.design.artboards[0]
  board.background = style('kit/Brand')
  board.layers.push(
    { ...layer, type: 'rect', id: 'poster-box', name: 'Box', stroke: style('kit/Brand') },
    { ...layer, type: 'instance', id: 'poster-card', name: 'Card', component: local, overrides: { 'card-border': { fill: style('kit/Brand') } } }
  )
  file.design.styles.text.push({ name: 'Body', run: { font, size: 24, color: style('kit/Brand') } })
  const rename = await applyDesignOp(kit, { op: 'style', rename: { from: 'Brand', to: 'Primary' } })
  assert.ok(rename.file)
  const { file: refreshed, changed } = refreshKit(file, rename.file)
  assert.ok(changed)
  assert.deepEqual(refreshed.design.styles.colors, [{ name: 'kit/Primary', color: '#1a73e8' }])
  const next = style('kit/Primary')
  const updated = refreshed.design.artboards[0]
  assert.deepEqual(updated.background, next)
  assert.deepEqual(updated.layers[0].stroke, next)
  const instance = updated.layers[1]
  assert.ok(instance.type === 'instance')
  assert.deepEqual(instance.overrides['card-border'].fill, next)
  assert.deepEqual(refreshed.design.styles.text[0].run.color, next)
  assert.deepEqual(refreshed.design.components[0].root.children[0].fill, next)
})

test('refreshing two kit colors that exchange names preserves the identity of their references', () => {
  const kit = brandKit()
  kit.design.styles.colors.push({ id: 'c2', name: 'Accent', color: '#ff00ff' })
  const initial = linkColor(linkColor(blank(), kit, 'Brand').file, kit, 'Accent').file
  initial.design.artboards[0].layers.push({ ...layer, type: 'rect', id: 'poster-box', name: 'Box', fill: style('kit/Brand'), stroke: style('kit/Accent') })
  kit.design.styles.colors[0].name = 'Accent'
  kit.design.styles.colors[1].name = 'Brand'
  const { file } = refreshKit(initial, kit)
  const [box] = file.design.artboards[0].layers
  assert.deepEqual(box.fill, style('kit/Accent'))
  assert.deepEqual(box.stroke, style('kit/Brand'))
  assert.deepEqual(file.design.styles.colors, [{ name: 'kit/Accent', color: '#1a73e8' }, { name: 'kit/Brand', color: '#ff00ff' }])
})

test('refreshing unavailable links keeps saved copies and explains the missing kit or item', () => {
  const kit = brandKit()
  const { file } = linkColor(blank(), kit, 'Brand')
  for (const unavailable of [null, brandKit()]) {
    assert.deepEqual(refreshKit(file, unavailable), { file, changed: false, notes: [KIT_NOT_FOUND] })
  }
  kit.design.styles.colors = []
  assert.deepEqual(refreshKit(file, kit), { file, changed: false, notes: ["Brand isn't in the brand kit any more: using its saved copy."] })
})

test('a linked component keeps using its saved copy of a kit color that was removed', () => {
  const kit = brandKit()
  const { file } = linkComponent(blank(), kit, 'Card')
  kit.design.styles.colors = []
  const refreshed = refreshKit(file, kit)
  assert.deepEqual(refreshed, { file, changed: false, notes: ["Brand isn't in the brand kit any more: using its saved copy."] })
})

test('refreshing a kit component preserves its local identity and existing overrides while linking new dependencies', () => {
  const kit = brandKit()
  const target = blank()
  target.design.artboards[0].layers.push(
    { ...layer, type: 'rect', id: 'card-border', name: 'Collision' },
    { ...layer, type: 'rect', id: 'badge-new', name: 'Future collision' }
  )
  const { file, local } = linkComponent(target, kit, 'Card')
  const oldPart = file.design.components[0].root.children[0].id
  file.design.artboards[0].layers.push({
    ...layer, type: 'instance', id: 'poster-card', name: 'Card', component: local, overrides: { [oldPart]: { fill: style('kit/Brand') } }
  })
  const original = kit.design.components[0]
  original.name = 'Updated Card'
  original.root.children[0].width = 250
  kit.design.components.push(component('badge1', 'Badge', [{ ...layer, type: 'rect', id: 'badge-new', name: 'Badge' }]))
  original.root.children.push({
    ...layer, type: 'instance', id: 'card-badge', name: 'Badge', component: 'badge1', overrides: { 'badge-new': { visible: false } }
  })
  const refreshed = refreshKit(file, kit)
  assert.ok(refreshed.changed)
  const [card, badge] = refreshed.file.design.components
  assert.equal(card.id, local)
  assert.equal(card.name, 'kit/Updated Card')
  assert.equal(card.root.children[0].id, oldPart)
  assert.equal(card.root.children[0].width, 250)
  const [outer, nested] = [refreshed.file.design.artboards[0].layers.at(-1), card.root.children.at(-1)]
  assert.ok(outer?.type === 'instance' && nested?.type === 'instance')
  assert.deepEqual(outer.overrides, { [oldPart]: { fill: style('kit/Brand') } })
  assert.equal(nested.component, badge.id)
  assert.notEqual(badge.root.children[0].id, 'badge-new')
  assert.deepEqual(nested.overrides, { [badge.root.children[0].id]: { visible: false } })
  assert.equal(refreshKit(refreshed.file, kit).changed, false)
})

test('detaching a kit color picks an available ordinary name and rewrites its references', () => {
  const kit = brandKit()
  const target = blank()
  target.design.styles.colors.push({ id: 'own-id', name: 'Brand', color: '#ffffff' })
  const { file } = linkColor(target, kit, 'Brand')
  file.design.artboards[0].background = style('kit/Brand')
  const detached = detachKitItem(file, 'Brand')
  assert.deepEqual(detached.design.styles.colors, [
    { id: 'own-id', name: 'Brand', color: '#ffffff' },
    { name: 'Brand 2', color: '#1a73e8' }
  ])
  assert.deepEqual(detached.design.artboards[0].background, style('Brand 2'))
  assert.equal(detached.design.kit, undefined)
  assert.deepEqual(file.design.artboards[0].background, style('kit/Brand'))
})

test('detaching a kit component preserves the instance target and leaves the other links', () => {
  const { file, local } = linkComponent(blank(), brandKit(), 'Card')
  file.design.components.push(component('own-card', 'Card', []))
  file.design.artboards[0].layers.push({
    ...layer, type: 'instance', id: 'poster-card', name: 'Card', component: local, overrides: {}
  })
  const detached = detachKitItem(file, 'kit/Card')
  assert.equal(detached.design.components[0].name, 'Card 2')
  assert.equal(detached.design.components[0].id, local)
  assert.deepEqual(detached.design.artboards[0].layers, file.design.artboards[0].layers)
  assert.deepEqual(detached.design.kit?.items, [{ kind: 'color', itemId: 'c1', name: 'Brand' }])
})

test('paint style resolution prefers own colors and links kit colors on demand', async () => {
  const kit = brandKit()
  const target = blank()
  target.design.artboards[0].layers.push({ ...layer, type: 'rect', id: 'poster-box', name: 'Box' })
  const paint = (ref: string) => ({ op: 'set', layer: 'poster-box', props: { fill: `style:${ref}` } })
  const linked = await applyDesignOp(target, paint('Brand'), { kit })
  assert.ok(linked.file)
  assert.deepEqual(linked.file.design.artboards[0].layers[0].fill, style('kit/Brand'))
  assert.equal(linked.file.design.kit?.items[0].itemId, 'c1')

  target.design.styles.colors.push({ name: 'Brand', color: '#886633' })
  const own = await applyDesignOp(target, paint('Brand'), { kit })
  assert.ok(own.file)
  assert.deepEqual(own.file.design.artboards[0].layers[0].fill, style('Brand'))
  assert.equal(own.file.design.kit, undefined)
  const explicit = await applyDesignOp(target, paint('kit/Brand'), { kit })
  assert.deepEqual(explicit.file?.design.artboards[0].layers[0].fill, style('kit/Brand'))
  assert.equal(explicit.file?.design.kit?.items[0].itemId, 'c1')
  assert.deepEqual((await applyDesignOp(linked.file, paint('kit/Brand'), { kit: null })).file?.design.kit, linked.file.design.kit)
})

test('kit ops link, place, list and detach with ordinary ops protecting saved copies', async () => {
  const kit = brandKit()
  const target = blank()
  target.design.components.push(component('own-card', 'Card', []))
  const services = { kit }
  const link = { op: 'kit', action: 'link', kind: 'color', name: 'Brand' }
  const { file, result } = await applyDesignOp(target, link, services)
  assert.ok(file)
  assert.deepEqual(result, { ref: 'kit/Brand' })
  await assert.rejects(applyDesignOp(file, { op: 'style', remove: 'kit/Brand' }, services),
    /kit\/Brand comes from the brand kit. Detach it to change it here/)
  const place = await applyDesignOp(file, { op: 'kit', action: 'place', component: 'Card', x: 45, y: 60 }, services)
  assert.ok(place.file)
  const local = place.file.design.components.find(c => c.name === 'kit/Card')
  assert.ok(local)
  const instance = place.file.design.artboards[0].layers[0]
  assert.ok(instance.type === 'instance')
  assert.equal(instance.component, local.id)
  assert.deepEqual(place.result, { id: instance.id })
  assert.deepEqual([instance.x, instance.y], [45, 60])
  await assert.rejects(applyDesignOp(place.file, { op: 'component', action: 'rename', component: local.id, name: 'New' }, services),
    /kit\/Card comes from the brand kit. Detach it to change it here/)
  const read = await applyDesignOp(place.file, { op: 'read', format: 'text' }, { kit: null })
  const report = read.result as { content: string; notes?: string[] }
  assert.match(report.content, /kit\/Brand.*\(brand kit\)/)
  assert.match(report.content, /kit\/Card.*\(brand kit\)/)
  assert.match(report.content, /own-card.*\(this design\)/)
  assert.deepEqual(report.notes, [KIT_NOT_FOUND])
  const listing = { op: 'kit', action: 'list' }
  assert.equal(isReadOp(listing), true)
  const listed = await applyDesignOp(place.file, listing, services)
  assert.match(JSON.stringify(listed.result), /Brand.*Card/)
  assert.equal(listed.file, undefined)
  const detach = { op: 'kit', action: 'detach', name: 'Brand' }
  assert.deepEqual((await applyDesignOp(place.file, detach, services)).result, { name: 'Brand' })
  assert.equal(describeOps([link, detach], 'design'), 'Linked brand kit items and detached a brand kit item')
})

test('ordinary instance creation keeps own components ahead of implicit kit resolution', async () => {
  const kit = brandKit()
  const target = blank()
  target.design.components.push(component('own-card', 'Card', []))
  const add = (ref: string) => ({ op: 'add', type: 'instance', props: { component: ref } })
  const own = await applyDesignOp(target, add('Card'), { kit })
  const explicit = await applyDesignOp(target, add('kit/Card'), { kit })
  const implicit = await applyDesignOp(blank(), add('Card'), { kit })
  assert.equal(own.file?.design.kit, undefined)
  assert.equal(explicit.file?.design.components[1].name, 'kit/Card')
  assert.equal(implicit.file?.design.components[0].name, 'kit/Card')
})

test('offline reads refresh kit copies in memory and the next editing op saves the refresh', async t => {
  const { kit: kitPath, design, from } = await fixture(t)
  design.styles.colors.push({ id: 'brand-id', name: 'Brand', color: '#1a73e8' })
  const kit = { design, assets: {} }
  await fs.writeFile(kitPath, await designZipBytes(kit))
  await setProjectKit(kitPath, true)
  const target = linkColor(blank(), kit, 'Brand').file
  await fs.writeFile(from, await designZipBytes(target))
  const before = await fs.readFile(from)
  design.styles.colors[0].color = '#ff0000'
  await fs.writeFile(kitPath, await designZipBytes(kit))
  const read = await runOffline(from, { op: 'read', format: 'text' }) as { content: string }
  assert.match(read.content, /kit\/Brand +#ff0000/)
  assert.deepEqual(await fs.readFile(from), before)
  await runOffline(from, { op: 'add', type: 'rect', props: { name: 'Box', fill: 'style:Brand' } })
  const saved = (await readDesignZip(await fs.readFile(from))).design
  assert.equal(saved.styles.colors[0].color, '#ff0000')
  assert.deepEqual(saved.artboards[0].layers[0].fill, style('kit/Brand'))
})

test('component placement copies brush definitions in nested dependencies and refresh reuses them', async () => {
  const kit = brandKit()
  const marker = BUILTIN_BRUSHES.find(b => b.id === 'marker')!
  kit.design.brushes = [{ ...marker, name: 'Brand pen', id: 'pen' }, marker]
  kit.design.components.push(component('lines', 'Lines', ['pen', 'marker'].map(id => ({
    ...layer, id, name: id, type: 'path', d: 'M0 0L10 10', brush: id
  }))))
  kit.design.components[0].root.children = [{ ...layer, type: 'instance', id: 'inner', name: 'Inner', component: 'lines', overrides: {} }]
  const target = blank()
  target.design.brushes = [{ ...marker, id: 'pen', name: 'My pen' }]
  const { file } = await applyDesignOp(target, { op: 'kit', action: 'place', component: 'Card' }, { kit })
  assert.ok(file)
  const paths = file.design.components.find(c => c.name === 'kit/Lines')!.root.children
  assert.deepEqual(paths.map(p => p.type === 'path' && file.design.brushes?.find(b => b.id === p.brush)?.name), ['Brand pen', 'Marker'])
  assert.equal(file.design.brushes?.[0].name, 'My pen')
  const refreshed = refreshKit(file, kit)
  assert.deepEqual(refreshed.file, file)
  assert.equal(refreshed.changed, false)
  kit.design.brushes[0].name = 'New brand pen'
  const next = refreshKit(file, kit).file.design
  const path = next.components.find(c => c.name === 'kit/Lines')!.root.children[0]
  assert.equal(path.type === 'path' && next.brushes?.find(b => b.id === path.brush)?.name, 'New brand pen')
})

test('reused kit color names preserve distinct uses and can be detached individually', async () => {
  const kit = brandKit()
  kit.design.styles.colors = [{ id: 'Old', name: 'Old', color: '#ff0000' }, { id: 'blue', name: 'Blue', color: '#0000ff' }]
  let file = linkColor(blank(), kit, 'Old').file
  file = linkColor(file, kit, 'Blue').file
  file.design.artboards[0].layers.push({ ...layer, type: 'rect', id: 'box', name: 'Box', fill: style('kit/Old'), stroke: style('kit/Blue') })
  kit.design.styles.colors = [{ id: 'blue', name: 'Old', color: '#0000ff' }]
  file = refreshKit(file, kit).file
  const box = file.design.artboards[0].layers[0]
  assert.ok(box.fill?.type === 'style' && box.stroke?.type === 'style')
  assert.notEqual(box.fill.ref, box.stroke.ref)
  const redRef = box.fill.ref
  assert.equal(file.design.styles.colors.find(c => c.name === redRef)?.color, '#ff0000')
  assert.equal(linkColor(file, kit, 'Old').ref, box.stroke.ref)
  assert.equal(refreshKit(file, kit).changed, false)
  const roundTrip = await readDesignZip(await designZipBytes(file))
  assert.deepEqual(roundTrip.design.kit, file.design.kit)
  const implicit = await applyDesignOp(file, { op: 'set', layer: 'box', props: { fill: 'style:Old' } }, { kit })
  assert.deepEqual(implicit.file?.design.artboards[0].layers[0].fill, box.stroke)
  const detached = detachKitItem(file, box.fill.ref)
  assert.equal(detached.design.kit?.items[0].itemId, 'blue')
})

test('legacy kit-prefixed names remain editable and explicit kit links preserve local copies', async () => {
  const kit = brandKit()
  const target = blank()
  target.design.styles.colors = [{ name: 'kit/Brand', color: '#eeeeee' }]
  target.design.components = [component('local', 'kit/Card', [])]
  assert.ok((await applyDesignOp(target, { op: 'style', color: 'kit/Brand=#ffffff' })).file)
  assert.ok((await applyDesignOp(target, { op: 'component', action: 'rename', component: 'local', name: 'Other' })).file)
  const panel = kitPanel(target.design, kit)
  const paint = await applyDesignOp(target, { op: 'add', type: 'rect', props: { fill: 'style:' + panel.colors[0].ref } }, { kit })
  assert.deepEqual(paint.file?.design.artboards[0].layers[0].fill, style(panel.colors[0].ref!))
  const inserted = await applyDesignOp(target, { op: 'add', type: 'instance', props: { component: panel.components[0].ref } }, { kit })
  assert.equal(inserted.file?.design.components[1].name, panel.components[0].ref)
  const { file, ref } = linkColor(target, kit, 'Brand')
  assert.notEqual(ref, 'kit/Brand')
  assert.equal(file.design.styles.colors[0].color, '#eeeeee')
  const placed = await applyDesignOp(file, { op: 'kit', action: 'place', component: 'Card' }, { kit })
  assert.ok(placed.file)
  assert.equal(new Set(placed.file.design.components.map(c => c.name)).size, 2)
  const instance = placed.file.design.artboards[0].layers[0]
  assert.ok(instance.type === 'instance' && instance.component !== 'local')
})

test('style clipboard resolves kit paint unless the target has the same linked identity', () => {
  const kit = brandKit()
  const { file, ref } = linkColor(blank(), kit, 'Brand')
  copyStyle(file.design, { ...layer, type: 'rect', id: 'box', name: 'Box', fill: style(ref) })
  assert.equal(styleToPaste(blank().design)?.fill, '#1a73e8')
  const other = brandKit()
  other.design.styles.colors[0].color = '#123456'
  assert.equal(styleToPaste(linkColor(blank(), other, 'Brand').file.design)?.fill, '#1a73e8')
  assert.equal(styleToPaste(file.design)?.fill, 'style:kit/Brand')
})

test('kit limit applies atomically to direct links, dependencies, refresh and save', async () => {
  const kit = brandKit()
  const file = blank()
  file.design.kit = { kitId: kit.design.id, items: Array.from({ length: 10000 }, (_, i) => ({ kind: 'color', name: 'Missing ' + i, itemId: String(i) })) }
  assert.throws(() => linkColor(file, kit, 'Brand'), /10,000/)
  file.design.kit.items.pop()
  assert.throws(() => linkComponent(file, kit, 'Card'), /10,000/)
  kit.design.components[0].root.children = []
  const linked = linkComponent(file, kit, 'Card').file
  kit.design.components[0].root.children = brandKit().design.components[0].root.children
  assert.throws(() => refreshKit(linked, kit), /10,000/)
  assert.equal(linked.design.components[0].root.children.length, 0)
  linked.design.kit!.items.push({ kind: 'color', name: 'Extra', itemId: 'extra' })
  await assert.rejects(designZipBytes(linked), /10,000/)
})

test('artboard alignment translates a nested selection in board coordinates', async () => {
  const file = blank()
  const group = component('g', 'Group', [10, 40].map((x, i) => ({
    ...layer, type: 'rect', id: 'r' + i, name: 'R' + i, x, y: 20, width: 10, height: 10
  }))).root
  Object.assign(group, { rotation: 90, width: 100, height: 100 })
  file.design.artboards[0].layers = [group]
  const result = await applyDesignOp(file, { op: 'align', to: 'artboard', edge: 'left', together: true, layers: ['r0', 'r1'] })
  const moved = result.file?.design.artboards[0].layers[0]
  assert.ok(moved?.type === 'group')
  for (const [i, rect] of moved.children.entries()) {
    assert.ok(Math.abs(rect.x - group.children[i].x) < 1e-8)
    assert.ok(Math.abs(rect.y - 90) < 1e-8)
  }
})
