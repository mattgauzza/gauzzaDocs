import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { type GroupLayer, boundsOfLayers, measured } from '../src/shared/ops/designLayers'
import { applyDesignOp } from '../src/shared/ops/design'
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

/** The median time of `runs` 20-add batches, each applied to the last one's result, after two warm-up batches. */
async function medianBatch(n: number, runs = 5): Promise<number> {
  let file = strokes(n)
  for (let w = 0; w < 2; w++) file = await apply(file, batch(1000 + w * 20))
  const times: number[] = []
  for (let r = 0; r < runs; r++) {
    const op = batch(2000 + r * 20)
    const t = performance.now()
    file = await apply(file, op)
    times.push(performance.now() - t)
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)]
}

test('a 20-add apply batch on 10,000 layers is within 3x of the same batch on 100 layers', async t => {
  await medianBatch(100) // warm up the JIT
  const small = await medianBatch(100)
  const large = await medianBatch(10_000)
  t.diagnostic(`median 20-add batch: ${small.toFixed(2)} ms on 100 layers, ${large.toFixed(2)} ms on 10,000`)
  // a floor of 2 ms keeps timer noise on a tiny batch from deciding it
  assert.ok(large <= 3 * Math.max(small, 2), `10,000 layers: ${large.toFixed(2)} ms; 100 layers: ${small.toFixed(2)} ms`)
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
