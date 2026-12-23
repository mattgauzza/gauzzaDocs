import assert from 'node:assert/strict'
import { test } from 'node:test'
import zlib from 'node:zlib'
import { PAINT_NEEDS_EDITOR, type PaintJob, checkStrokes, paintSeed } from '../src/shared/design/paint'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'

/** A plain PNG of w by h (what the editor's paint service gives). */
function png(w: number, h: number, shade = 120): Uint8Array {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body) >>> 0)
    return Buffer.concat([len, body, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const rows = Buffer.alloc((w * 3 + 1) * h, shade)
  for (let y = 0; y < h; y++) rows[y * (w * 3 + 1)] = 0
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))
  ]))
}

const blank = (): DesignFile => ({ design: newDesign('instagram'), assets: {} })
const stroke = { points: [[10, 10], [60, 20, 0.9]], width: 12, color: '#336699' }

function painter(): { jobs: PaintJob[]; paint: (job: PaintJob) => Promise<Uint8Array> } {
  const jobs: PaintJob[] = []
  return { jobs, paint: async job => (jobs.push(job), png(job.width, job.height, 100 + jobs.length)) }
}

test('a paint op makes a paint layer the artboard\'s size, painted by the editor', async () => {
  const p = painter()
  const r = await applyDesignOp(blank(), { op: 'paint', props: { name: 'Sea', ground: '#7A6650' }, strokes: [stroke] }, { paint: p.paint })
  const layer = r.file!.design.artboards[0].layers.at(-1) as Layer & { type: 'paint' }
  assert.equal(layer.type, 'paint')
  assert.equal(layer.name, 'Sea')
  assert.deepEqual([layer.width, layer.height], [1080, 1080])
  assert.ok(r.file!.assets[layer.asset])
  assert.equal(p.jobs.length, 1)
  assert.equal(p.jobs[0].asset, null)
  assert.equal(p.jobs[0].ground, '#7a6650')
  assert.deepEqual([p.jobs[0].width, p.jobs[0].height], [1080, 1080])
  assert.deepEqual(r.result, { ids: [layer.id], strokes: 1, pixels: [1080, 1080], passes: [{ name: 'Strokes', strokes: 1 }] })
  assert.equal(layer.ground, '#7a6650')
})

test('painting on a paint layer hands the editor its picture, strokes in its own pixels', async () => {
  const p = painter()
  const made = await applyDesignOp(blank(), { op: 'paint', props: { name: 'Sky', x: 100, y: 50, width: 200, height: 100 } }, { paint: p.paint })
  const before = made.file!.design.artboards[0].layers.at(-1) as Layer & { type: 'paint' }
  const r = await applyDesignOp(made.file!, { op: 'paint', layer: 'Sky', strokes: [stroke, stroke] }, { paint: p.paint })
  const after = r.file!.design.artboards[0].layers.at(-1) as Layer & { type: 'paint' }
  assert.equal(after.id, before.id)
  assert.notEqual(after.asset, before.asset)
  assert.equal(p.jobs[1].asset, before.asset)
  assert.equal(p.jobs[1].bytes, made.file!.assets[before.asset])
  assert.deepEqual(p.jobs[1].strokes[0].points, [[-90, -40], [-40, -30, 0.9]])
  assert.equal(r.summary, 'painted 2 strokes on Sky')
  assert.ok(!(before.asset in r.file!.assets), 'the old picture is no longer held by the design (undo keeps it)')
})

