import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { designImage } from '../src/core/design/export'
import { assetName, designZipBytes, readDesignZip } from '../src/core/formats/design'
import { outlineOf } from '../src/shared/design/boolean'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign, walk } from '../src/shared/design/model'
import { parsePath, pathBounds } from '../src/shared/design/path'
import { designToSvg } from '../src/shared/design/render'
import type { Design, DesignFile, Layer } from '../src/shared/design/types'
import { describeOps } from '../src/shared/history/describe'
import { applyDesignOp, designOps } from '../src/shared/ops/design'
import { styleProps } from '../src/shared/ops/designLayers'
import { isReadOp } from '../src/shared/ops/readOps'
import type { AgentOp, FilePayload } from '../src/shared/types'
import { corners, placeAll } from '../src/renderer/src/design/selection'
import { clearStyle, copyStyle, styleToPaste } from '../src/renderer/src/design/styleClipboard'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)

/** A fresh design file and the services the ops get (fonts measuring with Liberation Sans). */
async function fresh(preset = 'instagram'): Promise<{ file: DesignFile; services: { fonts: FontSource } }> {
  const design = newDesign(preset)
  return { file: { design, assets: {} }, services: { fonts: await fontsOf(design) } }
}

/** Applies ops one after another, each one's file feeding the next; returns the last result and file. */
async function run(file: DesignFile, services: { fonts?: FontSource }, ...ops: AgentOp[]) {
  let f = file
  let last: Awaited<ReturnType<typeof applyDesignOp>> | null = null
  for (const op of ops) {
    last = await applyDesignOp(f, op, services)
    if (last.file) f = last.file
  }
  return { file: f, result: last!.result as any, summary: last!.summary }
}

const layers = (f: DesignFile, board = 0): Layer[] => f.design.artboards[board].layers
const all = (f: DesignFile, board = 0): Layer[] => {
  const out: Layer[] = []
  walk(layers(f, board), l => out.push(l))
  return out
}
const byName = (f: DesignFile, name: string): Layer => {
  const hit = all(f).find(l => l.name === name)
  assert.ok(hit, `no layer named ${name}`)
  return hit
}
const box = (l: Layer) => ({ x: l.x, y: l.y, width: l.width, height: l.height })

test('an empty named group round trips, draws nothing and refits around its first child', async () => {
  const { file, services } = await fresh()
  const grouped = await run(file, services, { op: 'add', type: 'group', props: { name: 'Layer 1' } })
  const group = byName(grouped.file, 'Layer 1')
  assert.equal(group.type, 'group')
  assert.deepEqual(group.children, [])
  const reopened = await readDesignZip(await designZipBytes(grouped.file))
  assert.deepEqual(layers(reopened), [group])
  const draw = (f: DesignFile) => designToSvg(f.design, f.design.artboards[0].id, { assets: f.assets, fonts: services.fonts, mode: 'export' })
  assert.equal(draw(reopened).replace(/<g\b[^>]*><\/g>/g, ''), draw(file))
  const props = { name: 'Child', x: 30, y: 40, width: 50, height: 60 }
  const added = await run(reopened, services, { op: 'add', type: 'rect', parent: group.id, props })
  const fitted = byName(added.file, 'Layer 1')
  assert.equal(fitted.type, 'group')
  assert.deepEqual(fitted.children, [byName(added.file, 'Child')])
  assert.deepEqual(box(fitted), { x: 30, y: 40, width: 50, height: 60 })
})

test('duplicate without offsets preserves the box and adds the copy just above its original', async () => {
  const { file, services } = await fresh()
  const added = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'Original', x: 15, y: 25, width: 35, height: 45 } },
    { op: 'add', type: 'rect', props: { name: 'Above' } },
    { op: 'group', layers: ['Original', 'Above'], name: 'Layer 1' })
  const original = byName(added.file, 'Original')
  const copied = await run(added.file, services, { op: 'duplicate', layer: original.id })
  const group = byName(copied.file, 'Layer 1')
  assert.equal(group.type, 'group')
  assert.deepEqual(group.children.map(l => l.id), [original.id, copied.result.ids[0], byName(added.file, 'Above').id])
  assert.deepEqual(box(group.children[1]), box(original))
})

/** The first bytes of a PNG: signature and IHDR, enough for its header to say how big it is. */
function pngHeader(width: number, height: number): Uint8Array {
  const b = new Uint8Array(33)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  const v = new DataView(b.buffer)
  v.setUint32(16, width)
  v.setUint32(20, height)
  b.set([8, 6, 0, 0, 0], 24)
  return b
}
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test('a locked reference round trips separately from layers and draws only in the editor', async () => {
  const { file, services } = await fresh()
  const painting = (await run(file, services, { op: 'add', type: 'rect', props: { name: 'Painting' } })).file
  const attached = (await run(painting, services, { op: 'reference', data: PNG_1x1, placement: 'beneath', opacity: 0.4 })).file
  const saved = await readDesignZip(await designZipBytes(attached))
  const board = saved.design.artboards[0]
  const opts = { fonts: services.fonts, assets: saved.assets, mode: 'raster' as const }
  const art = designToSvg(painting.design, board.id, opts)
  assert.equal(designToSvg(saved.design, board.id, opts), art)
  assert.equal(designToSvg(saved.design, board.id, { ...opts, seconds: 0.5 }), art)
  assert.doesNotMatch(designToSvg(saved.design, board.id, { ...opts, mode: 'export' }), /<image/)
  const opOnSaved = async (op: AgentOp) => (await applyDesignOp(saved, op, services)).result
  const inserted = await designImage({ format: 'svg' }, { run: opOnSaved })
  assert.equal(typeof inserted.data, 'string')
  assert.doesNotMatch(String(inserted.data), /<image/)
  const pdf = await opOnSaved({ op: 'export', format: 'pdf' }) as { html: string }
  assert.doesNotMatch(pdf.html, /<image/)
  const preview = designToSvg(saved.design, board.id, { ...opts, editorReference: true })
  assert.match(preview, /<rect.*opacity="0.4".*<image.*data-name="Painting"/)
  assert.deepEqual(saved.notes, undefined)
  assert.deepEqual(Object.keys(saved.assets), [board.reference!.asset])
  assert.equal(placeAll(board.layers, board).length, 1)
  const beside = (await run(saved, services, { op: 'reference', placement: 'beside' })).file
  assert.equal(designToSvg(beside.design, board.id, { ...opts, editorReference: true }), art)
  const shared = (await run(beside, services,
    { op: 'add', type: 'image', props: { asset: board.reference!.asset } },
    { op: 'reference', remove: true })).file
  assert.deepEqual(Object.keys((await readDesignZip(await designZipBytes(shared))).assets), [board.reference!.asset])
  const removed = (await run(beside, services, { op: 'reference', remove: true })).file
  const cleaned = await readDesignZip(await designZipBytes(removed))
  assert.equal(cleaned.design.artboards[0].reference, undefined)
  assert.deepEqual(cleaned.assets, {})
  await assert.rejects(() => applyDesignOp(file, { op: 'reference', placement: 'beneath' }), /image/i)
  await assert.rejects(() => applyDesignOp(saved, { op: 'reference', placement: 'top' }), /placement/i)
  await assert.rejects(() => applyDesignOp(saved, { op: 'reference', remove: true, opacity: 0.1 }), /on its own/i)
})

test('add a rect and a text, then read lists both with their ids', async () => {
  const { file, services } = await fresh()
  const a = await applyDesignOp(file, { op: 'add', type: 'rect', props: { x: 10, y: 20, width: 100, height: 50 } }, services)
  assert.equal(a.summary, 'added Rectangle 1')
  const [rectId] = (a.result as { ids: string[] }).ids
  const b = await applyDesignOp(a.file!, { op: 'add', type: 'text', props: { text: 'Hello there', x: 40, y: 300, size: 32 } }, services)
  const [textId] = (b.result as { ids: string[] }).ids
  assert.notEqual(rectId, textId)
  const read = await applyDesignOp(b.file!, { op: 'read' }, services)
  assert.equal(read.file, undefined, 'read changes nothing')
  const r = read.result as { artboards: { id: string; name: string; width: number; height: number }[]; layers: string[] }
  assert.deepEqual(r.artboards.map(a => [a.name, a.width, a.height]), [['Instagram post', 1080, 1080]])
  assert.equal(r.layers.length, 2)
  assert.equal(r.layers[0], `${rectId}  Rectangle 1  rect  10,20 100x50`)
  assert.match(r.layers[1], new RegExp(`^${textId}  Text 1  text  40,300 \\d+(\\.\\d+)?x\\d+(\\.\\d+)?  "Hello there"`))
  // the defaults every new layer gets
  const rect = layers(b.file!)[0]
  assert.deepEqual(
    [rect.visible, rect.locked, rect.opacity, rect.blend, rect.rotation, rect.scaleX, rect.scaleY],
    [true, false, 1, 'normal', 0, 1, 1]
  )
  // the plain lines
  const text = (await applyDesignOp(b.file!, { op: 'read', format: 'text' }, services)).result as { content: string }
  assert.ok(text.content.includes(`  ${rectId}  Rectangle 1  rect  10,20 100x50`), text.content)
  // the input file was never touched
  assert.equal(file.design.artboards[0].layers.length, 0)
})

test('read indents children by depth and reports missing fonts and overflow on text lines', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'Card' } },
    { op: 'add', type: 'text', props: { name: 'Body', text: 'A long sentence that cannot fit', width: 60, height: 10, font: 'Nowhere Sans' } },
    { op: 'group', layers: ['Card', 'Body'], name: 'Panel' }
  )
  const lines = ((await applyDesignOp(f, { op: 'read' }, services)).result as { layers: string[] }).layers
  assert.match(lines[0], /^\S+  Panel  group  /)
  assert.match(lines[1], /^  \S+  Card  rect  /)
  assert.match(lines[2], /^  \S+  Body  text  .*"A long sentence that cannot fit"  missing font, overflow$/)
})

test('set --layer Title with two layers named "Title" fails, listing both ids', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(file, services, { op: 'add', type: 'rect', props: { name: 'Title' } }, { op: 'add', type: 'rect', props: { name: 'Title' } })
  const ids = layers(f).map(l => l.id)
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Title', props: { x: 5 } }, services), {
    message: `2 layers are named "Title": ${ids.join(', ')}`
  })
  // by id it works, and the summary names the layer
  const r = await applyDesignOp(f, { op: 'set', layer: ids[1], props: { x: 5 } }, services)
  assert.equal(r.summary, 'set x on Title')
  assert.equal(layers(r.file!)[1].x, 5)
})

test('set with part on an instance writes overrides[innerId].text', async () => {
  const { file, services } = await fresh()
  const inner: Layer = {
    id: 'lbl', name: 'Label', type: 'text', visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100,
    height: 40, rotation: 0, scaleX: 1, scaleY: 1, mode: 'box', align: 'left', valign: 'top',
    runs: [{ text: 'Node', font: { family: 'Liberation Sans', weight: 400, style: 'normal' }, size: 16 }]
  }
  file.design.components.push({
    id: 'node', name: 'Node',
    root: { id: 'root', name: 'Node', type: 'group', visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 40, rotation: 0, scaleX: 1, scaleY: 1, children: [inner] }
  })
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'instance', props: { component: 'Node', name: 'Step', x: 50, y: 60 } },
    { op: 'set', layer: 'Step', part: 'Label', props: { text: 'Collect' } }
  )
  const inst = byName(f, 'Step')
  assert.equal(inst.type, 'instance')
  assert.deepEqual(inst.type === 'instance' && inst.overrides, { lbl: { text: 'Collect' } })
  assert.deepEqual(box(inst), { x: 50, y: 60, width: 100, height: 40 })
  // a part takes only what an instance can override
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Step', part: 'Label', props: { x: 3 } }, services), /can override text, fill, stroke, visible and image/)
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Step', part: 'Nope', props: { text: 'x' } }, services), /No layer "Nope" in Node/)
  // overrides as a whole: {} resets them, and each one is checked like a part's
  const reset = await applyDesignOp(f, { op: 'set', layer: 'Step', props: { overrides: {} } }, services)
  const plain = byName(reset.file!, 'Step')
  assert.deepEqual(plain.type === 'instance' && Object.keys(plain.overrides), [])
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Step', props: { overrides: { lbl: { text: 5 } } } }, services), /text must be text/)
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Step', props: { overrides: { lbl: { x: 1 } } } }, services), /can override text/)
})

test('group then move into the group then ungroup keeps the boxes', async () => {
  const { file, services } = await fresh()
  const { file: f0 } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 10, y: 10, width: 50, height: 50 } },
    { op: 'add', type: 'ellipse', props: { name: 'B', x: 100, y: 40, width: 30, height: 60 } },
    { op: 'add', type: 'rect', props: { name: 'C', x: 300, y: 5, width: 20, height: 20 } }
  )
  const before = Object.fromEntries(all(f0).map(l => [l.name, box(l)]))
  const g = await applyDesignOp(f0, { op: 'group', layers: ['A', 'B'], name: 'Pair' }, services)
  const gid = (g.result as { id: string }).id
  assert.equal(g.summary, 'grouped 2 layers')
  const group = layers(g.file!).find(l => l.id === gid)!
  assert.equal(group.type, 'group')
  assert.deepEqual(box(group), { x: 10, y: 10, width: 120, height: 90 })
  assert.deepEqual(layers(g.file!).map(l => l.name), ['Pair', 'C'])
  const m = await applyDesignOp(g.file!, { op: 'move', layer: 'C', to: { parent: 'Pair' } }, services)
  assert.equal(m.summary, 'moved C')
  const moved = layers(m.file!)
  assert.equal(moved.length, 1)
  assert.deepEqual(moved[0].type === 'group' && moved[0].children.map(l => l.name), ['A', 'B', 'C'])
  assert.deepEqual(box(moved[0]), { x: 10, y: 5, width: 310, height: 95 }, 'the group fits its children again')
  const u = await applyDesignOp(m.file!, { op: 'ungroup', layer: 'Pair' }, services)
  assert.deepEqual(layers(u.file!).map(l => l.name), ['A', 'B', 'C'])
  assert.deepEqual(Object.fromEntries(all(u.file!).map(l => [l.name, box(l)])), before)
  assert.deepEqual((u.result as { ids: string[] }).ids, layers(u.file!).map(l => l.id))
})

test('moving a group moves its children; front, back, forward and backward reorder', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'C' } },
    { op: 'add', type: 'rect', props: { name: 'D' } },
    { op: 'add', type: 'rect', props: { name: 'A', x: 0, y: 0, width: 10, height: 10 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 20, y: 0, width: 10, height: 10 } },
    { op: 'group', layers: ['A', 'B'], name: 'G' },
    { op: 'set', layer: 'G', props: { x: 100, y: 50 } }
  )
  assert.deepEqual([byName(f, 'A').x, byName(f, 'A').y, byName(f, 'B').x, byName(f, 'B').y], [100, 50, 120, 50])
  const order = async (layer: string, to: unknown) =>
    layers((await applyDesignOp(f, { op: 'move', layer, to }, services)).file!).map(l => l.name).join(' ')
  assert.equal(layers(f).map(l => l.name).join(' '), 'C D G')
  assert.equal(await order('C', 'front'), 'D G C')
  assert.equal(await order('G', 'back'), 'G C D')
  assert.equal(await order('C', 'forward'), 'D C G')
  assert.equal(await order('G', 'backward'), 'C G D')
  await assert.rejects(applyDesignOp(f, { op: 'move', layer: 'G', to: { parent: 'A' } }, services), /isn't a group/)
  await assert.rejects(applyDesignOp(f, { op: 'move', layer: 'G', to: 'sideways' }, services), /front, back, forward, backward/)
})

test('align left to artboard puts x at 0, and align and distribute work on the selection', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 50, y: 10, width: 100, height: 20 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 300, y: 200, width: 40, height: 40 } },
    { op: 'add', type: 'rect', props: { name: 'C', x: 500, y: 70, width: 60, height: 10 } }
  )
  const left = await applyDesignOp(f, { op: 'align', layers: ['A'], edge: 'left', to: 'artboard' }, services)
  assert.equal(byName(left.file!, 'A').x, 0)
  assert.equal(left.summary, 'aligned A')
  const centers = await applyDesignOp(f, { op: 'align', layers: ['A', 'B', 'C'], edge: 'middle', to: 'selection' }, services)
  // the selection runs from y 10 to 240: its middle is 125
  assert.deepEqual(['A', 'B', 'C'].map(n => byName(centers.file!, n)).map(l => l.y + l.height / 2), [125, 125, 125])
  const right = await applyDesignOp(f, { op: 'align', layers: ['A', 'B'], edge: 'right', to: 'artboard' }, services)
  assert.deepEqual(['A', 'B'].map(n => byName(right.file!, n)).map(l => l.x + l.width), [1080, 1080])
  // distribute: the outer two stay, the gaps between them come out equal
  const spread = await applyDesignOp(f, { op: 'distribute', layers: ['C', 'A', 'B'], axis: 'x' }, services)
  const [a, b, c] = ['A', 'B', 'C'].map(n => byName(spread.file!, n))
  assert.deepEqual([a.x, c.x], [50, 500])
  assert.equal(b.x - (a.x + a.width), c.x - (b.x + b.width))
  await assert.rejects(applyDesignOp(f, { op: 'distribute', layers: ['A', 'B'], axis: 'x' }, services), /at least 3 layers/)
  await assert.rejects(applyDesignOp(f, { op: 'align', layers: ['A'], edge: 'diagonal' }, services), /left, center, right, top, middle or bottom/)
})

test('align to the artboard with together moves the layers as one block (R30)', async () => {
  const { file, services } = await fresh('logo')
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 0, y: 0, width: 100, height: 100 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 200, y: 0, width: 100, height: 100 } }
  )
  assert.deepEqual([f.design.artboards[0].width, f.design.artboards[0].height], [1000, 1000])
  const block = await applyDesignOp(f, { op: 'align', layers: ['A', 'B'], edge: 'center', to: 'artboard', together: true }, services)
  assert.deepEqual([byName(block.file!, 'A').x, byName(block.file!, 'B').x], [350, 550])
  const apart = await applyDesignOp(f, { op: 'align', layers: ['A', 'B'], edge: 'center', to: 'artboard' }, services)
  assert.deepEqual([byName(apart.file!, 'A').x, byName(apart.file!, 'B').x], [450, 450])
  // together without the artboard is ignored: to the selection, center keeps the block where it is
  const sel = await applyDesignOp(f, { op: 'align', layers: ['A', 'B'], edge: 'center', together: true }, services)
  assert.deepEqual([byName(sel.file!, 'A').x, byName(sel.file!, 'B').x], [100, 100])
})

test('duplicate gives every copied layer a new id and keeps connectors inside the copy pointing inside it', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'From', x: 0, y: 0, width: 10, height: 10 } },
    { op: 'add', type: 'rect', props: { name: 'To', x: 100, y: 0, width: 10, height: 10 } },
    { op: 'add', type: 'connector', props: { name: 'Link', from: 'From', to: 'To' } },
    { op: 'group', layers: ['From', 'To', 'Link'], name: 'Flow' }
  )
  const d = await applyDesignOp(f, { op: 'duplicate', layer: 'Flow', dx: 0, dy: 200 }, services)
  const ids = (d.result as { ids: string[] }).ids
  assert.equal(ids.length, 1)
  const everyId = all(d.file!).map(l => l.id)
  assert.equal(new Set(everyId).size, everyId.length, 'ids stay unique')
  const copy = layers(d.file!).find(l => l.id === ids[0])!
  assert.ok(copy.type === 'group')
  const [from, to, link] = copy.children
  assert.deepEqual([from.y, to.y], [200, 200])
  assert.ok(link.type === 'connector')
  assert.deepEqual([link.from.layer, link.to.layer], [from.id, to.id])
  assert.equal(d.summary, 'duplicated Flow')
})

