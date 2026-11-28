import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import type { DesignFile, FontRef, TextLayer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import type { AgentOp } from '../src/shared/types'
import { AGENT_CHANGED_TEXT, AGENT_REMOVED_TEXT, TextSessions, runsIn, textChange } from '../src/renderer/src/design/textSession'
import { serial } from '../src/renderer/src/design/undo'

const LIB: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal' }
const BOLD: FontRef = { family: 'Liberation Sans', weight: 700, style: 'normal' }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/**
 * An editor as DesignEditor is one: ops, undo and redo in one serial queue, each op one undo step, applied by the real
 * applyDesignOp after a delay (fonts, layout), and a text session host wired the way DesignEditor wires it.
 */
function editor(delay = 20) {
  const design = newDesign('instagram')
  const layer: TextLayer = {
    id: 't1', name: 'Title', visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 300, height: 100,
    rotation: 0, scaleX: 1, scaleY: 1, type: 'text', mode: 'box', align: 'left', valign: 'top',
    runs: [{ text: 'Hello ', font: LIB, size: 32 }, { text: 'world', font: BOLD, size: 32 }]
  }
  design.artboards[0].layers.push(layer)
  const board = design.artboards[0].id
  const ed = {
    board,
    file: { design, assets: {} } as DesignFile,
    past: [] as { file: DesignFile; label: string }[],
    log: [] as string[],
    said: [] as string[],
    applied: [] as AgentOp[][],
    changed: 0,
    drawingDone: 0,
    enqueue: serial(),
    texts: null as unknown as TextSessions,
    async op(op: AgentOp, label: string): Promise<unknown> {
      await sleep(delay)
      const r = await applyDesignOp(ed.file, { ...op, artboard: board })
      if (r.file) {
        ed.past.push({ file: ed.file, label })
        ed.file = r.file
      }
      ed.log.push(`commit ${label}`)
      return r.result
    },
    userOps(ops: AgentOp[]): Promise<unknown> {
      ed.applied.push(ops)
      const op: AgentOp = ops.length === 1 ? ops[0] : { op: 'apply', ops }
      return ed.enqueue(() => ed.op(op, 'person'))
    },
    undo(): Promise<void> {
      void ed.texts.end()
      ed.texts.forget()
      return ed.enqueue(() => {
        const step = ed.past.pop()
        if (step) ed.file = step.file
        ed.log.push('undo')
      })
    },
    agentOp(op: AgentOp): Promise<unknown> {
      return ed.enqueue(async () => {
        const before = ed.file.design
        const r = await ed.op(op, 'agent')
        ed.texts.agentChanged(before, ed.file.design)
        return r
      })
    },
    text: () => runsIn(ed.file.design, board, 't1')?.map(r => r.text).join('') ?? null
  }
  ed.texts = new TextSessions({
    runsOf: (b, id) => runsIn(ed.file.design, b, id),
    apply: (_b, ops) => ed.userOps(ops),
    changed: () => void ed.changed++,
    say: m => void ed.said.push(m),
    added: () => {},
    doneDrawing: () => void ed.drawingDone++
  })
  return ed
}

/** Types `text` at the end of the session's text, as the textarea reports it. */
const typeAtEnd = (ed: ReturnType<typeof editor>, text: string) => {
  const s = ed.texts.current!
  const next = s.text + text
  ed.texts.input(next, next.length)
}

test('textChange finds the change ending at the caret', () => {
  assert.deepEqual(textChange('Hello', 'Helllo', 4), { start: 3, end: 3, insert: 'l' })
  assert.deepEqual(textChange('Hello', 'Hello', 5), { start: 5, end: 5, insert: '' })
  assert.deepEqual(textChange('Hello world', 'Hello', 5), { start: 5, end: 11, insert: '' })
  assert.deepEqual(textChange('abc', 'aXc', 2), { start: 1, end: 2, insert: 'X' })
})

test('a session then undo: the undo waits for the session commit and undoes it as one step', async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, '!')
  typeAtEnd(ed, '!')
  assert.equal(ed.changed, 1, 'the tab is marked changed once, at the first change')
  // Undo while the session is still going: it ends the session and waits behind its op
  await ed.undo()
  assert.deepEqual(ed.log, ['commit person', 'undo'])
  assert.equal(ed.text(), 'Hello world')
  assert.equal(ed.past.length, 0)
  assert.equal(ed.applied.length, 1)
})

