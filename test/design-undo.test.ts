import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

// Always a fresh home, never inherited; set before the modules load.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-du-home-'))
process.env.GAUZZADOCS_HOME = home
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-du-work-'))
after(() => {
  for (const dir of [work, home]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const { MERGE_MS, designWeight, historyShortcut, joinsStep, previewSlot, trimUndo } = await import('../src/renderer/src/design/undo')
const { designThumbnail, designThumbCache } = await import('../src/core/files')
const { designZipBytes } = await import('../src/core/formats/design')
const { newDesign } = await import('../src/shared/design/model')
type Design = import('../src/shared/design/types').Design

const MB = 1024 * 1024

const closedSelect = { tagName: 'SELECT', matches: () => false } as unknown as HTMLElement
const openSelect = { tagName: 'SELECT', matches: (selector: string) => selector === ':open' } as unknown as HTMLElement
const editor = { contains: (target: Node) => target === closedSelect || target === openSelect }
const undoKey = { key: 'z', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, target: closedSelect }

test('undo and redo reach design history from a closed select inside the editor', () => {
  assert.equal(historyShortcut(undoKey, editor), 'undo')
  assert.equal(historyShortcut({ ...undoKey, shiftKey: true }, editor), 'redo')
  assert.equal(historyShortcut({ ...undoKey, key: 'y' }, editor), 'redo')
})

test('design history leaves native editing and other select keystrokes alone', () => {
  for (const target of [openSelect, { tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'DIV', isContentEditable: true }]) {
    assert.equal(historyShortcut({ ...undoKey, target: target as EventTarget }, editor), null)
  }
  assert.equal(historyShortcut(undoKey, { contains: () => false }), null)
  assert.equal(historyShortcut({ ...undoKey, key: 'ArrowDown' }, editor), null)
  assert.equal(historyShortcut({ ...undoKey, altKey: true }, editor), null)
})
const withText = (n: number): Design => {
  const d = newDesign('instagram')
  ;(d.artboards[0].layers as unknown[]).push({ type: 'text', id: 't', name: 't', runs: [{ text: 'x'.repeat(n) }] })
  return d
}

test('designWeight: 2 bytes a character, and asking twice walks once', () => {
  const w = designWeight(withText(1_000_000))
  assert.ok(w > 2 * MB * 0.95 && w < 3 * MB, String(w))
  let reads = 0
  const d = newDesign('instagram')
  Object.defineProperty(d, 'format', { enumerable: true, get: () => (reads++, 1) })
  designWeight(d)
  const first = reads
  assert.ok(first > 0)
  designWeight(d)
  assert.equal(reads, first)
})

test('trimUndo: the most steps, the budget, and the newest always', () => {
  const small = newDesign('instagram')
  const many = Array.from({ length: 150 }, (_, i) => ({ file: { design: small, assets: {} }, i }))
  const kept = trimUndo(many)
  assert.equal(kept.length, 100)
  assert.equal(kept[0].i, 50)
  const big = withText(50 * MB) // 100 MB
  const heavy = Array.from({ length: 5 }, (_, i) => ({ file: { design: big, assets: {} }, i }))
  assert.deepEqual(trimUndo(heavy).map(s => s.i), [3, 4])
  const huge = [{ file: { design: withText(150 * MB), assets: {} } }]
  assert.equal(trimUndo(huge).length, 1)
})

test('designThumbnail: a stale design shows its cached thumbnail until the file changes', async () => {
  const file = path.join(work, 'stale.gdesign')
  const design = { ...newDesign('instagram'), thumbnailStale: true }
  fs.writeFileSync(file, await designZipBytes({ design, assets: {}, thumbnail: new Uint8Array([1, 2, 3]) }))
  assert.equal(await designThumbnail(file), null)
  const png = new Uint8Array([137, 80, 78, 71, 9])
  const st = fs.statSync(file)
  await designThumbCache(file, png, { size: st.size, mtime: st.mtimeMs })
  assert.equal(await designThumbnail(file), `data:image/png;base64,${Buffer.from(png).toString('base64')}`)
  const t = new Date(Date.now() + 5000)
  fs.utimesSync(file, t, t)
  assert.equal(await designThumbnail(file), null)
})

test('designThumbCache: a thumbnail drawn from what the file was is not kept once the file has changed', async () => {
  const file = path.join(work, 'changed.gdesign')
  const design = { ...newDesign('instagram'), thumbnailStale: true }
  fs.writeFileSync(file, await designZipBytes({ design, assets: {}, thumbnail: new Uint8Array([1, 2, 3]) }))
  const opened = fs.statSync(file)
  // an agent saves through the CLI while the editor draws
  const t = new Date(Date.now() + 5000)
  fs.utimesSync(file, t, t)
  await designThumbCache(file, new Uint8Array([137, 80, 78, 71, 1]), { size: opened.size, mtime: opened.mtimeMs })
  assert.equal(await designThumbnail(file), null)
  // without the size and time it was drawn from, nothing is kept either
  await designThumbCache(file, new Uint8Array([137, 80, 78, 71, 2]))
  assert.equal(await designThumbnail(file), null)
  // drawn from the file as it is now, it's kept, and only the finished png and json are left in the folder
  const now = fs.statSync(file)
  const png = new Uint8Array([137, 80, 78, 71, 3])
  await designThumbCache(file, png, { size: now.size, mtime: now.mtimeMs })
  assert.equal(await designThumbnail(file), `data:image/png;base64,${Buffer.from(png).toString('base64')}`)
  assert.deepEqual(fs.readdirSync(path.join(home, 'thumbs')).filter(f => !/^[0-9a-f]{64}\.(png|json)$/.test(f)), [])
})

test('joinsStep: a change joins the step before only for the same kind of change a moment later', () => {
  const at = 10_000
  const last = { key: 'props:a:fill', at }
  // the same key within the window joins; each joined change starts the window again (commit stores its time)
  assert.equal(joinsStep(last, 'props:a:fill', at + MERGE_MS - 1, true), true)
  // held past the window, it's a new step
  assert.equal(joinsStep(last, 'props:a:fill', at + MERGE_MS, true), false)
  // a new key, or a change that doesn't merge, never joins
  assert.equal(joinsStep(last, 'props:a:stroke', at + 1, true), false)
  assert.equal(joinsStep(last, undefined, at + 1, true), false)
  // an undo between two changes clears the last change (undoNow sets it to null), so they're two steps
  assert.equal(joinsStep(null, 'props:a:fill', at + 1, true), false)
  // nothing to join when there's no step before
  assert.equal(joinsStep(last, 'props:a:fill', at + 1, false), false)
})

test('previewSlot: a preview shown and then released before the editor renders still clears once the set is in', () => {
  const drawn: (string | null)[] = []
  const slot = previewSlot<string>(v => drawn.push(v))
  slot.show('at 20%')
  // what the last render held; the final frame's preview comes after it, then the release, all before a render
  const rendered = slot.current
  slot.show('at 30%')
  const done = slot.sending()
  assert.equal(rendered, 'at 20%')
  done()
  assert.equal(slot.current, null, 'the preview is cleared')
  assert.equal(drawn.at(-1), null, 'and the canvas told so')
  // a newer drag shown while the set was on its way keeps its own preview
  slot.show('a')
  const first = slot.sending()
  slot.show('b')
  first()
  assert.equal(slot.current, 'b')
  // a cancel clears outright
  slot.show(null)
  assert.equal(slot.current, null)
  // a set with no preview (any other field) clears nothing it didn't show
  slot.show('c')
  const plain = previewSlot<string>(() => {})
  plain.sending()()
  assert.equal(slot.current, 'c')
})
