import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { BUILTIN_BRUSHES } from '../src/shared/design/brushes'
import { fontsFor } from '../src/shared/design/fonts'
import { refreshKit } from '../src/shared/design/kit'
import { newDesign } from '../src/shared/design/model'
import { designToSvg } from '../src/shared/design/render'
import type { DesignFile, Layer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'

const base = {
  x: 0, y: 0, width: 80, height: 40, rotation: 0, scaleX: 1, scaleY: 1,
  visible: true, locked: false, opacity: 1, blend: 'normal'
} as const

const marker = BUILTIN_BRUSHES.find(brush => brush.id === 'marker')!
const blank = (): DesignFile => ({ design: newDesign('120x100'), assets: {} })

async function fixture(brushId: string) {
  const kit = blank()
  const path: Layer = {
    ...base, id: 'stroke', name: 'Stroke', type: 'path', d: 'M0 0L8 4',
    stroke: { type: 'color', color: '#123456' }, strokeWidth: 8, brush: brushId
  }
  kit.design.components.push({
    id: 'swatch', name: 'Swatch',
    root: { ...base, id: 'swatch-root', name: 'Swatch', type: 'group', children: [path] }
  })
  const { file } = await applyDesignOp(kit, { op: 'add', type: 'instance', props: { component: 'Swatch' }, x: 0, y: 0 })
  assert.ok(file)
  return file
}

async function place(target: DesignFile, kit: DesignFile): Promise<DesignFile> {
  const { file } = await applyDesignOp(target, { op: 'kit', action: 'place', component: 'Swatch', x: 0, y: 0 }, { kit })
  assert.ok(file)
  return file
}

async function renderedPaths(file: DesignFile): Promise<string[]> {
  const fallback = await readFile('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf')
  const fonts = await fontsFor(file.design, file.assets, async () => fallback, fallback)
  const svg = designToSvg(file.design, file.design.artboards[0].id, { fonts, assets: file.assets, mode: 'export' })
  return svg.match(/<path\b[^>]*>/g) ?? []
}

for (const brushId of ['marker', 'custom-pen']) {
  test(`kit placement renders the source's plain stroke when ${brushId} has no source definition`, async () => {
    const kit = await fixture(brushId)
    const target = blank()
    if (brushId === 'custom-pen') target.design.brushes = [{ ...marker, id: brushId, name: 'Local pen' }]
    const source = await renderedPaths(kit)
    assert.equal(source.length, 1)
    assert.match(source[0], /stroke="#123456"/)
    assert.deepEqual(await renderedPaths(await place(target, kit)), source)
  })

  test(`kit refresh renders the source's plain stroke after removing the ${brushId} definition`, async () => {
    const kit = await fixture(brushId)
    kit.design.brushes = [{ ...marker, id: brushId }]
    const target = blank()
    if (brushId === 'custom-pen') target.design.brushes = [{ ...marker, id: brushId, name: 'Local pen' }]
    const placed = await place(target, kit)
    const brushed = await renderedPaths(kit)
    assert.equal(brushed.length, 1)
    assert.match(brushed[0], /fill="#123456"/)
    assert.deepEqual(await renderedPaths(placed), brushed)

    delete kit.design.brushes
    const source = await renderedPaths(kit)
    assert.equal(source.length, 1)
    assert.match(source[0], /stroke="#123456"/)
    const refreshed = refreshKit(placed, kit)
    assert.equal(refreshed.changed, true)
    assert.deepEqual(await renderedPaths(refreshed.file), source)
    assert.equal(refreshKit(refreshed.file, kit).changed, false)
  })
}
