import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { RENDER_NEEDS_APP, exportDesign, exportTargets, type ExportDeps } from '../src/core/design/export'
import { canEmbedInPdf, collectionFace, type FontSource, fontsFor } from '../src/shared/design/fonts'
import { parseTransform } from '../src/shared/design/path'
import { BUILTIN_BRUSHES } from '../src/shared/design/brushes'
import { newDesign } from '../src/shared/design/model'
import {
  LABELS_NOTE, RASTER_NOTE, SHAPES_NOTE, designPdfHtml, licenseNote, missingNote, pdfPlan, pdfFaceKey, unreadableNote
} from '../src/shared/design/pdf'
import { designToSvg, rasterBox } from '../src/shared/design/render'
import { textPaths } from '../src/shared/design/text'
import { designZipBytes, readDesignZip } from '../src/core/formats/design'
import { runOffline } from '../src/core/ops'
import { describeOp } from '../src/shared/history/describe'
import type { Artboard, Design, DesignFile, FontRef, Layer, Override, TextLayer, TextRun } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import type { AgentOp } from '../src/shared/types'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))

/** A copy of the font with the OS/2 fsType patched. */
function withFsType(bytes: Uint8Array, value: number): Uint8Array {
  const out = new Uint8Array(bytes)
  const v = new DataView(out.buffer)
  const n = v.getUint16(4)
  for (let i = 0; i < n; i++) {
    const rec = 12 + i * 16
    if (String.fromCharCode(...out.subarray(rec, rec + 4)) === 'OS/2') {
      v.setUint16(v.getUint32(rec + 8) + 8, value)
      return out
    }
  }
  throw new Error('no OS/2 table')
}
const locked = withFsType(liberation, 2)

/** Font bytes by family, as this PC would have them: Liberation Sans, a Locked Sans whose license forbids embedding, nothing else. */
const installed = (ref: FontRef): Uint8Array | null =>
  ref.family === 'Liberation Sans' ? liberation : ref.family === 'Locked Sans' ? locked : null
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async ref => installed(ref), liberation)

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const font = (family: string): FontRef => ({ family, weight: 400, style: 'normal' })
const run = (text: string, family = 'Liberation Sans', extra: Partial<TextRun> = {}): TextRun => ({ text, font: font(family), size: 40, ...extra })
const text = (id: string, family: string, extra: Partial<TextLayer> = {}): TextLayer => ({
  ...base, id, name: id, type: 'text', x: 100, y: 100, width: 600, height: 60, mode: 'point', align: 'left', valign: 'top',
  runs: [run('Hello', family)], ...extra
})
const rect = (id: string, extra: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'rect', x: 100, y: 300, width: 200, height: 100, fill: { type: 'color', color: '#3366cc' }, ...extra }) as Layer
const designOf = (boards: { width: number; height: number; layers: Layer[] }[]): Design => {
  const d = newDesign('instagram')
  d.artboards = boards.map((b, i): Artboard => ({ id: `ab${i + 1}`, name: `Board ${i + 1}`, background: { type: 'color', color: '#ffffff' }, ...b }))
  return d
}
const ids = (d: Design): string[] => d.artboards.map(a => a.id)
const planOf = async (d: Design) => pdfPlan(d, ids(d), await fontsOf(d), installed)

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-design-pdf-'))
after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
let n = 0
const folder = (): string => fs.mkdtempSync(path.join(dir, `t${++n}-`))

/** The deps exportDesign gets in the app, here over a design in memory. */
async function inMemory(file: DesignFile, extra: Partial<ExportDeps> = {}): Promise<ExportDeps & { ops: AgentOp[] }> {
  const services = { fonts: await fontsOf(file.design), fontBytes: async (ref: FontRef) => installed(ref) }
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

const blurred = (): Layer => rect('blurry', { blur: 6 })

// ---------- the brief's tests ----------

test('a PDF takes the painted appearance of textured paths, including brushes inside instances', async () => {
  const d = designOf([{ width: 300, height: 100, layers: [] }])
  const brushPath = (id: string, brush: string): Layer => ({ ...base, id, name: id, type: 'path', x: 0, y: 0, width: 100, height: 1,
    d: 'M0 0H100', brush, fill: null, stroke: { type: 'color', color: '#259b8a' }, strokeWidth: 28 })
  d.brushes = BUILTIN_BRUSHES
  d.components = [{ id: 'sample', name: 'Sample', root: { ...base, id: 'root', name: 'Root', type: 'group', x: 0, y: 0,
    width: 100, height: 1, children: [brushPath('tip', 'soft-edge')] } }]
  d.artboards[0].layers = [brushPath('paint', 'bristle'), brushPath('old', 'dry-brush'), {
    ...base, type: 'instance', id: 'copy', name: 'Copy', x: 0, y: 50, width: 100, height: 1, component: 'sample', overrides: {}
  }]
  const plan = await planOf(d)
  assert.deepEqual(plan.raster, ['paint', 'copy'])
  assert.ok(plan.softRaster.has('copy'))
})

test('along strokes stay vector in the PDF plan', async () => {
  const along = { type: 'along' as const, stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }] }
  const layers: Layer[] = [
    { ...base, id: 'p', name: 'P', type: 'path', x: 10, y: 20, width: 100, height: 0, d: 'M0 0H100', fill: null, stroke: along, strokeWidth: 6, arrow: 'end' },
    { ...base, id: 'b', name: 'B', type: 'path', x: 10, y: 60, width: 100, height: 0, d: 'M0 0H100', brush: 'taper', fill: null, stroke: along, strokeWidth: 10 },
    rect('r', { stroke: along, strokeWidth: 4, strokeAlign: 'inside' })
  ]
  const d = designOf([{ width: 400, height: 500, layers }])
  d.brushes = BUILTIN_BRUSHES.filter(b => b.id === 'taper')
  const fonts = await fontsOf(d)
  const plan = await pdfPlan(d, ids(d), fonts, installed)
  assert.deepEqual(plan.raster, [])
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan, images: new Map() })
  assert.doesNotMatch(html, /<image/)
  assert.match(html, /<use xlink:href="#[^"]*ai-p-1" color="#[0-9a-f]{6}" clip-path="url\(#[^"]*ac-p-1\)"\/>/)
  assert.match(html, /<use xlink:href="#[^"]*ai-b-1"/)
  assert.match(html, /<use xlink:href="#[^"]*ai-r-1"/)
})

