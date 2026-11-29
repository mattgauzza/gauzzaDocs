import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { layoutDiagram, layoutThreadAlive, layoutTiming } from '../src/core/design/layout'
import { designZipBytes, readDesignZip } from '../src/core/formats/design'
import { checkSpec, iconPath, parseDiagramText } from '../src/shared/design/diagram'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { type Box, boxOf } from '../src/shared/design/geometry'
import { ICONS } from '../src/shared/design/icons'
import { newDesign, walk } from '../src/shared/design/model'
import { parsePath, pathBounds } from '../src/shared/design/path'
import { designToSvg } from '../src/shared/design/render'
import type { Design, DesignFile, Diagram, Layer } from '../src/shared/design/types'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'
import { isReadOp } from '../src/shared/ops/readOps'
import type { OpServices } from '../src/shared/ops/types'
import type { AgentOp } from '../src/shared/types'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)

/** A fresh letter page, and the services the ops get: fonts measuring with Liberation Sans, and ELK as the layout. */
async function fresh(): Promise<{ file: DesignFile; services: OpServices }> {
  const design = newDesign('letter')
  return { file: { design, assets: {} }, services: { fonts: await fontsOf(design), layout: layoutDiagram } }
}

async function run(file: DesignFile, services: OpServices, ...ops: AgentOp[]) {
  let f = file
  let last: Awaited<ReturnType<typeof applyDesignOp>> | null = null
  for (const op of ops) {
    last = await applyDesignOp(f, op, services)
    if (last.file) f = last.file
  }
  return { file: f, result: last!.result as any, summary: last!.summary }
}

const all = (f: DesignFile): Layer[] => {
  const out: Layer[] = []
  walk(f.design.artboards[0].layers, l => out.push(l))
  return out
}
const byId = (f: DesignFile, id: string): Layer => {
  const hit = all(f).find(l => l.id === id)
  assert.ok(hit, `no layer ${id}`)
  return hit
}
const diagramOf = (f: DesignFile, name = 'Proposal'): Diagram => {
  const d = f.design.artboards[0].diagrams?.find(x => x.name === name)
  assert.ok(d, `no diagram ${name}`)
  return d
}
const overlaps = (a: Box, b: Box): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const within = (inner: Box, outer: Box): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
/** Whether a point lies on a box's edge (within half a pixel). */
const onEdge = ([x, y]: [number, number], b: Box): boolean => {
  const inX = x >= b.x - 0.5 && x <= b.x + b.w + 0.5
  const inY = y >= b.y - 0.5 && y <= b.y + b.h + 0.5
  const near = (v: number, e: number) => Math.abs(v - e) <= 0.5
  return (inX && (near(y, b.y) || near(y, b.y + b.h))) || (inY && (near(x, b.x) || near(x, b.x + b.w)))
}

/** Matt's proposal: a shared agent, and one space per client holding a job and its forecast and deck. */
const proposal = () => ({
  name: 'Proposal',
  direction: 'down' as const,
  containers: [
    { id: 'shared', label: 'Shared agent' },
    { id: 'a', label: 'Client A' },
    { id: 'b', label: 'Client B' }
  ],
  nodes: [
    { id: 'agent', label: 'agent', in: 'shared' },
    { id: 'a-job', label: 'job', in: 'a' },
    { id: 'a-deck', label: 'forecast and deck', in: 'a' },
    { id: 'b-job', label: 'job', in: 'b' },
    { id: 'b-deck', label: 'forecast and deck', in: 'b' }
  ],
  links: [
    { from: 'a-job', to: 'a-deck' },
    { from: 'b-job', to: 'b-deck' },
    { from: 'agent', to: 'a-job', label: 'runs' },
    { from: 'agent', to: 'b-job', label: 'runs' }
  ]
})

/** The text an instance shows: its override of the component's text layer. */
function labelOf(f: DesignFile, layer: Layer): string | undefined {
  assert.ok(layer.type === 'instance')
  const comp = f.design.components.find(c => c.id === layer.component)
  assert.ok(comp, 'the node component exists')
  let textId = ''
  walk([comp.root], l => {
    if (l.type === 'text' && !textId) textId = l.id
  })
  return layer.overrides[textId]?.text
}

