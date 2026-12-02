import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { readDesignZip } from '../src/core/formats/design'
import type { BrushDef } from '../src/shared/design/types'

// The real CLI, bundled and run as a process against its own app data folder (test files run side by side).
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bpm-home-'))
process.env.GAUZZADOCS_HOME = home
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-bpm-work-'))
const cliDir = fs.mkdtempSync(path.resolve('test', '.cli-packmake-'))
const cli = path.join(cliDir, 'gdocs.mjs')
const brushDir = path.join(home, 'brushes')

const ink: BrushDef = { id: 'ink-1', name: 'Ink', kind: 'calligraphic', nib: { angle: 30, roundness: 0.2 } }
const chalk: BrushDef = { id: 'chalk-1', name: 'Chalk', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
const stamp: BrushDef = { id: 'stamp-1', name: 'Stamp', kind: 'art', art: { d: 'M0 0H10V10H0Z', width: 10, height: 10 } }

before(async () => {
  const { build } = await import('esbuild')
  await build({ entryPoints: ['src/cli/index.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', outfile: cli, logLevel: 'silent' })
})
afterEach(() => {
  fs.rmSync(brushDir, { recursive: true, force: true })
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
const meta = (id: string) => ['--id', id, '--name', 'Studio inks', '--version', '1.0.0', '--description', 'Two inks', '--author', 'Me']
const folderOf = (id: string) => path.join(fs.mkdtempSync(path.join(work, 'packs-')), id)

/** A pack folder written by hand, for checks of one thing at a time. */
function writePack(folder: string, files: Record<string, string | object>): string {
  const dir = path.join(fs.mkdtempSync(path.join(work, 'hand-')), folder)
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content))
  return dir
}
const goodPack = (id: string) => ({ id, name: 'Studio', version: '1.0.0', description: 'Inks', author: 'Me', tags: ['ink'], icon: 'i', brushes: `${id}.gbrush`, preview: 'preview.svg' })
const goodFiles = async (id: string) => {
  const { brushPreviewSvg } = await import('../src/core/brushPreview')
  return { 'pack.json': goodPack(id), [`${id}.gbrush`]: { format: 1, brushes: [ink] }, 'preview.svg': brushPreviewSvg([ink]) }
}

test('brushes pack writes a folder that passes the pack check', async () => {
  const { checkPackFolder } = await import('../src/core/brushPacks')
  ok(['brushes', 'add', '-'], JSON.stringify({ format: 1, brushes: [ink, chalk] }))

  // from library ids
  const folder = folderOf('studio')
  const made = JSON.parse(ok(['brushes', 'pack', folder, ...meta('studio'), '--brushes', 'ink-1,chalk-1', '--tags', 'ink, chalk', '--min-app', '0.1.0', '--json']))
  assert.equal(made.id, 'studio')
  assert.deepEqual(fs.readdirSync(folder).sort(), ['pack.json', 'preview.svg', 'studio.gbrush'])
  const pack = JSON.parse(fs.readFileSync(path.join(folder, 'pack.json'), 'utf8'))
  assert.deepEqual(pack, { id: 'studio', name: 'Studio inks', version: '1.0.0', description: 'Two inks', author: 'Me', tags: ['ink', 'chalk'], icon: pack.icon, minApp: '0.1.0', brushes: 'studio.gbrush', preview: 'preview.svg' })
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, 'studio.gbrush'), 'utf8')), { format: 1, brushes: [ink, chalk] })
  const checked = await checkPackFolder(folder)
  assert.deepEqual(checked.errors, [])
  assert.deepEqual(checked.brushes.map(b => b.id), ['ink-1', 'chalk-1'])

  // from a .gbrush file, and it is an update when the folder holds the same pack
  const file = path.join(work, 'source.gbrush')
  fs.writeFileSync(file, JSON.stringify({ format: 1, brushes: [stamp] }))
  const again = ok(['brushes', 'pack', folder, ...meta('studio'), '--from', file])
  assert.match(again, /studio/)
  assert.deepEqual((await checkPackFolder(folder)).brushes.map(b => b.id), ['stamp-1'])
  assert.match(fs.readFileSync(path.join(folder, 'preview.svg'), 'utf8'), /Stamp/)

  // it asks for exactly one source, refuses a missing brush and a bad file, and writes nothing then
  const fresh = folderOf('other')
  for (const args of [[], ['--brushes', 'ink-1', '--from', file], ['--brushes', 'nope-1']]) {
    const r = gdocs(['brushes', 'pack', fresh, ...meta('other'), ...args])
    assert.notEqual(r.code, 0)
    assert.equal(fs.existsSync(fresh), false)
  }
  assert.match(gdocs(['brushes', 'pack', fresh, ...meta('other'), '--brushes', 'nope-1']).stderr, /No brush "nope-1" in your library/)
  const broken = path.join(work, 'broken.gbrush')
  fs.writeFileSync(broken, JSON.stringify({ format: 1, brushes: [stamp, { id: 'bad-1', name: 'Bad', kind: 'taper' }] }))
  const bad = gdocs(['brushes', 'pack', fresh, ...meta('other'), '--from', broken])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /bad-1/)
  assert.equal(fs.existsSync(fresh), false)
})

