import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import {
  BLEND_NOTE, FONTS_NOTE, MAX_PNG_PIXELS, MAX_PNG_SIDE, RENDER_NEEDS_APP, designImage, exportDesign, exportVideoDesign, exportTargets, replaceDetail, type ExportDeps
} from '../src/core/design/export'
import { withFfmpegFallback } from '../src/core/design/ffmpeg'
import { FFMPEG_HELP_URL, NO_MP4 } from '../src/shared/design/mp4'
import { insertFormat, insertFormats } from '../src/shared/design/insert'
import { designZipBytes } from '../src/core/formats/design'
import { runOffline } from '../src/core/ops'
import { type FontSource, fontsFor } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { designToSvg } from '../src/shared/design/render'
import { cleanSvg } from '../src/shared/design/svgClean'
import type { Design, DesignFile, Layer } from '../src/shared/design/types'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'
import type { AgentOp } from '../src/shared/types'
import { bestOf, wallMs } from './fixtures/timing'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-design-export-'))
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
let n = 0
/** A new empty folder for one test's files. */
const folder = (): string => fs.mkdtempSync(path.join(dir, `t${++n}-`))

/** The deps exportDesign gets in the app or the CLI, here over a design in memory (the ops measure with Liberation Sans). */
async function inMemory(file: DesignFile, extra: Partial<ExportDeps> = {}): Promise<ExportDeps & { ops: AgentOp[] }> {
  const services = { fonts: await fontsOf(file.design) }
  const ops: AgentOp[] = []
  return {
    ops,
    run: async op => {
      ops.push(op)
      return (await applyDesignOp(file, op, services)).result
    },
    ...extra
  }
}