test('a brushed stroke stays a filled vector path in the PDF page HTML', async () => {
  const layer: Layer = {
    ...base, id: 'brush', name: 'Brush', type: 'path', x: 10, y: 20, width: 100, height: 1,
    d: 'M0 0H100', brush: 'taper', fill: null, stroke: { type: 'color', color: '#123456' }, strokeWidth: 10
  }
  const d = designOf([{ width: 150, height: 50, layers: [layer] }])
  d.brushes = BUILTIN_BRUSHES.filter(b => b.id === 'taper')
  const fonts = await fontsOf(d)
  const plan = await pdfPlan(d, ids(d), fonts, installed)
  assert.ok(!plan.raster.includes(layer.id))
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan, images: new Map() })
  assert.match(html, /<path d="M[^"]+Z"[^>]+fill="#123456" fill-rule="nonzero"\/>/)
  assert.doesNotMatch(html, /stroke="#123456"/)
})

test('pdfPlan: one face, a locked font and a missing one outlined, the blurred rect a picture, both notes', async () => {
  const d = designOf([{
    width: 1080, height: 1080,
    layers: [blurred(), text('live', 'Liberation Sans'), text('licensed', 'Locked Sans', { y: 200 }), text('gone', 'Nowhere Sans', { y: 400 })]
  }])
  const plan = await planOf(d)
  assert.equal(plan.faces.length, 1)
  assert.equal(plan.faces[0].family, 'gdpdf-1')
  assert.equal(plan.faces[0].key, pdfFaceKey(font('Liberation Sans')))
  assert.deepEqual([plan.faces[0].weight, plan.faces[0].style], [400, 'normal'])
  assert.equal(plan.faces[0].bytes, liberation)
  assert.deepEqual([...plan.outlined].sort(), ['gone', 'licensed'])
  assert.deepEqual(plan.raster, ['blurry'])
  assert.equal(RASTER_NOTE, 'Blur, shadows, soft masks and painted layers are pictures at 300 dpi in the PDF.')
  assert.equal(licenseNote('Locked Sans'), "Text in Locked Sans is drawn as shapes, since its license doesn't allow embedding it.")
  assert.ok(plan.notes.includes(RASTER_NOTE), plan.notes.join('\n'))
  assert.ok(plan.notes.includes(licenseNote('Locked Sans')), plan.notes.join('\n'))
  // once per family, however many layers use it
  const twice = designOf([{ width: 100, height: 100, layers: [text('a', 'Locked Sans'), text('b', 'Locked Sans')] }])
  assert.equal((await planOf(twice)).notes.filter(s => s === licenseNote('Locked Sans')).length, 1)
  assert.ok(!(await planOf(twice)).notes.includes(RASTER_NOTE), 'no pictures, no picture note')
})

test('canEmbedInPdf: installable, print and preview and editable embed; restricted and bitmap only do not (R10)', () => {
  assert.equal(canEmbedInPdf(withFsType(liberation, 0)), true)
  assert.equal(canEmbedInPdf(withFsType(liberation, 4)), true)
  assert.equal(canEmbedInPdf(withFsType(liberation, 8)), true)
  assert.equal(canEmbedInPdf(withFsType(liberation, 2)), false)
  assert.equal(canEmbedInPdf(withFsType(liberation, 0x0200)), false)
  // the low four bits decide, with the subsetting bit beside them
  assert.equal(canEmbedInPdf(withFsType(liberation, 0x0100 | 4)), true)
  assert.equal(canEmbedInPdf(withFsType(liberation, 0x0200 | 8)), false)
})

test('designPdfHtml: a page of its own size per artboard, one face, the blurred rect as a picture', async () => {
  const d = designOf([
    { width: 1080, height: 1080, layers: [blurred(), text('live', 'Liberation Sans')] },
    { width: 1200, height: 627, layers: [text('other', 'Liberation Sans', { runs: [run('Second')] })] }
  ])
  const fonts = await fontsOf(d)
  const plan = pdfPlan(d, ids(d), fonts, installed)
  const board = d.artboards[0]
  const box = rasterBox(d, board, board.layers[0], fonts)
  const images = new Map([['blurry', { href: 'data:image/png;base64,iVBORw0KGgo=', box }]])
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan, images })
  assert.match(html, /^<!doctype html>/)
  assert.ok(html.includes('@page p1 { size: 1080px 1080px'), html.slice(0, 600))
  assert.ok(html.includes('@page p2 { size: 1200px 627px'))
  assert.equal((html.match(/@font-face/g) ?? []).length, 1)
  assert.match(html, /@font-face \{ font-family: 'gdpdf-1'; src: url\(data:font\/ttf;base64,AAEAAA/)
  assert.equal((html.match(/<div class="page p\d">/g) ?? []).length, 2)
  assert.match(html, /<div class="page p1"><svg [^>]*viewBox="0 0 1080 1080"/)
  // the picture stands where the rect was, at its box, and the rect's filter isn't drawn
  assert.match(html, /<image x="[^"]+" y="[^"]+" width="[^"]+" height="[^"]+" preserveAspectRatio="none" xlink:href="data:image\/png;base64,iVBORw0KGgo="/)
  assert.doesNotMatch(html, /<filter/)
  // live text in the embedded face, so it can be selected and copied
  assert.match(html, /<tspan [^>]*font-family="gdpdf-1"[^>]*>Hello<\/tspan>/)
  assert.match(html, />Second<\/tspan>/)
})

