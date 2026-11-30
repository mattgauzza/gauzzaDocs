import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import { linkColor, type KitSource } from '../src/shared/design/kit'
import type { DesignFile, FontRef, TextLayer } from '../src/shared/design/types'
import { applyDesignOp } from '../src/shared/ops/design'
import type { AgentOp } from '../src/shared/types'
import { AGENT_CHANGED_TEXT, AGENT_REMOVED_TEXT, TextSessions, runsIn, textChange } from '../src/renderer/src/design/textSession'
import { kitRefresh, refreshKitWhileEditing } from '../src/renderer/src/design/kitRefresh'
import { serial } from '../src/renderer/src/design/undo'

const LIB: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal' }
const BOLD: FontRef = { family: 'Liberation Sans', weight: 700, style: 'normal' }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

const kitWithColor = (): KitSource => {
  const design = newDesign('instagram')
  design.styles.colors = [{ id: 'color1', name: 'Brand', color: '#aa2255' }]
  return { design, assets: {} }
}

test('a kit rename commits pending typing once before changing the reference it uses', async () => {
  const ed = editor(0)
  const original = kitWithColor()
  ed.kit = original
  ed.file = linkColor(ed.file, original, 'Brand').file
  runsIn(ed.file.design, ed.board, 't1')![0].color = { type: 'style', ref: 'kit/Brand' }
  ed.texts.start(ed.board, { id: 't1' })
  ed.texts.input('Hello, new world', 'Hello, new'.length)
  const next = structuredClone(original)
  next.design.styles.colors[0].name = 'Primary'

  const refreshed = await ed.enqueue(() => refreshKitWhileEditing(
    () => ed.file, original, next, ed.texts, (_board, [op]) => ed.op(op, 'person')
  ))
  ed.file = refreshed.file
  ed.kit = next
  await ed.texts.end()
  assert.equal(ed.text(), 'Hello, new world')
  assert.deepEqual(runsIn(ed.file.design, ed.board, 't1')![0].color, { type: 'style', ref: 'kit/Primary' })
  assert.equal(refreshed.dirty, false)
  assert.equal(ed.changed, 1)
  assert.equal(ed.past.length, 1)
  await ed.undo()
  ed.file = kitRefresh(ed.file, next).file
  assert.equal(ed.text(), 'Hello world')
  assert.deepEqual(runsIn(ed.file.design, ed.board, 't1')![0].color, { type: 'style', ref: 'kit/Primary' })
})

test('a kit color value update leaves an active text edit open', async () => {
  const ed = editor(0)
  const original = kitWithColor()
  ed.kit = original
  ed.file = linkColor(ed.file, original, 'Brand').file
  runsIn(ed.file.design, ed.board, 't1')![0].color = { type: 'style', ref: 'kit/Brand' }
  const active = ed.texts.start(ed.board, { id: 't1' })
  ed.texts.input('Hello, world', 'Hello,'.length)
  const next = structuredClone(original)
  next.design.styles.colors[0].color = '#ff0000'
  const refreshed = await refreshKitWhileEditing(() => ed.file, original, next, ed.texts, (_board, [op]) => ed.op(op, 'person'))
  assert.equal(ed.texts.current, active)
  assert.equal(refreshed.file.design.styles.colors[0].color, '#ff0000')
  assert.equal(ed.past.length, 0)
})

test('a pending first use of a kit color follows its identity when two source names swap', async () => {
  const ed = editor(0)
  const original = kitWithColor()
  original.design.styles.colors.push({ id: 'color2', name: 'Accent', color: '#123456' })
  ed.kit = original
  ed.texts.start(ed.board, { id: 't1' })
  ed.texts.select(0, 5)
  assert.equal(ed.texts.style({ color: { type: 'style', ref: 'kit/Brand' } }), true)
  assert.equal(ed.file.design.kit, undefined)
  const next = structuredClone(original)
  next.design.styles.colors[0].name = 'Accent'
  next.design.styles.colors[1].name = 'Brand'
  const refreshed = await refreshKitWhileEditing(() => ed.file, original, next, ed.texts, (_board, [op]) => ed.op(op, 'person'))
  assert.deepEqual(refreshed.file.design.kit?.items, [{ kind: 'color', itemId: 'color1', name: 'Accent' }])
  assert.deepEqual(runsIn(refreshed.file.design, ed.board, 't1')![0].color, { type: 'style', ref: 'kit/Accent' })
  assert.equal(ed.past.length, 1)
})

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
    kit: null as KitSource | null,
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
      const r = await applyDesignOp(ed.file, { ...op, artboard: board }, { kit: ed.kit })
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

