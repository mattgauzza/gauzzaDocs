import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DOMParser } from '@xmldom/xmldom'
import { fontsFor } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { designToSvg, type RenderOptions } from '../src/shared/design/render'
import { cleanSvg } from '../src/shared/design/svgClean'
import type { Layer } from '../src/shared/design/types'

type Group = Extract<Layer, { type: 'group' }>
const base = { visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 50,
  rotation: 0, scaleX: 1, scaleY: 1 } as const
const red = { ...base, type: 'rect', id: 'red', name: 'Red', fill: { type: 'color', color: '#ff0000' } } as const
const ellipse: Layer = { ...base, type: 'ellipse', id: 'fade', name: 'Fade',
  fill: { type: 'linear', angle: 0, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#000000' }] } }
const group = (props: Partial<Group> = {}): Group =>
  ({ ...base, type: 'group', id: 'masked', name: 'Masked', clip: true, children: [ellipse, red], ...props })

async function draw(g: Group, opts: Partial<RenderOptions> = {}): Promise<string> {
  const d = newDesign('100x50')
  d.artboards[0].background = null
  d.artboards[0].layers = [g]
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