test('exportDesign pdf: one Post.pdf, the blurred rect drawn at 300 dpi; without the app it refuses', async () => {
  const d = designOf([
    { width: 1080, height: 1080, layers: [blurred(), text('live', 'Liberation Sans')] },
    { width: 1200, height: 627, layers: [rect('plain')] }
  ])
  const file: DesignFile = { design: d, assets: {} }
  const drawn: { svg: string; width: number; height: number }[] = []
  const pages: string[] = []
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])
  const deps = await inMemory(file, {
    rasterize: async (svg, width, height) => (drawn.push({ svg, width, height }), png),
    pdf: async html => (pages.push(html), pdf)
  })
  const out = folder()
  const p = path.join(out, 'Post.gdesign')
  assert.deepEqual(await exportTargets(p, { format: 'pdf' }, deps), [path.join(out, 'Post.pdf')])
  const r = await exportDesign(p, { format: 'pdf' }, deps)
  assert.deepEqual(r.files, [path.join(out, 'Post.pdf')])
  assert.deepEqual(new Uint8Array(fs.readFileSync(r.files[0])), pdf)
  assert.equal(pages.length, 1, 'one PDF for both artboards')
  // titled for the design, so a reader never shows the page's URL as the title
  assert.match(pages[0], /<title>Post<\/title>/)
  assert.equal(drawn.length, 1, 'one picture')
  const box = rasterBox(d, d.artboards[0], d.artboards[0].layers[0], await fontsOf(d))
  assert.equal(drawn[0].width, Math.round(box.w * 3.125))
  assert.equal(drawn[0].height, Math.round(box.h * 3.125))
  // only the rect, in its raster box, as the editor draws it (its filter does the blur)
  assert.match(drawn[0].svg, new RegExp(`viewBox="${[box.x, box.y, box.w, box.h].map(v => +v.toFixed(2)).join(' ')}"`))
  assert.match(drawn[0].svg, /<filter /)
  assert.doesNotMatch(drawn[0].svg, /Hello|<rect width="1080"/)
  // the page holds the picture's bytes in the rect's place
  assert.ok(pages[0].includes(`xlink:href="data:image/png;base64,${Buffer.from(png).toString('base64')}"`))
  assert.ok(r.downgrades.includes(RASTER_NOTE), r.downgrades.join('\n'))
  // one artboard named: <stem> <artboard>.pdf
  const one = await exportDesign(p, { format: 'pdf', artboard: 'Board 2' }, deps)
  assert.deepEqual(one.files, [path.join(out, 'Post Board 2.pdf')])
  // without the app's window, nothing to print with
  await assert.rejects(exportDesign(p, { format: 'pdf' }, await inMemory(file, { rasterize: deps.rasterize })), { message: RENDER_NEEDS_APP })
  await assert.rejects(exportDesign(p, { format: 'pdf', out: '-' }, deps), /PDF can't be printed here/)
})

test('a layer too big for a 300 dpi picture stays vector, with a note', async () => {
  const d = designOf([{ width: 8000, height: 1000, layers: [rect('huge', { x: 0, y: 0, width: 7000, height: 400, blur: 2 })] }])
  const drawn: number[] = []
  const pages: string[] = []
  const deps = await inMemory({ design: d, assets: {} }, {
    rasterize: async w => (drawn.push(w.length), new Uint8Array(4)),
    pdf: async html => (pages.push(html), new Uint8Array(4))
  })
  const r = await exportDesign(path.join(folder(), 'Wide.gdesign'), { format: 'pdf' }, deps)
  assert.equal(drawn.length, 0)
  assert.match(pages[0], /<filter /)
  assert.ok(r.downgrades.some(s => /huge is too big for a 300 dpi picture/.test(s)), r.downgrades.join('\n'))
})

// ---------- the carry list ----------

test('carry: a rect with only an inner shadow is a picture, and its box holds the filter region', async () => {
  const inner = rect('inner', { shadows: [{ x: 0, y: 4, blur: 8, color: '#00000080', inner: true }] })
  const spread = rect('spread', { y: 500, shadows: [{ x: 30, y: 10, blur: 12, color: '#000000', spread: 6 }] })
  const d = designOf([{ width: 1080, height: 1080, layers: [inner, spread, rect('plain', { y: 800 })] }])
  const fonts = await fontsOf(d)
  const plan = pdfPlan(d, ids(d), fonts, installed)
  assert.deepEqual(plan.raster, ['inner', 'spread'])
  // the picture's box is the filter's own region, so no shadow is cut off
  const svg = designToSvg(d, 'ab1', { fonts, assets: {}, mode: 'raster' })
  const region = (id: string) => {
    const m = new RegExp(`<filter id="f-${id}-1" filterUnits="userSpaceOnUse" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`).exec(svg)!
    return m.slice(1).map(Number)
  }
  for (const l of [inner, spread]) {
    const b = rasterBox(d, d.artboards[0], l, fonts)
    assert.deepEqual([b.x, b.y, b.w, b.h].map(v => +v.toFixed(2)), region(l.id))
  }
})