/** Applies ops in turn and gives the file they make. */
async function build(file: DesignFile, ...ops: AgentOp[]): Promise<DesignFile> {
  const services = { fonts: await fontsOf(file.design), layout: undefined }
  let f = file
  for (const op of ops) f = (await applyDesignOp(f, op, services)).file ?? f
  return f
}

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const svgLayerOf = (id: string, svg: string, x = 0): Layer => ({ ...base, id, name: id, type: 'svg', svg, x, y: 0, width: 400, height: 400 })
/** A legal svg fragment drawing `count` elements (its root and a group among them). */
const fragment = (count: number, color: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g fill="${color}">${'<rect width="1" height="1"/>'.repeat(count - 2)}</g></svg>`
/** Element names in some SVG text. */
const elements = (svg: string): number => (svg.match(/<[A-Za-z]/g) ?? []).length

// ---------- Step 1: the brief's tests ----------

test('an export-mode SVG of a design with an imported svg layer holds no script, no on* handler and no http reference', async () => {
  const hostile =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="200" height="200" onload="alert(1)">' +
    '<script>alert(2)</script><defs><filter id="soft"><feGaussianBlur stdDeviation="2"/></filter></defs>' +
    '<g filter="url(#soft)" onclick="alert(3)"><rect width="100" height="100" fill="#3366cc"/>' +
    '<image href="http://example.com/x.png" width="10" height="10"/><a xlink:href="https://example.com"><circle r="5"/></a></g></svg>'
  let file: DesignFile = { design: newDesign('logo'), assets: {} }
  file = await build(file, { op: 'svg', svg: hostile, name: 'Mark' })
  assert.ok(JSON.stringify(file.design).includes('"type":"svg"'), 'the filtered group came in as an svg layer')
  // the file round trip: written, then exported from disk as the CLI does without the app
  const out = folder()
  const p = path.join(out, 'Mark.gdesign')
  fs.writeFileSync(p, await designZipBytes(file))
  const r = await exportDesign(p, { format: 'svg' }, { run: op => runOffline(p, op) })
  assert.deepEqual(r.files, [path.join(out, 'Mark.svg')])
  const svg = fs.readFileSync(r.files[0], 'utf8')
  assert.match(svg, /<filter /, 'the svg layer is inline')
  assert.doesNotMatch(svg, /<script/i)
  assert.doesNotMatch(svg, /\son\w+\s*=/i)
  // the namespaces are names, not references: anything else naming http is
  assert.doesNotMatch(svg.replace(/\sxmlns(:\w+)?="[^"]*"/g, ''), /http/i)
})

test('png: --scale 2 of an 8192 artboard passes; --width 20000 is refused with the limit', async () => {
  const file: DesignFile = { design: newDesign('8192x8192'), assets: {} }
  const drawn: { width: number; height: number; svg: string }[] = []
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const deps = await inMemory(file, {
    rasterize: async (svg, width, height) => {
      drawn.push({ svg, width, height })
      return png
    }
  })
  const out = folder()
  const p = path.join(out, 'Big.gdesign')
  const r = await exportDesign(p, { format: 'png', scale: 2 }, deps)
  assert.deepEqual(r.files, [path.join(out, 'Big.png')])
  assert.deepEqual(new Uint8Array(fs.readFileSync(r.files[0])), png)
  assert.deepEqual([drawn[0].width, drawn[0].height], [16384, 16384])
  assert.equal(MAX_PNG_SIDE, 16384)
  assert.equal(MAX_PNG_PIXELS, 16384 * 16384)
  // drawn as the editor draws it (raster mode), at the pixel size, over the artboard's own view box
  assert.match(drawn[0].svg, /^<svg [^>]*width="16384" height="16384" viewBox="0 0 8192 8192"/)
  await assert.rejects(exportDesign(p, { format: 'png', width: 20000 }, deps), /16,384 px per side.*20,000 x 20,000/)
  // a tall artboard at a modest width would still be too tall
  const tall = await build({ design: newDesign('100x8192'), assets: {} })
  await assert.rejects(exportDesign(p, { format: 'png', width: 1000 }, await inMemory(tall, { rasterize: async () => png })), /1,000 x 81,920/)
  assert.equal(drawn.length, 1, 'nothing past the limit was drawn')
})

test('the downgrade list for a design using multiply blend names the blend note', async () => {
  const file = await build(
    { design: newDesign('logo'), assets: {} },
    { op: 'add', type: 'rect', props: { name: 'Glow', width: 400, height: 400, fill: '#ff0066', blend: 'multiply' } }
  )
  const r = await exportDesign(path.join(folder(), 'Glow.gdesign'), { format: 'svg' }, await inMemory(file))
  assert.equal(BLEND_NOTE, 'Blend modes may be flattened by tools other than browsers and Inkscape.')
  assert.ok(r.downgrades.includes(BLEND_NOTE), r.downgrades.join('\n'))
  // a PNG holds the blend as the browser drew it
  const png = await exportDesign(path.join(folder(), 'Glow.gdesign'), { format: 'png' }, await inMemory(file, { rasterize: async () => new Uint8Array(4) }))
  assert.ok(!png.downgrades.includes(BLEND_NOTE))
})

// ---------- the rulings ----------

test('png needs the app: with nothing to draw it, the Global Constraints sentence', async () => {
  const file: DesignFile = { design: newDesign('logo'), assets: {} }
  await assert.rejects(exportDesign(path.join(folder(), 'X.gdesign'), { format: 'png' }, await inMemory(file)), { message: RENDER_NEEDS_APP })
  assert.equal(RENDER_NEEDS_APP, 'Start gauzzaDocs to render designs. Editing and SVG export work without it.')
})

test('file names: one artboard is <stem>, several are <stem> <artboard> each, --artboard picks one, --out a folder takes the names', async () => {
  const one = { design: newDesign('logo'), assets: {} }
  let out = folder()
  let r = await exportDesign(path.join(out, 'Solo.gdesign'), { format: 'svg' }, await inMemory(one))
  assert.deepEqual(r.files, [path.join(out, 'Solo.svg')])

  const two = await build(
    { design: newDesign('logo'), assets: {} },
    { op: 'artboard', action: 'rename', name: 'Front: v2' },
    { op: 'artboard', action: 'add', name: 'Back', size: '400x300' }
  )
  out = folder()
  const p = path.join(out, 'Card.gdesign')
  r = await exportDesign(p, { format: 'svg' }, await inMemory(two))
  assert.deepEqual(r.files, [path.join(out, 'Card Front v2.svg'), path.join(out, 'Card Back.svg')])
  assert.match(fs.readFileSync(r.files[1], 'utf8'), /width="400" height="300"/)
  // --artboard: that one, named after it
  r = await exportDesign(p, { format: 'svg', artboard: 'Back', out: undefined }, await inMemory(two))
  assert.deepEqual(r.files, [path.join(out, 'Card Back.svg')])
  // --out a folder: the same names in it
  const into = folder()
  r = await exportDesign(p, { format: 'svg', out: into }, await inMemory(two))
  assert.deepEqual(r.files, [path.join(into, 'Card Front v2.svg'), path.join(into, 'Card Back.svg')])
  // --out a file: only for one artboard
  const refusal = 'This design has 2 artboards. Pick one with --artboard, or give --out a folder.'
  const deps = await inMemory(two)
  await assert.rejects(exportDesign(p, { format: 'svg', out: path.join(into, 'x.svg') }, deps), { message: refusal })
  await assert.rejects(exportDesign(p, { format: 'svg', out: '-' }, deps), { message: refusal })
  assert.equal(fs.existsSync(path.join(into, 'x.svg')), false)
  r = await exportDesign(p, { format: 'svg', artboard: 'Back', out: path.join(into, 'x.svg') }, await inMemory(two))
  assert.deepEqual(r.files, [path.join(into, 'x.svg')])
  // --out - prints one artboard's SVG and writes nothing
  r = await exportDesign(p, { format: 'svg', artboard: 'Back', out: '-' }, await inMemory(two))
  assert.deepEqual(r.files, [])
  assert.match(r.content ?? '', /^<svg [^>]*width="400" height="300"/)
  // names that come out the same once made safe for a file, and a name with nothing left, fall back to the id
  const clash = await build(
    { design: newDesign('logo'), assets: {} },
    { op: 'artboard', action: 'rename', name: 'A/B' },
    { op: 'artboard', action: 'add', name: 'A:B' },
    { op: 'artboard', action: 'add', name: '???' }
  )
  out = folder()
  r = await exportDesign(path.join(out, 'Z.gdesign'), { format: 'svg' }, await inMemory(clash))
  const ids = clash.design.artboards.map(a => a.id)
  assert.deepEqual(r.files, [path.join(out, 'Z A B.svg'), path.join(out, `Z A B ${ids[1]}.svg`), path.join(out, `Z ${ids[2]}.svg`)])
})

test('every svg export is cleaned, with room for each svg layer: two legal 30,000 element layers export, and svg --get of their group works', async () => {
  const design = newDesign('1000x1000')
  const group: Layer = {
    ...base, id: 'pair', name: 'Pair', type: 'group', x: 0, y: 0, width: 800, height: 400,
    children: [svgLayerOf('left', fragment(30_000, '#112233')), svgLayerOf('right', fragment(30_000, '#445566'), 400)]
  }
  design.artboards[0].layers.push(group)
  const file: DesignFile = { design, assets: {} }
  const fonts = await fontsOf(design)
  // one cleaning at the outside limits would refuse the drawing
  const raw = designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  assert.ok(elements(raw) > 60_000)
  assert.throws(() => cleanSvg(raw), /too many elements \(over 50,000\)/)
  await bestOf('exporting two 30,000 element layers', 10_000, () => wallMs(async () => {
    const r = await exportDesign(path.join(folder(), 'Pair.gdesign'), { format: 'svg' }, await inMemory(file))
    const svg = fs.readFileSync(r.files[0], 'utf8')
    assert.ok(elements(svg) > 60_000)
    assert.deepEqual(r.leftOut, [])
    const got = (await applyDesignOp(file, { op: 'svg', get: 'Pair' }, { fonts })).result as { svg: string }
    assert.ok(elements(got.svg) > 60_000)
    const whole = (await applyDesignOp(file, { op: 'svg', get: true }, { fonts })).result as { svg: string }
    assert.ok(elements(whole.svg) > 60_000)
  }))
})

/** Every file in a folder, with its bytes. */
const snapshot = (dir: string): Record<string, string> =>
  Object.fromEntries(fs.readdirSync(dir).map(f => [f, fs.readFileSync(path.join(dir, f)).toString('base64')]))

test('a refused or failed export writes nothing and leaves an export already there as it was', async () => {
  const two = await build(
    { design: newDesign('1000x1000'), assets: {} },
    { op: 'artboard', action: 'rename', name: 'A' },
    { op: 'artboard', action: 'add', name: 'B', size: '100x8192' }
  )
  const out = folder()
  const p = path.join(out, 'X.gdesign')
  fs.writeFileSync(path.join(out, 'X A.png'), 'the export from before')
  fs.writeFileSync(path.join(out, 'X A.svg'), 'the export from before')
  const before = snapshot(out)
  // the second artboard past the PNG limit: refused before anything is drawn
  let drawn = 0
  const png = { rasterize: async () => (drawn++, new Uint8Array(4)) }
  await assert.rejects(exportDesign(p, { format: 'png', width: 1000 }, await inMemory(two, png)), /16,384 px per side.*1,000 x 81,920/)
  assert.equal(drawn, 0)
  assert.deepEqual(snapshot(out), before)
  // the second artboard's drawing fails, after the first was made
  const failing = await inMemory(two, { rasterize: async (_svg, w) => (w === 100 ? Promise.reject(new Error('no memory')) : new Uint8Array(4)) })
  await assert.rejects(exportDesign(p, { format: 'png' }, failing), /no memory/)
  assert.deepEqual(snapshot(out), before)
  // the second artboard's SVG can't be cleaned
  const deps = await inMemory(two)
  const run = deps.run
  deps.run = async op => {
    const r = (await run(op)) as Record<string, unknown>
    return op.artboard === two.design.artboards[1].id && !op.plan ? { ...r, svg: '<html>not svg</html>' } : r
  }
  await assert.rejects(exportDesign(p, { format: 'svg' }, deps), /not an SVG/)
  assert.deepEqual(snapshot(out), before)
  // and one that works replaces the old file whole, leaving nothing else behind
  const r = await exportDesign(p, { format: 'svg' }, await inMemory(two))
  assert.deepEqual(r.files, [path.join(out, 'X A.svg'), path.join(out, 'X B.svg')])
  assert.deepEqual(fs.readdirSync(out).sort(), ['X A.png', 'X A.svg', 'X B.svg'])
  assert.match(fs.readFileSync(path.join(out, 'X A.svg'), 'utf8'), /^<svg /)
})

test('--out ending in a path separator is a folder, made when it is not there', async () => {
  const two = await build({ design: newDesign('logo'), assets: {} }, { op: 'artboard', action: 'add', name: 'Back', size: '400x300' })
  const base = folder()
  const into = path.join(base, 'made', 'here') + path.sep
  const r = await exportDesign(path.join(base, 'Card.gdesign'), { format: 'svg', out: into }, await inMemory(two))
  assert.deepEqual(r.files, [path.join(base, 'made', 'here', 'Card Logo.svg'), path.join(base, 'made', 'here', 'Card Back.svg')])
  const one = path.join(base, 'solo') + '/'
  const s = await exportDesign(path.join(base, 'Solo.gdesign'), { format: 'svg', out: one }, await inMemory({ design: newDesign('logo'), assets: {} }))
  assert.deepEqual(s.files, [path.join(base, 'solo', 'Solo.svg')])
})

test('the clean allows what the renderer drew: 30,000 plain layers export, and svg --get of their group works', async () => {
  const design = newDesign('1000x1000')
  const children: Layer[] = Array.from({ length: 30_000 }, (_, i) => ({
    ...base, id: `r${i}`, name: `Dot ${i}`, type: 'rect', x: i % 1000, y: Math.floor(i / 1000) * 10, width: 1, height: 1,
    fill: { type: 'color', color: '#123456' }
  }))
  design.artboards[0].layers.push({ ...base, id: 'many', name: 'Many', type: 'group', x: 0, y: 0, width: 1000, height: 300, children })
  const file: DesignFile = { design, assets: {} }
  const fonts = await fontsOf(design)
  const raw = designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  assert.ok(elements(raw) > 60_000)
  assert.throws(() => cleanSvg(raw), /too many elements \(over 50,000\)/, 'the outside limits alone would refuse it')
  const t0 = Date.now()
  const r = await exportDesign(path.join(folder(), 'Dots.gdesign'), { format: 'svg' }, await inMemory(file))
  assert.ok(elements(fs.readFileSync(r.files[0], 'utf8')) > 60_000)
  const got = (await applyDesignOp(file, { op: 'svg', get: 'Many' }, { fonts })).result as { svg: string }
  assert.ok(elements(got.svg) > 60_000)
  const whole = (await applyDesignOp(file, { op: 'svg', get: true }, { fonts })).result as { svg: string }
  assert.ok(elements(whole.svg) > 60_000)
  assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`)
})

