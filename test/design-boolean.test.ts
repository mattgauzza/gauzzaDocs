import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { booleanPaths, outlineOf } from '../src/shared/design/boolean'
import { fontsFor, type FontSource } from '../src/shared/design/fonts'
import { newDesign, walk } from '../src/shared/design/model'
import { parsePath, withoutArcs } from '../src/shared/design/path'
import type { Design, DesignFile, Layer } from '../src/shared/design/types'
import { describeOps } from '../src/shared/history/describe'
import { applyDesignOp } from '../src/shared/ops/design'
import type { AgentOp } from '../src/shared/types'
import { apply, corners, placeAll } from '../src/renderer/src/design/selection'

// Boolean operations (union, subtract, intersect, exclude) and clipping masks.

const liberation = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const fontsOf = (d: Design): Promise<FontSource> => fontsFor(d, {}, async () => liberation, liberation)
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

async function fresh(): Promise<{ file: DesignFile; services: { fonts: FontSource } }> {
  const design = newDesign('instagram')
  return { file: { design, assets: {} }, services: { fonts: await fontsOf(design) } }
}

async function run(file: DesignFile, services: { fonts?: FontSource }, ...ops: AgentOp[]) {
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
type PathLayer = Extract<Layer, { type: 'path' }>
const subpaths = (d: string) => parsePath(d).filter(s => s.c === 'M').length

test('union combines a brushed bottom line as filled ink and uses its stroke paint', async () => {
  const { file, services } = await fresh()
  const { file: prepared } = await run(file, services,
    { op: 'add', type: 'path', props: { name: 'Line', x: 10, y: 40, width: 100, height: 1, d: 'M0 0H100', fill: '#ff0000', stroke: '#123456', strokeWidth: 20 } },
    { op: 'add', type: 'rect', props: { name: 'Rect', x: 55, y: 39, width: 10, height: 2, fill: '#00ff00' } })
  prepared.design.brushes = [{ id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }]
  const line = prepared.design.artboards[0].layers[0] as PathLayer
  line.brush = 'taper'
  const r = await run(prepared, services, { op: 'boolean', layers: ['Line', 'Rect'], operation: 'union' })
  const result = byId(r.file, r.result.id) as PathLayer
  assert.equal(result.y, 30)
  assert.equal(result.height, 20)
  assert.deepEqual(result.fill, { type: 'color', color: '#123456' })
  assert.equal(result.stroke, null)
  assert.equal(result.strokeWidth, undefined)
})

test('union of a brushed bottom line with an along stroke gives a plain first-stop fill, never an along fill', async () => {
  const { file, services } = await fresh()
  const { file: prepared } = await run(file, services,
    { op: 'add', type: 'path', props: { name: 'Line', x: 10, y: 40, width: 100, height: 1, d: 'M0 0H100', stroke: { type: 'along', stops: [{ offset: 0, color: '#112233' }, { offset: 1, color: '#ddeeff' }] }, strokeWidth: 20 } },
    { op: 'add', type: 'rect', props: { name: 'Rect', x: 55, y: 39, width: 10, height: 2, fill: '#00ff00' } })
  prepared.design.brushes = [{ id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }]
  ;(prepared.design.artboards[0].layers[0] as PathLayer).brush = 'taper'
  const r = await run(prepared, services, { op: 'boolean', layers: ['Line', 'Rect'], operation: 'union' })
  assert.deepEqual((byId(r.file, r.result.id) as PathLayer).fill, { type: 'color', color: '#112233' })
})

test('a rejected art outline uses ordinary path geometry in a boolean', async () => {
  const { file, services } = await fresh()
  const { file: prepared } = await run(file, services,
    { op: 'add', type: 'path', props: { name: 'Path', width: 1, height: 1, d: 'M0 0H1', fill: '#ff0000', stroke: '#123456', strokeWidth: 20 } })
  const board = prepared.design.artboards[0]
  const layer = board.layers[0] as PathLayer
  const simple = outlineOf(prepared.design, board, layer, services.fonts)
  layer.d = 'M0 0H1'.repeat(20001)
  const ordinary = outlineOf(prepared.design, board, layer, services.fonts)
  prepared.design.brushes = [{ id: 'art', name: 'Art', kind: 'art', art: { d: 'M0 0H10V4H0Z', width: 10, height: 4 } }]
  layer.brush = 'art'
  assert.equal(outlineOf(prepared.design, board, layer, services.fonts), ordinary)
  layer.d = 'M0 0H1'
  assert.notEqual(outlineOf(prepared.design, board, layer, services.fonts), simple)
})

/** Whether a point on the artboard is inside a top-level path layer (its d is in its box, drawn at x, y). */
let testScope: Promise<any> | null = null
/** One paper scope for this file's checks (its view removed, as booleanPaths removes its own). */
const scopeForTests = (): Promise<any> =>
  (testScope ??= import('paper/dist/paper-core.js').then(m => {
    const scope = new (m as any).default.PaperScope()
    scope.setup(new scope.Size(1, 1))
    scope.view.remove()
    return scope
  }))
async function inside(l: PathLayer, x: number, y: number): Promise<boolean> {
  const scope = await scopeForTests()
  scope.activate()
  const p = new scope.CompoundPath({ pathData: l.d, insert: false })
  return p.contains(new scope.Point(x - l.x, y - l.y))
}

/** A 100x100 rect at 0,0 and a circle of radius 40 centered at 100,50, on top. */
async function rectAndCircle() {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'R', x: 0, y: 0, width: 100, height: 100, fill: '#ff0000' } },
    { op: 'add', type: 'ellipse', props: { name: 'C', x: 60, y: 10, width: 80, height: 80, fill: '#00ff00' } }
  )
  return { file: r.file, services }
}