test('carry: a raster box follows the groups holding the layer and the arrowheads of a shadowed line', async () => {
  const kid = rect('kid', { x: 0, y: 0, width: 100, height: 50, shadow: { x: 0, y: 0, blur: 4, color: '#000' } })
  const group = { ...base, id: 'g', name: 'g', type: 'group', x: 0, y: 0, width: 100, height: 50, rotation: 90, children: [kid] } as Layer
  const arrow = { ...base, id: 'arrow', name: 'arrow', type: 'line', x: 100, y: 600, width: 300, height: 0, stroke: { type: 'color', color: '#000' }, strokeWidth: 10, arrow: 'both', shadow: { x: 0, y: 0, blur: 2, color: '#000' } } as Layer
  const d = designOf([{ width: 1080, height: 1080, layers: [group, arrow] }])
  const fonts = await fontsOf(d)
  const b = rasterBox(d, d.artboards[0], kid, fonts)
  // turned a quarter about the group's center (50, 25): taller than wide
  assert.ok(b.h > b.w, JSON.stringify(b))
  assert.ok(Math.abs(b.x + b.w / 2 - 50) < 0.01 && Math.abs(b.y + b.h / 2 - 25) < 0.01, JSON.stringify(b))
  // the heads are 4 stroke widths past each end: the box reaches past them
  const a = rasterBox(d, d.artboards[0], arrow, fonts)
  assert.ok(a.x <= 100 - 40 && a.x + a.w >= 400 + 40, JSON.stringify(a))
  assert.ok(a.y <= 600 - 40 && a.y + a.h >= 600 + 40, JSON.stringify(a))
  // in the PDF the picture undoes the group's turn, so it lands where the layer drew
  const plan = pdfPlan(d, ids(d), fonts, installed)
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan, images: new Map([['kid', { href: 'data:image/png;base64,AA==', box: b }]]) })
  assert.match(html, /<image [^>]*transform="matrix\(0 -1 1 0 25 75\)"[^>]*xlink:href="data:image\/png;base64,AA=="/)
})

test('carry: aligned borders, decorations and arrowheads stay vector in the PDF', async () => {
  const centered = { ...base, id: 'centered', name: 'centered', type: 'path', x: 100, y: 100, width: 300, height: 100, d: 'M0 0L300 100', stroke: { type: 'color', color: '#cc0000' }, strokeWidth: 4, arrow: 'both' } as Layer
  const aligned = { ...base, id: 'aligned', name: 'aligned', type: 'path', x: 100, y: 300, width: 300, height: 200, d: 'M0 0L300 0L300 200Z', stroke: { type: 'color', color: '#0000cc' }, strokeWidth: 6, strokeAlign: 'inside', arrow: 'end', fill: { type: 'color', color: '#eeeeee' } } as Layer
  const box = rect('boxed', { y: 600, stroke: { type: 'color', color: '#000' }, strokeWidth: 8, strokeAlign: 'outside' })
  const d = designOf([{ width: 1080, height: 1080, layers: [centered, aligned, box] }])
  const fonts = await fontsOf(d)
  const plan = pdfPlan(d, ids(d), fonts, installed)
  assert.deepEqual(plan.raster, [])
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan, images: new Map() })
  assert.doesNotMatch(html, /<image/)
  assert.equal((html.match(/<marker /g) ?? []).length, 3, 'two heads on the centered path, one on the aligned one')
  assert.match(html, /marker-end="url\(#p1-m-centered-1\)"/)
  assert.match(html, /<clipPath id="p1-c-aligned-1">/)
  assert.match(html, /<clipPath id="p1-c-boxed-1"><path d="[^"]+" clip-rule="evenodd"\/>/)
  assert.match(html, /clip-path="url\(#p1-c-aligned-1\)"/)
})

test('carry: path text stays text on a path in an embedded face, and becomes glyph shapes in a locked one', async () => {
  const curve = 'M0 100C100 0 300 0 400 100'
  const live = text('live', 'Liberation Sans', { onPath: { d: curve }, width: 400, height: 100 })
  const shaped = text('shaped', 'Locked Sans', { onPath: { d: curve }, y: 400, width: 400, height: 100, runs: [run('Hello', 'Locked Sans', { caps: true })] })
  const d = designOf([{ width: 1080, height: 1080, layers: [live, shaped] }])
  const fonts = await fontsOf(d)
  const plan = pdfPlan(d, ids(d), fonts, installed)
  assert.deepEqual([...plan.outlined], ['shaped'])
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan, images: new Map() })
  const group = (id: string) => new RegExp(`<g id="p1-l-${id}"[^>]*>(.*?)</g>`).exec(html)![1]
  assert.match(group('live'), /<textPath xlink:href="#p1-t-live-1"><tspan font-family="gdpdf-1"[^>]*>Hello<\/tspan><\/textPath>/)
  assert.match(html, /<path id="p1-t-live-1" d="/)
  assert.doesNotMatch(group('shaped'), /<textPath|<text/)
  // one shape per glyph, placed along the path
  assert.ok((group('shaped').match(/<path d="/g) ?? []).length >= 1, group('shaped'))
})

test('carry: all caps writes the capitals, so the PDF copies as capitals', async () => {
  const d = designOf([{ width: 1080, height: 1080, layers: [text('caps', 'Liberation Sans', { runs: [run('hello world', 'Liberation Sans', { caps: true })] })] }])
  const fonts = await fontsOf(d)
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan: pdfPlan(d, ids(d), fonts, installed), images: new Map() })
  assert.match(html, /<tspan [^>]*font-family="gdpdf-1"[^>]*>HELLO WORLD<\/tspan>/)
  assert.doesNotMatch(html, /text-transform/)
})

