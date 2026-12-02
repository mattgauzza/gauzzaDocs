import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import type { BrushDef } from '../src/shared/design/types'

// Its own home: the other brush tests share the runner's home and empty its brush folder while they run.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-home-'))
process.env.GAUZZADOCS_HOME = home
const brushDir = path.join(home, 'brushes')
const packs = () => import('../src/core/brushPacks')
const library = () => import('../src/core/design/brushLibrary')
const sha = (text: string | Buffer) => crypto.createHash('sha256').update(text).digest('hex')
const UNREACHABLE = 'http://127.0.0.1:9/marketplace.json'

const ink: BrushDef = { id: 'ink-1', name: 'Ink', kind: 'calligraphic', nib: { angle: 30, roundness: 0.2 } }
const chalk: BrushDef = { id: 'chalk-1', name: 'Chalk', kind: 'calligraphic', nib: { angle: 60, roundness: 0.5 } }

type Opts = { version?: string; minApp?: string; brushes?: unknown[] }
/** A marketplace folder holding one pack (and one plugin, so a plugin reader has something to read). */
function makeMarket(o: Opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-'))
  const version = o.version ?? '1.0.0'
  const pack = {
    id: 'studio', name: 'Studio', version, description: 'Inks', author: 'Me', tags: ['ink'], icon: 'i',
    ...(o.minApp ? { minApp: o.minApp } : {}), brushes: 'studio.gbrush', preview: 'preview.svg'
  }
  const files: Record<string, string> = {
    'pack.json': JSON.stringify(pack),
    'studio.gbrush': JSON.stringify({ format: 1, brushes: o.brushes ?? [ink, chalk] }),
    'preview.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>'
  }
  const root = path.join(dir, 'brush-packs', 'studio')
  fs.mkdirSync(root, { recursive: true })
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(root, f), text)
  fs.mkdirSync(path.join(dir, 'tool'))
  fs.writeFileSync(path.join(dir, 'tool', 'plugin.json'), '{}')
  const entry = {
    ...pack, path: 'brush-packs/studio', size: Object.values(files).reduce((n, t) => n + t.length, 0),
    files: Object.entries(files).map(([p, t]) => ({ path: p, sha256: sha(t), size: t.length }))
  }
  const plugin = { id: 'tool', name: 'Tool', version: '1.0.0', category: 'Text', path: 'tool', minApi: 1 }
  fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify({ name: 'm', schema: 1, categories: ['Text'], plugins: [plugin], brushPacks: [entry] }))
  return dir
}

async function useRegistry(registry: string) {
  const { setSettings } = await import('../src/core/paths')
  setSettings({ registry })
}

afterEach(async () => {
  fs.rmSync(brushDir, { recursive: true, force: true })
  await useRegistry(UNREACHABLE)
})

/** Answers fetches for https://m.test/ from a folder. */
function serve(t: { mock: { method: (o: object, n: string, f: (url: string) => Promise<Response>) => unknown } }, dir: string, urls: string[] = []) {
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(String(url))
    const file = path.join(dir, decodeURIComponent(String(url).replace('https://m.test/', '')))
    return fs.existsSync(file) ? new Response(new Uint8Array(fs.readFileSync(file))) : new Response('', { status: 404 })
  })
  return useRegistry('https://m.test/marketplace.json')
}

test('the marketplace lists brush packs beside plugins and an old reader still sees only plugins', async () => {
  const dir = makeMarket()
  await useRegistry(dir)
  const reg = JSON.parse(fs.readFileSync(path.join(dir, 'marketplace.json'), 'utf8'))
  assert.equal(reg.schema, 1)
  // What 0.4.3's library() does with the file: read `plugins` and ignore everything else.
  const old = (await (await import('../src/core/plugins')).library()).plugins
  assert.deepEqual(old.map(p => p.id), ['tool'])
  assert.deepEqual(old.map(p => p.path), reg.plugins.map((p: { path: string }) => p.path))

  const { packs: listed, offline } = await (await packs()).brushPackLibrary()
  assert.equal(offline, false)
  assert.deepEqual(listed.map(p => [p.id, p.version, p.compatible]), [['studio', '1.0.0', true]])

  // The checked-in marketplace keeps schema 1, carries a brushPacks list, and keeps packs out of plugins.
  const real = JSON.parse(fs.readFileSync('plugins/marketplace.json', 'utf8'))
  assert.equal(real.schema, 1)
  assert.ok(Array.isArray(real.brushPacks))
  assert.ok(real.plugins.every((p: { path: string }) => !p.path.startsWith('brush-packs')))
})

