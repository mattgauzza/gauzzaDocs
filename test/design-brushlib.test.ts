import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import { BUILTIN_BRUSHES } from '../src/shared/design/brushes'
import type { BrushDef } from '../src/shared/design/types'

const home = process.env.GAUZZADOCS_HOME
assert.ok(home, 'Run this test with the isolated test runner.')
const dir = path.join(home, 'brushes')
const library = () => import('../src/core/design/brushLibrary')
afterEach(async () => {
  const entries = await fs.promises.readdir(dir).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const name of entries) await fs.promises.unlink(path.join(dir, name))
  if (entries.length) await fs.promises.rmdir(dir)
})

const brush: BrushDef = {
  id: 'workshop_ink-1', name: 'Workshop ink', kind: 'calligraphic', nib: { angle: 30, roundness: 0.2 }
}

test('the library starts empty and saves one format 1 file per brush', async () => {
  const { listLibraryBrushes, saveLibraryBrush } = await library()
  assert.deepEqual(await listLibraryBrushes(), [])
  await saveLibraryBrush(brush)
  assert.deepEqual(await listLibraryBrushes(), [brush])
  const file = await fs.promises.readFile(path.join(dir, brush.id + '.gbrush'), 'utf8')
  assert.deepEqual(JSON.parse(file), { format: 1, brushes: [brush] })
})

test('listing skips corrupt files and ignores other extensions', async () => {
  const { listLibraryBrushes, saveLibraryBrush } = await library()
  await saveLibraryBrush(brush)
  await fs.promises.writeFile(path.join(dir, 'corrupt.gbrush'), '{')
  await fs.promises.writeFile(path.join(dir, 'readme.txt'), JSON.stringify({ format: 1, brushes: [{ ...brush, id: 'ignored' }] }))
  assert.deepEqual(await listLibraryBrushes(), [brush])
})

test('removing a brush deletes its file and is safe to repeat', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  await saveLibraryBrush(brush)
  await removeLibraryBrush(brush.id)
  await assert.rejects(fs.promises.stat(path.join(dir, brush.id + '.gbrush')), { code: 'ENOENT' })
  assert.deepEqual(await listLibraryBrushes(), [])
  await removeLibraryBrush(brush.id)
})

test('save and remove validate brush ids', async () => {
  const { saveLibraryBrush, removeLibraryBrush } = await library()
  for (const id of ['two words', 'ends-with-newline\n', '', 'a'.repeat(65)]) {
    await assert.rejects(saveLibraryBrush({ ...brush, id }), /id/)
    await assert.rejects(removeLibraryBrush(id), /id/)
  }
  await assert.rejects(saveLibraryBrush({ ...brush, nib: { angle: 30, roundness: 2 } }), /roundness/)
})

test('a 2 MB file is refused before reading', async t => {
  const { importBrushFile } = await library()
  const input = path.join(home, 'too-large.gbrush')
  await fs.promises.writeFile(input, Buffer.alloc(2 * 1024 * 1024))
  const probe = await fs.promises.open(input, 'r')
  const fileHandle = Object.getPrototypeOf(probe)
  await probe.close()
  const unexpectedRead = () => { throw new Error('Oversized brush contents were read') }
  t.mock.method(fileHandle, 'read', unexpectedRead)
  t.mock.method(fileHandle, 'readFile', unexpectedRead)
  t.mock.method(fs, 'readFileSync', unexpectedRead)
  t.mock.method(fs.promises, 'readFile', unexpectedRead)
  await assert.rejects(importBrushFile(input, {}), /at most 1 MB/)
})

test('import saves every valid brush and returns parser notes', async () => {
  const { importBrushFile, listLibraryBrushes } = await library()
  const other = { ...brush, id: 'other', name: 'Another brush' }
  const input = path.join(home, 'brushes.gbrush')
  const contents = JSON.stringify({ format: 1, brushes: [other, null, brush] })
  await fs.promises.writeFile(input, contents.padEnd(1024 * 1024))
  const result = await importBrushFile(input, {})
  assert.deepEqual(result.brushes, [other, brush])
  assert.match(result.notes[0], /Brush 2 was skipped/)
  assert.match(result.notes[0], /^Brush .* was skipped[.]/) // brushPacks.ts tells skipped brushes from a broken file by this wording
  assert.deepEqual(await listLibraryBrushes(), [other, brush])
})