test('delete removes the layer and connectors left pointing at it; allArtboards matches by name on every artboard', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'Logo' } },
    { op: 'add', type: 'rect', props: { name: 'Other' } },
    { op: 'add', type: 'connector', props: { from: 'Logo', to: 'Other' } },
    { op: 'artboard', action: 'add', name: 'Story', size: 'story' },
    { op: 'add', artboard: 'Story', type: 'rect', props: { name: 'Logo' } }
  )
  const gone = await applyDesignOp(f, { op: 'delete', layer: 'Logo' }, services)
  assert.deepEqual(layers(gone.file!).map(l => l.name), ['Other'])
  assert.equal(layers(gone.file!, 1).length, 1, 'only the first artboard by default')
  const set = await applyDesignOp(f, { op: 'set', layer: 'Logo', allArtboards: true, props: { fill: '#ff0000' } }, services)
  assert.equal(set.summary, 'set fill on 2 layers')
  for (const board of [0, 1]) assert.deepEqual(layers(set.file!, board).find(l => l.name === 'Logo')!.fill, { type: 'color', color: '#ff0000' })
  const del = await applyDesignOp(f, { op: 'delete', layer: 'Logo', allArtboards: true }, services)
  assert.equal(del.summary, 'deleted 2 layers')
  assert.equal(layers(del.file!, 1).length, 0)
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Nope', allArtboards: true, props: { x: 1 } }, services), /No layer "Nope" on any artboard/)
})

test('apply with a bad third op leaves the design unchanged and reports "op 3: ..."', async () => {
  const { file, services } = await fresh()
  const snapshot = structuredClone(file.design)
  await assert.rejects(
    applyDesignOp(
      file,
      {
        op: 'apply',
        ops: [
          { op: 'add', type: 'rect', props: { name: 'One' } },
          { op: 'add', type: 'rect', props: { name: 'Two' } },
          { op: 'set', layer: 'Missing', props: { x: 1 } },
          { op: 'add', type: 'rect', props: { name: 'Four' } }
        ]
      },
      services
    ),
    { message: /^op 3: No layer "Missing" on Instagram post\. Its layers: One \(\S+\) and Two \(\S+\)\.$/ }
  )
  assert.deepEqual(file.design, snapshot)
  // a good batch is one result and one summary
  const ok = await applyDesignOp(
    file,
    { op: 'apply', ops: [{ op: 'add', type: 'rect' }, { op: 'add', type: 'ellipse' }, { op: 'add', type: 'text', props: { text: 'Hi' } }] },
    services
  )
  assert.equal(ok.summary, 'added 3 layers')
  const results = (ok.result as { results: { ids: string[] }[] }).results
  assert.deepEqual(results.flatMap(r => r.ids), layers(ok.file!).map(l => l.id))
  assert.deepEqual(layers(ok.file!).map(l => l.name), ['Rectangle 1', 'Ellipse 1', 'Text 1'])
  const mixed = await applyDesignOp(
    ok.file!,
    { op: 'apply', ops: [{ op: 'add', type: 'rect' }, { op: 'set', layer: 'Ellipse 1', props: { fill: '#00ff00' } }, { op: 'move', layer: 'Text 1', to: 'back' }] },
    services
  )
  assert.equal(mixed.summary, 'added Rectangle 2, set fill on Ellipse 1 and moved Text 1')
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops: 'nope' }, services), /apply needs ops/)
})

test('adding a 9000x9000 PNG is refused; a small one becomes an asset at its own size', async () => {
  const { file, services } = await fresh()
  const big = Buffer.from(pngHeader(9000, 9000)).toString('base64')
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: big } }, services), {
    message: "Images over 50 megapixels can't be placed."
  })
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: `data:image/png;base64,${big}` } }, services), /50 megapixels/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: 'aGVsbG8=' } }, services), /PNG, JPEG, GIF or WebP/)
  const r = await applyDesignOp(file, { op: 'add', type: 'image', props: { data: `data:image/png;base64,${PNG_1x1}`, x: 5, y: 6 } }, services)
  const img = layers(r.file!)[0]
  assert.ok(img.type === 'image')
  assert.match(img.asset, /^assets\/[0-9a-f]{64}\.png$/)
  assert.deepEqual(box(img), { x: 5, y: 6, width: 1, height: 1 })
  assert.ok(r.file!.assets[img.asset] instanceof Uint8Array)
  assert.deepEqual(file.assets, {}, 'the input keeps its assets')
})

test('artboard resize 9000x10 is refused; artboards are added, resized, renamed and deleted', async () => {
  const { file, services } = await fresh()
  await assert.rejects(applyDesignOp(file, { op: 'artboard', action: 'resize', size: '9000x10' }, services), {
    message: 'Artboards can be at most 8192 px per side.'
  })
  await assert.rejects(applyDesignOp(file, { op: 'artboard', action: 'add', size: { width: 10, height: 9000 } }, services), /at most 8192/)
  const { file: f } = await run(
    file,
    services,
    { op: 'artboard', action: 'add', name: 'Wide', size: 'x' },
    { op: 'artboard', action: 'resize', artboard: 'Wide', size: '800x400' },
    { op: 'artboard', action: 'rename', artboard: 'Wide', name: 'Banner' }
  )
  assert.deepEqual(f.design.artboards.map(a => [a.name, a.width, a.height]), [['Instagram post', 1080, 1080], ['Banner', 800, 400]])
  const del = await applyDesignOp(f, { op: 'artboard', action: 'delete', artboard: 'Instagram post' }, services)
  assert.deepEqual(del.file!.design.artboards.map(a => a.name), ['Banner'])
  assert.equal(del.summary, 'deleted artboard Instagram post')
  await assert.rejects(applyDesignOp(del.file!, { op: 'artboard', action: 'delete' }, services), /at least one artboard/)
})

test('describeOps reads design ops in plain words', () => {
  assert.equal(describeOps(['add'], 'design'), 'Added layers')
  assert.equal(describeOps(['add', 'set', 'move', 'add'], 'design'), 'Added layers, changed layers and moved layers')
  assert.equal(describeOps(['set'], 'sheet'), 'Changed cells', 'other kinds keep their words')
  assert.equal(describeOps(['diagram'], 'design'), 'Drew a diagram')
  assert.equal(describeOps(['tidy'], 'design'), 'Tidied a diagram')
})

test('a color style fills a rect, and changing the style later changes the rect', async () => {
  const { file, services } = await fresh()
  const { file: f, summary } = await run(
    file,
    services,
    { op: 'style', color: 'Brand=#1a73e8' },
    { op: 'add', type: 'rect', props: { name: 'Box', fill: { type: 'style', ref: 'Brand' } } },
    { op: 'add', type: 'rect', props: { name: 'Other', fill: 'style:Brand' } }
  )
  assert.equal(summary, 'added Other')
  assert.deepEqual(byName(f, 'Other').fill, { type: 'style', ref: 'Brand' })
  const draw = (d: DesignFile) => designToSvg(d.design, d.design.artboards[0].id, { fonts: services.fonts, assets: {}, mode: 'export' })
  assert.equal(draw(f).match(/fill="#1a73e8"/g)?.length, 2)
  const changed = await applyDesignOp(f, { op: 'style', color: { name: 'Brand', color: '#FF0000' } }, services)
  assert.equal(changed.summary, 'changed style Brand')
  assert.equal(draw(changed.file!).match(/fill="#ff0000"/g)?.length, 2)
  assert.doesNotMatch(draw(changed.file!), /#1a73e8/)
  // a text style, a missing style and removing one
  const t = await applyDesignOp(changed.file!, { op: 'style', text: { name: 'Heading', run: { font: { family: 'Liberation Sans', weight: 700, style: 'normal' }, size: 48 } } }, services)
  assert.deepEqual(t.file!.design.styles.text.map(s => s.name), ['Heading'])
  await assert.rejects(applyDesignOp(f, { op: 'add', type: 'rect', props: { fill: 'style:Nope' } }, services), /No color style "Nope"/)
  // a style in use can't be removed (Ruling 16): the layers using it are listed
  const ids = ['Box', 'Other'].map(n => byName(t.file!, n).id)
  await assert.rejects(applyDesignOp(t.file!, { op: 'style', remove: 'Brand' }, services), {
    message: `Layers use the style "Brand": ${ids.join(', ')}. Change their colors first.`
  })
  const freed = await run(t.file!, services, { op: 'set', layer: 'Box', props: { fill: '#000000' } }, { op: 'set', layer: 'Other', props: { fill: null } })
  const removed = await applyDesignOp(freed.file, { op: 'style', remove: 'Brand' }, services)
  assert.deepEqual(removed.file!.design.styles.colors, [])
  await assert.rejects(applyDesignOp(file, { op: 'style', color: 'Brand=blue' }, services), /#rrggbb/)
})

test('svg imports cleaned SVG as a group with new ids and gives SVG back', async () => {
  const { file, services } = await fresh()
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><script>alert(1)</script><rect id="r" width="40" height="20" fill="#336699"/><circle cx="70" cy="25" r="10"/></svg>'
  const r = await applyDesignOp(file, { op: 'svg', svg, name: 'Mark', x: 200, y: 100 }, services)
  const res = r.result as { id: string; removed: string[]; kept: string[] }
  assert.ok(res.removed.includes('a script'), JSON.stringify(res.removed))
  assert.equal(r.summary, 'imported SVG as Mark')
  const group = layers(r.file!)[0]
  assert.equal(group.id, res.id)
  assert.deepEqual([group.name, group.type, group.x, group.y], ['Mark', 'group', 200, 100])
  const everyId = all(r.file!).map(l => l.id)
  assert.equal(new Set(everyId).size, everyId.length)
  const got = await applyDesignOp(r.file!, { op: 'svg', get: 'Mark' }, services)
  assert.equal(got.file, undefined)
  const out = (got.result as { svg: string }).svg
  assert.match(out, /^<svg /)
  assert.match(out, /#336699/)
  assert.doesNotMatch(out, /script/)
  const whole = (await applyDesignOp(r.file!, { op: 'svg', get: true }, services)).result as { svg: string }
  assert.match(whole.svg, /width="1080"/)
})

test('add and set check their properties and keep ids unique', async () => {
  const { file, services } = await fresh()
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'hexagon' }, services), /type must be one of/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { colour: 'red' } }, services), /Unknown property "colour"/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { x: 'left' } }, services), /x must be a number/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { fill: 'reddish' } }, services), /fill must be/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'path' }, services), /path needs d/)
  await assert.rejects(applyDesignOp(file, { op: 'frobnicate' }, services), /Unknown op "frobnicate" for designs/)
  const ops: AgentOp[] = Array.from({ length: 30 }, () => ({ op: 'add', type: 'rect' }))
  const { file: f } = await run(file, services, ...ops)
  const ids = all(f).map(l => l.id)
  assert.equal(new Set(ids).size, 30)
  assert.equal(byName(f, 'Rectangle 30').type, 'rect')
  // a text layer's text, font and size, and a path's data
  const t = await run(file, services, { op: 'add', type: 'text', props: { name: 'T', text: 'Hi', font: { family: 'Liberation Sans', weight: 700 }, size: 40, color: '#123456' } }, { op: 'set', layer: 'T', props: { text: 'Bye', size: 20 } })
  const tl = byName(t.file, 'T')
  assert.ok(tl.type === 'text')
  assert.deepEqual(tl.runs.map(r => [r.text, r.size, r.font.family, r.font.weight, r.color]), [['Bye', 20, 'Liberation Sans', 700, { type: 'color', color: '#123456' }]])
  const p = await run(file, services, { op: 'add', type: 'path', props: { name: 'P', d: 'M0 0L10 10', width: 10, height: 10 } }, { op: 'set', layer: 'P', props: { width: 20 } })
  const pl = byName(p.file, 'P')
  assert.ok(pl.type === 'path')
  assert.equal(pl.d, 'M0 0L20 10', 'resizing a path scales its data to the box')
})

test('resizing a group scales what it holds; ungrouping carries its rotation and opacity onto its children', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 0, y: 0, width: 10, height: 10 } },
    { op: 'add', type: 'path', props: { name: 'P', x: 20, y: 0, d: 'M0 0L10 10' } },
    { op: 'group', layers: ['A', 'P'], name: 'G' },
    { op: 'set', layer: 'G', props: { width: 60, height: 20 } }
  )
  assert.deepEqual(box(byName(f, 'A')), { x: 0, y: 0, width: 20, height: 20 })
  const p = byName(f, 'P')
  assert.deepEqual(box(p), { x: 40, y: 0, width: 20, height: 20 })
  assert.equal(p.type === 'path' && p.d, 'M0 0L20 20')
  const turned = await run(f, services, { op: 'set', layer: 'G', props: { rotation: 180, opacity: 0.5 } }, { op: 'ungroup', layer: 'G' })
  // turned half way about the group's center (30, 10): A's center (10, 10) lands at (50, 10)
  const a = byName(turned.file, 'A')
  assert.deepEqual([a.x, a.y, a.rotation, a.opacity], [40, 0, 180, 0.5])
})

test('a fill on text replaces its run colors, and ops work without fonts by estimating text', async () => {
  const { file } = await fresh()
  const { file: f } = await run(file, {}, { op: 'add', type: 'text', props: { name: 'T', text: 'Hello', size: 20, color: '#ff0000' } }, { op: 'set', layer: 'T', props: { fill: '#00ff00' } })
  const t = byName(f, 'T')
  assert.ok(t.type === 'text')
  assert.deepEqual([t.fill, t.runs[0].color], [{ type: 'color', color: '#00ff00' }, undefined])
  assert.ok(t.width > 0 && t.height > 0, 'estimated size')
  const lines = ((await applyDesignOp(f, { op: 'read' })).result as { layers: string[] }).layers
  assert.match(lines[0], /^\S+  T  text  0,0 \S+  "Hello"$/)
  await assert.rejects(applyDesignOp(f, { op: 'svg', get: 'T' }), /needs fonts/)
})

test('an apply batch takes its artboard as the default for every op in it', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(file, services, { op: 'artboard', action: 'add', name: 'Second' })
  const r = await applyDesignOp(f, { op: 'apply', artboard: 'Second', ops: [{ op: 'add', type: 'rect' }, { op: 'add', type: 'rect', artboard: 'Instagram post' }] }, services)
  assert.deepEqual([layers(r.file!, 0).length, layers(r.file!, 1).length], [1, 1])
  const text = (await applyDesignOp(r.file!, { op: 'read', format: 'text', allArtboards: true }, services)).result as { content: string }
  assert.match(text.content, /Layers on Instagram post:\n {2}\S+ {2}Rectangle 1 {2}rect/)
  assert.match(text.content, /Layers on Second:\n {2}\S+ {2}Rectangle 1 {2}rect/)
})

// Fix round 1 (Ruling 16)

/** A design with a component "Node" holding a text layer "lbl" and a rect "bg", instanced once as "Step". */
async function withNode() {
  const { file, services } = await fresh()
  const part = (id: string, type: 'rect' | 'text'): Layer =>
    type === 'text'
      ? { id, name: id, type, visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 40, rotation: 0, scaleX: 1, scaleY: 1, mode: 'box', align: 'left', valign: 'top', runs: [{ text: 'Node', font: { family: 'Liberation Sans', weight: 400, style: 'normal' }, size: 16 }] }
      : { id, name: id, type, visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 40, rotation: 0, scaleX: 1, scaleY: 1 }
  const comp = (id: string, name: string, kids: Layer[]) => ({
    id, name, root: { id: `${id}-root`, name, type: 'group' as const, visible: true, locked: false, opacity: 1, blend: 'normal' as const, x: 0, y: 0, width: 100, height: 40, rotation: 0, scaleX: 1, scaleY: 1, children: kids }
  })
  file.design.components.push(comp('node', 'Node', [part('lbl', 'text'), part('bg', 'rect')]), comp('pill', 'Pill', [part('cap', 'text')]))
  const { file: f } = await run(file, services, { op: 'add', type: 'instance', props: { component: 'Node', name: 'Step' } })
  return { file: f, services }
}

test('ungroup refuses while connectors are attached to the group', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A' } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 200 } },
    { op: 'group', layers: ['A'], name: 'G' },
    { op: 'add', type: 'connector', props: { name: 'Link', from: 'G', to: 'B' } }
  )
  const link = byName(f, 'Link').id
  await assert.rejects(applyDesignOp(f, { op: 'ungroup', layer: 'G' }, services), { message: `Connectors are attached to G: ${link}. Detach or delete them first.` })
  const { file: f2 } = await run(f, services, { op: 'delete', layer: 'Link' }, { op: 'ungroup', layer: 'G' })
  assert.deepEqual(layers(f2).map(l => l.name), ['A', 'B'])
})

test('overrides are keyed only by the component layers, never reach a prototype, and reset with a new component', async () => {
  const { file, services } = await withNode()
  // a __proto__ key, as JSON.parse makes it, is refused like any key that isn't a layer of the component
  const hostile = JSON.parse('{"__proto__": {"text": "x"}}')
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 'Step', props: { overrides: hostile } }, services), { message: 'No layer __proto__ in component Node.' })
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 'Step', props: { overrides: { nope: { text: 'x' } } } }, services), { message: 'No layer nope in component Node.' })
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 'Step', props: JSON.parse('{"__proto__": {"x": 1}}') }, services), /Unknown property "__proto__"/)
  assert.equal(({} as Record<string, unknown>).text, undefined, 'no prototype was touched')
  const ok = await applyDesignOp(file, { op: 'set', layer: 'Step', props: { overrides: { lbl: { text: 'Go' }, bg: { fill: '#ff0000' } } } }, services)
  const step = byName(ok.file!, 'Step')
  assert.ok(step.type === 'instance')
  assert.equal(Object.getPrototypeOf(step.overrides), null)
  assert.deepEqual({ ...step.overrides }, { lbl: { text: 'Go' }, bg: { fill: { type: 'color', color: '#ff0000' } } })
  // another component: the old overrides go, and the reply says so; overrides given with it are checked against it
  const swapped = await applyDesignOp(ok.file!, { op: 'set', layer: 'Step', props: { component: 'Pill' } }, services)
  const pill = byName(swapped.file!, 'Step')
  assert.ok(pill.type === 'instance')
  assert.deepEqual([pill.component, Object.keys(pill.overrides)], ['pill', []])
  assert.equal((swapped.result as { note?: string }).note, 'The overrides were reset for the new component.')
  const both = await applyDesignOp(ok.file!, { op: 'set', layer: 'Step', props: { component: 'Pill', overrides: { cap: { text: 'Hi' } } } }, services)
  const capped = byName(both.file!, 'Step')
  assert.deepEqual(capped.type === 'instance' && { ...capped.overrides }, { cap: { text: 'Hi' } })
  assert.equal((both.result as { note?: string }).note, undefined)
  await assert.rejects(applyDesignOp(ok.file!, { op: 'set', layer: 'Step', props: { component: 'Pill', overrides: { lbl: { text: 'x' } } } }, services), { message: 'No layer lbl in component Pill.' })
})

test('apply refuses more than 1,000 ops, nested applies and ops that are not ops', async () => {
  const { file, services } = await fresh()
  const many = Array.from({ length: 1001 }, () => ({ op: 'add', type: 'rect' }))
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops: many }, services), /at most 1,000 ops/)
  const thousand = await applyDesignOp(file, { op: 'apply', ops: many.slice(1) }, services)
  assert.equal(layers(thousand.file!).length, 1000)
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops: [{ op: 'add', type: 'rect' }, { op: 'apply', ops: [] }] }, services), { message: "op 2: apply can't hold another apply" })
  for (const bad of [null, 7, 'add', ['add'], { type: 'rect' }, { op: 5 }]) {
    await assert.rejects(applyDesignOp(file, { op: 'apply', ops: [{ op: 'add', type: 'rect' }, bad] }, services), { message: 'op 2: each op needs an op name' }, JSON.stringify(bad))
  }
  // hostile shapes in an op's own fields
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: [1, 2] }, services), /props must be an object/)
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 5, props: { x: 1 } }, services), /Name a layer/)
  await assert.rejects(applyDesignOp(file, { op: 'group', layers: { a: 1 } }, services), /needs layers/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { timing: [1, 2] } }, services), /timing must be/)
})