test('carry: every artboard has ids of its own, so a url(#id) never finds another page\'s gradient or head', async () => {
  const shape = (): Layer[] => [
    rect('same', { fill: { type: 'linear', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] } }),
    { ...base, id: 'line', name: 'line', type: 'line', x: 0, y: 0, width: 200, height: 0, stroke: { type: 'color', color: '#000' }, strokeWidth: 2, arrow: 'end' } as Layer
  ]
  const d = designOf([{ width: 500, height: 500, layers: shape() }, { width: 500, height: 500, layers: shape() }])
  const fonts = await fontsOf(d)
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan: pdfPlan(d, ids(d), fonts, installed), images: new Map() })
  const page = (i: number) => html.split('<div class="page ')[i]
  const idsIn = (s: string) => new Set([...s.matchAll(/ id="([^"]+)"/g)].map(m => m[1]))
  const one = idsIn(page(1))
  const two = idsIn(page(2))
  assert.ok(one.size >= 4 && two.size === one.size, `${[...one]} / ${[...two]}`)
  for (const id of one) assert.ok(!two.has(id), `${id} is on both pages`)
  // and every reference on a page points at that page's own ids
  for (const [i, own] of [[1, one], [2, two]] as const) {
    for (const m of page(i).matchAll(/url\(#([^)]+)\)/g)) assert.ok(own.has(m[1]), `${m[1]} on page ${i}`)
  }
})

test('carry: underline and strikethrough are filled rects once in live text, and inside the shapes of outlined text', async () => {
  const deco = (id: string, family: string, y: number) =>
    text(id, family, { y, runs: [run('Under', family, { underline: true, color: { type: 'color', color: '#ff0000' } }), run(' struck', family, { strike: true })], stroke: { type: 'color', color: '#000000' }, strokeWidth: 1 })
  const d = designOf([{ width: 1080, height: 1080, layers: [deco('live', 'Liberation Sans', 100), deco('shaped', 'Locked Sans', 400)] }])
  const fonts = await fontsOf(d)
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan: pdfPlan(d, ids(d), fonts, installed), images: new Map() })
  const group = (id: string) => new RegExp(`<g id="p1-l-${id}"[^>]*>(.*?)</g>`).exec(html)![1]
  const rules = group('live').match(/<rect [^>]*\/>/g) ?? []
  assert.equal(rules.length, 2)
  assert.match(rules[0], /fill="#ff0000" stroke="#000000" stroke-width="1"/)
  // outlined: the rules are part of the glyph shapes, never drawn again as rects
  assert.doesNotMatch(group('shaped'), /<rect|<text/)
})

test('carry: guides and the layout grid never reach the PDF', async () => {
  const layers = (): Layer[] => [rect('a'), text('t', 'Liberation Sans')]
  const plain = designOf([{ width: 600, height: 600, layers: layers() }])
  const aided = designOf([{ width: 600, height: 600, layers: layers() }])
  aided.artboards[0].guides = [{ axis: 'x', at: 120 }, { axis: 'y', at: 300 }]
  aided.artboards[0].grid = { size: 10, columns: { count: 12, gutter: 20, margin: 40 }, color: '#00ff0033' }
  const html = async (d: Design) => {
    const fonts = await fontsOf(d)
    return designPdfHtml(d, ids(d), { fonts, assets: {}, plan: pdfPlan(d, ids(d), fonts, installed), images: new Map() })
  }
  const a = await html(aided)
  assert.equal(a, await html(plain))
  assert.doesNotMatch(a, /00ff00|guide|grid/i)
})

// ---------- more ----------

test('collectionFace makes a standalone font of one face in a collection', async () => {
  // a one-face collection made from Liberation Sans: the ttcf header, then the font with every table moved along
  const head = new Uint8Array(16)
  const hv = new DataView(head.buffer)
  hv.setUint32(0, 0x74746366)
  hv.setUint32(4, 0x00010000)
  hv.setUint32(8, 1)
  hv.setUint32(12, 16)
  const body = new Uint8Array(liberation)
  const bv = new DataView(body.buffer)
  for (let i = 0; i < bv.getUint16(4); i++) bv.setUint32(12 + i * 16 + 8, bv.getUint32(12 + i * 16 + 8) + 16)
  const ttc = new Uint8Array(16 + body.length)
  ttc.set(head)
  ttc.set(body, 16)
  const face = collectionFace(ttc, 0)!
  assert.ok(face)
  const fk = (await import('@pdf-lib/fontkit')).default
  const parsed = fk.create(face)
  assert.equal(parsed.postscriptName, fk.create(liberation).postscriptName)
  assert.equal(parsed.numGlyphs, fk.create(liberation).numGlyphs)
  assert.equal(collectionFace(ttc, 1), null)
  assert.equal(collectionFace(liberation, 0), liberation, 'a single font is itself')
})

test('pdfPlan: hidden layers and layers inside a picture need nothing; text with a shadow is part of its picture', async () => {
  const shadowed = text('lit', 'Locked Sans', { shadow: { x: 2, y: 2, blur: 4, color: '#000' } })
  const hidden = rect('hid', { visible: false, blur: 3 })
  const kid = text('kid', 'Liberation Sans')
  const group = { ...base, id: 'g', name: 'g', type: 'group', x: 100, y: 100, width: 600, height: 60, blur: 1, children: [kid] } as Layer
  const paint = { ...base, id: 'paint', name: 'paint', type: 'paint', x: 0, y: 0, width: 10, height: 10, asset: 'assets/none.png' } as Layer
  const d = designOf([{ width: 1080, height: 1080, layers: [shadowed, hidden, group, paint] }])
  const plan = await planOf(d)
  assert.deepEqual(plan.raster, ['lit', 'g', 'paint'])
  assert.equal(plan.faces.length, 0)
  assert.equal(plan.outlined.size, 0)
  assert.deepEqual(plan.notes, [RASTER_NOTE])
})