test('SVG import passes through the pattern option', async () => {
  const { importBrushFile, listLibraryBrushes } = await library()
  const input = path.join(home, 'stamps.svg')
  await fs.promises.writeFile(input, '<svg viewBox="0 0 10 4"><rect width="10" height="4"/></svg>')
  const result = await importBrushFile(input, { pattern: true })
  assert.equal(result.brushes[0]?.kind, 'pattern')
  assert.deepEqual((await listLibraryBrushes()).find(b => b.id === 'stamps'), result.brushes[0])
})

test('the same SVG can be imported concurrently as art and pattern and reimported without duplicates', async () => {
  const { importBrushFile, listLibraryBrushes } = await library()
  const input = path.join(home, 'leaf.svg')
  await fs.promises.writeFile(input, '<svg viewBox="0 0 10 4"><rect width="10" height="4"/></svg>')
  const [art, pattern] = await Promise.all([importBrushFile(input), importBrushFile(input, { pattern: true })])
  assert.equal(art.brushes[0]?.kind, 'art')
  assert.equal(pattern.brushes[0]?.kind, 'pattern')
  assert.notEqual(art.brushes[0].id, pattern.brushes[0].id)
  assert.notEqual(art.brushes[0].name, pattern.brushes[0].name)
  assert.deepEqual((await importBrushFile(input)).brushes, art.brushes)
  assert.deepEqual((await importBrushFile(input, { pattern: true })).brushes, pattern.brushes)
  assert.deepEqual(new Set(await listLibraryBrushes()), new Set([art.brushes[0], pattern.brushes[0]]))
})

test('a stock filename imports under an available ID and explicit replacement stays available', async () => {
  const { importBrushFile, listLibraryBrushes } = await library()
  const input = path.join(home, 'taper.svg')
  await fs.promises.writeFile(input, '<svg viewBox="0 0 10 4"><rect width="10" height="4"/></svg>')
  const { brushes: [imported] } = await importBrushFile(input)
  assert.notEqual(imported.id, 'taper')
  assert.equal(imported.kind, 'art')
  const replacement = { ...brush, id: imported.id, name: 'Updated brush' }
  const gbrush = path.join(home, 'replacement.gbrush')
  await fs.promises.writeFile(gbrush, JSON.stringify({ format: 1, brushes: [replacement] }))
  assert.deepEqual((await importBrushFile(gbrush, { replace: true })).brushes, [replacement])
  assert.deepEqual(await listLibraryBrushes(), [replacement])
})

test('importing an exact stock definition preserves a different app brush with its ID', async () => {
  const { importBrushFile, listLibraryBrushes, saveLibraryBrush } = await library()
  const stock = BUILTIN_BRUSHES[0]
  const legacy = { ...brush, id: stock.id, name: 'Legacy ink' }
  await saveLibraryBrush(legacy)
  const input = path.join(home, 'stock.gbrush')
  await fs.promises.writeFile(input, JSON.stringify({ format: 1, brushes: [stock] }))
  const { brushes: [imported] } = await importBrushFile(input)
  assert.notEqual(imported.id, stock.id)
  assert.deepEqual({ ...imported, id: stock.id }, stock)
  assert.deepEqual(new Set(await listLibraryBrushes()), new Set([legacy, imported]))
})

test('concurrent saves leave a whole replacement and no temporary files', async () => {
  const { saveLibraryBrush, listLibraryBrushes } = await library()
  const draft: BrushDef = { ...brush, id: 'concurrent' }
  const replacement = { ...draft, name: 'New name' }
  const saves = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => saveLibraryBrush(i % 2 ? draft : replacement)))
  for (const save of saves) if (save.status === 'rejected') throw save.reason
  const files = await fs.promises.readdir(dir)
  assert.deepEqual(files, [draft.id + '.gbrush'])
  const stored = (await listLibraryBrushes()).find(b => b.id === draft.id)
  assert.ok(stored?.name === draft.name || stored?.name === replacement.name)
})

