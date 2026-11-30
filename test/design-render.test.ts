import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { DOMParser } from '@xmldom/xmldom'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign, walk } from '../src/shared/design/model'
import { connectorPath, designToSvg, layerToSvg } from '../src/shared/design/render'
import { cornerRadii, shapePath } from '../src/shared/design/shapes'
import { IDENTITY, apply, mul, parsePath, parseTransform, pathBounds } from '../src/shared/design/path'
import { trimPath, trimPoints } from '../src/shared/design/arrows'
import { cleanSvg } from '../src/shared/design/svgClean'
import { cleanText, decorations, layoutText, num, shownText, textOutlines, textPaths, textReport } from '../src/shared/design/text'
import type { Component, Design, FontRef, Layer, TextLayer, TextRun } from '../src/shared/design/types'

import { animatedDesign } from './fixtures/animated'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const LIB: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal' }
const FOX = 'The quick brown fox jumps over the lazy dog'

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
const rect = (id: string, name: string, extra: Partial<Layer> = {}): Layer =>
  ({ ...base, ...box(10, 10, 100, 50), id, name, type: 'rect', fill: { type: 'color', color: '#ff0000' }, ...extra }) as Layer
const text = (id: string, runs: TextRun[] | string, extra: Partial<TextLayer> = {}): TextLayer => ({
  ...base, ...box(0, 0, 300, 400), id, name: 'Text ' + id, type: 'text', mode: 'box', align: 'left', valign: 'top',
  runs: typeof runs === 'string' ? [{ text: runs, font: LIB, size: 32 }] : runs, ...extra
})

function designOf(...layers: Layer[]): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers.push(...layers)
  return d
}
/** Liberation Sans for every font the design names, or nothing (every font missing) with `missing`. */
const fontsOf = (d: Design, missing = false): Promise<FontSource> =>
  fontsFor(d, {}, async () => (missing ? null : liberation), liberation)

function parse(svg: string): Document {
  return new DOMParser({ onError: (level, msg) => { throw new Error(`${level}: ${msg}`) } })
    .parseFromString(svg, 'image/svg+xml') as unknown as Document
}
const lineText = (l: { spans: { text: string }[] }) => l.spans.map(s => s.text).join('')
const byId = (doc: Document, id: string): Element | null => {
  const all = doc.getElementsByTagName('*')
  for (let i = 0; i < all.length; i++) if (all[i].getAttribute('id') === id) return all[i]
  return null
}
const children = (el: Element, tag: string): Element[] => {
  const out: Element[] = []
  for (let i = 0; i < el.childNodes.length; i++) {
    const n = el.childNodes[i] as Element
    if (n.nodeType === 1 && n.tagName === tag) out.push(n)
  }
  return out
}

test('box text wraps at the box width on spaces', async () => {
  const layer = text('t1', FOX)
  const layout = layoutText(layer, await fontsOf(designOf(layer)))
  // Liberation Sans at 32 px: The 55.14, quick 74.70, brown 87.16, fox 42.69, jumps 85.36, over 62.25, the 44.48,
  // lazy 56.91, dog 53.39, space 8.89. "The quick brown fox" is 286.36 and "jumps over the lazy" is 275.67.
  assert.deepEqual(layout.lines.map(lineText), ['The quick brown fox', 'jumps over the lazy', 'dog'])
  assert.equal(layout.lines.length, 3)
  assert.ok(Math.abs(layout.lines[0].width - 286.36) < 0.05, `line 1 is ${layout.lines[0].width}`)
  assert.ok(Math.abs(layout.height - 3 * 32 * 1.2) < 1e-6)
  // first baseline at top plus the ascent (1854 / 2048 of 32 px)
  assert.ok(Math.abs(layout.lines[0].y - (32 * 1854) / 2048) < 1e-6)
  assert.ok(Math.abs(layout.lines[1].y - layout.lines[0].y - 38.4) < 1e-6)
  assert.equal(layout.overflow, false)
})

test('point text never wraps', async () => {
  const layer = text('t1', FOX, { mode: 'point', width: 50 })
  const layout = layoutText(layer, await fontsOf(designOf(layer)))
  assert.equal(layout.lines.length, 1)
  assert.equal(lineText(layout.lines[0]), FOX)
  assert.equal(layout.overflow, false)
})

test('a box too short for its text overflows', async () => {
  const layer = text('t1', FOX, { height: 40 })
  const fonts = await fontsOf(designOf(layer))
  assert.equal(layoutText(layer, fonts).overflow, true)
  assert.deepEqual(textReport(layer, fonts), { missingFont: false, overflow: true })
})

test('a word wider than the box breaks by letter', async () => {
  const layer = text('t1', 'Supercalifragilistic', { width: 100 })
  const layout = layoutText(layer, await fontsOf(designOf(layer)))
  assert.ok(layout.lines.length > 1)
  assert.equal(layout.lines.map(lineText).join(''), 'Supercalifragilistic')
  for (const l of layout.lines) assert.ok(l.width <= 100 + 1e-6)
})

test('alignment, justify, newlines and mixed runs', async () => {
  const center = text('c', 'Hi', { align: 'center' })
  const fonts = await fontsOf(designOf(center))
  const c = layoutText(center, fonts).lines[0]
  assert.ok(Math.abs(c.x - (300 - c.width) / 2) < 1e-6)
  const justified = layoutText(text('j', FOX, { align: 'justify' }), fonts)
  assert.ok(Math.abs(justified.lines[0].width - 300) < 1e-6)
  assert.ok(Math.abs(justified.lines[1].width - 300) < 1e-6)
  assert.ok(justified.lines[2].width < 100, 'the last line is not stretched')
  assert.equal(layoutText(text('n', 'a\nb'), fonts).lines.length, 2)
  const mixed = layoutText(text('m', [{ text: 'Big ', font: LIB, size: 40 }, { text: 'small', font: LIB, size: 10 }]), fonts)
  assert.equal(mixed.lines.length, 1)
  assert.deepEqual(mixed.lines[0].spans.map(s => s.run), [0, 1])
  assert.ok(Math.abs(mixed.height - 48) < 1e-6, 'line height is 1.2 times the largest run')
  assert.equal(layoutText(text('o', FOX), fonts, 'Hello').lines.map(lineText).join('|'), 'Hello')
})

const logoName = '<Logo & "Mark">'
function sampleDesign(): Design {
  const d = designOf(
    rect('r1', logoName),
    {
      ...base, ...box(0, 0, 400, 400), id: 'g1', name: 'Group', type: 'group',
      children: [rect('r2', 'Inner', { fill: { type: 'style', ref: 'Brand' } }), text('t1', FOX, { y: 100 })]
    } as Layer
  )
  d.styles.colors.push({ name: 'Brand', color: '#123abc' })
  return d
}

test('designToSvg output parses and names every layer', async () => {
  const d = sampleDesign()
  const fonts = await fontsOf(d)
  for (const mode of ['raster', 'export'] as const) {
    const svg = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode })
    const doc = parse(svg)
    const root = doc.documentElement
    assert.equal(root.getAttribute('width'), '1080')
    assert.equal(root.getAttribute('viewBox'), '0 0 1080 1080')
    walk(d.artboards[0].layers, l => {
      const g = byId(doc, `l-${l.id}`)
      assert.ok(g, `layer ${l.id} has a group`)
      assert.equal(g!.getAttribute('inkscape:label'), l.name)
      assert.equal(g!.getAttribute('data-name'), l.name)
    })
    assert.equal(byId(doc, 'l-r1')!.getAttribute('inkscape:groupmode'), 'layer')
    assert.equal(byId(doc, 'l-r2')!.getAttribute('inkscape:groupmode'), null)
    assert.ok(svg.includes('data-name="&lt;Logo &amp; &quot;Mark&quot;&gt;"'))
    assert.ok(!svg.includes(logoName))
    assert.ok(svg.includes('fill="#123abc"'), 'the style paint resolves to its color')
  }
})

test('text is outlines in raster mode and one tspan per line in export mode', async () => {
  const d = sampleDesign()
  const fonts = await fontsOf(d)
  const raster = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' }))
  assert.equal(raster.getElementsByTagName('text').length, 0)
  assert.ok(byId(raster, 'l-t1')!.getElementsByTagName('path').length >= 3)
  const exported = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' }))
  const texts = byId(exported, 'l-t1')!.getElementsByTagName('text')
  assert.equal(texts.length, 1)
  const lines = children(texts[0], 'tspan')
  assert.deepEqual(lines.map(l => l.textContent), ['The quick brown fox', 'jumps over the lazy', 'dog'])
  assert.equal(lines[0].getAttribute('font-family'), 'Liberation Sans')
  assert.ok(Number(lines[1].getAttribute('y')) > Number(lines[0].getAttribute('y')))
  const outlined = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export', outlines: true }))
  assert.equal(outlined.getElementsByTagName('text').length, 0)
})

