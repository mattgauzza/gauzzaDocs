import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { animationNotes, lookTimes } from '../src/renderer/src/design/notes'
import { fontsFor } from '../src/shared/design/fonts'
import { animationLength, ease, effectState, frameTimes, layerAt, sample } from '../src/shared/design/animate'
import { apply } from '../src/shared/design/path'
import { designToSvg, layerToSvg } from '../src/shared/design/render'
import type { Artboard, Layer, Timing, Track } from '../src/shared/design/types'

import { validateDesign } from '../src/shared/design/validate'
import { describeOps } from '../src/shared/history/describe'
import { applyDesignOp } from '../src/shared/ops/design'
import { lookContinuation, planLook } from '../src/shared/look'
import { animatedDesign } from './fixtures/animated'

test('an animated design literal keeps its text effect and keyframe tracks', () => {
  const design = animatedDesign()
  const notes: string[] = []
  assert.deepEqual(validateDesign(design, notes), design)
  assert.deepEqual(notes, [])
})

const board: Artboard = {
  id: 'board', name: 'Board', width: 1000, height: 500, background: null, layers: [],
  animation: { duration: 4, fps: 30, loop: true }
}
const rect = (timing?: Timing): Layer => ({
  id: 'rect', name: 'Rect', type: 'rect', visible: true, locked: false, opacity: 0.5, blend: 'normal',
  x: 0, y: 0, width: 100, height: 100, rotation: 0, scaleX: 1, scaleY: 1, timing
})
const fixed = (prop: Track['prop'], value: number | string): Track => ({ prop, keys: [{ at: 0, value }] })

function editable(...layers: Layer[]) {
  return { design: { ...animatedDesign(), artboards: [{ ...board, animation: undefined, layers }] }, assets: {} }
}

test('animate enables the timeline and reports the timing in one edit', async () => {
  const before = editable(rect())
  const edited = await applyDesignOp(before, { op: 'animate', layers: ['Rect'], in: 'fade', start: 0.5 })
  assert.ok(edited.file)
  const [after] = edited.file.design.artboards
  assert.deepEqual(edited.result, { ids: ['rect'] })
  assert.equal(edited.summary, 'animated Rect')
  assert.deepEqual(after.layers[0].timing, { in: 'fade', start: 0.5 })
  assert.deepEqual(after.animation, { duration: 3, fps: 30, loop: true })
  assert.equal(before.design.artboards[0].layers[0].timing, undefined)
  const read = await applyDesignOp(edited.file, { op: 'read', format: 'text' })
  assert.match((read.result as { content: string }).content, /1000x500, 3s at 30 fps, loops/)
  assert.match((read.result as { content: string }).content, /0.5s to end.*in fade 0.5s/)
  assert.equal(describeOps(['animate'], 'design'), 'Animated layers')
})

test('animate sorts, replaces and removes keys without changing the other timing', async () => {
  const before = editable(rect({ in: 'future-effect' }))
  const first = await applyDesignOp(before, { op: 'animate', layers: 'rect', keys: [
    { prop: 'x', at: 2, value: 100 }, { prop: 'x', at: 0, value: 0 }, { prop: 'x', at: 2, value: 80 }
  ] })
  assert.ok(first.file)
  assert.deepEqual(first.file.design.artboards[0].layers[0].timing, {
    in: 'future-effect', tracks: [{ prop: 'x', keys: [{ at: 0, value: 0 }, { at: 2, value: 80 }] }]
  })
  const second = await applyDesignOp(first.file, { op: 'animate', layers: 'rect', removeKeys: [{ prop: 'x', at: 2.0005 }] })
  assert.ok(second.file)
  assert.deepEqual(second.file.design.artboards[0].layers[0].timing?.tracks, [fixed('x', 0)])
  const again = await applyDesignOp(second.file, { op: 'animate', layers: 'rect', keys: [{ prop: 'x', at: 0, value: 0 }] })
  assert.equal(again.file, undefined)
  const cleared = await applyDesignOp(second.file, { op: 'animate', layers: 'rect', clear: true })
  assert.ok(cleared.file)
  assert.equal(Object.hasOwn(cleared.file.design.artboards[0].layers[0], 'timing'), false)
})