test('brushes pack never writes over a different pack, and prints what the check finds', async () => {
  ok(['brushes', 'add', '-'], JSON.stringify(ink))
  const folder = folderOf('studio')
  ok(['brushes', 'pack', folder, ...meta('studio'), '--brushes', 'ink-1'])
  fs.writeFileSync(path.join(folder, 'notes.txt'), 'mine')

  // another pack's id in the same folder: refused, nothing changes
  const before = fs.readFileSync(path.join(folder, 'pack.json'), 'utf8')
  const other = gdocs(['brushes', 'pack', folder, ...meta('different'), '--brushes', 'ink-1'])
  assert.notEqual(other.code, 0)
  assert.match(other.stderr, /already has a different pack/)
  assert.equal(fs.readFileSync(path.join(folder, 'pack.json'), 'utf8'), before)
  assert.equal(fs.readFileSync(path.join(folder, 'notes.txt'), 'utf8'), 'mine')

  // an update keeps unrelated files
  ok(['brushes', 'pack', folder, ...meta('studio'), '--brushes', 'ink-1'])
  assert.equal(fs.readFileSync(path.join(folder, 'notes.txt'), 'utf8'), 'mine')

  // a file of someone else's with a name the pack writes is not replaced
  const loose = folderOf('loose')
  fs.mkdirSync(loose, { recursive: true })
  fs.writeFileSync(path.join(loose, 'preview.svg'), 'theirs')
  assert.notEqual(gdocs(['brushes', 'pack', loose, ...meta('loose'), '--brushes', 'ink-1']).code, 0)
  assert.equal(fs.readFileSync(path.join(loose, 'preview.svg'), 'utf8'), 'theirs')

  // a bad version is written, then named by the check, and the command fails
  const wrong = folderOf('wrong')
  const r = gdocs(['brushes', 'pack', wrong, '--id', 'wrong', '--name', 'W', '--version', '1.0', '--description', 'd', '--author', 'a', '--brushes', 'ink-1'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /version/)
})

test('the preview is the same bytes every time and has no script or outside links', async () => {
  const { brushPreviewSvg } = await import('../src/core/brushPreview')
  const { checkPreviewText } = await import('../src/core/brushPacks')
  const hostile: BrushDef = { id: 'evil-1', name: '<script>alert(1)</script> " onload="x" href="https://evil.test"', kind: 'calligraphic', nib: { angle: 0, roundness: 0.5 } }
  const defs = [ink, chalk, stamp, hostile]
  const a = brushPreviewSvg(defs)
  assert.equal(brushPreviewSvg(defs), a)
  assert.equal(brushPreviewSvg(JSON.parse(JSON.stringify(defs))), a)
  assert.match(a, /^<svg /)
  for (const b of [ink, chalk, stamp]) assert.ok(a.includes(`>${b.name}<`), `${b.name} is labeled`)
  assert.match(a, /sans-serif/)
  assert.doesNotMatch(a, /<script/i)
  assert.doesNotMatch(a, /<image|<use/)
  assert.deepEqual(checkPreviewText(a), [])
  // taller with more brushes, and different brushes give different bytes
  assert.notEqual(brushPreviewSvg([ink]), brushPreviewSvg([chalk]))
  assert.match(brushPreviewSvg([ink]), /height="80"/)
  assert.match(brushPreviewSvg(defs), /height="320"/)
})

test('a pack folder installs locally and its brushes work by id', async () => {
  ok(['brushes', 'add', '-'], JSON.stringify({ format: 1, brushes: [ink, chalk] }))
  const folder = folderOf('studio')
  ok(['brushes', 'pack', folder, ...meta('studio'), '--brushes', 'ink-1,chalk-1'])
  ok(['brushes', 'delete', 'ink-1'])
  ok(['brushes', 'delete', 'chalk-1'])

  // an absolute path, a relative path and a name that is a folder here all install the folder
  const got = JSON.parse(ok(['brushes', 'get', folder, '--json']))
  assert.deepEqual(got, [{ pack: 'studio', added: ['ink-1', 'chalk-1'], updated: [], removed: [], renamed: [] }])
  assert.match(ok(['brushes', 'get', path.relative(work, folder)]), /studio updated/)
  const { installedPacks } = await import('../src/core/design/brushLibrary')
  assert.deepEqual((await installedPacks()).map(p => [p.id, p.source]), [['studio', 'local']])
  assert.match(ok(['brushes', 'list']), /ink-1\s+Ink.*Studio inks/)

  ok(['new', 'design', 'Use', '--size', 'logo', '--dir', work, '--no-open'])
  const file = path.join(work, fs.readdirSync(work).find(f => f.endsWith('.gdesign'))!)
  ok(['design', 'add', file, '--type', 'path', '--name', 'Line', '--props', '{"d":"M0 0L10 10","stroke":"#000000","strokeWidth":6,"brush":"chalk-1"}'])
  assert.equal((await readDesignZip(fs.readFileSync(file))).design.brushes?.[0].id, 'chalk-1')

  // a pack with problems is refused with every one named, and installs nothing
  fs.writeFileSync(path.join(folder, 'preview.svg'), '<svg><script>1</script></svg>')
  ok(['brushes', 'remove', 'studio'])
  const refused = gdocs(['brushes', 'get', folder, '--json'])
  assert.notEqual(refused.code, 0)
  assert.match(JSON.parse(refused.stderr).error, /script/)
  assert.deepEqual((await installedPacks()), [])

  // a pack id already installed from the marketplace is refused by the library
  const { installPackBrushes } = await import('../src/core/design/brushLibrary')
  await installPackBrushes({ id: 'studio', name: 'Studio', version: '1.0.0', source: 'marketplace' }, [ink])
  fs.writeFileSync(path.join(folder, 'preview.svg'), (await goodFiles('studio'))['preview.svg'])
  const clash = gdocs(['brushes', 'get', folder])
  assert.notEqual(clash.code, 0)
  assert.match(clash.stderr, /already installed from the marketplace/)
})

test('the pack check names each problem', async () => {
  const { checkPackFolder } = await import('../src/core/brushPacks')
  const { brushPreviewSvg } = await import('../src/core/brushPreview')

  assert.deepEqual((await checkPackFolder(writePack('good', await goodFiles('good')))).errors, [])

  const dir = writePack('wrong', {
    'pack.json': { ...goodPack('someone-else'), version: '1.0', name: '', author: undefined, tags: 'ink', icon: undefined },
    'someone-else.gbrush': { format: 1, brushes: [ink, ink, { id: 'bad-1', name: 'Bad', kind: 'taper' }] }
  })
  const errors = (await checkPackFolder(dir)).errors.join('\n')
  assert.match(errors, /someone-else.*folder.*wrong/)
  assert.match(errors, /version.*1\.2\.3/)
  assert.match(errors, /needs a name/)
  assert.match(errors, /needs an author/)
  assert.match(errors, /needs an icon/)
  assert.match(errors, /tags/)
  assert.match(errors, /Brush bad-1 was skipped/)
  assert.match(errors, /ink-1.*more than once/)
  assert.match(errors, /preview\.svg is missing/)

  const preview = (svg: string) => checkPackFolder(writePack('p', { 'pack.json': goodPack('p'), 'p.gbrush': { format: 1, brushes: [ink] }, 'preview.svg': svg }))
  const good = brushPreviewSvg([ink])
  assert.match((await preview(good.replace('</svg>', '<SCRIPT>1</SCRIPT></svg>'))).errors.join('\n'), /script/i)
  assert.match((await preview(good.replace('<svg ', '<svg onload="x()" '))).errors.join('\n'), /event/i)
  assert.match((await preview(good.replace('</svg>', '<image href="https://x.test/a.png"/></svg>'))).errors.join('\n'), /outside/i)
  assert.match((await preview(good.replace('</svg>', '<use xlink:href="//x.test/a.svg#b"/></svg>'))).errors.join('\n'), /outside/i)
  assert.match((await preview(good.replace('</svg>', '<rect fill="url(https://x.test/a.svg#g)"/></svg>'))).errors.join('\n'), /outside/i)
  assert.deepEqual((await preview(good.replace('</svg>', '<use href="#a"/><rect fill="url(#g)"/></svg>'))).errors, [])
  assert.match((await preview(good + ' '.repeat(512 * 1024))).errors.join('\n'), /512 KB/)

  // files that are not there, not inside the folder, or not the right kind
  const odd = await checkPackFolder(writePack('q', { 'pack.json': { ...goodPack('q'), brushes: '../q.gbrush', preview: 'preview.png' } }))
  assert.match(odd.errors.join('\n'), /brushes.*inside the pack folder/)
  assert.match(odd.errors.join('\n'), /preview.*\.svg/)
  assert.match((await checkPackFolder(writePack('r', { 'pack.json': 'nope' }))).errors.join('\n'), /pack\.json is not valid JSON/)
  assert.match((await checkPackFolder(path.join(work, 'no-such-folder'))).errors.join('\n'), /No folder/)
  const big = writePack('s', { 'pack.json': goodPack('s'), 's.gbrush': ' '.repeat(1024 * 1024 + 1), 'preview.svg': good })
  assert.match((await checkPackFolder(big)).errors.join('\n'), /1 MB/)
})