test('the clean allows what the renderer drew: text of 5,000 lines and many 256-stop gradients export', async () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `Line ${i + 1}`).join('\n')
  const text = (id: string, x: number): Layer => ({
    ...base, id, name: id, type: 'text', x, y: 0, width: 80, height: 60_000, mode: 'point', align: 'left', valign: 'top',
    runs: [{ text: lines, font: { family: 'Liberation Sans', weight: 400, style: 'normal' }, size: 10 }]
  })
  // one text layer of 5,000 lines, then eleven on one artboard: past the outside limit and any fixed allowance a layer
  for (const count of [1, 11]) {
    const design = newDesign('1000x1000')
    for (let i = 0; i < count; i++) design.artboards[0].layers.push(text(`t${i}`, i * 90))
    const r = await exportDesign(path.join(folder(), 'Lines.gdesign'), { format: 'svg' }, await inMemory({ design, assets: {} }))
    assert.deepEqual(r.leftOut, [])
    assert.ok(elements(fs.readFileSync(r.files[0], 'utf8')) > 5000 * count)
  }
  // a rect filled with a 256-stop gradient, 300 times: 257 elements of gradient each
  const design = newDesign('1000x1000')
  const stops = Array.from({ length: 256 }, (_, i) => ({ offset: i / 255, color: i % 2 ? '#1a73e8' : '#f4b400' }))
  for (let i = 0; i < 300; i++) {
    design.artboards[0].layers.push({ ...base, id: `g${i}`, name: `G${i}`, type: 'rect', x: i, y: i, width: 100, height: 100, fill: { type: 'linear', angle: 30, stops } })
  }
  const r = await exportDesign(path.join(folder(), 'Stops.gdesign'), { format: 'svg' }, await inMemory({ design, assets: {} }))
  assert.ok(elements(fs.readFileSync(r.files[0], 'utf8')) > 300 * 257)
})

test('the renderer counts its own elements and paintings the way the clean does', async () => {
  const { elementCount } = await import('../src/shared/design/svgClean')
  const { layoutDiagram } = await import('../src/core/design/layout')
  let f: DesignFile = { design: newDesign('1000x1000'), assets: {} }
  const services = { fonts: await fontsOf(f.design), layout: layoutDiagram }
  const ops: AgentOp[] = [
    { op: 'diagram', name: 'Flow', text: 'node a: Start\nnode b: Next\nbox x: Group\nnode c: In the box in x\na -> b : yes\nb -> c' },
    { op: 'add', type: 'rect', props: { name: 'A', x: 600, width: 50, height: 50 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 900, width: 50, height: 50 } },
    { op: 'add', type: 'connector', props: { from: 'A', to: 'B', label: 'both ways', arrow: 'both' } },
    { op: 'add', type: 'ellipse', props: { name: 'Mask', x: 600, y: 600, width: 100, height: 100 } },
    { op: 'add', type: 'rect', props: { name: 'Fill', x: 600, y: 600, width: 200, height: 80, fill: '#ff6600' } },
    { op: 'group', layers: ['Mask', 'Fill'], name: 'Clipped' },
    { op: 'set', layer: 'Clipped', props: { clip: true } },
    { op: 'add', type: 'text', props: { name: 'Word', text: 'Clip', x: 100, y: 800, size: 80 } },
    { op: 'add', type: 'rect', props: { name: 'Behind', x: 100, y: 800, width: 300, height: 100, fill: '#3366cc' } },
    { op: 'group', layers: ['Word', 'Behind'], name: 'Lettered' },
    { op: 'set', layer: 'Lettered', props: { clip: true } }
  ]
  for (const op of ops) f = (await applyDesignOp(f, op, services)).file ?? f
  const counts = { svg: 0, fragmentElements: 0, paints: 0 }
  const raw = designToSvg(f.design, f.design.artboards[0].id, { fonts: services.fonts, assets: {}, mode: 'export', counts })
  assert.ok(counts.paints >= 5, `${counts.paints} paintings`)
  assert.equal(cleanSvg(raw).painted, counts.paints)
  assert.equal(elementCount(raw), elements(raw))
})

