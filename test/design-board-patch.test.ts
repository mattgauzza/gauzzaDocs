import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { type LayerPart, type RenderOptions, designToParts } from '../src/shared/design/render'
import { LayerReuse } from '../src/shared/design/reuse'
import type { Design, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { type PatchStep, increasingRun, matchStats, planPatch } from '../src/renderer/src/design/boardPatch'

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const rect = (id: string, x = 0, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'rect', x, y: 10, width: 20, height: 20, fill: { type: 'color', color: '#ff0000' }, ...more }) as Layer
const path = (id: string, i: number): Layer =>
  ({ ...base, id, name: id, type: 'path', x: i, y: 5, width: 9, height: 9, d: 'M0 0L9 9', stroke: { type: 'color', color: '#000000' } }) as Layer
const group = (id: string, children: Layer[], more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'group', x: 0, y: 0, width: 100, height: 100, children, ...more }) as Layer

function design(layers: Layer[]): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers = layers
  return d
}

async function drawer(d: Design) {
  const opts: RenderOptions = { fonts: await fontsOf(d), assets: {}, mode: 'raster', idPrefix: 'e1-', reuse: new LayerReuse() }
  return (x: Design) => designToParts(x, x.artboards[0].id, opts).layers
}

const part = (key: string, html = `<g id="l-${key}"></g>`, children?: LayerPart[]): LayerPart => ({ key, html, box: null, ...(children ? { children } : {}) })
const kinds = (steps: PatchStep[]) => steps.map(s => s.kind)

/**
 * The steps applied to a list of siblings, the way BoardSvg applies them to the DOM: removes first, then the next order,
 * an insert going after the item placed before it (or before the first survivor, or at the end). Gives the html left.
 */
function applied(prev: LayerPart[], steps: PatchStep[]): string[] {
  const items = prev.map(p => ({ key: p.key, html: p.html, children: p.children }))
  for (const s of steps) {
    if (s.kind !== 'remove') continue
    const at = items.findIndex(x => x.key === s.key)
    assert.ok(at >= 0, `remove of a missing ${s.key}`)
    items.splice(at, 1)
  }
  let last = -1
  for (const s of steps) {
    if (s.kind === 'remove') continue
    if (s.kind === 'insert') {
      const at = last >= 0 ? last + 1 : 0
      items.splice(at, 0, { key: s.key, html: s.html!, children: undefined })
      last = at
      continue
    }
    const at = items.findIndex(x => x.key === s.key)
    assert.ok(at >= 0, `${s.kind} of a missing ${s.key}`)
    // a kept item must come after the one placed before it, or the order is wrong
    assert.ok(at > last, `${s.key} kept out of order`)
    if (s.kind === 'replace') items[at] = { key: s.key, html: s.html!, children: undefined }
    last = at
  }
  assert.equal(last, items.length - 1, 'items left over after the last one placed')
  return items.map(x => x.html)
}

test('identical parts plan only keeps', () => {
  const parts = [part('a'), part('b'), part('c')]
  assert.deepEqual(kinds(planPatch(parts, parts)), ['keep', 'keep', 'keep'])
})

test('no previous parts plans inserts', () => {
  const parts = [part('a'), part('b')]
  assert.deepEqual(kinds(planPatch(null, parts)), ['insert', 'insert'])
})

test('one changed child inside a group plans descend then replace', async () => {
  const d = design([rect('r'), group('g', [path('p1', 1), path('p2', 2), path('p3', 3)]), rect('t', 40)])
  const draw = await drawer(d)
  const prev = draw(d)
  const r = await applyDesignOp({ design: d, assets: {} }, { op: 'set', layer: 'p2', props: { opacity: 0.5 } })
  const next = draw(r.file!.design)
  const steps = planPatch(prev, next)
  assert.deepEqual(kinds(steps), ['keep', 'descend', 'keep'])
  const g = steps[1]
  assert.equal(g.key, 'g')
  assert.deepEqual(kinds(g.steps!), ['keep', 'replace', 'keep'])
  assert.equal(g.steps![1].key, 'p2')
  assert.match(g.steps![1].html!, /opacity="0.5"/)
  assert.match(g.steps![1].html!, /^<g id="e1-l-p2"/)
})

