import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { exportVideoDesign } from '../src/core/design/export'
import { setProjectKit } from '../src/core/design/kitStore'
import { loadFile } from '../src/core/files'
import { designZipBytes, readDesignZip } from '../src/core/formats/design'
import { runOffline } from '../src/core/ops'
import { addProject, removeProject } from '../src/core/projects'
import { linkComponent } from '../src/shared/design/kit'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'

const limit = /at most 10,000 brand kit links/
const savedCopies = /using saved copies/

async function fixture(t: TestContext) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-kit-recovery-'))
  addProject(folder, 'Workshop')
  t.after(async () => {
    removeProject(folder)
    await fs.rm(folder, { recursive: true, force: true })
  })
  const kitPath = path.join(folder, 'Kit.gdesign')
  const targetPath = path.join(folder, 'Poster.gdesign')
  const kit: DesignFile = { design: newDesign('96x64'), assets: {} }
  const rect: Layer = {
    type: 'rect', id: 'face', name: 'Face', visible: true, locked: false, opacity: 1, blend: 'normal',
    x: 0, y: 0, width: 96, height: 64, rotation: 0, scaleX: 1, scaleY: 1,
    fill: { type: 'color', color: '#123456' }
  }
  kit.design.components.push({ id: 'card', name: 'Card', root: { ...rect, id: 'root', type: 'group', children: [rect] } })
  await fs.writeFile(kitPath, await designZipBytes(kit))
  await setProjectKit(kitPath, true)

  const { file, local } = linkComponent({ design: newDesign('96x64'), assets: {} }, kit, 'Card')
  file.design.artboards[0].animation = { duration: 1, fps: 24, loop: false }
  file.design.artboards[0].layers.push({
    ...rect, type: 'instance', id: 'poster-card', name: 'Poster card', component: local, overrides: {}
  })
  for (let i = 0; i < 9999; i++) {
    const name = 'Saved color ' + i
    file.design.kit!.items.push({ kind: 'color', itemId: 'color-' + i, name })
    file.design.styles.colors.push({ name: 'kit/' + name, color: '#abcdef' })
  }
  await fs.writeFile(targetPath, await designZipBytes(file))
  const original = await fs.readFile(targetPath)
  const { notes } = await readDesignZip(original)
  assert.deepEqual(notes ?? [], [])

  kit.design.styles.colors.push({ id: 'brand', name: 'Brand', color: '#987654' })
  rect.fill = { type: 'style', ref: 'Brand' }
  await fs.writeFile(kitPath, await designZipBytes(kit))
  return { targetPath, original, local }
}

test('offline read reports the skipped refresh and detach can keep the saved component', async t => {
  const { targetPath, original, local } = await fixture(t)
  const read = await runOffline(targetPath, { op: 'read', format: 'text' }) as { content: string; notes: string[] }
  assert.match(read.content, /kit\/Card +\(brand kit\)/)
  assert.match(read.notes.join('\n'), limit)
  assert.match(read.notes.join('\n'), savedCopies)
  assert.deepEqual(await fs.readFile(targetPath), original)

  await assert.rejects(runOffline(targetPath, { op: 'kit', action: 'link', kind: 'color', name: 'Brand' }), limit)
  assert.deepEqual(await fs.readFile(targetPath), original)

  assert.deepEqual(await runOffline(targetPath, { op: 'kit', action: 'detach', kind: 'component', name: 'Card' }), { name: 'Card' })
  const { design } = await readDesignZip(await fs.readFile(targetPath))
  assert.equal(design.kit?.items.length, 9999)
  assert.equal(design.components[0].id, local)
  assert.equal(design.components[0].name, 'Card')
  assert.deepEqual(design.components[0].root.children[0].fill, { type: 'color', color: '#123456' })
})

test('a closed render snapshot retains the saved component and reports it during video export', async t => {
  const { targetPath, original } = await fixture(t)
  const { payload } = await loadFile(targetPath, { refreshLinks: true })
  assert.equal(payload.kind, 'design')
  assert.equal(payload.file.design.kit?.items.length, 10000)
  assert.match(payload.notes?.join('\n') ?? '', limit)
  assert.match(payload.notes?.join('\n') ?? '', savedCopies)
  const result = await exportVideoDesign(targetPath, { format: 'gif' }, {
    snapshot: async () => ({ ...payload.file, notes: payload.notes }),
    video: async snapshot => {
      assert.deepEqual(snapshot.design.components[0].root.children[0].fill, { type: 'color', color: '#123456' })
      return { bytes: Uint8Array.of(1), notes: [] }
    }
  })
  assert.match(result.downgrades.join('\n'), limit)
  assert.match(result.downgrades.join('\n'), savedCopies)
  assert.deepEqual(await fs.readFile(targetPath), original)
})