test('raster mode, which PNG draws without cleaning, holds an svg layer only as a data URI image', async () => {
  const design = newDesign('logo')
  design.artboards[0].layers.push(svgLayerOf('mark', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle id="only-inside" r="4"/></svg>'))
  const svg = designToSvg(design, design.artboards[0].id, { fonts: await fontsOf(design), assets: {}, mode: 'raster' })
  assert.match(svg, /<image [^>]*xlink:href="data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+"\/>/)
  assert.doesNotMatch(svg, /only-inside|<circle/)
  assert.equal((svg.match(/<svg[\s>]/g) ?? []).length, 1, 'no inline svg but the root')
})

test('layers the drawing left out come back with the artboard they were on', async () => {
  const design = newDesign('logo')
  design.artboards[0].layers.push(svgLayerOf('bad', 'this is not svg'))
  const r = await exportDesign(path.join(folder(), 'Bad.gdesign'), { format: 'svg' }, await inMemory({ design, assets: {} }))
  assert.equal(r.leftOut.length, 1)
  assert.equal(r.leftOut[0].layer, 'bad')
  assert.equal(r.leftOut[0].artboard, design.artboards[0].name)
  assert.match(r.leftOut[0].reason, /could not be converted/)
})

test('look notes name text that overflows its box and layers past the edge or outside the artboard, by name and id', async () => {
  const file = await build(
    { design: newDesign('400x300'), assets: {} },
    { op: 'artboard', action: 'rename', name: 'Main' },
    { op: 'add', type: 'rect', props: { name: 'Fits', x: 0, y: 0, width: 400, height: 300 } },
    { op: 'add', type: 'text', props: { name: 'Title', x: 10, y: 10, width: 120, height: 20, mode: 'box', size: 16, text: 'This headline is far too long for the little box it sits in' } },
    { op: 'add', type: 'rect', props: { name: 'Badge', x: 350, y: 250, width: 100, height: 100 } },
    { op: 'add', type: 'rect', props: { name: 'Ghost', x: 500, y: 0, width: 50, height: 50 } },
    { op: 'add', type: 'rect', props: { name: 'Hidden', x: 600, y: 0, width: 50, height: 50, visible: false } }
  )
  const { designNotes } = await import('../src/renderer/src/design/notes')
  const id = (name: string) => file.design.artboards[0].layers.find(l => l.name === name)!.id
  const notes = designNotes(file.design, await fontsOf(file.design))
  assert.deepEqual(notes, [
    `Artboard Main: the text "This headline is far too long for the little..." in layer Title (${id('Title')}) doesn't fit its box and runs past it.`,
    `Artboard Main: layer Badge (${id('Badge')}) goes past the edge of the artboard.`,
    `Artboard Main: layer Ghost (${id('Ghost')}) is outside the artboard, so it doesn't show.`
  ])
  for (const note of notes) assert.match(note, /^[\x20-\x7e]+$/, 'ASCII only')
})

test('the Home card reads thumbnail.png from the zip, and none when the design says it is stale', async () => {
  const { readDesignThumbnail } = await import('../src/core/formats/design')
  const thumbnail = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const design = newDesign('logo')
  assert.deepEqual(await readDesignThumbnail(await designZipBytes({ design, assets: {}, thumbnail })), thumbnail)
  assert.equal(await readDesignThumbnail(await designZipBytes({ design: { ...design, thumbnailStale: true }, assets: {}, thumbnail })), null)
  assert.equal(await readDesignThumbnail(await designZipBytes({ design, assets: {} })), null)
  assert.equal(await readDesignThumbnail(new Uint8Array([1, 2, 3])), null, 'a file that is not a zip has none')
})

test('a partial save carries a thumbnail the editor just drew', async () => {
  const { DesignSaves } = await import('../src/renderer/src/design/saves')
  const design = newDesign('logo')
  const thumbnail = new Uint8Array([1, 2, 3])
  const saves = new DesignSaves({})
  const p = saves.partial({ design, assets: {}, thumbnail })
  assert.ok(p.kind === 'design' && p.partial)
  assert.deepEqual(p.file.thumbnail, thumbnail)
  const none = saves.partial({ design, assets: {} })
  assert.ok(none.kind === 'design' && !('thumbnail' in none.file), "without one the worker keeps the file's own")
})

test('a save draws a thumbnail when the file has none that shows the design, and a failed drawing still saves, marked stale', async () => {
  const { DesignSaves, DesignThumbs } = await import('../src/renderer/src/design/saves')
  const png = new Uint8Array([1, 2, 3])
  const drawn: Design[] = []
  const draw = async (f: DesignFile) => (drawn.push(f.design), png)
  const fail = async (): Promise<Uint8Array> => {
    throw new Error('no window')
  }
  // opened stale (saved without the app): the first save draws, sends it and drops the flag
  let f: DesignFile = { design: { ...newDesign('logo'), thumbnailStale: true }, assets: {}, thumbnail: new Uint8Array([9]) }
  const thumbs = new DesignThumbs(f)
  const saves = new DesignSaves({})
  const save = async (file: DesignFile, how: typeof draw | typeof fail | null) => {
    const { file: out, shows } = await thumbs.prepare(file, how)
    const p = thumbs.handOut(how ? saves.partial(out) : saves.full(out), shows)
    assert.ok(p.kind === 'design')
    return p
  }
  let p = await save(f, draw)
  assert.deepEqual([drawn.length, p.file.thumbnail, p.file.design.thumbnailStale], [1, png, undefined])
  assert.ok(!('thumbnailStale' in p.file.design))
  thumbs.saved(p)
  // saved again unchanged: nothing drawn, the file keeps its thumbnail
  p = await save(f, draw)
  assert.deepEqual([drawn.length, 'thumbnail' in p.file, p.file.design.thumbnailStale], [1, false, undefined])
  // changed, and the drawing fails: the save still comes out, marked stale, without a thumbnail
  f = { ...f, design: { ...f.design, id: 'changed' } }
  p = await save(f, fail)
  assert.deepEqual([p.file.design.thumbnailStale, 'thumbnail' in p.file], [true, false])
  thumbs.saved(p)
  // a copy for elsewhere never draws, and says it's stale until a save draws one
  p = await save(f, null)
  assert.deepEqual([drawn.length, p.file.design.thumbnailStale], [1, true])
  p = await save(f, draw)
  assert.deepEqual([drawn.length, p.file.thumbnail, p.file.design.thumbnailStale], [2, png, undefined])
  thumbs.saved(p)
  // now the copy carries it
  p = await save(f, null)
  assert.deepEqual([drawn.length, p.file.thumbnail, p.file.design.thumbnailStale], [2, png, undefined])
  // opened with a current thumbnail: an unchanged save draws nothing
  const opened: DesignFile = { design: newDesign('logo'), assets: {}, thumbnail: png }
  const unchanged = await new DesignThumbs(opened).prepare(opened, draw)
  assert.deepEqual([drawn.length, 'thumbnail' in unchanged.file, unchanged.file.design.thumbnailStale], [2, false, undefined])
  assert.equal(unchanged.shows, opened.design)
})

test("the editor's saves draw the thumbnail later: the save goes out stale, and the next save of that design carries it", async () => {
  const { DesignThumbs } = await import('../src/renderer/src/design/saves')
  const png = new Uint8Array([4, 5, 6])
  const f: DesignFile = { design: { ...newDesign('logo'), thumbnailStale: true }, assets: {} }
  const thumbs = new DesignThumbs(f)
  let r = await thumbs.prepare(f, 'later')
  assert.deepEqual([r.file.design.thumbnailStale, 'thumbnail' in r.file, r.stale, r.shows], [true, false, f.design, null])
  // drawn after the save was written: the next save of the same design carries it, and draws nothing more
  thumbs.drawn(f.design, png)
  r = await thumbs.prepare(f, 'later')
  assert.deepEqual([r.file.thumbnail, r.file.design.thumbnailStale, r.stale, r.shows], [png, undefined, null, f.design])
  thumbs.saved(thumbs.handOut({ kind: 'design', file: r.file }, r.shows))
  r = await thumbs.prepare(f, 'later')
  assert.deepEqual(['thumbnail' in r.file, r.stale], [false, null])
  // a changed design goes out stale again, asking for its own
  const g: DesignFile = { ...f, design: { ...f.design, id: 'changed' } }
  r = await thumbs.prepare(g, 'later')
  assert.deepEqual([r.file.design.thumbnailStale, r.stale], [true, g.design])
})

test('a thumbnail asked for after a save waits for idle, and a newer save cancels an older one', async () => {
  const { LaterThumbs } = await import('../src/renderer/src/design/saves')
  const idle: (() => void)[] = []
  const drawing: { design: Design; done: (png: Uint8Array) => void }[] = []
  const kept: [string, number, number | undefined][] = []
  const later = new LaterThumbs<Design>(
    run => idle.push(run),
    design => new Promise(done => drawing.push({ design, done })),
    (design, png, mtime) => kept.push([design.id, png[0], mtime])
  )
  const [a, b, c] = ['a', 'b', 'c'].map(id => ({ ...newDesign('logo'), id }))
  // asked for twice before the window was idle: only the newer is drawn
  later.ask(a, 1)
  later.ask(b, 2)
  assert.equal(drawing.length, 0, 'nothing is drawn until the window is idle')
  for (const run of idle.splice(0)) run()
  assert.deepEqual(drawing.map(d => d.design.id), ['b'])
  drawing[0].done(new Uint8Array([2]))
  await Promise.resolve()
  assert.deepEqual(kept, [['b', 2, 2]])
  // one drawing under way when a newer save asks: the older one's picture is dropped
  later.ask(a, 3)
  for (const run of idle.splice(0)) run()
  later.ask(c, 4)
  for (const run of idle.splice(0)) run()
  drawing[1].done(new Uint8Array([1]))
  drawing[2].done(new Uint8Array([3]))
  await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(kept, [['b', 2, 2], ['c', 3, 4]])
  // stopped (the editor closing): nothing asked for before is kept
  later.ask(a, 5)
  later.stop()
  for (const run of idle.splice(0)) run()
  assert.equal(drawing.length, 3)
})

test('the thumbnail is 512 px on its long side', async () => {
  const { thumbnailSize } = await import('../src/renderer/src/design/raster')
  assert.deepEqual(thumbnailSize(1080, 1080), { width: 512, height: 512 })
  assert.deepEqual(thumbnailSize(1080, 1920), { width: 288, height: 512 })
  assert.deepEqual(thumbnailSize(1600, 900), { width: 512, height: 288 })
  assert.deepEqual(thumbnailSize(8192, 1), { width: 512, height: 1 })
})

test('a printed page may load only what a data URL page could: data, blob and web images, inline styles, data fonts', async () => {
  const { PRINT_POLICY, withPrintPolicy } = await import('../src/shared/convert')
  assert.equal(PRINT_POLICY, "default-src 'none'; img-src data: blob: http: https:; style-src 'unsafe-inline'; font-src data:")
  // images: embedded and from the web, never a local file (nothing else falls back to anything but 'none')
  const directive = (name: string) => PRINT_POLICY.split(';').map(d => d.trim().split(/\s+/)).find(d => d[0] === name)?.slice(1) ?? []
  assert.deepEqual(directive('img-src'), ['data:', 'blob:', 'http:', 'https:'])
  assert.ok(!PRINT_POLICY.includes('file:') && !PRINT_POLICY.includes('*') && !PRINT_POLICY.includes("'self'"))
  assert.deepEqual(directive('default-src'), ["'none'"])
  const page = withPrintPolicy('<!doctype html><html><head><meta charset="utf-8"><title>T</title></head><body><img src="file:///C:/secret.png"></body></html>')
  assert.ok(page.startsWith(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${PRINT_POLICY}"><meta charset="utf-8">`))
  assert.ok(withPrintPolicy('<HTML><HEAD lang="en"><title>T</title></HEAD></HTML>').includes(`<HEAD lang="en"><meta http-equiv`))
  assert.ok(withPrintPolicy('<p>No head</p>').startsWith('<meta http-equiv="Content-Security-Policy"'))
})

test('print puts each artboard on its own page, drawn in raster mode and scaled to fit', async () => {
  const { designPrintHtml } = await import('../src/shared/design/print')
  const file = await build(
    { design: newDesign('logo'), assets: {} },
    { op: 'add', type: 'text', props: { name: 'Word', text: 'Hi', size: 96 } },
    { op: 'artboard', action: 'add', name: 'Wide', size: '1600x900' }
  )
  const html = designPrintHtml(file.design, { fonts: await fontsOf(file.design), assets: {} }, 'Card <1>')
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /<title>Card &lt;1&gt;<\/title>/)
  const pages = html.match(/<div class="page[^"]*">/g) ?? []
  assert.equal(pages.length, 2)
  assert.match(pages[1], /wide/, 'a wide artboard prints across the page')
  // raster mode: text as outlines, never live <text>
  assert.doesNotMatch(html, /<text[\s>]/)
  // fitted: 1000 x 1000 into 7.5 x 10 in (720 x 960 px), 1600 x 900 into 10 x 7.5 in (960 x 720 px)
  assert.match(html, /<svg [^>]*width="720" height="720" viewBox="0 0 1000 1000"/)
  assert.match(html, /<svg [^>]*width="960" height="540" viewBox="0 0 1600 900"/)
})

// ---------- Task 11: a design into a document ----------

test('insertFormat: png for Word, svg for Markdown and HTML, png for any other document', () => {
  assert.equal(insertFormat('C:\\Docs\\Report.docx'), 'png')
  assert.equal(insertFormat('/home/me/notes.md'), 'svg')
  assert.equal(insertFormat('README.MD'), 'svg')
  assert.equal(insertFormat('notes.markdown'), 'svg')
  assert.equal(insertFormat('page.html'), 'svg')
  assert.equal(insertFormat('page.htm'), 'svg')
  assert.equal(insertFormat('C:\\site.v2\\Page.HTML'), 'svg')
  assert.equal(insertFormat('notes.txt'), 'png')
  assert.equal(insertFormat('no-extension'), 'png')
})

test('insertFormats: Markdown and HTML offer svg first and png too, Word only png', () => {
  assert.deepEqual(insertFormats('a.md'), ['svg', 'png'])
  assert.deepEqual(insertFormats('a.html'), ['svg', 'png'])
  assert.deepEqual(insertFormats('a.docx'), ['png'])
  assert.deepEqual(insertFormats('a.txt'), ['png'])
})

test('designImage: svg comes back as export writes it, cleaned, with its notes, and nothing is written', async () => {
  const file = await build(
    { design: newDesign('logo'), assets: {} },
    { op: 'add', type: 'text', props: { name: 'Word', text: 'Hi', size: 96 } },
    { op: 'artboard', action: 'add', name: 'Back', size: '400x300' }
  )
  const out = folder()
  const deps = await inMemory(file)
  // every way a file gets written, counted while designImage runs (and shown to count by an export after it)
  const writes: string[] = []
  const real = { writeFile: fs.promises.writeFile, rename: fs.promises.rename, mkdir: fs.promises.mkdir, writeFileSync: fs.writeFileSync }
  fs.promises.writeFile = ((p: unknown, ...rest: unknown[]) => (writes.push(String(p)), (real.writeFile as (...a: unknown[]) => unknown)(p, ...rest))) as typeof fs.promises.writeFile
  fs.promises.rename = ((a: unknown, ...rest: unknown[]) => (writes.push(String(a)), (real.rename as (...x: unknown[]) => unknown)(a, ...rest))) as typeof fs.promises.rename
  fs.promises.mkdir = ((p: unknown, ...rest: unknown[]) => (writes.push(String(p)), (real.mkdir as (...a: unknown[]) => unknown)(p, ...rest))) as typeof fs.promises.mkdir
  fs.writeFileSync = ((p: unknown, ...rest: unknown[]) => (writes.push(String(p)), (real.writeFileSync as (...a: unknown[]) => unknown)(p, ...rest))) as typeof fs.writeFileSync
  let img: Awaited<ReturnType<typeof designImage>>
  let r: Awaited<ReturnType<typeof exportDesign>>
  try {
    img = await designImage({ format: 'svg', artboard: 'Back' }, deps)
    assert.deepEqual(writes, [], 'nothing written')
    // the same bytes an export of that artboard writes (and the spy sees an export write)
    r = await exportDesign(path.join(out, 'Card.gdesign'), { format: 'svg', artboard: 'Back' }, await inMemory(file))
    assert.ok(writes.length > 0, 'the spy sees writes')
  } finally {
    Object.assign(fs.promises, { writeFile: real.writeFile, rename: real.rename, mkdir: real.mkdir })
    fs.writeFileSync = real.writeFileSync
  }
  assert.deepEqual(img.artboard, { id: file.design.artboards[1].id, name: 'Back' })
  assert.deepEqual([img.width, img.height], [400, 300])
  assert.equal(img.data, fs.readFileSync(r.files[0], 'utf8'))
  // the first artboard by default, its text as outlines (Task 15), so no fonts note
  const first = await designImage({ format: 'svg' }, deps)
  assert.equal(first.artboard.name, file.design.artboards[0].name)
  assert.ok(!first.downgrades.includes(FONTS_NOTE), first.downgrades.join('\n'))
  assert.doesNotMatch(first.data as string, /<text/)
  assert.ok(deps.ops.every(op => op.op === 'export'), 'only the read-only export op')
})

test('designImage: png is drawn in raster mode at twice the artboard size by the rasterize export uses', async () => {
  const file = await build({ design: newDesign('400x300'), assets: {} }, { op: 'add', type: 'rect', props: { name: 'Box', width: 100, height: 100 } })
  const drawn: { svg: string; width: number; height: number }[] = []
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const deps = await inMemory(file, { rasterize: async (svg, width, height) => (drawn.push({ svg, width, height }), png) })
  const img = await designImage({ format: 'png' }, deps)
  assert.deepEqual(img.data, png)
  assert.deepEqual([img.width, img.height], [800, 600])
  assert.deepEqual([drawn[0].width, drawn[0].height], [800, 600])
  // the same drawing but for its own id prefix (the one the op was given, found in what was drawn)
  const idPrefix = /\bid="(i[0-9a-f]{6}-)/.exec(drawn[0].svg)?.[1]
  assert.ok(idPrefix, 'ids start with the insert prefix')
  const raster = (await deps.run({ op: 'export', format: 'png', scale: 2, idPrefix })) as { svg: string }
  assert.equal(drawn[0].svg, raster.svg, 'the export op in raster mode at scale 2')
  assert.deepEqual(img.downgrades, [])
  // an 8192 artboard at 2x is right at the PNG limits and still passes
  const big = await inMemory({ design: newDesign('8192x8192'), assets: {} }, { rasterize: async () => png })
  assert.equal((await designImage({ format: 'png' }, big)).width, 16384)
})

test('designImage: refusals are plain, png needs the app and nothing is drawn', async () => {
  const file: DesignFile = { design: newDesign('logo'), assets: {} }
  await assert.rejects(designImage({ format: 'png' }, await inMemory(file)), { message: RENDER_NEEDS_APP })
  let drew = 0
  const deps = await inMemory(file, { rasterize: async () => (drew++, new Uint8Array(4)) })
  await assert.rejects(designImage({ format: 'png', artboard: 'Nope' }, deps), /Nope/)
  await assert.rejects(designImage({ format: 'gif' as 'png' }, deps), /svg or png/)
  assert.equal(drew, 0)
})

// ---------- 1b task 1 ----------

test('two designImage calls on one design with a gradient give SVGs whose ids do not meet', async () => {
  const file = await build(
    { design: newDesign('logo'), assets: {} },
    { op: 'add', type: 'rect', props: { name: 'Box', width: 100, height: 100, fill: { type: 'linear', angle: 30, stops: [{ offset: 0, color: '#1a73e8' }, { offset: 1, color: '#f4b400' }] } } }
  )
  const deps = await inMemory(file)
  const ids = async (): Promise<Set<string>> => {
    const img = await designImage({ format: 'svg' }, deps)
    return new Set([...String(img.data).matchAll(/\bid="([^"]*)"/g)].map(m => m[1]))
  }
  const a = await ids()
  const b = await ids()
  assert.ok(a.size > 0 && b.size > 0)
  assert.deepEqual([...a].filter(id => b.has(id)), [], 'no id in both')
  for (const id of [...a, ...b]) assert.match(id, /^i[0-9a-f]{6}-/, id)
  // an export keeps its plain ids
  const r = await exportDesign(path.join(folder(), 'Plain.gdesign'), { format: 'svg' }, await inMemory(file))
  assert.doesNotMatch(fs.readFileSync(r.files[0], 'utf8'), /\bid="i[0-9a-f]{6}-/)
})

test('the export op takes an idPrefix of letters, digits, _ and - and refuses anything else', async () => {
  const file = await build({ design: newDesign('logo'), assets: {} }, { op: 'add', type: 'rect', props: { name: 'Box', width: 100, height: 100 } })
  const deps = await inMemory(file)
  const r = (await deps.run({ op: 'export', format: 'svg', idPrefix: 'zz_9-' })) as { svg: string }
  assert.match(r.svg, /id="zz_9-/)
  await assert.rejects(deps.run({ op: 'export', format: 'svg', idPrefix: 'a b"' }), /idPrefix/)
})

test('exportDesign with overwrite false refuses before writing anything, and the old file keeps its bytes', async () => {
  const file = await build({ design: newDesign('logo'), assets: {} }, { op: 'add', type: 'rect', props: { name: 'Box', width: 100, height: 100 } })
  const out = folder()
  const old = path.join(out, 'Post.svg')
  fs.writeFileSync(old, 'old bytes')
  const design = path.join(out, 'Post.gdesign')
  await assert.rejects(exportDesign(design, { format: 'svg', overwrite: false }, await inMemory(file)), { message: 'Post.svg is already there.' })
  assert.equal(fs.readFileSync(old, 'utf8'), 'old bytes')
  assert.deepEqual(fs.readdirSync(out).sort(), ['Post.svg'], 'nothing else written')
  // overwrite is on by default
  const r = await exportDesign(design, { format: 'svg' }, await inMemory(file))
  assert.notEqual(fs.readFileSync(r.files[0], 'utf8'), 'old bytes')
})

test('exportTargets lists the files an export would write, drawing nothing', async () => {
  const file = await build({ design: newDesign('logo'), assets: {} }, { op: 'artboard', action: 'add', name: 'Back', size: '400x300' })
  const out = folder()
  const deps = await inMemory(file)
  const names = file.design.artboards.map(a => a.name)
  const got = await exportTargets(path.join(out, 'Post.gdesign'), { format: 'svg', out: out + path.sep }, deps)
  assert.deepEqual(got, names.map(n => path.join(out, `Post ${n}.svg`)))
  assert.equal(got.length, 2)
  assert.ok(deps.ops.every(op => op.op === 'export' && op.plan === true), 'only the plan op, nothing drawn')
  assert.deepEqual(fs.readdirSync(out), [], 'nothing written')
})

test('replaceDetail says one file in the singular and several with the first five names', () => {
  const at = (n: number): string[] => Array.from({ length: n }, (_, i) => path.join('C:', 'out', `Post ${i + 1}.svg`))
  assert.equal(replaceDetail(at(1), 'out'), 'Post 1.svg is already in out.')
  assert.equal(replaceDetail(at(2), 'out'), '2 of them are already in out: Post 1.svg and Post 2.svg.')
  assert.equal(
    replaceDetail(at(7), 'out'),
    '7 of them are already in out: Post 1.svg, Post 2.svg, Post 3.svg, Post 4.svg, Post 5.svg and 2 more.'
  )
})

// ---------- Task 15: text as outlines ----------

/** A design from `preset` holding one live text layer in Liberation Sans. */
const withWord = (preset: string): Promise<DesignFile> =>
  build({ design: newDesign(preset), assets: {} }, { op: 'add', type: 'text', props: { name: 'Word', text: 'Acme', font: 'Liberation Sans', size: 120 } })

test('a logo is made with text as outlines: its SVG has no <text unless outlines: false asks for live text', async () => {
  assert.equal(newDesign('logo').textAsOutlines, true)
  assert.equal(newDesign('instagram').textAsOutlines, undefined)
  const deps = await inMemory(await withWord('logo'))
  const out = folder()
  const svg = (r: { files: string[] }) => fs.readFileSync(r.files[0], 'utf8')
  const outlined = await exportDesign(path.join(out, 'Logo.gdesign'), { format: 'svg' }, deps)
  assert.doesNotMatch(svg(outlined), /<text/)
  assert.ok(!outlined.downgrades.includes(FONTS_NOTE), 'nothing depends on fonts')
  const live = await exportDesign(path.join(out, 'Logo.gdesign'), { format: 'svg', outlines: false }, deps)
  assert.match(svg(live), /<text[^>]*>.*Acme/)
  assert.ok(live.downgrades.includes(FONTS_NOTE))
  // a design not made from the logo preset keeps live text, and outlines: true outlines it
  const postDeps = await inMemory(await withWord('instagram'))
  assert.match(svg(await exportDesign(path.join(out, 'Post.gdesign'), { format: 'svg' }, postDeps)), /<text/)
  assert.doesNotMatch(svg(await exportDesign(path.join(out, 'Post.gdesign'), { format: 'svg', outlines: true }, postDeps)), /<text/)
  // the op says it plainly when outlines isn't true or false
  await assert.rejects(postDeps.run({ op: 'export', outlines: 'yes' }), /outlines must be true or false/)
})

test('Insert > Design always draws text as outlines, so a document never depends on fonts its reader lacks', async () => {
  const deps = await inMemory(await withWord('instagram'))
  const img = await designImage({ format: 'svg' }, deps)
  assert.doesNotMatch(img.data as string, /<text/)
  assert.match(img.data as string, /<path d="/)
  assert.ok(!img.downgrades.includes(FONTS_NOTE))
  assert.equal(deps.ops.at(-1)?.outlines, true)
})

test('validateDesign keeps textAsOutlines: true and reads "true" as true', () => {
  const raw = (preset: string) => JSON.parse(JSON.stringify(newDesign(preset)))
  assert.equal(validateDesign(raw('logo')).textAsOutlines, true)
  const notes: string[] = []
  const repaired = validateDesign({ ...raw('logo'), textAsOutlines: 'true' }, notes)
  assert.equal(repaired.textAsOutlines, true)
  assert.ok(notes.some(s => /textAsOutlines written as text/.test(s)), notes.join('\n'))
  assert.equal(validateDesign({ ...raw('logo'), textAsOutlines: 7 }).textAsOutlines, undefined)
  // a design without it reads without it
  assert.ok(!('textAsOutlines' in validateDesign(raw('instagram'))))
})

test('GIF exports the animated artboard atomically at 25 fps by default', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} }, { op: 'timeline', duration: 2 })
  const out = folder()
  const p = path.join(out, 'Post.gdesign')
  const bytes = Uint8Array.of(71, 73, 70)
  const deps = await inMemory(file, { video: async (source, options) => {
    assert.equal(source, p)
    assert.equal(options.artboard, file.design.artboards[0].id)
    assert.equal(options.fps, 25)
    assert.equal(options.format, 'gif')
    assert.deepEqual(fs.readdirSync(out), [])
    return { bytes, notes: [] }
  } })
  const result = await exportDesign(p, { format: 'gif' }, deps)
  assert.deepEqual(result.files, [path.join(out, 'Post.gif')])
  assert.deepEqual(new Uint8Array(fs.readFileSync(result.files[0])), bytes)
  assert.deepEqual(fs.readdirSync(out), ['Post.gif'])
})

test('video targets retain the artboard name when only one of several artboards is animated', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'artboard', action: 'add', name: 'Back', size: '96x64' },
    { op: 'timeline', artboard: 'Back', duration: 2 })
  const out = folder()
  const source = path.join(out, 'Post.gdesign')
  for (const format of ['gif', 'mp4'] as const) {
    const deps = await inMemory(file, { video: async () => assert.fail('should not draw') })
    assert.deepEqual(await exportTargets(source, { format }, deps), [path.join(out, `Post Back.${format}`)])
    assert.ok(deps.ops.every(op => op.op === 'export' && op.plan === true))
    await assert.rejects(exportTargets(source, { format, artboard: file.design.artboards[0].id }, deps), /has no animation/)
  }
  assert.deepEqual(fs.readdirSync(out), [])
})

