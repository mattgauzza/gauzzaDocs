import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { BrushDef, DesignFile } from '../src/shared/design/types'
import { designToSvg } from '../src/shared/design/render'
import { applyDesignOp } from '../src/shared/ops/design'
import type { OpServices } from '../src/shared/ops/types'
import type { AgentOp } from '../src/shared/types'

// This file has its own app data folder: the test runner runs files side by side, and the brush library tests empty the shared one.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-library-brush-ops-'))
process.env.GAUZZADOCS_HOME = home
const { installPackBrushes, listLibraryEntries } = await import('../src/core/design/brushLibrary')
after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const filbert: BrushDef = {
  id: 'oil-filbert', name: 'Oil filbert', kind: 'art',
  art: { d: 'M0 5L50 0L100 5L50 10Z', width: 100, height: 10, variants: [{ d: 'M0 5L50 1L100 5L50 9Z', width: 100, height: 10 }] }
}
const pack = { id: 'oil', name: 'Oil pack', version: '1.0.0', source: 'local' as const }
before(() => installPackBrushes(pack, [filbert]))
const servicesFrom = async (): Promise<OpServices> => {
  const byId = new Map((await listLibraryEntries()).map(({ def }) => [def.id, def]))
  return { libraryBrush: id => byId.get(id) }
}
const fresh = (): DesignFile => ({ design: newDesign('instagram'), assets: {} })
const stroke = (brush: string): AgentOp => ({ op: 'add', type: 'path', props: { d: 'M0 0L100 0', stroke: '#000000', strokeWidth: 8, brush } })

test('a stroke naming a library brush copies it into the design', async () => {
  const services = await servicesFrom()
  const r = await applyDesignOp(fresh(), stroke('oil-filbert'), services)
  assert.deepEqual(r.file!.design.brushes, [filbert])
  const board = r.file!.design.artboards[0]
  assert.equal((board.layers[0] as { brush?: string }).brush, 'oil-filbert')
  // it draws from the copy as it would from the library definition (art and variants included)
  const svg = (f: DesignFile) => designToSvg(f.design, f.design.artboards[0].id, { mode: 'export', assets: {}, fonts: {} as never })
  const reference = { ...r.file!, design: { ...r.file!.design, brushes: [structuredClone(filbert)] } }
  assert.equal(svg(r.file!), svg(reference))
  // setting a brush on an existing layer copies it too
  const plain = await applyDesignOp(fresh(), { op: 'add', type: 'path', props: { d: 'M0 0L100 0', stroke: '#000000', strokeWidth: 8 } })
  const id = (plain.result as { id?: string; ids?: string[] }).id ?? (plain.result as { ids: string[] }).ids[0]
  const set = await applyDesignOp(plain.file!, { op: 'set', layer: id, props: { brush: 'oil-filbert' } }, services)
  assert.deepEqual(set.file!.design.brushes, [filbert])
})

test('a design brush with the same id wins over the library', async () => {
  const services = await servicesFrom()
  const mine: BrushDef = { id: 'oil-filbert', name: 'My filbert', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  const file = fresh()
  file.design.brushes = [mine]
  const r = await applyDesignOp(file, stroke('oil-filbert'), services)
  assert.deepEqual((r.file?.design ?? file.design).brushes, [mine])
})

test('streamed strokes can use a pack brush by id', async () => {
  const services = await servicesFrom()
  // a stream line is one op or an atomic array, which the editor applies as an apply batch
  const r = await applyDesignOp(fresh(), { op: 'apply', ops: [stroke('oil-filbert'), stroke('oil-filbert')] }, services)
  assert.deepEqual(r.file!.design.brushes, [filbert])
  assert.equal(r.file!.design.artboards[0].layers.length, 2)
})

test('pasting a style with a library brush id copies the brush into the design', async () => {
  const services = await servicesFrom()
  const added = await applyDesignOp(fresh(), { op: 'add', type: 'path', props: { d: 'M0 0L100 0', stroke: '#000000', strokeWidth: 8 } })
  const r = await applyDesignOp(added.file!, { op: 'pasteStyle', layers: 'Path 1', style: { brush: 'oil-filbert', strokeWidth: 4 } }, services)
  assert.deepEqual(r.file!.design.brushes, [filbert])
  assert.equal((r.file!.design.artboards[0].layers[0] as { brush?: string }).brush, 'oil-filbert')
})

test('an id that is nowhere still fails with the current message', async () => {
  const services = await servicesFrom()
  await assert.rejects(applyDesignOp(fresh(), stroke('nowhere'), services), /No brush "nowhere"\. Brushes: taper, /)
  await assert.rejects(applyDesignOp(fresh(), stroke('oil-filbert')), /No brush "oil-filbert"/)
})

test('needsLibraryRefresh asks for a read only for an id nobody has loaded', async () => {
  const { needsLibraryRefresh, strokeBrushIds } = await import('../src/shared/ops/brushIds')
  const design = newDesign('instagram')
  design.brushes = [{ ...filbert, id: 'mine' }]
  const set = (brush: string): AgentOp => ({ op: 'set', layer: 'a', props: { brush } })
  assert.equal(needsLibraryRefresh(design, set('taper'), []), false, 'built in')
  assert.equal(needsLibraryRefresh(design, set('mine'), []), false, 'in the design')
  assert.equal(needsLibraryRefresh(design, set('none'), []), false, 'clearing a brush')
  assert.equal(needsLibraryRefresh(design, set('oil-filbert'), ['oil-filbert']), false, 'already loaded')
  assert.equal(needsLibraryRefresh(design, set('oil-filbert'), []), true, 'not loaded yet')
  assert.equal(needsLibraryRefresh(design, { op: 'add', type: 'rect' }, []), false, 'no brush named')
  assert.equal(needsLibraryRefresh(design, { op: 'apply', ops: [{ op: 'add', type: 'path', props: { brush: 'new-one' } }] }, []), true, 'inside a batch')
  const paste: AgentOp = { op: 'pasteStyle', layers: 'a', style: { brush: 'oil-filbert' } }
  assert.equal(needsLibraryRefresh(design, paste, []), true, 'a pasted style names a brush')
  assert.equal(needsLibraryRefresh(design, paste, ['oil-filbert']), false)
  assert.equal(needsLibraryRefresh(design, { op: 'pasteStyle', layers: 'a', style: { brushDef: 'oil-filbert' } }, []), true, 'brushDef as an id')
  assert.deepEqual([...strokeBrushIds({ op: 'brush', action: 'add', def: { id: 'x', brush: 'y' } })], [], 'a brush op names no stroke brush')
})