test('a transient Windows sharing violation does not prevent removal', async t => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  await saveLibraryBrush(brush)
  const file = path.join(dir, brush.id + '.gbrush')
  const unlink = fs.promises.unlink
  let busy = true
  t.mock.method(fs.promises, 'unlink', async (target: fs.PathLike) => {
    if (target === file && busy) {
      busy = false
      throw Object.assign(new Error('Sharing violation'), { code: 'EPERM' })
    }
    await unlink(target)
  })
  await removeLibraryBrush(brush.id)
  assert.deepEqual(await listLibraryBrushes(), [])
})

test('case variants have distinct portable files and can be removed independently', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  const lower = { ...brush, id: 'ink' }
  const upper = { ...brush, id: 'Ink', name: 'Uppercase ink' }
  await Promise.all([saveLibraryBrush(lower), saveLibraryBrush(upper)])
  const names = await fs.promises.readdir(dir)
  assert.ok(names.includes('ink.gbrush'))
  assert.equal(new Set(names.map(name => name.toLowerCase())).size, 2)
  assert.deepEqual(new Set(await listLibraryBrushes()), new Set([lower, upper]))
  await removeLibraryBrush(upper.id)
  assert.deepEqual(await listLibraryBrushes(), [lower])
})

test('Windows device basenames remain valid portable brush IDs', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  const devices = ['CON', 'nul', 'com1', 'LPT9'].map(id => ({ ...brush, id }))
  await Promise.all(devices.map(saveLibraryBrush))
  assert.deepEqual(new Set(await listLibraryBrushes()), new Set(devices))
  assert.ok((await fs.promises.readdir(dir)).every(name => !/^(con|nul|com1|lpt9)\./i.test(name)))
  await removeLibraryBrush('CON')
  assert.deepEqual(new Set(await listLibraryBrushes()), new Set(devices.slice(1)))
})

test('saving a lowercase ID preserves a differently cased legacy brush', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  await fs.promises.mkdir(dir, { recursive: true })
  const legacy = { ...brush, id: 'Legacy-Ink' }
  // Some Windows file operations preserve a destination's previous casing.
  const raw = path.join(dir, 'legacy-ink.gbrush')
  await fs.promises.writeFile(raw, JSON.stringify({ format: 1, brushes: [legacy] }))
  const lower = { ...legacy, id: 'legacy-ink', name: 'Lowercase ink' }
  await saveLibraryBrush(lower)
  assert.deepEqual(new Set(await listLibraryBrushes()), new Set([legacy, lower]))
  await removeLibraryBrush(lower.id)
  assert.deepEqual(await listLibraryBrushes(), [legacy])
  const updated = { ...legacy, name: 'Updated legacy brush' }
  await saveLibraryBrush(updated)
  assert.deepEqual(await listLibraryBrushes(), [updated])
  await removeLibraryBrush(legacy.id)
  assert.deepEqual(await listLibraryBrushes(), [])
})

test('import reports what saved when an individual brush cannot be written', async t => {
  const { importBrushFile, listLibraryBrushes } = await library()
  const first = { ...brush, id: 'first' }
  const missed = { ...brush, id: 'missed' }
  const last = { ...brush, id: 'last' }
  const input = path.join(home, 'partially-saveable.gbrush')
  await fs.promises.writeFile(input, JSON.stringify({ format: 1, brushes: [first, missed, last] }))
  const rename = fs.promises.rename
  t.mock.method(fs.promises, 'rename', async (from: fs.PathLike, to: fs.PathLike) => {
    if (to === path.join(dir, 'missed.gbrush')) throw new Error('No space left on device')
    await rename(from, to)
  })
  const result = await importBrushFile(input)
  assert.deepEqual(result.brushes, [first, last])
  assert.ok(result.notes.some(note => note.includes('"missed"') && note.includes('No space left on device')))
  assert.deepEqual(await listLibraryBrushes(), [first, last])
})

test('an oversized raw file does not prevent saving or removing an independent brush', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  await fs.promises.mkdir(dir, { recursive: true })
  const raw = path.join(dir, brush.id + '.gbrush')
  const oversized = Buffer.alloc(1024 * 1024 + 1, 32)
  await fs.promises.writeFile(raw, oversized)
  assert.deepEqual(await listLibraryBrushes(), [])
  await saveLibraryBrush(brush)
  assert.deepEqual(await listLibraryBrushes(), [brush])
  await removeLibraryBrush(brush.id)
  assert.deepEqual(await listLibraryBrushes(), [])
  assert.deepEqual(await fs.promises.readFile(raw), oversized)
})

