import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COMPACT_STALE, COMPACT_SUMMARY, type CompactEntry, type CompactReport, type PixelRect, boardFingerprint, compactEntries, compactLine,
  largestChange, pixelRect, quietTiming, safeSubset, scanHidden, steadyTiming
} from '../src/shared/design/compact'
import { momentsFor } from '../src/renderer/src/look/compactRun'
import { newDesign, walk } from '../src/shared/design/model'
import type { Artboard, Design, DesignFile, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import { isReadOp } from '../src/shared/ops/readOps'

// ---------- designs made by hand ----------

const base = (id: string, extra: Partial<Layer> = {}): Layer =>
  ({
    id, name: id, type: 'rect', visible: true, locked: false, opacity: 1, blend: 'normal',
    x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1, fill: { type: 'color', color: '#000000' }, ...extra
  }) as Layer
const group = (id: string, children: Layer[], extra: Partial<Layer> = {}): Layer =>
  base(id, { type: 'group', children, fill: undefined, ...extra } as Partial<Layer>)

function designOf(layers: Layer[], more: Partial<Artboard> = {}): DesignFile {
  const design: Design = newDesign('instagram')
  design.artboards[0] = { ...design.artboards[0], layers, ...more }
  return { design, assets: {} }
}
const boardId = (f: DesignFile): string => f.design.artboards[0].id
const ids = (f: DesignFile): string[] => {
  const out: string[] = []
  walk(f.design.artboards[0].layers, l => void out.push(l.id))
  return out
}
const entryOf = (es: CompactEntry[], id: string): CompactEntry => {
  const e = es.find(x => x.id === id)
  assert.ok(e, `no entry ${id}`)
  return e
}
async function compact(f: DesignFile, remove: string[], fingerprint = boardFingerprint(f.design.artboards[0])) {
  return applyDesignOp(f, { op: 'compact', ids: remove, fingerprint })
}

// ---------- Task 1: the rules and the op ----------

test('every leaf is listed bottom first, and only layers in the scope are candidates', () => {
  const f = designOf([group('G', [base('a'), base('b')]), base('c')])
  const all = compactEntries(f.design, boardId(f))
  assert.deepEqual(all.map(e => e.id), ['a', 'b', 'c'])
  assert.ok(all.every(e => e.candidate && e.coverer))
  const inG = compactEntries(f.design, boardId(f), { layer: 'G' })
  assert.deepEqual(inG.map(e => [e.id, e.candidate, e.coverer]), [['a', true, true], ['b', true, true], ['c', false, true]])
  const listed = compactEntries(f.design, boardId(f), { ids: ['b'] })
  assert.deepEqual(listed.filter(e => e.candidate).map(e => e.id), ['b'])
})

test('hidden, locked, moving, instance, connector, mask and connector-end layers are never candidates', () => {
  const f = designOf([
    base('hidden', { visible: false }),
    base('locked', { locked: true }),
    base('moving', { timing: { start: 0, tracks: [{ prop: 'x', keys: [{ at: 0, value: 0 }, { at: 1, value: 50 }] }] } }),
    base('rising', { timing: { start: 1, in: 'rise' } }),
    group('timedGroup', [base('inTimed')], { timing: { start: 1 } }),
    base('inst', { type: 'instance', component: 'c1', overrides: {} } as Partial<Layer>),
    base('end'),
    base('conn', { type: 'connector', from: { layer: 'end' }, to: { layer: 'plain' }, route: 'straight' } as Partial<Layer>),
    group('masked', [base('mask'), base('inside')], { clip: true } as Partial<Layer>),
    group('lockedGroup', [base('inLocked')], { locked: true }),
    group('blurredGroup', [base('inBlurred')], { blur: 4 }),
    base('plain')
  ])
  const es = compactEntries(f.design, boardId(f))
  for (const id of ['hidden', 'locked', 'moving', 'rising', 'inTimed', 'inst', 'conn', 'end', 'plain', 'mask', 'inLocked', 'inBlurred']) {
    // 'plain' is a connector's end too
    assert.equal(entryOf(es, id).candidate, false, id)
  }
  assert.equal(entryOf(es, 'inside').candidate, true)
})

test('a layer timed only to come, go or fade may be removed, since its ink still is the most it ever shows', () => {
  const f = designOf([
    base('always', { timing: { start: 0 } }),
    base('window', { timing: { start: 1, end: 3 } }),
    base('fading', { timing: { start: 2, in: 'fade', out: 'fade' } }),
    group('steadyGroup', [base('inSteady')], { timing: {} })
  ])
  const es = compactEntries(f.design, boardId(f))
  for (const id of ['always', 'window', 'fading', 'inSteady']) assert.equal(entryOf(es, id).candidate, true, id)
  assert.equal(quietTiming({ start: 1, in: 'pop' }), false)
  assert.equal(quietTiming({ text: { by: 'word', effect: 'fade' } }), false)
  assert.equal(steadyTiming({ start: 0 }), true)
  assert.equal(steadyTiming({ start: -1 }), true)
  for (const t of [{ start: 0.5 }, { end: 9 }, { in: 'fade' }, { out: 'fade' }]) assert.equal(steadyTiming(t), false, JSON.stringify(t))
})

test('translucent, multiply, blurred, fading, leaving or moving layers, and layers in a clipped or translucent group, never cover', () => {
  const f = designOf([
    base('half', { opacity: 0.5 }),
    base('multiply', { blend: 'multiply' }),
    base('blurred', { blur: 2 }),
    base('late', { timing: { start: 1 } }),
    base('moves', { timing: { tracks: [{ prop: 'y', keys: [{ at: 0, value: 0 }, { at: 2, value: 9 }] }] } }),
    base('leaves', { timing: { start: 0, end: 4 } }),
    base('fadesIn', { timing: { start: 0, in: 'fade' } }),
    base('always', { timing: { start: 0 } }),
    group('clipped', [base('m'), base('inClip')], { clip: true } as Partial<Layer>),
    group('faint', [base('inFaint')], { opacity: 0.9 }),
    group('shadowed', [base('inShadow')], { shadow: { x: 1, y: 1, blur: 2, color: '#000' } }),
    base('hiddenOne', { visible: false }),
    base('locked', { locked: true }),
    base('solid')
  ])
  const es = compactEntries(f.design, boardId(f))
  for (const id of ['half', 'multiply', 'blurred', 'moves', 'leaves', 'fadesIn', 'm', 'inClip', 'inFaint', 'inShadow', 'hiddenOne']) {
    assert.equal(entryOf(es, id).coverer, false, id)
  }
  // locked layers still draw, so they still cover
  assert.equal(entryOf(es, 'locked').coverer, true)
  assert.equal(entryOf(es, 'solid').coverer, true)
  // there from the first moment to the last, still: as good as untimed
  assert.equal(entryOf(es, 'always').coverer, true)
  assert.equal(entryOf(es, 'always').from, undefined)
  // one that comes later to stay covers from then on
  assert.deepEqual(entryOf(es, 'late'), { id: 'late', candidate: true, coverer: true, from: 1 })
})

test('a layer a diagram names is never a candidate', () => {
  const f = designOf([group('D', [base('n1'), base('n2'), base('link')]), base('free')], {
    diagrams: [{
      name: 'flow', direction: 'right', spacing: 40, nodeComponent: 'c', layer: 'D',
      nodes: [{ id: 'a', layer: 'n1' }, { id: 'b', layer: 'n2' }], links: [{ from: 'a', to: 'b', layer: 'link' }], containers: []
    }]
  })
  const es = compactEntries(f.design, boardId(f))
  for (const id of ['n1', 'n2', 'link']) assert.equal(entryOf(es, id).candidate, false, id)
  assert.equal(entryOf(es, 'free').candidate, true)
})

test('compact deletes the listed candidates as one change and removes groups it emptied', async () => {
  const f = designOf([
    group('G', [base('a'), base('b')]),
    group('T', [base('t1')], { timing: { start: 1, in: 'rise' } }),
    group('C', [base('cm'), base('c1')], { clip: true } as Partial<Layer>),
    group('Outer', [group('Inner', [base('i1')]), base('o1')]),
    base('top')
  ])
  const r = await compact(f, ['a', 'b', 'c1', 'i1', 'o1'])
  const res = r.result as { removed: string[]; groups: string[]; skipped: string[] }
  assert.deepEqual(new Set(res.removed), new Set(['a', 'b', 'c1', 'i1', 'o1']))
  assert.deepEqual(new Set(res.groups), new Set(['G', 'Inner', 'Outer']))
  assert.deepEqual(res.skipped, [])
  assert.equal(r.summary, COMPACT_SUMMARY(5))
  assert.equal(COMPACT_SUMMARY(1), 'Compacted: removed 1 hidden layer')
  // the clipping group keeps its mask; a timed group stays even when its child is listed (t1 isn't a candidate)
  assert.deepEqual(ids(r.file!), ['T', 't1', 'C', 'cm', 'top'])
  // the input design is untouched
  assert.equal(ids(f).length, 13)
})

test('compact keeps a clipping group and its mask when it removes everything the mask clips', async () => {
  const f = designOf([group('C', [base('cm'), base('c1'), base('c2')], { clip: true } as Partial<Layer>), base('top')])
  const r = await compact(f, ['c1', 'c2'])
  assert.deepEqual(ids(r.file!), ['C', 'cm', 'top'])
})

test('compact skips ids that are no longer candidates', async () => {
  const f = designOf([base('a'), base('b'), base('top')])
  const locked = designOf([base('a', { locked: true }), base('b'), base('top')])
  // the scan ran on f; the person then locked a: a different board, so it is refused outright
  await assert.rejects(compact(locked, ['a', 'b'], boardFingerprint(f.design.artboards[0])), { message: COMPACT_STALE })
  // with the fingerprint of what it is now, a locked layer and a missing one are skipped and kept
  const r = await compact(locked, ['a', 'b', 'gone'])
  const res = r.result as { removed: string[]; skipped: string[] }
  assert.deepEqual(res.removed, ['b'])
  assert.deepEqual(res.skipped, ['a', 'gone'])
  assert.deepEqual(ids(r.file!), ['a', 'top'])
})

test('compact refuses a stale fingerprint and changes nothing', async () => {
  const f = designOf([base('a'), base('top')])
  const fp = boardFingerprint(f.design.artboards[0])
  // someone moved the cover while the scan ran: a is now visible
  const moved = await applyDesignOp(f, { op: 'set', layer: 'top', props: { x: 400 } })
  await assert.rejects(compact(moved.file!, ['a'], fp), { message: COMPACT_STALE })
  await assert.rejects(compact(f, ['a'], ''), /fingerprint/)
  assert.deepEqual(ids(moved.file!), ['a', 'top'])
})

test('compact with nothing left to remove changes nothing', async () => {
  const f = designOf([base('a', { locked: true }), base('top')])
  const r = await compact(f, ['a'])
  assert.equal(r.file, undefined)
  assert.deepEqual((r.result as { skipped: string[] }).skipped, ['a'])
})

test('compact is a write op', () => {
  assert.equal(isReadOp({ op: 'compact' }), false)
})

test('compact of thousands of layers in one list is quick', async () => {
  const many: Layer[] = []
  for (let i = 0; i < 12_000; i++) many.push(base(`s${i}`))
  const f = designOf([group('Paint', many)])
  const remove = many.filter((_, i) => i % 3 !== 2).map(l => l.id)
  const t = performance.now()
  const r = await compact(f, remove)
  const ms = performance.now() - t
  assert.equal((r.result as { removed: string[] }).removed.length, 8000)
  assert.equal(ids(r.file!).length, 1 + 4000)
  assert.ok(ms < 5000, `took ${ms} ms`)
})

// ---------- Task 2: the scan and the safe subset ----------

/** Ink for a rectangle: 255 inside, and 128 on a one-pixel rim when `soft`. */
function rectInk(of: Map<string, { r: PixelRect; soft?: boolean }>) {
  const calls: string[] = []
  const ink = async (id: string, rect: PixelRect): Promise<Uint8Array> => {
    calls.push(id)
    const shape = of.get(id)!
    const out = new Uint8Array(rect.w * rect.h)
    for (let y = 0; y < rect.h; y++) {
      for (let x = 0; x < rect.w; x++) {
        const gx = rect.x + x
        const gy = rect.y + y
        const s = shape.r
        const inside = gx >= s.x && gx < s.x + s.w && gy >= s.y && gy < s.y + s.h
        if (!inside) continue
        const rim = gx === s.x || gy === s.y || gx === s.x + s.w - 1 || gy === s.y + s.h - 1
        out[y * rect.w + x] = shape.soft && rim ? 128 : 255
      }
    }
    return out
  }
  return { ink, calls }
}
const size = { w: 100, h: 100 }
const both = (id: string): CompactEntry => ({ id, candidate: true, coverer: true })

test('a layer wholly under an opaque layer above is hidden; one above it is not', async () => {
  const shapes = new Map([['under', { r: { x: 10, y: 10, w: 10, h: 10 } }], ['cover', { r: { x: 0, y: 0, w: 50, h: 50 } }], ['over', { r: { x: 20, y: 20, w: 5, h: 5 } }]])
  const { ink } = rectInk(shapes)
  const rects = new Map([...shapes].map(([id, s]) => [id, s.r]))
  assert.deepEqual(await scanHidden([both('under'), both('cover'), both('over')], rects, size, ink), ['under'])
})

test('a covered layer whose antialiased edge peeks out is kept', async () => {
  // the stroke's soft rim is one pixel past the cover on the right
  const shapes = new Map([['stroke', { r: { x: 10, y: 10, w: 11, h: 10 }, soft: true }], ['cover', { r: { x: 10, y: 10, w: 10, h: 10 } }]])
  const { ink } = rectInk(shapes)
  const rects = new Map([...shapes].map(([id, s]) => [id, s.r]))
  assert.deepEqual(await scanHidden([both('stroke'), both('cover')], rects, size, ink), [])
  // and a cover with a soft rim covers only its solid inside
  const soft = new Map([['stroke', { r: { x: 10, y: 10, w: 10, h: 10 } }], ['cover', { r: { x: 10, y: 10, w: 10, h: 10 }, soft: true }]])
  const second = rectInk(soft)
  assert.deepEqual(await scanHidden([both('stroke'), both('cover')], new Map([...soft].map(([id, s]) => [id, s.r])), size, second.ink), [])
})

test('a non-coverer above covers nothing, and its own pixels are never drawn when it is not a candidate', async () => {
  const shapes = new Map([['under', { r: { x: 10, y: 10, w: 10, h: 10 } }], ['glass', { r: { x: 0, y: 0, w: 50, h: 50 } }]])
  const { ink, calls } = rectInk(shapes)
  const rects = new Map([...shapes].map(([id, s]) => [id, s.r]))
  const hidden = await scanHidden([both('under'), { id: 'glass', candidate: false, coverer: false }], rects, size, ink)
  assert.deepEqual(hidden, [])
  assert.deepEqual(calls, ['under'])
})

test('a layer two coverers cover together is hidden', async () => {
  const shapes = new Map([['under', { r: { x: 10, y: 10, w: 20, h: 10 } }], ['left', { r: { x: 0, y: 0, w: 20, h: 40 } }], ['right', { r: { x: 20, y: 0, w: 20, h: 40 } }]])
  const { ink } = rectInk(shapes)
  const rects = new Map([...shapes].map(([id, s]) => [id, s.r]))
  assert.deepEqual(await scanHidden([both('under'), both('left'), both('right')], rects, size, ink), ['under'])
})

/** `under` (opaque, 10x10) beneath `n` veils of one alpha, with `extra` more opaque layers stacked under it. */
async function underVeils(n: number, alpha: number, extra = 0, budget?: number): Promise<string[]> {
  const under = { x: 10, y: 10, w: 10, h: 10 }
  const veil = { x: 0, y: 0, w: 40, h: 40 }
  const opaque = new Map([['under', { r: under }], ...Array.from({ length: extra }, (_, i) => [`deep${i}`, { r: under }] as [string, { r: PixelRect }])])
  const ink = async (id: string, rect: PixelRect) =>
    opaque.has(id) ? rectInk(opaque).ink(id, rect) : new Uint8Array(rect.w * rect.h).fill(alpha)
  const rects = new Map<string, PixelRect>([
    ...[...opaque].map(([id, s]) => [id, s.r] as [string, PixelRect]), ...Array.from({ length: n }, (_, i) => [`v${i}`, veil] as [string, PixelRect])
  ])
  const entries = [
    ...Array.from({ length: extra }, (_, i) => both(`deep${extra - 1 - i}`)), both('under'),
    ...Array.from({ length: n }, (_, i) => ({ id: `v${i}`, candidate: false, coverer: true }))
  ]
  return scanHidden(entries, rects, size, ink, budget)
}

test('see-through coverers add up to cover once what shows through them is less than a level', async () => {
  // two veils at alpha 200 let 5% through: 12 levels of an opaque layer would show
  assert.deepEqual(await underVeils(2, 200), [])
  // six let 0.01% through: nobody could see it
  assert.deepEqual(await underVeils(6, 200), ['under'])
  // one at 254 lets 1 level through, which is within the budget; with no budget only opaque cover hides
  assert.deepEqual(await underVeils(1, 254), ['under'])
  assert.deepEqual(await underVeils(1, 254, 0, 0), [])
  assert.deepEqual(await underVeils(1, 255, 0, 0), ['under'])
})

test('what hidden layers could show adds up per pixel, so a stack under thin cover keeps all but the budget', async () => {
  // one level shows through: the first layer under spends the budget; under is going, so it covers nothing, and the
  // one beneath it would go past the budget
  assert.deepEqual(await underVeils(1, 254, 1), ['under'])
  // 55 levels show through: under stays, so it covers the one beneath it
  assert.deepEqual(await underVeils(1, 200, 1), ['deep0'])
})

test('in an animation, a stroke painted later covers only strokes painted no earlier: before it comes, they show', async () => {
  const shapes = new Map([['under', { r: { x: 10, y: 10, w: 10, h: 10 } }], ['cover', { r: { x: 0, y: 0, w: 50, h: 50 } }]])
  const { ink } = rectInk(shapes)
  const rects = new Map([...shapes].map(([id, s]) => [id, s.r]))
  const at = (under: number, cover: number) =>
    scanHidden([{ ...both('under'), from: under }, { ...both('cover'), from: cover }], rects, size, ink)
  // a painting replay: under is painted at 1s and shows until cover comes at 2s
  assert.deepEqual(await at(1, 2), [])
  // painted in the same frame, or under comes after cover: it never shows
  assert.deepEqual(await at(2, 2), ['under'])
  assert.deepEqual(await at(3, 2), ['under'])
  // an untimed layer shows from the start (and in the still drawing), so a late stroke never hides it
  assert.deepEqual(await at(0, 2), [])
})

test('a late stroke counts only its opaque pixels as cover', async () => {
  const under = { x: 10, y: 10, w: 10, h: 10 }
  const ink = async (id: string, rect: PixelRect) =>
    id === 'under' ? rectInk(new Map([['under', { r: under }]])).ink(id, rect) : new Uint8Array(rect.w * rect.h).fill(254)
  const rects = new Map<string, PixelRect>([['under', under], ['veil', { x: 0, y: 0, w: 40, h: 40 }]])
  assert.deepEqual(await scanHidden([{ ...both('under'), from: 3 }, { ...both('veil'), from: 2 }], rects, size, ink), [])
  assert.deepEqual(await scanHidden([{ ...both('under'), from: 3 }, both('veil')], rects, size, ink), ['under'])
})

test('largestChange counts color as it shows, times its alpha', () => {
  const px = (...v: number[]) => new Uint8Array(v)
  assert.equal(largestChange(px(10, 20, 30, 255), px(10, 20, 30, 255)), 0)
  assert.equal(largestChange(px(10, 20, 30, 255), px(12, 20, 30, 255)), 2)
  // a color change on a nearly clear pixel barely shows
  assert.ok(largestChange(px(0, 0, 0, 1), px(255, 0, 0, 1)) <= 1)
  assert.equal(largestChange(px(0, 0, 0, 0), px(0, 0, 0, 9)), 9)
  // past the limit it stops looking
  assert.ok(largestChange(px(0, 0, 0, 255, 0, 0, 0, 0), px(255, 0, 0, 255, 0, 0, 0, 255), 2) > 2)
})

test('the moments checked are when removed layers start and halfway through their fades, at most six', () => {
  const board = designOf([]).design.artboards[0]
  const timed = (timing: Layer['timing']) => base('x', { timing })
  assert.deepEqual(momentsFor(board, [base('a')]), [])
  assert.deepEqual(momentsFor(board, [timed({ start: 0 })]), [0])
  assert.deepEqual(momentsFor({ ...board, animation: { duration: 10 } } as Artboard, [timed({ start: 2, in: 'fade', out: 'fade', end: 6 })]), [0, 2, 2.25, 5.75])
  const many = Array.from({ length: 20 }, (_, i) => timed({ start: i }))
  const got = momentsFor({ ...board, animation: { duration: 30 } } as Artboard, many)
  assert.equal(got.length, 6)
  assert.equal(got[0], 0)
  assert.equal(got[5], 19)
})

test('a layer with an empty rect (all off the artboard) is hidden', async () => {
  const { ink, calls } = rectInk(new Map())
  const rects = new Map([['off', { x: 100, y: 0, w: 0, h: 10 }]])
  assert.deepEqual(await scanHidden([both('off')], rects, size, ink), ['off'])
  assert.deepEqual(calls, [])
})

test('a layer whose whole rectangle is covered is hidden without drawing its ink', async () => {
  const shapes = new Map([['a', { r: { x: 10, y: 10, w: 5, h: 5 } }], ['b', { r: { x: 12, y: 12, w: 5, h: 5 } }], ['cover', { r: { x: 0, y: 0, w: 50, h: 50 } }]])
  const { ink, calls } = rectInk(shapes)
  const rects = new Map([...shapes].map(([id, s]) => [id, s.r]))
  assert.deepEqual(await scanHidden([both('a'), both('b'), both('cover')], rects, size, ink), ['a', 'b'])
  assert.deepEqual(calls, ['cover'])
})

test('pixelRect rounds outward and clamps to the artboard', () => {
  assert.deepEqual(pixelRect({ x: 1.2, y: 2.7, w: 3.1, h: 1 }, 50, 50), { x: 2, y: 5, w: 7, h: 3 })
  assert.deepEqual(pixelRect({ x: -5, y: -5, w: 10, h: 10 }, 50, 50), { x: 0, y: 0, w: 10, h: 10 })
  assert.deepEqual(pixelRect({ x: 45, y: 0, w: 20, h: 60 }, 50, 50), { x: 90, y: 0, w: 10, h: 100 })
  assert.deepEqual(pixelRect({ x: 60, y: 0, w: 5, h: 5 }, 50, 50), { x: 100, y: 0, w: 0, h: 10 })
  assert.deepEqual(pixelRect({ x: NaN, y: 0, w: 5, h: 5 }, 50, 50), { x: 0, y: 0, w: 0, h: 0 })
})

test('safeSubset keeps only the layers that change the drawing', async () => {
  const all = Array.from({ length: 16 }, (_, i) => `l${i}`)
  all[11] = 'x'
  let calls = 0
  const got = await safeSubset(all, async remove => (calls++, !remove.includes('x')), 32)
  assert.deepEqual(got, all.filter(id => id !== 'x'))
  assert.ok(calls <= 32, `${calls} checks`)
  // nothing to narrow: one check
  calls = 0
  assert.deepEqual(await safeSubset(['a', 'b'], async () => (calls++, true)), ['a', 'b'])
  assert.equal(calls, 1)
})

test('safeSubset never returns a set same() did not approve', async () => {
  const all = Array.from({ length: 40 }, (_, i) => `l${i}`)
  const approved: string[][] = []
  let calls = 0
  const got = await safeSubset(all, async remove => {
    calls++
    const ok = !remove.includes('l3') && !remove.includes('l30')
    if (ok) approved.push(remove)
    return ok
  }, 3)
  assert.ok(calls <= 3)
  assert.ok(!got.length || approved.some(a => a.length === got.length && a.every((id, i) => id === got[i])))
  assert.ok(!got.includes('l3') && !got.includes('l30'))
})

test('the report reads as one line', () => {
  const r: CompactReport = { removed: 9412, kept: 0, layers: { before: 15853, after: 6441 }, fileBytes: { before: 1153434, after: 429916 }, memoryBytes: { before: 40055603, after: 14680064 }, change: 0, moments: [], dryRun: false }
  assert.equal(compactLine(r), 'Removed 9,412 of 15,853 layers that nothing showed of. File 1.10 MB -> 0.41 MB. Memory 38.2 MB -> 14.0 MB. The drawing compares identical.')
  assert.match(compactLine({ ...r, dryRun: true, kept: 3 }), /^Would remove 9,412 of 15,853 layers that nothing showed of, and kept 3 that showed after all\. File/)
  assert.match(compactLine({ ...r, change: 1 }), /MB\. No pixel changes by more than 1 of 255 levels\.$/)
  assert.match(compactLine({ ...r, change: 2, moments: [0, 1.5] }), /No pixel changes by more than 2 of 255 levels, still or at any of 2 moments of the animation\.$/)
  assert.equal(compactLine({ ...r, removed: 0 }), 'Nothing to remove: every layer shows.')
})