test('a group never moves inside itself', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A' } },
    { op: 'group', layers: ['A'], name: 'Inner' },
    { op: 'group', layers: ['Inner'], name: 'Outer' }
  )
  await assert.rejects(applyDesignOp(f, { op: 'move', layer: 'Outer', to: { parent: 'Inner' } }, services), { message: "A group can't go inside itself" })
  await assert.rejects(applyDesignOp(f, { op: 'move', layer: 'Inner', to: { parent: 'Inner' } }, services), { message: "A group can't go inside itself" })
})

test('add keeps valid animation timing, clamps coordinates and sizes, and cuts long names in summaries', async () => {
  const { file, services } = await fresh()
  const timing = { start: 1, end: 3, tracks: [{ prop: 'x', keys: [{ at: 1, value: 2 }] }], in: 'sparkle' }
  const t = await applyDesignOp(file, { op: 'add', type: 'rect', props: { name: 'T', timing } }, services)
  assert.deepEqual(byName(t.file!, 'T').timing, timing)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { timing: { tracks: [1] } } }, services), /track with an unknown property/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { timing: { start: 4, end: 2 } } }, services), { message: 'timing start must be at or before its end' })
  const far = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'Far', x: 1e9, y: -1e12, width: 1e9, height: 5, strokeWidth: 1e9 } },
    { op: 'add', type: 'text', props: { name: 'Big', text: 'Hi', size: 1e9 } }
  )
  const r = byName(far.file, 'Far')
  assert.deepEqual([r.x, r.y, r.width, r.height, r.strokeWidth], [1e7, -1e7, 1e5, 5, 1e5])
  const big = byName(far.file, 'Big')
  assert.equal(big.type === 'text' && big.runs[0].size, 1e5)
  const long = 'A very long layer name that keeps going and going'
  const s = await applyDesignOp(file, { op: 'add', type: 'rect', props: { name: long } }, services)
  assert.equal(s.summary, `added ${long.slice(0, 37)}...`)
  const a = await applyDesignOp(file, { op: 'artboard', action: 'add', name: long }, services)
  assert.equal(a.summary, `added artboard ${long.slice(0, 37)}...`)
})

test('JPEG, GIF and WebP headers are read for their size, and a truncated header is refused', async () => {
  const { file, services } = await fresh()
  const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64')
  const jpeg = (w: number, h: number) => {
    const b = new Uint8Array(32)
    b.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3])
    return b
  }
  const gif = (w: number, h: number) => {
    const b = new Uint8Array(16)
    b.set([...'GIF89a'].map(c => c.charCodeAt(0)))
    b.set([w & 255, w >> 8, h & 255, h >> 8], 6)
    return b
  }
  const webp = (w: number, h: number) => {
    const b = new Uint8Array(32)
    b.set([...'RIFF'].map(c => c.charCodeAt(0)))
    b.set([...'WEBPVP8X'].map(c => c.charCodeAt(0)), 8)
    b.set([(w - 1) & 255, ((w - 1) >> 8) & 255, (w - 1) >> 16, (h - 1) & 255, ((h - 1) >> 8) & 255, (h - 1) >> 16], 24)
    return b
  }
  for (const [label, bytes, ext, w, h] of [['jpeg', jpeg(640, 480), 'jpg', 640, 480], ['gif', gif(32, 16), 'gif', 32, 16], ['webp', webp(300, 200), 'webp', 300, 200]] as const) {
    const r = await applyDesignOp(file, { op: 'add', type: 'image', props: { data: b64(bytes) } }, services)
    const img = layers(r.file!)[0]
    assert.ok(img.type === 'image', label)
    assert.match(img.asset, new RegExp(`^assets/[0-9a-f]{64}\\.${ext}$`), label)
    assert.deepEqual([img.width, img.height], [w, h], label)
  }
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: b64(jpeg(9000, 9000)) } }, services), { message: "Images over 50 megapixels can't be placed." })
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: b64(webp(16384, 16384)) } }, services), /50 megapixels/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: b64(pngHeader(10, 10).slice(0, 20)) } }, services), /PNG, JPEG, GIF or WebP/)
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: b64(gif(10, 10).slice(0, 8)) } }, services), /PNG, JPEG, GIF or WebP/)
})

test('svg and duplicate refuse to take the svg layers past 16 MB, so a save always opens again whole (xB)', async () => {
  const { file, services } = await fresh()
  const FULL = 'This design already holds 16 MB of SVG layers.'
  // four svg layers of 3,800,000 characters (15,200,000) and a rect
  const markup = (i: number): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!--${'p'.repeat(3_800_000 - 100)}--><rect id="r${i}" width="1" height="1"/></svg>`
  const at = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 }
  file.design.artboards[0].layers.push(
    ...Array.from({ length: 4 }, (_, i): Layer => ({ ...at, id: `s${i}`, name: `S${i}`, type: 'svg', svg: markup(i) })),
    { ...at, id: 'box', name: 'Box', type: 'rect', fill: { type: 'color', color: '#ff0000' } }
  )
  // an SVG the import keeps as one svg layer (a nested viewport) of about 1,000,000 characters
  const pts: string[] = []
  for (let i = 0, len = 0; len < 1_000_000; i++) len += pts[pts.push(`L${i % 997} ${(i * 7) % 991}`) - 1].length + 1
  const nested = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><svg x="0" y="0" width="50" height="50" viewBox="0 0 1000 1000"><path d="M0 0 ${pts.join(' ')}" stroke="#000" fill="none"/></svg></svg>`
  const one = await run(file, services, { op: 'svg', svg: nested, name: 'Fits' })
  assert.ok(all(one.file).some(l => l.type === 'svg' && l.svg.length > 1_000_000))
  // the next would pass 16 MB, and so would a copy of any svg layer
  await assert.rejects(applyDesignOp(one.file, { op: 'svg', svg: nested, name: 'Over' }, services), { message: FULL })
  await assert.rejects(applyDesignOp(one.file, { op: 'duplicate', layer: 'S0' }, services), { message: FULL })
  await assert.rejects(applyDesignOp(one.file, { op: 'apply', ops: [{ op: 'duplicate', layer: 'Box' }, { op: 'duplicate', layer: 'Fits' }] }, services), { message: `op 2: ${FULL}` })
  // what holds no svg layer still goes in
  const plain = await run(one.file, services, { op: 'svg', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>', name: 'Plain' }, { op: 'duplicate', layer: 'Box' })
  // saved and opened again, every svg layer is there, and nothing is noted
  const back = await readDesignZip(await designZipBytes(plain.file))
  assert.equal(back.notes, undefined)
  assert.equal(all({ design: back.design, assets: {} }).filter(l => l.type === 'svg').length, 5)
})

test("no op leaves a design past a limit reading enforces, so every save opens again; what's already past one can still change (yA)", async () => {
  const UNOPENABLE = "That would leave a design that can't be opened: "
  const at = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 }
  const textLayer = (id: string, chars: number): Layer => ({
    ...at, id, name: id, type: 'text', mode: 'box', align: 'left', valign: 'top', runs: [{ text: 'b'.repeat(chars), font: { family: 'Arial', weight: 400, style: 'normal' }, size: 12 }]
  })
  const reopens = async (f: DesignFile): Promise<void> => assert.equal((await readDesignZip(await designZipBytes(f))).notes, undefined)
  const { file, services } = await fresh()
  // groups nested 64 deep (a rect grouped 63 times) are fine; 65 are refused, as one batch
  const nest = (n: number): AgentOp => ({ op: 'apply', ops: [{ op: 'add', type: 'rect', props: { name: 'L0' } }, ...Array.from({ length: n }, (_, i) => ({ op: 'group', layers: [`L${i}`], name: `L${i + 1}` }))] })
  await assert.rejects(applyDesignOp(file, nest(64), services), { message: `${UNOPENABLE}groups are nested more than 64 deep.` })
  await reopens((await run(file, services, nest(63))).file)
  // a text of 100,001 characters, and one of 1,001 runs
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'text', props: { text: 'a'.repeat(100_001), width: 500 } }, {}), { message: /^That would leave a design that can't be opened: layer \w+ holds more than 100,000 characters\.$/ })
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'text', props: { width: 500, runs: Array.from({ length: 1001 }, () => ({ text: 'a' })) } }, {}), { message: /^That would leave a design that can't be opened: layer \w+ has more than 1,000 runs\.$/ })
  await reopens((await run(file, {}, { op: 'add', type: 'text', props: { text: 'a'.repeat(100_000), width: 500 } }, { op: 'add', type: 'text', props: { width: 500, runs: Array.from({ length: 1000 }, () => ({ text: 'a' })) } })).file)
  // ten texts of 100,000 characters: one more character anywhere is past 1,000,000
  const full = await fresh()
  full.file.design.artboards[0].layers.push(...Array.from({ length: 10 }, (_, i) => textLayer(`t${i}`, 100_000)))
  await assert.rejects(applyDesignOp(full.file, { op: 'add', type: 'text', props: { text: 'b', width: 500 } }, {}), { message: `${UNOPENABLE}it holds more than 1,000,000 characters of text.` })
  await reopens(full.file)
  // 99 groups of 1,000 rects (99,099 layers): a copy of one passes 100,000; a copy of a rect doesn't
  const many = await fresh()
  const group = (g: number): Layer => ({ ...at, id: `g${g}`, name: `G${g}`, type: 'group', children: Array.from({ length: 1000 }, (_, i) => ({ ...at, id: `r${g}x${i}`, name: 'R', type: 'rect' }) as Layer) })
  many.file.design.artboards[0].layers.push(...Array.from({ length: 99 }, (_, g) => group(g)))
  await assert.rejects(applyDesignOp(many.file, { op: 'duplicate', layer: 'g0' }, {}), { message: `${UNOPENABLE}it has more than 100,000 layers.` })
  const one = await run(many.file, {}, { op: 'duplicate', layer: 'r0x0' })
  await reopens(one.file)
  // a design built past a limit some other way can still be changed, as long as the change doesn't take it further
  const past = await fresh()
  past.file.design.artboards[0].layers.push(...Array.from({ length: 11 }, (_, i) => textLayer(`t${i}`, 100_000)), { ...at, id: 'box', name: 'Box', type: 'rect' })
  await run(past.file, {}, { op: 'set', layer: 'box', props: { x: 5 } })
  const fixed = await run(past.file, {}, { op: 'delete', layer: 't0' })
  await reopens(fixed.file)
  await assert.rejects(applyDesignOp(past.file, { op: 'add', type: 'text', props: { text: 'b', width: 500 } }, {}), { message: `${UNOPENABLE}it holds more than 1,000,000 characters of text.` })
})

test('designOps works on a design payload and refuses others', async () => {
  const { file, services } = await fresh()
  const payload = { kind: 'design', file } as FilePayload
  const r = await designOps(payload, { op: 'add', type: 'rect' }, { path: 'x.gdesign', services })
  assert.ok(r.payload && r.payload.kind === 'design')
  assert.equal(r.payload.file.design.artboards[0].layers.length, 1)
  assert.equal(r.summary, 'added Rectangle 1')
  const read = await designOps(payload, { op: 'read' }, { path: 'x.gdesign' })
  assert.equal(read.payload, undefined)
  await assert.rejects(async () => designOps({ kind: 'text', text: '' }, { op: 'read' }, { path: 'x.txt' }), /not a design/)
})

// Ruling 23: the zip's own limits, values reading would repair, and batches checked as they go

// an op says what it would have made of the design; saving and reading say what the file is
const ENTRIES = 'That would give this design too many entries (more than 10,000).'
const UNCOMPRESSED = 'That would make this design too large to open (over 1 GB uncompressed).'
const READ_UNCOMPRESSED = 'This design is too large to open (over 1 GB uncompressed).'
const at23 = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1 }
const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64')

/** A PNG header of its own for each `seed` (its size differs), and `extra` bytes after it. */
function pngOf(seed: number, extra = 0): Uint8Array {
  const b = new Uint8Array(33 + extra)
  b.set(pngHeader(1 + (seed % 1000), 1 + Math.floor(seed / 1000)))
  return b
}

/** A fresh design holding `n` image layers, each pointing to an asset of its own. */
async function withImages(n: number) {
  const { file, services } = await fresh()
  for (let i = 0; i < n; i++) {
    const bytes = pngOf(i)
    const asset = assetName(bytes, 'png')
    file.assets[asset] = bytes
    file.design.artboards[0].layers.push({ ...at23, id: `i${i}`, name: 'I', type: 'image', asset })
  }
  return { file, services }
}

test('add image and svg refuse to take the zip past 10,000 entries, so a save always opens again (Ruling 23)', async () => {
  // 9,997 assets, design.json, the assets/ folder and a thumbnail come to 10,000 entries: one more image is refused
  const full = await withImages(9997)
  const extra = `data:image/png;base64,${b64(pngOf(20_000))}`
  await assert.rejects(applyDesignOp(full.file, { op: 'add', type: 'image', props: { data: extra } }, full.services), { message: ENTRIES })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><image width="5" height="5" href="${extra}"/></svg>`
  await assert.rejects(applyDesignOp(full.file, { op: 'svg', svg }, full.services), { message: ENTRIES })
  await assert.rejects(applyDesignOp(full.file, { op: 'apply', ops: [{ op: 'add', type: 'rect' }, { op: 'add', type: 'image', props: { data: extra } }] }, full.services), {
    message: ENTRIES
  })
  // an image the design already holds adds no entry, and nor does a copy or a rect
  const same = `data:image/png;base64,${b64(pngOf(0))}`
  await run(full.file, full.services, { op: 'add', type: 'image', props: { data: same } }, { op: 'duplicate', layer: 'i1' }, { op: 'add', type: 'rect' })
  // with one asset fewer the image goes in, and the design saves and opens again with every asset
  const room = await withImages(9996)
  const added = await run(room.file, room.services, { op: 'add', type: 'image', props: { data: extra } })
  const back = await readDesignZip(await designZipBytes(added.file))
  assert.equal(back.notes, undefined)
  assert.equal(Object.keys(back.assets).length, 9997)
})

test('a change that would take the zip past 1 GB uncompressed is refused at the op and at the save (Ruling 23)', async () => {
  const { file, services } = await fresh()
  // two assets 150 KB short of 1 GB between them (only their sizes: nothing that large is made)
  const half = (1024 * 1024 * 1024 - 150 * 1024) / 2
  for (const i of [0, 1]) {
    const asset = `assets/${String(i).repeat(64)}.png`
    file.assets[asset] = { byteLength: half, length: half } as unknown as Uint8Array
    file.design.artboards[0].layers.push({ ...at23, id: `big${i}`, name: `Big ${i}`, type: 'image', asset })
  }
  // a path of 100 KB fits; a copy of it, or an image of 200 KB, would pass 1 GB
  const d = 'M0 0' + ' L1 1'.repeat(20_000)
  const one = await run(file, services, { op: 'add', type: 'path', props: { name: 'Long', d } })
  await assert.rejects(applyDesignOp(one.file, { op: 'duplicate', layer: 'Long' }, services), { message: UNCOMPRESSED })
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'image', props: { data: b64(pngOf(1, 200 * 1024)) } }, services), { message: UNCOMPRESSED })
  // what makes nothing larger still goes in
  await run(one.file, services, { op: 'set', layer: 'Long', props: { x: 5 } }, { op: 'delete', layer: 'Big 0' })
  // and a save past 1 GB is refused before anything is written
  const over = structuredClone(one.file.design)
  over.artboards[0].layers.push({ ...byName(one.file, 'Long'), id: 'copy' })
  await assert.rejects(designZipBytes({ ...one.file, design: over }), { message: READ_UNCOMPRESSED })
})

test('no op or save keeps an svg layer over 5 MB, which reading would drop (Ruling 23)', async () => {
  const TOO_LARGE = 'This SVG is too large (over 5 MB).'
  const { file, services } = await fresh()
  // 2,700,000 two-byte characters: under 5 MB as characters, over it as UTF-8, which is what reading measures
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!--${'é'.repeat(2_700_000)}--><rect width="1" height="1"/></svg>`
  file.design.artboards[0].layers.push({ ...at23, id: 's', name: 'S', type: 'svg', svg })
  await assert.rejects(applyDesignOp(file, { op: 'duplicate', layer: 'S' }, services), { message: 'That would add an SVG layer that is too large (over 5 MB).' })
  await run(file, services, { op: 'set', layer: 'S', props: { x: 5 } })
  await assert.rejects(designZipBytes(file), { message: TOO_LARGE })
})

test('ops refuse names, labels, gradient stops, dashes and connector points that reading would cut (Ruling 23)', async () => {
  const NAME = 'Names can be at most 1,000 characters.'
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A' } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 200 } },
    { op: 'add', type: 'connector', props: { name: 'Link', from: 'A', to: 'B' } },
    { op: 'add', type: 'text', props: { name: 'T', text: 'Hi' } }
  )
  const long = 'n'.repeat(1001)
  const stops = (n: number) => Array.from({ length: n }, (_, i) => ({ offset: i / (n - 1), color: '#000000' }))
  const tiny = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="1" height="1"/></svg>'
  const refused: [AgentOp, string][] = [
    [{ op: 'add', type: 'rect', props: { name: long } }, NAME],
    [{ op: 'set', layer: 'A', props: { name: long } }, NAME],
    [{ op: 'group', layers: ['A'], name: long }, NAME],
    [{ op: 'artboard', action: 'rename', name: long }, NAME],
    [{ op: 'style', color: { name: long, color: '#000000' } }, NAME],
    [{ op: 'svg', svg: tiny, name: long }, NAME],
    [{ op: 'set', layer: 'T', props: { font: long } }, NAME],
    [{ op: 'set', layer: 'Link', props: { label: long } }, 'Labels can be at most 1,000 characters.'],
    [{ op: 'set', layer: 'A', props: { fill: { type: 'linear', stops: stops(257) } } }, 'Gradients can have at most 256 stops.'],
    [{ op: 'set', layer: 'A', props: { dash: Array(1001).fill(2) } }, 'A dash can have at most 1,000 lengths.'],
    [{ op: 'set', layer: 'Link', props: { points: Array(10_001).fill([1, 2]) } }, 'A connector can have at most 10,000 points.']
  ]
  for (const [op, message] of refused) await assert.rejects(applyDesignOp(f, op, services), { message }, JSON.stringify(op).slice(0, 80))
  // at each limit they go in, and they save and open again as they are, with nothing repaired
  const ok = await run(
    f,
    services,
    { op: 'set', layer: 'A', props: { name: 'n'.repeat(1000), fill: { type: 'linear', stops: stops(256) }, dash: Array(1000).fill(2) } },
    { op: 'set', layer: 'Link', props: { label: 'l'.repeat(1000), points: Array(10_000).fill([1, 2]) } }
  )
  const back = await readDesignZip(await designZipBytes(ok.file))
  assert.equal(back.notes, undefined)
  assert.deepEqual(back.design.artboards[0].layers, ok.file.design.artboards[0].layers)
  // what an op derives on its own is cut to fit (an SVG id of 1,001 characters names its layer with the first 1,000),
  // and an SVG dash that doubles past 1,000 lengths is refused
  const id = 'x'.repeat(1001)
  const imported = await run(f, services, { op: 'svg', svg: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect id="${id}" width="5" height="5"/><rect width="2" height="2"/></svg>` })
  assert.ok(all(imported.file).some(l => l.name === id.slice(0, 1000)))
  const dashes = Array(501).fill(1).join(' ')
  await assert.rejects(applyDesignOp(f, { op: 'svg', svg: `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0L9 9" stroke="#000" stroke-dasharray="${dashes}"/><rect width="1" height="1"/></svg>` }, services), {
    message: 'A dash can have at most 1,000 lengths.'
  })
  // numbers reading would clamp are clamped the same way by the ops
  const far = await run(f, services, { op: 'set', layer: 'A', props: { rotation: 1e9, scaleX: -1e9, radius: 1e9, blur: 1e9, dash: [1e9], shadow: { x: 1e9, y: -1e9, blur: 1e9 }, timing: { start: 1e9 } } })
  const a = byName(far.file, 'A')
  assert.deepEqual([a.rotation, a.scaleX, a.radius, a.blur, a.dash, a.shadow, a.timing], [1e7, -1e5, 1e5, 1e5, [1e5], { x: 1e7, y: -1e7, blur: 1e5, color: '#00000040' }, { start: 1e7 }])
  assert.deepEqual((await readDesignZip(await designZipBytes(far.file))).design.artboards[0].layers, far.file.design.artboards[0].layers)
})