test('GIF rejects an invalid fps before drawing', async () => {
  const file = { design: newDesign('96x64'), assets: {} }
  const deps = await inMemory(file, { video: async () => assert.fail('should not draw') })
  await assert.rejects(exportDesign(path.join(folder(), 'Post.gdesign'), { format: 'gif', fps: '60' }, deps),
    /^Error: GIF frame rate must be from 1 to 50\.$/)
})

test('video refuses a static artboard before drawing', async () => {
  const file = { design: newDesign('96x64'), assets: {} }
  const deps = await inMemory(file, { video: async () => assert.fail('should not draw') })
  await assert.rejects(exportDesign(path.join(folder(), 'Post.gdesign'), { format: 'gif' }, deps),
    new Error(file.design.artboards[0].name + ' has no animation. Add some with gdocs design animate, or export a PNG.'))
})

test('video export requires the app and a file destination', async () => {
  const file = { design: newDesign('96x64'), assets: {} }
  const p = path.join(folder(), 'Post.gdesign')
  await assert.rejects(exportDesign(p, { format: 'gif' }, await inMemory(file)), new Error(RENDER_NEEDS_APP))
  const deps = await inMemory(file, { video: async () => assert.fail('should not draw') })
  await assert.rejects(exportDesign(p, { format: 'mp4', out: '-' }, deps),
    new Error("An MP4 can't be printed here. Give --out a file or a folder."))
})

