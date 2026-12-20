import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CommentAnchor } from '../../../shared/types'
import { type AgentStatus, type Listener, type Thread, api, when } from '../lib'
import { Icon } from './icons'
import { usePanelSize } from './resize'
import { JoinChip } from './JoinChip'
import { CommentDraftImages, CommentImages, useCommentImages } from './CommentImages'
import { agentColor } from '../../../shared/agentColors'
import { markSeen, useNeedsYou } from './needsYou'

/** Open threads that quote some text, for highlighting in the editor. Reloads whenever the file's threads change. */
export function useQuotedThreads(path: string) {
  const [threads, setThreads] = useState<{ id: string; quote: string; before?: string; color?: string }[]>([])
  const needs = useNeedsYou(path)
  useEffect(() => {
    let alive = true
    const load = () =>
      api.commentsList(path).then(
        ts => alive && setThreads(ts.filter(t => !t.resolved && t.quote?.trim()).slice(0, 100).map(t => ({ id: t.id, quote: t.quote!.trim(), before: t.before, color: t.by === 'agent' ? agentColor(t.author) : undefined }))),
        () => {}
      )
    load()
    const off = window.gd.on('comments-changed', (file: string) => file.toLowerCase() === path.toLowerCase() && load())
    return () => {
      alive = false
      off()
    }
  }, [path])
  // Threads where an agent asked the person something glow in the text too.
  return useMemo(() => threads.map(t => (needs.has(t.id) ? { ...t, needsYou: true } : t)), [threads, needs])
}

/** Asks the shell to open the comments panel on one thread (clicking a highlight in the editor). */
export const focusThread = (path: string, id: string) => window.dispatchEvent(new CustomEvent('gd-focus-thread', { detail: { path, id } }))

/**
 * Comment threads beside the file, like Google Docs. Comments, replies and resolves made here are streamed to any
 * agent listening on the file (`gdocs listen`), and the agent's replies appear here as they arrive.
 */
interface PanelProps {
  path: string
  listeners: Listener[]
  onClose(): void
  onCount(n: number): void
  /** A thread was clicked: the editor shows what it points at (a design selects its layer, text scrolls into view). */
  onPick?(t: Thread): void
  focusThread?: { id: string; n: number } // bumped to scroll to and flash one thread
}

interface CommentStart {
  quote: string
  anchor?: CommentAnchor
  text?: string
  /** a picture that goes with it (a design's markup), still being drawn */
  picture?: Promise<File>
}

