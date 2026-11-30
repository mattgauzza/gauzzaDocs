import { walk } from '../../../shared/design/model'
import type { Design, Layer, TextRun } from '../../../shared/design/types'
import type { AgentOp } from '../../../shared/types'
import { type RangeStyle, plainText, rangeState, sameRuns, spliceRuns, styleAt, styleRange, toggleStyle } from './textEdit'

// A text editing session's life, apart from the canvas that shows it: start, input, end, an agent's change and flush.
// No DOM: the editor gives it a host to apply ops through, and the canvas listens for it to start and end.

export const AGENT_CHANGED_TEXT = 'An agent changed this text while you were typing. Your version is kept; undo once to see theirs.'
export const AGENT_REMOVED_TEXT = "An agent removed this text layer, so your typing wasn't kept."

/**
 * Marks the panel's controls that style the selected text (Ruling 24): focus going into one doesn't end a text session
 * that has a selection.
 */
export const TEXT_STYLE_ATTR = 'data-text-style'

/** What the editor does for a session. */
export interface SessionHost {
  /** A layer's runs in the design as it is now, or null when it isn't a text layer there (or is gone). */
  runsOf(board: string, id: string): TextRun[] | null
  /** Applies ops on one artboard as one undo step, after anything already queued; resolves with the result, or null when refused. */
  apply(board: string, ops: AgentOp[]): Promise<unknown>
  /** The session first changed its text: the tab has changes that aren't saved. */
  changed(): void
  say(message: string): void
  /** A new layer was added: select it (in the group it went into). */
  added(board: string, ids: string[], parent: string | null): void
  /** A new layer's session ended: back to the select tool. */
  doneDrawing(): void
}

/** Where a new layer goes: the add op's props (its place and mode) and the group it goes into. */
export interface Fresh { props: Record<string, unknown>; parent: string | null }

export interface TextSession {
  board: string
  /** numbers each session (its preview's number on the canvas) */
  n: number
  /** the layer edited; a new layer's id is whatever its preview's add named, until it's added for real */
  id: string | null
  fresh: Fresh | null
  /** the runs it started from, and the runs now */
  start: TextRun[]
  runs: TextRun[]
  /** the plain text the runs hold now */
  text: string
  /** the line the caret shows on when its index ends one line and starts the next, and the x Up and Down keep going for */
  line: number | null
  goal: number | null
  /** the selection in the plain text, start before end (a caret when they're equal), as the canvas last reported it */
  sel: { start: number; end: number }
  /**
   * With a caret, the style Ctrl+B, I or U gave the text typed next at `pendingAt` (Ruling 24): used by the next input
   * there, and forgotten when the caret moves.
   */
  pending: RangeStyle | null
  pendingAt: number
}

