import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateDesign } from '../src/shared/design/validate'
import { animatedDesign } from './fixtures/animated'

test('an animated design literal keeps its text effect and keyframe tracks', () => {
  const design = animatedDesign()
  const notes: string[] = []
  assert.deepEqual(validateDesign(design, notes), design)
  assert.deepEqual(notes, [])
})