test('union of a rect and a circle is one path that keeps its curves, 140x100, in the rect\'s place and paint', async () => {
  const { file, services } = await rectAndCircle()
  const r = await run(file, services, { op: 'boolean', layers: ['R', 'C'], operation: 'union' })
  const top = r.file.design.artboards[0].layers
  assert.equal(top.length, 1)
  const l = byId(r.file, r.result.id) as PathLayer
  assert.equal(l.type, 'path')
  assert.match(l.d, /C/)
  assert.ok(Math.abs(l.x) < 0.01 && Math.abs(l.y) < 0.01, `${l.x},${l.y}`)
  assert.ok(Math.abs(l.width - 140) < 0.01, `width ${l.width}`)
  assert.ok(Math.abs(l.height - 100) < 0.01, `height ${l.height}`)
  assert.equal(l.name, 'R')
  assert.deepEqual(l.fill, { type: 'color', color: '#ff0000' })
  assert.ok(await inside(l, 130, 50))
  assert.ok(await inside(l, 10, 10))
})

test('subtract takes the circle\'s bite out of the rect', async () => {
  const { file, services } = await rectAndCircle()
  const r = await run(file, services, { op: 'boolean', layers: 'R,C', operation: 'subtract', name: 'Bitten' })
  const l = byId(r.file, r.result.id) as PathLayer
  assert.equal(l.name, 'Bitten')
  assert.equal(await inside(l, 95, 50), false)
  assert.equal(await inside(l, 10, 10), true)
  assert.ok(Math.abs(l.width - 100) < 0.01)
})

test('a ring unioned with a small rect keeps its hole', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    // outer square one way round, inner the other: a hole under the nonzero rule
    { op: 'add', type: 'path', props: { name: 'Ring', d: 'M0 0L200 0L200 200L0 200Z M50 50L50 150L150 150L150 50Z' } },
    { op: 'add', type: 'rect', props: { name: 'Tab', x: 180, y: 90, width: 40, height: 20 } },
    { op: 'boolean', layers: ['Ring', 'Tab'], operation: 'union' }
  )
  const l = byId(r.file, r.result.id) as PathLayer
  assert.equal(await inside(l, 100, 100), false, 'the hole stays a hole')
  assert.equal(await inside(l, 25, 25), true)
  assert.equal(await inside(l, 215, 100), true, 'the tab is part of it')
})