test('apply checks the layer count after each op, so a batch that doubles its layers stops as soon as it passes 100,000 (Ruling 23)', async () => {
  const { file } = await fresh()
  // each round wraps everything in a new group and copies what that group holds: 2^(r+1) - 1 layers after round r,
  // so round 16's copy (op 33) is the first op past 100,000
  const ops: AgentOp[] = [{ op: 'add', type: 'rect', props: { name: 'R0' } }]
  for (let r = 1; r <= 17; r++) ops.push({ op: 'group', layers: [`R${r - 1}`], name: `R${r}` }, { op: 'duplicate', layer: `R${r}/R${r - 1}` })
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops }, {}), { message: "op 33: That would leave a design that can't be opened: it has more than 100,000 layers." })
  // a batch that stays within the limit isn't refused
  const fine = await applyDesignOp(file, { op: 'apply', ops: ops.slice(0, 31) }, {})
  assert.equal(all(fine.file!).length, 2 ** 16 - 1)
  // the same rounds on a text of 100,000 characters pass 1,000,000 in round 4 (op 9), long before the layer count
  // would (17 rounds of it would hold 13 billion characters)
  const text: AgentOp[] = [{ op: 'add', type: 'text', props: { name: 'R0', text: 'a'.repeat(100_000), width: 500 } }, ...ops.slice(1)]
  await assert.rejects(applyDesignOp(file, { op: 'apply', ops: text }, {}), { message: "op 9: That would leave a design that can't be opened: it holds more than 1,000,000 characters of text." })
})

// Ruling 24

test('no op or save keeps a layer box over 100,000 px per side, which reading would clamp (Ruling 24)', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 0, y: 0, width: 10, height: 10 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 150_000, y: 0, width: 10, height: 10 } }
  )
  // a group fitted around layers 150,000 px apart would be wider than reading keeps
  await assert.rejects(applyDesignOp(f, { op: 'group', layers: ['A', 'B'], name: 'Wide' }, services), { message: 'That would make a layer larger than 100,000 px per side.' })
  // and so would moving one of a group's layers that far
  const near = await run(f, services, { op: 'set', layer: 'B', props: { x: 50 } }, { op: 'group', layers: ['A', 'B'], name: 'Near' })
  await assert.rejects(applyDesignOp(near.file, { op: 'set', layer: 'B', props: { x: 150_000 } }, services), { message: 'That would make a layer larger than 100,000 px per side.' })
  // saving one built some other way is refused in a sentence of its own
  const wide = structuredClone(near.file.design)
  Object.assign(wide.artboards[0].layers[0], { width: 150_010 })
  await assert.rejects(designZipBytes({ design: wide, assets: {} }), { message: 'Layers can be at most 100,000 px per side.' })
  // a box an op measures for itself is held to the limit instead: a connector between them, a text at a huge size
  const joined = await run(f, services, { op: 'add', type: 'connector', props: { name: 'Far', from: 'A', to: 'B' } }, { op: 'add', type: 'text', props: { name: 'Huge', text: 'Hello', size: 1e5 } })
  assert.deepEqual([byName(joined.file, 'Far').width, byName(joined.file, 'Huge').width, byName(joined.file, 'Huge').height], [1e5, 1e5, 1e5])
  const back = await readDesignZip(await designZipBytes(joined.file))
  assert.deepEqual(back.design.artboards[0].layers, joined.file.design.artboards[0].layers)
})

// Task 8

test('artboards and layers that match nothing list the choices; a shared artboard name lists their ids', async () => {
  const { file, services } = await fresh()
  const ops: AgentOp[] = Array.from({ length: 23 }, (_, i) => ({ op: 'add', type: 'rect', props: { name: `R${i + 1}` } }))
  const { file: f } = await run(file, services, { op: 'apply', ops }, { op: 'artboard', action: 'add', name: 'Second' })
  const [first, second] = f.design.artboards
  await assert.rejects(applyDesignOp(f, { op: 'delete', layer: 'Nope' }, services), (e: Error) => {
    assert.match(e.message, /^No layer "Nope" on Instagram post\. Its layers: R1 \(\S+\), R2 \(\S+\), .*R20 \(\S+\) and 3 more\.$/)
    assert.doesNotMatch(e.message, /R21/)
    return true
  })
  await assert.rejects(applyDesignOp(f, { op: 'delete', layer: 'Nope', artboard: 'Second' }, services), { message: 'No layer "Nope" on Second. It has no layers yet.' })
  await assert.rejects(applyDesignOp(f, { op: 'read', artboard: 'Third' }, services), { message: `No artboard "Third". Artboards: Instagram post (${first.id}) and Second (${second.id}).` })
  // two artboards of one name (a file edited by hand): the name picks neither, an id still does
  const twin = structuredClone(f)
  twin.design.artboards[1].name = 'Instagram post'
  await assert.rejects(applyDesignOp(twin, { op: 'read', artboard: 'Instagram post' }, services), { message: `2 artboards are named "Instagram post": ${first.id}, ${second.id}` })
  assert.equal(((await applyDesignOp(twin, { op: 'read', artboard: second.id }, services)).result as { layers: string[] }).layers.length, 0)
})

test('info counts artboards and layers; export gives the artboard as SVG, sized by width, and changes nothing', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file,
    services,
    { op: 'add', type: 'rect', props: { name: 'A', width: 100, height: 50 } },
    { op: 'add', type: 'text', props: { name: 'T', text: 'Hi' } },
    { op: 'group', layers: ['A', 'T'], name: 'G' },
    { op: 'artboard', action: 'add', name: 'Wide', size: '1600x900' }
  )
  const info = await applyDesignOp(f, { op: 'info' }, services)
  assert.deepEqual([info.result, info.file], [{ artboards: 2, layers: 3 }, undefined])
  const out = await applyDesignOp(f, { op: 'export' }, services)
  assert.equal(out.file, undefined)
  const r = out.result as { svg: string; artboard: { name: string }; width: number; height: number; leftOut?: unknown }
  assert.equal(r.svg, designToSvg(f.design, f.design.artboards[0].id, { fonts: services.fonts, assets: {}, mode: 'export' }))
  assert.deepEqual([r.artboard.name, r.width, r.height, r.leftOut], ['Instagram post', 1080, 1080, undefined])
  assert.match(r.svg, /inkscape:label="G"/)
  const wide = (await applyDesignOp(f, { op: 'export', artboard: 'Wide', width: 400 }, services)).result as { svg: string; width: number; height: number }
  assert.match(wide.svg, /^<svg [^>]* width="400" height="225" viewBox="0 0 1600 900">/)
  assert.deepEqual([wide.width, wide.height], [400, 225])
  // the reply gives exactly the size the file says, rounded as it's written
  const odd = (await applyDesignOp(f, { op: 'export', artboard: 'Wide', width: '333.333' }, services)).result as { svg: string; width: number; height: number }
  assert.deepEqual([odd.width, odd.height], [333.33, 187.5])
  assert.match(odd.svg, /^<svg [^>]* width="333.33" height="187.5" viewBox="0 0 1600 900">/)
  assert.equal((odd.svg.match(/ width="333.33"/g) ?? []).length, 1, 'only the root takes the size')
  await assert.rejects(applyDesignOp(f, { op: 'export', format: 'jpg' }, services), { message: 'format must be svg, png or pdf' })
  // png: drawn as the editor draws it (text as outlines), at its pixel size over the artboard's view box
  const png = (await applyDesignOp(f, { op: 'export', format: 'png', scale: 2 }, services)).result as { svg: string; width: number; height: number }
  assert.deepEqual([png.width, png.height], [2160, 2160])
  assert.match(png.svg, /^<svg [^>]* width="2160" height="2160" viewBox="0 0 1080 1080">/)
  assert.doesNotMatch(png.svg, /<text[\s>]/)
  const sized = (await applyDesignOp(f, { op: 'export', format: 'png', artboard: 'Wide', width: '333.4' }, services)).result as { width: number; height: number }
  assert.deepEqual([sized.width, sized.height], [333, 188], 'whole pixels')
  await assert.rejects(applyDesignOp(f, { op: 'export', format: 'png', scale: 3 }, services), { message: 'scale must be 1 or 2' })
  await assert.rejects(applyDesignOp(f, { op: 'export', width: 0 }, services), { message: 'width must be 1 or more' })
  await assert.rejects(applyDesignOp(f, { op: 'export' }), /needs fonts/)
})

test('isReadOp: reads for every kind and svg with get; svg imports and edits are not', () => {
  for (const op of ['read', 'info', 'export', 'find', 'outline', 'get', 'sheets', 'charts', 'rules', 'merges', 'comments']) {
    assert.equal(isReadOp({ op }), true, op)
  }
  assert.equal(isReadOp({ op: 'svg', get: 'Logo' }), true)
  assert.equal(isReadOp({ op: 'svg', get: true }), true)
  assert.equal(isReadOp({ op: 'svg', get: '' }), true, 'an empty get gives the whole artboard')
  assert.equal(isReadOp({ op: 'svg', get: false }), false)
  assert.equal(isReadOp({ op: 'svg', svg: '<svg/>' }), false)
  for (const op of ['add', 'set', 'delete', 'apply', 'diagram', 'tidy', 'style', 'write', 'save']) assert.equal(isReadOp({ op }), false, op)
})

test('a connector box follows its ends after they move, resize or rotate (so svg --get is not cropped)', async () => {
  const { file, services } = await fresh()
  const setup = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 100, y: 100, width: 100, height: 60 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 400, y: 100, width: 100, height: 60 } },
    { op: 'add', type: 'connector', props: { name: 'Link', from: 'A', to: 'B', route: 'orthogonal' } })
  const link = (f: DesignFile) => byName(f, 'Link')
  const far = await run(setup.file, services, { op: 'set', layer: 'B', props: { x: 600, y: 700 } })
  // the same connector made fresh after the move
  const fresh2 = await run(far.file, services, { op: 'add', type: 'connector', props: { name: 'Fresh', from: 'A', to: 'B', route: 'orthogonal' } })
  assert.deepEqual(box(link(far.file)), box(byName(fresh2.file, 'Fresh')))
  assert.ok(link(far.file).height > 500, 'the box reaches the far end')
  // the exported svg of the connector alone is sized to the whole route, and its route isn't clipped
  const got = (await applyDesignOp(far.file, { op: 'svg', get: 'Link' }, services)).result as { svg: string }
  const w = Number(/width="([\d.]+)"/.exec(got.svg)![1])
  const h = Number(/height="([\d.]+)"/.exec(got.svg)![1])
  const pts = /points="([^"]+)"/.exec(got.svg)![1].split(' ').map(p => p.split(',').map(Number))
  const at = link(far.file)
  assert.ok(pts.every(([px, py]) => px - at.x >= -0.01 && py - at.y >= -0.01 && px - at.x <= w + 0.01 && py - at.y <= h + 0.01), `route ${JSON.stringify(pts)} fits ${w}x${h}`)
  // resize, rotate and reorder keep the same promise
  for (const op of [
    { op: 'set', layer: 'B', props: { width: 300, height: 200 } },
    { op: 'set', layer: 'A', props: { x: 0, y: 900, rotation: 30 } },
    { op: 'move', layer: 'A', to: 'front' }
  ] as AgentOp[]) {
    const r = await run(far.file, services, op)
    const again = await run(r.file, services, { op: 'add', type: 'connector', props: { name: 'Check', from: 'A', to: 'B', route: 'orthogonal' } })
    assert.deepEqual(box(link(r.file)), box(byName(again.file, 'Check')), JSON.stringify(op))
  }
})

test('a group holding a connector grows with it when an end moves, so its frame and svg --get keep the whole route', async () => {
  const { file, services } = await fresh()
  const setup = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 100, y: 100, width: 100, height: 60 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 400, y: 100, width: 100, height: 60 } },
    { op: 'add', type: 'rect', props: { name: 'Tag', x: 250, y: 300, width: 20, height: 20 } },
    { op: 'add', type: 'connector', props: { name: 'Link', from: 'A', to: 'B', route: 'orthogonal' } },
    { op: 'group', layers: ['Link', 'Tag'], name: 'G' })
  const far = await run(setup.file, services, { op: 'set', layer: 'B', props: { x: 600, y: 700 } })
  const g = byName(far.file, 'G')
  const l = byName(far.file, 'Link')
  assert.ok(l.height > 500, 'the connector reaches the far end')
  assert.ok(g.x <= l.x + 0.01 && g.y <= l.y + 0.01 && g.x + g.width >= l.x + l.width - 0.01 && g.y + g.height >= l.y + l.height - 0.01,
    `group ${JSON.stringify(box(g))} holds connector ${JSON.stringify(box(l))}`)
})

// ---------- components ----------

type Mat = [number, number, number, number, number, number]
const mul = (a: Mat, b: Mat): Mat => [
  a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]
]
/** An SVG transform attribute (translate, scale, rotate) as a matrix. */
function matrixOf(attr: string | undefined): Mat {
  let m: Mat = [1, 0, 0, 1, 0, 0]
  for (const [, fn, args] of (attr ?? '').matchAll(/(\w+)\(([^)]*)\)/g)) {
    const n = args.trim().split(/[\s,]+/).map(Number)
    let t: Mat
    if (fn === 'translate') t = [1, 0, 0, 1, n[0], n[1] ?? 0]
    else if (fn === 'scale') t = [n[0], 0, 0, n[1] ?? n[0], 0, 0]
    else if (fn === 'rotate') {
      const a = (n[0] * Math.PI) / 180
      const r: Mat = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]
      t = mul(mul([1, 0, 0, 1, n[1] ?? 0, n[2] ?? 0], r), [1, 0, 0, 1, -(n[1] ?? 0), -(n[2] ?? 0)])
    } else throw new Error(`transform ${fn} isn't read by this test`)
    m = mul(m, t)
  }
  return m
}
/**
 * What an artboard draws, as a raster would see it: every rect's four corners after all the transforms around it,
 * with its fill and stroke. Ids and wrapper groups are left out; the geometry is not.
 */
function drawn(f: DesignFile, services: { fonts: FontSource }): string {
  const svg = designToSvg(f.design, f.design.artboards[0].id, { fonts: services.fonts, assets: {}, mode: 'export' })
  const stack: Mat[] = [[1, 0, 0, 1, 0, 0]]
  const out: string[] = []
  for (const [, close, tag, attrs, self] of svg.matchAll(/<(\/?)(\w+)([^>]*?)(\/?)>/g)) {
    const attr = (k: string) => new RegExp(`\\s${k}="([^"]*)"`).exec(attrs)?.[1]
    if (tag === 'g') {
      if (close) stack.pop()
      else stack.push(mul(stack.at(-1)!, matrixOf(attr('transform'))))
      continue
    }
    if (tag !== 'rect' || !self) continue
    const m = mul(stack.at(-1)!, matrixOf(attr('transform')))
    const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(attr(k) ?? 0))
    const pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(
      ([px, py]) => `${(m[0] * px + m[2] * py + m[4]).toFixed(2)},${(m[1] * px + m[3] * py + m[5]).toFixed(2)}`
    )
    out.push(`${pts.join(' ')} fill=${attr('fill')} stroke=${attr('stroke')}`)
  }
  assert.ok(out.length >= 3, 'the drawing has its rects')
  return out.join('\n')
}

async function twoRects() {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'Back', x: 100, y: 100, width: 200, height: 120, fill: '#ff0000' } },
    { op: 'add', type: 'rect', props: { name: 'Front', x: 150, y: 140, width: 60, height: 40, fill: '#0000ff', stroke: '#00ff00' } }
  )
  return { file: r.file, services }
}

test('component create turns layers into a component and leaves an instance that draws the same', async () => {
  const { file, services } = await twoRects()
  const before = drawn(file, services)
  const r = await run(file, services, { op: 'component', action: 'create', layers: ['Back', 'Front'], name: 'Card' })
  assert.equal(r.file.design.components.length, 1)
  const comp = r.file.design.components[0]
  assert.equal(comp.name, 'Card')
  assert.equal(r.result.component, comp.id)
  assert.equal(comp.root.type, 'group')
  assert.equal(comp.root.children.length, 2)
  assert.equal(layers(r.file).length, 1)
  const inst = layers(r.file)[0]
  assert.equal(inst.type, 'instance')
  assert.equal(inst.id, r.result.id)
  assert.equal((inst as any).component, comp.id)
  assert.equal(drawn(r.file, services), before)
  assert.match(r.summary, /component/)
})

test('component create refuses a connector that would be cut off', async () => {
  const { file, services } = await twoRects()
  const c = await run(file, services, { op: 'add', type: 'rect', props: { name: 'Other', x: 400, y: 400, width: 50, height: 50 } },
    { op: 'add', type: 'connector', props: { from: 'Back', to: 'Other' } })
  await assert.rejects(applyDesignOp(c.file, { op: 'component', action: 'create', layers: ['Back', 'Front'] }, services), /connector/i)
})

test('component detach gives a group of copies with the overrides applied and new ids', async () => {
  const { file, services } = await twoRects()
  const made = await run(file, services, { op: 'component', action: 'create', layers: ['Back', 'Front'], name: 'Card' })
  const comp = made.file.design.components[0]
  const inner = (comp.root as any).children as Layer[]
  const front = inner.find(l => l.name === 'Front')!
  const set = await run(made.file, services, { op: 'set', layer: made.result.id, part: front.id, props: { fill: '#00ff00' } })
  const d = await run(set.file, services, { op: 'component', action: 'detach', layer: made.result.id })
  const g = layers(d.file)[0] as any
  assert.equal(g.type, 'group')
  assert.equal(g.id, d.result.id)
  assert.equal(g.children.length, 2)
  assert.deepEqual(g.children.map((c: Layer) => c.type), ['rect', 'rect'])
  const ids = new Set([...inner.map(l => l.id), comp.root.id])
  for (const c of [g, ...g.children]) assert.ok(!ids.has(c.id), 'new id')
  assert.deepEqual(g.children.find((c: Layer) => c.name === 'Front').fill, { type: 'color', color: '#00ff00' })
  assert.equal(drawn(d.file, services), drawn(set.file, services))
  // the component itself is untouched
  assert.deepEqual((comp.root as any).children.find((c: Layer) => c.name === 'Front').fill, { type: 'color', color: '#0000ff' })
})