test('a pack installs from the marketplace with verified files', async () => {
  await useRegistry(makeMarket())
  const report = await (await packs()).installBrushPack('studio')
  assert.deepEqual([report.added, report.updated, report.removed], [['ink-1', 'chalk-1'], [], []])
  const entries = await (await library()).listLibraryEntries()
  assert.deepEqual(entries.map(e => e.def.id).sort(), ['chalk-1', 'ink-1'])
  assert.deepEqual(entries[0].pack, { id: 'studio', name: 'Studio', version: '1.0.0', source: 'marketplace' })
})

test('a file whose SHA-256 differs is refused and the library is unchanged', async () => {
  const dir = makeMarket()
  fs.appendFileSync(path.join(dir, 'brush-packs', 'studio', 'studio.gbrush'), ' ')
  await useRegistry(dir)
  await assert.rejects((await packs()).installBrushPack('studio'), /studio\.gbrush/)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
})

test('a pack entry that leaves a file out of its list is refused', async () => {
  const dir = makeMarket()
  const file = path.join(dir, 'marketplace.json')
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'))
  reg.brushPacks[0].files = reg.brushPacks[0].files.filter((f: { path: string }) => f.path !== 'preview.svg')
  fs.writeFileSync(file, JSON.stringify(reg))
  await useRegistry(dir)
  await assert.rejects((await packs()).installBrushPack('studio'), /preview\.svg/)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
})

test('downloads over the size limits are refused, even with no content-length', async t => {
  const dir = makeMarket()
  const big = 'x'.repeat(512 * 1024 + 1)
  fs.writeFileSync(path.join(dir, 'brush-packs', 'studio', 'preview.svg'), big)
  const file = path.join(dir, 'marketplace.json')
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'))
  const f = reg.brushPacks[0].files.find((x: { path: string }) => x.path === 'preview.svg')
  f.sha256 = sha(big)
  f.size = big.length
  fs.writeFileSync(file, JSON.stringify(reg))
  await useRegistry(dir)
  await assert.rejects((await packs()).installBrushPack('studio'), /too large/)

  // Over the network the body is checked after it arrives (a Response made from bytes has no content-length).
  await serve(t, dir)
  await assert.rejects((await packs()).installBrushPack('studio'), /too large/)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
})

test('a brush file that has skipped brushes is refused as needing a newer app', async () => {
  await useRegistry(makeMarket({ brushes: [ink, { id: 'bad', name: 'Bad', kind: 'from-the-future' }] }))
  await assert.rejects((await packs()).installBrushPack('studio'), /Studio needs a newer gauzzaDocs\./)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
})

test('offline, packs list and install from the bundled marketplace', async () => {
  const bundled = makeMarket()
  await useRegistry(UNREACHABLE)
  const { brushPackLibrary, installBrushPack } = await packs()
  const lib = await brushPackLibrary(bundled)
  assert.equal(lib.offline, true)
  assert.deepEqual(lib.packs.map(p => p.id), ['studio'])
  await installBrushPack('studio', bundled)
  assert.equal((await (await library()).listLibraryEntries()).length, 2)
})

test('a pack that needs a newer app is listed but not installed', async () => {
  await useRegistry(makeMarket({ minApp: '99.0.0' }))
  const { brushPackLibrary, installBrushPack } = await packs()
  assert.equal((await brushPackLibrary()).packs[0].compatible, false)
  await assert.rejects(installBrushPack('studio'), /Studio needs a newer gauzzaDocs\./)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
  await assert.rejects(installBrushPack('nope'), /nope/)
})

test('an installed pack shows its version and whether an update is waiting', async () => {
  await useRegistry(makeMarket())
  const { brushPackLibrary, installBrushPack, removeBrushPack } = await packs()
  const first = async () => (await brushPackLibrary()).packs[0]
  await installBrushPack('studio')
  let p = await first()
  assert.deepEqual([p.installed, p.update], ['1.0.0', false])
  await useRegistry(makeMarket({ version: '1.1.0' }))
  p = await first()
  assert.deepEqual([p.installed, p.update], ['1.0.0', true])
  await installBrushPack('studio')
  p = await first()
  assert.deepEqual([p.installed, p.update], ['1.1.0', false])
  assert.deepEqual(await removeBrushPack('studio'), ['chalk-1', 'ink-1'])
  p = await first()
  assert.equal(p.installed, undefined)
})

test('nothing is requested beyond the marketplace and the pack files', async t => {
  const urls: string[] = []
  await serve(t, makeMarket(), urls)
  await (await packs()).installBrushPack('studio')
  assert.deepEqual(urls.map(u => u.slice('https://m.test/'.length)), [
    'marketplace.json',
    'brush-packs/studio/pack.json', 'brush-packs/studio/studio.gbrush', 'brush-packs/studio/preview.svg'
  ])
})

