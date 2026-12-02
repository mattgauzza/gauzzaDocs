import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { layoutDiagram } from '../src/core/design/layout'
import { type FontSource, fontsFor } from '../src/shared/design/fonts'
import { boxOf, transformedBounds, union } from '../src/shared/design/geometry'
import { newDesign } from '../src/shared/design/model'
import type { Design, DesignFile, FontRef, Layer, TextLayer } from '../src/shared/design/types'
import { zipWalks } from '../src/shared/design/validate'
import { type GroupLayer, boundsOfLayers, measured } from '../src/shared/ops/designLayers'
import { indexed } from '../src/shared/ops/designIndex'
import { applyDesignOp } from '../src/shared/ops/design'
import type { OpServices } from '../src/shared/ops/types'
import type { AgentOp } from '../src/shared/types'

// Task 5a: an edit costs what it changes, not what the design holds.

const at = { visible: true, locked: false, opacity: 1, blend: 'normal', rotation: 0, scaleX: 1, scaleY: 1 } as const
const stroke = (i: number): Layer => ({
  ...at, id: `s${i}`, name: `Stroke ${i}`, type: 'path', x: (i * 37) % 575, y: (i * 61) % 575, width: 18, height: 10, d: 'M0 9 Q8 0 18 7',
  fill: null, stroke: { type: 'color', color: '#d17852' }, strokeWidth: 3
})

/** An artboard holding one group, Strokes, of `n` paths, its box fitted to them. */
function strokes(n: number): DesignFile {
  const design = newDesign('instagram')
  const children = Array.from({ length: n }, (_, i) => stroke(i))
  const b = n ? boundsOfLayers(children) : { x: 0, y: 0, w: 0, h: 0 }
  design.artboards[0].layers = [{ ...at, id: 'G', name: 'Strokes', type: 'group', x: b.x, y: b.y, width: b.w, height: b.h, children }]
  return { design, assets: {} }
}

const batch = (from: number, n = 20): AgentOp => ({
  op: 'apply',
  ops: Array.from({ length: n }, (_, k) => {
    const i = from + k
    return { op: 'add', type: 'path', parent: 'Strokes', props: { name: `New ${i}`, x: (i * 13) % 900, y: (i * 7) % 900, w: 18, h: 10, d: 'M0 9 Q8 0 18 7', fill: 'none', stroke: '#355b63', strokeWidth: 3 } }
  })
})

const group = (f: DesignFile, i = 0): GroupLayer => f.design.artboards[0].layers[i] as GroupLayer
const box = (l: Layer) => ({ x: l.x, y: l.y, w: l.width, h: l.height })

async function apply(file: DesignFile, op: AgentOp): Promise<DesignFile> {
  const r = await applyDesignOp(file, op)
  assert.ok(r.file, 'the op changed the design')
  return r.file
}

test('adding to a 10,000-child group does not re-measure its children', async () => {
  // the first edit after a design comes from elsewhere may measure the group once; after that an add is O(1)
  let file = await apply(strokes(10_000), batch(0, 1))
  measured.boundsOf = 0
  file = await apply(file, { op: 'add', type: 'path', parent: 'Strokes', props: { d: 'M0 0L9 9', x: 1, y: 2, w: 9, h: 9 } })
  assert.ok(measured.boundsOf <= 4, `an add measured ${measured.boundsOf} layers`)
  measured.boundsOf = 0
  file = await apply(file, batch(100))
  assert.ok(measured.boundsOf <= 4 * 20, `a 20-add batch measured ${measured.boundsOf} layers`)
  assert.equal(group(file).children.length, 10_022)
})

/**
 * The time of the fastest of 11 batches, each `op(r)` applied to the last one's result, after 4 warm-up batches. The
 * fastest run is what the edit costs; a slower one only says what else the machine was doing (a test file running
 * beside it), so comparing fastest with fastest holds under load where a median doesn't.
 */
async function fastest(file: DesignFile, op: (r: number) => AgentOp): Promise<{ ms: number; file: DesignFile }> {
  for (let w = 0; w < 4; w++) file = await apply(file, op(w))
  let ms = Infinity
  for (let r = 4; r < 15; r++) {
    const o = op(r)
    const t = performance.now()
    file = await apply(file, o)
    ms = Math.min(ms, performance.now() - t)
  }
  return { ms, file }
}

