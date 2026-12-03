import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-brush-settings-home-'))
process.env.GAUZZADOCS_HOME = home
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const { BUILTIN_BRUSHES, KIND_FIELDS, checkBrush } = await import('../src/shared/design/brushes')
const { editedBrush, takesBristle, takesLoad } = await import('../src/renderer/src/design/brushEdit')
const { lighten, paintAs, paintTypeChoices } = await import('../src/renderer/src/design/gradient')
const { isLoaded } = await import('../src/renderer/src/design/loadedPreview')
type BrushDef = import('../src/shared/design/types').BrushDef

const builtin = (id: string): BrushDef => BUILTIN_BRUSHES.find(b => b.id === id)!

test('editedBrush: keeps the id and name, changes only what it is given, and leaves the original alone', () => {
  const def = builtin('bristle-curve')
  const next = editedBrush(def, { bristle: { density: 1.2 } })
  assert.equal(next.id, def.id)
  assert.equal(next.name, def.name)
  assert.deepEqual(next.bristle, { density: 1.2 })
  assert.equal(def.bristle, undefined)
  const again = editedBrush(next, { bristle: { edge: 0.8 }, load: { ridges: 0.5, grooves: 0.2 } })
  assert.deepEqual(again.bristle, { density: 1.2, edge: 0.8 })
  assert.deepEqual(again.load, { ridges: 0.5, grooves: 0.2 })
  assert.equal(checkBrush(again) && typeof checkBrush(again), 'object')
})

test('editedBrush: an edit with no change is a copy', () => {
  const def = builtin('ribbon')
  const next = editedBrush(def, {})
  assert.deepEqual(next, def)
  assert.notEqual(next, def)
})

test('the sliders follow KIND_FIELDS', () => {
  for (const def of BUILTIN_BRUSHES) {
    assert.equal(takesBristle(def), KIND_FIELDS.bristle.kinds.includes(def.kind))
    assert.equal(takesLoad(def), KIND_FIELDS.load.kinds.includes(def.kind))
  }
  assert.equal(takesBristle(builtin('bristle-curve')), true)
  assert.equal(takesBristle(builtin('bristle')), false)
  assert.equal(takesLoad(builtin('bristle')), false)
  assert.equal(takesLoad(builtin('soft-edge')), false)
  assert.equal(takesLoad(builtin('bristle-curve')), true)
})

test('isLoaded: a brush that takes a load and has ridges or grooves', () => {
  assert.equal(isLoaded({ ...builtin('ribbon'), load: { ridges: 0.4, grooves: 0 } }), true)
  assert.equal(isLoaded({ ...builtin('ribbon'), load: { ridges: 0, grooves: 0 } }), false)
  assert.equal(isLoaded(builtin('ribbon')), false)
})

test('paint types offered: Along only on a stroke of a path, line, rect or ellipse', () => {
  const names = (t: Parameters<typeof paintTypeChoices>[0], row: Parameters<typeof paintTypeChoices>[1]) => paintTypeChoices(t, row).map(([v]) => v)
  for (const t of ['path', 'line', 'rect', 'ellipse'] as const) {
    assert.deepEqual(names(t, 'stroke'), ['color', 'linear', 'radial', 'along'])
    assert.deepEqual(names(t, 'fill'), ['color', 'linear', 'radial'])
  }
  for (const t of ['text', 'group', 'image'] as const) assert.deepEqual(names(t, 'stroke'), ['color', 'linear', 'radial'])
  assert.deepEqual(names('text', 'text'), ['color', 'linear', 'radial'])
  assert.deepEqual(paintTypeChoices('path', 'stroke').at(-1), ['along', 'Along'])
})