// ---------- fix round 1 ----------

/** Exports a design to PDF with fake app deps, giving the page printed and the reply. */
async function pdfOf(d: Design, o: { outlines?: boolean; name?: string } = {}) {
  const pages: string[] = []
  const deps = await inMemory({ design: d, assets: {} }, { rasterize: async () => new Uint8Array(4), pdf: async html => (pages.push(html), new Uint8Array(4)) })
  const r = await exportDesign(path.join(folder(), `${o.name ?? 'Post'}.gdesign`), { format: 'pdf', ...(o.outlines === undefined ? {} : { outlines: o.outlines }) }, deps)
  return { html: pages[0], r }
}

test('R27: a logo (text as outlines in SVG) still embeds its face in a PDF, with live text', async () => {
  const d = newDesign('logo')
  assert.equal(d.textAsOutlines, true)
  d.artboards[0].layers.push(text('word', 'Liberation Sans'))
  const { html, r } = await pdfOf(d)
  assert.equal((html.match(/@font-face/g) ?? []).length, 1)
  assert.match(html, /<tspan [^>]*font-family="gdpdf-1"[^>]*>Hello<\/tspan>/)
  assert.ok(!r.downgrades.includes(SHAPES_NOTE))
})

test('R27: outlines: true draws every text as shapes and says so, keeping the font notes', async () => {
  const d = designOf([{ width: 1080, height: 1080, layers: [text('live', 'Liberation Sans'), text('licensed', 'Locked Sans', { y: 300 })] }])
  const { html, r } = await pdfOf(d, { outlines: true })
  assert.doesNotMatch(html, /<text|@font-face/)
  assert.equal(SHAPES_NOTE, 'Text is drawn as shapes.')
  assert.ok(r.downgrades.includes(SHAPES_NOTE), r.downgrades.join('\n'))
  assert.ok(r.downgrades.includes(licenseNote('Locked Sans')), r.downgrades.join('\n'))
})

test('R27: a missing font and a restricted font each give their note in the reply', async () => {
  const d = designOf([{ width: 1080, height: 1080, layers: [text('licensed', 'Locked Sans'), text('gone', 'Nowhere Sans', { y: 300 }), text('live', 'Liberation Sans', { y: 500 })] }])
  const { html, r } = await pdfOf(d)
  assert.ok(r.downgrades.includes(licenseNote('Locked Sans')), r.downgrades.join('\n'))
  assert.ok(r.downgrades.includes(missingNote('Nowhere Sans')), r.downgrades.join('\n'))
  assert.equal(missingNote('Nowhere Sans'), "Text in Nowhere Sans is drawn as shapes, since its font isn't installed.")
  // both still show, as shapes, and the embeddable one stays text
  for (const id of ['licensed', 'gone']) assert.doesNotMatch(new RegExp(`<g id="p1-l-${id}"[^>]*>(.*?)</g>`).exec(html)![1], /<text/)
  assert.match(html, />Hello<\/tspan>/)
})

test('an installed font whose bytes can\'t be read gets its own note, not "isn\'t installed"', async () => {
  const d = designOf([{ width: 100, height: 100, layers: [text('t', 'Liberation Sans')] }])
  const plan = pdfPlan(d, ids(d), await fontsOf(d), () => null)
  assert.deepEqual([...plan.outlined], ['t'])
  assert.equal(unreadableNote('Liberation Sans'), "Text in Liberation Sans is drawn as shapes, since its font file couldn't be read.")
  assert.deepEqual(plan.notes, [unreadableNote('Liberation Sans')])
})

test('outlined path text is exactly the shapes textPaths places along the path', async () => {
  const layer = text('shaped', 'Locked Sans', { onPath: { d: 'M0 100C100 0 300 0 400 100' }, width: 400, height: 100, runs: [run('Hello you', 'Locked Sans')] })
  const d = designOf([{ width: 1080, height: 1080, layers: [layer] }])
  const fonts = await fontsOf(d)
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan: pdfPlan(d, ids(d), fonts, installed), images: new Map() })
  const drawn = [...new RegExp(`<g id="p1-l-shaped"[^>]*>(.*?)</g>`).exec(html)![1].matchAll(/<path d="([^"]+)"/g)].map(m => m[1])
  const expected = textPaths(layer, fonts).map(p => p.d)
  assert.ok(expected.length && expected.every(d => d.length > 0))
  assert.deepEqual(drawn, expected)
  // and they differ from the same text set straight, so they follow the path
  const straight = textPaths({ ...layer, onPath: undefined }, fonts).map(p => p.d)
  assert.notDeepEqual(drawn, straight)
})

