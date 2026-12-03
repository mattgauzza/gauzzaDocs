import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BRUSH_FILE_TOO_LARGE, BUILTIN_BRUSHES, MAX_BRUSH_FILE, checkBrush, parseBrushFile } from '../src/shared/design/brushes'
import { brushWidth, pathBrushOutline, strokeOutline } from '../src/shared/design/brush'
import { parsePath, pathBounds } from '../src/shared/design/path'
import { newDesign } from '../src/shared/design/model'
import { designToSvg, rasterBox, type RenderOptions } from '../src/shared/design/render'
import { cleanSvg } from '../src/shared/design/svgClean'
import type { BrushDef, Layer } from '../src/shared/design/types'

test('all built-in brushes pass definition validation', () => {
  assert.deepEqual(BUILTIN_BRUSHES.map(b => b.id), ['taper', 'pressure-taper', 'calligraphy', 'marker', 'ribbon', 'dry-brush', 'bristle', 'bristle-curve', 'soft-edge'])
  for (const b of BUILTIN_BRUSHES) assert.deepEqual(checkBrush(b), b)
})

test('art needs complete SVG path data and positive box dimensions', () => {
  const art = { id: 'art', name: 'Art', kind: 'art', art: { d: 'M0 0a2 2 0 011 1L0 2z', width: 10, height: 10 } }
  assert.deepEqual(checkBrush(art), art)
  for (const d of ['nope', 'M0 0L2', 'M0 0L2 2L', 'M0 0L2 2,', 'M0 0L2 2z' + ' '.repeat(100000)]) {
    assert.equal(typeof checkBrush({ ...art, art: { ...art.art, d } }), 'string')
  }
  assert.equal(typeof checkBrush({ ...art, art: { ...art.art, width: 0 } }), 'string')
})

test('calligraphy rejects roundness below the minimum', () => {
  const b = { id: 'nib', name: 'Nib', kind: 'calligraphic', nib: { angle: 90, roundness: 0.05 } }
  assert.deepEqual(checkBrush(b), b)
  assert.equal(typeof checkBrush({ ...b, nib: { ...b.nib, roundness: 0 } }), 'string')
})