/** Replaces a pack file in a market folder and updates its listed checksum, so only the content is wrong. */
function rewrite(dir: string, file: string, text: string) {
  fs.writeFileSync(path.join(dir, 'brush-packs', 'studio', file), text)
  const reg = JSON.parse(fs.readFileSync(path.join(dir, 'marketplace.json'), 'utf8'))
  const f = reg.brushPacks[0].files.find((x: { path: string }) => x.path === file)
  f.sha256 = sha(text)
  f.size = text.length
  fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify(reg))
}

test('a brush file that is broken is not blamed on an old app', async () => {
  const dir = makeMarket()
  await useRegistry(dir)
  const many = Array.from({ length: 101 }, (_, i) => ({ ...ink, id: `ink-${i}` }))
  for (const text of ['{', JSON.stringify({ format: 2, brushes: [ink] }), JSON.stringify({ format: 1, brushes: many })]) {
    rewrite(dir, 'studio.gbrush', text)
    await assert.rejects((await packs()).installBrushPack('studio'), /Studio has a brush file this app can't read\./)
  }
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
})

test('a download that never ends is cut off once it passes the limit', async t => {
  const dir = makeMarket()
  let sent = 0
  let cancelled = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const rel = decodeURIComponent(String(url).replace('https://m.test/', ''))
    if (rel.endsWith('studio.gbrush')) {
      const chunk = new Uint8Array(256 * 1024)
      const body = new ReadableStream<Uint8Array>({
        pull(controller) { sent += chunk.length; controller.enqueue(chunk) },
        cancel() { cancelled = true }
      })
      return new Response(body)
    }
    const file = path.join(dir, rel)
    return fs.existsSync(file) ? new Response(new Uint8Array(fs.readFileSync(file))) : new Response('', { status: 404 })
  })
  await useRegistry('https://m.test/marketplace.json')
  await assert.rejects((await packs()).installBrushPack('studio'), /too large/)
  assert.equal(cancelled, true)
  assert.ok(sent <= 4 * 1024 * 1024, `read ${sent} bytes`)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
})

test('one bad pack entry does not hide the other packs', async () => {
  const dir = makeMarket()
  const file = path.join(dir, 'marketplace.json')
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'))
  const good = reg.brushPacks[0]
  reg.brushPacks = [
    { ...good, id: 'no-name', name: undefined },
    { ...good, id: 'numeric-version', version: 2 },
    { ...good, id: 'no-brushes', brushes: undefined },
    { ...good, id: 'bad-min', minApp: 5 },
    { ...good, id: 'no-id-ok', path: undefined },
    { ...good, id: 'no-preview', preview: undefined },
    { ...good, id: 'no-files', files: undefined },
    { ...good, id: undefined },
    null,
    good
  ]
  fs.writeFileSync(file, JSON.stringify(reg))
  await useRegistry(dir)
  const { packs: listed } = await (await packs()).brushPackLibrary()
  assert.deepEqual(listed.map(p => p.id), ['studio'])
})

test('a checksum item with no SHA-256 gets the checksum error, for a pack and for a plugin', async () => {
  const dir = makeMarket()
  const file = path.join(dir, 'marketplace.json')
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete reg.brushPacks[0].files.find((f: { path: string }) => f.path === 'preview.svg').sha256
  fs.writeFileSync(path.join(dir, 'tool', 'plugin.json'), JSON.stringify({ id: 'tool', main: 'index.js' }))
  reg.plugins[0].files = [{ path: 'plugin.json', size: 2 }, { path: 'index.js', size: 0 }]
  fs.writeFileSync(file, JSON.stringify(reg))
  await useRegistry(dir)
  await assert.rejects((await packs()).installBrushPack('studio'), /checksum/)
  assert.deepEqual(await (await library()).listLibraryEntries(), [])
  await assert.rejects((await import('../src/core/plugins')).install('tool'), /tool\/plugin\.json does not match the marketplace checksum/)
})

test('saving your own brush under a pack brush id gives it a free id and leaves the pack brush alone', async () => {
  await useRegistry(makeMarket())
  await (await packs()).installBrushPack('studio')
  const lib = await library()
  const saved = await lib.saveLibraryBrush({ ...ink, name: 'My ink' })
  assert.notEqual(saved.id, 'ink-1')
  assert.equal(saved.name, 'My ink')
  const entries = await lib.listLibraryEntries()
  const pack = entries.find(e => e.def.id === 'ink-1')!
  assert.equal(pack.def.name, 'Ink')
  assert.equal(pack.pack?.id, 'studio')
  const mine = entries.find(e => e.def.id === saved.id)!
  assert.equal(mine.pack, undefined)
  // saving that brush again updates it in place
  assert.equal((await lib.saveLibraryBrush({ ...saved, name: 'My ink 2' })).id, saved.id)
  assert.equal((await lib.listLibraryEntries()).length, 3)
  // a brush with a free id keeps it
  assert.equal((await lib.saveLibraryBrush({ ...ink, id: 'free-1' })).id, 'free-1')
})