test('a temporarily unreadable legacy file does not block removing the encoded brush', async t => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  const mixed = { ...brush, id: 'Imported-Ink' }
  await saveLibraryBrush(mixed)
  const raw = path.join(dir, mixed.id + '.gbrush')
  const legacy = JSON.stringify({ format: 1, brushes: [mixed] })
  await fs.promises.writeFile(raw, legacy)
  const open = fs.promises.open
  t.mock.method(fs.promises, 'open', async (file: fs.PathLike, flags?: string | number, mode?: fs.Mode) => {
    if (file === raw) throw Object.assign(new Error('Could not read the brush'), { code: 'EACCES' })
    return open(file, flags, mode)
  })
  await removeLibraryBrush(mixed.id)
  assert.deepEqual(await listLibraryBrushes(), [])
  assert.equal(await fs.promises.readFile(raw, 'utf8'), legacy)
})

test('the library lists only single-brush files whose names identify their definitions', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  await saveLibraryBrush(brush)
  const mixed = { ...brush, id: 'mixed' }
  const wrong = { ...brush, id: 'wrong' }
  const invalid = { ...brush, id: 'invalid' }
  const files = [
    ['mixed.gbrush', [mixed, wrong]],
    ['other.gbrush', [wrong]],
    ['invalid.gbrush', [invalid, null]],
  ] as const
  for (const [name, brushes] of files) {
    await fs.promises.writeFile(path.join(dir, name), JSON.stringify({ format: 1, brushes }))
  }
  assert.deepEqual(await listLibraryBrushes(), [brush])
  await removeLibraryBrush(mixed.id)
  await removeLibraryBrush(wrong.id)
  await removeLibraryBrush(invalid.id)
  for (const [name, brushes] of files) {
    assert.deepEqual(JSON.parse(await fs.promises.readFile(path.join(dir, name), 'utf8')), { format: 1, brushes })
  }
})

test('an occupied encoded slot preserves an invalid library file', async () => {
  const { listLibraryBrushes, removeLibraryBrush, saveLibraryBrush } = await library()
  const candidate = { ...brush, id: 'Mixed-Case' }
  await saveLibraryBrush(candidate)
  const [name] = await fs.promises.readdir(dir)
  const file = path.join(dir, name)
  const replaced = JSON.stringify({ format: 1, brushes: [candidate, brush] })
  await fs.promises.writeFile(file, replaced)
  assert.deepEqual(await listLibraryBrushes(), [])
  await removeLibraryBrush(candidate.id)
  await assert.rejects(saveLibraryBrush(candidate), /library file/)
  assert.equal(await fs.promises.readFile(file, 'utf8'), replaced)
})

const packA = { id: 'inks', name: 'Ink Pack', version: '1.0.0', source: 'marketplace' as const }
const packBrush = (id: string, more: Partial<BrushDef> = {}): BrushDef => ({ ...brush, id, name: id, ...more })

test('installing a pack labels its brushes and lists them with the pack', async () => {
  const { installPackBrushes, installedPacks, listLibraryBrushes, listLibraryEntries, saveLibraryBrush } = await library()
  await saveLibraryBrush(brush)
  const result = await installPackBrushes(packA, [packBrush('a'), packBrush('b')])
  assert.deepEqual(result, { added: ['a', 'b'], updated: [], removed: [], renamed: [] })
  const entries = await listLibraryEntries()
  assert.deepEqual(entries.find(e => e.def.id === 'a'), { def: packBrush('a'), pack: packA })
  assert.deepEqual(entries.find(e => e.def.id === brush.id), { def: brush })
  assert.equal('pack' in entries.find(e => e.def.id === brush.id)!, false)
  assert.deepEqual((await listLibraryBrushes()).map(b => b.id).sort(), ['a', 'b', brush.id])
  assert.deepEqual(await installedPacks(), [packA])
  const file = JSON.parse(await fs.promises.readFile(path.join(dir, 'a.gbrush'), 'utf8'))
  assert.deepEqual(file, { format: 1, brushes: [packBrush('a')], pack: packA })
})

