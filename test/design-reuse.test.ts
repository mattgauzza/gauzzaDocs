import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import {
  type DrawCounts, type Downgrade, type LayerPart, MAX_RENDER_OUTPUT, NOT_DRAWN, OVER_BUDGET, type RenderOptions, designToParts, designToSvg
} from '../src/shared/design/render'
import { LayerReuse } from '../src/shared/design/reuse'
import { applyDesignOp } from '../src/shared/ops/design'
import type { Design, Layer } from '../src/shared/design/types'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)
const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const PNG_NAME = `assets/${'b'.repeat(64)}.png`

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const red = { type: 'color' as const, color: '#ff0000' }
const rect = (id: string, x = 0, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'rect', x, y: 10, width: 20, height: 20, fill: red, ...more }) as Layer
const path = (id: string, i: number, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'path', x: i % 50, y: Math.floor(i / 50) * 10, width: 9, height: 9, d: 'M0 0L9 9', stroke: { type: 'color', color: '#000000' }, ...more }) as Layer
const group = (id: string, children: Layer[], more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'group', x: 0, y: 0, width: 100, height: 100, children, ...more }) as Layer

function designWith(paths: number): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers = [
    rect('r'),
    group('g', Array.from({ length: paths }, (_, i) => path(`p${i}`, i)))
  ]
  return d
}

async function setup(d: Design): Promise<{ board: string; opts: RenderOptions }> {
  return { board: d.artboards[0].id, opts: { fonts: await fontsOf(d), assets: { [PNG_NAME]: PNG }, mode: 'raster' } }
}

/** Each layer's part by key, through the whole tree. */
function byKey(parts: LayerPart[], into = new Map<string, LayerPart>()): Map<string, LayerPart> {
  for (const p of parts) {
    into.set(p.key, p)
    if (p.children) byKey(p.children, into)
  }
  return into
}

const joined = (p: ReturnType<typeof designToParts>): string => p.open + p.background + p.layers.map(l => l.html).join('') + p.close

test('second render reuses every layer', async () => {
  const d = designWith(200)
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const first = designToSvg(d, board, { ...opts, mode: 'raster', reuse })
  reuse.stats.hits = 0
  reuse.stats.misses = 0
  const second = designToSvg(d, board, { ...opts, mode: 'raster', reuse })
  assert.equal(reuse.stats.misses, 0)
  assert.ok(reuse.stats.hits >= 1)
  assert.equal(second, first)
})

test('changing one path in a group redraws only it and its group', async () => {
  const d = designWith(200)
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const before = byKey(designToParts(d, board, { ...opts, reuse }).layers)
  const r = await applyDesignOp({ design: d, assets: {} }, { op: 'set', layer: 'p7', props: { opacity: 0.5 } })
  const next = r.file!.design
  reuse.stats.hits = 0
  reuse.stats.misses = 0
  const after = byKey(designToParts(next, board, { ...opts, reuse }).layers)
  assert.equal(reuse.stats.misses, 2)
  // the rect and the 199 other paths come back as the very same parts
  assert.equal(reuse.stats.hits, 200)
  assert.equal(after.get('r'), before.get('r'))
  assert.equal(after.get('p8'), before.get('p8'))
  assert.notEqual(after.get('p7')!.html, before.get('p7')!.html)
  assert.match(after.get('p7')!.html, /opacity="0.5"/)
  assert.equal(after.get('g')!.children!.length, 200)
})