test('component create keeps where things are drawn when the layers sit in a group', async () => {
  const { file, services } = await twoRects()
  const g = await run(file, services, { op: 'group', layers: ['Back', 'Front'], name: 'Pair' }, { op: 'move', layer: 'Pair', to: 'front' })
  const moved = await run(g.file, services, { op: 'set', layer: 'Front', props: { x: 400, y: 300, rotation: 20 } })
  const made = await run(moved.file, services, { op: 'component', action: 'create', layers: ['Front'] })
  assert.equal(drawn(made.file, services), drawn(moved.file, services))
})

test('detach draws an instance that was resized and rotated exactly as the instance drew it', async () => {
  const { file, services } = await twoRects()
  const made = await run(file, services, { op: 'component', action: 'create', layers: ['Back', 'Front'], name: 'Card' })
  const comp = made.file.design.components[0]
  const front = (comp.root as any).children.find((l: Layer) => l.name === 'Front')
  const set = await run(
    made.file, services,
    { op: 'set', layer: made.result.id, props: { x: 300, y: 200, width: 500, height: 90, rotation: 35 } },
    { op: 'set', layer: made.result.id, part: front.id, props: { fill: '#00ff00' } }
  )
  const inst = layers(set.file)[0] as any
  assert.equal(inst.rotation, 35)
  assert.equal(inst.width, 500)
  const detached = await run(set.file, services, { op: 'component', action: 'detach', layer: made.result.id })
  assert.equal(drawn(detached.file, services), drawn(set.file, services))
  // the same, with the instance's opacity and a turned, non-uniformly scaled component root
  const root: any = comp.root
  root.rotation = 10
  root.scaleX = 1.5
  const odd = await run(set.file, services, { op: 'set', layer: made.result.id, props: { opacity: 0.5 } })
  odd.file.design.components[0].root = root
  const oddDetached = await run(odd.file, services, { op: 'component', action: 'detach', layer: made.result.id })
  assert.equal(drawn(oddDetached.file, services), drawn(odd.file, services))
})

test('style rename follows every place a style is used, and remove sees them too', async () => {
  const { file, services } = await twoRects()
  const made = await run(
    file, services,
    { op: 'style', color: 'Brand=#112233' },
    { op: 'style', text: { name: 'Body', run: { font: 'Liberation Sans', size: 20, color: 'style:Brand' } } },
    { op: 'component', action: 'create', layers: ['Back', 'Front'], name: 'Card' }
  )
  const comp = made.file.design.components[0]
  const front = (comp.root as any).children.find((l: Layer) => l.name === 'Front')
  const more = await run(
    made.file, services,
    { op: 'set', layer: 'Card', part: front.id, props: { fill: 'style:Brand', stroke: 'style:Brand' } },
    { op: 'add', type: 'text', props: { name: 'Words', text: 'Hi', color: 'style:Brand' } }
  )
  // a component root's own fill, and the artboard background
  ;(comp.root as any).fill = { type: 'style', ref: 'Brand' }
  more.file.design.components[0] = comp
  more.file.design.artboards[0].background = { type: 'style', ref: 'Brand' }
  await assert.rejects(applyDesignOp(more.file, { op: 'style', remove: 'Brand' }, services), /Brand/)
  const r = await run(more.file, services, { op: 'style', rename: { from: 'Brand', to: 'Primary' } })
  const json = JSON.stringify(r.file.design)
  assert.ok(!json.includes('"ref":"Brand"'), 'no paint still names Brand')
  assert.equal((json.match(/"ref":"Primary"/g) ?? []).length, 6)
  assert.deepEqual(r.file.design.artboards[0].background, { type: 'style', ref: 'Primary' })
  const inst = layers(r.file).find(l => l.type === 'instance') as any
  assert.deepEqual(inst.overrides[front.id].fill, { type: 'style', ref: 'Primary' })
  assert.deepEqual(r.file.design.styles.text[0].run.color, { type: 'style', ref: 'Primary' })
})

test('style remove refuses while an artboard background uses the style', async () => {
  const { file, services } = await fresh()
  const r = await run(file, services, { op: 'style', color: 'Sky=#aabbcc' })
  r.file.design.artboards[0].background = { type: 'style', ref: 'Sky' }
  await assert.rejects(applyDesignOp(r.file, { op: 'style', remove: 'Sky' }, services), /use the style "Sky"/)
})

test('component rename and delete; delete refuses while instances use it', async () => {
  const { file, services } = await twoRects()
  const made = await run(file, services, { op: 'component', action: 'create', layers: ['Back', 'Front'], name: 'Card' })
  await assert.rejects(
    applyDesignOp(made.file, { op: 'component', action: 'delete', component: 'Card' }, services),
    (e: Error) => e.message.includes(made.result.id) && /instance/i.test(e.message)
  )
  const renamed = await run(made.file, services, { op: 'component', action: 'rename', component: 'Card', name: 'Tile' })
  assert.equal(renamed.file.design.components[0].name, 'Tile')
  const gone = await run(renamed.file, services, { op: 'delete', layer: made.result.id }, { op: 'component', action: 'delete', component: 'Tile' })
  assert.equal(gone.file.design.components.length, 0)
})

test('style rename moves the layers that use it, and refuses a name already taken', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'style', color: 'Brand=#112233' },
    { op: 'style', color: 'Other=#445566' },
    { op: 'add', type: 'rect', props: { name: 'Box', fill: 'style:Brand' } }
  )
  await assert.rejects(applyDesignOp(r.file, { op: 'style', rename: { from: 'Brand', to: 'Other' } }, services), /already a style/)
  const n = await run(r.file, services, { op: 'style', rename: { from: 'Brand', to: 'Primary' } })
  assert.deepEqual(n.file.design.styles.colors.map(c => c.name), ['Primary', 'Other'])
  assert.deepEqual((byName(n.file, 'Box') as any).fill, { type: 'style', ref: 'Primary' })
})

test('component ops are described as changed components', () => {
  assert.equal(describeOps(['component'], 'design'), 'Changed components')
})

// ---------- corner radius per corner (R16) ----------

test('radius takes a number, four numbers or "a b c d": four equal ones store radius, others radii', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(file, services, { op: 'add', type: 'rect', props: { name: 'R', width: 100, height: 50 } })
  const set = async (from: DesignFile, radius: unknown) => (await run(from, services, { op: 'set', layer: 'R', props: { radius } })).file
  const four = byName(await set(f, [8, 8, 8, 8]), 'R')
  assert.equal(four.radius, 8)
  assert.ok(!('radii' in four))
  const top = await set(f, [8, 8, 0, 0])
  assert.deepEqual(byName(top, 'R').radii, [8, 8, 0, 0])
  assert.ok(!('radius' in byName(top, 'R')))
  const typed = byName(await set(f, '8 8 0 0'), 'R')
  assert.deepEqual(typed.radii, [8, 8, 0, 0])
  assert.ok(!('radius' in typed))
  const back = byName(await set(top, 4), 'R')
  assert.equal(back.radius, 4)
  assert.ok(!('radii' in back))
  const message = 'radius must be a number or four numbers: top left, top right, bottom right, bottom left'
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'R', props: { radius: [1, 2, 3] } }, services), { message })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'R', props: { radius: '1 2 x 4' } }, services), { message })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'R', props: { radius: { tl: 1 } } }, services), { message })
  // held to what reading keeps, as every size is, and never below 0 (as a single radius)
  assert.deepEqual(byName(await set(f, [0, 1e9, 0, 0]), 'R').radii, [0, 100000, 0, 0])
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'R', props: { radius: [-1, 0, 0, 0] } }, services), { message: 'radius must be 0 or more' })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'R', props: { radius: -1 } }, services), { message: 'radius must be 0 or more' })
})

test('a new weight or italic lets go of the packed face, so the new face is drawn and packed', async () => {
  const { file, services } = await fresh()
  const run1 = { text: 'Hi', size: 24, font: { family: 'Arial', weight: 400, style: 'normal' as const, postscript: 'ArialMT', asset: 'assets/regular.ttf' } }
  file.design.artboards[0].layers = [{ ...plainRect('T', 0, 0, 100, 40), type: 'text', mode: 'box', align: 'left', valign: 'top', runs: [run1] } as Layer]
  const bold = (await run(file, services, { op: 'set', layer: 'T', props: { weight: 700 } })).file
  assert.deepEqual((layers(bold)[0] as any).runs[0].font, { family: 'Arial', weight: 700, style: 'normal' })
  const italic = (await run(file, services, { op: 'set', layer: 'T', props: { italic: true } })).file
  assert.deepEqual((layers(italic)[0] as any).runs[0].font, { family: 'Arial', weight: 400, style: 'italic' })
  // the same weight again keeps the face it has
  const same = (await run(file, services, { op: 'set', layer: 'T', props: { weight: 400, italic: false } })).file
  assert.deepEqual((layers(same)[0] as any).runs[0].font, run1.font)
})

// ---------- flip (R23) ----------

const plainRect = (id: string, x: number, y: number, w: number, h: number, more: Partial<Layer> = {}): Layer =>
  ({ id, name: id, type: 'rect', visible: true, locked: false, opacity: 1, blend: 'normal', x, y, width: w, height: h, rotation: 0, scaleX: 1, scaleY: 1, ...more }) as Layer

async function withLayers(...ls: Layer[]) {
  const { file, services } = await fresh()
  file.design.artboards[0].layers = ls
  return { file, services }
}

test('flip mirrors several layers about the middle of their bounds, and flipping again gives the design back', async () => {
  const { file, services } = await withLayers(plainRect('A', 0, 0, 100, 50), plainRect('B', 200, 0, 100, 50))
  const once = await run(file, services, { op: 'flip', layers: ['A', 'B'], axis: 'x' })
  const [a, b] = layers(once.file)
  assert.deepEqual([a.x, b.x], [200, 0])
  assert.deepEqual([a.scaleX, b.scaleX], [-1, -1])
  assert.deepEqual([a.scaleY, a.y, a.rotation], [1, 0, 0])
  assert.deepEqual(once.result, { ids: ['A', 'B'] })
  assert.equal(once.summary, 'flipped 2 layers')
  const twice = await run(once.file, services, { op: 'flip', layers: ['A', 'B'], axis: 'x' })
  assert.deepEqual(twice.file.design, file.design)
  const down = await run(file, services, { op: 'flip', layers: 'A', axis: 'y' })
  assert.deepEqual([layers(down.file)[0].scaleY, layers(down.file)[0].scaleX, layers(down.file)[0].y], [-1, 1, 0])
  assert.equal(down.summary, 'flipped A')
  await assert.rejects(applyDesignOp(file, { op: 'flip', layers: ['A'], axis: 'z' }, services), { message: 'axis must be x or y' })
})

test('flipping twice gives back fractional coordinates exactly', async () => {
  const start = [plainRect('A', 944.5, 10.25, 100.3, 50), plainRect('B', 543.45, 20.1, 60.7, 30.05), plainRect('C', 323.45, 33.33, 12.34, 56.78, { rotation: 17.5 })]
  const { file, services } = await withLayers(...structuredClone(start))
  for (const axis of ['x', 'y'] as const) {
    const once = await run(file, services, { op: 'flip', layers: ['A', 'B', 'C'], axis })
    const twice = await run(once.file, services, { op: 'flip', layers: ['A', 'B', 'C'], axis })
    assert.deepEqual(layers(twice.file), start, `axis ${axis}`)
  }
})

test('several layers flip inside their drawn selection frame, which stays where it was (Ruling 15b)', async () => {
  const { file, services } = await withLayers(plainRect('Bar', 100, 100, 200, 20, { rotation: 30 }), plainRect('Sq', 400, 90, 60, 60))
  const frame = (f: DesignFile) => {
    const pts = all(f).flatMap(l => corners(placeAll([l])[0]))
    const xs = pts.map(p => p[0])
    const ys = pts.map(p => p[1])
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
  }
  for (const axis of ['x', 'y'] as const) {
    const { file: f } = await run(file, services, { op: 'flip', layers: ['Bar', 'Sq'], axis })
    frame(f).forEach((v, i) => assert.ok(Math.abs(v - frame(file)[i]) < 1e-6, `axis ${axis}: frame ${frame(f)} was ${frame(file)}`))
  }
})

test('layers in different groups flip together on the artboard, and back', async () => {
  const g = { ...plainRect('G', 200, 0, 100, 50), type: 'group', children: [plainRect('B', 200, 0, 100, 50)] } as Layer
  const { file, services } = await withLayers(plainRect('A', 0, 0, 100, 50), g)
  const once = await run(file, services, { op: 'flip', layers: ['A', 'B'], axis: 'x' })
  const [a, grp] = layers(once.file) as [Layer, Layer & { type: 'group' }]
  assert.deepEqual([a.x, grp.children[0].x, grp.x, a.scaleX, grp.children[0].scaleX, grp.scaleX], [200, 0, 0, -1, -1, 1])
  const twice = await run(once.file, services, { op: 'flip', layers: ['A', 'B'], axis: 'x' })
  assert.deepEqual(twice.file.design, file.design)
})

test('a new weight takes a face the design already packs, even with no font installed', async () => {
  const { file, services } = await fresh()
  const reg = new Uint8Array([1, 2, 3, 4])
  const bold = new Uint8Array([5, 6, 7, 8])
  const regName = assetName(reg, 'ttf')
  const boldName = assetName(bold, 'ttf')
  file.assets = { [regName]: reg, [boldName]: bold }
  const text = (id: string, weight: number, postscript: string, asset: string): Layer =>
    ({ ...plainRect(id, 0, id === 'T' ? 0 : 100, 200, 40), type: 'text', mode: 'box', align: 'left', valign: 'top', runs: [{ text: id, size: 24, font: { family: 'Arial', weight, style: 'normal', postscript, asset } }] }) as Layer
  file.design.artboards[0].layers = [text('T', 400, 'Arial-Regular', regName), text('U', 700, 'Arial-BoldMT', boldName)]
  const r = await run(file, { ...services, fontBytes: async () => null } as any, { op: 'set', layer: 'T', props: { weight: 700 } })
  const t = layers(r.file)[0] as Layer & { type: 'text' }
  assert.deepEqual(t.runs[0].font, { family: 'Arial', weight: 700, style: 'normal', postscript: 'Arial-BoldMT', asset: boldName })
  assert.equal(t.missingFont, undefined)
})

test('a rotated layer flips in place: rotation and scale negate and its drawn corners mirror across its center', async () => {
  const { file, services } = await withLayers(plainRect('R', 100, 100, 120, 40, { rotation: 30 }))
  const { file: f } = await run(file, services, { op: 'flip', layers: ['R'], axis: 'x' })
  const r = layers(f)[0]
  assert.deepEqual([r.rotation, r.scaleX, r.scaleY], [-30, -1, 1])
  assert.deepEqual(box(r), { x: 100, y: 100, width: 120, height: 40 })
  const before = corners(placeAll(file.design.artboards[0].layers)[0])
  const after = corners(placeAll(f.design.artboards[0].layers)[0])
  const cx = 160
  for (const [x, y] of after) {
    assert.ok(before.some(([bx, by]) => Math.abs(2 * cx - bx - x) < 0.01 && Math.abs(by - y) < 0.01), `${x},${y} mirrors an old corner`)
  }
  const back = await run(f, services, { op: 'flip', layers: ['R'], axis: 'x' })
  assert.deepEqual(back.file.design, file.design)
})

test('a layer in a rotated group flips along the group\'s axes, keeping its box', async () => {
  const group = { ...plainRect('G', 0, 0, 200, 200, { rotation: 45 }), type: 'group', children: [plainRect('R', 50, 50, 100, 50)] } as Layer
  const { file, services } = await withLayers(group)
  const { file: f } = await run(file, services, { op: 'flip', layers: ['R'], axis: 'x' })
  const g = layers(f)[0] as Layer & { type: 'group' }
  assert.deepEqual(box(g.children[0]), { x: 50, y: 50, width: 100, height: 50 })
  assert.equal(g.children[0].scaleX, -1)
  assert.deepEqual([g.rotation, g.scaleX, box(g)], [45, 1, { x: 0, y: 0, width: 200, height: 200 }])
  // a group flipped alone keeps its place: its own scale mirrors what it holds, and its children don't change
  const whole = await run(file, services, { op: 'flip', layers: ['G'], axis: 'y' })
  const wg = layers(whole.file)[0] as Layer & { type: 'group' }
  assert.deepEqual([wg.rotation, wg.scaleY, box(wg)], [-45, -1, { x: 0, y: 0, width: 200, height: 200 }])
  assert.deepEqual(wg.children, (group as Layer & { type: 'group' }).children)
  // flipped with a layer beside it, the group moves to its mirrored place and its children move with it
  const { file: two } = await withLayers(structuredClone(group), plainRect('S', 300, 0, 100, 100))
  const both = await run(two, services, { op: 'flip', layers: ['G', 'S'], axis: 'x' })
  const [mg, ms] = layers(both.file) as [Layer & { type: 'group' }, Layer]
  // about the middle of the drawn frame (Ruling 15b): the turned group reaches from 100 - 100 * sqrt 2 to S's right edge
  const mid = (100 - 100 * Math.SQRT2 + 400) / 2
  const r6 = (v: number) => Math.round(v * 1e6) / 1e6
  assert.deepEqual([mg.x, mg.children[0].x, ms.x], [r6(2 * mid - 200), r6(2 * mid - 150), r6(2 * mid - 400)])
})

test('flip leaves connectors to follow their ends, refuses only connectors and pins a diagram node', async () => {
  const { file, services } = await withLayers(plainRect('A', 0, 0, 100, 50), plainRect('B', 200, 0, 100, 50))
  file.design.artboards[0].diagrams = [
    { name: 'D', direction: 'right', spacing: 40, nodeComponent: '', nodes: [{ id: 'a', layer: 'A' }, { id: 'b', layer: 'B' }], links: [], containers: [] }
  ]
  const { file: f, result } = await run(file, services, { op: 'add', type: 'connector', props: { name: 'Link', from: 'A', to: 'B' } })
  const link = result.ids[0]
  const r = await run(f, services, { op: 'flip', layers: ['A', link], axis: 'x' })
  assert.deepEqual(r.result, { ids: ['A'], note: "Connectors follow the layers they join, so they weren't flipped." })
  const c = all(r.file).find(l => l.id === link)!
  assert.deepEqual([c.scaleX, c.rotation], [1, 0])
  assert.equal(r.file.design.artboards[0].diagrams![0].nodes[0].pinned, true)
  assert.ok(!r.file.design.artboards[0].diagrams![0].nodes[1].pinned)
  await assert.rejects(applyDesignOp(f, { op: 'flip', layers: [link], axis: 'x' }, services), {
    message: 'Pick a layer to flip. Connectors follow the layers they join.'
  })
  assert.equal(describeOps(['flip'], 'design'), 'Flipped layers')
})

test('an inside or outside border is refused on an open path, and allowed on a closed one', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'add', type: 'path', props: { name: 'Open', d: 'M0 0L100 0L100 100', stroke: '#000000', strokeWidth: 4 } },
    { op: 'add', type: 'path', props: { name: 'Shut', d: 'M0 0L100 0L100 100Z', stroke: '#000000', strokeWidth: 4 } }
  )
  const refused = { message: 'Only closed shapes can have an inside or outside border.' }
  for (const strokeAlign of ['inside', 'outside']) {
    await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Open', props: { strokeAlign } }, services), refused)
    assert.equal(byName((await run(f, services, { op: 'set', layer: 'Shut', props: { strokeAlign } })).file, 'Shut').strokeAlign, strokeAlign)
  }
  // center is always fine, and data given in the same call decides
  await run(f, services, { op: 'set', layer: 'Open', props: { strokeAlign: 'center' } })
  assert.equal(byName((await run(f, services, { op: 'set', layer: 'Open', props: { strokeAlign: 'inside', d: 'M0 0L50 0L50 50Z' } })).file, 'Open').strokeAlign, 'inside')
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Shut', props: { strokeAlign: 'inside', d: 'M0 0L50 0' } }, services), refused)
  // shape none keeps the data, so an open path is still open
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Open', props: { strokeAlign: 'inside', shape: 'none' } }, services), refused)
  // a closed path with a border that is then opened loses the border, so the saved file needs no repair on reading
  const inside = await run(f, services, { op: 'set', layer: 'Shut', props: { strokeAlign: 'inside' } })
  const opened = await run(inside.file, services, { op: 'set', layer: 'Shut', props: { d: 'M0 0L100 0L100 100' } })
  assert.equal((byName(opened.file, 'Shut') as { d: string }).d, 'M0 0L100 0L100 100')
  assert.equal(byName(opened.file, 'Shut').strokeAlign, undefined)
  // a set that leaves a closed path closed keeps it
  const moved = await run(inside.file, services, { op: 'set', layer: 'Shut', props: { x: 5 } })
  assert.equal(byName(moved.file, 'Shut').strokeAlign, 'inside')
})