test("a pack never overwrites the person's own brush with the same id", async () => {
  const { installPackBrushes, listLibraryEntries, saveLibraryBrush } = await library()
  const own = packBrush('oil-filbert', { name: 'My filbert' })
  await saveLibraryBrush(own)
  const before = await fs.promises.readFile(path.join(dir, 'oil-filbert.gbrush'))
  const theirs = packBrush('oil-filbert', { name: 'Pack filbert' })
  const result = await installPackBrushes(packA, [theirs])
  assert.deepEqual(result.renamed, [{ from: 'oil-filbert', to: 'oil-filbert-2' }])
  assert.deepEqual(result.added, ['oil-filbert-2'])
  assert.deepEqual(await fs.promises.readFile(path.join(dir, 'oil-filbert.gbrush')), before)
  const entries = await listLibraryEntries()
  assert.equal(entries.find(e => e.def.id === 'oil-filbert-2')?.pack?.id, 'inks')
  assert.equal(entries.find(e => e.def.id === 'oil-filbert')?.pack, undefined)
})

test('updating a pack replaces its brushes and removes ones the new version dropped', async () => {
  const { installPackBrushes, listLibraryEntries, installedPacks } = await library()
  await installPackBrushes(packA, [packBrush('a'), packBrush('b')])
  const v2 = { ...packA, version: '2.0.0' }
  const result = await installPackBrushes(v2, [packBrush('a', { name: 'A two' }), packBrush('c')])
  assert.deepEqual(result, { added: ['c'], updated: ['a'], removed: ['b'], renamed: [] })
  const entries = await listLibraryEntries()
  assert.deepEqual(entries.map(e => e.def.id).sort(), ['a', 'c'])
  assert.equal(entries.find(e => e.def.id === 'a')!.def.name, 'A two')
  assert.deepEqual(await installedPacks(), [v2])
})

test('removing a pack removes only its brushes', async () => {
  const { installPackBrushes, listLibraryBrushes, removePackBrushes, saveLibraryBrush, installedPacks } = await library()
  await saveLibraryBrush(brush)
  await installPackBrushes(packA, [packBrush('a'), packBrush('b')])
  await installPackBrushes({ ...packA, id: 'other' }, [packBrush('z')])
  assert.deepEqual((await removePackBrushes('inks')).sort(), ['a', 'b'])
  assert.deepEqual((await listLibraryBrushes()).map(b => b.id).sort(), [brush.id, 'z'])
  assert.deepEqual((await installedPacks()).map(p => p.id), ['other'])
  assert.deepEqual(await removePackBrushes('inks'), [])
})

test('a design that used a pack brush draws the same after the pack updates', async () => {
  const { designToSvg } = await import('../src/shared/design/render')
  const { newDesign } = await import('../src/shared/design/model')
  const { designZipBytes, readDesignZip } = await import('../src/core/formats/design')
  const { installPackBrushes, listLibraryBrushes } = await library()
  const art = (d: string): BrushDef => ({ id: 'stamp', name: 'Stamp', kind: 'art', art: { d, width: 10, height: 10 } })
  await installPackBrushes(packA, [art('M0 0H10V10H0Z')])
  const design = newDesign('instagram')
  design.brushes = [(await listLibraryBrushes())[0]]
  design.artboards[0].layers = [{
    id: 'l', name: 'l', type: 'path', d: 'M0 0H100', x: 0, y: 0, width: 100, height: 0, visible: true, locked: false, opacity: 1,
    blend: 'normal', rotation: 0, scaleX: 1, scaleY: 1, stroke: { type: 'color', color: '#000000' }, strokeWidth: 10, brush: 'stamp'
  } as never]
  const draw = (d: typeof design) => designToSvg(d, d.artboards[0].id, { mode: 'export', assets: {}, fonts: {} as never })
  const file = path.join(home, 'uses-pack-brush.gdesign')
  await fs.promises.writeFile(file, await designZipBytes({ design, assets: {} }))
  const before = draw((await readDesignZip(await fs.promises.readFile(file))).design)
  assert.equal(before, draw(design))
  await installPackBrushes({ ...packA, version: '2.0.0' }, [art('M0 0L10 5L0 10Z')])
  const after = (await readDesignZip(await fs.promises.readFile(file))).design
  assert.equal(draw(after), before)
  await fs.promises.unlink(file)
})

