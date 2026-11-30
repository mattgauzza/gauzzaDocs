import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { DOMParser, type Element } from '@xmldom/xmldom'
import * as animate from '../src/shared/design/animate'
import type { Box } from '../src/shared/design/geometry'
import { fontsFor } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { apply, parsePath, parseTransform, pathBounds } from '../src/shared/design/path'
import { designToSvg } from '../src/shared/design/render'
import { layoutText, textOutlines, textUnits } from '../src/shared/design/text'
import type { Layer, TextEffect, TextLayer } from '../src/shared/design/types'

const font = { family: 'Liberation Sans', weight: 400, style: 'normal' } as const
const sans = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
const bold = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Bold.ttf'))
const run = (text: string) => ({ text, font, size: 40 })

async function fixture(runs: TextLayer['runs'], extra: Partial<TextLayer> = {}) {
  const layer: TextLayer = {
    id: 'effect-text', name: 'Effect text', type: 'text', mode: 'box', align: 'left', valign: 'top',
    x: 37, y: 52, width: 300, height: 400, rotation: 0, scaleX: 1, scaleY: 1,
    opacity: 1, blend: 'normal', locked: false, visible: true, runs, ...extra
  }
  const design = newDesign('instagram')
  design.artboards[0].layers.push(layer)
  const fonts = await fontsFor(design, {}, async ref => ref.weight === 700 ? bold : sans, sans)
  return { design, layer, fonts }
}

const bounds = (d: string) => pathBounds(parsePath(d))

function assertBounds(actual: Box | null, expected: Box | null) {
  assert.ok(actual)
  assert.ok(expected)
  for (const key of ['x', 'y', 'w', 'h'] as const) {
    assert.ok(Math.abs(actual[key] - expected[key]) <= 0.5, key + ': ' + actual[key] + ' vs ' + expected[key])
  }
}

test('words keep reading order and original ink in layer coordinates', async () => {
  const { layer, fonts } = await fixture([run('Hello big world')])
  const units = textUnits(layer, fonts, 'word')
  assert.deepEqual(units.map(({ index, text }) => [index, text]), [[0, 'Hello'], [1, 'big'], [2, 'world']])
  assert.ok(units[0].box.x < units[1].box.x && units[1].box.x < units[2].box.x)
  for (const unit of units) assertBounds(unit.box, bounds(unit.d))
  assertBounds(bounds(units.map(unit => unit.d).join('')), bounds(textOutlines(layer, fonts)))
})

test('letters skip whitespace but preserve graphemes and displayed caps', async () => {
  const { layer, fonts } = await fixture([run('Hello big world')])
  assert.equal(textUnits(layer, fonts, 'letter').length, 13)
  layer.runs = [{ ...run('stra\u00dfe'), caps: true }]
  assert.deepEqual(textUnits(layer, fonts, 'letter').map(unit => unit.text), ['S', 'T', 'R', 'A', 'S', 'S', 'E'])
  layer.runs = [run('e'), run('\u0301 \ta')]
  assert.deepEqual(textUnits(layer, fonts, 'letter').map(unit => [unit.index, unit.text]), [[0, 'e'], [0, '\u0301'], [1, 'a']])
})

test('line units follow laid out lines, including blank lines', async () => {
  const { layer, fonts } = await fixture([run('The quick brown fox jumps over the lazy dog\n\nHello')])
  const lines = layoutText(layer, fonts).lines
  const units = textUnits(layer, fonts, 'line')
  assert.deepEqual(units.map(unit => unit.index), lines.map((_, i) => i))
  assert.equal(units[units.length - 2].d, '')
  assertBounds(bounds(units.map(unit => unit.d).join('')), bounds(textOutlines(layer, fonts)))
})

test('a word split between different paints retains one index', async () => {
  const { layer, fonts } = await fixture([run('A Hel'), { ...run('lo'), font: { ...font, weight: 700 } }, run(' again')])
  const units = textUnits(layer, fonts, 'word')
  assert.deepEqual(units.map(({ index, text, run }) => [index, text, run]), [
    [0, 'A', 0], [1, 'Hel', 0], [1, 'lo', 1], [2, 'again', 2]
  ])
  assertBounds(bounds(units.map(unit => unit.d).join('')), bounds(textOutlines(layer, fonts)))
})

test('a word broken by wrapping keeps its index on each line', async () => {
  const { layer, fonts } = await fixture([run('abcdef ghi')], { width: 60 })
  const units = textUnits(layer, fonts, 'word')
  assert.equal(units.filter(unit => unit.index === 0).map(unit => unit.text).join(''), 'abcdef')
  assert.ok(new Set(units.filter(unit => unit.index === 0).map(unit => unit.line)).size > 1)
})