test('outlined underline and strikethrough are inside the text\'s shapes: one more shape each, no rects', async () => {
  const plain = text('shaped', 'Locked Sans', { runs: [run('Under', 'Locked Sans'), run(' struck', 'Locked Sans')] })
  const ruled = text('shaped', 'Locked Sans', { runs: [run('Under', 'Locked Sans', { underline: true }), run(' struck', 'Locked Sans', { strike: true })] })
  const shapes = async (l: TextLayer) => {
    const d = designOf([{ width: 1080, height: 1080, layers: [l] }])
    const fonts = await fontsOf(d)
    const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan: pdfPlan(d, ids(d), fonts, installed), images: new Map() })
    const g = new RegExp(`<g id="p1-l-shaped"[^>]*>(.*?)</g>`).exec(html)![1]
    assert.doesNotMatch(g, /<rect|<text/)
    return { count: (g.match(/<path d="/g) ?? []).length, expected: textPaths(l, fonts).length }
  }
  const a = await shapes(plain)
  const b = await shapes(ruled)
  assert.equal(b.count, a.count + 2)
  assert.equal(b.count, b.expected)
})

test('the PDF title is the design\'s name, escaped', async () => {
  const d = designOf([{ width: 100, height: 100, layers: [rect('a')] }])
  const { html } = await pdfOf(d, { name: "Tom & Jerry's" })
  assert.match(html, /<title>Tom &amp; Jerry&apos;s<\/title>/)
  // and anything a file name can't hold, given straight to the page
  assert.match(designPdfHtml(d, ids(d), { fonts: await fontsOf(d), assets: {}, plan: await planOf(d), images: new Map(), title: '<b>"x"' }), /<title>&lt;b&gt;&quot;x&quot;<\/title>/)
})

test('connector labels embed the fallback face when it may be embedded, and are noted as shapes when not', async () => {
  const a = rect('a', { x: 0, y: 0, width: 100, height: 100 })
  const b = rect('b', { x: 400, y: 0, width: 100, height: 100 })
  const link = { ...base, id: 'link', name: 'link', type: 'connector', x: 0, y: 0, width: 0, height: 0, from: { layer: 'a' }, to: { layer: 'b' }, route: 'straight', arrow: 'end', label: 'yes' } as Layer
  const d = designOf([{ width: 600, height: 200, layers: [a, b, link] }])
  const fonts = await fontsOf(d)
  const embedded = pdfPlan(d, ids(d), fonts, installed)
  assert.equal(embedded.faces.length, 1)
  const html = designPdfHtml(d, ids(d), { fonts, assets: {}, plan: embedded, images: new Map() })
  assert.match(html, /<tspan [^>]*font-family="gdpdf-1"[^>]*>yes<\/tspan>/)
  const shaped = pdfPlan(d, ids(d), fonts, ref => (ref.family === 'Liberation Sans' ? locked : null))
  assert.deepEqual(shaped.notes, [LABELS_NOTE])
  assert.doesNotMatch(designPdfHtml(d, ids(d), { fonts, assets: {}, plan: shaped, images: new Map() }), /<text/)
  // and through the op, which fetches the label's font
  const r = await pdfOf(d)
  assert.match(r.html, />yes<\/tspan>/)
})

// ---------- R28: text as outlines is a design setting ----------

test('R28: op settings turns text as outlines on and off, one undo step, saved in the design', async () => {
  const file: DesignFile = { design: newDesign('instagram'), assets: {} }
  const services = { fonts: await fontsOf(file.design) }
  const on = await applyDesignOp(file, { op: 'settings', textAsOutlines: true }, services)
  assert.deepEqual(on.result, { textAsOutlines: true })
  assert.equal(on.file!.design.textAsOutlines, true)
  assert.equal(on.summary, 'turned text as outlines on')
  assert.equal(describeOp('settings', 'design'), 'Changed text as outlines')
  // the same value again changes nothing (no undo step)
  assert.equal((await applyDesignOp(on.file!, { op: 'settings', textAsOutlines: true }, services)).file, undefined)
  const off = await applyDesignOp(on.file!, { op: 'settings', textAsOutlines: false }, services)
  assert.equal('textAsOutlines' in off.file!.design, false, 'off is stored as no key, as a design from before')
  await assert.rejects(applyDesignOp(file, { op: 'settings' }, services), /"settings" needs textAsOutlines/)
  await assert.rejects(applyDesignOp(file, { op: 'settings', textAsOutlines: 'maybe' }, services), /textAsOutlines must be true or false/)
  // through a file on disk: saved, and read back
  const p = path.join(folder(), 'Saved.gdesign')
  fs.writeFileSync(p, await designZipBytes(file))
  await runOffline(p, { op: 'settings', textAsOutlines: true })
  assert.equal((await readDesignZip(new Uint8Array(fs.readFileSync(p)))).design.textAsOutlines, true)
  await runOffline(p, { op: 'settings', textAsOutlines: false })
  assert.equal((await readDesignZip(new Uint8Array(fs.readFileSync(p)))).design.textAsOutlines, undefined)
})

test('pdfPlan pictures a soft-masked group and leaves a clip mask as vector', async () => {
  const masked = (id: string, maskMode?: 'luminance'): Layer => ({
    ...base, id, name: id, type: 'group', clip: true, maskMode, x: 0, y: 0, width: 300, height: 300,
    children: [rect(id + '-mask'), rect(id + '-ink')]
  })
  const d = designOf([{ width: 600, height: 400, layers: [masked('soft', 'luminance'), masked('clip')] }])
  const plan = await planOf(d)
  assert.deepEqual(plan.raster, ['soft'])
  assert.ok(plan.notes.includes('Blur, shadows, soft masks and painted layers are pictures at 300 dpi in the PDF.'))
})

test('a soft mask PDF picture includes transformed ink beyond group bounds', async () => {
  const picture: Layer = {
    ...base, id: 'soft', name: 'Soft', type: 'group', x: 100, y: 100, width: 100, height: 100, clip: true,
    maskMode: 'alpha', maskInvert: true,
    children: [rect('fade', { x: 100, y: 100, width: 100, height: 100 }),
      rect('ink', { x: 100, y: 100, width: 200, height: 100, scaleX: 2 })]
  }
  const parent: Layer = {
    ...base, id: 'parent', name: 'Parent', type: 'group', x: 100, y: 100, width: 100, height: 100, rotation: 90,
    children: [picture]
  }
  const d = designOf([{ width: 600, height: 600, layers: [parent] }])
  const fonts = await fontsOf(d)
  const out = (await applyDesignOp({ design: d, assets: {} }, { op: 'export', format: 'pdf' }, { fonts })).result as {
    html: string; pictures: { svg: string; width: number; height: number }[]
  }
  assert.equal(out.pictures.length, 1)
  assert.match(out.pictures[0].svg, /viewBox="100 0 100 400"/)
  assert.match(out.pictures[0].svg, /<mask /)
  assert.deepEqual([out.pictures[0].width, out.pictures[0].height], [313, 1250])
  assert.match(out.html, /<image [^>]*x="100" y="0" width="100" height="400"/)
})

test('pdfPlan honors outermost component instance visibility overrides in each occurrence', async () => {
  const hidden: Layer = {
    ...base, visible: false, id: 'hidden', name: 'Hidden mask', type: 'group', x: 0, y: 0, width: 300, height: 400,
    clip: true, maskMode: 'alpha', children: [rect('hidden-fade'), rect('hidden-ink')]
  }
  const shown: Layer = {
    ...hidden, visible: true, id: 'shown', name: 'Shown mask', children: [rect('shown-fade'), rect('shown-ink')]
  }
  const instance = (id: string, component: string, overrides: Record<string, Override> = {}): Layer => ({
    ...base, id, name: id, type: 'instance', component, overrides, x: 0, y: 0, width: 300, height: 400
  })
  const revealed = instance('reveal', 'outer', { hidden: { visible: true }, shown: { visible: false } })
  const concealed = instance('conceal', 'outer', { shown: { visible: false } })
  const d = designOf([{ width: 600, height: 600, layers: [concealed, revealed] }])
  d.components = [{ id: 'inner', name: 'Inner', root: {
    ...hidden, visible: true, id: 'root', clip: undefined, maskMode: undefined, children: [hidden, shown]
  } }, { id: 'outer', name: 'Outer', root: {
    ...hidden, visible: true, id: 'outer-root', clip: undefined, maskMode: undefined,
    children: [instance('nested', 'inner', { hidden: { visible: false }, shown: { visible: true } })]
  } }]
  const plan = await planOf(d)
  assert.deepEqual(plan.raster, ['reveal'])
  assert.deepEqual([...plan.softRaster], ['reveal'])
})

test('a fitted PDF picture preserves the inverse of strongly scaled ancestors', async () => {
  const group = (id: string, scaleX: number, children: Layer[]): Layer => ({
    ...base, id, name: id, type: 'group', x: 0, y: 0, width: 0, height: 0, scaleX, children
  })
  const fitted: Layer = {
    ...group('scaled-mask', 0.00025, [rect('fade', { x: 0, y: 0, width: 0.2 }), rect('ink', { x: 0, y: 0, width: 0.2 })]),
    clip: true, maskMode: 'alpha'
  } as Layer
  const d = designOf([{ width: 600, height: 600, layers: [group('outer', 2000, [group('inner', 2000, [fitted])])] }])
  const fonts = await fontsOf(d)
  const result = (await applyDesignOp({ design: d, assets: {} }, { op: 'export', format: 'pdf' }, { fonts })).result as {
    html: string; pictures: { width: number }[]
  }
  assert.equal(result.pictures[0].width, 625)
  const transform = result.html.match(/<image [^>]*transform="([^"]+)"/)?.[1]
  const matrix = parseTransform(transform)
  assert.ok(matrix)
  assert.equal(matrix[0] * 2000 * 2000, 1)
})

