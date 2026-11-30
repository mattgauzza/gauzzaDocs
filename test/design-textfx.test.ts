import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import type { Box } from '../src/shared/design/geometry'
import { fontsFor } from '../src/shared/design/fonts'
import { newDesign } from '../src/shared/design/model'
import { parsePath, pathBounds } from '../src/shared/design/path'
import { layoutText, textOutlines, textUnits } from '../src/shared/design/text'
import type { TextLayer } from '../src/shared/design/types'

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
  return { layer, fonts }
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
