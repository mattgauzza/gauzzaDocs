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
  const taken = folderOf('different')
  fs.mkdirSync(taken, { recursive: true })
  fs.copyFileSync(path.join(folder, 'pack.json'), path.join(taken, 'pack.json'))
  const before = fs.readFileSync(path.join(taken, 'pack.json'), 'utf8')
  const other = gdocs(['brushes', 'pack', taken, ...meta('different'), '--brushes', 'ink-1'])
  assert.notEqual(other.code, 0)
  assert.match(other.stderr, /already has a different pack \(studio\)/)
  assert.equal(fs.readFileSync(path.join(taken, 'pack.json'), 'utf8'), before)
  assert.deepEqual(fs.readdirSync(taken), ['pack.json'])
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

  // a bad version, id or minApp is refused before anything is written
  const wrong = folderOf('wrong')
  const base = ['--name', 'W', '--description', 'd', '--author', 'a', '--brushes', 'ink-1']
  const r = gdocs(['brushes', 'pack', wrong, '--id', 'wrong', '--version', '1.0', ...base])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /version.*1\.2\.3/)
  assert.match(gdocs(['brushes', 'pack', wrong, '--id', 'wrong', '--version', '1.0.0', '--min-app', 'x', ...base]).stderr, /minApp.*1\.2\.3/)
  assert.match(gdocs(['brushes', 'pack', wrong, '--id', 'other', '--version', '1.0.0', ...base]).stderr, /must be the name of the folder/)
  assert.equal(fs.existsSync(wrong), false)

  // an id that climbs out of the folder writes nothing anywhere
  const inner = folderOf('inner')
  const escape = gdocs(['brushes', 'pack', inner, '--id', '../../x', '--version', '1.0.0', ...base])
  assert.notEqual(escape.code, 0)
  assert.match(escape.stderr, /letters, digits/)
  assert.equal(fs.existsSync(inner), false)
  assert.equal(fs.existsSync(path.resolve(inner, '..', '..', 'x.gbrush')), false)
  assert.equal(fs.existsSync(path.resolve(inner, '..', 'x.gbrush')), false)
})