test("Matt's proposal: 5 nodes in 3 boxes with their links, laid out without overlaps and each node inside its box", async () => {
  const { file, services } = await fresh()
  const r = await applyDesignOp(file, { op: 'diagram', spec: proposal() }, services)
  assert.equal(r.summary, 'drew diagram Proposal (5 nodes, 3 boxes, 4 links)')
  const res = r.result as { id: string; nodes: Record<string, string>; links: string[] }
  const f = r.file!
  // every spec id maps to a layer of its own, though two labels repeat
  assert.deepEqual(Object.keys(res.nodes), ['agent', 'a-job', 'a-deck', 'b-job', 'b-deck'])
  assert.equal(new Set(Object.values(res.nodes)).size, 5)
  assert.equal(res.links.length, 4)
  const group = byId(f, res.id)
  assert.deepEqual([group.type, group.name], ['group', 'Proposal'])
  // nodes are instances of one "Diagram node" component, drawn at its own size, with the label as the text override
  const nodes = Object.values(res.nodes).map(id => byId(f, id))
  assert.ok(nodes.every(l => l.type === 'instance'))
  assert.deepEqual(nodes.map(l => labelOf(f, l)), ['agent', 'job', 'forecast and deck', 'job', 'forecast and deck'])
  assert.deepEqual(nodes.map(l => l.name), ['agent', 'job', 'forecast and deck', 'job', 'forecast and deck'])
  const comp = f.design.components.find(c => c.name === 'Diagram node')
  assert.ok(comp && nodes.every(l => l.type === 'instance' && l.component === comp.id))
  for (const n of nodes) assert.deepEqual([n.width, n.height], [comp.root.width, comp.root.height])
  assert.ok(comp.root.width >= 120 && comp.root.height >= 48)
  // no two node boxes overlap
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlaps(boxOf(nodes[i]), boxOf(nodes[j])), `${i} and ${j} overlap`)
  // three boxes, each a group with a labeled frame, and every node inside its box
  const d = diagramOf(f)
  assert.equal(d.containers.length, 3)
  const boxes = Object.fromEntries(d.containers.map(c => [c.id, byId(f, c.layer)]))
  for (const [id, label] of [['shared', 'Shared agent'], ['a', 'Client A'], ['b', 'Client B']]) {
    const g = boxes[id]
    assert.ok(g.type === 'group', id)
    assert.equal(g.name, label)
    const [frame, text] = g.children
    assert.equal(frame.type, 'rect')
    assert.ok(text.type === 'text' && text.runs.map(x => x.text).join('') === label)
    assert.ok(within(boxOf(text), boxOf(frame)), `${id}'s label sits in its frame`)
  }
  for (const n of d.nodes) assert.ok(within(boxOf(byId(f, n.layer)), boxOf((boxes[n.container!] as any).children[0])), `${n.id} sits inside ${n.container}`)
  // links are connectors routed by the layout: points from the edge sections, starting and ending on the node edges
  for (const [i, link] of proposal().links.entries()) {
    const c = byId(f, res.links[i])
    assert.ok(c.type === 'connector')
    assert.deepEqual([c.from.layer, c.to.layer], [res.nodes[link.from], res.nodes[link.to]])
    assert.ok(c.points && c.points.length >= 2, 'routed')
    assert.ok(onEdge(c.points[0], boxOf(byId(f, res.nodes[link.from]))), `link ${i} starts on its node`)
    assert.ok(onEdge(c.points[c.points.length - 1], boxOf(byId(f, res.nodes[link.to]))), `link ${i} ends on its node`)
    assert.equal(c.label, link.label)
  }
  // the whole diagram sits on the page, and it draws, saves and opens again with nothing repaired
  for (const l of all(f)) assert.ok(within(boxOf(l), { x: 0, y: 0, w: 816, h: 1056 }), `${l.name} is on the page`)
  const svg = designToSvg(f.design, f.design.artboards[0].id, { fonts: services.fonts!, assets: {}, mode: 'export' })
  assert.match(svg, /forecast and deck/)
  assert.match(svg, /Client B/)
  const back = await readDesignZip(await designZipBytes(f))
  assert.equal(back.notes, undefined)
  assert.deepEqual(back.design.artboards[0].diagrams, f.design.artboards[0].diagrams)
})

test('the same spec run again with one label changed keeps every layer id and changes only that label', async () => {
  const { file, services } = await fresh()
  const first = await run(file, services, { op: 'diagram', spec: proposal() })
  const before = new Map(all(first.file).map(l => [l.id, l]))
  const spec = proposal()
  spec.nodes[0].label = 'helper'
  const again = await applyDesignOp(first.file, { op: 'diagram', spec }, services)
  assert.equal(again.summary, 'redrew diagram Proposal (5 nodes, 3 boxes, 4 links)')
  assert.deepEqual(again.result, first.result)
  const after = all(again.file!)
  assert.deepEqual(after.map(l => l.id).sort(), [...before.keys()].sort())
  // only that node's label (and name) changed; every box stayed where it was (a group is compared by its own fields)
  const own = (l: Layer) => (l.type === 'group' ? { ...l, children: l.children.map(c => c.id) } : l)
  for (const l of after) {
    const was = before.get(l.id)!
    assert.deepEqual(boxOf(l), boxOf(was), `${l.name} kept its box`)
    if (l.id === first.result.nodes.agent) {
      assert.deepEqual([labelOf(again.file!, l), l.name], ['helper', 'helper'])
      assert.deepEqual({ ...l, name: '', overrides: {} }, { ...was, name: '', overrides: {} })
    } else assert.deepEqual(own(l), own(was), `${l.name} is as it was`)
  }
  assert.equal(again.file!.design.components.length, 1, 'the node component is reused')
})

test('running again adds new nodes and removes missing ones with their links, keeping the ids of what stays', async () => {
  const { file, services } = await fresh()
  const first = await run(file, services, { op: 'diagram', spec: proposal() })
  const spec = proposal()
  spec.nodes = spec.nodes.filter(n => n.id !== 'b-deck')
  spec.links = spec.links.filter(l => l.to !== 'b-deck')
  spec.containers.push({ id: 'c', label: 'Client C' })
  spec.nodes.push({ id: 'c-job', label: 'job', in: 'c' })
  spec.links.push({ from: 'agent', to: 'c-job' })
  const r = await run(first.file, services, { op: 'diagram', spec })
  assert.equal(r.summary, 'redrew diagram Proposal (5 nodes, 4 boxes, 4 links)')
  const ids = new Set(all(r.file).map(l => l.id))
  for (const id of ['agent', 'a-job', 'a-deck', 'b-job']) assert.equal(r.result.nodes[id], first.result.nodes[id], `${id} kept its layer`)
  assert.ok(!ids.has(first.result.nodes['b-deck']), 'b-deck is gone')
  assert.ok(!ids.has(first.result.links[1]), 'and so is its link')
  assert.deepEqual(r.result.links.slice(0, 3), [first.result.links[0], first.result.links[2], first.result.links[3]])
  assert.ok(ids.has(r.result.nodes['c-job']) && ids.has(r.result.links[3]))
  const d = diagramOf(r.file)
  assert.deepEqual(d.containers.map(c => c.id), ['shared', 'a', 'b', 'c'])
  // a box with a new label keeps its group, renamed, and its label shows the new text
  spec.containers[1].label = 'Client Alpha'
  const relabeled = await run(r.file, services, { op: 'diagram', spec })
  const box = byId(relabeled.file, r.result.containers.a) as Layer & { type: 'group' }
  assert.equal(box.name, 'Client Alpha')
  assert.ok(box.children[1].type === 'text' && box.children[1].runs[0].text === 'Client Alpha')
  // a connector the user drew to the removed node goes with it
  const drawn = await run(first.file, services, { op: 'add', type: 'rect', props: { name: 'Note', x: 700, y: 900, width: 50, height: 50 } }, { op: 'add', type: 'connector', props: { name: 'Mine', from: 'Note', to: first.result.nodes['b-deck'] } })
  const gone = await run(drawn.file, services, { op: 'diagram', spec })
  assert.ok(!all(gone.file).some(l => l.name === 'Mine'))
  // deleting the diagram's group forgets the diagram, so the same name draws afresh
  const deleted = await run(first.file, services, { op: 'delete', layer: first.result.id })
  assert.deepEqual(deleted.file.design.artboards[0].diagrams, [])
  assert.equal((await run(deleted.file, services, { op: 'diagram', spec: proposal() })).summary, 'drew diagram Proposal (5 nodes, 3 boxes, 4 links)')
  // tidy with every node deleted says so
  const emptied = await run(first.file, services, ...Object.values(first.result.nodes as Record<string, string>).map(id => ({ op: 'delete', layer: id })))
  await assert.rejects(applyDesignOp(emptied.file, { op: 'tidy', diagram: 'Proposal' }, services), {
    message: 'Every node of the diagram "Proposal" was deleted. Draw it again with the diagram op.'
  })
})