/**
 * The timing check, second to the counted work each timing test checks first: within 3x, with SLACK_MS on top. A batch
 * takes about a millisecond, so a ratio alone fails on a fraction of a millisecond of noise (copies of this file running
 * side by side); a cost that grows with the design is many times that.
 */
const SLACK_MS = 2
function within3x(large: number, small: number, what: string): void {
  assert.ok(large <= 3 * small + SLACK_MS, `${what}: ${large.toFixed(2)} ms against ${small.toFixed(2)} ms (3x + ${SLACK_MS} ms)`)
}

/** The work one batch counts: layers measured, places looked at, board indexes built. */
async function workOf(file: DesignFile, op: AgentOp): Promise<{ boundsOf: number; scanned: number; builds: number }> {
  measured.boundsOf = 0
  measured.scanned = 0
  indexed.builds = 0
  await apply(file, op)
  return { ...measured, builds: indexed.builds }
}

/** The fastest 20-add batch into a group of `n`. */
const addBatch = async (n: number): Promise<number> => (await fastest(strokes(n), r => batch(1000 + r * 20))).ms

test('a 20-add apply batch on 10,000 layers is within 3x of the same batch on 100 layers', async t => {
  // the work, counted: a batch into twice the children does as much
  const work = async (n: number) => workOf(await apply(strokes(n), batch(0)), batch(1000))
  const [ten, twenty] = [await work(10_000), await work(20_000)]
  t.diagnostic(`a 20-add batch on 10,000 children: ${JSON.stringify(ten)}`)
  assert.deepEqual(twenty, ten)
  await addBatch(100) // warm up the JIT
  const small = await addBatch(100)
  const large = await addBatch(10_000)
  t.diagnostic(`fastest 20-add batch: ${small.toFixed(2)} ms on 100 layers, ${large.toFixed(2)} ms on 10,000`)
  within3x(large, small, '20 adds, 10,000 layers against 100')
})

test('a group box after add equals a full refit', async () => {
  let file = strokes(50)
  for (let r = 0; r < 4; r++) file = await apply(file, batch(r * 20))
  const g = group(file)
  const b = boundsOfLayers(g.children)
  assert.deepEqual(box(g), { x: b.x, y: b.y, w: b.w, h: b.h })
  // a group inside a group: both fit what they hold after adds into the inner one
  const nested = newDesign('instagram')
  nested.artboards[0].layers = [{ ...at, id: 'O', name: 'Outer', type: 'group', x: 0, y: 0, width: 0, height: 0, children: [
    stroke(1), { ...at, id: 'I', name: 'Inner', type: 'group', x: 0, y: 0, width: 0, height: 0, children: [] }
  ] }]
  let f2: DesignFile = { design: nested, assets: {} }
  for (const [x, y] of [[5, 5], [900, 40], [-30, 700], [300, 300]]) {
    f2 = await apply(f2, { op: 'add', type: 'rect', parent: 'Outer/Inner', props: { x, y, w: 20, h: 30 } })
  }
  const outer = group(f2)
  const inner = outer.children[1] as GroupLayer
  const bi = boundsOfLayers(inner.children)
  const bo = boundsOfLayers(outer.children)
  assert.deepEqual(box(inner), { x: bi.x, y: bi.y, w: bi.w, h: bi.h })
  assert.deepEqual(box(outer), { x: bo.x, y: bo.y, w: bo.w, h: bo.h })
})

test('delete, move out and set geometry still refit exactly', async () => {
  let file = await apply(strokes(30), batch(0, 5))
  const fits = (f: DesignFile) => {
    const g = group(f)
    const b = boundsOfLayers(g.children)
    assert.deepEqual(box(g), { x: b.x, y: b.y, w: b.w, h: b.h })
  }
  // the farthest stroke goes: the box shrinks back
  const far = group(file).children.reduce((a, l) => (l.x + l.width > a.x + a.width ? l : a))
  file = await apply(file, { op: 'delete', layer: far.id })
  fits(file)
  // a stroke set far away, then moved out of the group
  file = await apply(file, { op: 'set', layer: 's3', props: { x: 2000, y: -500 } })
  fits(file)
  assert.equal(group(file).y, -500)
  file = await apply(file, { op: 'move', layer: 's3', to: { parent: '' } })
  fits(file)
  assert.ok(!group(file).children.some(l => l.id === 's3'))
  // a batch that adds and then deletes and moves still ends fitted
  file = await apply(file, { op: 'apply', ops: [...(batch(500, 3).ops as AgentOp[]), { op: 'delete', layer: 's4' }, { op: 'set', layer: 's5', props: { width: 400 } }] })
  fits(file)
})