test('the preview is the same bytes every time, with a generic font and no outside references', async () => {
  const { brushPreviewSvg } = await import('../src/core/brushPreview')
  const hostile: BrushDef = { id: 'evil-1', name: '<script>alert(1)</script> " onload="x" href="https://evil.test"', kind: 'calligraphic', nib: { angle: 0, roundness: 0.5 } }
  const defs = [ink, chalk, stamp, hostile]
  const a = brushPreviewSvg(defs)
  assert.equal(brushPreviewSvg(defs), a)
  assert.equal(brushPreviewSvg(JSON.parse(JSON.stringify(defs))), a)
  assert.match(a, /^<svg /)
  for (const b of [ink, chalk, stamp]) assert.ok(a.includes(`>${b.name}<`), `${b.name} is labeled`)
  assert.match(a, /font-family="sans-serif"/)
  assert.doesNotMatch(a, /&apos;/)
  assert.doesNotMatch(a, /<script/i)
  assert.doesNotMatch(a, /<image|<use/)
  assert.doesNotMatch(brushPreviewSvg([ink, chalk, stamp]), /href|url\(|@import/i)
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

  // a folder install never shows the preview, so an altered one still installs; a broken pack.json does not
  fs.writeFileSync(path.join(folder, 'preview.svg'), '<svg><script>1</script></svg>')
  ok(['brushes', 'remove', 'studio'])
  ok(['brushes', 'get', folder])
  assert.deepEqual((await installedPacks()).map(p => p.id), ['studio'])
  ok(['brushes', 'remove', 'studio'])
  const pj = fs.readFileSync(path.join(folder, 'pack.json'), 'utf8')
  fs.writeFileSync(path.join(folder, 'pack.json'), pj.replace('1.0.0', '1.0'))
  const refused = gdocs(['brushes', 'get', folder, '--json'])
  assert.notEqual(refused.code, 0)
  assert.match(JSON.parse(refused.stderr).error, /version/)
  assert.deepEqual((await installedPacks()), [])
  fs.writeFileSync(path.join(folder, 'pack.json'), pj)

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
  assert.match(errors, /Brush bad-1 has a problem./)
  assert.match(errors, /ink-1.*more than once/)
  assert.match(errors, /preview\.svg is missing/)

  const preview = (svg: string) => checkPackFolder(writePack('p', { 'pack.json': goodPack('p'), 'p.gbrush': { format: 1, brushes: [ink] }, 'preview.svg': svg }))
  const good = brushPreviewSvg([ink])
  const sneakyFirst = (svg: string) => svg.replace('<svg ', '<svg onload="x()" ')
  assert.deepEqual((await preview(good)).errors, [])
  const notDrawn = /preview\.svg is not the preview gauzzaDocs draws for these brushes\. Run gdocs brushes pack again\./
  for (const sneaky of [
    '<s:script xmlns:s="http://www.w3.org/2000/svg">1</s:script>', '<_x onclick="1"/>', '<?xml-stylesheet href="https://x.test/a.css"?>',
    '<set attributeName="href" to="javascript:1"/>', '<foreignObject><img src="https://x.test/a.png"/></foreignObject>',
    '<style>@im&#112;ort "https://x.test/a.css"; a{b:ur\\6c(https://x.test/a.png)}</style>', '<!DOCTYPE svg [<!ENTITY a "b">]>'
  ]) assert.match((await preview(good.replace('</svg>', sneaky + '</svg>'))).errors.join('\n'), notDrawn, sneaky)
  assert.match((await preview(sneakyFirst(good))).errors.join('\n'), notDrawn)
  // folder installs skip the preview, but its size limit still applies
  const loose = writePack('t', { 'pack.json': goodPack('t'), 't.gbrush': { format: 1, brushes: [ink] }, 'preview.svg': '<svg><script>1</script></svg>' })
  assert.deepEqual((await checkPackFolder(loose, { preview: 'ignore' })).errors, [])
  assert.match((await checkPackFolder(loose)).errors.join('\n'), notDrawn)
  fs.writeFileSync(path.join(loose, 'preview.svg'), ' '.repeat(512 * 1024 + 1))
  assert.match((await checkPackFolder(loose, { preview: 'ignore' })).errors.join('\n'), /512 KB/)
  // a link in place of a file is refused
  const linked = writePack('u', { 'pack.json': goodPack('u'), 'u.gbrush': { format: 1, brushes: [ink] } })
  fs.writeFileSync(path.join(work, 'real.svg'), good)
  try { fs.symlinkSync(path.join(work, 'real.svg'), path.join(linked, 'preview.svg')) } catch { /* no permission to link here */ }
  if (fs.existsSync(path.join(linked, 'preview.svg'))) assert.match((await checkPackFolder(linked)).errors.join('\n'), /not a link/)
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

test('a pack using bristle-curve or load needs minApp 0.5.0', async () => {
  const { checkPackFolder } = await import('../src/core/brushPacks')
  const { brushNeedsApp } = await import('../src/shared/design/brushes')
  const { brushPreviewSvg } = await import('../src/core/brushPreview')
  const flat: BrushDef = { id: 'flat-1', name: 'Flat', kind: 'bristle-curve', bristle: { density: 0.7 } }
  const loaded: BrushDef = { ...chalk, id: 'loaded-1', name: 'Loaded chalk', load: { ridges: 0.4, grooves: 0.3 } }
  assert.equal(brushNeedsApp(flat), '0.5.0')
  assert.equal(brushNeedsApp(loaded), '0.5.0')
  assert.equal(brushNeedsApp(chalk), undefined)

  // a hand-made pack that leaves minApp out, or names an older one, is refused with the brush named
  const folder = (minApp?: string) => writePack('p', {
    'pack.json': { ...goodPack('p'), ...(minApp ? { minApp } : {}) }, 'p.gbrush': { format: 1, brushes: [chalk, flat, loaded] }, 'preview.svg': brushPreviewSvg([chalk, flat, loaded])
  })
  assert.deepEqual((await checkPackFolder(folder())).errors, ['Flat needs minApp 0.5.0 or later.', 'Loaded chalk needs minApp 0.5.0 or later.'])
  assert.deepEqual((await checkPackFolder(folder('0.4.0'))).errors, ['Flat needs minApp 0.5.0 or later.', 'Loaded chalk needs minApp 0.5.0 or later.'])
  assert.deepEqual((await checkPackFolder(folder('0.5.0'))).errors, [])
  assert.deepEqual((await checkPackFolder(folder('0.6.0'))).errors, [])

  // brushes pack fills minApp, and keeps a higher one
  ok(['brushes', 'add', '-'], JSON.stringify({ format: 1, brushes: [chalk, flat] }))
  const made = (min?: string) => {
    const dir = folderOf('studio')
    ok(['brushes', 'pack', dir, ...meta('studio'), '--brushes', 'chalk-1,flat-1', ...(min ? ['--min-app', min] : [])])
    return JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8')).minApp
  }
  assert.equal(made(), '0.5.0')
  assert.equal(made('0.9.0'), '0.9.0')
  assert.equal(made('0.1.0'), '0.5.0')
  // a pack of plain brushes still names no app
  const plain = folderOf('plain')
  ok(['brushes', 'pack', plain, ...meta('plain'), '--brushes', 'chalk-1'])
  assert.equal('minApp' in JSON.parse(fs.readFileSync(path.join(plain, 'pack.json'), 'utf8')), false)
})