test('adding or importing a brush identical to a pack brush keeps the pack label and gives the copy a free id', async () => {
  await useRegistry(makeMarket())
  await (await packs()).installBrushPack('studio')
  const lib = await library()
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-same-')), 'ink.gbrush')
  assert.deepEqual(await lib.exportLibraryBrushes(['ink-1'], file), ['ink-1'])
  for (const add of [
    () => lib.importBrushText('ink.gbrush', fs.readFileSync(file, 'utf8'), { strict: true }),
    () => lib.importBrushFile(file, { pattern: false })
  ]) {
    const result = await add()
    assert.equal(result.renamed.length, 1)
    assert.equal(result.renamed[0].from, 'ink-1')
    assert.notEqual(result.renamed[0].to, 'ink-1')
    const entries = await lib.listLibraryEntries()
    assert.equal(entries.find(e => e.def.id === 'ink-1')!.pack?.id, 'studio')
    assert.equal(entries.find(e => e.def.id === result.brushes[0].id)!.pack, undefined)
  }
  // the person's copies survive removing the pack, and the pack brush is gone with it
  await lib.removePackBrushes('studio')
  const left = (await lib.listLibraryEntries()).map(e => e.def.id)
  assert.ok(!left.includes('ink-1') && left.length === 2, left.join(','))
})

test('exporting library brushes writes a .gbrush file with exactly those brushes', async () => {
  const lib = await library()
  await lib.saveLibraryBrush(ink)
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-out-')), 'ink.gbrush')
  assert.deepEqual(await lib.exportLibraryBrushes(['ink-1'], file), ['ink-1'])
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { format: 1, brushes: [ink] })
  await assert.rejects(lib.exportLibraryBrushes(['ink-1'], file), /already exists/)
  await lib.exportLibraryBrushes(['ink-1'], file, { overwrite: true })
  await assert.rejects(lib.exportLibraryBrushes(['nope'], file + '2.gbrush'), /No brush "nope"/)
})

test('a pack preview is read from the marketplace with its checksum, or is missing', async () => {
  const dir = makeMarket()
  await useRegistry(dir)
  const p = await packs()
  assert.equal(await p.brushPackPreview('studio'), 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'))
  assert.equal(await p.brushPackPreview('nope'), null)
  fs.appendFileSync(path.join(dir, 'brush-packs', 'studio', 'preview.svg'), ' ')
  assert.equal(await p.brushPackPreview('studio'), null)
})

test('previews are read for many packs from one read of the marketplace, and a bad preview path is refused', async () => {
  const dir = makeMarket()
  const file = path.join(dir, 'marketplace.json')
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'))
  await useRegistry(dir)
  const p = await packs()
  assert.deepEqual(Object.keys(await p.brushPackPreviews(['studio', 'nope'])), ['studio'])
  // Each bad path is listed with a real checksum and a real file, so only the path check can refuse it.
  const pack = path.join(dir, 'brush-packs', 'studio')
  for (const [bad, where] of [['preview.png', path.join(pack, 'preview.png')], ['../x.svg', path.join(dir, 'brush-packs', 'x.svg')]] as const) {
    const body = '<svg xmlns="http://www.w3.org/2000/svg"/>'
    fs.writeFileSync(where, body)
    const entry = { ...reg.brushPacks[0], preview: bad, files: [...reg.brushPacks[0].files, { path: bad, sha256: sha(body), size: body.length }] }
    fs.writeFileSync(file, JSON.stringify({ ...reg, brushPacks: [entry] }))
    assert.equal(await p.brushPackPreview('studio'), null, bad)
  }
})

test('a pack installed from a folder is not shown as the marketplace pack being installed', async () => {
  await useRegistry(makeMarket())
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-f-')), 'studio')
  const p = await packs()
  const made = await p.writeBrushPack(folder, { id: 'studio', name: 'Studio', version: '9.0.0', description: 'd', author: 'a', tags: [] }, [ink])
  assert.deepEqual(made.errors, [])
  await p.installPackFolder(folder)
  const [entry] = (await p.brushPackLibrary()).packs
  assert.equal(entry.installed, undefined)
  assert.equal(entry.update, false)
  assert.equal(entry.fromFolder, true)
})