test('decorations follow the advances of each word and omit its separating space', async () => {
  const { layer, fonts } = await fixture([{ ...run('Hi there'), underline: true, strike: true }])
  const units = textUnits(layer, fonts, 'word')
  const [first, second] = units.map(unit => parsePath(unit.d).filter(seg => seg.c === 'M').length)
  layer.runs = [run('Hi there')]
  const plain = textUnits(layer, fonts, 'word')
  assert.equal(first, parsePath(plain[0].d).filter(seg => seg.c === 'M').length + 2)
  assert.equal(second, parsePath(plain[1].d).filter(seg => seg.c === 'M').length + 2)
  assert.ok(units[0].box.x + units[0].box.w < units[1].box.x)
})

test('path units use the rotated, clipped glyphs drawn for override text', async () => {
  const { layer, fonts } = await fixture([run('unused')], { onPath: { d: 'M15 0L90 80' } })
  const units = textUnits(layer, fonts, 'letter', 'ABCD never visible')
  assert.deepEqual(units.map(unit => unit.text), ['A', 'B', 'C', 'D'])
  const override = { ...layer, runs: [run('ABCD never visible')] }
  assert.equal(units.map(unit => unit.d).join(''), textOutlines(override, fonts))
})

test('reordered marks stay with their graphemes around a noncontiguous ligature', async () => {
  const source = '\u0633\u064e\u0644\u064e\u0627\u0645'
  const { layer, fonts } = await fixture([run(source)])
  const glyph = (codePoints: number[], height: number) => ({
    codePoints,
    path: { commands: [
      { command: 'moveTo', args: [0, height] },
      { command: 'lineTo', args: [200, height] },
      { command: 'lineTo', args: [200, height - 100] },
      { command: 'lineTo', args: [0, height - 100] },
      { command: 'closePath', args: [] }
    ] }
  })
  const fallback = fonts.get(font)
  // Visual glyph order from Arabic shaping, with the lam's mark at the left of the lam-alef ligature.
  const glyphs = [
    glyph([0x645], 300), glyph([0x64e], 700), glyph([0x644, 0x627], 300),
    glyph([0x64e], 600), glyph([0x633], 300)
  ]
  const shaped = {
    glyphs, direction: 'rtl',
    positions: [500, 0, 500, 0, 500].map(xAdvance => ({ xAdvance }))
  }
  const withSpace = {
    ...shaped,
    glyphs: [...glyphs, { codePoints: [32] }],
    positions: [...shaped.positions, { xAdvance: 500 }]
  }
  const face = {
    ...fallback,
    font: {
      unitsPerEm: 1000, ascent: 800,
      layout: (text: string) => {
        if (text === source) return shaped
        if (text === '\u00a0' + source) return withSpace
        return fallback.font.layout(text)
      }
    }
  }
  const sourceFonts = { get: () => face, fallback: face }
  for (const onPath of [undefined, { d: 'M15 0L500 90' }]) {
    layer.onPath = onPath
    for (const text of [source, '\u00a0' + source]) {
      layer.runs[0].text = text
      const units = textUnits(layer, sourceFonts, 'letter')
      assert.deepEqual(units.map(unit => unit.text), ['\u0633\u064e', '\u0644\u064e', '\u0627', '\u0645'])
      assert.deepEqual(units.map(unit => parsePath(unit.d).filter(seg => seg.c === 'M').length), [2, 2, 0, 1])
      assertBounds(bounds(units.map(unit => unit.d).join('')), bounds(textOutlines(layer, sourceFonts)))
    }
  }
})

test('curved text splits a global grapheme at paint boundaries only', async () => {
  const a = '\u{1f1e6}'
  const b = '\u{1f1e7}'
  const c = '\u{1f1e8}'
  const { layer, fonts } = await fixture([run(a), run(b + c)], { onPath: { d: 'M15 0L500 90' } })
  const units = textUnits(layer, fonts, 'letter')
  assert.deepEqual(units.map(unit => [unit.index, unit.run, unit.text]), [[0, 0, a], [0, 1, b], [1, 1, c]])
})

function readSvg(svg: string) {
  return new DOMParser().parseFromString(svg, 'image/svg+xml')
}

function revealed(svg: string) {
  const root = readSvg(svg).getElementById('l-effect-text')
  return Array.from(root?.childNodes ?? []).filter(node => node.nodeName === 'g') as Element[]
}

function opacity(unit: Element) {
  return Number(unit.getAttribute('opacity') || 1)
}