test('the same input renders byte for byte the same, with ids from the layer id', async () => {
  const d = designOf(
    rect('r1', 'Grad', {
      fill: { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff80' }] },
      shadow: { x: 2, y: 2, blur: 4, color: '#00000080' }
    })
  )
  const fonts = await fontsOf(d)
  const a = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  assert.equal(a, designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' }))
  const doc = parse(a)
  assert.equal(byId(doc, 'g-r1-1')!.tagName, 'linearGradient')
  assert.equal(byId(doc, 'f-r1-1')!.tagName, 'filter')
  assert.ok(a.includes('fill="url(#g-r1-1)"'))
  assert.ok(!/#[0-9a-f]{8}"/i.test(a), 'eight digit colors become a color plus an opacity')
})

test('hidden layers are skipped in raster mode and display none in export mode', async () => {
  const d = designOf(rect('r1', 'Hidden', { visible: false }))
  const fonts = await fontsOf(d)
  assert.ok(!designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' }).includes('l-r1'))
  const exported = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' }))
  assert.equal(byId(exported, 'l-r1')!.getAttribute('display'), 'none')
})

test('a layer outside its timing window is hidden at that time', async () => {
  const d = designOf(rect('r1', 'Later', { timing: { start: 2, end: 4 } }))
  const fonts = await fontsOf(d)
  const at = (seconds: number) => designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds })
  assert.ok(!at(1).includes('l-r1'))
  assert.ok(at(3).includes('l-r1'))
  assert.ok(!at(4).includes('l-r1'))
  assert.ok(!at(5).includes('l-r1'))
})

test('a clipping group clips the rest to its first child, which keeps its group but is not drawn', async () => {
  const d = designOf({
    ...base, ...box(0, 0, 200, 200), id: 'g1', name: 'Masked', type: 'group', clip: true,
    children: [{ ...rect('m1', 'Mask'), type: 'ellipse' } as Layer, rect('r1', 'Photo')]
  } as Layer)
  const doc = parse(designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster' }))
  const clip = byId(doc, 'c-g1-1')!
  assert.equal(clip.tagName, 'clipPath')
  assert.equal(clip.getElementsByTagName('ellipse').length, 1)
  const mask = byId(doc, 'l-m1')!
  assert.equal(mask.getAttribute('inkscape:label'), 'Mask')
  assert.equal(mask.getAttribute('data-name'), 'Mask')
  assert.equal(clip.parentNode, mask, 'the mask layer holds its clip path, which never draws')
  assert.equal(children(mask, 'ellipse').length, 0)
  assert.equal((byId(doc, 'l-r1')!.parentNode as Element).getAttribute('clip-path'), 'url(#c-g1-1)')
})

test('opacity, blend, rotation and scale go on the layer group', async () => {
  const d = designOf(rect('r1', 'R', { opacity: 0.5, blend: 'multiply', rotation: 45, scaleX: 2 }))
  const one = layerToSvg(d, d.artboards[0].layers[0], { fonts: await fontsOf(d), assets: {}, mode: 'export' })
  const g = byId(parse(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape">${one}</svg>`), 'l-r1')!
  assert.equal(g.getAttribute('opacity'), '0.5')
  assert.equal(g.getAttribute('style'), 'mix-blend-mode:multiply')
  assert.match(g.getAttribute('transform')!, /^rotate\(45 60 35\) translate\(60 35\) scale\(2 1\) translate\(-60 -35\)$/)
})

test('an instance draws its component with overrides by inner layer id', async () => {
  const comp: Component = {
    id: 'c1', name: 'Button',
    root: {
      ...base, ...box(0, 0, 200, 60), id: 'root', name: 'Button', type: 'group',
      children: [rect('bg', 'Bg', { ...box(0, 0, 200, 60) }), text('label', 'Label', { ...box(0, 0, 200, 60), mode: 'point' })]
    } as Layer & { type: 'group' }
  }
  const inst = { ...base, ...box(100, 100, 400, 120), id: 'i1', name: 'Buy', type: 'instance', component: 'c1', overrides: { label: { text: 'Hello' }, bg: { fill: { type: 'color', color: '#00ff00' } } } } as Layer
  const d = designOf(inst, { ...inst, id: 'i2', component: 'nope' } as Layer)
  d.components.push(comp)
  const fonts = await fontsOf(d)
  const svg = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  const doc = parse(svg)
  assert.ok(svg.includes('>Hello<'))
  assert.ok(!svg.includes('Label<'))
  assert.ok(svg.includes('fill="#00ff00"'))
  assert.ok(svg.includes('translate(100 100) scale(2 2)'))
  assert.equal(byId(doc, 'l-i2')!.childNodes.length, 0, 'an unknown component draws nothing')
  assert.ok(byId(doc, 'l-i1-label'), 'inner layers get ids scoped by the instance')
})

test('a component that contains an instance of itself stops instead of recursing', async () => {
  const comp: Component = {
    id: 'loop', name: 'Loop',
    root: {
      ...base, ...box(0, 0, 100, 100), id: 'lr', name: 'Loop', type: 'group',
      children: [rect('lbox', 'Box'), { ...base, ...box(0, 0, 50, 50), id: 'li', name: 'Again', type: 'instance', component: 'loop', overrides: {} } as Layer]
    } as Layer & { type: 'group' }
  }
  const d = designOf({ ...base, ...box(0, 0, 100, 100), id: 'i1', name: 'Loop', type: 'instance', component: 'loop', overrides: {} } as Layer)
  d.components.push(comp)
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster' })
  parse(svg)
  assert.equal(svg.split('<rect').length - 1, 2, 'the background and the box once')
})

test('an svg layer is an image in raster mode and its cleaned fragment inline in export mode', async () => {
  const inner = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle id="c" cx="5" cy="5" r="5" onclick="x()"/></svg>'
  const d = designOf({ ...base, ...box(0, 0, 50, 50), id: 's1', name: 'Kept', type: 'svg', svg: inner } as Layer)
  const fonts = await fontsOf(d)
  const raster = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' })
  const img = parse(raster).getElementsByTagName('image')[0]
  assert.ok(img)
  assert.ok(img.getAttribute('xlink:href')!.startsWith('data:image/svg+xml;base64,'))
  assert.ok(!raster.includes('<circle'))
  assert.equal(new TextDecoder().decode(Uint8Array.from(atob(img.getAttribute('xlink:href')!.split(',')[1]), c => c.charCodeAt(0))), inner)
  const exported = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  assert.ok(!exported.includes('<image'))
  assert.ok(exported.includes('<svg x="0" y="0" width="50" height="50" viewBox="0 0 10 10" preserveAspectRatio="none"><circle id="s1-c" cx="5" cy="5" r="5"/></svg>'))
  assert.ok(!exported.includes('onclick'), 'the fragment is cleaned again on the way out')
})

test('images embed their asset and a missing asset draws nothing', async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const d = designOf(
    { ...base, ...box(0, 0, 50, 50), id: 'p1', name: 'Photo', type: 'image', asset: 'assets/abc.png', fit: 'cover' } as Layer,
    { ...base, ...box(0, 0, 50, 50), id: 'p2', name: 'Gone', type: 'image', asset: 'assets/def.jpg' } as Layer
  )
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: { 'assets/abc.png': png }, mode: 'raster' })
  const imgs = parse(svg).getElementsByTagName('image')
  assert.equal(imgs.length, 1)
  assert.equal(imgs[0].getAttribute('xlink:href'), 'data:image/png;base64,iVBORwECAw==')
  assert.equal(imgs[0].getAttribute('preserveAspectRatio'), 'xMidYMid slice')
})

test('a missing font renders through the fallback and reports missingFont', async () => {
  const layer = text('t1', FOX, { runs: [{ text: FOX, font: { family: 'No Such Font', weight: 400, style: 'normal' }, size: 32 }] })
  const d = designOf(layer)
  const fonts = await fontsOf(d, true)
  assert.deepEqual(textReport(layer, fonts), { missingFont: true, overflow: false })
  assert.equal(layoutText(layer, fonts).lines.length, 3)
  const raster = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' }))
  assert.ok(byId(raster, 'l-t1')!.getElementsByTagName('path').length >= 3)
  const exported = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  assert.ok(exported.includes('font-family="No Such Font"'), 'export names the family it asked for')
})

test('stored glyphs draw when the font is missing', async () => {
  const layer = text('t1', 'Hi', { x: 5, y: 7, glyphs: 'M0 0L10 0L10 10Z' })
  const d = designOf(layer)
  const missing = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d, true), assets: {}, mode: 'raster' })
  assert.ok(missing.includes('d="M0 0L10 0L10 10Z" transform="translate(5 7)"'))
  const present = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster' })
  assert.ok(!present.includes('M0 0L10 0L10 10Z'))
})

test('text and names drop characters XML cannot hold', async () => {
  const layer = text('t1', 'a\u0001b & <c>', { name: 'x\u0007y' })
  const d = designOf(layer)
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'export' })
  parse(svg)
  assert.ok(svg.includes('data-name="xy"'))
  assert.ok(svg.includes('ab &amp; &lt;c&gt;'))
  const smile = String.fromCodePoint(0x1f600)
  const odd = 'a' + String.fromCharCode(0xd800) + 'b' + String.fromCharCode(0xdc00) + String.fromCharCode(0xfffe) + smile + '\t\n'
  assert.equal(cleanText(odd), 'ab' + smile + '\t\n')
})

test('connectors route between boxes and draw markers and a label', async () => {
  const a = rect('a', 'A', box(0, 0, 100, 100))
  const b = rect('b', 'B', box(300, 200, 100, 100))
  const conn = (id: string, extra: object): Layer =>
    ({ ...base, ...box(0, 0, 0, 0), id, name: id, type: 'connector', from: { layer: 'a' }, to: { layer: 'b' }, route: 'straight', arrow: 'end', ...extra }) as Layer
  const straight = conn('s', { label: 'sends' })
  const elbow = conn('o', { route: 'orthogonal', arrow: 'both' })
  const fixed = conn('p', { points: [[1, 2], [3, 4]] })
  const dangling = conn('d', { to: { layer: 'gone' } })
  const d = designOf(a, b, straight, elbow, fixed, dangling)
  const board = d.artboards[0]
  const s = connectorPath(d, board, straight)
  assert.equal(s.length, 2)
  // center (50,50) to (350,250): leaves A through its right side and enters B through its left side
  assert.deepEqual(s.map(p => p.map(v => Math.round(v * 100) / 100)), [[100, 83.33], [300, 216.67]])
  assert.deepEqual(connectorPath(d, board, elbow), [[100, 50], [200, 50], [200, 250], [300, 250]])
  assert.deepEqual(connectorPath(d, board, fixed), [[1, 2], [3, 4]])
  assert.deepEqual(connectorPath(d, board, dangling), [], 'a connector whose end layer is missing has no route')
  const fonts = await fontsOf(d)
  const svg = designToSvg(d, board.id, { fonts, assets: {}, mode: 'export' })
  const doc = parse(svg)
  assert.equal(byId(doc, 'm-s-1')!.tagName, 'marker')
  assert.ok(byId(doc, 'm-o-2'), 'a start marker for arrow both')
  assert.equal(byId(doc, 'l-s')!.getElementsByTagName('polyline')[0].getAttribute('marker-end'), 'url(#m-s-1)')
  const label = byId(doc, 'l-s')!.getElementsByTagName('text')[0]
  assert.equal(label.textContent, 'sends')
  assert.equal(label.getElementsByTagName('tspan')[0].getAttribute('font-size'), '14')
  assert.equal(byId(doc, 'l-s')!.getElementsByTagName('rect')[0].getAttribute('fill'), '#ffffff')
  assert.equal(byId(doc, 'l-d')!.childNodes.length, 0, 'and draws nothing')
})