test('next names and parent lookup match the old behavior', async () => {
  const design = newDesign('instagram')
  design.artboards[0].layers = [
    { ...at, id: 'A', name: 'Path 1', type: 'path', x: 0, y: 0, width: 10, height: 10, d: 'M0 0L9 9', fill: null },
    { ...at, id: 'O', name: 'Outer', type: 'group', x: 0, y: 0, width: 10, height: 10, children: [
      { ...at, id: 'B', name: 'Path 7', type: 'path', x: 0, y: 0, width: 10, height: 10, d: 'M0 0L9 9', fill: null },
      { ...at, id: 'I', name: 'Inner', type: 'group', x: 0, y: 0, width: 10, height: 10, children: [
        { ...at, id: 'C', name: 'Twin', type: 'rect', x: 0, y: 0, width: 10, height: 10 }
      ] }
    ] },
    { ...at, id: 'T', name: 'Twin', type: 'rect', x: 0, y: 0, width: 10, height: 10 }
  ]
  const file: DesignFile = { design, assets: {} }
  const add = (parent?: string): AgentOp => ({ op: 'add', type: 'path', ...(parent === undefined ? {} : { parent }), props: { d: 'M0 0L9 9' } })
  const r = await applyDesignOp(file, { op: 'apply', ops: [add('Outer'), add('Outer/Inner'), add('I'), add(), add('Inner')] })
  const f = r.file!
  const outer = group(f, 1)
  const inner = outer.children[1] as GroupLayer
  // names continue from the highest number anywhere on the board, one after another through the batch
  assert.equal(outer.children[2].name, 'Path 8')
  assert.deepEqual(inner.children.slice(1).map(l => l.name), ['Path 9', 'Path 10', 'Path 12'])
  assert.equal(f.design.artboards[0].layers.at(-1)!.name, 'Path 11')
  // a name two layers share is refused with both ids, and a missing one lists the board's layers
  await assert.rejects(applyDesignOp(f, add('Twin')), { message: '2 layers are named "Twin": C, T' })
  await assert.rejects(applyDesignOp(f, add('Nope')), { message: /^No layer "Nope" on Instagram post\. Its layers: Path 1 \(A\), Outer \(O\), Path 7 \(B\), Inner \(I\), Twin \(C\)/ })
  // a path picks one of the twins; a layer's id beats another's name
  await assert.rejects(applyDesignOp(f, add('Outer/Inner/Twin')), { message: `"Twin" isn't a group` })
  await assert.rejects(applyDesignOp(f, add('T')), { message: '"Twin" isn\'t a group' })
  // a rename in the same batch is seen by the next op
  const renamed = await applyDesignOp(file, { op: 'apply', ops: [{ op: 'set', layer: 'I', props: { name: 'Box' } }, add('Box'), add('Outer/Box')] })
  assert.deepEqual((group(renamed.file!, 1).children[1] as GroupLayer).children.map(l => l.name), ['Twin', 'Path 8', 'Path 9'])
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops: [{ op: 'set', layer: 'I', props: { name: 'Box' } }, add('Inner')] }), { message: /^op 2: No layer "Inner"/ })
})