test('MP4 uses the artboard fps and reports the renderer notes', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} }, { op: 'timeline', duration: 2, fps: 30 })
  const p = path.join(folder(), 'Post.gdesign')
  const bytes = Uint8Array.of(0, 0, 0, 24)
  const note = 'MP4 is drawn over white where the artboard has no background.'
  const deps = await inMemory(file, { video: async (_source, options) => {
    assert.equal(options.format, 'mp4')
    assert.equal(options.fps, undefined)
    assert.equal(options.width, 64)
    return { bytes, notes: [note] }
  } })
  const result = await exportDesign(p, { format: 'mp4', fps: '25', width: '64' }, deps)
  assert.deepEqual(result.files, [path.join(path.dirname(p), 'Post.mp4')])
  assert.deepEqual(result.downgrades, [note])
  assert.deepEqual(new Uint8Array(fs.readFileSync(result.files[0])), bytes)
})

test('video plans and renders every board from one snapshot even if the live design changes', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'timeline', duration: 2 },
    { op: 'artboard', action: 'add', name: 'Back', width: 96, height: 64 },
    { op: 'timeline', artboard: 'Back', duration: 2 }
  )
  const out = folder()
  const source = path.join(out, 'Post.gdesign')
  let live = file
  let reads = 0
  const renders: [string, string][] = []
  const result = await exportVideoDesign(source, { format: 'gif' }, {
    snapshot: async () => { reads++; return live },
    video: async (snapshot, options) => {
      if (!renders.length) live = { ...file, design: { ...file.design, artboards: [] } }
      const board = snapshot.design.artboards.find(a => a.id === options.artboard)!
      renders.push([board.id, board.name])
      return { bytes: Uint8Array.of(renders.length), notes: [] }
    }
  })
  assert.equal(reads, 1)
  assert.deepEqual(renders, file.design.artboards.map(a => [a.id, a.name]))
  assert.deepEqual(result.files.map(f => path.basename(f)), file.design.artboards.map(a => 'Post ' + a.name + '.gif'))
  assert.deepEqual(result.files.map(f => fs.readFileSync(f)[0]), [1, 2])
})