test('an added top-level layer plans insert at its index', () => {
  const prev = [part('a'), part('b')]
  const next = [part('a'), part('n'), part('b')]
  const steps = planPatch(prev, next)
  assert.deepEqual(kinds(steps), ['keep', 'insert', 'keep'])
  assert.equal(steps[1].index, 1)
  assert.equal(steps[1].html, next[1].html)
  assert.deepEqual(applied(prev, steps), next.map(p => p.html))
  // first and last places too
  const first = [part('n'), part('a'), part('b')]
  assert.deepEqual(applied(prev, planPatch(prev, first)), first.map(p => p.html))
  const end = [part('a'), part('b'), part('n')]
  assert.deepEqual(applied(prev, planPatch(prev, end)), end.map(p => p.html))
})

test('a removed layer plans remove', () => {
  const prev = [part('a'), part('b'), part('c')]
  const next = [part('a'), part('c')]
  const steps = planPatch(prev, next)
  assert.deepEqual(steps.map(s => [s.kind, s.key]), [['remove', 'b'], ['keep', 'a'], ['keep', 'c']])
  assert.equal(steps[0].index, 1)
  assert.deepEqual(applied(prev, steps), next.map(p => p.html))
  assert.deepEqual(applied(prev, planPatch(prev, [])), [])
})

test('a reorder plans remove and insert, never a wrong keep', () => {
  const prev = ['a', 'b', 'c', 'd', 'e'].map(k => part(k))
  // the last to the front: only it moves
  const front = ['e', 'a', 'b', 'c', 'd'].map(k => part(k))
  const steps = planPatch(prev, front)
  assert.deepEqual(steps.filter(s => s.kind !== 'keep').map(s => [s.kind, s.key]), [['remove', 'e'], ['insert', 'e']])
  assert.deepEqual(applied(prev, steps), front.map(p => p.html))
  // a swap, a reversal and a shuffle all come out in order
  for (const order of [['a', 'c', 'b', 'd', 'e'], ['e', 'd', 'c', 'b', 'a'], ['c', 'e', 'a', 'd', 'b']]) {
    const next = order.map(k => part(k))
    assert.deepEqual(applied(prev, planPatch(prev, next)), next.map(p => p.html), order.join(''))
  }
})

test('undo to an older design plans replaces that restore its markup', async () => {
  const a = design([rect('r'), group('g', [path('p1', 1), path('p2', 2)]), rect('t', 40)])
  const draw = await drawer(a)
  const partsA = draw(a)
  const b = (await applyDesignOp({ design: a, assets: {} }, { op: 'set', layer: 'r', props: { opacity: 0.3 } })).file!.design
  const b2 = (await applyDesignOp({ design: b, assets: {} }, { op: 'set', layer: 'p1', props: { x: 7 } })).file!.design
  const partsB = draw(b2)
  const steps = planPatch(partsB, draw(a))
  assert.deepEqual(kinds(steps), ['replace', 'descend', 'keep'])
  assert.equal(steps[0].html, partsA[0].html)
  assert.deepEqual(kinds(steps[1].steps!), ['replace', 'keep'])
  assert.equal(steps[1].steps![0].html, partsA[1].children![0].html)
})

test('a group whose own markup changed is replaced whole', async () => {
  const d = design([group('g', [path('p1', 1), path('p2', 2)])])
  const draw = await drawer(d)
  const prev = draw(d)
  const r = await applyDesignOp({ design: d, assets: {} }, { op: 'set', layer: 'g', props: { opacity: 0.5 } })
  const steps = planPatch(prev, draw(r.file!.design))
  assert.deepEqual(kinds(steps), ['replace'])
  assert.match(steps[0].html!, /opacity="0.5"/)
})

test('a soft-mask group never patches its mask as a sibling of its layers', async () => {
  const masked = (more: Partial<Layer> = {}) =>
    design([group('g', [rect('m', 0, { width: 80, height: 80, ...more }), path('p1', 1), path('p2', 2)], { clip: true, maskMode: 'luminance' })])
  const d = masked()
  const draw = await drawer(d)
  const prev = draw(d)
  assert.equal(prev[0].children![0].key, 'm')
  // a changed mask replaces the whole group
  const steps = planPatch(prev, draw(masked({ opacity: 0.5 })))
  assert.deepEqual(kinds(steps), ['replace'])
  // a changed layer under the mask patches only the layers in the masked body, never the mask
  const r = await applyDesignOp({ design: d, assets: {} }, { op: 'set', layer: 'p2', props: { stroke: '#00ff00' } })
  const body = planPatch(prev, draw(r.file!.design))
  assert.deepEqual(kinds(body), ['descend'])
  assert.deepEqual(body[0].steps!.map(s => [s.kind, s.key]), [['keep', 'p1'], ['replace', 'p2']])
})

