import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import type { AgentOp } from '../src/shared/types'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { designZipBytes, readDesignZip } from '../src/core/formats/design'

// The real CLI, bundled and run as a process against a throwaway app data folder: no app is running there, so every
// command works on the file on disk.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-design-cli-home-'))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-design-cli-work-'))
// inside the project, so the bundle's bare imports resolve from our node_modules
const cliDir = fs.mkdtempSync(path.resolve('test', '.cli-design-'))
const cli = path.join(cliDir, 'gdocs.mjs')

before(async () => {
  const { build } = await import('esbuild')
  await build({ entryPoints: ['src/cli/index.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', outfile: cli, logLevel: 'silent' })
})
after(() => {
  for (const dir of [work, home, cliDir]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

interface Run { code: number; stdout: string; stderr: string }
function gdocs(args: string[], stdin?: string): Run {
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: work,
    input: stdin ?? '',
    encoding: 'utf8',
    env: { ...process.env, GAUZZADOCS_HOME: home, GDOCS_AGENT: '' }
  })
  return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr }
}
/** Runs a command that must succeed and gives its output. */
function ok(args: string[], stdin?: string): string {
  const r = gdocs(args, stdin)
  assert.equal(r.code, 0, `gdocs ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout
}
/** A new design of this size in the work folder. */
const newDesign = (name: string, size = 'logo'): string => ok(['new', 'design', name, '--size', size, '--dir', work, '--no-open']).trim()
/** The layer lines `design read --json` gives. */
const layerLines = (file: string): string[] => (JSON.parse(ok(['design', 'read', file, '--json'])) as { layers: string[] }).layers
const idOf = (line: string): string => line.trim().split('  ')[0]

test('a large reference travels to the app by path and materializes as image bytes', async () => {
  const { Command } = await import('commander')
  const { registerDesignCommands } = await import('../src/cli/design')
  const { referenceFileOp } = await import('../src/core/design/imageFile')
  const file = path.join(work, 'large-reference.png')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  fs.writeFileSync(file, png)
  fs.truncateSync(file, 49 * 1024 * 1024)
  const program = new Command()
  const sent: AgentOp[] = []
  registerDesignCommands(program, {
    json: () => true, out: () => {}, agent: () => 'Test', input: () => '',
    run: async (_file, op) => { sent.push(op); return {} }
  })
  await program.parseAsync(['design', 'reference', 'study.gdesign', '--image', file, '--placement', 'beneath'], { from: 'user' })
  assert.equal(sent.length, 1)
  const [received] = sent
  assert.equal(received.imagePath, file)
  assert.ok(JSON.stringify(received).length < 1024)
  const imported = referenceFileOp(received)
  assert.equal(imported.imagePath, undefined)
  assert.ok(imported.data instanceof Uint8Array)
  assert.deepEqual(Buffer.from(imported.data.subarray(0, png.length)), png)
  assert.equal(imported.data.length, fs.statSync(file).size)
})

test('design reference attaches a locked image, moves it beneath the art, and removes it', async () => {
  const file = newDesign('Reference')
  const image = path.join(work, 'reference.png')
  fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  ok(['design', 'reference', file, '--image', image])
  const read = () => JSON.parse(ok(['design', 'read', file, '--json']))
  assert.deepEqual(read().layers, [])
  assert.equal(read().artboards[0].reference.placement, 'beside')
  ok(['design', 'reference', file, '--placement', 'beneath', '--opacity', '0.5'])
  assert.equal(read().artboards[0].reference.opacity, 0.5)
  const exported = path.join(work, 'reference-art.svg')
  ok(['design', 'export', file, '--format', 'svg', '--out', exported])
  assert.doesNotMatch(fs.readFileSync(exported, 'utf8'), /<image/)
  ok(['design', 'reference', file, '--remove'])
  const final = await readDesignZip(fs.readFileSync(file))
  assert.equal(final.design.artboards[0].reference, undefined)
  assert.deepEqual(final.assets, {})
})

test('design kit marks a project kit, lists its items, and unmarks it', async () => {
  const kit = newDesign('Brand kit')
  const poster = newDesign('Brand poster')
  ok(['projects', 'add', work, '--name', 'Workshop'])
  ok(['design', 'style', kit, '--color', 'Brand=#1a73e8'])
  ok(['design', 'add', kit, '--type', 'rect', '--name', 'Badge'])
  ok(['design', 'component', kit, '--layers', 'Badge', '--name', 'Card'])
  const legacy = await readDesignZip(fs.readFileSync(kit))
  delete legacy.design.styles.colors[0].id
  fs.writeFileSync(kit, await designZipBytes(legacy))
  assert.match(ok(['design', 'kit', kit]), /Workshop/)
  const projects = () => JSON.parse(ok(['projects', 'list', '--json'])) as { kit?: { id: string; path: string } }[]
  assert.equal(projects()[0].kit?.id, legacy.design.id)
  const saved = (await readDesignZip(fs.readFileSync(kit))).design
  assert.ok(saved.styles.colors[0].id)
  const listed = ok(['design', 'kit', poster, '--list'])
  assert.match(listed, /Brand/)
  assert.match(listed, /Card/)
  ok(['design', 'kit', kit, '--off'])
  assert.equal(projects()[0].kit, undefined)
})

test('design animate records a text effect and a zero opacity key', async () => {
  const file = newDesign('Animated')
  ok(['design', 'add', file, '--type', 'text', '--name', 'Title', '--text', 'Hello world'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Box'])
  // Distinct authors keep the offline versions from folding together.
  ok(['design', 'animate', file, '--layer', 'Title', '--effect', 'rise', '--by', 'word', '--agent', 'Title demo'])
  ok(['design', 'animate', file, '--layer', 'Box', '--at', '1', '--prop', 'opacity', '--value', '0', '--agent', 'Box demo'])
  ok(['design', 'timeline', file, '--duration', '4', '--fps', '24', '--loop', 'off'])
  const [board] = (await readDesignZip(fs.readFileSync(file))).design.artboards
  assert.deepEqual(board.layers[0].timing?.text, { effect: 'rise', by: 'word' })
  assert.deepEqual(board.layers[1].timing?.tracks, [{ prop: 'opacity', keys: [{ at: 1, value: 0 }] }])
  assert.deepEqual(board.animation, { duration: 4, fps: 24, loop: false })
  const read = ok(['design', 'read', file])
  assert.match(read, /Title.*text rise by word/)
  assert.match(read, /Box.*1 keyframe/)
  const history = ok(['history', file])
  assert.equal(history.match(/Animated layers/g)?.length, 2)
  assert.equal(history.match(/Changed the timeline/g)?.length, 1)
  const bad = gdocs(['design', 'animate', file, '--layer', 'Box', '--at', '1', '--prop', 'skew', '--value', '0'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /--prop must be x, y, scale, rotation, opacity or fill/)
})

test('new design --size logo, add a text layer, then read shows it', () => {
  const file = newDesign('Logo')
  assert.ok(file.endsWith('.gdesign') && fs.existsSync(file), file)
  const added = ok(['design', 'add', file, '--type', 'text', '--text', 'Gauzza', '--name', 'Wordmark', '--size', '96'])
  const lines = layerLines(file)
  assert.equal(lines.length, 1)
  const id = idOf(lines[0])
  assert.match(added, new RegExp(id), 'the reply gives the new id')
  const read = ok(['design', 'read', file])
  assert.match(read, /^Artboards:\n {2}\S+ {2}Logo {2}1000x1000/)
  assert.match(read, new RegExp(`${id} {2}Wordmark {2}text {2}.*"Gauzza"`))
  assert.equal(ok(['read', file]), read, 'gdocs read prints the same lines')
})

test('apply - with 3 ops reports 3 ids', () => {
  const file = newDesign('Batch')
  const ops = [
    { op: 'add', type: 'rect', props: { name: 'Back', width: 1000, height: 1000, fill: '#112233' } },
    { op: 'add', type: 'ellipse', props: { name: 'Sun', x: 300, y: 300, width: 400, height: 400 } },
    { op: 'add', type: 'rect', props: { name: 'Bar', y: 900, width: 1000, height: 100 } }
  ]
  const out = ok(['design', 'apply', file, '-'], JSON.stringify(ops))
  const ids = layerLines(file).map(idOf)
  assert.equal(ids.length, 3)
  for (const id of ids) assert.match(out, new RegExp(id))
  const results = (JSON.parse(ok(['design', 'apply', file, '-', '--json'], JSON.stringify(ops))) as { results: { ids: string[] }[] }).results
  assert.equal(results.flatMap(r => r.ids).length, 3)
})

test('move --layer-ids reorders selected layers as one stable group', async () => {
  const file = newDesign('Arrange')
  ok(['design', 'apply', file, '-'], JSON.stringify(['A', 'B', 'C', 'D'].map(name => ({
    op: 'add', type: 'rect', props: { name }
  }))))
  const layersOf = async () => (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers
  const [, b, c] = await layersOf()
  const move = ['design', 'move', file, '--layer-ids', [c.id, b.id].join(','), '--to', 'forward']
  ok(move)
  assert.deepEqual((await layersOf()).map(layer => layer.name), ['A', 'D', 'B', 'C'])
  assert.match(ok(move), /Layer order is unchanged/)
})

test('boolean --op union combines two shapes offline, and mask then unmask a group', () => {
  const file = newDesign('Shapes')
  ok(['design', 'add', file, '--type', 'ellipse', '--name', 'Dot', '--x', '0', '--y', '0', '--w', '100', '--h', '100'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Bar', '--x', '50', '--y', '25', '--w', '150', '--h', '50'])
  const out = ok(['design', 'boolean', file, '--layers', 'Dot,Bar', '--op', 'union', '--name', 'Mark'])
  const lines = layerLines(file)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /Mark {2}path {2}0,0 200x100/)
  assert.match(out, new RegExp(`Combined them as ${idOf(lines[0])}\\.`))
  const bad = gdocs(['design', 'boolean', file, '--layers', 'Mark', '--op', 'union'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /Pick two or more shapes for a boolean\./)
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Fill', '--w', '300', '--h', '300'])
  ok(['design', 'move', file, '--layer', 'Fill', '--to', 'back'])
  ok(['design', 'mask', file, '--layers', 'Fill,Mark', '--name', 'Clip'])
  assert.match(layerLines(file)[0], /Clip {2}group .*clips to its first layer/)
  assert.match(ok(['design', 'unmask', file, '--layer', 'Clip']), /Released the mask/)
  assert.doesNotMatch(layerLines(file)[0], /clips/)
})

test('flip --axis y mirrors layers, a bad axis is refused, and set --radius takes four corners', async () => {
  const file = newDesign('Flip')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'A', '--x', '0', '--y', '0', '--w', '100', '--h', '50'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'B', '--x', '0', '--y', '100', '--w', '100', '--h', '50'])
  const out = ok(['design', 'flip', file, '--layers', 'A,B', '--axis', 'y'])
  const layersOf = async () => (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers
  const [a, b] = await layersOf()
  assert.deepEqual([a.scaleY, b.scaleY, a.y, b.y], [-1, -1, 100, 0])
  assert.match(out, new RegExp(`Flipped ${a.id} and ${b.id}\\.`))
  assert.match(layerLines(file)[0], /flipped vertically/)
  const bad = gdocs(['design', 'flip', file, '--layers', 'A', '--axis', 'z'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /--axis must be x or y/)
  ok(['design', 'set', file, '--layer', 'A', '--radius', '8 8 0 0'])
  const [r] = await layersOf()
  assert.deepEqual(r.radii, [8, 8, 0, 0])
  assert.equal(r.radius, undefined)
})

test('text-path puts text along a circle, and --props onPath takes it off again', async () => {
  const file = newDesign('Round')
  ok(['design', 'add', file, '--type', 'ellipse', '--name', 'Circle', '--x', '100', '--y', '100', '--w', '300', '--h', '300'])
  const out = ok(['design', 'text-path', file, '--layer', 'Circle', '--text', 'Round we go'])
  const lines = layerLines(file)
  assert.equal(lines.length, 1)
  const id = idOf(lines[0])
  assert.match(out, new RegExp(id))
  assert.match(lines[0], /text {2}.*"Round we go"/)
  assert.match(lines[0], /along a path/)
  const [t] = (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers as any[]
  // from the middle of the circle's bottom, so centered text sits on top (Ruling 23)
  assert.match(t.onPath.d, /^M150 300/)
  assert.equal(t.align, 'center')
  ok(['design', 'set', file, '--layer', id, '--props', '{"onPath":"none"}'])
  assert.doesNotMatch(layerLines(file)[0], /along a path/)
  const bad = gdocs(['design', 'text-path', file, '--layer', id])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /Text goes along a rectangle, an ellipse or a path\./)
})

test('design guide adds, moves, removes and clears guides, and refuses an axis it does not know', async () => {
  const file = newDesign('Guides')
  const boardOf = async () => (await readDesignZip(fs.readFileSync(file))).design.artboards[0]
  assert.match(ok(['design', 'guide', file, '--add', 'y:50']), /Added guide 0\./)
  assert.deepEqual((await boardOf()).guides, [{ axis: 'y', at: 50 }])
  ok(['design', 'guide', file, '--add', 'x:100'])
  assert.match(ok(['design', 'guide', file, '--move', '1:120']), /Moved guide 1\./)
  assert.deepEqual((await boardOf()).guides, [{ axis: 'y', at: 50 }, { axis: 'x', at: 120 }])
  assert.match(ok(['design', 'read', file]), /1000x1000, 2 guides/)
  assert.match(ok(['design', 'guide', file, '--remove', '0']), /Removed guide 0\./)
  assert.deepEqual((await boardOf()).guides, [{ axis: 'x', at: 120 }])
  assert.match(ok(['design', 'guide', file, '--clear']), /Cleared the guides\./)
  assert.equal((await boardOf()).guides, undefined)
  const bad = gdocs(['design', 'guide', file, '--add', 'q:1'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /--add takes x:<px> or y:<px>/)
  const none = gdocs(['design', 'guide', file])
  assert.notEqual(none.code, 0)
  assert.match(none.stderr, /Give one of --add, --move, --remove or --clear/)
})

test('design grid --columns 4,10,0 stores 4 columns, and --none takes the grid away', async () => {
  const file = newDesign('Grid')
  const gridOf = async () => (await readDesignZip(fs.readFileSync(file))).design.artboards[0].grid
  assert.match(ok(['design', 'grid', file, '--columns', '4,10,0']), /Set the layout grid\./)
  assert.deepEqual(await gridOf(), { columns: { count: 4, gutter: 10, margin: 0 } })
  ok(['design', 'grid', file, '--size', '8', '--rows', '2', '--color', '#0000ff22'])
  assert.deepEqual(await gridOf(), { columns: { count: 4, gutter: 10, margin: 0 }, size: 8, rows: { count: 2, gutter: 0, margin: 0 }, color: '#0000ff22' })
  assert.match(ok(['design', 'read', file]), /1000x1000, 8 px grid, grid 4 columns and 2 rows/)
  const bad = gdocs(['design', 'grid', file, '--columns', 'four'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /--columns takes <count>,<gutter>,<margin>/)
  assert.match(ok(['design', 'grid', file, '--none']), /Removed the layout grid\./)
  assert.equal(await gridOf(), undefined)
})

test('copy-style --from Red --layers Blue gives Blue the look of Red, and --style takes properties as JSON', async () => {
  const file = newDesign('Style')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Red', '--fill', '#ff0000', '--props', '{"shadows":[{"y":4,"blur":8},{"inner":true,"y":2,"blur":4}]}'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Blue', '--fill', '#0000ff'])
  const out = ok(['design', 'copy-style', file, '--from', 'Red', '--layers', 'Blue'])
  const layersOf = async () => (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers
  const [red, blue] = await layersOf()
  assert.deepEqual(blue.fill, { type: 'color', color: '#ff0000' })
  assert.deepEqual(blue.shadows, red.shadows)
  assert.match(out, new RegExp(`Pasted the style onto ${blue.id}\\.`))
  ok(['design', 'copy-style', file, '--style', '{"opacity":0.5}', '--layers', 'Blue'])
  assert.equal((await layersOf())[1].opacity, 0.5)
  const either = /Give either --from \(a layer\) or --style \(its properties\)/
  const neither = gdocs(['design', 'copy-style', file, '--layers', 'Blue'])
  assert.notEqual(neither.code, 0)
  assert.match(neither.stderr, either)
  const both = gdocs(['design', 'copy-style', file, '--from', 'Red', '--style', '{"opacity":0.5}', '--layers', 'Blue'])
  assert.notEqual(both.code, 0)
  assert.match(both.stderr, either)
})

test('svg --name Mark - with a script inside reports that it removed a script', () => {
  const file = newDesign('Mark')
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>alert(1)</script><circle cx="50" cy="50" r="40" fill="#336699"/></svg>'
  const out = ok(['design', 'svg', file, '--name', 'Mark', '-'], svg)
  assert.match(out, /removed a script/i)
  const [line] = layerLines(file)
  assert.match(line, /Mark {2}group/)
  assert.match(out, new RegExp(idOf(line)))
  // and back out again, cleaned
  const back = ok(['design', 'svg', file, '--get', 'Mark'])
  assert.match(back, /^<svg /)
  assert.match(back, /#336699/)
  assert.doesNotMatch(back, /script/)
})

test('diagram - with the line format prints the node ids', () => {
  const file = newDesign('Flow', 'letter')
  const text = 'node start: Start\nnode check: Check the order\nnode ship: Ship it\nstart -> check\ncheck -> ship: approved\n'
  const out = ok(['design', 'diagram', file, '--name', 'Orders', '-'], text)
  const ids = new Map(layerLines(file).map(l => [l.trim().split('  ')[1], idOf(l)]))
  for (const [node, label] of [['start', 'Start'], ['check', 'Check the order'], ['ship', 'Ship it']]) {
    const id = [...ids].find(([name]) => name === label)?.[1]
    assert.ok(id, `a layer named ${label}`)
    assert.match(out, new RegExp(`${node}\\s+${id}`), `${node} is printed with its layer id`)
  }
  // tidy lays the same diagram out again
  assert.equal(gdocs(['design', 'diagram', 'tidy', file, '--name', 'Orders']).code, 0)
})

test('export --format svg --out x.svg writes a file with inkscape:label', () => {
  const file = newDesign('Badge')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Plate', '--w', '400', '--h', '200', '--fill', '#ff6600'])
  const out = ok(['design', 'export', file, '--format', 'svg', '--out', 'x.svg'])
  const written = path.join(work, 'x.svg')
  assert.match(out, /x\.svg/)
  const svg = fs.readFileSync(written, 'utf8')
  assert.match(svg, /^<svg /)
  assert.match(svg, /inkscape:label="Plate"/)
  assert.match(svg, /width="1000" height="1000" viewBox="0 0 1000 1000"/)
  // without --out it goes beside the design; --width sizes the root and keeps the view box; --scale is for png only
  const beside = ok(['design', 'export', file, '--width', '250', '--scale', '3', '--format', 'svg']).trim()
  assert.equal(beside, path.join(work, 'Badge.svg'))
  assert.match(fs.readFileSync(beside, 'utf8'), /width="250" height="250" viewBox="0 0 1000 1000"/)
})

test('export names: one file per artboard as <name> <artboard>.svg, --artboard picks one, --out takes a folder', () => {
  const file = newDesign('Campaign', 'instagram')
  ok(['design', 'artboard', 'add', file, '--name', 'Story: v2/final?', '--size', 'story'])
  // several artboards: each one beside the design, named after it
  const both = ok(['design', 'export', file]).trim().split(/\r?\n/)
  assert.deepEqual(both, [path.join(work, 'Campaign Instagram post.svg'), path.join(work, 'Campaign Story v2 final.svg')])
  assert.equal(fs.existsSync(path.join(work, 'Campaign.svg')), false)
  assert.match(fs.readFileSync(both[1], 'utf8'), /width="1080" height="1920"/)
  // --artboard: that one only
  fs.rmSync(both[1])
  const one = ok(['design', 'export', file, '--artboard', 'Story: v2/final?']).trim()
  assert.equal(one, both[1])
  // --out a folder: the same names in it
  const into = fs.mkdtempSync(path.join(work, 'out-'))
  assert.deepEqual(ok(['design', 'export', file, '--out', into]).trim().split(/\r?\n/), both.map(b => path.join(into, path.basename(b))))
  // an --out ending in a separator is a folder, made when it isn't there
  const made = path.join(work, 'made-for-export')
  assert.deepEqual(ok(['design', 'export', file, '--out', 'made-for-export/']).trim().split(/\r?\n/), both.map(b => path.join(made, path.basename(b))))
  // --out a file or "-" needs one artboard
  for (const out of ['one.svg', '-']) {
    const r = gdocs(['design', 'export', file, '--out', out])
    assert.notEqual(r.code, 0)
    assert.equal(r.stderr.trim(), 'error: This design has 2 artboards. Pick one with --artboard, or give --out a folder.')
  }
  assert.equal(fs.existsSync(path.join(work, 'one.svg')), false)
  assert.match(ok(['design', 'export', file, '--artboard', 'Instagram post', '--out', '-']), /^<svg [^>]*width="1080" height="1080"/)
  // one artboard: <name>.svg
  const solo = newDesign('Solo')
  assert.equal(ok(['design', 'export', solo]).trim(), path.join(work, 'Solo.svg'))
})

test('export prints what SVG cannot hold to stderr, and the path alone to stdout', () => {
  const file = newDesign('Blend')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Glow', '--props', '{"blend":"multiply"}'])
  const r = gdocs(['design', 'export', file])
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.stdout.trim(), path.join(work, 'Blend.svg'))
  assert.match(r.stderr, /Blend modes may be flattened by tools other than browsers and Inkscape\./)
})

test('reads never wait on or touch a lock another writer holds: svg --get, export and info', () => {
  const file = newDesign('Locked')
  ok(['design', 'svg', file, '--name', 'Mark', '-'], '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#123456"/></svg>')
  // a fresh lock from a live program (this test's own process): a writer would wait up to a minute for it
  const lock = `${file}.lock`
  const held = JSON.stringify({ pid: process.pid, at: Date.now() })
  fs.writeFileSync(lock, held)
  const stamp = fs.statSync(lock).mtimeMs
  try {
    const t0 = Date.now()
    assert.match(ok(['design', 'svg', file, '--get', 'Mark']), /#123456/)
    assert.match(ok(['design', 'export', file, '--out', '-']), /inkscape:label="Mark"/)
    assert.equal((JSON.parse(ok(['info', file, '--json'])) as { layers: number }).layers, 2)
    assert.ok(Date.now() - t0 < 20_000, 'no read waited for the lock')
    assert.equal(fs.readFileSync(lock, 'utf8'), held, 'the lock is as its writer left it')
    assert.equal(fs.statSync(lock).mtimeMs, stamp)
  } finally {
    fs.rmSync(lock, { force: true })
  }
})

test('export --format png fails without the app with the Global Constraints message', () => {
  const file = newDesign('Poster', 'instagram')
  const r = gdocs(['design', 'export', file, '--format', 'png'])
  assert.notEqual(r.code, 0)
  assert.equal(r.stderr.trim(), 'error: Start gauzzaDocs to render designs. Editing and SVG export work without it.')
  assert.equal(fs.existsSync(path.join(work, 'Poster.png')), false)
})

test('design compact needs the app and changes nothing without it', () => {
  const file = newDesign('Painting', 'instagram')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Under'])
  const before = fs.readFileSync(file)
  for (const more of [[], ['--dry-run'], ['--layer', 'Under']]) {
    const r = gdocs(['design', 'compact', file, ...more])
    assert.notEqual(r.code, 0)
    assert.equal(r.stderr.trim(), 'error: Start gauzzaDocs to render designs. Editing and SVG export work without it.')
  }
  const json = gdocs(['design', 'compact', file, '--json'])
  assert.notEqual(json.code, 0)
  assert.deepEqual(JSON.parse(json.stderr.trim()), { error: 'Start gauzzaDocs to render designs. Editing and SVG export work without it.' })
  assert.deepEqual(fs.readFileSync(file), before)
  assert.match(ok(['design', 'compact', '--help']), /delete layers nobody can see, still or at any moment of an animation/)
})

test('export --format pdf needs the app; --outlines and --live-text choose how SVG text is drawn', () => {
  const file = newDesign('Flyer', 'instagram')
  const r = gdocs(['design', 'export', file, '--format', 'pdf'])
  assert.notEqual(r.code, 0)
  assert.equal(r.stderr.trim(), 'error: Start gauzzaDocs to render designs. Editing and SVG export work without it.')
  assert.equal(fs.existsSync(path.join(work, 'Flyer.pdf')), false)
  ok(['design', 'add', file, '--type', 'text', '--name', 'Title', '--text', 'Sale', '--font', 'Liberation Sans'])
  const svg = (...more: string[]) => fs.readFileSync(ok(['design', 'export', file, ...more]).trim(), 'utf8')
  assert.match(svg(), /<text/)
  assert.doesNotMatch(svg('--outlines'), /<text/)
  // a logo outlines its text unless --live-text
  const logo = newDesign('Mark', 'logo')
  ok(['design', 'add', logo, '--type', 'text', '--name', 'Word', '--text', 'Acme', '--font', 'Liberation Sans'])
  const logoSvg = (...more: string[]) => fs.readFileSync(ok(['design', 'export', logo, ...more]).trim(), 'utf8')
  assert.doesNotMatch(logoSvg(), /<text/)
  assert.match(logoSvg('--live-text'), /<text/)
  // design settings turns the logo's default off, saved in the file, and on again for any design
  assert.equal(ok(['design', 'settings', logo, '--text-as-outlines', 'off']).trim(), 'Text as outlines is off.')
  assert.match(logoSvg(), /<text/)
  ok(['design', 'settings', file, '--text-as-outlines', 'on'])
  assert.doesNotMatch(svg(), /<text/)
  const bad = gdocs(['design', 'settings', file, '--text-as-outlines', 'maybe'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /--text-as-outlines must be on or off/)
  const both = gdocs(['design', 'export', file, '--outlines', '--live-text'])
  assert.notEqual(both.code, 0)
  assert.match(both.stderr, /Use --outlines or --live-text, not both\./)
})

test('a bad --layer lists the choices', () => {
  const file = newDesign('Choices')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Box'])
  ok(['design', 'add', file, '--type', 'ellipse', '--name', 'Dot'])
  const [box, dot] = layerLines(file).map(idOf)
  const r = gdocs(['design', 'set', file, '--layer', 'Nope', '--x', '5'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /No layer "Nope" on Logo/)
  assert.match(r.stderr, new RegExp(`Box \\(${box}\\)`))
  assert.match(r.stderr, new RegExp(`Dot \\(${dot}\\)`))
  // a name two layers share lists their ids
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Box'])
  const twice = gdocs(['design', 'delete', file, '--layer', 'Box'])
  assert.match(twice.stderr, new RegExp(`2 layers are named "Box": ${box}, \\S+`))
})

test('gdocs info works on a design', () => {
  const file = newDesign('Info')
  ok(['design', 'add', file, '--type', 'rect'])
  ok(['design', 'artboard', 'add', file, '--name', 'Second', '--size', '400x300'])
  const info = JSON.parse(ok(['info', file, '--json'])) as Record<string, unknown>
  assert.equal(info.kind, 'design')
  assert.equal(info.path, file)
  assert.equal(info.artboards, 2)
  assert.equal(info.layers, 1)
})

test('add --image and set --image place a picture from a file on disk, as does data "@file"', () => {
  const file = newDesign('Photo', 'instagram')
  const icon = path.resolve('resources/icon.png')
  const png = fs.readFileSync(icon)
  const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)]
  ok(['design', 'add', file, '--type', 'image', '--name', 'Photo', '--image', icon])
  const line = layerLines(file).find(l => l.split('  ')[1] === 'Photo') ?? ''
  assert.match(line, new RegExp(`  image  0,0 ${w}x${h}$`), 'it comes in at its own size')
  // a 1x1 picture in the work folder, by a relative path, over the first
  fs.writeFileSync(path.join(work, 'dot.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  ok(['design', 'set', file, '--layer', 'Photo', '--image', 'dot.png'])
  assert.match(layerLines(file)[0], /  image  0,0 1x1$/)
  ok(['design', 'add', file, '--type', 'image', '--name', 'Again', '--props', '{"data":"@dot.png","x":5}'])
  assert.match(layerLines(file)[1], /Again {2}image {2}5,0 1x1$/)
  const missing = gdocs(['design', 'add', file, '--type', 'image', '--image', 'nope.png'])
  assert.notEqual(missing.code, 0)
  assert.match(missing.stderr, /Can't read the image file nope\.png\./)
  fs.writeFileSync(path.join(work, 'not.png'), 'just text')
  assert.match(gdocs(['design', 'add', file, '--type', 'image', '--image', 'not.png']).stderr, /An image must be a PNG, JPEG, GIF or WebP/)
})

test('imageFile decides on a picture file from its size and first megabyte, never reading the whole of a big one', async () => {
  const { imageFile } = await import('../src/cli/design')
  const { IMAGE_FILE_TOO_LARGE, MAX_IMAGE_FILE } = await import('../src/shared/design/svgClean')
  assert.equal(MAX_IMAGE_FILE, 100 * 1024 * 1024)
  // a sparse file just over the limit, and one that says it is 9000x9000 with 2 MB of nothing after the header
  const huge = path.join(work, 'huge.png')
  const fd = fs.openSync(huge, 'w')
  fs.ftruncateSync(fd, MAX_IMAGE_FILE + 1024 * 1024)
  fs.closeSync(fd)
  const header = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header)
  header.writeUInt32BE(9000, 16)
  header.writeUInt32BE(9000, 20)
  const wide = path.join(work, 'wide.png')
  fs.writeFileSync(wide, Buffer.concat([header, Buffer.alloc(2 * 1024 * 1024)]))
  const small = path.join(work, 'small.png')
  fs.writeFileSync(small, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))

  const real = fs.readFileSync
  let wholeReads = 0
  ;(fs as { readFileSync: unknown }).readFileSync = () => {
    wholeReads++
    throw new Error('read the whole file')
  }
  try {
    assert.throws(() => imageFile(huge), { message: IMAGE_FILE_TOO_LARGE })
    assert.throws(() => imageFile(wide), { message: "Images over 50 megapixels can't be placed." })
    assert.equal(wholeReads, 0, 'neither was read whole')
  } finally {
    ;(fs as { readFileSync: unknown }).readFileSync = real
  }
  // a small good picture is still read and sent whole
  assert.match(imageFile(small), /^data:;base64,iVBORw0KGgo/)
  assert.throws(() => imageFile(path.join(work, 'nope.png')), /Can't read the image file/)
  assert.equal(IMAGE_FILE_TOO_LARGE, "Pictures over 100 MB can't be placed.")
})

test('component makes a component from layers, then detach, rename and delete it', () => {
  const file = newDesign('Parts')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'A', '--x', '0', '--y', '0', '--w', '50', '--h', '50'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'B', '--x', '60', '--y', '0', '--w', '50', '--h', '50'])
  assert.match(ok(['design', 'component', file, '--layers', 'A,B', '--name', 'Pair']), /Made component/)
  const lines = layerLines(file)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /Pair {2}instance/)
  assert.match(ok(['design', 'component', 'rename', file, '--component', 'Pair', '--name', 'Duo']), /Renamed component/)
  const bad = gdocs(['design', 'component', 'delete', file, '--component', 'Duo'])
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /Instances use the component "Duo"/)
  assert.match(ok(['design', 'component', 'detach', file, '--layer', 'Pair']), /Detached it as group/)
  assert.match(layerLines(file)[0], /Pair {2}group/)
  assert.match(ok(['design', 'component', 'delete', file, '--component', 'Duo']), /Deleted component/)
  // "create" is an action word too
  ok(['design', 'add', file, '--type', 'rect', '--name', 'C', '--x', '0', '--y', '100', '--w', '50', '--h', '50'])
  assert.match(ok(['design', 'component', 'create', file, '--layers', 'C', '--name', 'Solo']), /Made component/)
  const noName = gdocs(['design', 'component', 'rename', file, '--component', 'Solo'])
  assert.notEqual(noName.code, 0)
  assert.match(noName.stderr, /needs --name/)
})

test('align --to artboard --together moves the layers by one shift, and --to-artboard still works', async () => {
  const file = newDesign('Together')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'A', '--x', '0', '--y', '0', '--w', '100', '--h', '100'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'B', '--x', '0', '--y', '200', '--w', '100', '--h', '100'])
  const layersOf = async () => (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers
  ok(['design', 'align', file, '--layers', 'A,B', '--edge', 'middle', '--to', 'artboard', '--together'])
  const [a, b] = await layersOf()
  // the block runs 0 to 300 on a 1000 tall artboard: both move down by 350
  assert.deepEqual([a.y, b.y], [350, 550])
  ok(['design', 'align', file, '--layers', 'A', '--edge', 'left', '--to-artboard'])
  const bad = gdocs(['design', 'align', file, '--layers', 'A', '--edge', 'left', '--to', 'moon'])
  assert.notEqual(bad.code, 0)
})

test('design to-path changes a named shape in place and records the conversion in history', () => {
  const file = newDesign('Convert')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Box'])
  const id = idOf(layerLines(file)[0])
  ok(['design', 'to-path', file, '--layers', 'Box'])
  assert.match(ok(['design', 'read', file]), new RegExp(`${id}  Box  path  `))
  const history = ok(['history', file])
  assert.equal(history.match(/Converted to paths/g)?.length, 1)
})

test('design set --layer-ids changes opacity, blend, visibility and locks on the named ids', async () => {
  const file = newDesign('Layer appearance')
  const first = ok(['design', 'add', file, '--type', 'rect', '--name', 'First']).match(/Added (\w+)/)?.[1]
  const second = ok(['design', 'add', file, '--type', 'rect', '--name', 'Second']).match(/Added (\w+)/)?.[1]
  assert.ok(first && second)
  ok(['design', 'set', file, '--layer-ids', `${first},${second}`, '--props', '{"opacity":0.35,"blend":"color-burn","visible":false,"locked":true}'])
  const layers = (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers
  assert.deepEqual(layers.map(l => [l.opacity, l.blend, l.visible, l.locked]), [
    [0.35, 'color-burn', false, true], [0.35, 'color-burn', false, true]
  ])
})

test('design mask --mode luminance stores brightness mode', async () => {
  const file = newDesign('Soft mask')
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Fade'])
  ok(['design', 'add', file, '--type', 'rect', '--name', 'Photo'])
  ok(['design', 'mask', file, '--layers', 'Photo,Fade', '--mode', 'luminance'])
  const [layer] = (await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers
  assert.equal(layer.type, 'group')
  assert.equal(layer.maskMode, 'luminance')
})

/** Puts a brush in the CLI's own library the way an installed pack does: one file per brush, labeled with the pack. */
function libraryBrush(def: { id: string; [key: string]: unknown }, pack?: object): void {
  fs.mkdirSync(path.join(home, 'brushes'), { recursive: true })
  fs.writeFileSync(path.join(home, 'brushes', def.id + '.gbrush'), JSON.stringify({ format: 1, brushes: [def], ...(pack ? { pack } : {}) }))
}
const oil = { id: 'oil-filbert', name: 'Oil filbert', kind: 'art', art: { d: 'M0 5L50 0L100 5L50 10Z', width: 100, height: 10 } }

test('design brush --list shows library and pack brushes', () => {
  const file = newDesign('Library list')
  libraryBrush(oil, { id: 'oil', name: 'Oil pack', version: '1.0.0', source: 'local' })
  libraryBrush({ id: 'my-ink', name: 'My ink', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } })
  const human = ok(['design', 'brush', file, '--list']).split('\n')
  assert.ok(human.includes('  oil-filbert  Oil filbert (library, Oil pack 1.0.0)'), human.join('\n'))
  assert.ok(human.includes('  my-ink  My ink (library)'))
  assert.ok(human.indexOf('  oil-filbert  Oil filbert (library, Oil pack 1.0.0)') > human.findIndex(line => line.includes('(built-in)')))
  const { brushes } = JSON.parse(ok(['design', 'brush', file, '--list', '--json']))
  const entry = (id: string) => brushes.find((b: { id: string }) => b.id === id)
  assert.equal(entry('taper').source, 'builtin')
  assert.deepEqual(entry('oil-filbert').pack, { id: 'oil', name: 'Oil pack', version: '1.0.0', source: 'local' })
  assert.equal(entry('oil-filbert').source, 'library')
  assert.equal(entry('my-ink').pack, undefined)
})

test('design set with a library brush id copies it into the file; plain runs leave the library alone', async () => {
  libraryBrush(oil)
  const file = newDesign('Library use')
  ok(['design', 'add', file, '--type', 'path', '--name', 'Line', '--props', '{"d":"M0 0L10 10"}'])
  ok(['design', 'set', file, '--layer', 'Line', '--brush', 'oil-filbert'])
  const design = (await readDesignZip(fs.readFileSync(file))).design
  assert.equal(design.brushes?.[0].id, 'oil-filbert')
  assert.deepEqual(design.brushes?.[0].art, oil.art)
  // a pasted style can name a library brush too
  const other = newDesign('Library paste')
  ok(['design', 'add', other, '--type', 'path', '--name', 'Line', '--props', '{"d":"M0 0L10 10"}'])
  ok(['design', 'apply', other, JSON.stringify([{ op: 'pasteStyle', layers: 'Line', style: { brush: 'oil-filbert' } }])])
  assert.equal((await readDesignZip(fs.readFileSync(other))).design.brushes?.[0].id, 'oil-filbert')
  // the library is only read when an id isn't a stock or design brush: an unreadable folder doesn't stop a plain run
  const brushes = path.join(home, 'brushes')
  fs.rmSync(brushes, { recursive: true, force: true })
  fs.writeFileSync(brushes, 'not a folder')
  try {
    ok(['design', 'set', file, '--layer', 'Line', '--brush', 'taper'])
    const missing = gdocs(['design', 'set', file, '--layer', 'Line', '--brush', 'nowhere'])
    assert.notEqual(missing.code, 0)
    assert.match(missing.stderr, /No brush "nowhere"/)
    // a batch that adds its brush first still works with a library that can't be read
    const batch = [{ op: 'brush', action: 'add', def: { ...oil, id: 'own-brush' } }, { op: 'set', layer: 'Line', props: { brush: 'own-brush' } }]
    ok(['design', 'apply', file, JSON.stringify(batch)])
    assert.ok((await readDesignZip(fs.readFileSync(file))).design.brushes?.some(b => b.id === 'own-brush'))
  } finally {
    fs.rmSync(brushes, { force: true })
  }
})

test('design brush imports SVG and design set applies and clears the brush', async () => {
  const file = newDesign('Brush demo')
  fs.writeFileSync(path.join(work, 'leaf.svg'), '<svg viewBox="0 0 100 20"><path d="M0 10L100 0L100 20Z"/></svg>')
  ok(['design', 'brush', file, '--add', 'leaf.svg'])
  const { brushes } = JSON.parse(ok(['design', 'brush', file, '--list', '--json']))
  const brush = brushes.find((b: { name: string }) => b.name === 'leaf')
  assert.equal(brush.kind, 'art')
  ok(['design', 'add', file, '--type', 'path', '--name', 'Line', '--props', '{"d":"M0 0L10 10"}'])
  ok(['design', 'set', file, '--layer', 'Line', '--brush', brush.id])
  const saved = () => readDesignZip(fs.readFileSync(file))
  const applied = (await saved()).design
  assert.equal(applied.brushes?.[0].id, brush.id)
  const line = applied.artboards[0].layers[0]
  assert.equal(line.type, 'path')
  assert.equal(line.brush, brush.id)
  ok(['design', 'set', file, '--layer', 'Line', '--brush', 'none'])
  const cleared = (await saved()).design.artboards[0].layers[0]
  assert.equal(cleared.type, 'path')
  assert.equal(cleared.brush, undefined)
})
