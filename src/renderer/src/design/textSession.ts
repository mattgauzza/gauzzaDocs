import { walk } from '../../../shared/design/model'
import type { Design, Layer, TextRun } from '../../../shared/design/types'
import type { AgentOp } from '../../../shared/types'
import { plainText, spliceRuns } from './textEdit'

// A text editing session's life, apart from the canvas that shows it: start, input, end, an agent's change and flush.
// No DOM: the editor gives it a host to apply ops through, and the canvas listens for it to start and end.

export const AGENT_CHANGED_TEXT = 'An agent changed this text while you were typing. Your version is kept; undo once to see theirs.'
export const AGENT_REMOVED_TEXT = "An agent removed this text layer, so your typing wasn't kept."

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

const same = (a: TextRun[], b: TextRun[]): boolean => JSON.stringify(a) === JSON.stringify(b)
const settled = (p: Promise<unknown>): Promise<void> => p.then(() => {}, () => {})

type Listener = (event: { type: 'start' | 'end'; session: TextSession; done: Promise<void> }) => void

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
  private enders = new Set<() => void>()

  constructor(private host: SessionHost) {}

  listen(l: Listener): () => void {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  /**
   * Registers a canvas session that ends with these: every end() (undo, redo, save, close, quit, export, print, a menu,
   * a tool switch) and so every flush() ends it first. The pen finishes its path and a node drag cancels, there.
   */
  onEnd(f: () => void): () => void {
    this.enders.add(f)
    return () => void this.enders.delete(f)
  }
  private emit(type: 'start' | 'end', session: TextSession, done: Promise<void>): void {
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
      line: null, goal: null
    }
    this.current = s
    this.emit('start', s, Promise.resolve())
    return s
  }

  /** The text is now `next`, the caret at `end`. True when it changed. */
  input(next: string, end: number): boolean {
    const s = this.current
    if (!s || next === s.text) return false
    const first = !s.fresh && same(s.runs, s.start)
    if (!s.fresh) {
      const c = textChange(s.text, next, end)
      s.runs = spliceRuns(s.runs, c.start, c.end, c.insert)
    }
    const wasEmpty = !s.text.trim()
    s.text = next
    // the tab has unsaved changes from the first change on (a new layer's once it has text)
    if (s.fresh ? wasEmpty && !!next.trim() : first) this.host.changed()
    return true
  }

  /**
   * Ends the session under way: one op when anything changed (a set of its runs, or a new layer's add when it has text),
   * none otherwise. Resolves once that op is in (or refused).
   */
  end(): Promise<void> {
    for (const f of [...this.enders]) f()
    const s = this.current
    if (!s) return Promise.resolve()
    this.current = null
    let done: Promise<void>
    if (s.fresh) {
      this.host.doneDrawing()
      if (!s.text.trim()) done = Promise.resolve()
      else {
        const parent = s.fresh.parent
        done = settled(this.host.apply(s.board, [freshOp(s.fresh, s.text)]).then(r => {
          const ids = (r as { ids?: unknown } | null)?.ids
          const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
          if (list.length) this.host.added(s.board, list, parent)
        }))
      }
    } else if (!s.id || same(s.runs, s.start)) done = Promise.resolve()
    else {
      const key = `${s.board}\n${s.id}`
      done = settled(this.host.apply(s.board, [{ op: 'set', layer: s.id, props: { runs: s.runs } }]))
      const entry = { runs: s.runs, done }
      this.pending.set(key, entry)
      void done.then(() => this.pending.get(key) === entry && this.pending.delete(key))
    }
    this.emit('end', s, done)
    return done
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