test('a color style change redraws layers that paint with it', async () => {
  const d = newDesign('instagram')
  d.styles = { ...d.styles, colors: [{ name: 'Brand', color: '#112233' }] }
  d.artboards[0].layers = [rect('styled', 0, { fill: { type: 'style', ref: 'Brand' } }), rect('plain', 40)]
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const before = byKey(designToParts(d, board, { ...opts, reuse }).layers)
  const next: Design = { ...d, styles: { ...d.styles, colors: [{ name: 'Brand', color: '#445566' }] } }
  const after = byKey(designToParts(next, board, { ...opts, reuse }).layers)
  assert.match(before.get('styled')!.html, /#112233/)
  assert.match(after.get('styled')!.html, /#445566/)
  assert.doesNotMatch(after.get('styled')!.html, /#112233/)
})

test('a brush definition change redraws brushed paths', async () => {
  const d = newDesign('instagram')
  d.brushes = [{ id: 'b1', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }]
  d.artboards[0].layers = [
    { ...base, id: 'stroke', name: 'stroke', type: 'path', x: 0, y: 0, width: 100, height: 10, d: 'M0 5L100 5', stroke: red, strokeWidth: 8, brush: 'b1' } as Layer
  ]
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const before = byKey(designToParts(d, board, { ...opts, reuse }).layers).get('stroke')!.html
  const next: Design = { ...d, brushes: [{ id: 'b1', name: 'Taper', kind: 'taper', taper: { start: 0.5, end: 0.5, min: 0.3 } }] }
  reuse.stats.misses = 0
  const after = byKey(designToParts(next, board, { ...opts, reuse }).layers).get('stroke')!.html
  assert.equal(reuse.stats.misses, 1)
  assert.notEqual(after, before)
  // the same as drawing it without reuse
  assert.equal(after, byKey(designToParts(next, board, { ...opts, reuse: new LayerReuse() }).layers).get('stroke')!.html)
})

test('a moved end layer redraws its connector', async () => {
  const d = newDesign('instagram')
  const link = { ...base, id: 'link', name: 'link', type: 'connector', x: 0, y: 0, width: 0, height: 0, from: { layer: 'a' }, to: { layer: 'b' }, route: 'straight', arrow: 'end' } as Layer
  d.artboards[0].layers = [rect('a', 0), rect('b', 100), link, group('holder', [rect('c', 300), { ...link, id: 'link2', name: 'link2' } as Layer])]
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const before = byKey(designToParts(d, board, { ...opts, reuse }).layers)
  const layers = d.artboards[0].layers
  const next: Design = { ...d, artboards: [{ ...d.artboards[0], layers: [layers[0], rect('b', 200), layers[2], layers[3]] }] }
  reuse.stats.hits = 0
  reuse.stats.misses = 0
  const after = byKey(designToParts(next, board, { ...opts, reuse }).layers)
  assert.notEqual(after.get('link')!.html, before.get('link')!.html)
  // a group holding a connector is drawn again too, and its connector follows the end
  assert.notEqual(after.get('link2')!.html, before.get('link2')!.html)
  assert.equal(after.get('a'), before.get('a'))
  // a and the group's c are reused and b redrawn; connectors and the group holding one are never looked up
  assert.deepEqual(reuse.stats, { hits: 2, misses: 1 })
  assert.equal(after.get('c'), before.get('c'))
})

test('timed layers redraw per second, untimed ones are reused', async () => {
  const d = newDesign('instagram')
  d.artboards[0].animation = { duration: 2, fps: 30, loop: false }
  const timing = { tracks: [{ prop: 'x' as const, keys: [{ at: 0, value: 0 }, { at: 2, value: 200 }] }] }
  d.artboards[0].layers = [
    rect('moving', 0, { timing }),
    rect('still', 40),
    group('g', [rect('inner', 0, { timing }), rect('innerStill', 60)])
  ]
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const before = byKey(designToParts(d, board, { ...opts, reuse, seconds: 0 }).layers)
  reuse.stats.hits = 0
  reuse.stats.misses = 0
  const after = byKey(designToParts(d, board, { ...opts, reuse, seconds: 1 }).layers)
  // moving, the group holding a timed layer, and that layer
  assert.equal(reuse.stats.misses, 3)
  assert.equal(reuse.stats.hits, 2)
  assert.notEqual(after.get('moving')!.html, before.get('moving')!.html)
  assert.notEqual(after.get('inner')!.html, before.get('inner')!.html)
  assert.equal(after.get('still'), before.get('still'))
  assert.equal(after.get('innerStill'), before.get('innerStill'))
})

// ---- comparing drawings with and without reuse

interface Node { tag: string; open: string; closed: boolean; kids: (Node | string)[] }
/** A drawing as a tree of elements (the renderer escapes every attribute, so no value holds a '>'). */
function tree(svg: string): Node {
  const root: Node = { tag: '#root', open: '', closed: false, kids: [] }
  const stack = [root]
  for (const m of svg.matchAll(/<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1]
    if (m[5] !== undefined) top.kids.push(m[5])
    else if (m[1]) {
      assert.equal(top.tag, m[2], 'balanced tags')
      stack.pop()
    } else {
      const node: Node = { tag: m[2], open: m[0], closed: !!m[4], kids: [] }
      top.kids.push(node)
      if (!node.closed) stack.push(node)
    }
  }
  assert.equal(stack.length, 1)
  return root
}
/** An element written without any `<defs>`; what each held goes to `bag`, itself written the same way. */
function withoutDefs(n: Node, bag: string[]): string {
  let s = n.open
  for (const k of n.kids) {
    if (typeof k === 'string') s += k
    else if (k.tag === 'defs') for (const def of k.kids) bag.push(typeof def === 'string' ? def : withoutDefs(def, bag))
    else s += withoutDefs(k, bag)
  }
  return n.closed || n.tag === '#root' ? s : s + `</${n.tag}>`
}
/** Every layer element drawn (id l-<key>, outside defs) by key, in document order, each written without its defs. */
function layersOf(n: Node, out: [string, string][] = []): [string, string][] {
  for (const k of n.kids) {
    if (typeof k === 'string' || k.tag === 'defs') continue
    const id = /^<g id="l-([^"]*)"/.exec(k.open)
    if (id) out.push([id[1], withoutDefs(k, [])])
    layersOf(k, out)
  }
  return out
}

function richDesign(): Design {
  const d = newDesign('instagram')
  d.styles = { ...d.styles, colors: [{ name: 'Brand', color: '#336699' }] }
  d.brushes = [{ id: 'b1', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }]
  const gradient = { type: 'linear' as const, angle: 45, stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff80' }] }
  const radial = { type: 'radial' as const, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] }
  d.components = [{
    id: 'C', name: 'Card',
    root: group('croot', [rect('cbg', 0, { fill: gradient }), rect('cdot', 5, { fill: red, shadow: { x: 2, y: 2, blur: 4, color: '#00000080' } })]) as Layer & { type: 'group' }
  }]
  const text = {
    ...base, id: 'txt', name: 'txt', type: 'text', x: 10, y: 300, width: 200, height: 40, mode: 'point', align: 'left', valign: 'top',
    runs: [{ text: 'Hello', size: 24, font: { family: 'Liberation Sans', weight: 400, style: 'normal' }, color: { type: 'style', ref: 'Brand' } }]
  } as Layer
  d.artboards[0].background = radial
  d.artboards[0].layers = [
    rect('grad', 0, { fill: gradient, stroke: gradient, strokeWidth: 3, shadows: [{ x: 1, y: 2, blur: 3, color: '#000000' }, { x: 0, y: 0, blur: 2, color: '#ff000080', inner: true }] }),
    rect('inside', 40, { stroke: { type: 'color', color: '#00ff00' }, strokeWidth: 4, strokeAlign: 'inside', radius: 3 }),
    path('arrow', 3, { arrow: 'both', strokeWidth: 2, stroke: gradient }),
    group('blurred', [{ ...base, id: 'ell', name: 'ell', type: 'ellipse', x: 0, y: 100, width: 50, height: 30, fill: radial } as Layer, rect('r2', 60, { fill: gradient })], { blur: 2, rotation: 15 }),
    group('clipped', [rect('mask', 0, { width: 10 } as Partial<Layer>), rect('under', 0, { fill: gradient })], { clip: true }),
    group('soft', [rect('smask', 0, { fill: radial }), rect('sunder', 0, { fill: gradient, blur: 1 })], { clip: true, maskMode: 'luminance' }),
    text,
    { ...base, id: 'inst', name: 'inst', type: 'instance', x: 200, y: 200, width: 50, height: 50, component: 'C', overrides: { cdot: { fill: { type: 'color', color: '#00ff00' } } } } as Layer,
    { ...base, id: 'inst2', name: 'inst2', type: 'instance', x: 300, y: 200, width: 80, height: 50, component: 'C', overrides: {} } as Layer,
    { ...base, id: 'stroke', name: 'stroke', type: 'path', x: 0, y: 400, width: 100, height: 10, d: 'M0 5L100 5', stroke: gradient, strokeWidth: 8, brush: 'b1' } as Layer,
    { ...base, id: 'pic', name: 'pic', type: 'image', x: 10, y: 450, width: 30, height: 30, asset: PNG_NAME, fit: 'cover' } as Layer,
    { ...base, id: 'link', name: 'link', type: 'connector', x: 0, y: 0, width: 0, height: 0, from: { layer: 'grad' }, to: { layer: 'inside' }, route: 'straight', arrow: 'both', label: 'go', stroke: gradient } as Layer
  ]
  return d
}

test('raster drawing with and without reuse rasterizes the same', async () => {
  const d = richDesign()
  const { board, opts } = await setup(d)
  const plain = designToSvg(d, board, opts)
  const reuse = new LayerReuse()
  const fresh = designToSvg(d, board, { ...opts, reuse })
  reuse.stats.hits = 0
  const reused = designToSvg(d, board, { ...opts, reuse })
  assert.ok(reuse.stats.hits >= 10)
  assert.equal(reused, fresh)
  // each layer's definitions sit in its own group
  assert.ok(fresh.split('<defs>').length > 10)
  const plainBag: string[] = []
  const reuseBag: string[] = []
  const a = withoutDefs(tree(plain), plainBag)
  const b = withoutDefs(tree(reused), reuseBag)
  // the same layers in the same order, each drawing the same with the same ids
  const la = layersOf(tree(plain))
  const lb = layersOf(tree(reused))
  assert.deepEqual(lb.map(x => x[0]), la.map(x => x[0]))
  assert.ok(la.length >= 20, `${la.length} layers`)
  for (let i = 0; i < la.length; i++) assert.equal(lb[i][1], la[i][1], `layer ${la[i][0]}`)
  assert.equal(b, a)
  // the same gradients, filters, clip paths, markers and masks, just placed per layer
  assert.ok(plainBag.length >= 15, `${plainBag.length} definitions`)
  assert.deepEqual([...reuseBag].sort(), [...plainBag].sort())
  // and every url(#id) points at a definition the drawing holds
  for (const [, id] of reused.matchAll(/url\(#([^)]+)\)/g)) assert.ok(reused.includes(`id="${id}"`), id)
})

test('export mode ignores reuse and stays byte-identical', async () => {
  const d = richDesign()
  const { board, opts } = await setup(d)
  const reuse = new LayerReuse()
  const plain = designToSvg(d, board, { ...opts, mode: 'export' })
  assert.equal(designToSvg(d, board, { ...opts, mode: 'export', reuse }), plain)
  assert.equal(designToSvg(d, board, { ...opts, mode: 'export', reuse }), plain)
  assert.deepEqual(reuse.stats, { hits: 0, misses: 0 })
})

test('designToParts joins into the drawing and gives groups children and boxes in artboard coordinates', async () => {
  const d = richDesign()
  const { board, opts } = await setup(d)
  for (const reuse of [undefined, new LayerReuse()]) {
    const parts = designToParts(d, board, { ...opts, reuse })
    assert.equal(joined(parts), designToSvg(d, board, { ...opts, reuse }))
    const keys = byKey(parts.layers)
    assert.deepEqual(keys.get('blurred')!.children!.map(p => p.key), ['ell', 'r2'])
    assert.deepEqual(keys.get('grad')!.box && Object.values(keys.get('grad')!.box!).every(Number.isFinite), true)
    // a rect at 0,10 of 20 by 20, with its shadow's reach
    const g = keys.get('grad')!.box!
    assert.ok(g.x <= 0 && g.y <= 10 && g.x + g.w >= 20 && g.y + g.h >= 30, JSON.stringify(g))
    // an instance's contents are mapped onto its box: its component's 20 px rects at half size, at 200,205, with the
    // shadow's reach
    const inst = keys.get('inst')!.box!
    assert.ok(inst.x > 190 && inst.x <= 200 && inst.y > 195 && inst.y <= 205 && inst.w < 30, JSON.stringify(inst))
  }
})

test('budget and downgrades match with and without reuse', async () => {
  const d = newDesign('instagram')
  const photoName = `assets/${'a'.repeat(64)}.png`
  // a photo whose base64 leaves about 3,000 characters of the budget
  const photo = new Uint8Array(Math.floor(((MAX_RENDER_OUTPUT - 3000) * 3) / 4))
  const broken = { ...rect('x', 0), id: 5 } as unknown as Layer
  d.artboards[0].layers = [
    group('g', [path('p', 1, { arrow: 'end' }), broken, rect('r', 30)]),
    { ...base, id: 'photo', name: 'photo', type: 'image', x: 0, y: 0, width: 10, height: 10, asset: photoName, fit: 'fill' } as Layer,
    { ...base, id: 'big', name: 'big', type: 'path', x: 0, y: 0, width: 10, height: 10, d: 'M0 0' + 'L1 1'.repeat(1500) } as Layer,
    rect('after', 50)
  ]
  const fonts = await fontsOf(d)
  const assets = { [photoName]: photo }
  const draw = (reuse?: LayerReuse) => {
    const downgrades: Downgrade[] = []
    const counts: DrawCounts = { svg: 0, fragmentElements: 0, paints: 0 }
    const out = designToSvg(d, d.artboards[0].id, { fonts, assets, mode: 'raster', downgrades, counts, reuse })
    return { out, downgrades, counts }
  }
  const plain = draw()
  assert.deepEqual(plain.downgrades.map(x => [x.layer, x.reason]), [['5', NOT_DRAWN], ['big', OVER_BUDGET], ['after', OVER_BUDGET]])
  assert.equal(plain.counts.paints, 1)
  const reuse = new LayerReuse()
  const first = draw(reuse)
  reuse.stats.hits = 0
  const second = draw(reuse)
  // the group (with its broken layer) and the photo came from the cache
  assert.equal(reuse.stats.hits, 2)
  for (const r of [first, second]) {
    assert.deepEqual(r.downgrades, plain.downgrades)
    assert.deepEqual(r.counts, plain.counts)
    // the one marker's defs moved into its layer: the same characters, so the same budget
    assert.equal(r.out.length, plain.out.length)
  }
})