test('painting needs the editor, and refuses what isn\'t a paint layer', async () => {
  await assert.rejects(applyDesignOp(blank(), { op: 'paint', props: {}, strokes: [stroke] }), { message: PAINT_NEEDS_EDITOR })
  const p = painter()
  const withRect = await applyDesignOp(blank(), { op: 'add', type: 'rect', props: { name: 'Box' } })
  await assert.rejects(applyDesignOp(withRect.file!, { op: 'paint', layer: 'Box', strokes: [stroke] }, { paint: p.paint }), /isn't a paint layer/)
  await assert.rejects(applyDesignOp(blank(), { op: 'paint', props: { width: 3000, height: 3000 } }, { paint: p.paint }), /at most/)
  assert.equal(p.jobs.length, 0)
})

test('strokes are checked field by field', () => {
  const fail = (m: string): Error => new Error(m)
  assert.deepEqual(checkStrokes([{ ...stroke, color: '#ABCDEF', body: 1.4 }], fail)[0], { ...stroke, color: '#abcdef', body: 1.4 })
  assert.throws(() => checkStrokes([{ ...stroke, brush: 'x' }], fail), /stroke 1: unknown field "brush"/)
  assert.throws(() => checkStrokes([{ ...stroke, points: [[1, 2]] }], fail), /at least two/)
  assert.throws(() => checkStrokes([{ ...stroke, points: [[1, 2, 3], [4, 5]] }], fail), /pressure runs 0 to 1/)
  assert.throws(() => checkStrokes([{ ...stroke, color: 'red' }], fail), /#rrggbb/)
  assert.throws(() => checkStrokes([{ ...stroke, body: 9 }], fail), /body runs 0 to 2.5/)
  assert.throws(() => checkStrokes([{ points: stroke.points, color: '#000000' }], fail), /needs width/)
  // tools, a double-loaded brush, washing, and painting with what's left on the brush
  const knife = checkStrokes([{ ...stroke, tool: 'knife', side: '#FF0000', wash: true, smear: 0.5, attack: 0.1, release: 0.3 }], fail)[0]
  assert.deepEqual([knife.tool, knife.side, knife.wash, knife.smear, knife.attack, knife.release], ['knife', '#ff0000', true, 0.5, 0.1, 0.3])
  assert.throws(() => checkStrokes([{ ...stroke, tool: 'sponge' }], fail), /tool is round, flat, filbert, knife/)
  assert.throws(() => checkStrokes([{ ...stroke, side: 'blue' }], fail), /side is a #rrggbb colour/)
  assert.throws(() => checkStrokes([{ ...stroke, wash: 'yes' }], fail), /wash is true or false/)
  assert.equal(checkStrokes([{ points: stroke.points, width: 10, dip: false }], fail)[0].dip, false)
  assert.throws(() => checkStrokes([{ points: stroke.points, width: 10 }], fail), /needs color/)
  // a point can say how far the brush is turned from square across the stroke
  assert.deepEqual(checkStrokes([{ ...stroke, points: [[1, 2, 0.5, 80], [4, 5, 0.6, -20]] }], fail)[0].points, [[1, 2, 0.5, 80], [4, 5, 0.6, -20]])
  assert.throws(() => checkStrokes([{ ...stroke, points: [[1, 2, 0.5, 120], [4, 5]] }], fail), /turn runs -90 to 90/)
  assert.throws(() => checkStrokes([{ ...stroke, points: [[1, 2, 0.5, 10, 1], [4, 5]] }], fail), /\[x, y, pressure, turn\]/)
})

test('a layer\'s weave seed is steady and never zero', () => {
  assert.equal(paintSeed('abc'), paintSeed('abc'))
  assert.notEqual(paintSeed('abc'), paintSeed('abd'))
  assert.ok(paintSeed('') > 0)
})

test('a paint layer keeps its strokes in passes, in its own pixels, each with its own seed', async () => {
  const p = painter()
  const made = await applyDesignOp(blank(), { op: 'paint', props: { name: 'Sea', x: 100, y: 50, width: 200, height: 100 } }, { paint: p.paint })
  const a = await applyDesignOp(made.file!, { op: 'paint', layer: 'Sea', pass: 'Block-in', strokes: [stroke, stroke] }, { paint: p.paint })
  const b = await applyDesignOp(a.file!, { op: 'paint', layer: 'Sea', pass: 'Details', strokes: [stroke] }, { paint: p.paint })
  const layer = b.file!.design.artboards[0].layers.at(-1) as Layer & { type: 'paint' }
  assert.deepEqual(layer.passes!.map(x => [x.name, x.strokes.length]), [['Block-in', 2], ['Details', 1]])
  const kept = layer.passes![0].strokes[0]
  assert.deepEqual(kept.points, [[-90, -40], [-40, -30, 0.9]])
  const seeds = layer.passes!.flatMap(x => x.strokes.map(s => s.seed))
  assert.equal(new Set(seeds).size, 3)
  // painting on: the editor is handed the strokes before these, to bring the wet paint back if it isn't kept
  assert.equal(p.jobs[2].history!.length, 2)
  assert.equal(p.jobs[2].fresh, false)
})

test('hiding, showing and deleting a pass paints the picture again from the strokes that show', async () => {
  const p = painter()
  let f = (await applyDesignOp(blank(), { op: 'paint', props: { name: 'Sea' } }, { paint: p.paint })).file!
  f = (await applyDesignOp(f, { op: 'paint', layer: 'Sea', pass: 'Block-in', strokes: [stroke, stroke] }, { paint: p.paint })).file!
  f = (await applyDesignOp(f, { op: 'paint', layer: 'Sea', pass: 'Details', strokes: [stroke] }, { paint: p.paint })).file!
  const hid = await applyDesignOp(f, { op: 'paint', layer: 'Sea', pass: 'Block-in', visible: false }, { paint: p.paint })
  assert.equal(hid.summary, 'hid pass Block-in Sea')
  const job = p.jobs.at(-1)!
  assert.equal(job.fresh, true)
  assert.equal(job.asset, null)
  assert.equal(job.strokes.length, 1)
  await assert.rejects(applyDesignOp(hid.file!, { op: 'paint', layer: 'Sea', pass: 'Block-in', strokes: [stroke] }, { paint: p.paint }), /hidden/)
  const shown = await applyDesignOp(hid.file!, { op: 'paint', layer: 'Sea', pass: 'Block-in', visible: true }, { paint: p.paint })
  assert.equal(p.jobs.at(-1)!.strokes.length, 3)
  const gone = await applyDesignOp(shown.file!, { op: 'paint', layer: 'Sea', pass: 'Details', delete: true }, { paint: p.paint })
  const layer = gone.file!.design.artboards[0].layers.at(-1) as Layer & { type: 'paint' }
  assert.deepEqual(layer.passes!.map(x => x.name), ['Block-in'])
  assert.equal(p.jobs.at(-1)!.strokes.length, 2)
  await assert.rejects(applyDesignOp(gone.file!, { op: 'paint', layer: 'Sea', pass: 'Nope', delete: true }, { paint: p.paint }), /no pass "Nope"/)
})