test('moving a node with set clears its links\' points and pins it, and tidy keeps its x and y', async () => {
  const { file, services } = await fresh()
  const first = await run(file, services, { op: 'diagram', spec: proposal() })
  const { nodes, links } = first.result as { nodes: Record<string, string>; links: string[] }
  const moved = await run(first.file, services, { op: 'set', layer: nodes['a-deck'], props: { x: 600, y: 900 } })
  const pts = (f: DesignFile, id: string) => (byId(f, id) as Layer & { points?: unknown }).points
  assert.equal(pts(moved.file, links[0]), undefined, 'the link to it re-routes')
  assert.ok(pts(moved.file, links[1]) && pts(moved.file, links[2]), 'links elsewhere keep their routes')
  assert.equal(diagramOf(moved.file).nodes.find(n => n.id === 'a-deck')!.pinned, true)
  assert.ok(!diagramOf(moved.file).nodes.find(n => n.id === 'a-job')!.pinned)
  // tidy lays the rest out again around it
  const tidy = await run(moved.file, services, { op: 'tidy', diagram: 'Proposal' })
  assert.equal(tidy.summary, 'tidied diagram Proposal')
  const deck = byId(tidy.file, nodes['a-deck'])
  assert.deepEqual([deck.x, deck.y], [600, 900])
  assert.deepEqual(tidy.result.nodes, nodes)
  assert.equal(pts(tidy.file, links[0]), undefined, 'a link to a pinned node is routed when drawn')
  assert.ok(pts(tidy.file, links[1]) && pts(tidy.file, links[2]))
  // its box grows to hold it
  const box = byId(tidy.file, diagramOf(tidy.file).containers.find(c => c.id === 'a')!.layer) as Layer & { type: 'group' }
  assert.ok(within(boxOf(deck), boxOf(box.children[0])))
  // move (to the front of its box) pins too; unpinning lets tidy place it again
  const front = await run(first.file, services, { op: 'move', layer: nodes['b-job'], to: 'front' })
  assert.equal(diagramOf(front.file).nodes.find(n => n.id === 'b-job')!.pinned, true)
  assert.equal(pts(front.file, links[1]), undefined)
  const loose = await run(tidy.file, services, { op: 'tidy', diagram: 'Proposal', unpin: true })
  assert.ok(diagramOf(loose.file).nodes.every(n => !n.pinned))
  assert.ok(pts(loose.file, links[0]))
  // a fill set on a node moves nothing, so it pins nothing
  const filled = await run(first.file, services, { op: 'set', layer: nodes.agent, part: 'Label', props: { fill: '#ff0000' } })
  assert.ok(diagramOf(filled.file).nodes.every(n => !n.pinned))
})

/** No two nodes overlap, and no box's frame covers a node it doesn't hold (directly or in an inner box). */
function assertClear(f: DesignFile, what: string): void {
  const d = diagramOf(f)
  const nodes = d.nodes.map(n => ({ id: n.id, in: n.container, box: boxOf(byId(f, n.layer)) }))
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) assert.ok(!overlaps(nodes[i].box, nodes[j].box), `${what}: ${nodes[i].id} and ${nodes[j].id} overlap`)
  }
  const parent = new Map(d.containers.map(c => [c.id, c.in]))
  const holds = (box: string, at: string | undefined): boolean => {
    for (; at; at = parent.get(at)) if (at === box) return true
    return false
  }
  for (const c of d.containers) {
    const frame = boxOf((byId(f, c.layer) as Layer & { type: 'group' }).children[0])
    for (const n of nodes) if (!holds(c.id, n.in)) assert.ok(!overlaps(frame, n.box), `${what}: ${c.id}'s frame covers ${n.id}`)
  }
}

