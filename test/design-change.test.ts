import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import { applyDesignOp } from '../src/shared/ops/design'
import { designChange } from '../src/renderer/src/design/change'

test('successive agent and person commits carry distinct authors and diffs even when inspected after an undo', async () => {
  const initial = { design: newDesign('logo'), assets: {} }
  const agentFile = (await applyDesignOp(initial, { op: 'add', type: 'rect', props: { name: 'Agent box' } })).file!
  const humanFile = (await applyDesignOp(agentFile, { op: 'add', type: 'rect', props: { name: 'Person box' } })).file!
  const agent = { name: 'Painter', op: 'add' }
  const automated = designChange(initial.design, agentFile.design, 'added Agent box', agent)
  const manual = designChange(agentFile.design, humanFile.design, 'added Person box')
  const undo = designChange(humanFile.design, agentFile.design, 'Undo add')
  assert.deepEqual(automated.agent, agent)
  assert.equal(manual.agent, undefined)
  assert.equal(undo.agent, undefined)
  const agentEvent = automated.event()
  const userEvent = manual.event()
  const undoEvent = undo.event()
  assert.ok('added' in agentEvent && 'added' in userEvent && 'removed' in undoEvent)
  assert.match(agentEvent.added.join('\n'), /Agent box/)
  assert.doesNotMatch(agentEvent.added.join('\n'), /Person box/)
  assert.equal(userEvent.by, 'user')
  assert.match(userEvent.added.join('\n'), /Person box/)
  assert.match(undoEvent.removed.join('\n'), /Person box/)
})

test('a paint-only edit still reports the user action when text layer listings match', async () => {
  const initial = { design: newDesign('logo'), assets: {} }
  const box = (await applyDesignOp(initial, { op: 'add', type: 'rect', props: { name: 'Box' } })).file!
  const ink = (await applyDesignOp(box, { op: 'set', layer: 'Box', props: { fill: '#101010' } })).file!
  assert.deepEqual(designChange(box.design, ink.design, 'Changed fill on Box').event(), {
    type: 'edit', by: 'user', summary: 'Changed fill on Box'
  })
})