test('raster word fades stagger and finish; export and at-rest SVG keep their existing text', async () => {
  const { design, layer, fonts } = await fixture([run('Hello big world')])
  const id = design.artboards[0].id
  const at = (seconds?: number, mode: 'raster' | 'export' = 'raster', outlines = false) =>
    designToSvg(design, id, { fonts, assets: {}, mode, seconds, outlines })
  const atRest = at()
  const outlinedExport = at(0.1, 'export', true)
  layer.timing = { start: 0, text: { by: 'word', effect: 'fade', stagger: 0.12, length: 0.4 } }

  assert.equal(at(), atRest)
  assert.equal(at(0.1, 'export', true), outlinedExport)
  assert.equal(readSvg(at(0.1, 'export')).getElementsByTagName('text').length, 1)
  const early = revealed(at(0.06)).filter(g => opacity(g) > 0)
  assert.equal(early.length, 1)
  assert.ok(opacity(early[0]) < 1)
  const end = revealed(at(2))
  assert.deepEqual(end.map(opacity), [1, 1, 1])
  assert.ok(end.every(g => g.getElementsByTagName('path').length === 1))
  layer.timing.text!.effect = 'word-swap'
  assert.equal(at(), atRest)
  assert.equal(at(0.1, 'export', true), outlinedExport)
  assert.equal(revealed(at(0.1)).length, 1)
})

test('typewriter reveals precisely the letters whose stagger has elapsed', async () => {
  const { design, fonts } = await fixture([run('Hi world')], {
    timing: { start: 0.02, text: { by: 'letter', effect: 'typewriter' } }
  })
  const at = (seconds: number) => designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds })
  assert.equal(revealed(at(0.119)).filter(g => opacity(g) > 0).length, 2)
  assert.equal(revealed(at(0.12)).filter(g => opacity(g) > 0).length, 3)
})

test('word rise moves the first word half an em in its animated layer inside a rotated group', async () => {
  const { design, layer, fonts } = await fixture([run('Hello big world')], {
    timing: { start: 1, in: 'fade', text: { by: 'word', effect: 'rise' } }
  })
  const group: Extract<Layer, { type: 'group' }> = {
    type: 'group', id: 'rotation', name: 'Rotation', x: 0, y: 0, width: 400, height: 500,
    visible: true, locked: false, opacity: 1, blend: 'normal', rotation: 30, scaleX: 1, scaleY: 1,
    timing: { tracks: [{ prop: 'rotation', keys: [{ at: 0, value: 0 }, { at: 2, value: 180 }] }] },
    children: [layer]
  }
  design.artboards[0].layers = [group]
  const at = (seconds: number) => designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds })
  assert.equal(readSvg(at(0.9)).getElementById('l-effect-text'), null)
  const start = revealed(at(1))[0]
  const end = revealed(at(2))[0]
  assert.ok(start && end)
  const first = apply(parseTransform(start.getAttribute('transform') ?? '')!, 0, 0)
  const last = apply(parseTransform(end.getAttribute('transform') ?? '')!, 0, 0)
  assert.equal(first[1] - last[1], 20)
  const middle = readSvg(at(1.2)).getElementById('l-effect-text')!
  assert.ok(opacity(middle) > 0 && opacity(middle) < 1)
  assert.equal(middle.parentNode, middle.ownerDocument!.getElementById('l-rotation'))
})

test('curved pop scales about the unit ink center and shares the layer-space paint', async () => {
  const gradient = { type: 'linear', stops: [{ offset: 0, color: '#012345' }, { offset: 1, color: '#abcdef' }] } as const
  const { design, layer, fonts } = await fixture([run('AB')], {
    fill: { type: gradient.type, stops: [...gradient.stops] },
    onPath: { d: 'M0 0L220 100' },
    timing: { text: { by: 'letter', effect: 'pop', stagger: 0 } }
  })
  const at = (seconds: number) => designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds })
  const svg = at(0)
  const units = revealed(svg)
  const end = revealed(at(1))
  assert.equal(units.length, 2)
  const path = units[0].getElementsByTagName('path')[0]
  const box = bounds(path.getAttribute('d')!)!
  const center: [number, number] = [box.x + box.w / 2, box.y + box.h / 2]
  const a = parseTransform(units[0].getAttribute('transform')!)!
  const z = parseTransform(end[0].getAttribute('transform')!)!
  assert.equal(a[0], 0.6)
  const actual = apply(a, ...center)
  const expected = apply(z, ...center)
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 0.01)
  assert.ok(parseTransform(revealed(at(0.28))[0].getAttribute('transform')!)![0] > 1)
  const gradients = readSvg(svg).getElementsByTagName('linearGradient')
  assert.equal(gradients.length, 1)
  assert.equal(Number(gradients[0].getAttribute('x2')) - Number(gradients[0].getAttribute('x1')), layer.width)
  for (const unit of units) {
    assert.equal(unit.getElementsByTagName('path')[0].getAttribute('fill'), 'url(#' + gradients[0].getAttribute('id') + ')')
  }
  layer.timing!.tracks = [{ prop: 'fill', keys: [{ at: 0, value: '#123456' }] }]
  layer.runs[0].color = { type: 'color', color: '#abcdef' }
  assert.equal(revealed(at(0))[0].getElementsByTagName('path')[0].getAttribute('fill'), '#123456')
})

