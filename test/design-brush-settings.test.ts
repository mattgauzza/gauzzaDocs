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