test("stored glyphs paint a gradient over their own box, not shifted by the box's position", async () => {
  const fill = { type: 'linear' as const, angle: 0, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#ffffff' }] }
  const layer = text('t1', [{ text: 'Hi', font: LIB, size: 32, color: fill }], { ...box(100, 50, 40, 20), glyphs: 'M0 0L10 0L10 10Z' })
  const d = designOf(layer)
  const doc = parse(designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d, true), assets: {}, mode: 'export' }))
  const grad = doc.getElementsByTagName('linearGradient')[0]
  // the path is translated to (100, 50), so the gradient runs 0..40 in its own space
  assert.deepEqual(['x1', 'y1', 'x2', 'y2'].map(a => grad.getAttribute(a)), ['0', '10', '40', '10'])
})

test('a filter region covers the glyphs and their shadow, past the box', async () => {
  const shadow = { x: 0, y: 12, blur: 24, color: '#00000080' }
  const probe = text('p1', [{ text: 'Hi', font: LIB, size: 40 }], { ...box(0, 0, 600, 400), shadow })
  const point = text('p2', [{ text: 'Hello', font: LIB, size: 40 }], { ...box(100, 100, 10, 10), mode: 'point', shadow })
  const d = designOf(probe, point)
  const fonts = await fontsOf(d)
  const doc = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' }))
  const reach = 3 * 12 // three deviations of a 24 px blur radius
  for (const layer of [probe, point]) {
    const f = byId(doc, `f-${layer.id}-1`)!
    assert.equal(f.getAttribute('filterUnits'), 'userSpaceOnUse')
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(a => Number(f.getAttribute(a)))
    const line = layoutText(layer, fonts).lines[0]
    const inkTop = line.y - (40 * 1854) / 2048
    const inkBottom = line.y + (40 * 434) / 2048
    assert.ok(x <= line.x - reach && x + w >= line.x + line.width + reach, `${layer.id} covers the line and its blur`)
    assert.ok(y <= inkTop, `${layer.id} covers the glyph tops`)
    assert.ok(y + h >= inkBottom + 12 + reach, `${layer.id} covers the shadow below the glyphs`)
  }
})

test('a fill override on a text layer replaces every run color', async () => {
  const comp: Component = {
    id: 'c1', name: 'Tag',
    root: {
      ...base, ...box(0, 0, 200, 60), id: 'root', name: 'Tag', type: 'group',
      children: [text('label', [
        { text: 'Red ', font: LIB, size: 20, color: { type: 'color', color: '#ff0000' } },
        { text: 'Blue', font: LIB, size: 20, color: { type: 'color', color: '#0000ff' } }
      ], box(0, 0, 200, 60))]
    } as Layer & { type: 'group' }
  }
  const d = designOf({ ...base, ...box(0, 0, 200, 60), id: 'i1', name: 'Tag', type: 'instance', component: 'c1', overrides: { label: { fill: { type: 'color', color: '#00ff00' } } } } as Layer)
  d.components.push(comp)
  const fonts = await fontsOf(d)
  for (const mode of ['raster', 'export'] as const) {
    const svg = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode })
    assert.ok(svg.includes('fill="#00ff00"'), mode)
    assert.ok(!svg.includes('#ff0000') && !svg.includes('#0000ff'), `${mode}: no run keeps its own color`)
  }
})

test('valign middle and bottom place the block in the box, and right align ends lines at the box edge', async () => {
  const fonts = await fontsOf(designOf(text('x', FOX)))
  const ascent = (32 * 1854) / 2048
  const height = 3 * 32 * 1.2
  const middle = layoutText(text('m', FOX, { valign: 'middle' }), fonts)
  assert.ok(Math.abs(middle.lines[0].y - ((400 - height) / 2 + ascent)) < 1e-6)
  const bottom = layoutText(text('b', FOX, { valign: 'bottom' }), fonts)
  assert.ok(Math.abs(bottom.lines[0].y - (400 - height + ascent)) < 1e-6)
  assert.ok(Math.abs(bottom.lines[2].y - (400 - 38.4 + ascent)) < 1e-6)
  const right = layoutText(text('r', FOX, { align: 'right', x: 10 }), fonts)
  for (const l of right.lines) assert.ok(Math.abs(l.x + l.width - 310) < 1e-6)
  const last = right.lines[0].spans[right.lines[0].spans.length - 1]
  assert.ok(Math.abs(last.x + last.width - 310) < 1e-6)
})

test('a rotated and scaled instance turns about its box and maps the component into it', async () => {
  const comp: Component = {
    id: 'c1', name: 'Box',
    root: { ...base, ...box(10, 20, 100, 60), id: 'root', name: 'Box', type: 'group', children: [rect('in', 'In', box(10, 20, 100, 60))] } as Layer & { type: 'group' }
  }
  const d = designOf({ ...base, ...box(100, 100, 400, 120), rotation: 90, scaleX: 2, id: 'i1', name: 'Turned', type: 'instance', component: 'c1', overrides: {} } as Layer)
  d.components.push(comp)
  const doc = parse(designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster' }))
  const g = byId(doc, 'l-i1')!
  assert.equal(g.getAttribute('transform'), 'rotate(90 300 160) translate(300 160) scale(2 1) translate(-300 -160)')
  assert.equal(children(g, 'g')[0].getAttribute('transform'), 'translate(100 100) scale(4 2) translate(-10 -20)')
  assert.ok(byId(doc, 'l-i1-in'))
})

test('hostile path data, font families, colors and blends stay inside their attributes', async () => {
  const evil = '"/><script>alert(1)</script><x a="'
  const d = designOf(
    { ...rect('p1', 'P'), type: 'path', d: evil } as Layer,
    rect('r1', 'R', { fill: { type: 'color', color: '#fff" onload="alert(1)' }, blend: 'multiply;x:url(y)' as any }),
    text('t1', [{ text: 'Hi', font: { family: 'Evil" onload="alert(1)', weight: 400, style: 'normal' }, size: 20 }])
  )
  const fonts = await fontsOf(d)
  for (const mode of ['raster', 'export'] as const) {
    const doc = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode }))
    assert.equal(doc.getElementsByTagName('script').length, 0)
    const all = doc.getElementsByTagName('*')
    for (let i = 0; i < all.length; i++) assert.equal(all[i].getAttribute('onload'), null, `${mode}: no onload`)
    assert.equal(byId(doc, 'l-p1')!.getElementsByTagName('path')[0].getAttribute('d'), evil)
    assert.equal(byId(doc, 'l-r1')!.getElementsByTagName('rect')[0].getAttribute('fill'), '#000000')
    assert.equal(byId(doc, 'l-r1')!.getAttribute('style'), null)
    if (mode === 'export') {
      const span = byId(doc, 'l-t1')!.getElementsByTagName('tspan')[0]
      assert.equal(span.getAttribute('font-family'), `'Evil" onload="alert(1)'`)
    }
  }
})

test('letter breaks keep graphemes, leading spaces wrap, negative boxes flip, sizes clamp', async () => {
  const fonts = await fontsOf(designOf(text('x', FOX)))
  const accented = 'e' + String.fromCharCode(0x301)
  const g = layoutText(text('g', accented + accented, { width: 1 }), fonts)
  assert.deepEqual(g.lines.map(lineText), [accented, accented])
  const lead = layoutText(text('s', ' '.repeat(10) + 'quick', { width: 100 }), fonts)
  assert.deepEqual(lead.lines.map(lineText), ['', 'quick'])
  const flipped = layoutText(text('n', FOX, { x: 300, width: -300, y: 400, height: -400 }), fonts)
  assert.deepEqual(flipped.lines.map(lineText), ['The quick brown fox', 'jumps over the lazy', 'dog'])
  assert.equal(flipped.lines[0].x, 0)
  assert.ok(Math.abs(flipped.lines[0].y - (32 * 1854) / 2048) < 1e-6)
  assert.equal(num(1e308), '1e+308')
  assert.equal(num(-1e308, 4), '-1e+308')
  assert.equal(num(Infinity), '0')
  const tiny = text('z', [{ text: 'Hi', font: LIB, size: -5 }])
  const d = designOf(tiny)
  assert.ok(designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'export' }).includes('font-size="0"'))
})

/** A design with a picture, a gradient, a shadow, a clip group and an arrowed connector: every kind of id a drawing makes. */
function idHeavy(): { d: Design; assets: Record<string, Uint8Array> } {
  const png = new Uint8Array(fs.readFileSync('resources/icon.png'))
  const asset = 'assets/' + 'b'.repeat(64) + '.png'
  const grad = { type: 'linear' as const, angle: 45, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }
  const d = designOf(
    rect('r1', 'Grad', { fill: grad, shadow: { x: 2, y: 2, blur: 4, color: '#00000080' } }),
    { ...base, ...box(200, 10, 80, 80), id: 'img', name: 'Pic', type: 'image', asset, fit: 'cover' } as Layer,
    { ...base, ...box(10, 200, 100, 100), id: 'g1', name: 'Clip', type: 'group', clip: true, children: [rect('m1', 'Mask'), rect('k1', 'Kid', { fill: grad })] } as Layer,
    { ...base, ...box(0, 0, 0, 0), id: 'c1', name: 'Link', type: 'connector', from: { layer: 'r1' }, to: { layer: 'img' }, route: 'straight', arrow: 'both', stroke: { type: 'color', color: '#333333' } } as Layer
  )
  return { d, assets: { [asset]: png } }
}