test('limit refusals are unchanged', async () => {
  const UNOPENABLE = "That would leave a design that can't be opened: "
  // a text past 100,000 characters, added to a design already holding 10,000 strokes
  let file = await apply(strokes(10_000), batch(0))
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'text', props: { text: 'a'.repeat(100_001), width: 500 } }), {
    message: /^That would leave a design that can't be opened: layer \w+ holds more than 100,000 characters\.$/
  })
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops: [...(batch(40).ops as AgentOp[]), { op: 'add', type: 'text', props: { width: 500, runs: Array.from({ length: 1001 }, () => ({ text: 'a' })) } }] }), {
    message: /^That would leave a design that can't be opened: layer \w+ has more than 1,000 runs\.$/
  })
  // ten texts of 100,000 characters: one more character anywhere is past 1,000,000, even after strokes were added
  const texts = strokes(100)
  texts.design.artboards[0].layers.push(...Array.from({ length: 10 }, (_, i) => ({
    ...at, id: `t${i}`, name: `t${i}`, type: 'text', mode: 'box', align: 'left', valign: 'top', x: 0, y: 0, width: 10, height: 10,
    runs: [{ text: 'b'.repeat(100_000), font: { family: 'Arial', weight: 400, style: 'normal' }, size: 12 }]
  }) as Layer))
  file = await apply(texts, batch(0))
  file = await apply(file, batch(20))
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'text', props: { text: 'b', width: 500 } }), { message: `${UNOPENABLE}it holds more than 1,000,000 characters of text.` })
  // a deleted text makes room again
  file = await apply(file, { op: 'delete', layer: 't0' })
  file = await apply(file, { op: 'add', type: 'text', props: { text: 'b', width: 500 } })
  // a long name is refused in reading's words
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 's1', props: { name: 'n'.repeat(1001) } }), /1,000 characters/)
  // nested 65 deep is refused as before
  const nest: AgentOp = { op: 'apply', ops: [{ op: 'add', type: 'rect', props: { name: 'L0' } }, ...Array.from({ length: 64 }, (_, i) => ({ op: 'group', layers: [`L${i}`], name: `L${i + 1}` }))] }
  await assert.rejects(applyDesignOp(file, nest), { message: `${UNOPENABLE}groups are nested more than 64 deep.` })
})

// Fix round 1: what leaves an op is plain data, a batch of other ops keeps the index, and the zip's limits follow edits.

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const bold = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf'))
const installedFont = (ref: FontRef): Uint8Array | null => (ref.family === 'Brand' ? bold : ref.family === 'Liberation Sans' ? liberation : null)
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async ref => installedFont(ref), liberation)

/** A service that sends what it's given on as IPC would: structured-cloned (a draft can't be), and what it was given kept. */
function overIpc<A, R>(answer: (a: A) => Promise<R>): { call: (a: A) => Promise<R>; got: A[] } {
  const got: A[] = []
  return {
    got,
    call: async (a: A) => {
      const copy = structuredClone(a)
      got.push(a)
      return answer(copy)
    }
  }
}

test('services get plain data, never drafts: fontBytes when an op changes a font and for a PDF, layout for a diagram', async () => {
  const design = newDesign('instagram')
  const text: TextLayer = {
    ...at, id: 'T', name: 'Title', type: 'text', x: 10, y: 10, width: 300, height: 40, mode: 'box', align: 'left', valign: 'top',
    runs: [{ text: 'Hello', font: { family: 'Liberation Sans', weight: 400, style: 'normal' }, size: 24 }]
  }
  design.artboards[0].layers = [text]
  const file: DesignFile = { design, assets: {} }
  // a set on a text the design holds: its runs are read through the draft, then the new face is packed
  const bytes = overIpc(async (ref: FontRef) => installedFont(ref))
  const services: OpServices = { fonts: await fontsOf(design), fontBytes: bytes.call }
  const set = await applyDesignOp(file, { op: 'set', layer: 'T', props: { font: 'Brand', weight: 700 } }, services)
  assert.ok(bytes.got.some(r => r.family === 'Brand'), 'the new face was asked for')
  const run = (set.file!.design.artboards[0].layers[0] as TextLayer).runs[0]
  assert.match(run.font.asset ?? '', /^assets\/[0-9a-f]{64}\.ttf$/, 'and packed')
  // a PDF export reads every run's face from the draft
  const pdfBytes = overIpc(async (ref: FontRef) => installedFont(ref))
  await applyDesignOp(file, { op: 'export', format: 'pdf' }, { fonts: services.fonts, fontBytes: pdfBytes.call })
  assert.ok(pdfBytes.got.length > 0, 'the PDF asked for its faces')
  // a diagram, then laid out again from what the board holds
  const graphs = overIpc(layoutDiagram)
  const spec = { name: 'Flow', direction: 'right', nodes: [{ id: 'a', label: 'Start' }, { id: 'b', label: 'End' }], links: [{ from: 'a', to: 'b' }] }
  const one = await applyDesignOp(file, { op: 'diagram', spec }, { fonts: services.fonts, layout: graphs.call })
  const more = { ...spec, nodes: [...spec.nodes, { id: 'c', label: 'Also' }] }
  await applyDesignOp(one.file!, { op: 'diagram', spec: more }, { fonts: services.fonts, layout: graphs.call })
  assert.equal(graphs.got.length, 2)
})

