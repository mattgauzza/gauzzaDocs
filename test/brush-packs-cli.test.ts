import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { readDesignZip } from '../src/core/formats/design'

// The real CLI, bundled and run as a process against its own app data folder (test files run side by side).
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-cli-home-'))
process.env.GAUZZADOCS_HOME = home
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-cli-work-'))
// inside the project, so the bundle's bare imports resolve from our node_modules
const cliDir = fs.mkdtempSync(path.resolve('test', '.cli-brushes-'))
const cli = path.join(cliDir, 'gdocs.mjs')
const brushDir = path.join(home, 'brushes')
const UNREACHABLE = 'http://127.0.0.1:9/marketplace.json'
const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex')

const ink = { id: 'ink-1', name: 'Ink', kind: 'calligraphic', nib: { angle: 30, roundness: 0.2 } }
const chalk = { id: 'chalk-1', name: 'Chalk', kind: 'calligraphic', nib: { angle: 60, roundness: 0.5 } }
const mine = { id: 'my-ink', name: 'My ink', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }

/** A marketplace folder holding one brush pack called studio. */
function makeMarket(version = '1.0.0', minApp?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bp-cli-market-'))
  const pack = { id: 'studio', name: 'Studio', version, description: 'Inks', author: 'Me', tags: ['ink'], icon: 'i', ...(minApp ? { minApp } : {}), brushes: 'studio.gbrush', preview: 'preview.svg' }
  const files: Record<string, string> = {
    'pack.json': JSON.stringify(pack),
    'studio.gbrush': JSON.stringify({ format: 1, brushes: [ink, chalk] }),
    'preview.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>'
  }
  const root = path.join(dir, 'brush-packs', 'studio')
  fs.mkdirSync(root, { recursive: true })
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(root, f), text)
  const entry = { ...pack, path: 'brush-packs/studio', size: 1, files: Object.entries(files).map(([p, t]) => ({ path: p, sha256: sha(t), size: t.length })) }
  fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify({ name: 'm', schema: 1, categories: [], plugins: [], brushPacks: [entry] }))
  return dir
}
async function useRegistry(registry: string) {
  const { setSettings } = await import('../src/core/paths')
  setSettings({ registry })
}