test('two drawings with different id prefixes share no ids, and every url(#...) points inside its own drawing', async () => {
  const { d, assets } = idHeavy()
  const fonts = await fontsOf(d)
  const draw = (idPrefix?: string) => designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'raster', idPrefix })
  const ids = (svg: string) => [...svg.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])
  const refs = (svg: string) => [...svg.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1])
  const a = draw('e1-')
  const b = draw('e2-')
  assert.ok(refs(a).length >= 5, 'gradients, filter, clip and markers are pointed to')
  for (const [svg, other] of [[a, b], [b, a]]) {
    const own = new Set(ids(svg))
    for (const r of refs(svg)) assert.ok(own.has(r), `${r} is in its own drawing`)
    const theirs = new Set(ids(other))
    for (const id of own) assert.ok(!theirs.has(id), `${id} is not in the other drawing`)
  }
  assert.ok(ids(a).every(id => id.startsWith('e1-')))
  // without a prefix the drawing is what it always was (exports and look stay the same for the same design)
  assert.equal(draw(), draw(''))
  assert.ok(ids(draw()).some(id => id.startsWith('l-')))
  parse(a)
})

test('a picture is encoded once however many times its design is drawn, and the editor can draw it from a URL of its own', async () => {
  const { imageEncodes } = await import('../src/shared/design/render')
  const { d, assets } = idHeavy()
  const fonts = await fontsOf(d)
  const before = imageEncodes.calls
  const first = designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'raster' })
  const second = designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'raster' })
  designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'export' })
  assert.equal(imageEncodes.calls - before, 1, 'one asset, encoded once')
  assert.equal(first, second)
  assert.ok(first.includes('xlink:href="data:image/png;base64,'))
  const asked: string[] = []
  const hooked = designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'raster', imageUrl: (_b, mime) => (asked.push(mime), 'blob:gd/1') })
  assert.deepEqual(asked, ['image/png'])
  assert.ok(hooked.includes('xlink:href="blob:gd/1"'))
  assert.equal(imageEncodes.calls - before, 1)
  // exports always carry the picture itself
  assert.ok(designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'export', imageUrl: () => 'blob:no' }).includes('data:image/png;base64,'))
})

test('cornerRadii: radii win over radius, a negative one reads as 0, and too big shrink together to fit the box', () => {
  const r = (extra: Partial<Layer>) => cornerRadii(rect('r', 'R', { ...box(0, 0, 100, 50), ...extra }))
  assert.deepEqual(r({ radii: [10, 20, 30, 40] }), [10, 20, 30, 40])
  // the top's two corners want 120 of 100 px and the sides 60 of 50: one factor, 50 / 60, for all four
  assert.deepEqual(r({ radii: [60, 60, 0, 0] }), [50, 50, 0, 0])
  assert.deepEqual(r({ radius: 80 }), [25, 25, 25, 25])
  assert.deepEqual(r({ radius: 8, radii: [-4, 4, 4, 4] }), [0, 4, 4, 4])
  assert.deepEqual(r({}), [0, 0, 0, 0])
})

test('a uniform radius draws rx and ry; per-corner radii draw a path that survives cleanSvg in every mode', async () => {
  const d = designOf(rect('u', 'Uniform', { radius: 8 }), rect('p', 'Corners', { ...box(200, 10, 100, 50), radii: [8, 8, 0, 0] }))
  const fonts = await fontsOf(d)
  for (const mode of ['raster', 'export'] as const) {
    const svg = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode })
    assert.match(svg, /<rect [^>]*rx="8" ry="8"/, mode)
    const doc = parse(svg)
    const paths = Array.from(doc.getElementsByTagName('path'))
    assert.equal(paths.length, 1, `${mode}: one path for the rect with corners`)
    const rects = Array.from(doc.getElementsByTagName('rect')).filter(e => e.getAttribute('rx'))
    assert.equal(rects.length, 1, `${mode}: only the uniform rect has rx`)
    // it starts where the top left curve ends, 8 px in along the top, and runs clockwise
    assert.match(paths[0].getAttribute('d') ?? '', /^M208 10/)
    if (mode === 'export') {
      const clean = cleanSvg(svg)
      assert.ok(clean.svg.includes(paths[0].getAttribute('d')!), 'cleanSvg keeps the path')
      assert.deepEqual(clean.removed, [])
    }
  }
})

// ---------- border alignment, caps and joins (R18, R20) ----------

const sq = (extra: Partial<Layer> = {}): Layer =>
  rect('r', 'R', { ...box(0, 0, 100, 100), stroke: { type: 'color', color: '#000000' }, strokeWidth: 10, ...extra })
async function drawn(l: Layer, mode: 'raster' | 'export' = 'export'): Promise<string> {
  const d = designOf(l)
  return designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode })
}
const clipD = (svg: string): string => parse(svg).getElementsByTagName('clipPath')[0].getElementsByTagName('path')[0].getAttribute('d')!

test('a centered border draws exactly as before border alignment', async () => {
  const d = designOf(sq())
  const out = layerToSvg(d, d.artboards[0].layers[0], { fonts: await fontsOf(d), assets: {}, mode: 'export' })
  assert.equal(
    out,
    '<g id="l-r" data-name="R" inkscape:label="R" inkscape:groupmode="layer"><rect x="0" y="0" width="100" height="100" fill="#ff0000" stroke="#000000" stroke-width="10"/></g>'
  )
  assert.equal(await drawn(sq({ strokeAlign: 'center' })), await drawn(sq()))
})

test('an inside border is the stroke at twice its width clipped to the shape', async () => {
  for (const mode of ['raster', 'export'] as const) {
    const svg = await drawn(sq({ strokeAlign: 'inside' }), mode)
    assert.equal(svg.split('<clipPath').length - 1, 1, mode)
    assert.match(svg, /stroke-width="20"/)
    assert.match(svg, /clip-path="url\(#/)
    assert.doesNotMatch(svg, /clip-rule/)
    // the fill is drawn on its own, without the stroke
    assert.match(svg, /<rect [^>]*fill="#ff0000"\/>/)
    const doc = parse(svg)
    const clip = doc.getElementsByTagName('clipPath')[0]
    const stroked = Array.from(doc.getElementsByTagName('*')).find(e => e.getAttribute('stroke-width') === '20')!
    assert.equal(stroked.getAttribute('clip-path'), `url(#${clip.getAttribute('id')})`)
    assert.equal(stroked.getAttribute('fill'), 'none')
  }
})

test('an outside border clips to an even-odd ring of its reach and the shape, and both survive cleanSvg', async () => {
  const svg = await drawn(sq({ strokeAlign: 'outside' }))
  assert.match(svg, /clip-rule="evenodd"/)
  const d = clipD(svg)
  // the box grown by the border's reach (4 widths for miter joins, Ruling 16b), then the shape
  assert.match(d, /^M-40 -40/)
  assert.equal((d.match(/M/g) ?? []).length, 2)
  // round and bevel joins have no tips past 2 widths
  assert.match(clipD(await drawn(sq({ strokeAlign: 'outside', join: 'round' }))), /^M-20 -20/)
  assert.match(clipD(await drawn(sq({ strokeAlign: 'outside', join: 'bevel' }))), /^M-20 -20/)
  for (const s of [svg, await drawn(sq({ strokeAlign: 'inside' }))]) {
    const clean = cleanSvg(s)
    assert.deepEqual(clean.removed, [])
    assert.match(clean.svg, /<clipPath/)
    assert.match(clean.svg, /clip-path="url\(#/)
  }
  assert.match(cleanSvg(svg).svg, /clip-rule="evenodd"/)
})

test('an outside border on a rect with one rounded corner clips to that corner', async () => {
  const d = clipD(await drawn(sq({ strokeAlign: 'outside', radii: [20, 0, 0, 0] })))
  // the shape's part starts where the top left curve ends and closes with that curve
  assert.match(d, /M20 0/)
  assert.match(d, /A20 20 0 0 1 20 0/)
})

test('aligned borders on ellipses and paths, and ids that take the drawing prefix', async () => {
  assert.match(await drawn({ ...sq({ strokeAlign: 'inside' }), type: 'ellipse' } as Layer), /<clipPath/)
  const p = { ...sq({ strokeAlign: 'outside' }), x: 50, y: 50, type: 'path', d: 'M0 0L100 0L100 100Z' } as Layer
  const ps = await drawn(p)
  // the stroke is drawn where the path is (translated), and its clip is in that same space
  const stroked = Array.from(parse(ps).getElementsByTagName('path')).find(x => x.getAttribute('stroke-width') === '20')!
  assert.equal(stroked.getAttribute('transform'), 'translate(50 50)')
  assert.match(clipD(ps), /^M-40 -40/)
  const d = designOf(sq({ strokeAlign: 'inside' }))
  const pre = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'export', idPrefix: 'i0a1b2c-' })
  assert.match(pre, /<clipPath id="i0a1b2c-c-r-1"/)
  assert.match(pre, /clip-path="url\(#i0a1b2c-c-r-1\)"/)
})

test("an outside border's clip and filter region both hold a sharp corner's miter tip (Ruling 16b)", async () => {
  // a triangle 100 wide and 100 high: at the apex (50, 0) the doubled 20 px stroke's miter reaches 10 / sin(atan(0.5))
  // = 22.36 px up (its miter ratio, 2.24, is under SVG's limit of 4, so the tip is drawn)
  const tipY = -10 / Math.sin(Math.atan(0.5))
  const tri = (extra: Partial<Layer> = {}): Layer =>
    ({ ...sq({ strokeAlign: 'outside' }), type: 'path', d: 'M50 0L100 100L0 100Z', ...extra }) as Layer
  const top = (d: string): number => Number(/^M(-?[\d.]+) (-?[\d.]+)/.exec(d)![2])
  assert.ok(top(clipD(await drawn(tri()))) < tipY, 'the clip box reaches past the tip')
  const doc = parse(await drawn(tri({ blur: 1 })))
  const filter = doc.getElementsByTagName('filter')[0]
  assert.ok(Number(filter.getAttribute('y')) < tipY, `the filter region (y ${filter.getAttribute('y')}) reaches past the tip`)
  // the apex's x is inside the filter region too
  const fx = Number(filter.getAttribute('x'))
  assert.ok(fx < 50 && fx + Number(filter.getAttribute('width')) > 50)
})

test('a border with no stroke, or on a line, draws centered', async () => {
  assert.doesNotMatch(await drawn(sq({ strokeAlign: 'inside', stroke: null })), /clipPath/)
  assert.doesNotMatch(await drawn({ ...sq({ strokeAlign: 'inside' }), type: 'line' } as Layer), /clipPath/)
})