test('tidy lays the rest out around pinned nodes: nothing overlaps them, and no frame covers another box\'s nodes', async () => {
  const { file, services } = await fresh()
  // a node pinned right on top of its neighbour in the same box
  const first = await run(file, services, { op: 'diagram', spec: proposal() })
  const { nodes } = first.result as { nodes: Record<string, string> }
  const job = byId(first.file, nodes['a-job'])
  const crowded = await run(first.file, services, { op: 'set', layer: nodes['a-deck'], props: { x: job.x + 30, y: job.y + 20 } })
  assert.ok(overlaps(boxOf(byId(crowded.file, nodes['a-deck'])), boxOf(job)), 'it starts on top of its neighbour')
  const tidied = await run(crowded.file, services, { op: 'tidy', diagram: 'Proposal' })
  assert.deepEqual([byId(tidied.file, nodes['a-deck']).x, byId(tidied.file, nodes['a-deck']).y], [job.x + 30, job.y + 20])
  assertClear(tidied.file, 'next to a neighbour')
  assert.match(tidied.result.note, /links are drawn as plain elbows around nodes placed by hand, so they may cross a box\.$/)
  // a node pinned inside another box's area, in each direction of flow: whatever is in the way is pushed along it
  for (const direction of ['down', 'right', 'up', 'left'] as const) {
    const drawn = await run(file, services, { op: 'diagram', spec: { ...proposal(), direction } })
    const ids = drawn.result.nodes as Record<string, string>
    const deck = byId(drawn.file, ids['a-deck'])
    const moved = await run(drawn.file, services, { op: 'set', layer: ids['b-job'], props: { x: deck.x, y: deck.y } })
    const tidy = await run(moved.file, services, { op: 'tidy', diagram: 'Proposal' })
    const pinned = byId(tidy.file, ids['b-job'])
    assert.deepEqual([pinned.x, pinned.y], [deck.x, deck.y], direction)
    assertClear(tidy.file, direction)
    // what was in the way moved along the flow
    const after = boxOf(byId(tidy.file, ids['a-deck']))
    const along = { down: after.y > deck.y, up: after.y < deck.y, right: after.x > deck.x, left: after.x < deck.x }[direction]
    assert.ok(along, `${direction}: a-deck moved along the flow`)
  }
  // with nothing pinned the layout is ELK's own, so tidy changes nothing
  const again = await run(first.file, services, { op: 'tidy', diagram: 'Proposal' })
  for (const l of all(first.file)) assert.deepEqual(boxOf(byId(again.file, l.id)), boxOf(l), l.name)
  assert.equal(again.result.note, undefined)
})

test('parseDiagramText reads one node, box or link per line', () => {
  const spec = parseDiagramText(
    [
      'diagram Proposal',
      'direction down',
      '# a comment, and a blank line',
      '',
      'box shared: Shared agent',
      'box a: Client A',
      'box inner: Inner in a',
      'node agent: agent in shared',
      '  node a-job: job in a',
      'node a-deck: forecast and deck in a',
      'node login: Sign in',
      'node check: Check in time',
      'node bare',
      'a-job -> a-deck',
      'agent->a-job: runs it'
    ].join('\n')
  )
  assert.deepEqual(spec, {
    name: 'Proposal',
    direction: 'down',
    containers: [
      { id: 'shared', label: 'Shared agent' },
      { id: 'a', label: 'Client A' },
      { id: 'inner', label: 'Inner', in: 'a' }
    ],
    nodes: [
      { id: 'agent', label: 'agent', in: 'shared' },
      { id: 'a-job', label: 'job', in: 'a' },
      { id: 'a-deck', label: 'forecast and deck', in: 'a' },
      { id: 'login', label: 'Sign in' },
      { id: 'check', label: 'Check in time' },
      { id: 'bare', label: 'bare' }
    ],
    links: [
      { from: 'a-job', to: 'a-deck' },
      { from: 'agent', to: 'a-job', label: 'runs it' }
    ]
  })
  assert.throws(() => parseDiagramText('node a: A\nwhat is this'), { message: 'line 2: expected "node <id>: <label>", "box <id>: <label>" or "<from> -> <to>"' })
  assert.throws(() => parseDiagramText('a -> b -> c'), { message: 'line 1: one link per line: <from> -> <to> [: <label>]' })
  assert.throws(() => parseDiagramText('direction sideways'), { message: 'line 1: direction must be right, down, left or up' })
})

test('the diagram op takes text, and checks the spec before laying anything out', async () => {
  const { file, services } = await fresh()
  const text = 'box a: Client A\nnode job: job in a\nnode deck: forecast and deck in a\njob -> deck'
  const r = await run(file, services, { op: 'diagram', name: 'Flow', text })
  assert.equal(r.summary, 'drew diagram Flow (2 nodes, 1 box, 1 link)')
  assert.deepEqual(Object.keys(r.result.nodes), ['job', 'deck'])
  const bad: [unknown, string | RegExp][] = [
    [{ nodes: [{ id: 'x', label: 'X' }] }, 'diagram needs a name'],
    [{ name: 'D', nodes: [] }, 'A diagram needs at least one node'],
    [{ name: 'D', nodes: [{ id: 'x' }, { id: 'x' }] }, 'The id "x" is used twice'],
    [{ name: 'D', nodes: [{ id: 'x', in: 'nope' }] }, 'node "x" is in "nope", which is not a box'],
    [{ name: 'D', nodes: [{ id: 'x' }], links: [{ from: 'x', to: 'y' }] }, 'link 1: no node "y"'],
    [{ name: 'D', nodes: [{ id: 'x' }], containers: [{ id: 'p', in: 'q' }, { id: 'q', in: 'p' }] }, 'The box "p" is inside itself'],
    [{ name: 'D', direction: 'sideways', nodes: [{ id: 'x' }] }, 'direction must be right, down, left or up'],
    [{ name: 'D', nodes: [{ id: 'x', label: 'l'.repeat(1001) }] }, 'Labels can be at most 1,000 characters.'],
    [{ name: 'n'.repeat(1001), nodes: [{ id: 'x' }] }, 'Names can be at most 1,000 characters.'],
    [{ name: 'D', nodes: Array.from({ length: 1001 }, (_, i) => ({ id: `n${i}` })) }, 'A diagram can have at most 1,000 nodes and boxes.'],
    ['{not json', /^spec must be JSON/]
  ]
  for (const [spec, message] of bad) {
    await assert.rejects(applyDesignOp(file, { op: 'diagram', spec }, services), { message }, JSON.stringify(spec).slice(0, 60))
  }
  await assert.rejects(applyDesignOp(file, { op: 'diagram', name: 'D', text: 'node x: X\nx -> y' }, services), { message: 'link 1: no node "y"' })
  await assert.rejects(applyDesignOp(file, { op: 'diagram', name: 'D' }, services), { message: 'diagram needs spec (JSON) or text' })
  // layout runs in node only: without it the op says so, and changes nothing
  await assert.rejects(applyDesignOp(file, { op: 'diagram', spec: proposal() }, { fonts: services.fonts }), {
    message: "Diagram layout isn't available here. Run this with the gdocs command or in gauzzaDocs."
  })
  await assert.rejects(applyDesignOp(file, { op: 'tidy', diagram: 'Nope' }, services), { message: 'No diagram "Nope" on Letter page' })
  // a layout past 100,000 px per side would be cut on reading, so it's refused
  const wide: OpServices = { ...services, layout: async g => ({ ...(await layoutDiagram(g)), width: 100_001 }) }
  await assert.rejects(applyDesignOp(file, { op: 'diagram', spec: proposal() }, wide), {
    message: /^That diagram would be 100001x\d+ px, and a diagram can be at most 100,000 px per side\. Split it, or try another direction\.$/
  })
  // the new layers count against the limits like any other op's
  const full = await fresh()
  const at = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, x: 0, y: 0, width: 1, height: 1, rotation: 0, scaleX: 1, scaleY: 1 }
  full.file.design.artboards[0].layers.push(...Array.from({ length: 99_995 }, (_, i): Layer => ({ ...at, id: `r${i}`, name: 'R', type: 'rect' })))
  await assert.rejects(applyDesignOp(full.file, { op: 'diagram', name: 'D', text: 'node a: A\nnode b: B\na -> b' }, full.services), {
    message: "That would leave a design that can't be opened: it has more than 100,000 layers."
  })
})