test('Along default stops: the color at 0 and the color lightened 40% at 1', () => {
  assert.deepEqual(paintAs({ type: 'color', color: '#000000' }, 'along', '#112233'), {
    type: 'along', stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#666666' }]
  })
  assert.equal(lighten('#ff0000', 0.4), '#ff6666')
  assert.equal(lighten('#00000080', 0.4), '#66666680')
  // no paint starts from the fallback
  assert.deepEqual(paintAs(null, 'along', '#ffffff'), { type: 'along', stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#ffffff' }] })
})

test('switching to and from Along keeps the stops, and Along has no angle', () => {
  const stops = [{ offset: 0, color: '#ff0000' }, { offset: 0.5, color: '#00ff00' }, { offset: 1, color: '#0000ff' }]
  assert.deepEqual(paintAs({ type: 'linear', stops, angle: 30 }, 'along', '#000000'), { type: 'along', stops })
  assert.deepEqual(paintAs({ type: 'along', stops }, 'linear', '#000000'), { type: 'linear', stops, angle: 90 })
  assert.deepEqual(paintAs({ type: 'along', stops }, 'color', '#000000'), { type: 'color', color: '#ff0000' })
})

test('the Library preview of a loaded brush draws its ridges and grooves, in the page color', async () => {
  const { loadedPreviewSvg } = await import('../src/renderer/src/design/loadedPreview')
  const plain = builtin('ribbon')
  const d = 'M7 12C36 -1 83 25 113 12'
  const loaded = loadedPreviewSvg({ ...plain, id: 'wet', load: { ridges: 0.5, grooves: 0.5 } }, d, 10, 120, 24)
  const unloaded = loadedPreviewSvg({ ...plain, id: 'wet' }, d, 10, 120, 24)
  assert.match(loaded, /stroke="#ffffff"/)
  assert.match(loaded, /stroke="#000000"/)
  assert.ok(!/stroke="#ffffff"/.test(unloaded))
  assert.ok(loaded.includes('currentColor') && !loaded.includes('#000001'))
})

test('pencilBrush: keeps a listed brush or its edited copy, drops one no row has', async () => {
  const { pencilBrush } = await import('../src/renderer/src/design/layerRows')
  const rows = BUILTIN_BRUSHES.map(def => ({ def }))
  const listed = builtin('bristle-curve')
  assert.equal(pencilBrush(undefined, rows), undefined)
  assert.equal(pencilBrush({ ...listed }, rows), listed)
  const edited = editedBrush(listed, { bristle: { density: 1.4 } })
  assert.equal(pencilBrush(edited, rows), edited)
  const loaded = editedBrush(builtin('ribbon'), { load: { ridges: 0.5, grooves: 0 } })
  assert.equal(pencilBrush(loaded, rows), loaded)
  const gone = { ...listed, id: 'gone', name: 'Gone' }
  assert.equal(pencilBrush(gone, rows), undefined)
})

const B = { rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal' as const }
async function board() {
  const { newDesign } = await import('../src/shared/design/model')
  const d = newDesign('instagram')
  const stroke = { type: 'color', color: '#112233' }
  const path = (id: string) => ({ ...B, type: 'path', id, name: id, d: 'M0 0L100 0', x: 0, y: 0, width: 100, height: 10, fill: null, stroke, strokeWidth: 8 })
  d.artboards[0].layers = [path('a'), path('b')] as any
  return { design: d, assets: {} } as any
}

test('Pencil strokes with one edited copy share one brush carrying the edit', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  const { brushForDesign } = await import('../src/renderer/src/design/layerRows')
  let file = await board()
  const edited = editedBrush(builtin('bristle-curve'), { bristle: { density: 1.4 } })
  for (let i = 0; i < 2; i++) {
    const def = brushForDesign(file.design, edited)
    const r = await applyDesignOp(file, { op: 'add', type: 'path', props: { d: 'M0 0L50 50', stroke: { type: 'color', color: '#000000' }, strokeWidth: 6, brush: def } } as any, {})
    file = r.file ?? file
  }
  assert.equal(file.design.brushes.length, 1)
  assert.deepEqual(file.design.brushes[0].bristle, { density: 1.4 })
  const paths = file.design.artboards[0].layers.filter((l: any) => l.type === 'path' && l.brush)
  assert.equal(paths.length, 2)
  assert.ok(paths.every((l: any) => l.brush === file.design.brushes[0].id))
})

test('layer slider releases edit an unshared brush in place, and copy a shared one once', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  let file = await board()
  const set = async (layer: string, brush: unknown) => { file = (await applyDesignOp(file, { op: 'set', layer, props: { brush } } as any, {})).file ?? file }
  await set('a', 'bristle-curve')
  const brushes = () => file.design.brushes as any[]
  const layer = (id: string) => file.design.artboards[0].layers.find((l: any) => l.id === id) as any
  // the built-in's own id gets one copy; then the layer has a brush of its own
  const first = editedBrush(brushes()[0], { bristle: { density: 1.1 } })
  await set('a', first)
  const own = layer('a').brush
  const count = brushes().length
  for (const density of [1.2, 1.3, 1.4]) await set('a', editedBrush(brushes().find(b => b.id === own), { bristle: { density } }))
  assert.equal(brushes().length, count)
  assert.equal(layer('a').brush, own)
  assert.equal(brushes().find(b => b.id === own).bristle.density, 1.4)
  // another layer now shares it: an edit copies, and the other layer keeps the original
  await set('b', own)
  await set('a', editedBrush(brushes().find(b => b.id === own), { bristle: { density: 1.8 } }))
  assert.equal(brushes().length, count + 1)
  assert.equal(layer('b').brush, own)
  assert.notEqual(layer('a').brush, own)
  assert.equal(brushes().find(b => b.id === own).bristle.density, 1.4)
  assert.equal(brushes().find(b => b.id === layer('a').brush).bristle.density, 1.8)
})

test('a taper brush kept with a misplaced bristle field still edits through the slider op path', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  let file = await board()
  const taper = { ...builtin('taper'), id: 'mine', name: 'Mine', bristle: { density: 1 } } as any
  file.design.brushes = [taper]
  file.design.artboards[0].layers[0].brush = 'mine'
  const edited = editedBrush(taper, { load: { ridges: 0.5, grooves: 0.2 } })
  assert.equal((edited as any).bristle, undefined)
  const r = await applyDesignOp(file, { op: 'set', layer: 'a', props: { brush: edited } } as any, {})
  file = r.file ?? file
  assert.equal(file.design.brushes.length, 1)
  assert.deepEqual(file.design.brushes[0].load, { ridges: 0.5, grooves: 0.2 })
  assert.equal(file.design.brushes[0].bristle, undefined)
})