/** The drawn box of points on the artboard. */
const extent = (pts: [number, number][]) => {
  const xs = pts.map(p => p[0])
  const ys = pts.map(p => p[1])
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

/**
 * Rects A (turned by `turn`) and B (turned 45) in a group G given `groupProps` (with `apart`, B stays outside G, on top,
 * and a third rect C holds G's shape), then unioned: the result stays in G, unturned, and its drawn bounds match the
 * rects' drawn corners to 0.5 px.
 */
async function combinesWhereDrawn(turn: number, groupProps: Record<string, unknown>, apart = false) {
  const { file, services } = await fresh()
  const g = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 100, y: 100, width: 100, height: 50, rotation: turn } },
    ...(apart ? [{ op: 'add', type: 'rect', props: { name: 'C', x: 300, y: 300, width: 40, height: 40 } } as AgentOp] : []),
    { op: 'group', layers: apart ? ['A', 'C'] : ['A'], name: 'G' },
    { op: 'set', layer: 'G', props: groupProps },
    { op: 'add', type: 'rect', props: { name: 'B', x: 160, y: 140, width: 100, height: 50, rotation: 45 } },
    ...(apart ? [] : [{ op: 'move', layer: 'B', to: { parent: 'G' } } as AgentOp])
  )
  const ids = all(g.file).filter(l => l.name === 'A' || l.name === 'B').map(l => l.id)
  const want = extent(placeAll(g.file.design.artboards[0].layers).filter(p => ids.includes(p.layer.id)).flatMap(corners))
  const r = await run(g.file, services, { op: 'boolean', layers: ['A', 'B'], operation: 'union' })
  const l = byId(r.file, r.result.id) as PathLayer
  const group = r.file.design.artboards[0].layers[0]
  assert.equal(group.type, 'group')
  assert.ok((group as any).children.some((c: Layer) => c.id === l.id), 'the result stays in the group')
  assert.equal((group as any).children.length, apart ? 2 : 1)
  assert.equal(r.file.design.artboards[0].layers.length, 1, 'B is gone')
  assert.equal(l.rotation, 0)
  const placed = placeAll(r.file.design.artboards[0].layers).find(p => p.layer.id === l.id)!
  const ends = withoutArcs(parsePath(l.d)).filter(s => s.c !== 'Z')
  const got = extent(ends.map(s => apply(placed.matrix, [s.v[s.v.length - 2] + l.x, s.v[s.v.length - 1] + l.y])))
  for (const k of ['x0', 'y0', 'x1', 'y1'] as const) assert.ok(Math.abs(got[k] - want[k]) <= 0.5, `${k}: ${got[k]} vs ${want[k]}`)
}

test('rects rotated 45 in a group rotated 30 combine where they were drawn', () => combinesWhereDrawn(45, { rotation: 30 }))

test('shapes in a flipped group (scaleX -1) combine where they were drawn', () => combinesWhereDrawn(20, { scaleX: -1 }))

test('a shape in a flipped group and one outside it combine where they were drawn, into the group', () =>
  combinesWhereDrawn(20, { scaleX: -1 }, true))

test('a shape in a rotated group and one outside it combine where they were drawn, into the group', () =>
  combinesWhereDrawn(45, { rotation: 30 }, true))

test('booleans leave paper with no focused view, so pointer moves in the window cost nothing', async () => {
  await booleanPaths('union', ['M0 0L10 0L10 10Z', 'M5 0L15 0L15 10Z'])
  const paper = ((await import('paper/dist/paper-core.js')) as any).default
  assert.equal(paper.View._focused, null)
})

test('intersect of shapes that don\'t overlap is refused in plain words, and nothing changes', async () => {
  const { file, services } = await fresh()
  const f = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'A', x: 0, y: 0, width: 50, height: 50 } },
    { op: 'add', type: 'rect', props: { name: 'B', x: 200, y: 200, width: 50, height: 50 } }
  )
  const before = JSON.stringify(f.file.design)
  await assert.rejects(applyDesignOp(f.file, { op: 'boolean', layers: ['A', 'B'], operation: 'intersect' }, services), {
    message: "These shapes don't overlap, so nothing is left."
  })
  assert.equal(JSON.stringify(f.file.design), before)
  // exclude of shapes apart keeps both (only an empty result is refused): two subpaths in one layer
  const ex = await applyDesignOp(f.file, { op: 'boolean', layers: ['A', 'B'], operation: 'exclude' }, services)
  assert.equal(subpaths((byId(ex.file!, (ex.result as any).id) as PathLayer).d), 2)
  // exclude of two identical shapes leaves nothing
  const same = await run(f.file, services, { op: 'set', layer: 'B', props: { x: 0, y: 0 } })
  await assert.rejects(applyDesignOp(same.file, { op: 'boolean', layers: ['A', 'B'], operation: 'exclude' }, services), {
    message: 'These shapes cover each other exactly, so nothing is left.'
  })
})

test('subtracting a shape that covers the bottom one is refused', async () => {
  const { file, services } = await fresh()
  const f = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'Small', x: 10, y: 10, width: 20, height: 20 } },
    { op: 'add', type: 'rect', props: { name: 'Big', x: 0, y: 0, width: 100, height: 100 } }
  )
  await assert.rejects(applyDesignOp(f.file, { op: 'boolean', layers: ['Small', 'Big'], operation: 'subtract' }, services), {
    message: 'Nothing is left once the shapes on top are taken away.'
  })
})