test('a small soft mask fits the visible part of oversized content and retains the group blur', async () => {
  const picture: Layer = {
    ...base, id: 'soft', name: 'Soft', type: 'group', x: 0, y: 0, width: 6000, height: 100,
    clip: true, maskMode: 'alpha', blur: 2, children: [
      rect('fade', { x: 200, y: 200, width: 100, height: 100 }),
      rect('ink', { x: 0, y: 200, width: 6000, height: 100 })
    ]
  }
  const d = designOf([{ width: 600, height: 600, layers: [picture] }])
  const fonts = await fontsOf(d)
  const result = (await applyDesignOp({ design: d, assets: {} }, { op: 'export', format: 'pdf' }, { fonts })).result as {
    notes: string[]; pictures: { svg: string; width: number; height: number }[]
  }
  assert.equal(result.pictures.length, 1)
  assert.match(result.pictures[0].svg, /viewBox="192 192 116 116"/)
  assert.deepEqual([result.pictures[0].width, result.pictures[0].height], [363, 363])
  assert.deepEqual(result.notes, [RASTER_NOTE])
})


test('a fitted PDF picture crops transparent or invisible page margins even when the mask is inverted', async () => {
  const picture: Layer = {
    ...base, id: 'soft', name: 'Soft', type: 'group', x: -6000, y: 0, width: 6600, height: 100,
    clip: true, maskMode: 'alpha', maskInvert: true, children: [
      rect('fade', { x: 25, y: 25, width: 50, height: 50 }),
      rect('ink', { x: -6000, y: 0, width: 6600, height: 100 })
    ]
  }
  const d = designOf([{ width: 600, height: 600, layers: [picture] }])
  const fonts = await fontsOf(d)
  const result = (await applyDesignOp({ design: d, assets: {} }, { op: 'export', format: 'pdf' }, { fonts })).result as {
    notes: string[]; pictures: { svg: string; width: number }[]
  }
  assert.equal(result.pictures.length, 1)
  assert.match(result.pictures[0].svg, /viewBox="0 0 600 100"/)
  assert.equal(result.pictures[0].width, 1875)
  assert.deepEqual(result.notes, [RASTER_NOTE])
})