test('caps and joins are written when set and not the default', async () => {
  assert.match(await drawn({ ...sq({ cap: 'round' }), type: 'line' } as Layer), /stroke-linecap="round"/)
  assert.match(await drawn(sq({ join: 'bevel' })), /stroke-linejoin="bevel"/)
  assert.doesNotMatch(await drawn(sq({ cap: 'butt', join: 'miter' })), /stroke-linecap|stroke-linejoin/)
  // an aligned border keeps them on its stroke
  assert.match(await drawn(sq({ strokeAlign: 'inside', join: 'round' })), /stroke-width="20"[^>]*stroke-linejoin="round"/)
})

// ---------- Task 12c: several shadows, inner shadows and spread (R17) ----------

/** The one filter a drawing holds. */
const filterOf = (svg: string): string => {
  const m = /<filter [^]*?<\/filter>/.exec(svg)
  assert.ok(m, 'the drawing has a filter')
  return m[0]
}
const drop = (more: Record<string, unknown> = {}) => ({ x: 0, y: 4, blur: 8, color: '#00000040', ...more })

test('a 1a layer with one shadow draws exactly the filter it drew before several shadows came in', async () => {
  const svg = await drawn(rect('r1', 'R', { shadow: { x: 2, y: 3, blur: 4, color: '#00000080' } }))
  // captured from this commit's parent (b178702)
  assert.equal(
    filterOf(svg),
    '<filter id="f-r1-1" filterUnits="userSpaceOnUse" x="-9" y="-9" width="138" height="88" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceAlpha" stdDeviation="2"/><feOffset dx="2" dy="3" result="o"/>' +
      '<feFlood flood-color="#000000" flood-opacity="0.502"/><feComposite in2="o" operator="in" result="s"/>' +
      '<feMerge result="m"><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
  )
  assert.match(svg, /filter="url\(#f-r1-1\)"/)
})

test('a 1a group with its own shadow and plain children draws exactly the filter it drew before', async () => {
  const kid = (id: string, x: number, more: Partial<Layer> = {}) => rect(id, id, { ...box(x, 20, 100, 50), ...more })
  const g = {
    ...base, ...box(10, 20, 260, 50), id: 'g1', name: 'G', type: 'group', shadow: { x: 2, y: 3, blur: 4, color: '#00000080' },
    children: [kid('k1', 10), kid('k2', 170, { stroke: { type: 'color', color: '#000000' }, strokeWidth: 6 })]
  } as Layer
  // captured from this commit's parent (b178702)
  assert.equal(
    filterOf(await drawn(g)),
    '<filter id="f-g1-1" filterUnits="userSpaceOnUse" x="-9" y="-5" width="304" height="100" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceAlpha" stdDeviation="2"/><feOffset dx="2" dy="3" result="o"/>' +
      '<feFlood flood-color="#000000" flood-opacity="0.502"/><feComposite in2="o" operator="in" result="s"/>' +
      '<feMerge result="m"><feMergeNode in="s"/><feMergeNode in="SourceGraphic"/></feMerge></filter>'
  )
})

test('several shadows, spread and inner shadows draw in one filter that survives cleanSvg', async () => {
  const two = await drawn(rect('r1', 'R', { shadows: [drop(), drop({ y: 12, blur: 24 })] }))
  assert.equal(filterOf(two).match(/<feOffset /g)?.length, 2)
  // drop shadows go under the layer in list order
  assert.match(filterOf(two), /<feMerge result="m"><feMergeNode in="s"\/><feMergeNode in="s1"\/><feMergeNode in="SourceGraphic"\/><\/feMerge>/)
  const wide = await drawn(rect('r1', 'R', { shadows: [drop({ spread: 4 })] }))
  assert.match(filterOf(wide), /<feMorphology in="SourceAlpha" operator="dilate" radius="4"[^>]*\/><feGaussianBlur in="p"/)
  const narrow = await drawn(rect('r1', 'R', { shadows: [drop({ spread: -2 })] }))
  assert.match(filterOf(narrow), /<feMorphology in="SourceAlpha" operator="erode" radius="2"/)
  const inner = await drawn(rect('r1', 'R', { shadows: [drop(), drop({ inner: true })] }))
  const merge = /<feMerge result="m">([^]*?)<\/feMerge>/.exec(filterOf(inner))![1]
  const nodes = [...merge.matchAll(/in="([^"]+)"/g)].map(m => m[1])
  assert.equal(nodes.length, 3)
  assert.ok(nodes.indexOf('SourceGraphic') < nodes.length - 1, `the inner shadow draws over the layer: ${nodes.join(', ')}`)
  assert.equal(nodes.indexOf('SourceGraphic'), 1, 'the drop shadow draws under it')
  // the inner shadow comes from the inverted alpha and is kept to the layer's own shape
  assert.match(filterOf(inner), /<feFuncA type="table" tableValues="1 0"\/>/)
  assert.match(filterOf(inner), /in2="SourceAlpha" operator="in"/)
  // the layer blur goes over the merged result
  assert.match(filterOf(await drawn(rect('r1', 'R', { shadows: [drop({ inner: true })], blur: 3 }))), /<\/feMerge><feGaussianBlur in="m" stdDeviation="3"\/><\/filter>$/)
  for (const s of [two, wide, narrow, inner]) {
    const clean = cleanSvg(s)
    assert.deepEqual(clean.removed, [])
    assert.equal(filterOf(clean.svg).replace(/\s+/g, ' '), filterOf(s).replace(/\s+/g, ' '), 'cleanSvg keeps the filter as it is')
    assert.match(clean.svg, /filter="url\(#f-r1-1\)"/)
  }
})

test("a shadow's offset and spread grow the filter region so nothing is cut off", async () => {
  // the rect's box starts at x 10
  const f = filterOf(await drawn(rect('r1', 'R', { shadows: [drop({ x: 10, y: 0, blur: 0, spread: 5 })] })))
  const x = Number(/ x="(-?[\d.]+)"/.exec(f)![1])
  assert.ok(x <= 10 - 15, `the region starts at ${x}`)
  // a group's region holds its children's own shadows
  const kid = rect('k1', 'K', { ...box(0, 0, 100, 100), shadows: [drop({ x: 40, y: 0, blur: 0 })] })
  const g = { ...base, ...box(0, 0, 100, 100), id: 'g1', name: 'G', type: 'group', blur: 2, children: [kid] } as Layer
  const gf = /<filter id="f-g1[^]*?<\/filter>/.exec(await drawn(g))![0]
  const gx = Number(/ x="(-?[\d.]+)"/.exec(gf)![1])
  const gw = Number(/ width="([\d.]+)"/.exec(gf)![1])
  assert.ok(gx + gw >= 140, `the group's region reaches the child's shadow: ${gx} + ${gw}`)
})

// ---------- Task 12d: arrowheads on lines and paths (R21) ----------

const ink = { type: 'color' as const, color: '#112233' }
const aline = (extra: Record<string, unknown> = {}): Layer =>
  ({ ...base, ...box(0, 0, 100, 0), id: 'ln', name: 'L', type: 'line', stroke: ink, strokeWidth: 2, ...extra }) as Layer
const markerPaths = (svg: string): string[] => Array.from(parse(svg).getElementsByTagName('marker')).map(m => m.getElementsByTagName('path')[0].getAttribute('d')!)

test('a line with an end arrow draws one end marker, the connector triangle', async () => {
  const svg = await drawn(aline({ arrow: 'end' }))
  assert.equal(svg.split('marker-end="url(#').length - 1, 1)
  assert.equal(svg.split('marker-start').length - 1, 0)
  assert.deepEqual(markerPaths(svg), ['M0 0L10 5L0 10Z'])
  assert.match(svg, /<marker id="m-ln-1" /)
  assert.match(svg, /<line [^>]*marker-end="url\(#m-ln-1\)"/)
})