test('a copy made from an edited shared or built-in brush gets a name of its own', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  let file = await board()
  const set = async (layer: string, brush: unknown) => { file = (await applyDesignOp(file, { op: 'set', layer, props: { brush } } as any, {})).file ?? file }
  await set('a', 'taper')
  await set('a', editedBrush(builtin('taper'), { load: { ridges: 0.4, grooves: 0 } }))
  const names = () => (file.design.brushes as any[]).map(b => b.name)
  assert.equal(new Set(names()).size, names().length, names().join('|'))
  const own = file.design.artboards[0].layers[0].brush
  assert.notEqual(own, 'taper')
  const count = names().length
  await set('b', own)
  await set('a', editedBrush(file.design.brushes.find((b: any) => b.id === own), { load: { ridges: 0.9, grooves: 0 } }))
  assert.equal(file.design.brushes.length, count + 1)
  assert.equal(new Set(names()).size, names().length, names().join('|'))
})

test('pasting a loaded brush onto layers that share a brush leaves one brush for them all', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  let file = await board()
  const plain = { ...builtin('taper'), id: 'shared', name: 'Shared' } as any
  file.design.brushes = [plain]
  for (const l of file.design.artboards[0].layers) l.brush = 'shared'
  const loaded = editedBrush(plain, { load: { ridges: 0.6, grooves: 0.3 } })
  const r = await applyDesignOp(file, { op: 'pasteStyle', layers: 'a,b', style: { brushDef: loaded } } as any, {})
  file = r.file ?? file
  const ids = file.design.artboards[0].layers.map((l: any) => l.brush)
  assert.equal(ids[0], ids[1])
  const loadedDefs = file.design.brushes.filter((b: any) => b.load)
  assert.equal(loadedDefs.length, 1)
  assert.ok(file.design.brushes.length <= 2, JSON.stringify(file.design.brushes.map((b: any) => b.id)))
  assert.equal(file.design.brushes.find((b: any) => b.id === ids[0]).load.ridges, 0.6)
})