test('border alignment on shapes, caps and joins on any stroke, and a gradient given as JSON text', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'Box', stroke: '#000000', strokeWidth: 4 } },
    { op: 'add', type: 'text', props: { name: 'T', text: 'Hi' } },
    { op: 'add', type: 'line', props: { name: 'L' } }
  )
  const set = await run(f, services, { op: 'set', layer: 'Box', props: { strokeAlign: 'inside', join: 'bevel' } })
  assert.deepEqual([byName(set.file, 'Box').strokeAlign, byName(set.file, 'Box').join], ['inside', 'bevel'])
  // the default is left out
  const back = await run(set.file, services, { op: 'set', layer: 'Box', props: { strokeAlign: 'center', join: 'miter' } })
  assert.deepEqual([byName(back.file, 'Box').strokeAlign, byName(back.file, 'Box').join], [undefined, undefined])
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'T', props: { strokeAlign: 'inside' } }, services), (e: Error) =>
    /^Unknown property "strokeAlign" for a text layer\. It takes: /.test(e.message) && e.message.includes('cap') && e.message.includes('join') && !e.message.includes('strokeAlign,'))
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Box', props: { strokeAlign: 'middle' } }, services), { message: 'strokeAlign must be center, inside or outside' })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'L', props: { cap: 'pointy' } }, services), { message: 'cap must be butt, round or square' })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'L', props: { join: 'sharp' } }, services), { message: 'join must be miter, round or bevel' })
  const capped = await run(f, services, { op: 'set', layer: 'L', props: { cap: 'round' } }, { op: 'set', layer: 'T', props: { join: 'round' } })
  assert.equal(byName(capped.file, 'L').cap, 'round')
  assert.equal(byName(capped.file, 'T').join, 'round')
  const radial = await run(f, services, { op: 'set', layer: 'Box', props: { fill: '{"type":"radial","stops":[{"offset":0,"color":"#fff"},{"offset":1,"color":"#000"}]}' } })
  assert.deepEqual(byName(radial.file, 'Box').fill, { type: 'radial', stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Box', props: { fill: '{"type":"radial"' } }, services), { message: "fill: that JSON doesn't parse." })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Box', props: { stroke: '{nope' } }, services), { message: "stroke: that JSON doesn't parse." })
})

// ---------- Task 12c: several shadows, inner shadows and spread; copy and paste style ----------

test('set shadows keeps a list, one plain drop shadow as shadow, none removes both, and nine are refused (R17)', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(file, services, { op: 'add', type: 'rect', props: { name: 'Card', width: 100, height: 100 } })
  const two = await run(f, services, {
    op: 'set', layer: 'Card',
    props: { shadows: [{ x: 0, y: 4, blur: 8, color: '#00000040' }, { inner: true, x: 0, y: 2, blur: 4, spread: 1, color: '#ffffff80' }] }
  })
  const card = byName(two.file, 'Card')
  assert.deepEqual(card.shadows, [{ x: 0, y: 4, blur: 8, color: '#00000040' }, { x: 0, y: 2, blur: 4, spread: 1, color: '#ffffff80', inner: true }])
  assert.equal(card.shadow, undefined)
  const one = byName((await run(two.file, services, { op: 'set', layer: 'Card', props: { shadows: [{ x: 1, y: 1, blur: 2, color: '#000000' }] } })).file, 'Card')
  assert.deepEqual(one.shadow, { x: 1, y: 1, blur: 2, color: '#000000' })
  assert.equal(one.shadows, undefined)
  const none = byName((await run(two.file, services, { op: 'set', layer: 'Card', props: { shadows: 'none' } })).file, 'Card')
  assert.deepEqual([none.shadow, none.shadows], [undefined, undefined])
  // set { shadow } is a list of one: an inner one goes in shadows
  const inner = byName((await run(f, services, { op: 'set', layer: 'Card', props: { shadow: { inner: true, x: 0, y: 2, blur: 4 } } })).file, 'Card')
  assert.deepEqual([inner.shadow, inner.shadows], [undefined, [{ x: 0, y: 2, blur: 4, color: '#00000040', inner: true }]])
  // a spread of 0 and inner false are left out, so the shadow is a plain one again
  const plain = byName((await run(f, services, { op: 'set', layer: 'Card', props: { shadows: [{ y: 2, spread: 0, inner: false }] } })).file, 'Card')
  assert.deepEqual([plain.shadow, plain.shadows], [{ x: 0, y: 2, blur: 0, color: '#00000040' }, undefined])
  const nine = Array.from({ length: 9 }, () => ({ x: 0, y: 1, blur: 2, color: '#000000' }))
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Card', props: { shadows: nine } }, services), { message: 'A layer can have at most 8 shadows.' })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Card', props: { shadows: [{ spread: 'wide' }] } }, services), { message: 'shadow 1 spread must be a number' })
  await assert.rejects(applyDesignOp(f, { op: 'set', layer: 'Card', props: { shadows: { x: 1 } } }, services), /shadows must be a list/)
})

test('pasteStyle leaves an inside or outside border off an open path and gives it to a closed one', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'Src', stroke: '#000000', strokeWidth: 4, strokeAlign: 'inside' } },
    { op: 'add', type: 'path', props: { name: 'Open', d: 'M0 0L100 0L100 100', stroke: '#ff0000', strokeWidth: 2 } },
    { op: 'add', type: 'path', props: { name: 'Shut', d: 'M0 0L100 0L100 100Z', stroke: '#ff0000', strokeWidth: 2 } }
  )
  const r = await run(f, services, { op: 'pasteStyle', from: 'Src', layers: ['Open', 'Shut'] })
  assert.equal(byName(r.file, 'Open').strokeAlign, undefined)
  assert.equal(byName(r.file, 'Open').strokeWidth, 4, 'the rest of the style still goes')
  assert.equal(byName(r.file, 'Shut').strokeAlign, 'inside')
})

test('pasteStyle gives each layer the look it can take, from a layer or from properties (R24)', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'style', color: 'Brand=#1a73e8' },
    { op: 'add', type: 'rect', props: { name: 'Red', fill: '#ff0000', radius: 8, shadow: { x: 0, y: 4, blur: 8, color: '#00000040' } } },
    { op: 'add', type: 'ellipse', props: { name: 'Round', fill: '#00ff00', stroke: '#000000', strokeWidth: 3 } },
    { op: 'add', type: 'text', props: { name: 'Words', text: 'Hi', color: '#00ff00' } },
    { op: 'add', type: 'text', props: { name: 'Bold', text: 'Big', size: 32, weight: 700 } },
    { op: 'add', type: 'text', props: { name: 'Plain', text: 'Small', size: 12 } },
    { op: 'add', type: 'rect', props: { name: 'Branded', fill: 'style:Brand' } }
  )
  const red = { type: 'color', color: '#ff0000' }
  const onto = await run(f, services, { op: 'pasteStyle', from: 'Red', layers: ['Round'] })
  assert.equal(onto.summary, 'pasted a style onto Round')
  assert.deepEqual(onto.result.ids, [byName(f, 'Round').id])
  const round = byName(onto.file, 'Round')
  assert.deepEqual(round.fill, red)
  assert.deepEqual(round.shadow, { x: 0, y: 4, blur: 8, color: '#00000040' })
  assert.equal(round.stroke, null, "Red has no stroke, so Round's goes")
  assert.equal(round.radius, undefined)
  const words = byName((await run(f, services, { op: 'pasteStyle', from: 'Red', layers: 'Words' })).file, 'Words')
  assert.deepEqual(words.fill, red)
  assert.ok(words.type === 'text' && words.runs.every(r => r.color === undefined))
  const plain = byName((await run(f, services, { op: 'pasteStyle', from: 'Bold', layers: ['Plain'] })).file, 'Plain')
  assert.ok(plain.type === 'text')
  assert.deepEqual([plain.runs[0].font.weight, plain.runs[0].size], [700, 32])
  assert.equal(plain.runs[0].text, 'Small', 'the text stays its own')
  // a style reference, as it is or as its color
  assert.equal(styleProps(f.design, byName(f, 'Branded'), { resolve: true }).fill, '#1a73e8')
  assert.equal(styleProps(f.design, byName(f, 'Branded'), { resolve: false }).fill, 'style:Brand')
  assert.deepEqual(styleProps(f.design, byName(f, 'Red'), { resolve: false }).shadows, [{ x: 0, y: 4, blur: 8, color: '#00000040' }])
  // properties given as they are
  const given = await run(f, services, { op: 'pasteStyle', layers: ['Round', 'Words'], style: { fill: '#0000ff', opacity: 0.5 } })
  assert.equal(given.summary, 'pasted a style onto 2 layers')
  assert.deepEqual([byName(given.file, 'Round').fill, byName(given.file, 'Round').opacity], [{ type: 'color', color: '#0000ff' }, 0.5])
  await assert.rejects(applyDesignOp(f, { op: 'pasteStyle', layers: ['Round'], style: { fill: 'style:Missing' } }, services), { message: 'No color style "Missing". Color styles: Brand' })
  const either = 'Give either from (a layer) or style (its properties).'
  await assert.rejects(applyDesignOp(f, { op: 'pasteStyle', layers: ['Round'], from: 'Red', style: { fill: '#000000' } }, services), { message: either })
  await assert.rejects(applyDesignOp(f, { op: 'pasteStyle', layers: ['Round'] }, services), { message: either })
  await assert.rejects(applyDesignOp(f, { op: 'pasteStyle', layers: [], from: 'Red' }, services), { message: 'Pick layers to paste the style onto.' })
  await assert.rejects(applyDesignOp(f, { op: 'pasteStyle', layers: ['Round'], style: { text: 'Nope' } }, services), /A style doesn't take "text"/)
  assert.equal(describeOps(['pasteStyle'], 'design'), 'Pasted a style')
})

test('the style clipboard keeps style references for the same design and colors for another', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(file, services, { op: 'style', color: 'Brand=#1a73e8' }, { op: 'add', type: 'rect', props: { name: 'B', fill: 'style:Brand' } })
  clearStyle()
  assert.equal(styleToPaste(f.design), null)
  copyStyle(f.design, byName(f, 'B'))
  assert.equal(styleToPaste(f.design)?.fill, 'style:Brand')
  const other = newDesign('instagram')
  assert.notEqual(other.id, f.design.id)
  assert.equal(styleToPaste(other)?.fill, '#1a73e8')
  // pasting it into the other design works there, where Brand doesn't exist
  const { file: o } = await run({ design: other, assets: {} }, services, { op: 'add', type: 'ellipse', props: { name: 'E' } })
  const pasted = await run(o, services, { op: 'pasteStyle', layers: ['E'], style: styleToPaste(o.design)! })
  assert.deepEqual(byName(pasted.file, 'E').fill, { type: 'color', color: '#1a73e8' })
  clearStyle()
})

test('a pasted style keeps a color style only where the design has it, whatever its id (Ruling 18)', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'style', color: 'Brand=#1a73e8' },
    { op: 'add', type: 'rect', props: { name: 'B', fill: 'style:Brand', stroke: '#000000' } },
    { op: 'add', type: 'ellipse', props: { name: 'E' } }
  )
  clearStyle()
  copyStyle(f.design, byName(f, 'B'))
  // the target has the style: the reference stays
  assert.equal(styleToPaste(f.design)?.fill, 'style:Brand')
  assert.equal(styleToPaste(f.design)?.stroke, '#000000')
  // renamed between copy and paste, in the same design: its color, and the paste goes through
  const renamed = (await run(f, services, { op: 'style', rename: { from: 'Brand', to: 'Blue' } })).file
  const style = styleToPaste(renamed.design)!
  assert.equal(style.fill, '#1a73e8')
  const pasted = await run(renamed, services, { op: 'pasteStyle', layers: ['E'], style })
  assert.deepEqual(byName(pasted.file, 'E').fill, { type: 'color', color: '#1a73e8' })
  // a copy of the file with the same id, without the style: its color
  const twin = structuredClone(f.design)
  twin.styles.colors = []
  assert.equal(twin.id, f.design.id)
  assert.equal(styleToPaste(twin)?.fill, '#1a73e8')
  // the source already pointed at a style its design lacks: no color to give, so the fill isn't pasted
  const dangling = structuredClone(f.design)
  const b = dangling.artboards[0].layers.find(l => l.name === 'B')!
  b.fill = { type: 'style', ref: 'Gone' }
  copyStyle(dangling, b)
  const held = styleToPaste(dangling)!
  assert.equal('fill' in held, false)
  assert.equal(held.stroke, '#000000')
  clearStyle()
})

test('pasted text always takes letter spacing, and a paste no layer can take is refused', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'add', type: 'text', props: { name: 'Spaced', text: 'Wide', letterSpacing: 4 } },
    { op: 'add', type: 'text', props: { name: 'Plain', text: 'Tight' } },
    { op: 'add', type: 'group', props: { name: 'G' } },
    { op: 'add', type: 'rect', props: { name: 'R' } }
  )
  assert.equal(styleProps(f.design, byName(f, 'Plain'), { resolve: false }).letterSpacing, 0)
  const back = byName((await run(f, services, { op: 'pasteStyle', from: 'Plain', layers: ['Spaced'] })).file, 'Spaced')
  assert.ok(back.type === 'text' && back.runs.every(r => r.letterSpacing === 0))
  // a group takes no fill, so only the rect is written
  const some = await run(f, services, { op: 'pasteStyle', layers: ['G', 'R'], style: { fill: '#ff0000' } })
  assert.deepEqual(some.result.ids, [byName(f, 'R').id])
  assert.equal(some.summary, 'pasted a style onto R')
  await assert.rejects(applyDesignOp(f, { op: 'pasteStyle', layers: ['G'], style: { fill: '#ff0000' } }, services), { message: 'None of these layers take that style.' })
})

// ---------- Task 12d: arrowheads on lines and paths, polygon and star (R21, R22) ----------

const verticesOf = (l: Layer): [number, number][] => ((l as any).d as string).match(/[ML][-\d.]+ [-\d.]+/g)!.map(s => s.slice(1).split(' ').map(Number) as [number, number])

test('arrow takes start, end, both or none on a line and a path, and a connector has no start', async () => {
  const { file, services } = await withLayers(
    { ...plainRect('Ln', 0, 0, 100, 0), type: 'line', stroke: { type: 'color', color: '#000000' } } as Layer,
    { ...plainRect('Pa', 0, 0, 10, 10), type: 'path', d: 'M0 0L10 10' } as Layer,
    plainRect('Box', 0, 0, 10, 10),
    { ...plainRect('Co', 0, 0, 0, 0), type: 'connector', from: { layer: 'Box' }, to: { layer: 'Box' }, route: 'straight', arrow: 'end' } as Layer
  )
  const set1 = await run(file, services, { op: 'set', layer: 'Ln', props: { arrow: 'start' } })
  const set = await run(set1.file, services, { op: 'set', layer: 'Pa', props: { arrow: 'start' } })
  assert.deepEqual([byName(set.file, 'Ln'), byName(set.file, 'Pa')].map(l => (l as any).arrow), ['start', 'start'])
  // none is the default, so it's left out
  const none = await run(set.file, services, { op: 'set', layer: 'Ln', props: { arrow: 'none' } })
  assert.equal('arrow' in byName(none.file, 'Ln'), false)
  const both = await run(file, services, { op: 'set', layer: 'Co', props: { arrow: 'both' } })
  assert.equal((byName(both.file, 'Co') as any).arrow, 'both')
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 'Co', props: { arrow: 'start' } }, services), { message: 'arrow must be end, both or none' })
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 'Ln', props: { arrow: 'up' } }, services), { message: 'arrow must be start, end, both or none' })
  await assert.rejects(applyDesignOp(file, { op: 'set', layer: 'Box', props: { arrow: 'end' } }, services), { message: /Unknown property "arrow" for a rect layer/ })
})

test('add polygon makes a named path with a shape and its data', async () => {
  const { file, services } = await fresh()
  const a = await run(file, services, { op: 'add', type: 'polygon' })
  const p = byName(a.file, 'Polygon 1') as any
  assert.equal(p.type, 'path')
  assert.deepEqual(p.shape, { kind: 'polygon', count: 3 })
  assert.equal(p.d, 'M50 0L100 100L0 100Z')
  assert.deepEqual([p.width, p.height], [100, 100])
  assert.deepEqual(p.fill, { type: 'color', color: '#d9d9d9' })
  const b = await run(a.file, services, { op: 'add', type: 'polygon' })
  assert.ok(all(b.file).some(l => l.name === 'Polygon 2'), all(b.file).map(l => l.name).join(', '))
  assert.equal(a.summary, 'added Polygon 1')
})

test('add star makes 10 vertices with the first at the top middle, and takes its box and shape from props', async () => {
  const { file, services } = await fresh()
  const a = await run(file, services, { op: 'add', type: 'star', props: { width: 200, height: 200 } })
  const s = byName(a.file, 'Star 1') as any
  assert.equal(s.shape.kind, 'star')
  assert.equal(s.shape.count, 5)
  assert.equal(s.shape.ratio, 0.382)
  const v = verticesOf(s)
  assert.equal(v.length, 10)
  assert.deepEqual(v[0], [100, 0])
  assert.deepEqual([s.width, s.height], [200, 200])
  const seven = await run(file, services, { op: 'add', type: 'star', props: { shape: { count: 7, ratio: 0.5 } } })
  assert.deepEqual((byName(seven.file, 'Star 1') as any).shape, { kind: 'star', count: 7, ratio: 0.5 })
  assert.equal(verticesOf(byName(seven.file, 'Star 1')).length, 14)
  // a polygon or star takes its data from its shape
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'star', props: { d: 'M0 0L1 1' } }, services), { message: 'A star is made from shape, not d' })
})

test('set shape keeps the kind, remakes the data, and a resize scales it and keeps the shape', async () => {
  const { file, services } = await fresh()
  const a = await run(file, services, { op: 'add', type: 'star' })
  const six = await run(a.file, services, { op: 'set', layer: 'Star 1', props: { shape: { count: 6 } } })
  const s6 = byName(six.file, 'Star 1') as any
  assert.equal(s6.shape.kind, 'star')
  assert.equal(s6.shape.count, 6)
  assert.equal(s6.shape.ratio, 0.382)
  assert.equal(verticesOf(s6).length, 12)
  const wide = await run(six.file, services, { op: 'set', layer: 'Star 1', props: { width: 400 } })
  const w = byName(wide.file, 'Star 1') as any
  assert.deepEqual(w.shape, s6.shape)
  assert.deepEqual([w.width, w.height], [400, 100])
  const xs = verticesOf(w).map(p => p[0])
  assert.equal(Math.max(...xs), 400)
  assert.equal(Math.min(...xs), 0)
  // a size and a shape together make the data at the new size
  const both = await run(a.file, services, { op: 'set', layer: 'Star 1', props: { width: 200, height: 50, shape: { ratio: 0.2 } } })
  const bs = byName(both.file, 'Star 1') as any
  assert.equal(bs.d, (await import('../src/shared/design/shapes')).shapePath(bs.shape, 200, 50))
})