test('a start arrow points back along the line, and both draws both', async () => {
  const start = await drawn(aline({ arrow: 'start' }))
  assert.match(start, /marker-start="url\(#/)
  assert.doesNotMatch(start, /marker-end/)
  assert.deepEqual(markerPaths(start), ['M10 0L0 5L10 10Z'])
  const both = await drawn(aline({ arrow: 'both' }))
  assert.match(both, /marker-end="url\(#/)
  assert.match(both, /marker-start="url\(#/)
  assert.equal(markerPaths(both).length, 2)
})

test('no arrow, or none, or no stroke, draws no marker', async () => {
  assert.doesNotMatch(await drawn(aline()), /marker/)
  assert.doesNotMatch(await drawn(aline({ arrow: 'none' })), /marker/)
  assert.doesNotMatch(await drawn(aline({ arrow: 'end', stroke: null, fill: null })), /marker/)
})

test("an arrow takes its stroke color, or a gradient's first stop", async () => {
  assert.match(await drawn(aline({ arrow: 'end' })), /<marker [^>]*><path d="[^"]*" fill="#112233"\/>/)
  const grad = { type: 'linear' as const, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }
  assert.match(await drawn(aline({ arrow: 'end', stroke: grad })), /<marker [^>]*><path d="[^"]*" fill="#ff0000"\/>/)
})

test('a path with both arrows has both on its path element, and the markers survive cleanSvg', async () => {
  const p = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0C50 0 50 100 100 100', fill: null, stroke: ink, strokeWidth: 3, arrow: 'both' } as Layer
  const svg = await drawn(p)
  // the curve stops a head length (12) short at both ends
  assert.match(svg, /<path d="M[^"]*C[^"]*"[^>]*marker-start="url\(#m-p1-\d\)"/)
  assert.match(svg, /<path d="M[^"]*C[^"]*"[^>]*marker-end="url\(#m-p1-\d\)"/)
  const clean = cleanSvg(svg)
  assert.equal(clean.svg.split('<marker').length - 1, 2)
  assert.match(clean.svg, /marker-start="url\(#/)
  assert.match(clean.svg, /marker-end="url\(#/)
  assert.deepEqual(clean.removed, [])
})

test('an arrow on a path with an inside border is drawn unclipped, so the clip never cuts it', async () => {
  const p = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0L100 0L100 100Z', fill: null, stroke: ink, strokeWidth: 4, strokeAlign: 'inside', arrow: 'end' } as Layer
  const svg = await drawn(p)
  const clipped = Array.from(parse(svg).getElementsByTagName('path')).filter(e => e.getAttribute('clip-path'))
  assert.equal(clipped.length, 1)
  assert.equal(clipped[0].getAttribute('marker-end'), null)
  assert.match(svg, /<path [^>]*marker-end="url\(#/)
})

test("ids of arrow markers take the drawing's prefix", async () => {
  const d = designOf(aline({ arrow: 'end' }))
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'export', idPrefix: 'x1-' } as never)
  assert.match(svg, /<marker id="x1-m-ln-1"/)
  assert.match(svg, /marker-end="url\(#x1-m-ln-1\)"/)
})

test('a blurred line with an end arrow has a filter region reaching 8 px past its end', async () => {
  const svg = await drawn(aline({ arrow: 'end', blur: 1 }))
  const f = parse(svg).getElementsByTagName('filter')[0]
  const right = Number(f.getAttribute('x')) + Number(f.getAttribute('width'))
  // the line ends at 100; arrowheads are 4 stroke widths (8), the blur reaches 3 more
  assert.ok(right >= 111, `region right edge ${right}`)
  const plain = parse(await drawn(aline({ blur: 1 }))).getElementsByTagName('filter')[0]
  assert.ok(Number(plain.getAttribute('x')) + Number(plain.getAttribute('width')) < 111)
})

// ---------- Task 12d: polygon and star paths (R22) ----------

const verts = (d: string): [number, number][] => parsePath(d).filter(s => s.c !== 'Z').map(s => [s.v[0], s.v[1]] as [number, number])

test('shapePath makes a triangle that fills its box, first point at the top middle', () => {
  assert.equal(shapePath({ kind: 'polygon', count: 3 }, 100, 100), 'M50 0L100 100L0 100Z')
})

test('a four sided polygon touches all four sides', () => {
  const b = pathBounds(parsePath(shapePath({ kind: 'polygon', count: 4 }, 100, 100)))!
  assert.deepEqual([b.x, b.y, b.w, b.h], [0, 0, 100, 100])
})

test('a 7 point star in 120x80 keeps every vertex within the box and touches all four sides', () => {
  const d = shapePath({ kind: 'star', count: 7 }, 120, 80)
  const v = verts(d)
  assert.equal(v.length, 14)
  for (const [x, y] of v) assert.ok(x >= 0 && x <= 120 && y >= 0 && y <= 80, `${x},${y}`)
  const b = pathBounds(parsePath(d))!
  assert.deepEqual([b.x, b.y, b.w, b.h].map(n => Math.round(n * 100) / 100), [0, 0, 120, 80])
})

test('a star takes its inner radius from ratio, and a ratio of 1 is a polygon of twice the points', () => {
  const d = shapePath({ kind: 'star', count: 5, ratio: 0.5 }, 100, 100)
  assert.equal(verts(d).length, 10)
  assert.notEqual(d, shapePath({ kind: 'star', count: 5 }, 100, 100))
  // coordinates are rounded to 0.01
  for (const [x, y] of verts(d)) assert.equal(Math.round(x * 100) / 100, x), assert.equal(Math.round(y * 100) / 100, y)
})

test('an arrow on a path with an outside border is drawn unclipped too, and a marker-only path survives cleanSvg', async () => {
  const p = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0L100 0L100 100Z', fill: null, stroke: ink, strokeWidth: 4, strokeAlign: 'outside', arrow: 'both' } as Layer
  const svg = await drawn(p)
  const paths = Array.from(parse(svg).getElementsByTagName('path')).filter(e => e.getAttribute('d') === 'M0 0L100 0L100 100Z')
  const clipped = paths.filter(e => e.getAttribute('clip-path'))
  assert.equal(clipped.length, 1)
  assert.equal(clipped[0].getAttribute('marker-end'), null)
  const heads = paths.filter(e => e.getAttribute('marker-end'))
  assert.equal(heads.length, 1)
  assert.equal(heads[0].getAttribute('clip-path'), null)
  assert.ok(heads[0].getAttribute('marker-start'))
  assert.equal(heads[0].getAttribute('stroke'), null)
  // the unpainted copy that only carries markers is kept by cleanSvg, with its markers
  const clean = cleanSvg(svg)
  assert.deepEqual(clean.removed, [])
  const kept = Array.from(parse(clean.svg).getElementsByTagName('path')).filter(e => e.getAttribute('marker-end') && !e.getAttribute('stroke'))
  assert.equal(kept.length, 1)
  assert.equal(clean.svg.split('<marker').length - 1, 2)
})

// ---------- Task 12d2: sharp arrow tips ----------

const refXOf = (svg: string, i: number): number => Number(parse(svg).getElementsByTagName('marker')[i].getAttribute('refX'))
const fnum = (s: string | null): number => Number(s)
/** The drawn path's data: the last path element (the markers' are in defs, before it). */
const shapeD = (svg: string): string => {
  const all = parse(svg).getElementsByTagName('path')
  return all.item(all.length - 1)!.getAttribute('d')!
}

test('a horizontal 100 px line, stroke 4, with an end arrow stops at the head base, 16 px short of the tip', async () => {
  const svg = await drawn(aline({ arrow: 'end', strokeWidth: 4, cap: 'round' }))
  const line = parse(svg).getElementsByTagName('line')[0]
  // the head is 4 stroke widths (16) long; its base (refX 0) sits on the line's new end, so its tip is at 100
  assert.equal(fnum(line.getAttribute('x2')), 84)
  assert.equal(fnum(line.getAttribute('x1')), 0)
  assert.equal(refXOf(svg, 0), 0)
  assert.equal(fnum(parse(svg).getElementsByTagName('marker')[0].getAttribute('markerWidth')) * 4, 16)
})

test('a start arrow cuts the start, and both cut both, with the heads seated on the cut ends', async () => {
  const start = parse(await drawn(aline({ arrow: 'start', strokeWidth: 4 }))).getElementsByTagName('line')[0]
  assert.deepEqual([fnum(start.getAttribute('x1')), fnum(start.getAttribute('x2'))], [16, 100])
  const bothSvg = await drawn(aline({ arrow: 'both', strokeWidth: 4, cap: 'square' }))
  const both = parse(bothSvg).getElementsByTagName('line')[0]
  assert.deepEqual([fnum(both.getAttribute('x1')), fnum(both.getAttribute('x2'))], [16, 84])
  // the start head points back along the line, so its base is its x of 10
  assert.deepEqual([refXOf(bothSvg, 0), refXOf(bothSvg, 1)], [0, 10])
})

test('a line shorter than its heads is not cut, and its heads keep their tips on the ends', async () => {
  const svg = await drawn(aline({ arrow: 'end', strokeWidth: 4, ...box(0, 0, 10, 0) }))
  assert.equal(fnum(parse(svg).getElementsByTagName('line')[0].getAttribute('x2')), 10)
  assert.equal(refXOf(svg, 0), 10)
})

test('a curved path stops a head length short along its end tangent', async () => {
  const p = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0C50 0 50 100 100 100', fill: null, stroke: ink, strokeWidth: 3, arrow: 'end' } as Layer
  const svg = await drawn(p)
  const segs = parsePath(shapeD(svg))
  const end = segs[segs.length - 1].v
  // the cut end is 12 (4 x 3) from the true end, and the curve still starts at 0,0
  assert.deepEqual(segs[0].v, [0, 0])
  assert.ok(Math.abs(Math.hypot(100 - end[4], 100 - end[5]) - 12) < 0.05, `${end}`)
  // the end tangent of this curve is horizontal, so the cut point is (nearly) straight left of the end
  assert.ok(100 - end[5] < 3 && end[4] < 90, `${end}`)
})

test('a path with an arc at its end becomes cubics, cut short', async () => {
  const p = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0A50 50 0 0 1 100 0', fill: null, stroke: ink, strokeWidth: 2, arrow: 'end' } as Layer
  const svg = await drawn(p)
  const segs = parsePath(shapeD(svg))
  assert.ok(segs.every(s => s.c === 'M' || s.c === 'C'))
  const last = segs[segs.length - 1].v
  assert.ok(Math.hypot(100 - last[4], last[5]) > 6, `ends at ${last[4]},${last[5]}`)
})

test('a path of several subpaths is drawn whole', async () => {
  const two = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0L50 0M60 60L100 100', fill: null, stroke: ink, strokeWidth: 2, arrow: 'end' } as Layer
  const svg = await drawn(two)
  assert.match(svg, /<path d="M0 0L50 0M60 60L100 100"/)
  assert.equal(refXOf(svg, 0), 10, 'its head keeps its tip on the end')
})

test('an open path with an arrow and a stored border alignment is trimmed and drawn centered', async () => {
  const p = { ...base, ...box(0, 0, 100, 0), id: 'p1', name: 'P', type: 'path', d: 'M0 0L100 0', fill: null, stroke: ink, strokeWidth: 4, strokeAlign: 'inside', arrow: 'end' } as Layer
  const svg = await drawn(p)
  assert.doesNotMatch(svg, /clip-path|stroke-width="8"/)
  assert.equal(shapeD(svg), 'M0 0L84 0')
  assert.equal(refXOf(svg, 0), 0)
})

test('trimming: both ends of a short line, walking back over short segments, and a curve that loops', () => {
  // the start is checked against what the end left
  assert.deepEqual(trimPath('M0 0L30 0', 12, true, true), { shape: 'M12 0L18 0', start: true, end: true })
  // a short last segment is used up and the rest comes from the one before
  assert.deepEqual(trimPath('M0 0L100 0L108 0', 12, false, true), { shape: 'M0 0L96 0', start: false, end: true })
  assert.deepEqual(trimPoints([[0, 0], [50, 0], [100, 0], [108, 0]], 12, false, true).shape, [[0, 0], [50, 0], [96, 0]])
  // never across a turn: the head points along the last segment, so the end is left alone and its tip stays on (100,10)
  const turn = trimPoints([[0, 0], [100, 0], [100, 10]], 12, false, true)
  assert.deepEqual(turn, { shape: [[0, 0], [100, 0], [100, 10]], start: false, end: false })
  assert.deepEqual(trimPoints([[0, 0], [100, 0], [100, 10]], 12, true, false).shape, [[12, 0], [100, 0], [100, 10]])
  // a turn under a degree counts as in line, a turn of more does not
  assert.equal(trimPoints([[0, 0], [100, 0], [108, 0.1]], 12, false, true).end, true)
  assert.equal(trimPoints([[0, 0], [100, 0], [108, 2]], 12, false, true).end, false)
  assert.equal(trimPath('M0 0L100 0L108 2', 12, false, true), null)
  assert.equal(trimPath('M0 0L100 0L100 10', 12, false, true), null)
  assert.equal(trimPath('M0 0C50 0 90 0 100 0L108 0', 12, false, true), null, 'a curve is never walked back over')
  // a zero radius arc is a straight line and doesn't throw
  assert.equal(trimPath('M0 0A0 0 0 0 1 100 0', 12, false, true)!.end, true)
  // no longer than the head: left alone
  assert.equal(trimPath('M0 0L10 0', 12, false, true), null)
  assert.deepEqual(trimPoints([[0, 0], [10, 0]], 12, false, true), { shape: [[0, 0], [10, 0]], start: false, end: false })
  // the loop survives: the cut is the point nearest the end that is 12 away, not one on the far side of the loop
  const d = 'M0 0C233 100 0 -100 100 0'
  const maxX = (s: string): number => {
    const v = parsePath(s)
    const [p0, c] = [v[0].v, v[1].v]
    let m = -Infinity
    for (let i = 0; i <= 400; i++) {
      const u = i / 400
      const k = [(1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3]
      m = Math.max(m, k[0] * p0[0] + k[1] * c[0] + k[2] * c[2] + k[3] * c[4])
    }
    return m
  }
  const cutLoop = trimPath(d, 12, false, true)!
  assert.ok(maxX(cutLoop.shape) > maxX(d) - 1, `${cutLoop.shape}`)
  const e = parsePath(cutLoop.shape)[1].v
  assert.ok(Math.abs(Math.hypot(100 - e[4], e[5]) - 12) < 0.05, `${e}`)
})

test('a connector keeps its route, its first and last segments stopping at the head bases', async () => {
  const a = rect('a', 'A', box(0, 0, 100, 100))
  const b = rect('b', 'B', box(300, 200, 100, 100))
  const conn = { ...base, ...box(0, 0, 0, 0), id: 'c', name: 'c', type: 'connector', from: { layer: 'a' }, to: { layer: 'b' }, route: 'orthogonal', arrow: 'both', strokeWidth: 4 } as Layer
  const d = designOf(a, b, conn)
  assert.deepEqual(connectorPath(d, d.artboards[0], conn), [[100, 50], [200, 50], [200, 250], [300, 250]])
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'export' })
  // 16 off each end along its segment; the middle corners are untouched
  assert.equal(parse(svg).getElementsByTagName('polyline')[0].getAttribute('points'), '116,50 200,50 200,250 284,250')
})

test('an open path draws a border alignment centered, as a path that was closed and then opened does', async () => {
  const open = { ...base, ...box(0, 0, 100, 100), id: 'p1', name: 'P', type: 'path', d: 'M0 0L100 0L0 100L100 100', fill: null, stroke: ink, strokeWidth: 4, strokeAlign: 'inside' } as Layer
  const svg = await drawn(open)
  assert.doesNotMatch(svg, /clipPath|clip-path/)
  assert.doesNotMatch(svg, /stroke-width="8"/)
  assert.equal(svg, await drawn({ ...open, strokeAlign: undefined } as Layer))
  assert.match(await drawn({ ...open, d: 'M0 0L100 0L0 100Z' } as Layer), /clipPath/)
})

// ---------- underline, strikethrough and all caps (Task 12e, R27) ----------

test('shownText uppercases each grapheme on its own, and caps measure as the shown text', async () => {
  const layer = text('c', [{ text: 'straße', font: LIB, size: 40, caps: true }], { mode: 'point' })
  const caps = [{ ...layer.runs[0] }]
  assert.equal(shownText(caps[0], 'straße'), 'STRASSE')
  assert.equal(shownText({ ...caps[0], caps: undefined }, 'straße'), 'straße')
  const fonts = await fontsOf(designOf(layer))
  const upper = text('u', 'STRASSE', { mode: 'point' })
  upper.runs[0].size = 40
  assert.equal(layoutText(layer, fonts).lines[0].width, layoutText(upper, fonts).lines[0].width)
  // the spans keep the typed text
  assert.equal(layoutText(layer, fonts).lines[0].spans[0].text, 'straße')
})

test('decorations: an underline sits just under the baseline, a strikethrough above it, and plain runs have none', async () => {
  const under = text('d', [{ text: 'Hello', font: LIB, size: 40, underline: true }], { mode: 'point' })
  const strike = text('s', [{ text: 'Hello', font: LIB, size: 40, strike: true }], { mode: 'point' })
  const plain = text('p', 'Hello', { mode: 'point' })
  const fonts = await fontsOf(designOf(under, strike, plain))
  const line = layoutText(under, fonts).lines[0]
  const u = decorations(under, fonts)
  assert.equal(u.length, 1)
  assert.equal(u[0].run, 0)
  assert.ok(Math.abs(u[0].box.w - line.spans[0].width) < 1e-9)
  // the post position is the rule's center, as FreeType, Skia and browsers read it: between the baseline and 0.2 em below
  const mid = u[0].box.y + u[0].box.h / 2 - line.y
  assert.ok(mid >= 0 && mid <= 0.2 * 40, String(mid))
  // Liberation Sans's post underline thickness is 150 units of 2048
  assert.ok(Math.abs(u[0].box.h - (150 / 2048) * 40) < 1e-6, String(u[0].box.h))
  const s = decorations(strike, fonts)
  assert.equal(s.length, 1)
  const above = line.y - s[0].box.y
  assert.ok(above >= 0.2 * 40 && above <= 0.4 * 40, String(above))
  assert.deepEqual(decorations(plain, fonts), [])
})

test('a run across a justified line is one rule per line', async () => {
  const layer = text('j', [{ text: 'aa bb cc dd ee ff gg hh ii jj kk', font: LIB, size: 20, underline: true }], { width: 150, align: 'justify' })
  const fonts = await fontsOf(designOf(layer))
  const lay = layoutText(layer, fonts)
  assert.ok(lay.lines.length > 1)
  assert.equal(decorations(layer, fonts).length, lay.lines.length)
})

test('live text writes shown text, with the rule as a rect after the text and no CSS decoration', async () => {
  const layer = text('r', [{ text: 'straße', font: LIB, size: 40, caps: true, underline: true, color: { type: 'color', color: '#336699' } }], { mode: 'point' })
  const d = designOf(layer)
  const fonts = await fontsOf(d)
  const svg = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  assert.ok(svg.includes('>STRASSE</tspan>'), svg)
  assert.ok(!svg.includes('straße'))
  assert.ok(!/text-decoration|text-transform/.test(svg))
  const at = svg.indexOf('</text>')
  const rect = svg.indexOf('<rect', at)
  assert.ok(rect > at, 'a rect follows the text')
  assert.ok(/<rect[^>]*fill="#336699"/.test(svg.slice(rect)), svg.slice(rect, rect + 200))
  const raster = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' })
  assert.ok(/<path[^>]*fill="#336699"/.test(raster))
  // the same text without the rule: one fewer rect live, one fewer path as outlines
  const plain = text('r', [{ text: 'straße', font: LIB, size: 40, caps: true, color: { type: 'color', color: '#336699' } }], { mode: 'point' })
  const d2 = designOf(plain)
  const count = (s: string, tag: string): number => s.split(tag).length - 1
  const of = (dd: Design, mode: 'export' | 'raster') => designToSvg(dd, dd.artboards[0].id, { fonts, assets: {}, mode })
  assert.equal(count(of(d, 'export'), '<rect'), count(of(d2, 'export'), '<rect') + 1)
  assert.equal(count(raster, '<path'), count(of(d2, 'raster'), '<path') + 1)
})

test('a stroked underlined text strokes the rule in live SVG as it does as outlines', async () => {
  const layer = text('k', [{ text: 'Hello', font: LIB, size: 40, underline: true }], { mode: 'point', stroke: { type: 'color', color: '#ff0000' }, strokeWidth: 2 })
  const d = designOf(layer)
  const fonts = await fontsOf(d)
  const svg = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'export' })
  const rect = /<rect[^>]*fill="#000000"[^>]*\/>/.exec(svg.slice(svg.indexOf('</text>')))
  assert.ok(rect, svg)
  assert.ok(/stroke="#ff0000"/.test(rect[0]), rect[0])
  const outlined = designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode: 'raster' })
  assert.ok(/stroke="#ff0000"/.test(outlined))
})