before(async () => {
  const { build } = await import('esbuild')
  await build({ entryPoints: ['src/cli/index.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', outfile: cli, logLevel: 'silent' })
})
afterEach(async () => {
  fs.rmSync(brushDir, { recursive: true, force: true })
  await useRegistry(UNREACHABLE)
})
after(() => {
  for (const dir of [work, home, cliDir]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function gdocs(args: string[], stdin?: string) {
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: work, input: stdin ?? '', encoding: 'utf8', env: { ...process.env, GAUZZADOCS_HOME: home, GDOCS_AGENT: '' } })
  return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr }
}
function ok(args: string[], stdin?: string): string {
  const r = gdocs(args, stdin)
  assert.equal(r.code, 0, `gdocs ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout
}
const listed = (): { id: string; name: string; kind: string; source: string }[] => JSON.parse(ok(['brushes', 'list', '--json'])).brushes

test('packs lists marketplace packs, get installs them, list shows where brushes came from, remove takes them out', async () => {
  await useRegistry(makeMarket())
  const packs = JSON.parse(ok(['brushes', 'packs', '--json']))
  assert.equal(packs.offline, false)
  assert.equal(packs.packs[0].id, 'studio')
  assert.match(ok(['brushes', 'packs']), /studio\s+1\.0\.0/)
  assert.equal(ok(['brushes', 'packs', 'nothing-like-this']).includes('studio'), false)

  ok(['brushes', 'add', '-'], JSON.stringify(mine))
  const got = JSON.parse(ok(['brushes', 'get', 'studio', '--json']))
  assert.deepEqual(got, [{ pack: 'studio', added: ['ink-1', 'chalk-1'], updated: [], removed: [], renamed: [] }])
  assert.match(ok(['brushes', 'get', 'studio']), /updated: ink-1, chalk-1/)
  assert.match(ok(['brushes', 'packs']), /installed 1\.0\.0/)

  const lines = ok(['brushes', 'list']).split('\n')
  assert.ok(lines.some(l => /my-ink\s+My ink.*yours/.test(l)), lines.join('\n'))
  assert.ok(lines.some(l => /ink-1\s+Ink.*Studio/.test(l)), lines.join('\n'))
  const entries = listed()
  assert.equal(entries.find(b => b.id === 'my-ink')?.source, 'yours')
  assert.equal(entries.find(b => b.id === 'ink-1')?.source, 'Studio')

  // a pack brush can't be deleted; the message points at the pack
  const del = gdocs(['brushes', 'delete', 'ink-1'])
  assert.notEqual(del.code, 0)
  assert.match(del.stderr, /Studio pack\. Remove the pack instead/)

  const gone = ok(['brushes', 'remove', 'studio'])
  assert.match(gone, /ink-1/)
  assert.match(gone, /Designs keep their copies/)
  assert.deepEqual(listed().map(b => b.id), ['my-ink'])
  ok(['brushes', 'get', 'studio'])
  assert.deepEqual(JSON.parse(ok(['brushes', 'remove', 'studio', '--json'])), { pack: 'studio', removed: ['chalk-1', 'ink-1'] })
  const again = gdocs(['brushes', 'remove', 'studio'])
  assert.notEqual(again.code, 0)
  assert.match(again.stderr, /No brushes from the studio pack/)
})

test('packs says when the marketplace could not be reached', () => {
  assert.match(ok(['brushes', 'packs']), /could not be reached/)
  assert.equal(JSON.parse(ok(['brushes', 'packs', '--json'])).offline, true)
})

test('a pack that needs a newer gauzzaDocs says so, and errors exit non-zero with JSON', async () => {
  await useRegistry(makeMarket('1.0.0', '99.0.0'))
  assert.match(ok(['brushes', 'packs']), /needs a newer gauzzaDocs/)
  const r = gdocs(['brushes', 'get', 'studio', '--json'])
  assert.notEqual(r.code, 0)
  assert.match(JSON.parse(r.stderr).error, /needs a newer gauzzaDocs/)
  const missing = gdocs(['brushes', 'get', 'nope', '--json'])
  assert.notEqual(missing.code, 0)
  assert.match(JSON.parse(missing.stderr).error, /No brush pack "nope"/)
})

test('delete removes one of your own brushes and says designs keep their copies', () => {
  ok(['brushes', 'add', '-'], JSON.stringify(mine))
  assert.match(ok(['brushes', 'delete', 'my-ink']), /Designs keep their copies/)
  assert.deepEqual(listed(), [])
  const again = gdocs(['brushes', 'delete', 'my-ink'])
  assert.notEqual(again.code, 0)
  assert.match(again.stderr, /No brush "my-ink"/)
})

test('an agent can add a brush as JSON on stdin and use it by id in a new design', async () => {
  const added = JSON.parse(ok(['brushes', 'add', '-', '--json'], JSON.stringify(mine)))
  assert.deepEqual(added.added, ['my-ink'])
  ok(['new', 'design', 'Use', '--size', 'logo', '--dir', work, '--no-open'])
  const file = path.join(work, fs.readdirSync(work).find(f => f.endsWith('.gdesign'))!)
  ok(['design', 'add', file, '--type', 'path', '--name', 'Line', '--props', '{"d":"M0 0L10 10","stroke":"#000000","strokeWidth":6,"brush":"my-ink"}'])
  const design = (await readDesignZip(fs.readFileSync(file))).design
  assert.equal(design.brushes?.[0].id, 'my-ink')

  // a whole file works too, and --name/--id rename a single brush
  const many = JSON.parse(ok(['brushes', 'add', '-', '--json'], JSON.stringify({ format: 1, brushes: [ink, chalk] })))
  assert.deepEqual(many.added, ['ink-1', 'chalk-1'])
  const one = JSON.parse(ok(['brushes', 'add', '-', '--name', 'Fine ink', '--id', 'fine-ink', '--json'], JSON.stringify(ink)))
  assert.deepEqual(one.added, ['fine-ink'])
  assert.equal(listed().find(b => b.id === 'fine-ink')?.name, 'Fine ink')
  const before = listed().length
  const bad = gdocs(['brushes', 'add', '-', '--name', 'X'], JSON.stringify({ format: 1, brushes: [ink, chalk] }))
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /--name and --id only work when you add one brush/)
  const neither = gdocs(['brushes', 'add', '-'], JSON.stringify({ hello: 1 }))
  assert.notEqual(neither.code, 0)
  assert.match(neither.stderr, /one brush .*or a file/i)
  assert.equal(listed().length, before)
})

test('a hand-written brush with a mistake is refused, names the brush and field, and saves nothing', () => {
  const refuse = (input: string, expected: RegExp) => {
    const r = gdocs(['brushes', 'add', '-', '--json'], input)
    assert.notEqual(r.code, 0)
    assert.match(JSON.parse(r.stderr).error, expected)
    assert.deepEqual(listed(), [], 'nothing was saved')
  }
  const file = (...brushes: unknown[]) => JSON.stringify({ format: 1, brushes })
  refuse('{ not json', /not valid JSON/)
  refuse(file(ink, { ...chalk, id: 'wet-chalk', kind: 'oil' }), /Brush wet-chalk .*kind/)
  refuse(file(ink, { ...chalk, id: 'my brush' }), /Brush 2 .*id/)
  refuse(file(ink, { ...chalk, id: '' }), /Brush 2 .*id/)
  refuse(file({ id: 'huge', name: 'Huge', kind: 'art', art: { d: 'M0 0' + 'L1 1'.repeat(30_000), width: 10, height: 10 } }, ink), /Brush huge .*art/)
})

test('adding a brush whose id is taken keeps both and reports the new id', () => {
  ok(['brushes', 'add', '-'], JSON.stringify(mine))
  const other = { ...mine, name: 'Other ink', taper: { start: 0.1, end: 0.1, min: 0.2 } }
  const r = JSON.parse(ok(['brushes', 'add', '-', '--json'], JSON.stringify(other)))
  assert.equal(r.added.length, 1)
  assert.notEqual(r.added[0], 'my-ink')
  assert.deepEqual(r.renamed, [{ from: 'my-ink', to: r.added[0] }])
  assert.match(ok(['brushes', 'add', '-'], JSON.stringify({ ...other, taper: { start: 0.3, end: 0.1, min: 0.2 } })), /my-ink was taken/)
  assert.ok(listed().some(b => b.id === 'my-ink'))
  assert.equal(listed().length, 3)
})

test('add reads .svg files; export writes a .gbrush that adds back to the same brushes', () => {
  ok(['brushes', 'add', '-'], JSON.stringify({ format: 1, brushes: [ink, chalk] }))
  const out = path.join(work, 'mine.gbrush')
  const written = JSON.parse(ok(['brushes', 'export', 'ink-1', 'chalk-1', '--out', out, '--json']))
  assert.equal(written.path, out)
  const file = JSON.parse(fs.readFileSync(out, 'utf8'))
  assert.equal(file.format, 1)
  assert.equal(file.pack, undefined)
  assert.deepEqual(file.brushes.map((b: { id: string }) => b.id), ['ink-1', 'chalk-1'])
  fs.rmSync(brushDir, { recursive: true, force: true })
  const back = JSON.parse(ok(['brushes', 'add', out, '--json']))
  assert.deepEqual(back.added, ['ink-1', 'chalk-1'])
  assert.deepEqual(listed().map(b => b.id).sort(), ['chalk-1', 'ink-1'])
  const missing = gdocs(['brushes', 'export', 'nope', '--out', path.join(work, 'x.gbrush')])
  assert.notEqual(missing.code, 0)
  assert.match(missing.stderr, /No brush "nope"/)
  const svg = path.join(work, 'blob.svg')
  fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><path d="M0 10L50 0L100 10L50 20Z"/></svg>')
  assert.equal(JSON.parse(ok(['brushes', 'add', svg, '--pattern', '--json'])).added.length, 1)
})

test('add is strict for every source: a mix of good and bad brushes, too many brushes, or only bad ones saves nothing and fails with an error', () => {
  const refuse = (args: string[], stdin: string | undefined, expected: RegExp) => {
    const r = gdocs([...args, '--json'], stdin)
    assert.notEqual(r.code, 0)
    assert.equal(r.stdout, '')
    assert.match(JSON.parse(r.stderr).error, expected)
    assert.deepEqual(listed(), [], 'nothing was saved')
  }
  const good = { ...ink, id: 'ok1' }
  const bad = { ...chalk, id: 'my brush' }
  const mixed = path.join(work, 'mixed.gbrush')
  fs.writeFileSync(mixed, JSON.stringify({ format: 1, brushes: [good, bad] }))
  refuse(['brushes', 'add', mixed], undefined, /Brush 2 \(id "my brush"\) has a problem\./)
  refuse(['brushes', 'add', '-'], fs.readFileSync(mixed, 'utf8'), /Brush 2 \(id "my brush"\) has a problem\./)
  const allBad = path.join(work, 'all-bad.gbrush')
  fs.writeFileSync(allBad, JSON.stringify({ format: 1, brushes: [bad, { ...bad, id: 'other one' }] }))
  refuse(['brushes', 'add', allBad], undefined, /Brush 1 .*has a problem\..*\nBrush 2 .*has a problem\./)
  const many = Array.from({ length: 101 }, (_, i) => ({ ...ink, id: `b${i}` }))
  refuse(['brushes', 'add', '-'], JSON.stringify({ format: 1, brushes: many }), /first 100 brushes/)
  refuse(['brushes', 'add', '-'], JSON.stringify({ ...ink, name: 'x'.repeat(1024 * 1024) }), /at most 1 MB/)
  refuse(['brushes', 'add', '-', '--pattern'], JSON.stringify(ink), /--pattern is for \.svg files/)
  // 100 is fine, and a BOM in front of the JSON is too
  assert.equal(JSON.parse(ok(['brushes', 'add', '-', '--json'], JSON.stringify({ format: 1, brushes: many.slice(0, 100) }))).added.length, 100)
  fs.rmSync(brushDir, { recursive: true, force: true })
  assert.deepEqual(JSON.parse(ok(['brushes', 'add', '-', '--json'], '\uFEFF' + JSON.stringify(ink))).added, ['ink-1'])
})

test('get says updated when the pack was already installed', async () => {
  await useRegistry(makeMarket())
  assert.match(ok(['brushes', 'get', 'studio']), /^studio installed\./)
  assert.match(ok(['brushes', 'get', 'studio']), /^studio updated\./)
})

test('add fails with an error when a brush could not be saved', () => {
  // a folder where each brush's file would go (named the way the library names it), so every write fails
  for (const id of ['ink-1', 'chalk-1']) fs.mkdirSync(path.join(brushDir, '~' + Buffer.from(id).toString('hex') + '.gbrush'), { recursive: true })
  try {
    const r = gdocs(['brushes', 'add', '-', '--json'], JSON.stringify({ format: 1, brushes: [ink, chalk] }))
    assert.notEqual(r.code, 0)
    assert.equal(r.stdout, '')
    const { error } = JSON.parse(r.stderr)
    assert.match(error, /Could not save brush "ink-1"/)
    assert.match(error, /Could not save brush "chalk-1"/)
    assert.match(error, /Saved 0 of 2 valid brushes/)
  } finally {
    fs.rmSync(brushDir, { recursive: true, force: true })
  }
})

test('input piped in slowly is read whole: a read before the writer catches up waits instead of failing', async () => {
  const { spawn } = await import('node:child_process')
  // spaces in front of the brush, sent in pieces with pauses, so the CLI reads an empty pipe more than once
  const text = ' '.repeat(600 * 1024) + JSON.stringify({ ...ink, id: 'slow-ink' })
  const child = spawn(process.execPath, [cli, 'brushes', 'add', '-', '--json'], { cwd: work, env: { ...process.env, GAUZZADOCS_HOME: home, GDOCS_AGENT: '' } })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', d => (stdout += d))
  child.stderr.on('data', d => (stderr += d))
  const done = new Promise<number | null>(r => child.on('close', r))
  const piece = Math.ceil(text.length / 4)
  for (let i = 0; i < text.length; i += piece) {
    child.stdin.write(text.slice(i, i + piece))
    await new Promise(r => setTimeout(r, 150))
  }
  child.stdin.end()
  assert.equal(await done, 0, stderr)
  assert.deepEqual(JSON.parse(stdout).added, ['slow-ink'])
})