/** 20 ops, every other one a set of x and y, the rest moves to another place in the same list. */
const shuffle = (r: number, n: number): AgentOp => ({
  op: 'apply',
  ops: Array.from({ length: 20 }, (_, k) => {
    const i = (r * 20 + k) % n
    return k % 2 ? { op: 'set', layer: `s${i}`, props: { x: 10 + ((r + k) % 50), y: 20 } } : { op: 'move', layer: `Stroke ${i}`, to: { index: (k * 7) % n } }
  })
})

/** `n` strokes at the top of the artboard. */
function loose(n: number): DesignFile {
  const design = newDesign('instagram')
  design.artboards[0].layers = Array.from({ length: n }, (_, i) => stroke(i))
  return { design, assets: {} }
}

test('a 20-op batch of sets and moves builds the board index at most once', async () => {
  for (const file of [strokes(10_000), loose(10_000)]) {
    indexed.builds = 0
    let f = await apply(file, shuffle(0, 10_000))
    assert.ok(indexed.builds <= 1, `the first batch built it ${indexed.builds} times`)
    indexed.builds = 0
    f = await apply(f, shuffle(1, 10_000))
    assert.equal(indexed.builds, 0, 'the next batch starts from the index the last one handed on')
  }
})

/** The fastest 20-op set/move batch on `n` layers at the top of the artboard. */
const looseShuffle = async (n: number): Promise<number> => (await fastest(loose(n), r => shuffle(r, n))).ms

test('a 20-op batch of sets and moves on 10,000 layers is within 3x of the same batch on 100 layers', async t => {
  // the work, counted: once the board index is built, a batch on twice the layers does as much, and builds none
  const work = async (n: number) => workOf(await apply(loose(n), shuffle(0, n)), shuffle(1, n))
  const [ten, twenty] = [await work(10_000), await work(20_000)]
  t.diagnostic(`a 20-op set/move batch on 10,000 layers: ${JSON.stringify(ten)}`)
  assert.deepEqual(twenty, ten)
  assert.equal(ten.builds, 0)
  await looseShuffle(100) // warm up the JIT
  const small = await looseShuffle(100)
  const large = await looseShuffle(10_000)
  t.diagnostic(`fastest 20-op set/move batch: ${small.toFixed(2)} ms on 100 layers, ${large.toFixed(2)} ms on 10,000`)
  within3x(large, small, '20 sets and moves, 10,000 layers against 100')
})

test("past the zip limits' quick check, an edit is measured by what it changed, and refused as before", async () => {
  const ENTRIES = 'That would give this design too many entries (more than 10,000).'
  const UNCOMPRESSED = 'That would make this design too large to open (over 1 GB uncompressed).'
  // 9,997 assets (only their sizes), each an image of its own: with design.json, assets/ and a thumbnail, 10,000 entries
  const design = newDesign('instagram')
  const assets: Record<string, Uint8Array> = {}
  for (let i = 0; i < 9997; i++) {
    const asset = `assets/${String(i).padStart(64, '0')}.png`
    assets[asset] = { byteLength: 40, length: 40 } as unknown as Uint8Array
    design.artboards[0].layers.push({ ...at, id: `i${i}`, name: 'I', type: 'image', x: 0, y: 0, width: 10, height: 10, asset } as Layer)
  }
  let file: DesignFile = { design, assets }
  file = await apply(file, { op: 'add', type: 'rect', props: { name: 'First' } })
  zipWalks.count = 0
  file = await apply(file, { op: 'set', layer: 'First', props: { x: 40 } })
  file = await apply(file, { op: 'apply', ops: [{ op: 'add', type: 'rect' }, { op: 'delete', layer: 'i5' }, { op: 'duplicate', layer: 'i6' }] })
  assert.equal(zipWalks.count, 0, 'no edit measured the whole design')
  // the asset that left made room for one more image; a second is refused in the same words as before
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0])
  const image = (n: number): AgentOp => ({ op: 'add', type: 'image', props: { data: Buffer.concat([png, Buffer.alloc(n)]).toString('base64') } })
  file = await apply(file, image(1))
  await assert.rejects(applyDesignOp(file, image(2)), { message: ENTRIES })
  // two assets 150 KB short of 1 GB: a 100 KB path fits and can be moved, a copy of it doesn't fit
  const big = newDesign('instagram')
  const half = (1024 * 1024 * 1024 - 150 * 1024) / 2
  const bigAssets: Record<string, Uint8Array> = {}
  for (const i of [0, 1]) {
    const asset = `assets/${String(i).repeat(64)}.png`
    bigAssets[asset] = { byteLength: half, length: half } as unknown as Uint8Array
    big.artboards[0].layers.push({ ...at, id: `big${i}`, name: `Big ${i}`, type: 'image', x: 0, y: 0, width: 10, height: 10, asset } as Layer)
  }
  let large = await apply({ design: big, assets: bigAssets }, { op: 'add', type: 'path', props: { name: 'Long', d: 'M0 0' + ' L1 1'.repeat(20_000) } })
  zipWalks.count = 0
  large = await apply(large, { op: 'set', layer: 'Long', props: { x: 5 } })
  assert.equal(zipWalks.count, 0)
  await assert.rejects(applyDesignOp(large, { op: 'duplicate', layer: 'Long' }), { message: UNCOMPRESSED })
})