test('all caps wraps box text by the shown width, and its outlines are the drawn text', async () => {
  const typed = 'the quick brown straße fox jumps over'
  const mk = (s: string, caps: boolean) => text('w', [{ text: s, font: LIB, size: 20, caps }], { width: 150, height: 300 })
  const caps = mk(typed, true)
  const upper = mk(typed.replace(/ß/g, 'SS').toUpperCase(), false)
  const fonts = await fontsOf(designOf(caps, upper))
  const a = layoutText(caps, fonts)
  const b = layoutText(upper, fonts)
  assert.ok(a.lines.length > 1)
  assert.equal(a.lines.length, b.lines.length)
  assert.deepEqual(a.lines.map(l => l.width), b.lines.map(l => l.width))
  // outlines (and the paths live and raster draw from) are the shown text's
  assert.equal(textOutlines(caps, fonts), textOutlines(upper, fonts))
  assert.deepEqual(textPaths(caps, fonts).map(p => p.d), textPaths(upper, fonts).map(p => p.d))
})

test('text as outlines draws the rule as a rectangle subpath', async () => {
  const mk = (underline: boolean) => text('o', [{ text: 'a', font: LIB, size: 40, underline }], { mode: 'point' })
  const fonts = await fontsOf(designOf(mk(true)))
  const withRule = textOutlines(mk(true), fonts)
  const without = textOutlines(mk(false), fonts)
  assert.ok(withRule.startsWith(without), 'the rule follows the glyphs')
  assert.equal(parsePath(withRule).filter(s => s.c === 'M').length, parsePath(without).filter(s => s.c === 'M').length + 1)
})