test('set d drops the shape, and set shape on a plain path needs a kind', async () => {
  const { file, services } = await fresh()
  const a = await run(file, services, { op: 'add', type: 'polygon' })
  const edited = await run(a.file, services, { op: 'set', layer: 'Polygon 1', props: { d: 'M0 0L10 0L5 10Z' } })
  const p = byName(edited.file, 'Polygon 1') as any
  assert.equal('shape' in p, false)
  assert.equal(p.d, 'M0 0L10 0L5 10Z')
  await assert.rejects(applyDesignOp(edited.file, { op: 'set', layer: 'Polygon 1', props: { shape: { count: 4 } } }, services), { message: 'shape needs a kind: polygon or star' })
  const remade = await run(edited.file, services, { op: 'set', layer: 'Polygon 1', props: { shape: { kind: 'polygon', count: 4 } } })
  assert.equal(verticesOf(byName(remade.file, 'Polygon 1')).length, 4)
  await assert.rejects(applyDesignOp(a.file, { op: 'set', layer: 'Polygon 1', props: { d: 'M0 0L1 1', shape: { count: 4 } } }, services), { message: 'Give d or shape, not both' })
  const gone = await run(a.file, services, { op: 'set', layer: 'Polygon 1', props: { shape: 'none' } })
  assert.equal('shape' in byName(gone.file, 'Polygon 1'), false)
  assert.equal((byName(gone.file, 'Polygon 1') as any).d, 'M50 0L100 100L0 100Z')
})

test('a shape count and ratio are checked', async () => {
  const { file, services } = await fresh()
  const a = await run(file, services, { op: 'add', type: 'polygon' })
  const bad = (shape: unknown, message: string) => assert.rejects(applyDesignOp(a.file, { op: 'set', layer: 'Polygon 1', props: { shape } }, services), { message })
  await bad({ count: 2 }, 'shape count must be a whole number from 3 to 100')
  await bad({ count: 101 }, 'shape count must be a whole number from 3 to 100')
  await bad({ count: 4.5 }, 'shape count must be a whole number from 3 to 100')
  await bad({ ratio: 0 }, 'shape ratio must be from 0.01 to 1')
  await bad({ ratio: 1.5 }, 'shape ratio must be from 0.01 to 1')
  await bad({ kind: 'hexagon' }, 'shape kind must be polygon or star')
  await bad('big', 'shape must be an object like { "count": 6 }')
  const ok = await run(a.file, services, { op: 'set', layer: 'Polygon 1', props: { shape: { count: '8' } } })
  assert.equal((byName(ok.file, 'Polygon 1') as any).shape.count, 8)
})

test('pasting a line\'s style gives another line its arrow, and a rect none', async () => {
  const { file, services } = await withLayers(
    { ...plainRect('Src', 0, 0, 100, 0), type: 'line', stroke: { type: 'color', color: '#000000' }, arrow: 'end' } as Layer,
    { ...plainRect('Dst', 0, 20, 100, 0), type: 'line', stroke: { type: 'color', color: '#ff0000' } } as Layer,
    plainRect('Box', 0, 40, 10, 10)
  )
  assert.equal(styleProps(file.design, layers(file)[0], { resolve: false }).arrow, 'end')
  const out = await run(file, services, { op: 'pasteStyle', from: 'Src', layers: ['Dst', 'Box'] })
  assert.equal((byName(out.file, 'Dst') as any).arrow, 'end')
  assert.equal('arrow' in byName(out.file, 'Box'), false)
  // a start arrow doesn't reach a connector, which has none
  const co = { ...plainRect('Co', 0, 0, 0, 0), type: 'connector', from: { layer: 'Box' }, to: { layer: 'Box' }, route: 'straight', arrow: 'end' } as Layer
  const f2 = { ...file, design: structuredClone(file.design) }
  f2.design.artboards[0].layers.push(co)
  const start = await run(f2, services, { op: 'set', layer: 'Src', props: { arrow: 'start' } })
  const pasted = await run(start.file, services, { op: 'pasteStyle', from: 'Src', layers: ['Co', 'Dst'] })
  assert.equal((byName(pasted.file, 'Co') as any).arrow, 'end')
  assert.equal((byName(pasted.file, 'Dst') as any).arrow, 'start')
})

test('pasting an arrow goes only where it can be drawn: not onto a closed path, and a connector takes end, both or none', async () => {
  const stroke = { type: 'color', color: '#000000' }
  const { file, services } = await withLayers(
    { ...plainRect('End', 0, 0, 100, 0), type: 'line', stroke, arrow: 'end' } as Layer,
    { ...plainRect('Plain', 0, 20, 100, 0), type: 'line', stroke } as Layer,
    { ...plainRect('Dst', 0, 40, 100, 0), type: 'line', stroke } as Layer,
    { ...plainRect('Old', 0, 60, 10, 10), type: 'path', d: 'M0 0L10 0L5 10Z', arrow: 'both' } as Layer,
    plainRect('Box', 0, 80, 10, 10),
    { ...plainRect('Co', 0, 0, 0, 0), type: 'connector', from: { layer: 'Box' }, to: { layer: 'Box' }, route: 'straight', arrow: 'end' } as Layer
  )
  const a = await run(file, services, { op: 'add', type: 'polygon' })
  // an end arrow doesn't reach a polygon, which has no ends (the rest of the style does)
  const mixed = await run(a.file, services, { op: 'pasteStyle', from: 'End', layers: ['Polygon 1', 'Dst'] })
  assert.equal('arrow' in byName(mixed.file, 'Polygon 1'), false)
  assert.equal((byName(mixed.file, 'Dst') as any).arrow, 'end')
  // none does reach a closed path, so an old arrow can be cleared
  const cleared = await run(file, services, { op: 'pasteStyle', from: 'Plain', layers: ['Old'] })
  assert.equal('arrow' in byName(cleared.file, 'Old'), false)
  // a plain line's none takes a connector's default arrowhead off
  const bare = await run(file, services, { op: 'pasteStyle', from: 'Plain', layers: ['Co'] })
  assert.equal((byName(bare.file, 'Co') as any).arrow, 'none')
  // a connector's end arrow gives a line one
  const fromCo = await run(file, services, { op: 'pasteStyle', from: 'Co', layers: ['Dst'] })
  assert.equal((byName(fromCo.file, 'Dst') as any).arrow, 'end')
})

test('set underline, strike and caps reach every run, and false removes the key (R27)', async () => {
  const { file, services } = await fresh()
  const added = await run(file, services, { op: 'add', type: 'text', props: { name: 'T', runs: [{ text: 'a', size: 20 }, { text: 'b', size: 20 }] } })
  const set = await run(added.file, services, { op: 'set', layer: 'T', props: { underline: true, strike: true, caps: true } })
  const runsOf1 = (f: DesignFile): any[] => (byName(f, 'T') as any).runs
  assert.deepEqual(runsOf1(set.file).map(r => [r.underline, r.strike, r.caps]), [[true, true, true], [true, true, true]])
  const off = await run(set.file, services, { op: 'set', layer: 'T', props: { underline: false, caps: false } })
  assert.ok(runsOf1(off.file).every(r => !('underline' in r) && !('caps' in r) && r.strike === true))
  await assert.rejects(
    applyDesignOp(file, { op: 'add', type: 'text', props: { runs: [{ text: 'x', caps: 'yes' }] } }, services),
    /run 1 caps must be true or false/
  )
})

test('a pasted style carries underline, strike and caps from the first run (R24, R27)', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'text', props: { name: 'A', text: 'a', underline: true, caps: true } },
    { op: 'add', type: 'text', props: { name: 'B', text: 'b' } },
    { op: 'pasteStyle', layers: ['B'], from: 'A' }
  )
  const b = byName(r.file, 'B') as any
  assert.equal(b.runs[0].underline, true)
  assert.equal(b.runs[0].caps, true)
  assert.equal(b.runs[0].strike, undefined)
})

test('pasting the style of a plain text takes the underline, strike and caps off (R27)', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'text', props: { name: 'Plain', text: 'a' } },
    { op: 'add', type: 'text', props: { name: 'Marked', text: 'b', underline: true, strike: true, caps: true } },
    { op: 'pasteStyle', layers: ['Marked'], from: 'Plain' }
  )
  const run0 = (byName(r.file, 'Marked') as any).runs[0]
  assert.ok(!('underline' in run0) && !('strike' in run0) && !('caps' in run0), JSON.stringify(run0))
})

test('guide add, move and remove are one step each and leave no guides behind (R25)', async () => {
  const { file, services } = await fresh()
  const add = await applyDesignOp(file, { op: 'guide', action: 'add', axis: 'x', at: 100 }, services)
  assert.deepEqual(add.result, { index: 0 })
  assert.equal(add.summary, 'changed guides')
  assert.deepEqual(add.file!.design.artboards[0].guides, [{ axis: 'x', at: 100 }])
  const move = await applyDesignOp(add.file!, { op: 'guide', action: 'move', index: 0, at: 120.456 }, services)
  assert.equal(move.summary, 'changed guides')
  assert.deepEqual(move.file!.design.artboards[0].guides, [{ axis: 'x', at: 120.46 }], 'rounded to 0.01')
  const remove = await applyDesignOp(move.file!, { op: 'guide', action: 'remove', index: 0 }, services)
  assert.equal(remove.summary, 'changed guides')
  assert.ok(!('guides' in remove.file!.design.artboards[0]), 'no list left behind')
  assert.equal(describeOps(['guide'], 'design'), 'Changed guides')
  assert.equal(describeOps(['grid'], 'design'), 'Changed the layout grid')
})

test('guide clamps like a coordinate, refuses a bad axis or index, and clear takes them all', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(
    file, services,
    { op: 'guide', action: 'add', axis: 'y', at: 1e9 },
    { op: 'guide', action: 'add', axis: 'x', at: '-40' }
  )
  assert.deepEqual(f.design.artboards[0].guides, [{ axis: 'y', at: 1e7 }, { axis: 'x', at: -40 }])
  await assert.rejects(applyDesignOp(f, { op: 'guide', action: 'add', axis: 'z', at: 1 }, services), /axis must be x or y/)
  await assert.rejects(applyDesignOp(f, { op: 'guide', action: 'move', index: 2, at: 1 }, services), { message: 'No guide 2. This artboard has 2 guides, numbered from 0.' })
  await assert.rejects(applyDesignOp(f, { op: 'guide', action: 'spin' }, services), /action must be add, move, remove or clear/)
  const cleared = await applyDesignOp(f, { op: 'guide', action: 'clear' }, services)
  assert.ok(!('guides' in cleared.file!.design.artboards[0]))
  // clearing none changes nothing
  assert.equal((await applyDesignOp(cleared.file!, { op: 'guide', action: 'clear' }, services)).file, undefined)
})

test('a 1,001st guide is refused in reading\'s words', async () => {
  const { file, services } = await fresh()
  file.design.artboards[0].guides = Array.from({ length: 1000 }, (_, i) => ({ axis: 'x' as const, at: i }))
  await assert.rejects(applyDesignOp(file, { op: 'guide', action: 'add', axis: 'y', at: 5 }, services), { message: 'An artboard can have at most 1,000 guides.' })
  // what it already holds isn't held against it
  const moved = await applyDesignOp(file, { op: 'guide', action: 'move', index: 0, at: 5 }, services)
  assert.equal(moved.file!.design.artboards[0].guides![0].at, 5)
})

test('grid stores columns, rows and a square size, and none takes it away', async () => {
  const { file, services } = await fresh()
  const cols = await applyDesignOp(file, { op: 'grid', columns: { count: 12, gutter: 20, margin: 40 } }, services)
  assert.deepEqual(cols.file!.design.artboards[0].grid, { columns: { count: 12, gutter: 20, margin: 40 } })
  assert.equal(cols.summary, 'changed the layout grid')
  // merged over what's there; text "count,gutter,margin" works too, and gutter and margin default to 0
  const more = await run(cols.file!, services, { op: 'grid', rows: '3', size: 8, color: '#00FF0033' })
  assert.deepEqual(more.file.design.artboards[0].grid, { columns: { count: 12, gutter: 20, margin: 40 }, rows: { count: 3, gutter: 0, margin: 0 }, size: 8, color: '#00ff0033' })
  const none = await applyDesignOp(more.file, { op: 'grid', none: true }, services)
  assert.ok(!('grid' in none.file!.design.artboards[0]))
  await assert.rejects(applyDesignOp(file, { op: 'grid', size: 0 }, services), /size must be 1 or more/)
  await assert.rejects(applyDesignOp(file, { op: 'grid', size: 1001 }, services), /size must be 1000 or less/)
  await assert.rejects(applyDesignOp(file, { op: 'grid', columns: { count: 1001 } }, services), { message: 'A layout grid can have at most 1,000 columns or rows.' })
  await assert.rejects(applyDesignOp(file, { op: 'grid', columns: { count: 0 } }, services), /columns count must be a whole number from 1 to 1,000/)
  await assert.rejects(applyDesignOp(file, { op: 'grid', rows: { count: 2, gutter: -1 } }, services), /rows gutter must be 0 or more/)
  await assert.rejects(applyDesignOp(file, { op: 'grid', color: 'red' }, services), /color must be a hex color/)
  await assert.rejects(applyDesignOp(file, { op: 'grid' }, services), /"grid" needs size, columns, rows, color or none/)
  // a color alone has nothing to tint
  await assert.rejects(applyDesignOp(file, { op: 'grid', color: '#ff0000' }, services), /A layout grid needs a size, columns or rows/)
})

test('read names guides and the layout grid on the artboard line', async () => {
  const { file, services } = await fresh()
  const text = async (f: DesignFile) => ((await applyDesignOp(f, { op: 'read', format: 'text' }, services)).result as { content: string }).content.split('\n')[1]
  assert.match(await text(file), /1080x1080$/)
  const { file: f } = await run(file, services, { op: 'guide', action: 'add', axis: 'x', at: 10 }, { op: 'grid', columns: { count: 12, gutter: 20, margin: 40 } })
  assert.match(await text(f), /1080x1080, 1 guide, grid 12 columns$/)
  const { file: g } = await run(f, services, { op: 'guide', action: 'add', axis: 'y', at: 10 }, { op: 'grid', none: true }, { op: 'grid', size: 8 })
  assert.match(await text(g), /1080x1080, 2 guides, 8 px grid$/)
  const { file: h } = await run(g, services, { op: 'grid', rows: { count: 1 }, columns: { count: 2 } })
  assert.match(await text(h), /, 8 px grid, grid 2 columns and 1 row$/)
  // --json lists the guides with their numbers' order, and the grid
  const json = (await applyDesignOp(h, { op: 'read' }, services)).result as { artboards: { guides?: unknown; grid?: unknown }[] }
  assert.deepEqual(json.artboards[0].guides, [{ axis: 'x', at: 10 }, { axis: 'y', at: 10 }])
  assert.deepEqual(json.artboards[0].grid, h.design.artboards[0].grid)
})

test('a guide moved to where it is and a grid set to what it is record no step, and none mixed with parts is refused', async () => {
  const { file, services } = await fresh()
  const { file: f } = await run(file, services, { op: 'guide', action: 'add', axis: 'x', at: 100.37 }, { op: 'grid', columns: '12,20,40', size: 8 })
  const same = await applyDesignOp(f, { op: 'guide', action: 'move', index: 0, at: 100.37 }, services)
  assert.equal(same.file, undefined)
  assert.deepEqual(same.result, { index: 0 })
  const grid = await applyDesignOp(f, { op: 'grid', size: 8, columns: { count: 12, gutter: 20, margin: 40 } }, services)
  assert.equal(grid.file, undefined)
  assert.equal(grid.summary, 'no changes')
  await assert.rejects(applyDesignOp(f, { op: 'grid', none: true, size: 8 }, services), { message: 'Use none on its own to turn the grid off.' })
  const none = await applyDesignOp(f, { op: 'grid', none: true }, services)
  assert.deepEqual(none.result, {})
  // none again: nothing to take away
  assert.equal((await applyDesignOp(none.file!, { op: 'grid', none: true }, services)).file, undefined)
})

test('toPath keeps the geometry, identity and style of shapes in place', async () => {
  const { file, services } = await fresh()
  const { file: shapes } = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'Box', x: 10, y: 10, width: 100, height: 50, radius: [10, 0, 0, 0],
      rotation: 30, scaleX: -1, fill: '#147852', shadow: { x: 1, y: 2, blur: 5 }, timing: { start: 2 } } },
    { op: 'add', type: 'ellipse', props: { name: 'Oval', x: 125, y: 150, width: 61.25, height: 83 } },
    { op: 'add', type: 'star', props: { name: 'Star', x: 245, y: 180, width: 74, height: 53 } },
    { op: 'add', type: 'polygon', props: { name: 'Polygon', x: 400, y: 250, width: 80, height: 90 } },
    { op: 'add', type: 'connector', props: { name: 'Link', from: 'Box', to: 'Star' } })
  const names = ['Box', 'Oval', 'Star', 'Polygon']
  const converted = await run(shapes, services, { op: 'toPath', layers: names })
  assert.deepEqual(converted.result, { ids: names.map(name => byName(shapes, name).id) })
  assert.equal(converted.summary, 'made Box, Oval, Star and Polygon into paths')
  assert.equal(describeOps(['toPath'], 'design'), 'Converted to paths')
  assert.deepEqual(byName(converted.file, 'Link'), byName(shapes, 'Link'))

  for (const name of names) {
    const before = byName(shapes, name)
    const after = byName(converted.file, name)
    assert.equal(after.type, 'path')
    for (const key of ['id', 'name', 'x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY', 'fill', 'shadow', 'timing'] as const) {
      assert.deepEqual(after[key], before[key], name + ' ' + key)
    }
    for (const key of ['radius', 'radii', 'shape']) assert.ok(!(key in after), name + ' ' + key)
    const a = shapes.design.artboards[0]
    const b = converted.file.design.artboards[0]
    const expected = outlineOf(shapes.design, a, before, services.fonts)
    const actual = outlineOf(converted.file.design, b, after, services.fonts)
    if (before.type === 'ellipse') {
      const from = pathBounds(parsePath(expected))
      const to = pathBounds(parsePath(actual))
      assert.ok(from && to, name)
      for (const key of ['x', 'y', 'w', 'h'] as const) assert.ok(Math.abs(from[key] - to[key]) < 0.01, name + ' ' + key)
    } else {
      assert.equal(actual, expected, name)
    }
    const svg = designToSvg(converted.file.design, b.id, { mode: 'raster', fonts: services.fonts, assets: converted.file.assets })
    assert.ok(svg.includes(`d="${after.d}"`), name)
  }
})

test('toPath keeps line arrows, including on lines with fill as their stroke', async () => {
  const { file, services } = await fresh()
  const { file: lines } = await run(file, services,
    { op: 'add', type: 'line', props: { name: 'Line', width: 100, height: 40, arrow: 'end' } },
    { op: 'add', type: 'line', props: { name: 'Filled', y: 80, width: 100, height: 40, arrow: 'end', stroke: null, fill: '#ff0000' } })
  const converted = await run(lines, services, { op: 'toPath', layers: ['Line', 'Filled'] })
  const line = byName(converted.file, 'Line')
  const filled = byName(converted.file, 'Filled')
  assert.equal(line.type, 'path')
  assert.equal(line.d, 'M0 0L100 40')
  assert.equal(line.arrow, 'end')
  assert.equal(filled.type, 'path')
  assert.equal(filled.d, 'M0 0L100 40')
  assert.equal(filled.arrow, 'end')
  const svg = designToSvg(converted.file.design, converted.file.design.artboards[0].id, {
    mode: 'raster', fonts: services.fonts, assets: converted.file.assets
  })
  assert.match(svg, /<path[^>]*stroke="#ff0000"[^>]*marker-end=/)
})