test('ending inside an operation slot writes the canvas session and text through the slot in order', async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  typeAtEnd(ed, '!')
  ed.texts.onEnd(apply => apply?.(ed.board, [{ op: 'add', type: 'rect' }]).then(() => {}))
  await ed.texts.end((_board, ops) => ed.op(ops[0], ops[0].op))
  assert.deepEqual(ed.log, ['commit add', 'commit set'])
  assert.equal(ed.text(), 'Hello world!')
  assert.equal(ed.past.length, 2)
})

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

// ---------- part of a text styled in a session (Ruling 24) ----------
const shown = (ed: ReturnType<typeof editor>) => runsIn(ed.file.design, ed.board, 't1')!.map(r => [r.text, r.font.weight, !!r.underline])

test('a session that underlines one word then commits gives one op whose runs underline only that word', async () => {
  const ed = editor()
  const s = ed.texts.start(ed.board, { id: 't1' })!
  // a caret styles nothing from the panel (it applies to the whole layer, outside the session)
  ed.texts.select(2, 2)
  assert.equal(ed.texts.style({ underline: true }), false)
  assert.equal(ed.changed, 0)
  // "world" selected: only it is underlined, the session stays open and keeps its selection
  ed.texts.select(6, 11)
  assert.equal(ed.texts.style({ underline: true }), true)
  assert.equal(ed.texts.current, s)
  assert.deepEqual(s.sel, { start: 6, end: 11 })
  assert.equal(ed.changed, 1, 'the tab goes dirty on the first change')
  assert.equal(ed.applied.length, 0, 'nothing is applied until the session ends')
  // typing after it still counts as the same session
  typeAtEnd(ed, '!')
  assert.equal(ed.changed, 1)
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
  assert.equal(ed.past.length, 1)
  assert.deepEqual(shown(ed), [['Hello ', 400, false], ['world!', 700, true]])
  // one undo takes the underline and the typing away together
  await ed.undo()
  assert.deepEqual(shown(ed), [['Hello ', 400, false], ['world', 700, false]])
})

test('Ctrl+B, I and U toggle the selection: on unless every character has it already', async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  ed.texts.select(3, 8)
  assert.equal(ed.texts.toggle('bold'), true)
  assert.deepEqual(ed.texts.current!.runs.map(r => [r.text, r.font.weight]), [['Hel', 400], ['lo world', 700]])
  ed.texts.select(6, 11)
  ed.texts.toggle('bold')
  assert.deepEqual(ed.texts.current!.runs.map(r => [r.text, r.font.weight]), [['Hel', 400], ['lo ', 700], ['world', 400]])
  ed.texts.toggle('italic')
  assert.equal(ed.texts.current!.runs.at(-1)!.font.style, 'italic')
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
})

test('with a caret, a toggle styles the text typed next only, and moving the caret forgets it', async () => {
  const ed = editor()
  const s = ed.texts.start(ed.board, { id: 't1' })!
  ed.texts.select(5, 5)
  assert.equal(ed.texts.toggle('underline'), true)
  assert.equal(ed.changed, 0, 'a style for the next text changes nothing yet')
  assert.ok(s.pending)
  // typed at the caret: "X" is underlined, the text around it isn't
  ed.texts.input('HelloX world', 6)
  ed.texts.select(6, 6)
  assert.equal(s.pending, null, 'used once')
  assert.deepEqual(s.runs.map(r => [r.text, !!r.underline]), [['Hello', false], ['X', true], [' ', false], ['world', false]])
  // the caret moves away before typing: the pending style goes
  ed.texts.select(0, 0)
  ed.texts.toggle('bold')
  ed.texts.select(2, 2)
  assert.equal(s.pending, null)
  ed.texts.input('HeYlloX world', 3)
  assert.equal(s.runs[0].text, 'HeYllo')
  assert.equal(s.runs[0].font.weight, 400)
  // a toggle twice at one caret cancels out
  ed.texts.select(3, 3)
  ed.texts.toggle('bold')
  ed.texts.toggle('bold')
  ed.texts.input('HeYZlloX world', 4)
  assert.equal(s.runs[0].text, 'HeYZllo')
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
})

test("an agent changing the layer while a word is styled keeps the person's style after the agent's step", async () => {
  const ed = editor()
  ed.texts.start(ed.board, { id: 't1' })
  ed.texts.select(0, 5)
  ed.texts.style({ underline: true })
  await ed.agentOp({ op: 'set', layer: 't1', props: { size: 40 } })
  assert.equal(ed.texts.current, null)
  assert.deepEqual(ed.said, [AGENT_CHANGED_TEXT])
  await ed.enqueue(() => {})
  assert.deepEqual(ed.past.map(x => x.label), ['agent', 'person'])
  assert.equal(runsIn(ed.file.design, ed.board, 't1')![0].underline, true)
})