test('guides and a layout grid never draw: an artboard exports byte for byte what it does without them (R25)', async () => {
  const plain = designOf(rect('r1', 'Card'), text('t1', 'Hello'))
  const aided = structuredClone(plain)
  aided.artboards[0].guides = [{ axis: 'x', at: 100 }, { axis: 'y', at: 540 }]
  aided.artboards[0].grid = { size: 8, columns: { count: 12, gutter: 20, margin: 40 }, rows: { count: 4, gutter: 10, margin: 0 }, color: '#ff00001a' }
  const fonts = await fontsOf(plain)
  for (const mode of ['export', 'raster'] as const) {
    const a = designToSvg(plain, plain.artboards[0].id, { fonts, assets: {}, mode })
    const b = designToSvg(aided, aided.artboards[0].id, { fonts, assets: {}, mode })
    assert.equal(b, a, `${mode} draws the same`)
  }
})

test('animated designs at rest preserve the previous SVG bytes', async () => {
  const d = animatedDesign()
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'export' })
  assert.equal(svg,
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
    'xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="1080" height="1080" viewBox="0 0 1080 1080">' +
    '<rect width="1080" height="1080" fill="#ffffff"/>' +
    '<g id="l-title" data-name="Title" inkscape:label="Title" inkscape:groupmode="layer"><text xml:space="preserve">' +
    '<tspan x="0" y="10.86" font-family="Liberation Sans" font-size="12" fill="#000000">Hello big world</tspan></text></g>' +
    '<g id="l-box" data-name="Box" inkscape:label="Box" inkscape:groupmode="layer">' +
    '<rect x="0" y="0" width="100" height="30" fill="#ff0000"/></g></svg>')
})

test('timed drawing prepends motion to the base transform and multiplies base opacity', async () => {
  const d = animatedDesign()
  const layer = d.artboards[0].layers[1]
  layer.rotation = 90
  layer.opacity = 0.8
  const opts = { fonts: await fontsOf(d), assets: {}, mode: 'raster' as const }
  const atRest = byId(parse(designToSvg(d, d.artboards[0].id, opts)), 'l-box')!
  const atOne = byId(parse(designToSvg(d, d.artboards[0].id, { ...opts, seconds: 1 })), 'l-box')!
  assert.equal(atOne.getAttribute('transform'), 'matrix(1 0 0 1 10 0) ' + atRest.getAttribute('transform'))
  assert.equal(atOne.getAttribute('opacity'), '0.775')
})

test('a group x track shifts the drawn bounds of its child', async () => {
  const d = designOf({
    ...base, ...box(0, 0, 150, 80), id: 'moving', name: 'Moving', type: 'group', children: [rect('child', 'Child')],
    timing: { tracks: [{ prop: 'x', keys: [{ at: 0, value: 0, ease: 'linear' }, { at: 2, value: 60 }] }] }
  })
  const opts = { fonts: await fontsOf(d), assets: {}, mode: 'raster' as const }
  const drawn = (seconds?: number) => {
    const doc = parse(designToSvg(d, d.artboards[0].id, { ...opts, seconds }))
    const child = byId(doc, 'l-child')!.getElementsByTagName('rect')[0]
    let at = IDENTITY
    for (let el: Element | null = child; el && el.tagName !== 'svg'; el = el.parentNode as Element | null) {
      at = mul(parseTransform(el.getAttribute('transform') ?? '') ?? IDENTITY, at)
    }
    const x = Number(child.getAttribute('x'))
    const y = Number(child.getAttribute('y'))
    return [apply(at, x, y), apply(at, x + Number(child.getAttribute('width')), y + Number(child.getAttribute('height')))]
  }
  assert.deepEqual(drawn(), [[10, 10], [110, 60]])
  assert.deepEqual(drawn(1), [[40, 10], [140, 60]])
})

test('an animated instance and its component compose motion with instance placement', async () => {
  const d = designOf({
    ...base, ...box(100, 200, 200, 100), id: 'instance', name: 'Instance', type: 'instance', component: 'component', overrides: {},
    timing: { tracks: [{ prop: 'x', keys: [{ at: 0, value: 30 }] }] }
  })
  d.components = [{ id: 'component', name: 'Component', root: {
    ...base, ...box(0, 0, 100, 50), id: 'root', name: 'Root', type: 'group', children: [rect('child', 'Child')],
    timing: { tracks: [{ prop: 'y', keys: [{ at: 0, value: 10 }] }] }
  } }]
  const doc = parse(designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster', seconds: 0 }))
  const el = byId(doc, 'l-instance-root')!
  const componentMotion = parseTransform(el.getAttribute('transform') ?? '') ?? IDENTITY
  const placement = parseTransform((el.parentNode as Element).getAttribute('transform') ?? '') ?? IDENTITY
  const instanceMotion = parseTransform(byId(doc, 'l-instance')!.getAttribute('transform') ?? '') ?? IDENTITY
  assert.deepEqual(apply(mul(instanceMotion, mul(placement, componentMotion)), 0, 0), [130, 220])
})

test('timed text fill replaces run colors and the instance paint override', async () => {
  const title = text('title', [
    { text: 'Color ', font: LIB, size: 24, color: { type: 'color', color: '#aa0000' } },
    { text: 'track', font: LIB, size: 32, color: { type: 'color', color: '#0000aa' } }
  ], { timing: { tracks: [{ prop: 'fill', keys: [{ at: 0, value: '#00aaaa' }] }] } })
  const d = designOf({
    ...base, ...box(0, 0, 300, 400), id: 'instance', name: 'Instance', type: 'instance', component: 'component',
    overrides: { title: { fill: { type: 'color', color: '#aaaa00' } } }
  })
  d.components = [{ id: 'component', name: 'Component', root: {
    ...base, ...box(0, 0, 300, 400), id: 'root', name: 'Root', type: 'group', children: [title]
  } }]
  const fonts = await fontsOf(d)
  for (const mode of ['raster', 'export'] as const) {
    const doc = parse(designToSvg(d, d.artboards[0].id, { fonts, assets: {}, mode, seconds: 0 }))
    const paints = byId(doc, 'l-instance-title')!.getElementsByTagName(mode === 'raster' ? 'path' : 'tspan')
    const filled = Array.from(paints).filter(el => mode === 'raster' || el.hasAttribute('font-family'))
    assert.ok(filled.length >= 2)
    for (const item of filled) assert.equal(item.getAttribute('fill'), '#00aaaa')
  }
})

test('connector tracks fade the static route even when its endpoint moves', async () => {
  const a = rect('a', 'A', { timing: { tracks: [{ prop: 'x', keys: [{ at: 0, value: 100 }] }] } })
  const b = rect('b', 'B', box(250, 50, 50, 50))
  const connector: Layer = {
    ...base, ...box(0, 0, 0, 0), id: 'link', name: 'Link', type: 'connector',
    from: { layer: 'a' }, to: { layer: 'b' }, route: 'straight', arrow: 'none', opacity: 0.8,
    timing: { tracks: [
      { prop: 'x', keys: [{ at: 0, value: 50 }] }, { prop: 'opacity', keys: [{ at: 0, value: 0.5 }] }
    ] }
  }
  const d = designOf(a, b, connector)
  const opts = { fonts: await fontsOf(d), assets: {}, mode: 'raster' as const }
  const link = (seconds?: number) => byId(parse(designToSvg(d, d.artboards[0].id, { ...opts, seconds })), 'l-link')!
  const atTime = link(0)
  assert.ok(!atTime.hasAttribute('transform'))
  const points = atTime.getElementsByTagName('polyline')[0].getAttribute('points')
  assert.equal(points, link().getElementsByTagName('polyline')[0].getAttribute('points'))
  assert.equal(atTime.getAttribute('opacity'), '0.4')
})

test('animated child ink stays within its group filter region', async () => {
  const child = rect('child', 'Child', { timing: { tracks: [{ prop: 'x', keys: [{ at: 0, value: 200 }] }] } })
  const d = designOf({ ...base, ...box(0, 0, 150, 80), id: 'group', name: 'Group', type: 'group', blur: 2, children: [child] })
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster', seconds: 0 })
  const filter = parse(svg).getElementsByTagName('filter')[0]
  assert.ok(Number(filter.getAttribute('x')) + Number(filter.getAttribute('width')) >= 316)
})

test('animated hard clip geometry moves and stops clipping when its mask leaves', async () => {
  const mask = rect('mask', 'Mask', { timing: { end: 2, tracks: [{ prop: 'x', keys: [{ at: 0, value: 20 }] }] } })
  const d = designOf({ ...base, ...box(0, 0, 150, 80), id: 'group', name: 'Group', type: 'group', clip: true,
    children: [mask, rect('child', 'Child')] })
  const opts = { fonts: await fontsOf(d), assets: {}, mode: 'raster' as const }
  const at = (seconds: number) => parse(designToSvg(d, d.artboards[0].id, { ...opts, seconds }))
  assert.equal(at(0).getElementsByTagName('clipPath')[0].getElementsByTagName('rect')[0].getAttribute('transform'),
    'matrix(1 0 0 1 20 0)')
  assert.equal(at(2).getElementsByTagName('clipPath').length, 0)
  assert.ok(byId(at(2), 'l-child'))
})

test('fitting an isolated child includes its ancestor motion', async () => {
  const d = designOf({
    ...base, ...box(0, 0, 150, 80), id: 'group', name: 'Group', type: 'group', children: [rect('child', 'Child')],
    timing: { tracks: [{ prop: 'x', keys: [{ at: 0, value: 30 }] }] }
  })
  const svg = designToSvg(d, d.artboards[0].id, { fonts: await fontsOf(d), assets: {}, mode: 'raster', seconds: 0,
    only: 'child', fitRaster: (b) => ({ width: b.w, height: b.h }) })
  assert.equal(parse(svg).documentElement!.getAttribute('viewBox'), '40 10 100 50')
  assert.match(svg, /<g transform="matrix\(1 0 0 1 30 0\)">/)
})