test('a hard clip group patches the layers inside its clip', async () => {
  const d = design([group('g', [rect('m'), path('p1', 1), path('p2', 2)], { clip: true })])
  const draw = await drawer(d)
  const prev = draw(d)
  const r = await applyDesignOp({ design: d, assets: {} }, { op: 'set', layer: 'p1', props: { opacity: 0.5 } })
  const steps = planPatch(prev, draw(r.file!.design))
  assert.deepEqual(kinds(steps), ['descend'])
  assert.deepEqual(steps[0].steps!.map(s => [s.kind, s.key]), [['replace', 'p1'], ['keep', 'p2']])
})

/** planPatch before Task 5c, for flat lists: every layer matched by key, then the longest run that keeps its order. */
function oldPlan(prev: LayerPart[], next: LayerPart[]): PatchStep[] {
  const keepOrSwap = (a: LayerPart, b: LayerPart, index: number): PatchStep =>
    a === b || a.html === b.html ? { kind: 'keep', key: b.key, index } : { kind: 'replace', key: b.key, index, html: b.html }
  if (prev.length === next.length && prev.every((p, i) => p.key === next[i].key)) return next.map((p, i) => keepOrSwap(prev[i], p, i))
  const prevAt = new Map<string, number>()
  prev.forEach((p, i) => prevAt.set(p.key, i))
  const from = next.map(p => prevAt.get(p.key) ?? -1)
  const stays = increasingRun(from)
  const staying = new Set<number>()
  for (const i of stays) staying.add(from[i])
  const steps: PatchStep[] = []
  prev.forEach((p, index) => { if (!staying.has(index)) steps.push({ kind: 'remove', key: p.key, index }) })
  const kept = new Set(stays)
  next.forEach((p, index) => steps.push(kept.has(index) ? keepOrSwap(prev[from[index]], p, index) : { kind: 'insert', key: p.key, index, html: p.html }))
  return steps
}

test('the plan is the same as matching every layer, for any reorder, insert, remove or change (Task 5c)', () => {
  let seed = 7
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
  for (let round = 0; round < 400; round++) {
    const prev = Array.from({ length: 1 + rnd(30) }, (_, i) => part(`k${i}`))
    let next = prev.slice()
    for (let e = rnd(4); e >= 0; e--) {
      const kind = rnd(5)
      const i = rnd(next.length + 1)
      if (kind === 0) next.splice(i, 0, part(`n${round}-${e}`))
      else if (kind === 1 && next.length > 1) next.splice(i % next.length, 1)
      else if (kind === 2 && next.length > 1) { const [m] = next.splice(i % next.length, 1); next.splice(rnd(next.length + 1), 0, m) }
      else if (kind === 3 && next.length) { const k = i % next.length; next[k] = part(next[k].key, `<g id="l-${next[k].key}" opacity="0.5"></g>`) }
      else next = next.map(p => p) // same objects, a new list
    }
    assert.deepEqual(planPatch(prev, next), oldPlan(prev, next), `round ${round}`)
    assert.deepEqual(applied(prev, planPatch(prev, next)), next.map(p => p.html))
  }
})

test('layers added to the end of a long group are matched alone: the work does not grow with the group (Task 5c)', () => {
  const work = (n: number) => {
    const kids = Array.from({ length: n }, (_, i) => part(`s${i}`, `<g id="l-s${i}"></g>`))
    const more = [...kids, ...Array.from({ length: 20 }, (_, i) => part(`t${i}`, `<g id="l-t${i}"></g>`))]
    const g = (ks: LayerPart[]) => part('g', `<g id="l-g">${ks.map(k => k.html).join('')}</g>`, ks)
    matchStats.looked = 0
    const steps = planPatch([g(kids)], [g(more)])
    assert.deepEqual(kinds(steps), ['descend'])
    assert.equal(steps[0].steps!.filter(s => s.kind === 'insert').length, 20)
    return matchStats.looked
  }
  assert.equal(work(1000), work(10000))
  assert.ok(work(10000) <= 20)
})