/** How the text changed from `prev` to `next`, with the caret at `end` after it: the change ends at the caret. */
export function textChange(prev: string, next: string, end: number): { start: number; end: number; insert: string } {
  let tail = 0
  const most = Math.min(prev.length, Math.max(0, next.length - end))
  while (tail < most && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++
  let head = 0
  const most2 = Math.min(prev.length, next.length) - tail
  while (head < most2 && prev[head] === next[head]) head++
  return { start: head, end: prev.length - tail, insert: next.slice(head, next.length - tail) }
}

/** A layer's runs in a design, or null when it isn't a text layer on that artboard. */
export function runsIn(design: Design, board: string, id: string): TextRun[] | null {
  const a = design.artboards.find(x => x.id === board)
  let found: Layer | null = null
  if (a) walk(a.layers, l => void (l.id === id && (found = l)))
  const l = found as Layer | null
  return l?.type === 'text' ? l.runs : null
}

/** The add op a new layer's session makes. */
export const freshOp = (fresh: Fresh, text: string): AgentOp => ({
  op: 'add', type: 'text', props: { ...fresh.props, text }, ...(fresh.parent ? { parent: fresh.parent } : {})
})

// runs compared by what they hold: a style taken off and put back may bring its keys back in another order
const same = sameRuns
const settled = (p: Promise<unknown>): Promise<void> => p.then(() => {}, () => {})

/**
 * A session started or ended; `style`: part of its text was styled (its runs changed without typing); `select`: its
 * selection or its pending style changed.
 */
type Listener = (event: { type: 'start' | 'end' | 'style' | 'select'; session: TextSession; done: Promise<void> }) => void

/**
 * The editor's text sessions: one at a time. Ending one applies at most one op (a set of its runs, or a new layer's
 * add), queued behind anything the editor already has under way. Until that op is in, a session started again on the
 * same layer starts from the runs it ended with.
 */
export class TextSessions {
  current: TextSession | null = null
  private n = 0
  /** ends whose op isn't in yet, by artboard and layer */
  private pending = new Map<string, { runs: TextRun[]; done: Promise<void> }>()
  private listeners = new Set<Listener>()
  /** other canvas sessions (a pen path under way, a node drag) that end whenever this one does */
  private enders = new Set<(apply?: SessionHost['apply']) => void | Promise<void>>()

  constructor(private host: SessionHost) {}

  listen(l: Listener): () => void {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  /**
   * Registers a canvas session that ends with these: every end() (undo, redo, save, close, quit, export, print, a menu,
   * a tool switch) and so every flush() ends it first. The pen finishes its path and a node drag cancels, there.
   */
  onEnd(f: (apply?: SessionHost['apply']) => void | Promise<void>): () => void {
    this.enders.add(f)
    return () => void this.enders.delete(f)
  }
  /** Gives focus back to the text being edited (the canvas's textarea), after the panel styled part of it. */
  onFocus(f: () => void): () => void {
    this.focuser = f
    return () => void (this.focuser === f && (this.focuser = null))
  }
  focus(): void {
    if (this.current) this.focuser?.()
  }
  private focuser: (() => void) | null = null
  private emit(type: 'start' | 'end' | 'style' | 'select', session: TextSession, done: Promise<void>): void {
    for (const l of [...this.listeners]) l({ type, session, done })
  }

  /**
   * Starts a session on an existing text layer, or a new one, ending any under way first. null when the layer isn't a
   * text layer with runs.
   */
  start(board: string, target: { id: string } | { fresh: Fresh }): TextSession | null {
    void this.end()
    let start: TextRun[] = []
    let id: string | null = null
    if ('id' in target) {
      const runs = this.pending.get(`${board}\n${target.id}`)?.runs ?? this.host.runsOf(board, target.id)
      if (!runs?.length) return null
      start = runs
      id = target.id
    }
    const s: TextSession = {
      board, n: ++this.n, id, fresh: 'fresh' in target ? target.fresh : null, start, runs: start, text: plainText(start),
      line: null, goal: null, sel: { start: 0, end: 0 }, pending: null, pendingAt: 0
    }
    this.current = s
    this.emit('start', s, Promise.resolve())
    return s
  }

  /**
   * The text is now `next`, the caret at `end`. True when it changed. While an IME is `composing`, a style given at the
   * caret stays on what it composes there through every update.
   */
  input(next: string, end: number, composing = false): boolean {
    const s = this.current
    if (!s || next === s.text) return false
    const first = !s.fresh && same(s.runs, s.start)
    if (!s.fresh) {
      const c = textChange(s.text, next, end)
      s.runs = spliceRuns(s.runs, c.start, c.end, c.insert)
      // a style given at the caret goes on what's typed there, once
      if (s.pending && c.insert && c.start === s.pendingAt) s.runs = styleRange(s.runs, c.start, c.start + c.insert.length, s.pending)
    }
    if (!composing) s.pending = null
    const wasEmpty = !s.text.trim()
    s.text = next
    // the tab has unsaved changes from the first change on (a new layer's once it has text)
    if (s.fresh ? wasEmpty && !!next.trim() : first) this.host.changed()
    return true
  }

  /**
   * The canvas reports the selection (`start` and `end` in either order). A caret moved from where a pending style was
   * given forgets it, except while an IME is `composing` there.
   */
  select(start: number, end: number, composing = false): void {
    const s = this.current
    if (!s) return
    const sel = { start: Math.min(start, end), end: Math.max(start, end) }
    const moved = sel.start !== s.sel.start || sel.end !== s.sel.end
    const forget = !!s.pending && !composing && (sel.start !== sel.end || sel.start !== s.pendingAt)
    if (!moved && !forget) return
    s.sel = sel
    if (forget) s.pending = null
    this.emit('select', s, Promise.resolve())
  }

  /** Puts the session's new runs in: the tab has changes from the first change on, and the canvas shows them. */
  private restyle(s: TextSession, runs: TextRun[]): void {
    if (runs === s.runs) return
    const first = same(s.runs, s.start)
    s.runs = runs
    if (first && !same(s.runs, s.start)) this.host.changed()
    this.emit('style', s, Promise.resolve())
  }

  /**
   * Styles the selected text (Ruling 24): the session stays open with its selection, and its one op at the end holds the
   * style. False when there's nothing to style here (no session, a caret, or a new layer, which has no runs yet): the
   * panel then sets the whole layer as it always has.
   */
  style(patch: RangeStyle): boolean {
    const s = this.current
    if (!s || s.fresh || !s.id || s.sel.end <= s.sel.start) return false
    this.before = null
    this.restyle(s, styleRange(s.runs, s.sel.start, s.sel.end, patch))
    return true
  }

  /** The runs before a preview under way (a gradient stop dragged in the panel), to go back to if it's cancelled. */
  private before: { session: TextSession; runs: TextRun[] } | null = null
  /**
   * Shows `patch` on the selected text while a gesture in the panel is under way, each one worked out on the runs from
   * before it; null puts those runs back (cancelled). The gesture ends with style(), or null. False when there's nothing
   * to style here, as for style().
   */
  preview(patch: RangeStyle | null): boolean {
    const s = this.current
    if (!s || s.fresh || !s.id || s.sel.end <= s.sel.start) return false
    if (this.before?.session !== s) this.before = null
    if (!patch) {
      if (this.before) this.restyle(s, this.before.runs)
      this.before = null
      return true
    }
    this.before ??= { session: s, runs: s.runs }
    this.restyle(s, styleRange(this.before.runs, s.sel.start, s.sel.end, patch))
    return true
  }

  /**
   * Ctrl+B, I or U: toggles bold, italic or underline on the selection (on unless every character has it), or with a
   * caret on the text typed next there. False with no session or on a new layer.
   */
  toggle(key: 'bold' | 'italic' | 'underline'): boolean {
    const s = this.current
    if (!s || s.fresh || !s.id) return false
    if (s.sel.end > s.sel.start) return this.style(toggleStyle(rangeState(s.runs, s.sel.start, s.sel.end), key))
    // the caret: the style typed text would take there, with any pending style already given
    const at = s.sel.start
    const typed = { ...styleAt(s.runs, at), text: 'x' }
    const now = s.pending && s.pendingAt === at ? styleRange([typed], 0, 1, s.pending)[0] : typed
    s.pending = { ...(s.pendingAt === at ? s.pending : null), ...toggleStyle(rangeState([now], 0, 1), key) }
    s.pendingAt = at
    this.emit('select', s, Promise.resolve())
    return true
  }

  /**
   * Ends the session under way: one op when anything changed (a set of its runs, or a new layer's add when it has text),
   * none otherwise. Resolves once that op is in (or refused).
   */
  end(apply?: SessionHost['apply']): Promise<void> {
    const ending = [...this.enders].map(f => f(apply))
    // A caller already in the operation queue supplies its own writer so these ops stay in that slot.
    const otherDone = apply && Promise.all(ending).then(() => {})
    const s = this.current
    if (!s) return otherDone ?? Promise.resolve()
    this.current = null
    const write: SessionHost['apply'] = (board, ops) => apply && otherDone
      ? otherDone.then(() => apply(board, ops))
      : this.host.apply(board, ops)
    let done: Promise<void>
    if (s.fresh) {
      this.host.doneDrawing()
      if (!s.text.trim()) done = Promise.resolve()
      else {
        const parent = s.fresh.parent
        done = settled(write(s.board, [freshOp(s.fresh, s.text)]).then(r => {
          const ids = (r as { ids?: unknown } | null)?.ids
          const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
          if (list.length) this.host.added(s.board, list, parent)
        }))
      }
    } else if (!s.id || same(s.runs, s.start)) done = Promise.resolve()
    else {
      const key = `${s.board}\n${s.id}`
      done = settled(write(s.board, [{ op: 'set', layer: s.id, props: { runs: s.runs } }]))
      const entry = { runs: s.runs, done }
      this.pending.set(key, entry)
      void done.then(() => this.pending.get(key) === entry && this.pending.delete(key))
    }
    this.emit('end', s, done)
    return otherDone ? otherDone.then(() => done) : done
  }

  /**
   * Forgets the runs of ends whose op isn't in yet: an undo or redo is coming after those ops, so a session started
   * again on such a layer must start from the design as the undo or redo will leave it, not from the ended session.
   * (Until the op is in, the design is as it was before that session, which is what undoing it gives.)
   */
  forget(): void {
    this.pending.clear()
  }

  /** Ends the session under way and waits for every session's op still on its way. A second flush does nothing. */
  async flush(): Promise<void> {
    await this.end()
    await Promise.all([...this.pending.values()].map(p => p.done))
  }

  /**
   * An agent's op went from `before` to `after`. If it changed the runs of the layer being edited, the session ends at
   * once: the person's text, when they changed it, goes in as its own step after the agent's (their latest intent wins,
   * and both stay in history). If it removed the layer, the session ends with nothing applied.
   */
  agentChanged(before: Design, after: Design): void {
    const s = this.current
    if (!s || s.fresh || !s.id) return
    const was = runsIn(before, s.board, s.id)
    const now = runsIn(after, s.board, s.id)
    if (was && !now) {
      this.current = null
      this.emit('end', s, Promise.resolve())
      this.host.say(AGENT_REMOVED_TEXT)
      return
    }
    if (!was || !now || same(was, now)) return
    const typed = !same(s.runs, s.start)
    void this.end()
    if (typed) this.host.say(AGENT_CHANGED_TEXT)
  }
}