/** The fastest 20-op set/move batch on the children of one group of `n`, and the file it left. */
const groupShuffle = (n: number): Promise<{ ms: number; file: DesignFile }> => fastest(strokes(n), r => shuffle(r, n))

test('a 20-op batch of sets and moves on the children of a 10,000-child group refits it once, and exactly', async t => {
  // the work, counted (what the timing stands for, so checked first): the same batches on twice the children measure as
  // many layers to fit the group and look at as many places to find the layers they name; none of it grows with the group
  const work = async (n: number) => workOf((await groupShuffle(n)).file, shuffle(15, n))
  const [ten, twenty] = [await work(10_000), await work(20_000)]
  t.diagnostic(`a batch on 10,000 children measured ${ten.boundsOf} layers and looked at ${ten.scanned} places`)
  assert.deepEqual(twenty, ten)
  assert.ok(ten.boundsOf < 10_000 / 4, `a 20-op batch measured ${ten.boundsOf} layers of 10,000`)
  await groupShuffle(100) // warm up the JIT
  const small = await groupShuffle(100)
  const large = await groupShuffle(10_000)
  t.diagnostic(`fastest 20-op set/move batch in one group: ${small.ms.toFixed(2)} ms of 100 children, ${large.ms.toFixed(2)} ms of 10,000`)
  for (const { file } of [small, large]) {
    // the moves take strokes out of the group, to the top of the artboard
    const g = file.design.artboards[0].layers.find(l => l.id === 'G') as GroupLayer
    const b = boundsOfLayers(g.children)
    assert.deepEqual(box(g), { x: b.x, y: b.y, w: b.w, h: b.h })
  }
  within3x(large.ms, small.ms, '20 sets and moves in one group, 10,000 children against 100')
})

test('a batch that sets a child and then deletes the last child leaves the group box as one op at a time would', async () => {
  const design = newDesign('instagram')
  design.artboards[0].layers = [{ ...at, id: 'G', name: 'Strokes', type: 'group', x: 0, y: 0, width: 1, height: 1, children: [stroke(1)] }]
  const ops: AgentOp[] = [{ op: 'set', layer: 's1', props: { x: 300, y: 200 } }, { op: 'delete', layer: 's1' }]
  let one: DesignFile = { design, assets: {} }
  for (const o of ops) one = await apply(one, o)
  const all = await apply({ design, assets: {} }, { op: 'apply', ops })
  assert.deepEqual(box(group(all)), box(group(one)))
  // and a set on the group after a set on its child moves it from its fitted box
  const nested = await apply({ design: strokes(5).design, assets: {} }, { op: 'apply', ops: [
    { op: 'set', layer: 's0', props: { x: 400 } }, { op: 'set', layer: 'Strokes', props: { x: 0 } }
  ] })
  let step: DesignFile = strokes(5)
  step = await apply(step, { op: 'set', layer: 's0', props: { x: 400 } })
  step = await apply(step, { op: 'set', layer: 'Strokes', props: { x: 0 } })
  assert.deepEqual(group(nested).children.map(box), group(step).children.map(box))
  assert.deepEqual(box(group(nested)), box(group(step)))
})