test('layoutDiagram runs ELK in node with every node and edge placed in artboard terms', async () => {
  const graph = {
    id: 'root',
    layoutOptions: { 'elk.direction': 'RIGHT' },
    children: [
      { id: 'c0', children: [{ id: 'n0', width: 120, height: 48 }, { id: 'n1', width: 120, height: 48 }] },
      { id: 'n2', width: 120, height: 48 }
    ],
    edges: [
      { id: 'e0', sources: ['n0'], targets: ['n1'] },
      { id: 'e1', sources: ['n1'], targets: ['n2'] }
    ]
  }
  const out = await layoutDiagram(graph)
  assert.notEqual(out, graph, 'the graph given is left as it was')
  assert.equal((graph.children[0] as any).x, undefined)
  const c0 = out.children!.find(c => c.id === 'c0')!
  const n1 = c0.children!.find(c => c.id === 'n1')!
  const n2 = out.children!.find(c => c.id === 'n2')!
  // positions are on the root's terms, so a node in a box is placed inside it
  assert.ok(n1.x! >= c0.x! && n1.x! + n1.width! <= c0.x! + c0.width!)
  // an edge from inside the box to outside it starts at n1's right side and ends at n2's left
  const e1 = out.edges!.find(e => e.id === 'e1')!
  const s = e1.sections![0]
  assert.equal(s.startPoint.x, n1.x! + n1.width!)
  assert.equal(s.endPoint.x, n2.x!)
})

test('component create and detach refuse the parts of a diagram, naming the layer', async () => {
  const { file, services } = await fresh()
  const made = await run(file, services, { op: 'diagram', name: 'Proposal', text: 'box g: Group\nnode a: Alpha in g\nnode b: Beta\na -> b' })
  const d = diagramOf(made.file)
  const node = byId(made.file, d.nodes.find(n => n.id === 'a')!.layer)
  const box = byId(made.file, d.containers[0].layer)
  const link = byId(made.file, d.links[0].layer)
  assert.equal(node.type, 'instance')
  for (const part of [node, box, link]) {
    await assert.rejects(
      applyDesignOp(made.file, { op: 'component', action: 'create', layers: [part.id] }, services),
      (e: Error) => e.message.includes(`"${part.name}"`) && /part of a diagram/.test(e.message)
    )
  }
  // the whole diagram's group, with all of them inside, too
  await assert.rejects(applyDesignOp(made.file, { op: 'component', action: 'create', layers: [d.layer!] }, services), /part of a diagram/)
  await assert.rejects(
    applyDesignOp(made.file, { op: 'component', action: 'detach', layer: node.id }, services),
    (e: Error) => e.message.includes(`"${node.name}"`) && /node of a diagram/.test(e.message)
  )
})

// ---------- icons on nodes (R9), and ELK on a thread of its own (Task 16) ----------

/** The component an instance draws. */
function compOf(f: DesignFile, layer: Layer) {
  assert.ok(layer.type === 'instance')
  const comp = f.design.components.find(c => c.id === layer.component)
  assert.ok(comp)
  return comp
}