test('a cancelled video export leaves existing files intact after a delayed render finally returns', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} }, { op: 'timeline', duration: 2 })
  const out = folder()
  const destination = path.join(out, 'Post.gif')
  fs.writeFileSync(destination, 'existing')
  const abort = new AbortController()
  const deps = await inMemory(file, {
    signal: abort.signal,
    video: async () => {
      abort.abort(new Error('Video export took too long.'))
      await new Promise(resolve => setTimeout(resolve, 25))
      return { bytes: Uint8Array.of(1), notes: [] }
    }
  })
  await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), { format: 'gif' }, deps), /Video export took too long/)
  assert.equal(fs.readFileSync(destination, 'utf8'), 'existing')
  assert.deepEqual(fs.readdirSync(out), ['Post.gif'])
})

test('video download rejects a late file without replacing approved files or publishing any of its batch', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'timeline', duration: 2 },
    { op: 'artboard', action: 'add', name: 'Back', size: '96x64' },
    { op: 'timeline', artboard: 'Back', duration: 2 })
  const out = folder()
  const approved = path.join(out, 'Post 96x64.gif')
  const late = path.join(out, 'Post Back.gif')
  fs.writeFileSync(approved, 'approved old bytes')
  let rendered = 0
  const deps = await inMemory(file, {
    video: async () => ({ bytes: Uint8Array.of(++rendered), notes: [] }),
    finishVideo: async () => fs.writeFileSync(late, 'arrived during export')
  })
  await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
    format: 'gif', replacePaths: new Set([approved])
  }, deps), { message: 'Post Back.gif is already there.' })
  assert.equal(rendered, 2)
  assert.equal(fs.readFileSync(approved, 'utf8'), 'approved old bytes')
  assert.equal(fs.readFileSync(late, 'utf8'), 'arrived during export')
  assert.deepEqual(fs.readdirSync(out).sort(), ['Post 96x64.gif', 'Post Back.gif'])
})

test('a directory at a later target fails before any approved replacement is published', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'timeline', duration: 2 },
    { op: 'artboard', action: 'add', name: 'Back', size: '96x64' },
    { op: 'timeline', artboard: 'Back', duration: 2 })
  const out = folder()
  const front = path.join(out, 'Post 96x64.gif')
  const back = path.join(out, 'Post Back.gif')
  fs.writeFileSync(front, 'old bytes')
  const deps = await inMemory(file, {
    video: async () => ({ bytes: Uint8Array.of(1), notes: [] }),
    finishVideo: async () => fs.mkdirSync(back)
  })
  await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
    format: 'gif', replacePaths: new Set([front, back])
  }, deps), { message: 'Post Back.gif is a folder.' })
  assert.equal(fs.readFileSync(front, 'utf8'), 'old bytes')
  assert.equal(fs.statSync(back).isDirectory(), true)
  assert.deepEqual(fs.readdirSync(out).sort(), ['Post 96x64.gif', 'Post Back.gif'])
})

test('a concurrent file created after batch preflight survives exclusive publication and rolls back earlier outputs', async t => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'timeline', duration: 2 },
    { op: 'artboard', action: 'add', name: 'Back', size: '96x64' },
    { op: 'timeline', artboard: 'Back', duration: 2 })
  const out = folder()
  const first = path.join(out, 'Post 96x64.gif')
  const late = path.join(out, 'Post Back.gif')
  const link = fs.linkSync
  t.mock.method(fs, 'linkSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === late) {
      assert.equal(fs.readFileSync(first)[0], 1)
      fs.writeFileSync(late, 'created just before publication')
    }
    link(from, to)
  })
  const deps = await inMemory(file, { video: async () => ({ bytes: Uint8Array.of(1), notes: [] }) })
  await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
    format: 'gif', replacePaths: new Set()
  }, deps), { message: 'Post Back.gif is already there.' })
  assert.equal(fs.readFileSync(late, 'utf8'), 'created just before publication')
  assert.deepEqual(fs.readdirSync(out), ['Post Back.gif'])
})