test('animate validates layer types and leaves earlier layers untouched on failure', async () => {
  const title = animatedDesign().artboards[0].layers.find(l => l.type === 'text')!
  const connector: Layer = {
    ...rect(), id: 'link', name: 'Link', type: 'connector',
    from: { layer: title.id }, to: { layer: 'rect' }, route: 'straight', arrow: 'end'
  }
  const file = editable(title, rect(), connector)
  const before = structuredClone(file)
  await assert.rejects(applyDesignOp(file, { op: 'animate', layers: [title.id, 'rect'], text: { effect: 'rise', by: 'word' } }), /text effects go on text layers/)
  await assert.rejects(applyDesignOp(file, { op: 'animate', layers: 'link', keys: [{ prop: 'x', at: 0, value: 1 }] }), /x can't move a connector: connectors fade only/)
  await assert.rejects(applyDesignOp(file, { op: 'animate', layers: 'link', out: 'rise' }), /connectors fade only/)
  await assert.rejects(applyDesignOp(file, { op: 'animate', layers: 'rect', in: 'sparkle' }), /sparkle isn't an effect: fade, rise, drop, slide-left, slide-right, pop/)
  await assert.rejects(applyDesignOp(file, { op: 'animate', layers: 'rect', start: 2, end: 1 }), /start must be at or before end/)
  await assert.rejects(applyDesignOp(file, { op: 'animate', layers: 'rect', keys: [{ prop: 'fill', at: 0, value: 'red' }] }), /fill keys need a color like #rrggbb/)
  assert.deepEqual(file, before)
})

test('animate removes the nearest key at the decimal tolerance boundary', async () => {
  const before = editable(rect({ tracks: [{ prop: 'x', keys: [
    { at: 0.099, value: 4 }, { at: 0.1, value: 6 }, { at: 0.103, value: 8 }
  ] }] }))
  const edited = await applyDesignOp(before, { op: 'animate', layers: 'rect', removeKeys: [{ prop: 'x', at: 0.101 }] })
  assert.ok(edited.file)
  assert.deepEqual(edited.file.design.artboards[0].layers[0].timing?.tracks?.[0].keys, [
    { at: 0.099, value: 4 }, { at: 0.103, value: 8 }
  ])
})

test('timeline uses the latest end or key for initial duration, then supports edits and removal', async () => {
  const file = editable(rect({ end: 4 }), { ...rect({ tracks: [{ prop: 'x', keys: [{ at: 5, value: 12 }] }] }), id: 'upper' })
  const first = await applyDesignOp(file, { op: 'animate', layers: 'rect', in: 'pop' })
  assert.ok(first.file)
  assert.equal(first.file.design.artboards[0].animation?.duration, 5)
  await assert.rejects(applyDesignOp(first.file, { op: 'timeline', duration: 700 }), /duration must be from 0.1 to 600 seconds/)
  await assert.rejects(applyDesignOp(first.file, { op: 'timeline', fps: 24.5 }), /fps must be a whole number from 1 to 60/)
  const changed = await applyDesignOp(first.file, { op: 'timeline', fps: 24, loop: false })
  assert.ok(changed.file)
  assert.deepEqual(changed.result, { animation: { duration: 5, fps: 24, loop: false } })
  assert.equal(changed.summary, 'changed the timeline')
  assert.equal(describeOps(['timeline'], 'design'), 'Changed the timeline')
  const removed = await applyDesignOp(changed.file, { op: 'timeline', none: true })
  assert.ok(removed.file)
  assert.equal(Object.hasOwn(removed.file.design.artboards[0], 'animation'), false)
  assert.deepEqual(removed.file.design.artboards[0].layers[0].timing, { end: 4, in: 'pop' })
  assert.equal((await applyDesignOp(removed.file, { op: 'timeline', none: true })).file, undefined)
})

test('eases use cubic curves and step holds until the next key', () => {
  assert.equal(ease('linear', 0.25), 0.25)
  assert.equal(ease('in', 0.5), 0.125)
  assert.equal(ease('out', 0.5), 0.875)
  assert.equal(ease('in-out', 0.25), 0.0625)
  assert.equal(ease('in-out', 0.5), 0.5)
  assert.equal(ease('in-out', 0.75), 0.9375)
  assert.equal(ease('step', 0.99), 0)
  assert.equal(ease('step', 1), 1)
})

test('samples hold outside the key range and use the outgoing key ease', () => {
  const track: Track = { prop: 'x', keys: [{ at: 0, value: 0, ease: 'linear' }, { at: 2, value: 100, ease: 'step' }, { at: 4, value: 200 }] }
  assert.equal(sample(track, -1), 0)
  assert.equal(sample(track, 1), 50)
  assert.equal(sample(track, 2), 100)
  assert.equal(sample(track, 3), 100)
  assert.equal(sample(track, 5), 200)
  assert.equal(sample({ prop: 'x', keys: [{ at: 0, value: 0 }, { at: 2, value: 64 }] }, 0.5), 4)
})

test('the last key at a shared time controls that instant and the next interval', () => {
  const track: Track = { prop: 'x', keys: [{ at: 0, value: 0 }, { at: 1, value: 8 }, { at: 1, value: 12, ease: 'linear' }, { at: 2, value: 20 }] }
  assert.equal(sample(track, 0.5), 4)
  assert.equal(sample(track, 1), 12)
  assert.equal(sample(track, 1.5), 16)
})

test('fill interpolation rounds each channel and treats missing alpha as opaque', () => {
  assert.equal(sample({ prop: 'fill', keys: [{ at: 0, value: '#000000' }, { at: 2, value: '#ffffff' }] }, 1), '#808080')
  const track: Track = { prop: 'fill', keys: [{ at: 0, value: '#123456', ease: 'linear' }, { at: 2, value: '#32547801' }] }
  assert.equal(sample(track, 0), '#123456')
  assert.equal(sample(track, 1), '#22446780')
  assert.equal(sample(track, 2), '#32547801')
  assert.equal(sample({ prop: 'fill', keys: [{ at: 0, value: '#000' }, { at: 2, value: '#fff' }] }, 1), '#808080')
})

test('layer timing has an inclusive start and exclusive end', () => {
  const layer = rect({ start: 1, end: 3 })
  assert.equal(layerAt(layer, 0.5, board).hidden, true)
  assert.equal(layerAt(layer, 1, board).hidden, false)
  assert.equal(layerAt(layer, 3, board).hidden, true)
  assert.equal(layerAt(rect({ start: 1 }), 4, board).hidden, false)
  assert.equal(layerAt(rect({ end: 4 }), 4, board).hidden, true)
  assert.equal(layerAt(rect({ out: 'fade' }), 4, board).opacity, 0)
  assert.equal(layerAt(rect({}), 100, { ...board, animation: undefined }).hidden, false)
})

test('track scale and rotation keep the translated box center fixed', () => {
  const layer = rect({ tracks: [fixed('x', 10), fixed('y', 20), fixed('rotation', 90), fixed('scale', 2)] })
  const { matrix } = layerAt({ ...layer, x: 100, y: 200 }, 0, board)
  assert.ok(matrix)
  assert.deepEqual(apply(matrix, 150, 250).map(Math.round), [160, 270])
  assert.deepEqual(apply(matrix, 100, 200).map(Math.round), [260, 170])
  const scaled = layerAt(rect({ tracks: [fixed('scale', 2)] }), 0, board)
  assert.ok(scaled.matrix)
  assert.deepEqual(apply(scaled.matrix, 0, 0), [-50, -50])
})

test('empty tracks and neutral values leave the layer at rest', () => {
  const layer = rect({ tracks: [{ prop: 'scale', keys: [] }, { prop: 'opacity', keys: [] }, { prop: 'fill', keys: [] }, fixed('rotation', 360)] })
  assert.deepEqual(layerAt(layer, 0, board), { matrix: null, opacity: 1, hidden: false })
})

test('fill and opacity tracks produce overrides separate from base styling', () => {
  assert.deepEqual(layerAt(rect({ tracks: [fixed('fill', '#aabbcc'), fixed('opacity', 0.25)] }), 0, board),
    { matrix: null, opacity: 0.25, fill: '#aabbcc', hidden: false })
})

test('directional entrance and exit effects move eight percent of the shorter side', () => {
  assert.equal(effectState('rise', 0, true, 500).dy, 40)
  assert.equal(effectState('rise', 1, false, 500).dy, -40)
  assert.equal(effectState('drop', 0, true, 500).dy, -40)
  assert.equal(effectState('slide-left', 0, true, 500).dx, 40)
  assert.equal(effectState('slide-right', 0, true, 500).dx, -40)
  const moving = layerAt(rect({ in: 'rise' }), 0, board)
  assert.ok(moving.matrix)
  assert.deepEqual(apply(moving.matrix, 0, 0), [0, 40])
  assert.deepEqual(effectState('future-effect', 0, true, 500), { dx: 0, dy: 0, scale: 1, opacity: 1 })
})

test('pop starts at 60 percent and overshoots before settling', () => {
  assert.equal(effectState('pop', 0, true, 500).scale, 0.6)
  assert.ok(effectState('pop', 0.5, true, 500).scale > 1)
  assert.equal(effectState('pop', 1, true, 500).scale, 1)
})

test('overlapping effects keep their configured lengths on short layers', () => {
  const layer = rect({ start: 1, end: 2, in: 'fade', inLength: 2, out: 'fade', outLength: 2, tracks: [fixed('opacity', 0.8)] })
  assert.equal(layerAt(layer, 1.5, board).opacity, 0.003125)
  assert.equal(layerAt(rect({ in: 'fade', inLength: 1 }), 0.5, board).opacity, 0.5)
  assert.equal(layerAt(rect({ out: 'fade' }), 3.75, board).opacity, 0.5)
})

test('spatial effects apply over the tracks in entrance and exit order', () => {
  const layer = rect({ start: 0, end: 1, in: 'rise', inLength: 1, out: 'pop', outLength: 1, tracks: [fixed('x', 10)] })
  const { matrix } = layerAt(layer, 0, board)
  assert.ok(matrix)
  assert.deepEqual(apply(matrix, 50, 50), [60, 90])
  const middle = layerAt(layer, 0.5, board)
  assert.ok(middle.matrix)
  assert.deepEqual(apply(middle.matrix, 50, 50).map(v => Math.round(v * 1000) / 1000), [60.351, 70.702])
})

test('frame times exclude the duration and always include frame zero', () => {
  assert.equal(animationLength(board), 4)
  assert.equal(animationLength({ ...board, animation: undefined }), 0)
  assert.deepEqual(frameTimes(1, 4), [0, 0.25, 0.5, 0.75])
  assert.deepEqual(frameTimes(0.6, 4), [0, 0.25, 0.5])
  assert.deepEqual(frameTimes(0, 4), [0])
})

test('a timed entrance measures travel on the artboard being drawn', () => {
  const d = animatedDesign()
  const layer = rect({ in: 'rise' })
  const other = { ...board, id: 'other', width: 600, height: 200, layers: [layer] }
  d.artboards.push(other)
  const fallback = { family: 'sans-serif', font: null }
  const opts = { fonts: { fallback, get: () => fallback }, assets: {}, mode: 'raster' as const, seconds: 0 }
  const motion = /transform="matrix\(1 0 0 1 0 16\)"/
  assert.match(designToSvg(d, other.id, opts), motion)
  assert.match(layerToSvg(d, layer, opts), motion)
})

test('look uses explicit seconds, or spreads frames through the last drawable moment', () => {
  assert.deepEqual(lookTimes('0.5,1.2', undefined, 4), [0.5, 1.2])
  assert.deepEqual(lookTimes(undefined, undefined, 4), null)
  assert.deepEqual(lookTimes(undefined, 1, 4), [0])
  const times = lookTimes(undefined, 3, 4)!
  assert.equal(times.length, 3)
  assert.equal(times[0], 0)
  assert.ok(Math.abs(times[1] - 2) < 0.001)
  assert.ok(Math.abs(times[2] - 3.9667) < 0.001)
})

test('look validates moments and bounds captures', () => {
  for (const at of ['x', '1,,2', '-1', '4.01', Array(31).fill('0').join(',')]) {
    assert.throws(() => lookTimes(at, undefined, 4), /--at takes seconds like 0.5,1.2/)
  }
  for (const frames of [0, 31, 2.5, Infinity]) {
    assert.throws(() => lookTimes(undefined, frames, 4), /--frames takes a whole number from 1 to 30/)
  }
})

test('animation notes name the first fast word once and the first frame past an edge', async () => {
  const design = animatedDesign()
  const title = design.artboards[0].layers[0]
  title.timing = {
    text: { effect: 'word-swap', by: 'word', hold: 0.2 },
    tracks: [{ prop: 'x', keys: [{ at: 0, value: 0, ease: 'linear' }, { at: 4, value: 2000 }] }]
  }
  design.artboards[0] = { ...board, layers: [title] }
  const font = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const fonts = await fontsFor(design, {}, async () => font, font)
  assert.deepEqual(animationNotes(design, fonts), [
    '"Hello" in Title is on screen for under 0.3 seconds.',
    'Title leaves the artboard at 1.833s.'
  ])
})

test('animation notes account for a staggered reveal ending at the layer end', async () => {
  const design = animatedDesign()
  const title = design.artboards[0].layers[0]
  title.timing = { end: 0.6, text: { effect: 'typewriter', by: 'word', stagger: 0.3 } }
  const font = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const fonts = await fontsFor(design, {}, async () => font, font)
  assert.deepEqual(animationNotes(design, fonts), [])
  title.timing.text!.stagger = 0.35
  assert.deepEqual(animationNotes(design, fonts), ['"big" in Title is on screen for under 0.3 seconds.'])
})

test('look gives repeated moments separate filenames and keeps an artboard together when paginating', () => {
  const plan = planLook(1, 4, 4, index => index === 1 ? [0.5, 0.5, 1] : [0, 0])
  assert.deepEqual(plan, [
    { index: 1, seconds: 0.5, suffix: '-0.5s' },
    { index: 1, seconds: 0.5, suffix: '-0.5s-2' },
    { index: 1, seconds: 1, suffix: '-1s' }
  ])
  assert.equal(lookContinuation('A board.gdesign', 2, { at: '.5, .5', count: '1' }),
    'gdocs look "A board.gdesign" --from 3 --count 1 --at ".5, .5"')
  assert.equal(lookContinuation('A.gdesign', 2, { frames: '4', all: true }),
    'gdocs look A.gdesign --from 3 --all --frames 4')
  assert.deepEqual(planLook(0, 1, 30, () => lookTimes(undefined, 3, 0)).map(shot => shot.suffix), ['-0s', '-0s-2', '-0s-3'])
})

test('animation notes skip active mask artwork and words entirely outside a rectangular clip', async () => {
  const design = animatedDesign()
  const title = design.artboards[0].layers[0]
  const text = { effect: 'word-swap', by: 'word', hold: 0.2 } as const
  title.timing = { text }
  const outside = { ...title, id: 'outside', name: 'Outside', x: 150 }
  const base = rect()
  design.artboards[0].layers = [
    { ...base, id: 'text-mask-group', type: 'group', clip: true, children: [title, rect()] },
    { ...base, id: 'rect-mask-group', type: 'group', clip: true, children: [rect(), outside] }
  ]
  const font = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const fonts = await fontsFor(design, {}, async () => font, font)
  assert.deepEqual(animationNotes(design, fonts), [])
})

test('animation notes follow the selected artboard range and identify boards in a shared preview', async () => {
  const design = animatedDesign()
  const animated = design.artboards[0]
  animated.layers[0].timing = { text: { effect: 'word-swap', by: 'word', hold: 0.2 } }
  design.artboards.unshift({ ...animated, id: 'static', name: 'Static', animation: undefined })
  animated.name = 'Kinetic'
  const font = new Uint8Array(fs.readFileSync('node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf'))
  const fonts = await fontsFor(design, {}, async () => font, font)
  assert.deepEqual(animationNotes(design, fonts, 0, 1), [])
  assert.deepEqual(animationNotes(design, fonts), ['Artboard 2 (Kinetic): "Hello" in Title is on screen for under 0.3 seconds.'])
})