test('unit timing uses default line stagger and treats zero length as instantaneous', () => {
  const fx: TextEffect = { by: 'line', effect: 'fade', length: 0 }
  assert.equal(animate.unitState(fx, 1, 1.24, 1, 40).opacity, 0)
  assert.deepEqual(animate.unitState(fx, 1, 1.25, 1, 40), { dy: 0, scale: 1, opacity: 1 })
})

test('a word split between paints pops around one center', async () => {
  const { design, fonts } = await fixture([run('Hel'), { ...run('lo'), color: { type: 'color', color: '#ff0000' } }], {
    timing: { text: { by: 'word', effect: 'pop' } }
  })
  const svg = designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds: 0 })
  const units = revealed(svg)
  assert.equal(units.length, 1)
  assert.deepEqual(Array.from(units[0].getElementsByTagName('path'), path => path.getAttribute('fill')), ['#000000', '#ff0000'])
})

test('a missing font reveals its saved glyphs as one shape inside the timed group', async () => {
  const { design, layer, fonts } = await fixture([{ ...run('Hello world'), font: { ...font, weight: 700 } }])
  const glyphs = textOutlines(layer, fonts)
  assert.ok(glyphs)
  layer.glyphs = glyphs
  const missing = await fontsFor(design, {}, async () => null, sans)
  const board = design.artboards[0]
  const group: Extract<Layer, { type: 'group' }> = {
    type: 'group', id: 'saved-group', name: 'Saved outline group', x: 0, y: 0, width: 400, height: 500,
    visible: true, locked: false, opacity: 1, blend: 'normal', rotation: 20, scaleX: 1, scaleY: 1,
    timing: { start: 0.5, tracks: [{ prop: 'rotation', keys: [{ at: 0, value: 0 }, { at: 2, value: 180 }] }] },
    children: [layer]
  }
  board.layers = [group]
  const at = (seconds?: number) => designToSvg(design, board.id, { fonts: missing, assets: {}, mode: 'raster', seconds })
  const atRest = at()
  layer.timing = { start: 1, in: 'fade', text: { by: 'word', effect: 'fade' } }

  assert.equal(at(), atRest)
  const restLayer = readSvg(atRest).getElementById('l-effect-text')!
  assert.equal(restLayer.getElementsByTagName('path')[0].getAttribute('d'), glyphs)
  assert.equal(readSvg(at(0.4)).getElementById('l-saved-group'), null)
  assert.equal(readSvg(at(0.9)).getElementById('l-effect-text'), null)

  const midpoint = at(1.2)
  const [early, ...other] = revealed(midpoint)
  assert.ok(early)
  assert.equal(other.length, 0)
  assert.ok(opacity(early) > 0 && opacity(early) < 1)
  const animated = readSvg(midpoint)
  const earlyLayer = animated.getElementById('l-effect-text')!
  const parent = animated.getElementById('l-saved-group')!
  assert.equal(earlyLayer.parentNode, parent)
  assert.ok(parent.getAttribute('transform')?.startsWith('matrix('))
  assert.ok(opacity(earlyLayer) > 0 && opacity(earlyLayer) < 1)

  const [finished] = revealed(at(2))
  assert.equal(opacity(finished), 1)
  const paths = finished.getElementsByTagName('path')
  assert.equal(paths.length, 1)
  assert.equal(paths[0].getAttribute('d'), glyphs)
  assert.deepEqual(parseTransform(finished.getAttribute('transform')!),
    parseTransform(restLayer.getElementsByTagName('path')[0].getAttribute('transform')!))

  layer.timing.text!.effect = 'word-swap'
  for (const seconds of [1.2, 4]) {
    const [word, ...other] = revealed(at(seconds))
    assert.ok(word)
    assert.equal(other.length, 0)
    assert.equal(word.getElementsByTagName('path').length, 1)
    assert.equal(word.getElementsByTagName('path')[0].getAttribute('d'), glyphs)
    const box = wordBounds(word)
    assert.ok(Math.abs(box.w - layer.width) < 0.5)
    assert.ok(Math.abs(box.x - layer.x) < 0.5)
    assert.ok(Math.abs(box.y + box.h / 2 - layer.y - layer.height / 2) < 0.5)
    assert.equal(word.parentNode?.parentNode, word.ownerDocument!.getElementById('l-saved-group'))
  }
  assert.equal(at(), atRest)
})