test('shapes that touch along an edge union into one contour', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'L', x: 0, y: 0, width: 100, height: 100 } },
    { op: 'add', type: 'rect', props: { name: 'Rt', x: 100, y: 0, width: 100, height: 100 } },
    { op: 'boolean', layers: ['L', 'Rt'], operation: 'union' }
  )
  const l = byId(r.file, r.result.id) as PathLayer
  assert.equal(subpaths(l.d), 1, l.d)
  assert.ok(Math.abs(l.width - 200) < 0.01)
})

test('text subtracted from a rect leaves letter-shaped holes', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'Plate', x: 0, y: 0, width: 300, height: 120 } },
    { op: 'add', type: 'text', props: { name: 'Word', x: 20, y: 10, text: 'HO', size: 80 } },
    { op: 'boolean', layers: ['Plate', 'Word'], operation: 'subtract' }
  )
  const l = byId(r.file, r.result.id) as PathLayer
  assert.ok(subpaths(l.d) > 1, l.d)
  assert.equal(all(r.file).length, 1)
})

test('only rectangles, ellipses, paths and text can be combined, and two or more of them', async () => {
  const { file, services } = await fresh()
  const f = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'R', x: 0, y: 0, width: 50, height: 50 } },
    { op: 'add', type: 'image', props: { name: 'Photo', data: `data:image/png;base64,${PNG_1x1}`, x: 10, y: 10, width: 50, height: 50 } }
  )
  await assert.rejects(applyDesignOp(f.file, { op: 'boolean', layers: ['R', 'Photo'], operation: 'union' }, services), {
    message: "Photo can't be combined: only rectangles, ellipses, paths and text can."
  })
  await assert.rejects(applyDesignOp(f.file, { op: 'boolean', layers: ['R'], operation: 'union' }, services), {
    message: 'Pick two or more shapes for a boolean.'
  })
})

test('booleanPaths works bottom to top and gives nothing for nothing left', async () => {
  const a = 'M0 0L100 0L100 100L0 100Z'
  const b = 'M50 0L150 0L150 100L50 100Z'
  const c = 'M90 0L200 0L200 100L90 100Z'
  assert.equal(await booleanPaths('intersect', [a, 'M300 300L310 300L310 310Z']), '')
  const sub = await booleanPaths('subtract', [a, b, c])
  assert.match(sub, /^M/)
  const box = (d: string) => {
    const xs = parsePath(d).flatMap(s => (s.c === 'Z' ? [] : [s.v[s.v.length - 2]]))
    return [Math.min(...xs), Math.max(...xs)]
  }
  assert.deepEqual(box(sub), [0, 50])
  assert.deepEqual(box(await booleanPaths('union', [a, b, c])), [0, 200])
  assert.deepEqual(box(await booleanPaths('intersect', [a, b, c])), [90, 100])
})

test('mask groups siblings with the bottom one as the mask, and unmask releases it', async () => {
  const { file, services } = await fresh()
  const f = await run(
    file, services,
    { op: 'add', type: 'ellipse', props: { name: 'Circle', x: 0, y: 0, width: 100, height: 100 } },
    { op: 'add', type: 'image', props: { name: 'Photo', data: `data:image/png;base64,${PNG_1x1}`, x: 0, y: 0, width: 200, height: 200 } }
  )
  const m = await run(f.file, services, { op: 'mask', layers: ['Photo', 'Circle'] })
  const g = byId(m.file, m.result.id) as Layer & { type: 'group' }
  assert.equal(g.type, 'group')
  assert.equal(g.clip, true)
  assert.deepEqual(g.children.map(c => c.name), ['Circle', 'Photo'])
  const u = await run(m.file, services, { op: 'unmask', layer: g.id })
  assert.equal(u.result.id, g.id)
  assert.ok(!(byId(u.file, g.id) as any).clip)
  await assert.rejects(applyDesignOp(f.file, { op: 'mask', layers: ['Photo'] }, services), {
    message: 'Pick two or more layers: the bottom one becomes the mask.'
  })
})