test('a new layer being typed has no runs to style: toggles and styles do nothing', () => {
  const ed = editor()
  ed.texts.start(ed.board, { fresh: { props: { x: 0, y: 0, mode: 'point' }, parent: null } })
  ed.texts.input('Hi', 2)
  ed.texts.select(0, 2)
  assert.equal(ed.texts.style({ underline: true }), false)
  assert.equal(ed.texts.toggle('bold'), false)
})

// a packed face, so bold and back again goes through the face re-match (its keys come back in another order)
function packedEditor() {
  const ed = editor()
  const l = ed.file.design.artboards[0].layers[0] as TextLayer
  const A: FontRef = { family: 'Liberation Sans', weight: 400, style: 'normal', postscript: 'LiberationSans', asset: 'assets/a.ttf' }
  const B: FontRef = { family: 'Liberation Sans', weight: 700, style: 'normal', postscript: 'LiberationSans-Bold', asset: 'assets/b.ttf' }
  l.runs = [{ text: 'Hello ', font: A, size: 32, color: { type: 'color', color: '#112233' } }, { text: 'world', font: B, size: 32 }]
  return ed
}

test('a word styled then unstyled ends with no op, whatever order its keys came back in', async () => {
  const ed = packedEditor()
  ed.texts.start(ed.board, { id: 't1' })
  ed.texts.select(0, 5)
  ed.texts.toggle('bold')
  ed.texts.toggle('bold')
  // the color taken off and put back comes back as the run's last key
  ed.texts.style({ color: null })
  ed.texts.style({ color: { type: 'color', color: '#112233' } })
  await ed.texts.flush()
  assert.equal(ed.applied.length, 0)
  assert.equal(ed.past.length, 0)
})

test('a panel preview on the selected text shows on the runs from before it, and cancelling puts them back', async () => {
  const ed = editor()
  const s = ed.texts.start(ed.board, { id: 't1' })!
  const start = s.runs
  ed.texts.select(0, 5)
  const red = { type: 'color' as const, color: '#ff0000' }
  const blue = { type: 'color' as const, color: '#0000ff' }
  assert.equal(ed.texts.preview({ color: red }), true)
  ed.texts.preview({ color: blue })
  assert.deepEqual(s.runs.map(r => [r.text, r.color?.type === 'color' ? r.color.color : null]), [['Hello', '#0000ff'], [' ', null], ['world', null]])
  ed.texts.preview(null)
  assert.deepEqual(s.runs, start)
  // a preview that ends in a style keeps it, and a null after it changes nothing
  ed.texts.preview({ color: red })
  ed.texts.style({ color: red })
  ed.texts.preview(null)
  assert.equal(s.runs[0].text, 'Hello')
  assert.deepEqual(s.runs[0].color, red)
  await ed.texts.flush()
  assert.equal(ed.applied.length, 1)
})

test("a round trip that changed nothing doesn't take an agent's change over", async () => {
  const ed = packedEditor()
  ed.texts.start(ed.board, { id: 't1' })
  ed.texts.select(0, 5)
  ed.texts.style({ color: null })
  ed.texts.style({ color: { type: 'color', color: '#112233' } })
  ed.texts.toggle('bold')
  ed.texts.toggle('bold')
  await ed.agentOp({ op: 'set', layer: 't1', props: { text: 'Theirs' } })
  await ed.enqueue(() => {})
  assert.deepEqual(ed.said, [])
  assert.equal(ed.applied.length, 0)
  assert.equal(ed.text(), 'Theirs')
})

test('a style given at a caret goes on what an IME composes there, through every update', async () => {
  const ed = editor()
  const s = ed.texts.start(ed.board, { id: 't1' })!
  ed.texts.select(5, 5)
  ed.texts.toggle('underline')
  // the composition grows and is replaced in place; the caret moves with it while composing
  ed.texts.input('Hellok world', 6, true)
  ed.texts.select(6, 6, true)
  ed.texts.input('Helloka world', 7, true)
  ed.texts.select(7, 7, true)
  ed.texts.input('Helloか world', 6, true)
  ed.texts.select(6, 6, true)
  assert.deepEqual(s.runs.map(r => [r.text, !!r.underline]), [['Hello', false], ['か', true], [' ', false], ['world', false]])
  // once the composition ends, the caret having moved forgets the style
  ed.texts.select(6, 6)
  assert.equal(s.pending, null)
})

test('a session never starts on a layer that is not text', () => {
  const ed = editor()
  assert.equal(ed.texts.start(ed.board, { id: 'nope' }), null)
  assert.equal(ed.texts.current, null)
})