test('word swap advances from the layer start and holds the last word', () => {
  assert.equal(animate.swapWord(3, 1.7, 0, 0.8), 2)
  assert.equal(animate.swapWord(3, 9, 0, 0.8), 2)
  assert.equal(animate.swapWord(3, -1, 0, 0.8), -1)
  assert.equal(animate.swapWord(0, 1, 0, 0.8), -1)
  assert.equal(animate.swapWord(3, 1.25, 1, 0.25), 1)
})

test('word swap advances at exact decimal hold boundaries', () => {
  for (const [count, seconds, start, hold, selected] of [
    [4, 1.2, 1, 0.2, 1],
    [4, 72 / 30, 0, 0.8, 3],
    [4, 599.91, 599.86, 0.05, 1],
    [10, 727 / 25, 4.42, 4.11, 6]
  ]) {
    assert.equal(animate.swapWord(count, seconds, start, hold), selected, String(seconds))
    assert.equal(animate.swapWord(count, seconds - 1e-9, start, hold), selected - 1, String(seconds - 1e-9))
  }
})

function wordBounds(word: Element) {
  const d = Array.from(word.getElementsByTagName('path'), path => path.getAttribute('d')!).join('')
  const box = bounds(d)!
  const matrix = parseTransform(word.getAttribute('transform')!)!
  assert.ok(matrix[0] > 0)
  assert.equal(matrix[0], matrix[3])
  assert.equal(matrix[1], 0)
  assert.equal(matrix[2], 0)
  const [x, y] = apply(matrix, box.x, box.y)
  return { x, y, w: box.w * matrix[0], h: box.h * matrix[3] }
}

test('word swap fits the selected word uniformly in the layer box', async () => {
  const { design, layer, fonts } = await fixture([run('Fast bold copy')], {
    width: 400, height: 100, timing: { text: { by: 'letter', effect: 'word-swap' } }
  })
  const at = (seconds: number) => designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds })
  const [middle, ...other] = revealed(at(0.9))
  assert.ok(middle)
  assert.equal(other.length, 0)
  const paths = middle.getElementsByTagName('path')
  assert.equal(paths.length, 1)
  const words = textUnits(layer, fonts, 'word')
  assert.equal(paths[0].getAttribute('d'), words[1].d)
  const box = words[1].box
  const scale = Math.min(layer.width / box.w, layer.height / box.h)
  const w = box.w * scale
  const h = box.h * scale
  assertBounds(wordBounds(middle), { x: layer.x + (layer.width - w) / 2, y: layer.y + (layer.height - h) / 2, w, h })
  assert.equal(revealed(at(10))[0].getElementsByTagName('path')[0].getAttribute('d'), words[2].d)
})

test('word swap draws all paint runs of the same word under one transform', async () => {
  const { design, layer, fonts } = await fixture([
    run('A Hel'), { ...run('lo'), color: { type: 'color', color: '#ff0000' } }, run(' again')
  ], {
    width: 170, height: 180, timing: { start: 1, text: { by: 'line', effect: 'word-swap', hold: 0.25 } }
  })
  const at = (seconds: number) => designToSvg(design, design.artboards[0].id, { fonts, assets: {}, mode: 'raster', seconds })
  assert.equal(readSvg(at(0.9)).getElementById('l-effect-text'), null)
  const [middle, ...other] = revealed(at(1.25))
  assert.ok(middle)
  assert.equal(other.length, 0)
  const paths = Array.from(middle.getElementsByTagName('path'))
  assert.deepEqual(paths.map(path => path.getAttribute('fill')), ['#000000', '#ff0000'])
  assert.deepEqual(paths.map(path => path.getAttribute('d')),
    textUnits(layer, fonts, 'word').filter(unit => unit.index === 1).map(unit => unit.d))
  const box = wordBounds(middle)
  assert.ok(Math.abs(box.w - layer.width) < 0.5)
  assert.ok(Math.abs(box.x - layer.x) < 0.5)
  assert.ok(Math.abs(box.y + box.h / 2 - layer.y - layer.height / 2) < 0.5)
})