test('outlineOf rounds each corner by its own radius, as the renderer draws it', async () => {
  const { file, services } = await fresh()
  const f = await run(file, services, { op: 'add', type: 'rect', props: { name: 'R', x: 0, y: 0, width: 100, height: 100, radius: [50, 0, 0, 0] } })
  const board = f.file.design.artboards[0]
  const d = outlineOf(f.file.design, board, byId(f.file, f.result.ids[0]), services.fonts)
  const shape = { d, x: 0, y: 0 } as PathLayer
  assert.equal(await inside(shape, 5, 5), false, 'the round top left corner')
  assert.equal(await inside(shape, 95, 5), true, 'the square top right corner')
  assert.equal(await inside(shape, 5, 95), true, 'the square bottom left corner')
  // a union with a shape that only meets it keeps the round corner
  const u = await run(
    f.file, services,
    { op: 'add', type: 'rect', props: { name: 'S', x: 100, y: 0, width: 50, height: 50 } },
    { op: 'boolean', layers: ['R', 'S'], operation: 'union' }
  )
  const out = byId(u.file, u.result.id) as PathLayer
  assert.equal(await inside(out, 5, 5), false)
  assert.equal(await inside(out, 120, 20), true)
})

test('history names the ops in plain words', () => {
  assert.equal(describeOps(['boolean'], 'design'), 'Combined shapes')
  assert.equal(describeOps(['mask'], 'design'), 'Masked layers')
  assert.equal(describeOps(['unmask'], 'design'), 'Released a mask')
})

test('borders never change a boolean, and the result takes the bottom layer\'s stroke look (R19)', async () => {
  const { file, services } = await fresh()
  const stroked = { stroke: '#0000ff', strokeWidth: 10, strokeAlign: 'outside', cap: 'round', join: 'bevel', dash: [4, 2] }
  const r = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'R', x: 0, y: 0, width: 100, height: 100, fill: '#ff0000', ...stroked } },
    { op: 'add', type: 'ellipse', props: { name: 'C', x: 60, y: 10, width: 80, height: 80, fill: '#00ff00', stroke: '#000000', strokeWidth: 30, cap: 'square' } },
    { op: 'boolean', layers: ['R', 'C'], operation: 'union' }
  )
  const l = byId(r.file, r.result.id)
  // the same box as without borders
  assert.ok(Math.abs(l.width - 140) < 0.01 && Math.abs(l.height - 100) < 0.01, `${l.width}x${l.height}`)
  assert.ok(Math.abs(l.x) < 0.01 && Math.abs(l.y) < 0.01, `${l.x},${l.y}`)
  assert.deepEqual(
    [l.stroke, l.strokeWidth, l.strokeAlign, l.cap, l.join, l.dash],
    [{ type: 'color', color: '#0000ff' }, 10, 'outside', 'round', 'bevel', [4, 2]]
  )
  // a bottom layer without them leaves them out
  const plain = await run(
    file, services,
    { op: 'add', type: 'rect', props: { name: 'R', x: 0, y: 0, width: 100, height: 100 } },
    { op: 'add', type: 'ellipse', props: { name: 'C', x: 60, y: 10, width: 80, height: 80, strokeAlign: 'inside', cap: 'round' } },
    { op: 'boolean', layers: ['R', 'C'], operation: 'union' }
  )
  const p = byId(plain.file, plain.result.id)
  assert.deepEqual([p.strokeAlign, p.cap, p.join], [undefined, undefined, undefined])
})

test('an underlined text combines with its rule: wider than the glyph alone (R27)', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'text', props: { name: 'Plain', x: 0, y: 0, text: 'a', size: 80, mode: 'point' } },
    { op: 'add', type: 'text', props: { name: 'Rule', x: 0, y: 0, text: 'a', size: 80, mode: 'point', underline: true } }
  )
  const width = (name: string): number => {
    const l = all(r.file).find(x => x.name === name)!
    const d = outlineOf(r.file.design, r.file.design.artboards[0], l, services.fonts)
    const xs = (d.match(/-?\d*\.?\d+/g) ?? []).map(Number).filter((_, i) => i % 2 === 0)
    return Math.max(...xs) - Math.min(...xs)
  }
  assert.ok(width('Rule') > width('Plain') + 1)
})

test('text along a path combines as it is drawn: down a vertical path it is taller than wide (R28)', async () => {
  const { file, services } = await fresh()
  const r = await run(
    file, services,
    { op: 'add', type: 'text', props: { name: 'T', x: 0, y: 0, text: 'Hello', size: 20, onPath: { d: 'M0 0L0 200' } } }
  )
  const l = all(r.file)[0]
  const segs = withoutArcs(parsePath(outlineOf(r.file.design, r.file.design.artboards[0], l, services.fonts)))
  const xs = segs.flatMap(s => s.v.filter((_, i) => i % 2 === 0))
  const ys = segs.flatMap(s => s.v.filter((_, i) => i % 2 === 1))
  const w = Math.max(...xs) - Math.min(...xs)
  const h = Math.max(...ys) - Math.min(...ys)
  assert.ok(h > w * 2, `${w} x ${h}`)
})
