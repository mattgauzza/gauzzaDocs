import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import JSZip from 'jszip'
import { designIdOf, findKit, kitOf, setProjectKit } from '../src/core/design/kitStore'
import { designZipBytes } from '../src/core/formats/design'
import { addProject, findProject, removeProject, renameProject, touchProject } from '../src/core/projects'
import { newDesign } from '../src/shared/design/model'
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
