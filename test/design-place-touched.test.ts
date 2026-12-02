import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { Artboard, Design, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { placeTouched, placedOn, touchedStats } from '../src/renderer/src/design/selection'

// Task 5c: an agent's edit flashes the layers it touched; placing them must not place every layer of a large artboard.

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const path = (id: string, i: number, more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'path', x: i % 50, y: Math.floor(i / 50) * 10, width: 9, height: 9, d: 'M0 0L9 9', stroke: { type: 'color', color: '#000000' }, ...more }) as Layer
const group = (id: string, children: Layer[], more: Partial<Layer> = {}): Layer =>
  ({ ...base, id, name: id, type: 'group', x: 0, y: 0, width: 100, height: 100, children, ...more }) as Layer

function designWith(n: number): Design {
  const d = newDesign('instagram')
  d.artboards[0].layers = [
    path('top', 1, { rotation: 20 }),
    group('g', [...Array.from({ length: n }, (_, i) => path(`p${i}`, i)), group('inner', [path('deep', 3, { scaleX: 2 })], { rotation: 15, locked: true })], { rotation: 10, visible: false }),
    group('h', [path('q', 4)])
  ]
  return d
}

/** The ids an op's result names (as the editor's flash finds them). */
function idsOf(result: unknown): string[] {
  const out = new Set<string>()
  const go = (v: unknown): void => {
    if (!v || typeof v !== 'object') return
    if (Array.isArray(v)) return v.forEach(go)
    const o = v as Record<string, unknown>
    if (typeof o.id === 'string') out.add(o.id)
    if (Array.isArray(o.ids)) for (const id of o.ids) if (typeof id === 'string') out.add(id)
    if (Array.isArray(o.results)) go(o.results)
  }
  go(result)
  return [...out]
}

test('the layers an edit touched are placed just as placing the whole artboard places them', async () => {
  let d = designWith(200)
  let seed = 3
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n }
  let added = 0
  for (let round = 0; round < 40; round++) {
    const ids = ['p1', 'p50', 'p150', 'deep', 'q', 'top', 'inner', 'g'].filter(id => JSON.stringify(d).includes(`"id":"${id}"`))
    const pick = () => ids[rnd(ids.length)]
    const kind = rnd(4)
    const op =
      kind === 0 ? { op: 'add', type: 'path', parent: ['g', 'inner', 'h'][rnd(3)], props: { name: `n${added++}`, x: rnd(300), y: rnd(300), w: 9, h: 9, d: 'M0 0L9 9', stroke: '#000000' } }
      : kind === 1 ? { op: 'set', layer: pick(), props: { x: rnd(300), rotation: rnd(90) } }
      : kind === 2 ? { op: 'move', layer: pick(), to: ['front', 'back', 'forward', 'backward'][rnd(4)] }
      : { op: 'set', layer: 'g', props: { rotation: rnd(45) } }
    const r = await applyDesignOp({ design: d, assets: {} }, op as never)
    if (!r.file) continue
    const before: Artboard = d.artboards[0]
    d = r.file.design
    const after = d.artboards[0]
    const touched = idsOf(r.result)
    const found = placeTouched(after, before, touched)
    const all = placedOn(after)
    for (const [id, p] of found) assert.deepEqual(p, all.get(id), `round ${round}: ${id}`)
    // a layer added or changed is in a part of the tree the edit made anew: found there
    if (kind !== 3) for (const id of touched) if (all.has(id) && kind === 0) assert.ok(found.has(id), `round ${round}: ${id} found`)
  }
})

test('placing what an edit touched in a long group looks only at what changed: the work does not grow with the group', async () => {
  const work = async (n: number) => {
    const d = designWith(n)
    const ops = Array.from({ length: 20 }, (_, i) => ({ op: 'add', type: 'path', parent: 'g', props: { name: `n${i}`, x: i, y: 1, w: 9, h: 9, d: 'M0 0L9 9', stroke: '#000000' } }))
    const r = await applyDesignOp({ design: d, assets: {} }, { op: 'apply', ops } as never)
    touchedStats.placed = 0
    const found = placeTouched(r.file!.design.artboards[0], d.artboards[0], idsOf(r.result))
    assert.equal(found.size, 20)
    return touchedStats.placed
  }
  const small = await work(500)
  assert.equal(await work(5000), small)
  assert.ok(small <= 25, String(small))
})
