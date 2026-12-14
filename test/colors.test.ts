import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gatherColors, hexToRgb, hsvToRgb, normalizeColor, parseHex, rgbToHsv, toHex } from '../src/shared/colors'

// The color picker's hex field and its Document colors row.

test('parseHex: six digits with or without #, any case, spaces ignored', () => {
  assert.equal(parseHex('#1F2A2E'), '#1f2a2e')
  assert.equal(parseHex('1f2a2e'), '#1f2a2e')
  assert.equal(parseHex('  #abcdef '), '#abcdef')
})

test('parseHex: the 3-digit short form doubles each digit', () => {
  assert.equal(parseHex('#f0a'), '#ff00aa')
  assert.equal(parseHex('abc'), '#aabbcc')
})

test('parseHex: alpha forms drop the alpha', () => {
  assert.equal(parseHex('#11223380'), '#112233')
  assert.equal(parseHex('#1238'), '#112233')
})

test('parseHex: anything else is null', () => {
  for (const bad of ['', '#', '#12', '#12345', '#1234567', 'ggg', '#12g', 'red', '#123456789']) assert.equal(parseHex(bad), null, bad)
})

test('hex, RGB and HSV round-trip', () => {
  assert.deepEqual(hexToRgb('#1f2a2e'), { r: 31, g: 42, b: 46 })
  assert.equal(toHex({ r: 31, g: 42, b: 46 }), '#1f2a2e')
  for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#1f2a2e', '#c27ba0', '#7f6000']) {
    assert.equal(toHex(hsvToRgb(rgbToHsv(hexToRgb(hex)!))), hex)
  }
  assert.deepEqual(rgbToHsv({ r: 255, g: 0, b: 0 }), { h: 0, s: 1, v: 1 })
})

test('normalizeColor: hex and rgb() read, transparent and unknown names skipped', () => {
  assert.equal(normalizeColor('#ABC'), '#aabbcc')
  assert.equal(normalizeColor('rgb(31, 42, 46)'), '#1f2a2e')
  assert.equal(normalizeColor('rgba(31,42,46,0.5)'), '#1f2a2e')
  assert.equal(normalizeColor('rgba(31,42,46,0)'), null)
  assert.equal(normalizeColor('#ff000000'), null)
  assert.equal(normalizeColor('transparent'), null)
  assert.equal(normalizeColor('var(--text)'), null)
  assert.equal(normalizeColor('white'), '#ffffff')
})

test('gatherColors: a document’s marks, most used first, each once', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [
        { type: 'text', text: 'a', marks: [{ type: 'textStyle', attrs: { color: '#123456' } }] },
        { type: 'text', text: 'b', marks: [{ type: 'highlight', attrs: { color: '#FFFF00' } }] }
      ] },
      { type: 'paragraph', content: [
        { type: 'text', text: 'c', marks: [{ type: 'highlight', attrs: { color: '#ffff00' } }] },
        { type: 'text', text: 'd', marks: [{ type: 'textStyle', attrs: { color: 'rgb(18, 52, 86)', fontSize: '12pt' } }] },
        { type: 'text', text: 'e', marks: [{ type: 'textStyle', attrs: { color: '#ff0000' } }] }
      ] }
    ]
  }
  // #123456 and #ffff00 both twice: the first seen leads
  assert.deepEqual(gatherColors(doc), ['#123456', '#ffff00', '#ff0000'])
})

test('gatherColors: workbook cell styles, deck shapes and design paints', () => {
  const workbook = { sheets: [{ name: 'S', cells: { A1: { v: 1, style: { color: '#ff0000', bg: '#00ff00' } }, B1: { v: 2, style: { bg: '#00ff00' } } } }] }
  assert.deepEqual(gatherColors(workbook), ['#00ff00', '#ff0000'])
  const deck = { theme: { text: '#202124', accent: '#4285f4', background: '#ffffff' }, slides: [{ elements: [{ type: 'shape', fill: '#4285F4', stroke: null }] }] }
  // a theme's `text` is not a color-named key (a design's text runs use it for words): the slides editor passes it apart
  assert.deepEqual(gatherColors(deck), ['#4285f4', '#ffffff'])
  const design = { layers: [{ fill: { type: 'color', color: '#11223380' } }, { fill: { type: 'linear', stops: [{ offset: 0, color: '#abc' }, { offset: 1, color: '#aabbcc00' }] } }] }
  assert.deepEqual(gatherColors(design), ['#112233', '#aabbcc'])
})

test('gatherColors: colors inside a style string count, other strings do not', () => {
  const html = { attrs: { style: 'color: #333; background-color: rgb(255, 0, 0); width: 10px', title: '#999999' } }
  assert.deepEqual(gatherColors(html), ['#333333', '#ff0000'])
})

test('gatherColors: limit caps the row and an empty file has none', () => {
  const many = { items: Array.from({ length: 30 }, (_, i) => ({ color: toHex({ r: i, g: 0, b: 0 }) })) }
  assert.equal(gatherColors(many, 10).length, 10)
  assert.deepEqual(gatherColors({ sheets: [] }), [])
  assert.deepEqual(gatherColors(null), [])
})