test('toPath skips plain paths without writing and refuses other types atomically', async () => {
  const { file, services } = await fresh()
  const { file: layers } = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'Box' } },
    { op: 'add', type: 'path', props: { name: 'Curve', d: 'M0 0L100 50' } },
    { op: 'add', type: 'text', props: { name: 'Title', text: 'Hello' } })
  const r = await applyDesignOp(layers, { op: 'toPath', layers: ['Curve'] }, services)
  assert.deepEqual(r.result, { ids: [], note: 'Curve is already a path.' })
  assert.equal(r.file, undefined)
  await assert.rejects(applyDesignOp(layers, { op: 'toPath', layers: ['Box', 'Title'] }, services), {
    message: "Title can't become a path: only rectangles, ellipses, lines, polygons and stars can."
  })
  assert.equal(byName(layers, 'Box').type, 'rect')
})

test('toPath refuses a diagonal line clip mask until the mask is released', async () => {
  const { file, services } = await fresh()
  const { file: masked } = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'Box' } },
    { op: 'add', type: 'line', props: { name: 'Diagonal', width: 100, height: 40 } },
    { op: 'add', type: 'ellipse', props: { name: 'Dot' } },
    { op: 'mask', name: 'Clip', layers: ['Diagonal', 'Dot'] })
  await assert.rejects(applyDesignOp(masked, { op: 'toPath', layers: ['Box', 'Diagonal'] }, services), {
    message: "Diagonal can't become a path while it masks other layers. Release the mask first."
  })
  assert.equal(byName(masked, 'Box').type, 'rect')
  const released = await run(masked, services, { op: 'unmask', layer: 'Clip' }, { op: 'toPath', layers: ['Diagonal'] })
  const line = byName(released.file, 'Diagonal')
  assert.equal(line.type, 'path')
  assert.equal(line.d, 'M0 0L100 40')
})

test('toPath keeps the native dashed ellipse start and sweep', async () => {
  const { file, services } = await fresh()
  const { file: ellipse } = await run(file, services, { op: 'add', type: 'ellipse', props: {
    name: 'Dashed', x: 10, y: 20, width: 100, height: 60, fill: null, stroke: '#000000', dash: [13, 8]
  } })
  const converted = await run(ellipse, services, { op: 'toPath', layers: ['Dashed'] })
  const path = byName(converted.file, 'Dashed')
  assert.equal(path.type, 'path')
  assert.equal(path.d, 'M100 30A50 30 0 0 1 50 60A50 30 0 0 1 0 30A50 30 0 0 1 50 0A50 30 0 0 1 100 30Z')
  const svg = designToSvg(converted.file.design, converted.file.design.artboards[0].id, {
    mode: 'raster', fonts: services.fonts, assets: converted.file.assets
  })
  assert.match(svg, /<path[^>]*d="M100 30A50 30 0 0 1 50 60[^"]*"[^>]*stroke-dasharray="13 8"/)
})

test('an unconverted ellipse keeps the existing aligned border clip path bytes', async () => {
  const { file, services } = await fresh()
  const { file: ellipse } = await run(file, services, { op: 'add', type: 'ellipse', props: {
    name: 'Aligned', x: 10, y: 20, width: 100, height: 60, stroke: '#000000', strokeAlign: 'inside'
  } })
  const svg = designToSvg(ellipse.design, ellipse.design.artboards[0].id, {
    mode: 'raster', fonts: services.fonts, assets: ellipse.assets
  })
  assert.match(svg, /<clipPath id="[^"]+"><path d="M10 50A50 30 0 0 1 110 50A50 30 0 0 1 10 50Z"\/><\/clipPath>/)
})

test('toPath keeps the native ellipse outline for a saved negative width and height', async () => {
  const { file, services } = await fresh()
  const { file: ellipse } = await run(file, services, { op: 'add', type: 'ellipse', props: {
    name: 'Legacy', x: 120, y: 80, width: 100, height: 60
  } })
  Object.assign(byName(ellipse, 'Legacy'), { width: -100, height: -60 })
  const converted = await run(ellipse, services, { op: 'toPath', layers: ['Legacy'] })
  const path = byName(converted.file, 'Legacy')
  assert.equal(path.type, 'path')
  assert.deepEqual(box(path), { x: 120, y: 80, width: -100, height: -60 })
  assert.equal(path.d, 'M0 -30A50 30 0 0 1 -50 0A50 30 0 0 1 -100 -30A50 30 0 0 1 -50 -60A50 30 0 0 1 0 -30Z')
})

test('toPath asks to resize zero-sized rects and ellipses before making editable paths', async () => {
  const { file, services } = await fresh()
  const { file: shapes } = await run(file, services,
    { op: 'add', type: 'rect', props: { name: 'Flat', height: 0, stroke: '#000000', strokeAlign: 'inside' } },
    { op: 'add', type: 'ellipse', props: { name: 'Narrow', width: 0, stroke: '#000000' } })
  for (const name of ['Flat', 'Narrow']) {
    await assert.rejects(applyDesignOp(shapes, { op: 'toPath', layers: [name] }, services), {
      message: `${name} can't become a path with zero width or height. Resize it first.`
    })
  }
})

test('adding a path from stroke samples fits and positions an editable path', async () => {
  const { file, services } = await fresh()
  const points = Array.from({ length: 20 }, (_, i) => [i * 100 / 19, 0, i / 19])
  const added = await run(file, services, { op: 'add', type: 'path', props: { points, stroke: '#000000', fill: 'none' } })
  const path = layers(added.file)[0]
  assert.ok(path.type === 'path')
  assert.deepEqual(parsePath(path.d)[0], { c: 'M', v: [0, 0] })
  assert.deepEqual(box(path), { x: 0, y: 0, width: 100, height: 0 })
  assert.equal('pressure' in path, false)
})

test('adding a sampled path rejects SVG data, oversized strokes and invalid samples', async () => {
  const { file, services } = await fresh()
  const add = (props: Record<string, unknown>) => applyDesignOp(file, { op: 'add', type: 'path', props }, services)
  await assert.rejects(add({ points: [], d: 'M0 0L100 0' }), /Give either d or points\./)
  await assert.rejects(add({ points: Array.from({ length: 10001 }, (_, i) => [i, 0]) }), /A stroke can have at most 10,000 points\./)
  await assert.rejects(add({ points: [[0, 0], [NaN, 10]] }), /Stroke points/)
})


test('agent strokes with texture brushes reload as editable centerlines with reproducible ink', async () => {
  const { file, services } = await fresh()
  const added = await run(file, services, { op: 'add', type: 'path', props: {
    name: 'Paint', points: [[40, 50, 0.3], [120, 55, 1], [280, 80, 0.7]], brush: 'bristle', stroke: '#7c433a', strokeWidth: 64
  } })
  const svg = (f: DesignFile) => designToSvg(f.design, f.design.artboards[0].id, { ...services, assets: {}, mode: 'raster' })
  const original = byName(added.file, 'Paint')
  assert.equal(original.type, 'path')
  assert.equal(original.brush, 'bristle')
  assert.ok(original.pressure?.length)
  assert.match(svg(added.file), /feTurbulence/)
  const reopened = await readDesignZip(await designZipBytes(added.file))
  assert.deepEqual(reopened.notes, undefined)
  assert.equal(svg(reopened), svg(added.file))
  const changed = await run(reopened, services, { op: 'set', layer: 'Paint', props: { brush: 'soft-edge', strokeWidth: 32 } })
  const layer = byName(changed.file, 'Paint')
  assert.equal(layer.type, 'path')
  assert.equal(layer.d, original.d)
  assert.deepEqual(layer.pressure, original.pressure)
  assert.match(svg(changed.file), /feGaussianBlur/)
})

test('assigning a built-in brush saves one definition, and clearing the brush also clears pressure', async () => {
  const { file, services } = await fresh()
  const added = await run(file, services, { op: 'add', type: 'path', props: { name: 'Stroke', d: 'M0 0L10 10' } })
  const set: AgentOp = { op: 'set', layer: 'Stroke', props: { brush: 'taper', pressure: [0, 2] } }
  const applied = await run(added.file, services, set, set)
  assert.deepEqual(applied.file.design.brushes, [
    { id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  ])
  const path = byName(applied.file, 'Stroke')
  assert.equal(path.type, 'path')
  assert.equal(path.brush, 'taper')
  assert.deepEqual(path.pressure, [0, 1])
  const cleared = await run(applied.file, services, { op: 'set', layer: 'Stroke', props: { brush: 'none', pressure: [0.5] } })
  const plain = byName(cleared.file, 'Stroke')
  assert.equal(plain.type, 'path')
  assert.equal(plain.brush, undefined)
  assert.equal(plain.pressure, undefined)
})

test('brush is an unknown property on a rectangle', async () => {
  const { file, services } = await fresh()
  const added = await run(file, services, { op: 'add', type: 'rect', props: { name: 'Box' } })
  await assert.rejects(run(added.file, services, { op: 'set', layer: 'Box', props: { brush: 'taper' } }), /Unknown property "brush"/)
})

test('setting an inline definition reserves its id without replacing a different saved brush', async () => {
  const { file, services } = await fresh()
  const brush = { id: 'custom', name: 'Custom', kind: 'taper', taper: { start: 0.1, end: 0.2, min: 0.1 } }
  const added = await run(file, services, { op: 'add', type: 'path', props: { name: 'Stroke', d: 'M0 0L10 10', brush } })
  const repeated = await run(added.file, services, { op: 'set', layer: 'Stroke', props: { brush: { ...brush } } })
  assert.deepEqual(repeated.file.design.brushes, [brush])
  const changed = await run(repeated.file, services, { op: 'set', layer: 'Stroke', props: { brush: { ...brush, name: 'Different' } } })
  const [saved, other] = changed.file.design.brushes!
  assert.deepEqual(saved, brush)
  assert.notEqual(other.id, brush.id)
  assert.equal(other.name, 'Different')
  const path = byName(changed.file, 'Stroke')
  assert.equal(path.type, 'path')
  assert.equal(path.brush, other.id)
})


test('brush and pressure ops reject inputs the reader would drop or trim', async () => {
  const { file, services } = await fresh()
  const added = await run(file, services, { op: 'add', type: 'path', props: { name: 'Stroke', d: 'M0 0L10 10' } })
  const set = (props: Record<string, unknown>) => run(added.file, services, { op: 'set', layer: 'Stroke', props })
  await assert.rejects(set({ brush: 'missing' }), {
    message: 'No brush "missing". Brushes: taper, pressure-taper, calligraphy, marker, ribbon, dry-brush, bristle, bristle-curve, soft-edge'
  })
  await assert.rejects(set({ brush: { id: 'none', name: 'Hidden', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } } }), {
    message: 'The brush id "none" is reserved for clearing a brush.'
  })
  await assert.rejects(set({ pressure: [0, '0.5'] }), { message: 'pressure must be a list of numbers' })
  await assert.rejects(set({ pressure: Array(257).fill(0) }), { message: 'A stroke can have at most 256 pressure samples.' })

  added.file.design.brushes = Array.from({ length: 1000 }, (_, i) => ({
    id: 'brush-' + i, name: 'Brush', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 }
  }))
  await assert.rejects(set({ brush: 'taper' }), { message: 'A design can have at most 1,000 brushes.' })
  await set({ brush: 'brush-0' })
})

test('brush ops list, add, rename and remove definitions, protecting paths that use them', async () => {
  const { file, services } = await fresh()
  const def = { id: 'local', name: 'Local', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  const added = await run(file, services, { op: 'brush', action: 'add', def })
  assert.equal(added.result.id, def.id)
  const list: AgentOp = { op: 'brush', action: 'list' }
  assert.equal(isReadOp(list), true)
  assert.equal((await applyDesignOp(added.file, list, services)).file, undefined)
  const renamed = await run(added.file, services, { op: 'brush', action: 'rename', id: def.id, name: 'Renamed' }, list)
  assert.deepEqual(renamed.result.brushes.find((b: { id: string }) => b.id === def.id), { id: def.id, name: 'Renamed', kind: 'taper', builtIn: false })
  assert.deepEqual(renamed.result.brushes.find((b: { id: string }) => b.id === 'calligraphy'), { id: 'calligraphy', name: 'Calligraphy', kind: 'calligraphic', builtIn: true })
  const path = await run(renamed.file, services, { op: 'add', type: 'path', props: { d: 'M0 0L10 10', brush: def.id } })
  const remove: AgentOp = { op: 'brush', action: 'remove', id: def.id }
  await assert.rejects(run(path.file, services, remove), err => err instanceof Error && err.message.includes(layers(path.file)[0].id))
  const removed = await run(renamed.file, services, remove)
  assert.equal(removed.file.design.brushes?.length ?? 0, 0)
  assert.equal(describeOps(['brush'], 'design'), 'Changed brushes')
})

test('pasting a resolved brush style copies the definition across designs', async () => {
  const a = await fresh()
  const b = await fresh()
  const source = await run(a.file, a.services, { op: 'add', type: 'path', props: { name: 'Source', d: 'M0 0L10 10', brush: 'calligraphy' } })
  const dest = await run(b.file, b.services, { op: 'add', type: 'path', props: { name: 'Dest', d: 'M0 0L10 10' } })
  const l = byName(source.file, 'Source')
  const style = styleProps(source.file.design, l, { resolve: true })
  assert.equal(style.brush, 'calligraphy')
  assert.deepEqual(style.brushDef, source.file.design.brushes![0])
  copyStyle(source.file.design, l)
  try {
    for (const props of [style, styleToPaste(dest.file.design)]) {
      const pasted = await run(dest.file, b.services, { op: 'pasteStyle', layers: ['Dest'], style: props })
      assert.deepEqual(pasted.file.design.brushes, source.file.design.brushes)
      const path = byName(pasted.file, 'Dest')
      assert.equal(path.type, 'path')
      assert.equal(path.brush, 'calligraphy')
    }
  } finally {
    clearStyle()
  }
})

test('pasting a brush to several layers remaps a conflicting id once', async () => {
  const { file, services } = await fresh()
  const brush = { id: 'custom', name: 'Original', kind: 'calligraphic', nib: { angle: 10, roundness: 0.5 } }
  const added = await run(file, services,
    { op: 'add', type: 'path', props: { name: 'First', d: 'M0 0L10 10', brush } },
    { op: 'add', type: 'path', props: { name: 'Second', d: 'M0 0L10 10' } })
  const def = { ...brush, name: 'Copied' }
  const pasted = await run(added.file, services, { op: 'pasteStyle', layers: ['First', 'Second'], style: { brush: brush.id, brushDef: def } })
  const [original, copy, ...rest] = pasted.file.design.brushes!
  assert.deepEqual(rest, [])
  assert.deepEqual(original, brush)
  assert.notEqual(copy.id, brush.id)
  assert.deepEqual({ ...copy, id: brush.id }, def)
  for (const name of ['First', 'Second']) {
    const path = byName(pasted.file, name)
    assert.equal(path.type, 'path')
    assert.equal(path.brush, copy.id)
  }
})

test('the clipboard retains a brush after its source definition is removed', async () => {
  const { file, services } = await fresh()
  const def = { id: 'local', name: 'Local', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  const source = await run(file, services,
    { op: 'add', type: 'path', props: { name: 'Source', d: 'M0 0L10 10', brush: def } },
    { op: 'add', type: 'path', props: { name: 'Dest', d: 'M0 0L10 10' } })
  copyStyle(source.file.design, byName(source.file, 'Source'))
  try {
    const dest = await run(source.file, services,
      { op: 'delete', layer: 'Source' },
      { op: 'brush', action: 'remove', id: def.id })
    const pasted = await run(dest.file, services, { op: 'pasteStyle', layers: ['Dest'], style: styleToPaste(dest.file.design) })
    assert.deepEqual(pasted.file.design.brushes, [def])
  } finally {
    clearStyle()
  }
})

test('custom brush IDs cannot shadow built-ins when imported, assigned inline or pasted', async () => {
  const { file, services } = await fresh()
  const custom = { id: 'calligraphy', name: 'Custom calligraphy', kind: 'taper', taper: { start: 0.1, end: 0.1, min: 0.4 } }
  const added = await run(file, services, { op: 'brush', action: 'add', def: custom })
  assert.notEqual(added.result.id, custom.id)
  const list: AgentOp = { op: 'brush', action: 'list' }
  const examples = await run(added.file, services,
    { op: 'add', type: 'path', props: { name: 'Stock', d: 'M0 0L10 10', brush: custom.id } },
    { op: 'add', type: 'path', props: { name: 'Custom', d: 'M0 0L10 10', brush: custom } },
    list)
  const builtIn = examples.result.brushes.find((b: { id: string }) => b.id === custom.id)
  assert.deepEqual(builtIn, { id: custom.id, name: 'Calligraphy', kind: 'calligraphic', builtIn: true })
  assert.deepEqual(examples.result.brushes.find((b: { id: string }) => b.id === added.result.id), {
    id: added.result.id, name: custom.name, kind: custom.kind, builtIn: false
  })
  const stock = byName(examples.file, 'Stock')
  const inline = byName(examples.file, 'Custom')
  assert.equal(stock.type, 'path')
  assert.equal(inline.type, 'path')
  assert.equal(stock.brush, custom.id)
  assert.notEqual(inline.brush, custom.id)
  await assert.rejects(run(examples.file, services, { op: 'brush', action: 'rename', id: stock.brush, name: 'Changed' }), /built-in/i)

  // A saved design from before the reservation can still contain a custom definition at the built-in ID.
  const legacy = await fresh()
  legacy.file.design.brushes = [structuredClone({ ...custom, kind: 'taper' as const })]
  const source = await run(legacy.file, legacy.services, { op: 'add', type: 'path', props: { name: 'Legacy', d: 'M0 0L10 10', brush: custom.id } }, list)
  assert.equal(source.result.brushes.find((b: { id: string }) => b.id === custom.id).builtIn, false)
  copyStyle(source.file.design, byName(source.file, 'Legacy'))
  try {
    const pasted = await run(examples.file, services, { op: 'pasteStyle', layers: ['Stock'], style: styleToPaste(examples.file.design) })
    const path = byName(pasted.file, 'Stock')
    assert.equal(path.type, 'path')
    assert.notEqual(path.brush, custom.id)
    assert.deepEqual(pasted.file.design.brushes?.find(b => b.id === path.brush), { ...custom, id: path.brush })
  } finally {
    clearStyle()
  }
})

test('sampling a named fractional artboard uses its native PNG pixel dimensions', async () => {
  const { file, services } = await fresh()
  const board = { ...file.design.artboards[0], id: 'detail', name: 'Detail', width: 10.75, height: 8.4 }
  file.design.artboards.push(board)
  const read = await applyDesignOp(file, { op: 'sampleDrawing', artboard: 'Detail' }, services)
  const result = read.result as { svg: string; width: number; height: number }
  assert.equal(result.width, 11)
  assert.equal(result.height, 8)
  assert.match(result.svg, /viewBox="0 0 10.75 8.4"/)
  assert.equal(read.file, undefined)
  await assert.rejects(applyDesignOp(file, { op: 'sampleDrawing', artboard: 'Missing' }, services), /No artboard/)
})

test('sampling reports missing reference pixels when a beneath reference is requested', async () => {
  const { file, services } = await fresh()
  file.design.artboards[0].reference = { asset: 'assets/missing.png', placement: 'beneath', opacity: 1 }
  await assert.rejects(applyDesignOp(file, { op: 'sampleDrawing', references: true }, services), /reference image could not be drawn/)
  await applyDesignOp(file, { op: 'sampleDrawing' }, services)
})