test('none is reserved for clearing a brush', () => {
  const taper = { id: 'none', name: 'Custom taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
  assert.equal(checkBrush(taper), 'The brush id "none" is reserved for clearing a brush.')
  assert.deepEqual(checkBrush({ ...taper, id: 'None' }), { ...taper, id: 'None' })
})

const taper: BrushDef = { id: 'taper', name: 'Taper', kind: 'taper', taper: { start: 0.2, end: 0.2, min: 0.1 } }
const nib: BrushDef = { id: 'nib', name: 'Nib', kind: 'calligraphic', nib: { angle: 0, roundness: 0.1 } }
const marker: BrushDef = { ...nib, nib: { angle: 0, roundness: 1 } }

function yRange(d: string, x: number): number[] {
  const points = parsePath(d).filter(s => s.v[0] === x).map(s => s.v[1])
  assert.ok(points.length > 0)
  return [Math.min(...points), Math.max(...points)]
}

test('taper reaches full width in the middle and narrows near each end', () => {
  const d = strokeOutline('M0 0L100 0', taper, 10)
  assert.deepEqual(pathBounds(parsePath(d)), { x: -0.5, y: -5, w: 101, h: 10 })
  assert.deepEqual(yRange(d, 50), [-5, 5])
  assert.deepEqual(yRange(d, 2), [-0.95, 0.95])
})

test('calligraphic width depends on the angle of travel', () => {
  const horizontal = pathBounds(parsePath(strokeOutline('M0 0L100 0', nib, 10)))
  const vertical = pathBounds(parsePath(strokeOutline('M0 0L0 100', nib, 10)))
  assert.equal(horizontal?.h, 1)
  assert.equal(vertical?.w, 10)
  assert.equal(brushWidth({ ...nib, nib: { angle: 90, roundness: 0.1 } }, 10, 50, 100, 90, null), 1)
})

test('pressure interpolates along the full path length across moves', () => {
  const pressureTaper = { ...taper, pressure: true }
  const d = strokeOutline('M0 0L100 0', pressureTaper, 10, [0, 1])
  assert.deepEqual(yRange(d, 25), [-1.25, 1.25])
  assert.deepEqual(yRange(d, 75), [-3.75, 3.75])
  const split = strokeOutline('M0 0L50 0M100 0L150 0', pressureTaper, 10, [0, 1])
  assert.deepEqual(yRange(split, 25), [-1.25, 1.25])
  assert.deepEqual(yRange(split, 125), [-3.75, 3.75])
  assert.equal(brushWidth(taper, 10, 50, 100, 0, 0.25), 10)
})

test('zero-length taper ends leave full width at both endpoints', () => {
  const flat = { ...taper, taper: { start: 0, end: 0, min: 0 } }
  assert.equal(brushWidth(flat, 10, 0, 100, 0, null), 10)
  assert.equal(brushWidth(flat, 10, 100, 100, 0, null), 10)
})

test('open ends draw eight-segment semicircles above the minimum width', () => {
  const d = strokeOutline('M0 0L1 0', marker, 10)
  const segs = parsePath(d)
  assert.deepEqual(pathBounds(segs), { x: -5, y: -5, w: 11, h: 10 })
  assert.equal(segs.filter(s => s.v[0] < 0).length, 7)
  assert.equal(segs.filter(s => s.v[0] > 1).length, 7)
  assert.equal(parsePath(strokeOutline('M0 0L1 0', marker, 0.008)).length, 7)
})

function winding(d: string, x: number, y: number): number {
  let result = 0
  let start: number[] = []
  let prev: number[] = []
  for (const seg of parsePath(d)) {
    if (seg.c === 'M') {
      start = prev = seg.v
      continue
    }
    const next = seg.c === 'Z' ? start : seg.v
    const cross = (next[0] - prev[0]) * (y - prev[1]) - (next[1] - prev[1]) * (x - prev[0])
    if (prev[1] <= y && next[1] > y && cross > 0) result++
    if (prev[1] > y && next[1] <= y && cross < 0) result--
    prev = next
  }
  return result
}

function distanceToLine(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(x - ax - t * dx, y - ay - t * dy)
}

test('a hairpin draws a filled round turn without spikes', () => {
  const d = strokeOutline('M0 0L100.17 0L0 1', marker, 10)
  const points = parsePath(d).flatMap(s => s.v.length ? [s.v] : [])
  assert.ok(points.every(([x, y]) => Math.min(
    distanceToLine(x, y, 0, 0, 100.17, 0), distanceToLine(x, y, 100.17, 0, 0, 1)
  ) <= 6))
  assert.ok(points.some(([x]) => x > 105.1))
  assert.notEqual(winding(d, 103, 0.1), 0)
  assert.notEqual(winding(d, 98, 0.1), 0)
})

test('a calligraphic hairpin remains filled with varying pressure', () => {
  const calligraphy: BrushDef = { ...nib, nib: { angle: 30, roundness: 0.15 }, pressure: true }
  const d = strokeOutline('M0 0L100.17 0L0 1', calligraphy, 10, [0.2, 1, 0.3])
  assert.notEqual(winding(d, 98, 0.2), 0)
  assert.notEqual(winding(d, 102, 0), 0)
})

test('a closed centerline strokes the seam and leaves the center hollow under nonzero fill', () => {
  const d = strokeOutline('M0 0H20V20H0Z', marker, 4)
  const segs = parsePath(d)
  assert.equal(segs.filter(s => s.c === 'M').length, 1)
  assert.equal(segs.at(-1)?.c, 'Z')
  assert.equal(winding(d, 10, 10), 0)
  assert.notEqual(winding(d, 0.1, 0.25), 0)
  assert.equal(winding(d, -1.7, -0.6), 0)
})

test('each drawn subpath yields its own finite, closed absolute outline', () => {
  const segs = parsePath(strokeOutline('M0 0h5m20 20q5 10 10 0', nib, 10))
  assert.deepEqual(segs.filter(s => s.c !== 'L').map(s => s.c), ['M', 'Z', 'M', 'Z'])
  assert.ok(segs.every(s => s.v.every(Number.isFinite)))
})

test('long subpaths use bounded arc-length sampling', () => {
  const d = strokeOutline('M0 0L10000000 0', marker, 10)
  const segs = parsePath(d)
  assert.ok(segs.length >= 4000 && segs.length <= 4020)
  assert.deepEqual(pathBounds(segs), { x: -5, y: -5, w: 10000010, h: 10 })
})

test('a wide closed stroke covers the center of a small loop', () => {
  const d = strokeOutline('M0 0H1V1H0Z', marker, 10)
  assert.equal(parsePath(d).filter(s => s.c === 'M').length, 1)
  assert.notEqual(winding(d, 0.5, 0.5), 0)
})

test('closed concave strokes keep narrow bays open when the stroke does not cover them', () => {
  const d = strokeOutline('M0 0H20V20H14V5H6V20H0Z', marker, 2)
  assert.notEqual(winding(d, 6.5, 8), 0)
  assert.equal(winding(d, 10, 8), 0)
  assert.equal(winding(d, 3, 8), 0)
})

test('a hairpin entirely between regular samples still rounds its tip', () => {
  const d = strokeOutline('M0 0H10.1V-0.12V0H20', marker, 0.2)
  assert.equal(pathBounds(parsePath(d))?.y, -0.22)
  assert.notEqual(winding(d, 10.1, -0.19), 0)
})

test('open and closed subpaths keep their overlap filled under nonzero winding', () => {
  const d = strokeOutline('M0 0H10V10H0ZM2 0.25H8', marker, 2)
  assert.notEqual(winding(d, 5.13, 0.2), 0)
})

test('closed outlines do not repeat identical straight sweeps between corner joins', () => {
  const d = strokeOutline('M0 0H100000V20H0Z', marker, 10)
  const segs = parsePath(d)
  assert.ok(segs.length < 100)
  assert.deepEqual(pathBounds(segs), { x: -5, y: -5, w: 100010, h: 30 })
  assert.notEqual(winding(d, 50000, 1), 0)
  assert.equal(winding(d, 50000, 10), 0)
})

test('a closed round join keeps its visible fan when one side tapers to zero', () => {
  const oneSided = { ...taper, taper: { start: 0, end: 0.5, min: 0 } }
  const d = strokeOutline('M0 0H10Z', oneSided, 6)
  assert.notEqual(winding(d, -0.8, 0), 0)
})

const ribbon = BUILTIN_BRUSHES.find(b => b.id === 'ribbon')!
const dryBrush = BUILTIN_BRUSHES.find(b => b.id === 'dry-brush')!
const rectangleArt: BrushDef = { ...ribbon, art: { d: 'M0 0H10V4H0Z', width: 10, height: 4 } }

test('ribbon stretches to the centerline length and brush size', () => {
  const bounds = pathBounds(parsePath(strokeOutline('M0 0L200 0', ribbon, 20)))
  assert.ok(bounds && Math.abs(bounds.w - 200) <= 0.5 && Math.abs(bounds.h - 20) <= 0.5)
})

test('ribbon contours follow the centerline arc', () => {
  const segs = parsePath(strokeOutline('M0 100A100 100 0 0 1 200 100', ribbon, 20))
  assert.deepEqual(segs[0], { c: 'M', v: [0, 100] })
  assert.equal(segs.at(-1)?.c, 'Z')
  assert.ok(segs.every(s => !s.v.length || Math.abs(Math.hypot(s.v[0] - 100, s.v[1] - 100) - 100) <= 10.5))
})

test('a straight art edge bends around a curved centerline', () => {
  const d = strokeOutline('M0 100A100 100 0 0 1 200 100', rectangleArt, 20)
  assert.notEqual(winding(d, 100, 0), 0)
  assert.deepEqual(pathBounds(parsePath(d))?.h, 110)
  assert.equal(winding(d, 100, 50), 0)
})

test('art edges reach the exact centerline turn even between regular samples', () => {
  const d = strokeOutline('M0 0H10.1V-0.12H20', rectangleArt, 0.02)
  assert.notEqual(winding(d, 10.1, -0.06), 0)
  assert.equal(pathBounds(parsePath(d))?.x, 0)
  assert.equal(winding(d, 10.16, -0.06), 0)
})

test('dry brush repeats full tiles and squeezes its last tile to the end', () => {
  const size = 30
  const d = strokeOutline('M0 0L300 0', dryBrush, size)
  const segs = parsePath(d)
  assert.equal(segs.filter(s => s.c === 'M').length, 4 * 3)
  assert.equal(segs.filter(s => s.c === 'Z').length, 4 * 3)
  assert.deepEqual(segs.filter(s => s.c === 'M').map(s => s.v[0]).filter(x => x % 90 === 0), [0, 0, 90, 90, 180, 180, 270, 270])
  assert.deepEqual(pathBounds(segs), { x: 0, y: -15, w: 300, h: 30 })
})

test('a short path still draws one complete pattern tile', () => {
  const segs = parsePath(strokeOutline('M0 0H1', dryBrush, 20))
  assert.equal(segs.filter(s => s.c === 'M').length, 3)
  assert.equal(pathBounds(segs)?.w, 1)
})

test('art pressure only scales the normal offset across drawn subpaths', () => {
  const d = strokeOutline('M0 0H100M200 0H300', { ...rectangleArt, pressure: true }, 20, [0, 1])
  assert.deepEqual(yRange(d, 100), [-5, 5])
  assert.deepEqual(yRange(d, 200), [-5, 5])
  assert.deepEqual(yRange(d, 300), [-10, 10])
})

test('art arcs and open contours become closed polylines and retain holes', () => {
  const art = { ...rectangleArt, art: { d: 'M0 0H10V4H0M6 2A1 1 0 0 0 4 2A1 1 0 0 0 6 2Z', width: 10, height: 4 } }
  const d = strokeOutline('M0 0H10', art, 4)
  assert.deepEqual(parsePath(d).filter(s => s.c !== 'L').map(s => s.c), ['M', 'Z', 'M', 'Z'])
  assert.ok(parsePath(d).length > 12)
  assert.equal(winding(d, 5, 0), 0)
  assert.notEqual(winding(d, 2, 0), 0)
})

test('tiny pattern sizes on long paths have bounded finite output', () => {
  const segs = parsePath(strokeOutline('M0 0H10000000', dryBrush, Number.MIN_VALUE))
  assert.ok(segs.length > 20 && segs.length <= 100000)
  assert.ok(segs.filter(s => s.c === 'M').length > 3)
  assert.ok(segs.every(s => s.v.every(Number.isFinite)))
  assert.equal(pathBounds(segs)?.w, 10000000)
})

test('art produces no outline for a centerline without length', () => {
  assert.equal(strokeOutline('M5 5H5', ribbon, 20), '')
})

test('a decimal pattern length does not create a remainder tile from floating-point rounding', () => {
  const segs = parsePath(strokeOutline('M0 0H2.7', dryBrush, 0.3))
  assert.equal(segs.filter(s => s.c === 'M').length, 3 * 3)
  assert.equal(pathBounds(segs)?.w, 2.7)
})

test('a tiny single-cubic art loop preserves its filled shape when stretched', () => {
  for (const box of [0.2, 0.0002]) {
    const half = box / 2
    const art = { ...rectangleArt, art: { d: `M${half} ${half}C0 0 ${box} 0 ${half} ${half}Z`, width: box, height: box } }
    const d = strokeOutline('M0 0H100', art, 20)
    const bounds = pathBounds(parsePath(d))
    assert.ok(bounds && Math.abs(bounds.w - 28.87) < 0.5)
    assert.notEqual(winding(d, 50, -5), 0)
  }
})

test('art outlines refuse a minimum contour count beyond the stroke output budget', () => {
  const centerline = 'M0 0H1'.repeat(20001)
  assert.equal(strokeOutline(centerline, rectangleArt, 4).length, 0)
})

function brushDesign(props: Partial<Extract<Layer, { type: 'path' }>> = {}) {
  const design = newDesign('instagram')
  const board = design.artboards[0]
  const layer: Extract<Layer, { type: 'path' }> = {
    type: 'path', id: 'path', name: 'Path', d: 'M0 0H100', x: 10, y: 20, width: 100, height: 0,
    rotation: 0, scaleX: 1, scaleY: 1, visible: true, locked: false, opacity: 1, blend: 'normal',
    fill: { type: 'color', color: '#ff0000' }, stroke: { type: 'color', color: '#000000' },
    strokeWidth: 10, ...props
  }
  board.layers = [layer]
  design.brushes = [taper, rectangleArt, { ...taper, id: 'pressure', pressure: true }]
  const fonts = {} as RenderOptions['fonts']
  const svg = (mode: RenderOptions['mode'] = 'export') => designToSvg(design, board.id, { mode, assets: {}, fonts })
  return { design, board, layer, svg, fonts }
}

test('bristle and soft-edge strokes keep their centerlines and render the same filtered ink for the canvas and export', () => {
  for (const id of ['bristle', 'soft-edge']) {
    const { design, board, layer, svg, fonts } = brushDesign({ brush: id, strokeWidth: 80, pressure: [0.4, 1] })
    design.brushes = BUILTIN_BRUSHES.filter(b => b.id === id)
    const output = svg()
    assert.equal(svg(), output)
    for (const image of [output, svg('raster'), cleanSvg(output).svg]) {
      assert.match(image, id === 'bristle' ? /<feTurbulence/ : /<feGaussianBlur/)
      assert.match(image, /<path[^>]+fill="#000000"[^>]+filter="url\(#/)
      assert.doesNotMatch(image.match(/<path[^>]+fill="#ff0000"[^>]*>/)?.[0] ?? '', /filter=/)
    }
    assert.equal(layer.d, 'M0 0H100')
    assert.deepEqual(layer.pressure, [0.4, 1])
    if (id === 'soft-edge') assert.ok(rasterBox(design, board, layer, fonts).h > 80)
    layer.pressure = [0, 0]
    assert.doesNotMatch(svg(), /<filter|fill="#000000"/)
  }
})

test('a wide uniform texture uses one short centerline at its actual pressure width', () => {
  const { design, svg, layer } = brushDesign({ brush: 'bristle', strokeWidth: 100, pressure: [0.8, 0.8], fill: null, d: 'M0 0C400 400 800 0 1200 400' })
  design.brushes = BUILTIN_BRUSHES
  const output = svg()
  assert.ok(output.length < 2500, `uniform texture expanded to ${output.length} characters`)
  assert.match(output, /stroke-width="80"/)
  assert.match(output, /stroke-linecap="round"/)
  layer.pressure = undefined
  assert.match(svg(), /stroke-width="100"/)
})

test('a taper exports the fill and a separate nonzero outline painted in the stroke color', () => {
  const { svg, layer } = brushDesign()
  const plain = svg()
  assert.deepEqual(plain.match(/<path[^>]*\/>/g), [
    '<path d="M0 0H100" transform="translate(10 20)" fill="#ff0000" stroke="#000000" stroke-width="10"/>'
  ])
  layer.brush = 'missing'
  assert.equal(svg(), plain)
  layer.brush = 'taper'
  for (const output of [svg(), svg('raster'), cleanSvg(svg()).svg]) {
    const paths = output.match(/<path[^>]*\/>/g) ?? []
    assert.equal(paths.length, 2)
    assert.match(paths[0], /fill="#ff0000"/)
    assert.match(paths[1], /fill="#000000"/)
    assert.match(paths[1], /fill-rule="nonzero"/)
    assert.doesNotMatch(paths[1], /stroke[-=]/)
  }
})

test('a brush adds half the size to the raster extent', () => {
  const { design, board, layer, fonts } = brushDesign({ brush: 'taper', height: 1 })
  // The raster box also includes the existing two-pixel antialiasing margin.
  assert.deepEqual(rasterBox(design, board, layer, fonts), { x: 3, y: 13, w: 114, h: 15 })
})

test('an over-budget art outline draws the same plain stroke as a missing brush', () => {
  const { svg, layer } = brushDesign({ brush: 'missing', d: 'M0 0H1'.repeat(20001), fill: null })
  const plain = svg()
  assert.match(plain, /stroke="#000000"/)
  layer.brush = rectangleArt.id
  assert.equal(svg(), plain)
  layer.d = 'M0 0H1'
  assert.doesNotMatch(svg(), /stroke="#000000"/)
})

test('a brush with zero pressure or zero width supplies no stroke paint', () => {
  for (const props of [{ pressure: [0, 0] }, { strokeWidth: 0 }]) {
    const { svg } = brushDesign({ brush: 'pressure', ...props })
    assert.equal(svg().match(/<path[^>]*\/>/g)?.length, 1)
    assert.doesNotMatch(svg(), /(?:fill|stroke)="#000000"/)
  }
})

test('taper subpaths share one generated-geometry budget', () => {
  const { design, layer } = brushDesign({ brush: 'taper', d: 'M0 0H0.5' })
  const single = pathBrushOutline(design, layer)
  assert.ok(single)
  assert.equal(pathBrushOutline(design, layer, 30), single)
  layer.d += 'M2 0H2.5'
  assert.equal(pathBrushOutline(design, layer, 30), undefined)
})

test('closed sweep cells and round joins count against the nib budget', () => {
  const { design, layer } = brushDesign({ brush: marker.id })
  design.brushes = [marker]
  for (const d of ['M0 0H0.25V0.25H0Z', 'M0 0H0.25H0']) {
    layer.d = d
    const ink = pathBrushOutline(design, layer)
    assert.ok(ink)
    assert.equal(pathBrushOutline(design, layer, 80), ink)
    assert.equal(pathBrushOutline(design, layer, 30), undefined)
  }
})

test('zero pressure needs no generated-geometry budget', () => {
  const { design, layer } = brushDesign({ brush: 'pressure', pressure: [0, 0] })
  assert.equal(pathBrushOutline(design, layer, 1), '')
})
test('an SVG file becomes one brush with its filled outlines and view box', async () => {
  const { brushes, notes } = await parseBrushFile('leaf.svg', '<svg viewBox="0 0 100 20"><path d="M0 10L100 0L100 20Z"/><circle cx="10" cy="10" r="5"/></svg>', {})
  assert.deepEqual(notes, [])
  assert.equal(brushes.length, 1)
  const [brush] = brushes
  assert.equal(brush.name, 'leaf')
  assert.equal(brush.kind, 'art')
  assert.equal(brush.art?.width, 100)
  assert.equal(brush.art?.height, 20)
  assert.equal(parsePath(brush.art!.d).filter(s => s.c === 'M').length, 1)
  const separate = await parseBrushFile('leaf.svg', '<svg width="200" height="100" viewBox="10 20 100 20"><path d="M10 30L110 20L110 40Z"/><circle cx="20" cy="23" r="1"/></svg>', { pattern: true })
  assert.deepEqual(separate.notes, [])
  assert.equal(separate.brushes[0].kind, 'pattern')
  const art = separate.brushes[0].art!
  assert.deepEqual({ width: art.width, height: art.height }, { width: 100, height: 20 })
  assert.equal(parsePath(art.d).filter(s => s.c === 'M').length, 2)
  const bounds = pathBounds(parsePath(art.d))
  assert.equal(bounds?.x, 0)
  assert.equal(bounds?.y, 0)
})

test('brush files keep valid definitions and report bad entries or formats', async () => {
  const brush = BUILTIN_BRUSHES[0]
  const result = await parseBrushFile('mixed.gbrush', JSON.stringify({ format: 1, brushes: [brush, {}] }), {})
  assert.deepEqual(result.brushes, [brush])
  assert.equal(result.notes.length, 1)
  assert.deepEqual(await parseBrushFile('leaf.abr', '', {}), {
    brushes: [], notes: ['Brushes come as .svg or .gbrush files.']
  })
})

test('brush files bound UTF-8 size and the number of definitions', async () => {
  const large = await parseBrushFile('large.gbrush', 'é'.repeat(MAX_BRUSH_FILE / 2 + 1), {})
  assert.deepEqual(large, { brushes: [], notes: [BRUSH_FILE_TOO_LARGE] })
  const defs = Array.from({ length: 101 }, (_, i) => ({ ...BUILTIN_BRUSHES[0], id: 'brush-' + i }))
  const capped = await parseBrushFile('large.gbrush', JSON.stringify({ format: 1, brushes: defs }), {})
  assert.deepEqual(capped.brushes, defs.slice(0, 100))
  assert.match(capped.notes[0], /first 100/)
})

test('an SVG compound path keeps disjoint filled contours with opposite winding', async () => {
  const svg = '<svg viewBox="0 0 30 10"><path d="M0 0L10 0L10 10L0 10Z M20 0L20 10L30 10L30 0Z"/></svg>'
  const { brushes, notes } = await parseBrushFile('compound.svg', svg, {})
  assert.deepEqual(notes, [])
  assert.equal(parsePath(brushes[0].art!.d).filter(s => s.c === 'M').length, 2)
})

test('SVG brushes omit fills and groups with zero applied alpha', async () => {
  const svg = '<svg viewBox="0 0 100 10"><defs><linearGradient id="fade"><stop stop-opacity="0"/><stop offset="1" stop-color="transparent"/></linearGradient><linearGradient id="live"><stop stop-opacity="0"/><stop offset="1" stop-color="red"/></linearGradient></defs>'
    + '<rect x="0" width="8" height="8" fill="transparent"/><rect x="10" width="8" height="8" fill-opacity="0"/>'
    + '<g opacity="0"><rect x="20" width="8" height="8"/></g><rect x="30" width="8" height="8" fill="url(#fade)"/>'
    + '<rect x="40" width="8" height="8" fill="url(#live)"/><rect x="50" width="8" height="8"/></svg>'
  const { brushes, notes } = await parseBrushFile('alpha.svg', svg, {})
  assert.deepEqual(notes, [])
  const segments = parsePath(brushes[0].art!.d)
  assert.equal(segments.filter(s => s.c === 'M').length, 2)
  assert.deepEqual(pathBounds(segments), { x: 40, y: 0, w: 18, h: 8 })
})

test('SVG brushes preserve tiny positive filled shapes and their view box', async () => {
  const svg = '<svg viewBox="0 0 0.02 0.02"><rect width="0.00005" height="0.00006"/></svg>'
  const { brushes, notes } = await parseBrushFile('tiny.svg', svg, {})
  assert.deepEqual(notes, [])
  const art = brushes[0].art!
  assert.equal(art.width, 0.02)
  assert.equal(art.height, 0.02)
  assert.deepEqual(pathBounds(parsePath(art.d)), { x: 0, y: 0, w: 0.00005, h: 0.00006 })
})

test('SVG brush notes explain when content needs to become filled outlines', async () => {
  const svg = '<svg viewBox="0 0 100 20"><rect width="10" height="10"/><text x="30" y="12">Leaf</text></svg>'
  const { brushes, notes } = await parseBrushFile('with-text.svg', svg, {})
  assert.equal(brushes.length, 1)
  assert.ok(notes.some(note => note.includes('Convert') && note.includes('filled paths')), notes.join('\n'))
})