test('library files without a pack label still read as before', async () => {
  const { listLibraryEntries, installedPacks } = await library()
  await fs.promises.mkdir(dir, { recursive: true })
  await fs.promises.writeFile(path.join(dir, brush.id + '.gbrush'), JSON.stringify({ format: 1, brushes: [brush] }))
  assert.deepEqual(await listLibraryEntries(), [{ def: brush }])
  assert.deepEqual(await installedPacks(), [])
})

test('a local pack with the id of a marketplace pack is refused, and the other way round', async () => {
  const { installPackBrushes, listLibraryBrushes } = await library()
  await installPackBrushes(packA, [packBrush('a')])
  await assert.rejects(installPackBrushes({ ...packA, source: 'local' }, [packBrush('x')]),
    new Error('A pack called inks is already installed from the marketplace. Remove it first or give your pack another id.'))
  await installPackBrushes({ ...packA, id: 'mine', source: 'local' }, [packBrush('m')])
  await assert.rejects(installPackBrushes({ ...packA, id: 'mine' }, [packBrush('x')]),
    new Error('A pack called mine is already installed from a folder. Remove it first or give your pack another id.'))
  assert.deepEqual((await listLibraryBrushes()).map(b => b.id).sort(), ['a', 'm'])
})

test("a failed pack install leaves the person's brushes alone", async () => {
  const { installPackBrushes, listLibraryEntries, saveLibraryBrush } = await library()
  await saveLibraryBrush(brush)
  await installPackBrushes(packA, [packBrush('a')])
  const before = await listLibraryEntries()
  await assert.rejects(installPackBrushes({ ...packA, version: '2.0.0' }, [packBrush('b'), { ...packBrush('c'), nib: { angle: 1, roundness: 9 } }]), /roundness/)
  assert.deepEqual(await listLibraryEntries(), before)
})

test("a pack brush can't be deleted on its own", async () => {
  const { installPackBrushes, listLibraryBrushes, removeLibraryBrush } = await library()
  await installPackBrushes(packA, [packBrush('a', { name: 'Fine ink' })])
  await assert.rejects(removeLibraryBrush('a'), new Error('Fine ink came with the Ink Pack pack. Remove the pack instead: gdocs brushes remove inks'))
  assert.equal((await listLibraryBrushes()).length, 1)
})

test('a renamed pack brush keeps its id when the pack updates', async () => {
  const { installPackBrushes, saveLibraryBrush } = await library()
  await saveLibraryBrush(packBrush('oil-filbert', { name: 'My filbert' }))
  await installPackBrushes(packA, [packBrush('oil-filbert')])
  for (const version of ['2.0.0', '3.0.0']) {
    const result = await installPackBrushes({ ...packA, version }, [packBrush('oil-filbert')])
    assert.deepEqual(result, { added: [], updated: ['oil-filbert-2'], removed: [], renamed: [{ from: 'oil-filbert', to: 'oil-filbert-2' }] })
  }
})

test('a pack with no brushes is refused and the installed one stays', async () => {
  const { installPackBrushes, listLibraryBrushes } = await library()
  await installPackBrushes(packA, [packBrush('a')])
  await assert.rejects(installPackBrushes({ ...packA, version: '2.0.0' }, []), new Error('Ink Pack has no brushes.'))
  assert.deepEqual((await listLibraryBrushes()).map(b => b.id), ['a'])
})

test('the installed pack shows its highest version', async () => {
  const { installedPacks } = await library()
  await fs.promises.mkdir(dir, { recursive: true })
  for (const [id, version] of [['a', '1.9.0'], ['b', '1.10.0'], ['c', '1.2.0']]) {
    await fs.promises.writeFile(path.join(dir, id + '.gbrush'), JSON.stringify({ format: 1, brushes: [packBrush(id)], pack: { ...packA, version } }))
  }
  assert.deepEqual(await installedPacks(), [{ ...packA, version: '1.10.0' }])
})
