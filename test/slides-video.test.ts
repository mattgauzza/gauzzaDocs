import assert from 'node:assert/strict'
import test from 'node:test'
import { frameAt, gifFrames, mp4FrameCount, pickSlides, planSlideVideo } from '../src/shared/slides/video'

test('slides are picked by number and range, in order, once each', () => {
  assert.deepEqual(pickSlides(undefined, 3), [0, 1, 2])
  assert.deepEqual(pickSlides('3, 1-2, 2', 4), [2, 0, 1])
  assert.deepEqual(pickSlides('4-2', 4), [3, 2, 1])
  assert.throws(() => pickSlides('5', 4), /no slide 5/)
  assert.throws(() => pickSlides('a', 4), /isn't a slide number/)
  assert.throws(() => pickSlides(undefined, 0), /no slides/)
})

test('the plan keeps 16:9, even sides for MP4, and checks its numbers', () => {
  const mp4 = planSlideVideo(3, { format: 'mp4', width: '1281' })
  assert.equal(mp4.width % 2, 0)
  assert.equal(mp4.height % 2, 0)
  assert.equal(mp4.height, 720)
  const gif = planSlideVideo(3, { format: 'gif' })
  assert.deepEqual([gif.width, gif.height], [960, 540])
  assert.throws(() => planSlideVideo(3, { format: 'gif', seconds: '0' }), /Seconds per slide/)
  assert.throws(() => planSlideVideo(3, { format: 'gif', width: 5000 }), /width/)
  assert.throws(() => planSlideVideo(3, { format: 'webm' as 'gif' }), /gif or mp4/)
})

test('an MP4 holds each slide, fades between them, and ends on the last', () => {
  const plan = planSlideVideo(3, { format: 'mp4', seconds: 2, fade: 1 })
  assert.equal(plan.duration, 3 * 2 + 2 * 1)
  assert.equal(mp4FrameCount(plan), 8 * 30)
  assert.deepEqual(frameAt(plan, 0), { a: 0, t: 0 })
  assert.deepEqual(frameAt(plan, 2.5), { a: 0, b: 1, t: 0.5 })
  assert.deepEqual(frameAt(plan, 3.1), { a: 1, t: 0 })
  assert.deepEqual(frameAt(plan, 7.9), { a: 2, t: 0 })
  assert.deepEqual(frameAt(plan, 100), { a: 2, t: 0 })
})

test('a GIF is a frame per slide plus fade frames, looping back to the first, adding up to its duration', () => {
  const plan = planSlideVideo(2, { format: 'gif', seconds: 3, fade: 0.5 })
  const frames = gifFrames(plan)
  assert.equal(frames.filter(f => f.b === undefined).length, 2)
  assert.equal(frames.at(-1)!.b, 0)
  assert.equal(frames.reduce((sum, f) => sum + f.delay, 0), Math.round(plan.duration * 100))
  assert.ok(frames.every(f => f.delay >= 2))
})

test('no fade cuts, and a single slide is one frame', () => {
  const cut = gifFrames(planSlideVideo(3, { format: 'gif', fade: 0 }))
  assert.deepEqual(cut.map(f => [f.a, f.delay]), [[0, 300], [1, 300], [2, 300]])
  const one = planSlideVideo(1, { format: 'gif', fade: 2 })
  assert.equal(one.fade, 0)
  assert.equal(gifFrames(one).length, 1)
})