test('a node with an icon is an instance of "Diagram node with icon", its override drawing the icon, 36 px wider', async () => {
  const { file, services } = await fresh()
  const spec = proposal()
  spec.nodes[0] = { ...spec.nodes[0], icon: 'cloud' } as (typeof spec.nodes)[number]
  const r = await applyDesignOp(file, { op: 'diagram', spec }, services)
  const f = r.file!
  const res = r.result as { nodes: Record<string, string> }
  const agent = byId(f, res.nodes.agent)
  const job = byId(f, res.nodes['a-job'])
  const comp = compOf(f, agent)
  assert.equal(comp.name, 'Diagram node with icon')
  assert.equal(compOf(f, job).name, 'Diagram node')
  // 36 px wider than the label alone needs (the plain nodes are sized to the same labels), and as tall
  assert.equal(agent.width, job.width + 36)
  assert.equal(agent.height, job.height)
  assert.deepEqual([comp.root.width, comp.root.height], [agent.width, agent.height])
  // the rect, the icon (24x24, 12 px in, centered, strokes in the label's color) and the label moved 36 px right
  const [rect, icon, label] = comp.root.children
  assert.equal(rect.type, 'rect')
  assert.ok(icon.type === 'path' && label.type === 'text')
  assert.equal(icon.name, 'Icon')
  assert.deepEqual([icon.x - comp.root.x, icon.width, icon.height], [12, 24, 24])
  assert.equal(icon.y - comp.root.y, (comp.root.height - 24) / 2)
  assert.equal(icon.fill, null)
  assert.deepEqual(icon.stroke, label.runs[0].color)
  assert.equal(icon.strokeWidth, 2)
  const plain = compOf(f, job).root
  const plainLabel = plain.children.find(l => l.type === 'text')!
  assert.equal(label.x - comp.root.x, plainLabel.x - plain.x + 36)
  assert.equal(label.width, plainLabel.width)
  // the node's override sets the icon's path data, and the drawing shows it
  assert.equal(agent.type === 'instance' && agent.overrides[icon.id]?.d, iconPath('cloud'))
  assert.equal(labelOf(f, agent), 'agent')
  assert.equal(diagramOf(f).nodes.find(n => n.id === 'agent')!.icon, 'cloud')
  const svg = designToSvg(f.design, f.design.artboards[0].id, { fonts: services.fonts!, assets: {}, mode: 'export' })
  assert.ok(svg.includes(`d="${iconPath('cloud')}"`), 'the cloud is drawn')
  assert.ok(/stroke-linecap="round"/.test(svg) && /stroke-linejoin="round"/.test(svg), 'with round caps and joins')
})

test('iconPath gives each icon as one path in a 24x24 box, and null for a name not in the set', () => {
  assert.equal(Object.keys(ICONS).length, 43)
  for (const name of Object.keys(ICONS)) {
    const d = iconPath(name)
    assert.ok(d, name)
    const b = pathBounds(parsePath(d))!
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= 24.01 && b.y + b.h <= 24.01, `${name} fits 24x24`)
  }
  // the cloud's own outline, kept to the place it had in its 24x24 box
  const cloud = pathBounds(parsePath(iconPath('cloud')))!
  assert.deepEqual([Math.round(cloud.x), Math.round(cloud.y + cloud.h)], [2, 19])
  assert.equal(iconPath('cloud'), iconPath('cloud'))
  assert.equal(iconPath('rocket'), null)
  assert.equal(iconPath('constructor'), null)
})

test('the line format takes an icon at the end, and an unknown icon fails listing the names', async () => {
  const spec = parseDiagramText('box b: Back end\nnode db: Database icon database\nnode api: API in b icon server\nnode x: Check in time')
  assert.deepEqual(spec.nodes, [
    { id: 'db', label: 'Database', icon: 'database' },
    { id: 'api', label: 'API', in: 'b', icon: 'server' },
    { id: 'x', label: 'Check in time' }
  ])
  assert.deepEqual(parseDiagramText('node db icon database').nodes, [{ id: 'db', label: 'db', icon: 'database' }])
  const names = Object.keys(ICONS)
  const unknown = (name: string) => `Unknown icon "${name}". Try: ${names.slice(0, 20).join(', ')}, and ${names.length - 20} more.`
  assert.throws(() => checkSpec(parseDiagramText('diagram D\nnode r: Launch icon rocket')), { message: unknown('rocket') })
  const { file, services } = await fresh()
  // through the op, lines add how to give a label that ends in "icon <word>"
  const hint = 'In lines, "icon <name>" at the end of a node always names an icon. For a label that ends that way, give the diagram as a JSON spec.'
  await assert.rejects(applyDesignOp(file, { op: 'diagram', name: 'D', text: 'node r: Launch icon rocket' }, services), {
    message: `${unknown('rocket')} ${hint}`
  })
  const asSpec = await applyDesignOp(file, { op: 'diagram', spec: { name: 'D', nodes: [{ id: 'r', label: 'Launch icon rocket' }], links: [] } }, services)
  assert.equal(labelOf(asSpec.file!, byId(asSpec.file!, (asSpec.result as any).nodes.r)), 'Launch icon rocket')
  await assert.rejects(applyDesignOp(file, { op: 'diagram', spec: { name: 'D', nodes: [{ id: 'r', icon: '__proto__' }], links: [] } }, services), {
    message: unknown('__proto__')
  })
})

test('running the diagram again without the icon makes the node a "Diagram node" again, keeping its layer id', async () => {
  const { file, services } = await fresh()
  const text = 'node db: Database icon database\nnode api: API\napi -> db'
  const first = await run(file, services, { op: 'diagram', name: 'Proposal', text })
  const id = diagramOf(first.file).nodes.find(n => n.id === 'db')!.layer
  assert.equal(compOf(first.file, byId(first.file, id)).name, 'Diagram node with icon')
  // another icon swaps the path data on the same layer
  const swapped = await run(first.file, services, { op: 'diagram', name: 'Proposal', text: text.replace('icon database', 'icon hard-drive') })
  const sw = byId(swapped.file, id)
  const iconId = compOf(swapped.file, sw).root.children.find(l => l.type === 'path')!.id
  assert.equal(sw.type === 'instance' && sw.overrides[iconId]?.d, iconPath('hard-drive'))
  assert.equal(swapped.file.design.components.filter(c => c.name.startsWith('Diagram node with icon')).length, 1)
  const again = await run(swapped.file, services, { op: 'diagram', name: 'Proposal', text: text.replace(' icon database', '') })
  const node = byId(again.file, id)
  assert.equal(compOf(again.file, node).name, 'Diagram node')
  assert.equal(labelOf(again.file, node), 'Database')
  assert.equal(diagramOf(again.file).nodes.find(n => n.id === 'db')!.icon, undefined)
  // the link still joins it, and the icon component, used by nothing now, is gone
  const link = byId(again.file, diagramOf(again.file).links[0].layer)
  assert.ok(link.type === 'connector' && link.to.layer === id)
  assert.deepEqual(again.file.design.components.map(c => c.name), ['Diagram node'])
  // tidy keeps an icon
  const iconed = await run(again.file, services, { op: 'diagram', name: 'Proposal', text }, { op: 'tidy', diagram: 'Proposal' })
  assert.equal(compOf(iconed.file, byId(iconed.file, id)).name, 'Diagram node with icon')
})