// Keep the unfinished composer with its tab. Only the visible panel loads threads and subscribes to updates.
export function CommentsForTab({ visible, start, ...panel }: PanelProps & { visible: boolean; start?: CommentStart }) {
  const [draft, setDraft] = useState('')
  const [selection, setSelection] = useState<CommentStart>()
  const box = useRef<HTMLTextAreaElement>(null)
  const images = useCommentImages()
  useEffect(() => {
    if (!start) return
    setSelection(start)
    if (start.text) setDraft(start.text)
    if (start.picture) images.attach(start.picture)
    const input = box.current
    const timer = window.setTimeout(() => {
      if (!input || input !== box.current) return
      input.focus()
      input.setSelectionRange(input.value.length, input.value.length)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [start])
  const clear = () => {
    setSelection(undefined)
    setDraft('')
    images.clear()
  }
  if (!visible) return null
  return <CommentsPanel key={panel.path} {...panel} onClose={() => { clear(); panel.onClose() }}
    draft={draft} setDraft={setDraft} selection={selection} dropSelection={() => setSelection(undefined)}
    clear={clear} images={images} box={box} />
}

function CommentsPanel(props: PanelProps & {
  draft: string
  setDraft(text: string): void
  selection?: CommentStart
  dropSelection(): void
  clear(): void
  images: ReturnType<typeof useCommentImages>
  box: RefObject<HTMLTextAreaElement | null>
}) {
  const [width, resizeHandle] = usePanelSize('comments', 340, { min: 260, max: 720, edge: 'left' })
  const [threads, setThreads] = useState<Thread[]>([])
  const [showResolved, setShowResolved] = useState(false)
  const { draft, images } = props
  const quote = props.selection?.quote || ''
  const anchor = props.selection?.anchor
  const fresh = useRef(new Set<string>()) // threads/replies that just arrived from an agent, highlighted briefly
  const needs = useNeedsYou(props.path) // threads where an agent asked the person something

  const load = () =>
    api.commentsList(props.path, true).then(ts => {
      setThreads(prev => {
        const seen = new Set(prev.flatMap(t => [t.id, ...t.replies.map(r => r.id)]))
        for (const t of ts) for (const x of [t, ...t.replies]) if (prev.length && !seen.has(x.id) && x.by === 'agent') fresh.current.add(x.id)
        return ts
      })
      props.onCount(ts.filter(t => !t.resolved).length)
    })
  useEffect(() => {
    load()
    const off = window.gd.on('comments-changed', (file: string) => file.toLowerCase() === props.path.toLowerCase() && load())
    return off
  }, [props.path])
  // Clicking a highlight in the editor brings its thread into view.
  const listRef = useRef<HTMLDivElement>(null)
  // Only a new click scrolls: a comment arriving later (threads.length) just retries one that wasn't loaded yet.
  const scrolledFor = useRef<number | undefined>(undefined)
  useEffect(() => {
    const id = props.focusThread?.id
    if (!id || scrolledFor.current === props.focusThread?.n) return
    if (threads.find(t => t.id === id)?.resolved) setShowResolved(true)
    const t = setTimeout(() => {
      const el = listRef.current?.querySelector(`[data-thread="${id}"]`) as HTMLElement | null
      if (!el) return
      scrolledFor.current = props.focusThread?.n
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      el.classList.remove('focused')
      void el.offsetWidth
      el.classList.add('focused')
    }, 60)
    return () => clearTimeout(t)
  }, [props.focusThread?.n, threads.length])

  const listening = props.listeners.filter(l => !l.path || l.path.toLowerCase() === props.path.toLowerCase())
  // Subscribed agents that are paused: nobody is listening then, but "add an agent" would be the wrong advice.
  const [paused, setPaused] = useState<AgentStatus[]>([])
  useEffect(() => {
    const mine = (l: AgentStatus[]) => setPaused(l.filter(a => a.state === 'paused' && a.path.toLowerCase() === props.path.toLowerCase()))
    api.agentsOn(props.path).then(mine, () => {})
    return window.gd.on('agents-state', mine)
  }, [props.path])
  const add = async () => {
    if (!draft.trim() && !images.files.length) return
    if (!await images.submit(screenshots => api.commentAdd(props.path, { text: draft, quote: quote || undefined, anchor: quote ? anchor : undefined, images: screenshots }))) return
    props.clear()
    load()
  }
  // Newest first, with the threads that need the person on top. A thread stays up there until the panel closes:
  // clicking it clears "Needs you", and it mustn't then jump away from under the pointer.
  const onTop = useRef(new Set<string>())
  for (const id of needs) onTop.current.add(id)
  const sorted = threads.filter(t => showResolved || !t.resolved).reverse().sort((a, b) => +onTop.current.has(b.id) - +onTop.current.has(a.id))
  // While the person is typing in the list, threads keep their places (new ones go on top) and the thread they're
  // typing in stays put on screen, so arriving comments and a cleared "Needs you" never move the box under them.
  const [typing, setTyping] = useState(false)
  const order = useRef<string[]>([])
  let shown = sorted
  if (typing) {
    const at = new Map(order.current.map((id, i) => [id, i]))
    const added = sorted.filter(t => !at.has(t.id))
    shown = [...added, ...sorted.filter(t => at.has(t.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!)]
  }
  order.current = shown.map(t => t.id)
  // The box being typed in (the same element across renders, since threads are keyed) and where it was on screen.
  const held = useRef<{ el: Element; top: number } | null>(null)
  const measure = () => {
    const el = document.activeElement
    held.current = el && el !== listRef.current && listRef.current?.contains(el) ? { el, top: el.getBoundingClientRect().top } : null
  }
  useLayoutEffect(() => {
    const was = held.current
    const list = listRef.current
    if (was && list?.contains(was.el)) list.scrollTop += was.el.getBoundingClientRect().top - was.top
    measure()
  })

  return (
    <aside className="comments" style={{ width }}>
      {resizeHandle}
      <header>
        <b className="grow">Comments</b>
        <label className="small muted cm-toggle">
          <input type="checkbox" checked={showResolved} onChange={e => setShowResolved(e.target.checked)} /> Resolved
        </label>
        <button className="icon-btn sm" onClick={props.onClose} title="Close comments"><Icon name="close" size={16} /></button>
      </header>

      <div className={`cm-listen${listening.length ? ' on' : ''}`}>
        {listening.length ? (
          <>
            <span className="cm-live" />
            <span><b>{[...new Set(listening.map(l => l.agent))].join(', ')}</b> {listening.length > 1 ? 'are' : 'is'} listening: your comments and edits go straight to {listening.length > 1 ? 'them' : 'it'}.{' '}
              <button className="cm-manage" onClick={() => window.dispatchEvent(new Event('gd-show-connections'))}>Manage</button>
            </span>
          </>
        ) : paused.length ? (
          <span>
            <b>{paused.map(a => a.name).join(', ')}</b> {paused.length > 1 ? 'are' : 'is'} paused.{' '}
            {paused.some(a => a.pausedReason) ? 'They kept waking each other, so they are waiting for you: comment to wake one, or @mention the one you want.' : 'Resume one to have it hear your comments.'}{' '}
            <button className="cm-manage" onClick={() => window.dispatchEvent(new Event('gd-show-connections'))}>Manage</button>
          </span>
        ) : (
          <span>
            No agent is listening. Use Add agent above, or have your agent run{' '}
            <JoinChip path={props.path} />{' '}
            to hear your comments and edits.
          </span>
        )}
      </div>

      <div className="cm-new">
        {quote && (
          <blockquote className="cm-quote">
            {quote.length > 240 ? quote.slice(0, 240) + '…' : quote}
            <button className="icon-btn sm" title="Comment on the whole file instead" onClick={props.dropSelection}><Icon name="close" size={14} /></button>
          </blockquote>
        )}
        <textarea
          ref={props.box}
          rows={2}
          value={draft}
          disabled={images.sending}
          placeholder={quote ? 'Comment on the selection… (Ctrl+Enter)' : 'Comment, or ask the agent for a change… (Ctrl+Enter)'}
          onChange={e => props.setDraft(e.target.value)}
          onPaste={images.paste}
          onKeyDown={e => {
            if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
            e.preventDefault()
            void add()
          }}
        />
        <CommentDraftImages draft={images} />
        {(draft.trim() || images.files.length > 0) && (
          <div className="cm-actions">
            <button className="btn sm" disabled={images.sending} onClick={props.clear}>Cancel</button>
            <button className="btn sm primary" disabled={images.sending} onClick={add}>Comment</button>
          </div>
        )}
      </div>

      <div className="cm-list" ref={listRef} onScroll={measure}
        onFocus={e => { if (e.target instanceof HTMLTextAreaElement) setTyping(true); measure() }}
        onBlur={e => { if (!listRef.current?.contains(e.relatedTarget as Node | null)) setTyping(false) }}>
        {!shown.length && <p className="muted small cm-empty">No comments yet. Select something and press Ctrl+Alt+M, or write above.</p>}
        {shown.map(t => (
          <ThreadCard key={t.id} t={t} path={props.path} fresh={fresh.current} needsYou={needs.has(t.id)} onChange={load} onPick={props.onPick} />
        ))}
      </div>
    </aside>
  )
}

function Avatar({ name, by }: { name: string; by: 'user' | 'agent' }) {
  return (
    <span className={`cm-avatar ${by}`} style={by === 'agent' ? { background: agentColor(name) } : undefined} title={by === 'agent' ? `${name} (agent)` : name}>
      {(name || '?').slice(0, 1).toUpperCase()}
    </span>
  )
}

function ThreadCard({ t, path, fresh, needsYou, onChange, onPick }: { t: Thread; path: string; fresh: Set<string>; needsYou: boolean; onChange(): void; onPick?(t: Thread): void }) {
  const [reply, setReply] = useState('')
  const images = useCommentImages()
  const [open, setOpen] = useState(false)
  const send = async () => {
    if (!reply.trim() && !images.files.length) return
    if (!await images.submit(screenshots => api.commentReply(path, t.id, reply, screenshots))) return
    setReply('')
    onChange()
  }
  const isFresh = (id: string) => {
    if (!fresh.has(id)) return false
    setTimeout(() => fresh.delete(id), 4000)
    return true
  }
  return (
    <div data-thread={t.id} style={t.by === 'agent' ? { ['--agent' as string]: agentColor(t.author), borderLeft: `3px solid ${agentColor(t.author)}` } : undefined} className={`cm-thread${t.resolved ? ' resolved' : ''}${isFresh(t.id) ? ' fresh' : ''}${needsYou ? ' needs-you' : ''}`} onClick={e => {
      setOpen(true)
      markSeen(path, t)
      // Dragging over a comment to copy its words is not a request to go anywhere.
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return
      onPick?.(t)
    }}>
      <div className="cm-head">
        <Avatar name={t.author} by={t.by} />
        <div className="grow">
          <div className="cm-identity"><b>{t.author}</b>{t.by === 'agent' && <span className="cm-badge">agent</span>}</div>
          <div className="cm-meta muted small">
            <span>{when(t.created)}{t.resolved ? ' · resolved' : ''}</span>
            {needsYou && <span className="cm-needs" title="An agent asked you something here. Reply, resolve or click to clear it.">Needs you</span>}
          </div>
        </div>
        <button className="icon-btn sm" title={t.resolved ? 'Reopen' : 'Resolve'} onClick={e => (e.stopPropagation(), api.commentResolve(path, t.id, !t.resolved).then(onChange))}>
          <Icon name={t.resolved ? 'sync' : 'check'} size={18} />
        </button>
        {t.by === 'user' && (
          <button className="icon-btn sm" title="Delete thread" onClick={e => (e.stopPropagation(), api.commentDelete(path, t.id).then(onChange))}>
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      {t.quote && <blockquote className="cm-quote">{t.quote.length > 240 ? t.quote.slice(0, 240) + '…' : t.quote}</blockquote>}
      {t.text && <p className="cm-text">{t.text}</p>}
      <CommentImages path={path} images={t.images} />
      {t.replies.map(r => (
        <div key={r.id} style={r.by === 'agent' ? { ['--agent' as string]: agentColor(r.author) } : undefined} className={`cm-reply${isFresh(r.id) ? ' fresh' : ''}`}>
          <div className="cm-head">
            <Avatar name={r.author} by={r.by} />
            <div className="grow cm-identity"><b>{r.author}</b>{r.by === 'agent' && <span className="cm-badge">agent</span>} <span className="muted small">{when(r.created)}</span></div>
          </div>
          {r.text && <p className="cm-text">{r.text}</p>}
          <CommentImages path={path} images={r.images} />
        </div>
      ))}
      {(open || t.replies.length > 0) && !t.resolved && (
        <div className="cm-reply-box" onClick={e => e.stopPropagation()}>
          <textarea rows={1} placeholder="Reply… (Ctrl+Enter)" value={reply} disabled={images.sending}
            onChange={e => setReply(e.target.value)} onPaste={images.paste}
            onKeyDown={e => {
              if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
              e.preventDefault()
              void send()
            }} />
          <CommentDraftImages draft={images} />
          {(reply.trim() || images.files.length > 0) && <button className="btn sm primary" disabled={images.sending} onClick={send}>Reply</button>}
        </div>
      )}
    </div>
  )
}