test('undo, then the layer edited again before the undo runs: the new session starts from the undone text', async () => {
  const ed = editor(30)
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, '!')
  const undone = ed.undo() // the session's op isn't in yet, and the undo waits behind it
  const again = ed.texts.start(ed.board, { id: 't1' })!
  assert.equal(again.text, 'Hello world', 'not the text the undo is taking away')
  typeAtEnd(ed, '?')
  await undone
  await ed.texts.flush()
  await ed.enqueue(() => {})
  assert.deepEqual(ed.log, ['commit person', 'undo', 'commit person'])
  assert.equal(ed.text(), 'Hello world?', 'the undone "!" stays undone')
})

test('flush during a session commits once, and a second flush does nothing', async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, ' again')
  await ed.texts.flush()
  assert.equal(ed.text(), 'Hello world again')
  assert.equal(ed.texts.current, null)
  assert.equal(ed.applied.length, 1)
  assert.equal(ed.past.length, 1)
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
  assert.equal(ed.past.length, 1)
  // a session with no change applies nothing
  ed.texts.start(ed.board, { id: 't1' })
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
  // a session that already ended (a click outside) but whose op isn't in yet: flush waits for it
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, '.')
  void ed.texts.end()
  await ed.texts.flush()
  assert.equal(ed.text(), 'Hello world again.')
})

test('a session started again on the layer while its end is on its way starts from that session', async () => {
  const ed = editor(50)
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, '!')
  const done = ed.texts.end()
  assert.equal(ed.text(), 'Hello world', 'the op is not in yet')
  const again = ed.texts.start(ed.board, { id: 't1' })!
  assert.equal(again.text, 'Hello world!')
  assert.deepEqual(again.start.map(r => [r.text, r.font.weight]), [['Hello ', 400], ['world!', 700]])
  typeAtEnd(ed, '?')
  await done
  await ed.texts.flush()
  assert.equal(ed.text(), 'Hello world!?', 'the second session kept the first one\'s text')
  assert.equal(ed.past.length, 2)
  // once the first op is in, a new session reads the design again
  const third = ed.texts.start(ed.board, { id: 't1' })!
  assert.equal(third.text, 'Hello world!?')
  await ed.texts.flush()
})

test("an agent changing the edited layer's runs ends the session: the person's text goes in after the agent's step", async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, ' mine')
  await ed.agentOp({ op: 'set', layer: 't1', props: { text: 'Theirs' } })
  assert.equal(ed.texts.current, null)
  assert.deepEqual(ed.said, [AGENT_CHANGED_TEXT])
  await ed.enqueue(() => {})
  assert.deepEqual(ed.past.map(s => s.label), ['agent', 'person'])
  assert.equal(ed.text(), 'Hello world mine')
  // one undo shows theirs
  await ed.undo()
  assert.equal(ed.text(), 'Theirs')
})

test("an agent changing another layer, or the edited one when nothing was typed, doesn't take the person's text over theirs", async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  await ed.agentOp({ op: 'add', type: 'rect', props: { x: 0, y: 0, width: 10, height: 10 } })
  assert.ok(ed.texts.current, 'another layer: the session goes on')
  await ed.agentOp({ op: 'set', layer: 't1', props: { text: 'Theirs' } })
  assert.equal(ed.texts.current, null, 'its own layer: the session ends')
  await ed.enqueue(() => {})
  assert.deepEqual(ed.said, [])
  assert.equal(ed.text(), 'Theirs')
  assert.equal(ed.applied.length, 0)
})

test('an agent removing the edited layer ends the session with no op and says so', async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, ' lost')
  await ed.agentOp({ op: 'delete', layer: 't1' })
  assert.equal(ed.texts.current, null)
  assert.deepEqual(ed.said, [AGENT_REMOVED_TEXT])
  await ed.texts.flush()
  assert.equal(ed.applied.length, 0)
  assert.equal(ed.text(), null)
})

test('a new layer left empty adds nothing; one with text is added as one step', async () => {
  const ed = editor()
  const fresh = { props: { x: 10, y: 20, mode: 'point' }, parent: null }
  ed.texts.start(ed.board, { fresh })
  assert.equal(ed.changed, 0)
  await ed.texts.end()
  assert.equal(ed.applied.length, 0)
  assert.equal(ed.drawingDone, 1)
  ed.texts.input('  ', 2)
  ed.texts.start(ed.board, { fresh })
  ed.texts.input('   ', 3)
  await ed.texts.end()
  assert.equal(ed.applied.length, 0, 'only spaces is empty too')
  ed.texts.start(ed.board, { fresh })
  ed.texts.input('Hi', 2)
  assert.equal(ed.changed, 1)
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
  assert.equal(ed.file.design.artboards[0].layers.length, 2)
  assert.equal(ed.past.length, 1)
})

test('a session never starts on a layer that is not text', () => {
  const ed = editor()
  assert.equal(ed.texts.start(ed.board, { id: 'nope' }), null)
  assert.equal(ed.texts.current, null)
})