test("validateDesign keeps an override's d and drops one that is not text, with a note", async () => {
  const { file, services } = await fresh()
  const made = await run(file, services, { op: 'diagram', name: 'Proposal', text: 'node db: Database icon database' })
  const inst = byId(made.file, diagramOf(made.file).nodes[0].layer)
  assert.ok(inst.type === 'instance')
  const iconId = Object.keys(inst.overrides).find(k => typeof inst.overrides[k].d === 'string')!
  const overrideIn = (design: Design): any => {
    let o: any
    walk(design.artboards[0].layers, l => {
      if (l.id === inst.id && l.type === 'instance') o = l.overrides[iconId]
    })
    return o
  }
  const kept: string[] = []
  assert.equal(overrideIn(validateDesign(structuredClone(made.file.design), kept)).d, iconPath('database'))
  assert.deepEqual(kept, [])
  const bad = structuredClone(made.file.design)
  overrideIn(bad).d = 5
  const notes: string[] = []
  const o = overrideIn(validateDesign(bad, notes))
  assert.ok(o && !('d' in o))
  assert.ok(notes.some(n => /override path data that was not text \(dropped\)/.test(n)), notes.join('; '))
})

test('set part takes d on a path part, refusing what is not path data and a part that is not a path', async () => {
  const { file, services } = await fresh()
  const made = await run(file, services, { op: 'diagram', name: 'Proposal', text: 'node db: Database icon database' })
  const inst = byId(made.file, diagramOf(made.file).nodes[0].layer)
  const set = (part: string, props: Record<string, unknown>) => applyDesignOp(made.file, { op: 'set', layer: inst.id, part, props }, services)
  const r = await set('Icon', { d: iconPath('zap') })
  const after = byId(r.file!, inst.id)
  const comp = compOf(r.file!, after)
  assert.equal(after.type === 'instance' && after.overrides[comp.root.children[1].id].d, iconPath('zap'))
  await assert.rejects(set('Icon', { d: 5 }), { message: 'd must be SVG path data' })
  await assert.rejects(set('Icon', { d: 'hello' }), { message: 'd must be SVG path data' })
  await assert.rejects(set('Label', { d: 'M0 0L1 1' }), { message: 'Only a path part can override d' })
})

test('the icons op lists the icon names, and is a read', async () => {
  const { file, services } = await fresh()
  const r = await applyDesignOp(file, { op: 'icons' }, services)
  assert.deepEqual(r.result, { icons: Object.keys(ICONS) })
  assert.equal(r.file, undefined)
  assert.ok(isReadOp({ op: 'icons' }))
})

/** A graph ELK takes a while over: `n` nodes, each linked to two others far along. */
function busyGraph(n: number) {
  const children = Array.from({ length: n }, (_, i) => ({ id: `n${i}`, width: 120, height: 48 }))
  const edges: { id: string; sources: string[]; targets: string[] }[] = []
  for (let i = 0; i < n; i++) {
    edges.push({ id: `a${i}`, sources: [`n${i}`], targets: [`n${(i * 7 + 3) % n}`] })
    edges.push({ id: `b${i}`, sources: [`n${i}`], targets: [`n${(i * 13 + 5) % n}`] })
  }
  return { id: 'root', layoutOptions: { 'elk.direction': 'RIGHT' }, children, edges }
}

test('layoutDiagram runs ELK on a thread of its own: the calling thread keeps answering while it lays out', async () => {
  await layoutDiagram(busyGraph(3)) // started, so starting isn't timed
  const at: number[] = []
  let going = true
  const tick = () => {
    at.push(performance.now())
    if (going) setImmediate(tick)
  }
  setImmediate(tick)
  const t0 = performance.now()
  const out = await layoutDiagram(busyGraph(300))
  const took = performance.now() - t0
  going = false
  assert.equal(out.children!.length, 300)
  // No absolute time: the calling thread must have run in most quarters of the layout. A layout on this thread blocks
  // it from just after the start to just before the end, so it runs in two quarters at most (the first and the last);
  // off the thread it runs in all four, and one quarter is spared for a busy runner that doesn't schedule it for a while.
  const during = at.filter(t => t > t0 && t < t0 + took)
  const quarters = new Set(during.map(t => Math.min(3, Math.floor(((t - t0) / took) * 4))))
  const edges = [t0, ...during, t0 + took]
  let gap = 0
  for (let i = 1; i < edges.length; i++) gap = Math.max(gap, edges[i] - edges[i - 1])
  assert.ok(quarters.size >= 3, `the thread ran in quarters ${[...quarters].sort().join(', ') || 'none'} of a ${Math.round(took)} ms layout (longest stall ${Math.round(gap)} ms)`)
})

test('a layout past the time limit stops ELK and fails in plain words, and the next one works', async () => {
  const limit = layoutTiming.limitMs
  assert.equal(limit, 30_000)
  layoutTiming.limitMs = 50
  try {
    await assert.rejects(layoutDiagram(busyGraph(300)), { message: 'Laying out this diagram took over 30 seconds, so it was stopped.' })
  } finally {
    layoutTiming.limitMs = limit
  }
  const out = await layoutDiagram(busyGraph(3))
  assert.equal(out.children!.length, 3)
})

// ---------- fix round 1: the record names its icon component (Ruling 29); the layout thread's idle end and errors ----------