test("boundsOfLayers is the union fold of every layer's turned and scaled box, to the bit", () => {
  let seed = 7
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32)
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]
  const odd = [0, -0, 0.1, 1e-9, -3.3, 1e15, NaN, Infinity, 1 / 3]
  const ls: Layer[] = Array.from({ length: 2000 }, (_, i) => ({
    ...stroke(i),
    x: rnd() < 0.1 ? pick(odd) : rnd() * 2000 - 1000, y: rnd() < 0.1 ? pick(odd) : rnd() * 2000 - 1000,
    width: rnd() < 0.1 ? pick(odd) : rnd() * 300 - 50, height: rnd() < 0.1 ? pick(odd) : rnd() * 300 - 50,
    rotation: rnd() < 0.5 ? 0 : rnd() < 0.1 ? pick(odd) : rnd() * 720 - 360,
    scaleX: rnd() < 0.5 ? 1 : rnd() * 4 - 2, scaleY: rnd() < 0.5 ? 1 : pick([1, 0.5, -1, 3.7, NaN])
  }))
  const fold = (xs: Layer[]) => xs.map(l => transformedBounds(boxOf(l), l)).reduce((a, b) => union(a, b))
  for (const n of [1, 2, 3, 17, 2000]) {
    const want = fold(ls.slice(0, n))
    const got = boundsOfLayers(ls.slice(0, n))
    for (const k of ['x', 'y', 'w', 'h'] as const) assert.ok(Object.is(got[k], want[k]), `${n} layers, ${k}: ${got[k]} vs ${want[k]}`)
  }
})

test('a group fitted again after edits anywhere in its children has the box the whole fold gives, to the bit', async () => {
  // a fit folds only from where the children changed until it meets the last fit's fold; the box must be the same as
  // folding them all, whatever the numbers (fractions, turned, flipped, scaled) and wherever the edits land
  let seed = 7
  const rnd = (): number => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const odd = (i: number): Layer => ({
    ...stroke(i), x: rnd() * 900 - 100.3, y: rnd() * 700 + 0.1, width: rnd() < 0.1 ? -7.7 : 3 + rnd() * 40, height: 1 + rnd() * 9.3,
    rotation: rnd() < 0.2 ? rnd() * 360 : 0, scaleX: rnd() < 0.1 ? 1.5 : 1
  })
  const design = newDesign('instagram')
  const children = Array.from({ length: 3000 }, (_, i) => odd(i))
  const inner: Layer = { ...at, id: 'H', name: 'Inner', type: 'group', x: 0, y: 0, width: 1, height: 1, children: Array.from({ length: 300 }, (_, i) => odd(5000 + i)) } as Layer
  children.splice(1500, 0, inner)
  design.artboards[0].layers = [{ ...at, id: 'G', name: 'Strokes', type: 'group', x: 0, y: 0, width: 1, height: 1, children }]
  let file: DesignFile = { design, assets: {} }
  const find = (id: string, ls = file.design.artboards[0].layers): Layer | undefined => {
    for (const l of ls) {
      if (l.id === id) return l
      const hit = l.type === 'group' ? find(id, l.children) : undefined
      if (hit) return hit
    }
  }
  const kidIds = (g: string): string[] => (find(g) as GroupLayer).children.filter(l => l.type !== 'group').map(l => l.id)
  let added = 0
  for (let r = 0; r < 60; r++) {
    const ops: AgentOp[] = []
    for (let k = 0; k < 8; k++) {
      const g = rnd() < 0.25 ? 'H' : 'G'
      const ids = kidIds(g)
      const id = ids[Math.floor(rnd() * ids.length)]
      if (!id || ops.some(o => o.layer === id)) continue
      const pick = rnd()
      if (pick < 0.4) ops.push({ op: 'set', layer: id, props: { x: rnd() * 1200 - 300.7, y: rnd() * 900 - 50.1, rotation: rnd() < 0.3 ? rnd() * 90 : 0 } })
      else if (pick < 0.55) ops.push({ op: 'move', layer: id, to: { index: 0 } })
      else if (pick < 0.7) ops.push({ op: 'delete', layer: id })
      else if (pick < 0.85) ops.push({ op: 'move', layer: id, to: { parent: g === 'G' ? 'Inner' : 'Strokes', index: Math.floor(rnd() * 50) } })
      else ops.push({ op: 'add', type: 'path', parent: g === 'G' ? 'Strokes' : 'Inner', props: { name: `Added ${added++}`, x: rnd() * 1000 - 200.9, y: rnd() * 800 + 0.3, w: 5.5, h: 3.3, d: 'M0 0L5 3' } })
    }
    file = await apply(file, { op: 'apply', ops })
    for (const g of ['H', 'G']) {
      const l = find(g) as GroupLayer
      const b = boundsOfLayers(l.children)
      assert.deepEqual(box(l), { x: b.x, y: b.y, w: b.w, h: b.h }, `${g} after batch ${r}`)
    }
  }
})
