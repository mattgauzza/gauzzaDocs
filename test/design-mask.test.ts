import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DOMParser } from '@xmldom/xmldom'
import { fontsFor } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { designToSvg, type RenderOptions } from '../src/shared/design/render'
import { cleanSvg } from '../src/shared/design/svgClean'
import { applyDesignOp } from '../src/shared/ops/design'
import type { Component, Layer } from '../src/shared/design/types'

type Group = Extract<Layer, { type: 'group' }>
const base = { visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 50,
  rotation: 0, scaleX: 1, scaleY: 1 } as const
const red = { ...base, type: 'rect', id: 'red', name: 'Red', fill: { type: 'color', color: '#ff0000' } } as const
const ellipse: Layer = { ...base, type: 'ellipse', id: 'fade', name: 'Fade',
  fill: { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] } }
const group = (props: Partial<Group> = {}): Group =>
  ({ ...base, type: 'group', id: 'masked', name: 'Masked', clip: true, children: [ellipse, red], ...props })

async function draw(g: Group, opts: Partial<RenderOptions> = {}, components: Component[] = []): Promise<string> {
  const d = newDesign('100x50')
  d.artboards[0].background = null
  d.artboards[0].layers = [g]
  d.components = components
  return designToSvg(d, d.artboards[0].id, { fonts: await fontsFor(d, {}, async () => null, readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf')), assets: {}, mode: 'export', ...opts })
}

const elements = (svg: string, tag: string) => Array.from(new DOMParser().parseFromString(svg, 'image/svg+xml').getElementsByTagName(tag))
const maskAttrs = (svg: string) => {
  const [mask] = elements(svg, 'mask')
  assert.ok(mask)
  return ['x', 'y', 'width', 'height'].map(k => Number(mask.getAttribute(k)))
}

test('a luminance mask draws its painted gradient and the SVG cleaner keeps the reference', async () => {
  const svg = await draw(group({ maskMode: 'luminance' }))
  for (const markup of [svg, cleanSvg(svg).svg]) {
    const masks = elements(markup, 'mask')
    assert.equal(masks.length, 1)
    const [mask] = masks
    assert.equal(mask.getAttribute('maskUnits'), 'userSpaceOnUse')
    const id = mask.getAttribute('id')
    assert.ok(id?.startsWith('m-masked-'))
    assert.ok(elements(markup, 'g').some(g => g.getAttribute('mask') === 'url(#' + id + ')'))
    assert.match(mask.getElementsByTagName('ellipse')[0].getAttribute('fill')!, /^url\(#g-fade-/)
    assert.equal(elements(markup, 'linearGradient').length, 1)
    assert.equal(elements(markup, 'feColorMatrix').length, 0)
  }
})

test('alpha is converted to white with the original alpha before inverting the opaque composite', async () => {
  const svg = cleanSvg(await draw(group({ maskMode: 'alpha', maskInvert: true }))).svg
  const [mask] = elements(svg, 'mask')
  assert.ok(mask)
  const inverted = mask.firstChild as unknown as Element
  const [background, alpha] = Array.from(inverted.childNodes).filter(n => n.nodeType === 1) as unknown as Element[]
  assert.equal(background.tagName, 'rect')
  assert.equal(background.getAttribute('fill'), '#000000')
  assert.deepEqual(['x', 'y', 'width', 'height'].map(k => background.getAttribute(k)), ['0', '0', '100', '50'])
  for (const [el, values] of [
    [alpha, '0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0'],
    [inverted, '-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0']
  ] as const) {
    const ref = el.getAttribute('filter')
    const filter = elements(svg, 'filter').find(f => ref === 'url(#' + f.getAttribute('id') + ')')
    assert.ok(filter)
    assert.equal(filter.getAttribute('color-interpolation-filters'), 'sRGB')
    assert.equal(filter.getElementsByTagName('feColorMatrix')[0].getAttribute('values'), values)
  }
})

test('the mask region includes nested transformed ink and effects in the masked group space', async () => {
  const leaf = { ...red, x: 220, y: 20, width: 10, height: 10, blur: 2 }
  const nested = group({ id: 'nested', clip: false, width: 100, height: 100, scaleX: 2, rotation: 90,
    children: [leaf] })
  // Leaf blur reaches 8 px. The resulting [212,238] x [12,38] scales about (50,50) then rotates to
  // [62,88] x [374,426]. Union with the ellipse at [0,100] x [0,50] yields [0,100] x [0,426].
  const svg = await draw(group({ maskMode: 'luminance', rotation: 45, children: [ellipse, nested] }))
  assert.deepEqual(maskAttrs(svg), [0, 0, 100, 426])
})

test('mask bounds follow the serialized pivot, rotation and scale of a nested group', async () => {
  const nested = group({ id: 'nested', clip: false, x: 0.004, y: 0.006, width: 10, height: 10,
    scaleX: 20.1234567, scaleY: 0.98765436, rotation: 90.000049,
    children: [{ ...red, x: 20, y: 2, width: 10, height: 10 }] })
  const svg = await draw(group({ maskMode: 'alpha', maskInvert: true, children: [ellipse, nested] }))
  assert.match(svg, /rotate\(90 5 5\.01\) translate\(5 5\.01\) scale\(20\.123457 0\.987654\) translate\(-5 -5\.01\)/)
  // The 90-degree rotation maps the far edges to x = 5 - (12 - 5.01) * 0.987654
  // and y = 5.01 + (30 - 5) * 20.123457. The mask rounds outward and includes the ellipse.
  assert.deepEqual(maskAttrs(svg), [-1.91, 0, 101.91, 508.1])
})

test('mask bounds follow the serialized placement of a component instance', async () => {
  const root = group({ id: 'root', clip: false, x: 0.0049, y: 0.004, width: 3.0000001, height: 10,
    children: [{ ...red, x: 40, y: 3, width: 10, height: 10 }] })
  const instance: Layer = { ...base, type: 'instance', id: 'instance', name: 'Instance', x: 0.006, width: 30.0000005,
    height: 10, component: 'component', overrides: {} }
  const svg = await draw(group({ maskMode: 'alpha', maskInvert: true, children: [ellipse, instance] }), {},
    [{ id: 'component', name: 'Component', root }])
  assert.match(svg, /translate\(0\.01 0\) scale\(10 1\) translate\(0 0\)/)
  assert.deepEqual(maskAttrs(svg), [0, 0, 500.01, 50])
})

test('stored missing-font outlines and their stroke and blur set mask and filter bounds', async () => {
  const text: Layer = { ...base, type: 'text', id: 'stored', name: 'Stored glyphs', mode: 'point', align: 'left', valign: 'top',
    x: 120.0049, y: 15.0051, width: 5, height: 5, blur: 2, strokeWidth: 10, stroke: { type: 'color', color: '#ff0000' },
    glyphs: 'M500 0H700V25H500Z', runs: [{ text: 'A', size: 12, font: { family: 'Missing', weight: 400, style: 'normal' } }] }
  const svg = await draw(group({ maskMode: 'alpha', maskInvert: true, children: [ellipse, text] }))
  assert.match(svg, /d="M500 0H700V25H500Z" transform="translate\(120 15\.01\)"/)
  // The outline ends at x=820. Centered miter stroke reach is 20 px, and effect reach for blur 2 is 8 px.
  assert.deepEqual(maskAttrs(svg), [0, -12.99, 848, 81])
  const glyphFilter = elements(svg, 'filter').find(f => f.getAttribute('id') === 'f-stored-1')
  assert.ok(glyphFilter)
  assert.equal(glyphFilter.getAttribute('x'), '592')
  assert.equal(glyphFilter.getAttribute('width'), '256')
})

test('two raster drawings have disjoint ids and their own mask references', async () => {
  const g = group({ maskMode: 'alpha', maskInvert: true })
  const a = await draw(g, { mode: 'raster', idPrefix: 'a-' })
  const b = await draw(g, { mode: 'raster', idPrefix: 'b-' })
  const ids = (svg: string) => elements(svg, '*').map(e => e.getAttribute('id')).filter(Boolean)
  assert.ok(ids(a).every(id => id!.startsWith('a-') && !ids(b).includes(id)))
  assert.ok(ids(b).every(id => id!.startsWith('b-')))
  assert.match(a, /mask="url\(#a-m-masked-/)
  assert.match(b, /mask="url\(#b-m-masked-/)
})

test('a mask group without a mode draws the exact legacy clipping SVG', async () => {
  const svg = await draw(group())
  assert.equal(svg, '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="100" height="50" viewBox="0 0 100 50"><g id="l-masked" data-name="Masked" inkscape:label="Masked" inkscape:groupmode="layer"><g id="l-fade" data-name="Fade" inkscape:label="Fade"><clipPath id="c-masked-1"><ellipse cx="50" cy="25" rx="50" ry="25"/></clipPath></g><g clip-path="url(#c-masked-1)"><g id="l-red" data-name="Red" inkscape:label="Red"><rect x="0" y="0" width="100" height="50" fill="#ff0000"/></g></g></g></svg>')
})

test('set switches a mask to brightness and clears soft keys when switching back to clip', async () => {
  const design = newDesign('100x50')
  design.artboards[0].layers = [group()]
  const changed = await applyDesignOp({ design, assets: {} }, { op: 'set', layer: 'masked', props: { maskInvert: true, maskMode: 'luminance' } })
  assert.ok(changed.file)
  const masked = changed.file.design.artboards[0].layers[0] as Group
  assert.equal(masked.maskMode, 'luminance')
  assert.equal(masked.maskInvert, true)
  const clipped = await applyDesignOp(changed.file, { op: 'set', layer: 'masked', props: { maskMode: 'clip' } })
  assert.ok(clipped.file)
  const layer = clipped.file.design.artboards[0].layers[0] as Group
  assert.equal(layer.clip, true)
  assert.equal('maskMode' in layer, false)
  assert.equal('maskInvert' in layer, false)
})

test('set rejects a mask mode on a plain group and inversion on a clip mask', async () => {
  const design = newDesign('100x50')
  design.artboards[0].layers = [group({ clip: undefined })]
  await assert.rejects(applyDesignOp({ design, assets: {} }, { op: 'set', layer: 'masked', props: { maskMode: 'luminance' } }),
    { message: 'maskMode needs a group that masks: use mask first' })
  design.artboards[0].layers = [group()]
  await assert.rejects(applyDesignOp({ design, assets: {} }, { op: 'set', layer: 'masked', props: { maskInvert: true } }),
    { message: 'Invert works on brightness and transparency masks.' })
})

test('mask creates an inverted transparency mask and unmask clears the mask keys', async () => {
  const design = newDesign('100x50')
  design.artboards[0].layers = [ellipse, red]
  const changed = await applyDesignOp({ design, assets: {} }, { op: 'mask', layers: ['red', 'fade'], mode: 'alpha', invert: true })
  assert.ok(changed.file)
  const masked = changed.file.design.artboards[0].layers[0] as Group
  assert.deepEqual([masked.clip, masked.maskMode, masked.maskInvert], [true, 'alpha', true])
  const released = await applyDesignOp(changed.file, { op: 'unmask', layer: masked.id })
  assert.ok(released.file)
  const layer = released.file.design.artboards[0].layers[0] as Group
  for (const key of ['clip', 'maskMode', 'maskInvert']) assert.equal(key in layer, false)
  assert.deepEqual(layer.children.map(l => l.id), ['fade', 'red'])
})