test("a user's own component an icon node was set to is never adopted, resized or deleted by a redraw", async () => {
  const { file, services } = await fresh()
  const text = 'node db: Database icon database\nnode api: API\napi -> db'
  const made = await run(
    file, services,
    { op: 'diagram', name: 'Proposal', text },
    { op: 'add', type: 'rect', props: { name: 'Plate', x: 10, y: 10, w: 80, h: 30, fill: '#eeeeee' } },
    { op: 'add', type: 'path', props: { name: 'Mark', x: 14, y: 14, d: 'M0 0L10 10' } },
    { op: 'add', type: 'text', props: { name: 'Word', x: 30, y: 14, text: 'Hi' } }
  )
  const badge = await run(made.file, services, { op: 'component', action: 'create', layers: ['Plate', 'Mark', 'Word'], name: 'Badge' })
  const badgeId = badge.result.component as string
  const node = diagramOf(badge.file).nodes.find(n => n.id === 'db')!.layer
  const set = await run(badge.file, services, { op: 'set', layer: node, props: { component: badgeId } })
  assert.equal(compOf(set.file, byId(set.file, node)).name, 'Badge')
  const before = structuredClone(set.file.design.components.find(c => c.id === badgeId))
  const iconId = diagramOf(set.file).iconComponent
  assert.ok(iconId && iconId !== badgeId)
  // redrawn with icons: the node is an instance of the recorded icon component again; Badge is as it was
  const withIcons = await run(set.file, services, { op: 'diagram', name: 'Proposal', text })
  assert.equal(compOf(withIcons.file, byId(withIcons.file, node)).id, iconId)
  assert.deepEqual(withIcons.file.design.components.find(c => c.id === badgeId), before)
  // redrawn without: the icon component goes, Badge stays as it was
  const without = await run(withIcons.file, services, { op: 'diagram', name: 'Proposal', text: text.replace(' icon database', '') })
  assert.deepEqual(without.file.design.components.find(c => c.id === badgeId), before)
  assert.ok(!without.file.design.components.some(c => c.id === iconId))
  assert.equal(diagramOf(without.file).iconComponent, undefined)
})

test('a broken recorded icon component is replaced, and removed only when nothing else draws it', async () => {
  const { file, services } = await fresh()
  const text = 'node db: Database icon database\nnode api: API\napi -> db'
  const made = await run(file, services, { op: 'diagram', name: 'Proposal', text })
  const brokenId = diagramOf(made.file).iconComponent!
  const breakIt = (f: DesignFile): DesignFile => {
    const g = structuredClone(f)
    const comp = g.design.components.find(c => c.id === brokenId)!
    comp.root.children = comp.root.children.filter(l => l.type !== 'path')
    return g
  }
  // nothing else draws it: a fresh one is made and recorded, and the broken one goes
  const fixed = await run(breakIt(made.file), services, { op: 'diagram', name: 'Proposal', text })
  const freshId = diagramOf(fixed.file).iconComponent!
  assert.notEqual(freshId, brokenId)
  assert.ok(!fixed.file.design.components.some(c => c.id === brokenId))
  const node = byId(fixed.file, diagramOf(fixed.file).nodes.find(n => n.id === 'db')!.layer)
  assert.equal(compOf(fixed.file, node).id, freshId)
  assert.ok(compOf(fixed.file, node).root.children.some(l => l.type === 'path'))
  // an instance of it elsewhere keeps it
  const broken = breakIt(made.file)
  const placed = await run(broken, services, { op: 'add', type: 'instance', props: { name: 'Elsewhere', component: brokenId, x: 0, y: 0, w: 100, h: 40 } })
  const kept = await run(placed.file, services, { op: 'diagram', name: 'Proposal', text })
  assert.ok(kept.file.design.components.some(c => c.id === brokenId))
  assert.notEqual(diagramOf(kept.file).iconComponent, brokenId)
  // the component delete op refuses the one a diagram records, even with its node deleted by hand
  const gone = await run(made.file, services, { op: 'delete', layer: diagramOf(made.file).nodes.find(n => n.id === 'db')!.layer })
  await assert.rejects(
    applyDesignOp(gone.file, { op: 'component', action: 'delete', component: brokenId }, services),
    /A diagram draws its nodes with the component/
  )
})

test("reading drops a diagram's icon component that names no component, with a note", async () => {
  const { file, services } = await fresh()
  const made = await run(file, services, { op: 'diagram', name: 'Proposal', text: 'node db: Database icon database' })
  const kept: string[] = []
  const back = validateDesign(structuredClone(made.file.design), kept)
  assert.equal(back.artboards[0].diagrams![0].iconComponent, diagramOf(made.file).iconComponent)
  assert.deepEqual(kept, [])
  const bad = structuredClone(made.file.design)
  bad.artboards[0].diagrams![0].iconComponent = 'nope'
  const notes: string[] = []
  const read = validateDesign(bad, notes)
  assert.ok(!('iconComponent' in read.artboards[0].diagrams![0]))
  assert.ok(notes.some(n => /a diagram's icon component that isn't in the design \(dropped\)/.test(n)), notes.join('; '))
})

test('the layout thread ends after its idle time, and the next layout starts it again', async () => {
  const idle = layoutTiming.idleMs
  assert.equal(idle, 60_000)
  layoutTiming.idleMs = 50
  try {
    await layoutDiagram(busyGraph(3))
    assert.ok(layoutThreadAlive())
    await new Promise(r => setTimeout(r, 300))
    assert.equal(layoutThreadAlive(), false)
    const out = await layoutDiagram(busyGraph(4))
    assert.equal(out.children!.length, 4)
  } finally {
    layoutTiming.idleMs = idle
  }
})

test("an error ELK throws fails the layout with ELK's message, and the next layout works", async () => {
  const bad = { id: 'root', children: [{ id: 'n0', width: 10, height: 10 }], edges: [{ id: 'e0', sources: ['n0'], targets: ['missing'] }] }
  await assert.rejects(layoutDiagram(bad), (e: Error) => /missing/.test(e.message))
  const out = await layoutDiagram(busyGraph(3))
  assert.equal(out.children!.length, 3)
})