test('a failed replacement restores earlier approved originals and removes new outputs', async t => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'timeline', duration: 2 },
    { op: 'artboard', action: 'add', name: 'Back', size: '96x64' },
    { op: 'timeline', artboard: 'Back', duration: 2 },
    { op: 'artboard', action: 'add', name: 'New', size: '96x64' },
    { op: 'timeline', artboard: 'New', duration: 2 })
  const out = folder()
  const front = path.join(out, 'Post 96x64.gif')
  const back = path.join(out, 'Post Back.gif')
  const newOutput = path.join(out, 'Post New.gif')
  fs.writeFileSync(front, 'old front')
  fs.writeFileSync(back, 'old back')
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    if (to === back) {
      assert.equal(fs.readFileSync(front)[0], 1)
      assert.equal(fs.readFileSync(newOutput)[0], 1)
      throw new Error('Injected publication failure')
    }
    rename(from, to)
  })
  const deps = await inMemory(file, { video: async () => ({ bytes: Uint8Array.of(1), notes: [] }) })
  await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
    format: 'gif', replacePaths: new Set([front, back])
  }, deps), /Injected publication failure/)
  assert.equal(fs.readFileSync(front, 'utf8'), 'old front')
  assert.equal(fs.readFileSync(back, 'utf8'), 'old back')
  assert.deepEqual(fs.readdirSync(out).sort(), ['Post 96x64.gif', 'Post Back.gif'])
})

test('guarded exports on filesystems without hard links use exclusive copies for outputs and backups', async t => {
  const file = await build({ design: newDesign('96x64'), assets: {} },
    { op: 'timeline', duration: 2 },
    { op: 'artboard', action: 'add', name: 'Back', size: '96x64' },
    { op: 'timeline', artboard: 'Back', duration: 2 })
  const deps = await inMemory(file, { video: async () => ({ bytes: Uint8Array.of(1), notes: [] }) })
  t.mock.method(fs, 'linkSync', () => {
    throw Object.assign(new Error('Hard links are unsupported'), { code: process.platform === 'win32' ? 'EISDIR' : 'ENOTSUP' })
  })

  await t.test('publishes new copies and approved replacements', async () => {
    const out = folder()
    const front = path.join(out, 'Post 96x64.gif')
    const back = path.join(out, 'Post Back.gif')
    fs.writeFileSync(front, 'approved original')
    const result = await exportDesign(path.join(out, 'Post.gdesign'), {
      format: 'gif', replacePaths: new Set([front])
    }, deps)
    assert.deepEqual(result.files, [front, back])
    assert.deepEqual(result.files.map(file => fs.readFileSync(file)[0]), [1, 1])
    assert.deepEqual(fs.readdirSync(out).sort(), ['Post 96x64.gif', 'Post Back.gif'])
  })

  await t.test('preserves a late file and rolls back an earlier copied output', async t => {
    const out = folder()
    const back = path.join(out, 'Post Back.gif')
    const copy = fs.copyFileSync
    t.mock.method(fs, 'copyFileSync', (from: fs.PathLike, to: fs.PathLike, mode?: number) => {
      assert.equal(mode, fs.constants.COPYFILE_EXCL)
      if (to === back) fs.writeFileSync(back, 'concurrent original', { flag: 'wx' })
      copy(from, to, mode)
    })
    await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
      format: 'gif', replacePaths: new Set()
    }, deps), { message: 'Post Back.gif is already there.' })
    assert.equal(fs.readFileSync(back, 'utf8'), 'concurrent original')
    assert.deepEqual(fs.readdirSync(out), ['Post Back.gif'])
  })

  await t.test('does not remove a copied destination that another writer replaced', async t => {
    const out = folder()
    const front = path.join(out, 'Post 96x64.gif')
    const back = path.join(out, 'Post Back.gif')
    const displaced = path.join(folder(), 'displaced.gif')
    const copy = fs.copyFileSync
    t.mock.method(fs, 'copyFileSync', (from: fs.PathLike, to: fs.PathLike, mode?: number) => {
      if (to === back) {
        fs.renameSync(front, displaced)
        fs.writeFileSync(front, 'replacement at the first destination', { flag: 'wx' })
        fs.writeFileSync(back, 'collision at the second destination', { flag: 'wx' })
      }
      copy(from, to, mode)
    })
    await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
      format: 'gif', replacePaths: new Set()
    }, deps), { message: 'Post Back.gif is already there.' })
    assert.equal(fs.readFileSync(displaced)[0], 1)
    assert.equal(fs.readFileSync(front, 'utf8'), 'replacement at the first destination')
    assert.equal(fs.readFileSync(back, 'utf8'), 'collision at the second destination')
    assert.deepEqual(fs.readdirSync(out).sort(), ['Post 96x64.gif', 'Post Back.gif'])
  })

  await t.test('restores a copied backup if a later approved replacement fails', async t => {
    const out = folder()
    const front = path.join(out, 'Post 96x64.gif')
    const back = path.join(out, 'Post Back.gif')
    fs.writeFileSync(front, 'old front')
    fs.writeFileSync(back, 'old back')
    const rename = fs.renameSync
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (to === back) throw new Error('Injected publication failure')
      rename(from, to)
    })
    await assert.rejects(exportDesign(path.join(out, 'Post.gdesign'), {
      format: 'gif', replacePaths: new Set([front, back])
    }, deps), /Injected publication failure/)
    assert.equal(fs.readFileSync(front, 'utf8'), 'old front')
    assert.equal(fs.readFileSync(back, 'utf8'), 'old back')
    assert.deepEqual(fs.readdirSync(out).sort(), ['Post 96x64.gif', 'Post Back.gif'])
  })
})

for (const format of ['mp4', 'gif'] as const) {
  test(`a native ${format} export never looks for ffmpeg`, async () => {
    const file = await build({ design: newDesign('96x64'), assets: {} }, { op: 'timeline', duration: 2 })
    const video = withFfmpegFallback(async () => ({ bytes: Uint8Array.of(1), notes: [] }), {
      find: () => assert.fail('should not look for ffmpeg'),
      renderFrames: async () => assert.fail('should not render PNG frames'),
      run: async () => assert.fail('should not run ffmpeg')
    })
    const result = await exportVideoDesign(path.join(folder(), 'Post.gdesign'), { format }, { snapshot: async () => file, video })
    assert.equal(fs.readFileSync(result.files[0])[0], 1)
    assert.deepEqual(result.downgrades, [])
  })
}

const missingEncoder = async () => { throw Object.assign(new Error('No H.264'), { code: 'NO_H264' }) }

test('MP4 export without H.264 or ffmpeg gives the README instructions', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} }, { op: 'timeline', duration: 2 })
  const video = withFfmpegFallback(missingEncoder, {
    find: () => null,
    renderFrames: async () => assert.fail('should not render PNG frames without ffmpeg'),
    run: async () => assert.fail('should not run ffmpeg')
  })
  await assert.rejects(exportVideoDesign(path.join(folder(), 'Post.gdesign'), { format: 'mp4' }, { snapshot: async () => file, video }),
    { message: `${NO_MP4} How to add ffmpeg: ${FFMPEG_HELP_URL}` })
})

test('MP4 export without H.264 renders PNG frames through ffmpeg and reports the fallback', async () => {
  const file = await build({ design: newDesign('96x64'), assets: {} }, { op: 'timeline', duration: 2 })
  const video = withFfmpegFallback(missingEncoder, {
    find: () => 'ffmpeg',
    renderFrames: async () => ({
      size: { width: 96, height: 64 }, fps: 30, notes: ['Drawn over white.'],
      frames: (async function* () { yield Uint8Array.of(1) })()
    }),
    run: async (_file, args) => {
      fs.writeFileSync(args.at(-1)!, Uint8Array.of(7))
      return { code: 0, stderr: '' }
    }
  })
  const result = await exportVideoDesign(path.join(folder(), 'Post.gdesign'), { format: 'mp4' }, { snapshot: async () => file, video })
  assert.equal(path.basename(result.files[0]), 'Post.mp4')
  assert.equal(fs.readFileSync(result.files[0])[0], 7)
  assert.deepEqual(result.downgrades, ['Drawn over white.', 'The MP4 was made with ffmpeg.'])
})
