import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { searchKeymap } from '@codemirror/search'
import { findWidget, openFind } from '../text/findWidget'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import { oneDark } from '@codemirror/theme-one-dark'
import { Decoration, type DecorationSet, EditorView, highlightActiveLine, keymap, lineNumbers } from '@codemirror/view'
import { syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter } from '@codemirror/language'
import { type Fold, findExact, findFolded, findQuote, foldText, quoteLine } from '../quote'
import { FrontMatter } from './schema'
import { propertiesHtml, renderMarkdown } from './markdown'
import { showOnPage } from './mdMirror'

export type MdMode = 'edit' | 'read' | 'split' | 'source'
export const MODES: { id: MdMode; label: string; title: string }[] = [
  { id: 'edit', label: 'Edit', title: 'Rich editing, like Google Docs' },
  { id: 'read', label: 'Read', title: 'Read the rendered Markdown' },
  { id: 'split', label: 'Split', title: 'Markdown source beside the rendered page' },
  { id: 'source', label: 'Source', title: 'The Markdown text itself' }
]

/** Remembered per file, so a README you read stays in reading view next time. */
const modeKey = (path: string) => `mdMode:${path.toLowerCase()}`
export function loadMode(path: string): MdMode {
  try {
    const v = localStorage.getItem(modeKey(path)) as MdMode | null
    return v && MODES.some(m => m.id === v) ? v : 'edit'
  } catch {
    return 'edit'
  }
}
export function saveMode(path: string, mode: MdMode) {
  try {
    localStorage.setItem(modeKey(path), mode)
  } catch { /* storage off */ }
}

export function ModeSwitch({ mode, onMode }: { mode: MdMode; onMode(m: MdMode): void }) {
  return (
    <span className="md-modes" role="tablist" aria-label="Markdown view">
      {MODES.map(m => (
        <button key={m.id} role="tab" aria-selected={mode === m.id} className={mode === m.id ? 'on' : ''} title={m.title} onMouseDown={e => e.preventDefault()} onClick={() => onMode(m.id)}>
          {m.label}
        </button>
      ))}
    </span>
  )
}

// ---------- front matter in the rich editor: a read-only "Properties" block ----------

export const FrontMatterView = FrontMatter.extend({
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement('div')
      dom.className = 'md-fm'
      dom.contentEditable = 'false'
      dom.innerHTML = propertiesHtml(String(node.attrs.yaml || ''))
      dom.title = 'Front matter: edit it in Source or Split view'
      return { dom, ignoreMutation: () => true, stopEvent: e => e.type === 'click' || e.type === 'mousedown' }
    }
  }
})

// ---------- Source: CodeMirror with Markdown highlighting ----------

const isDark = () => {
  const t = document.documentElement.dataset.theme
  return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches)
}

export interface SourceApi {
  getText(): string
  /** Replaces the text from outside (an agent edited the document), keeping the cursor near where it was. */
  setText(text: string): void
  undo(): void
  redo(): void
  find(): void
  focus(): void
  scrollToLine(line: number): void
  /** Selects the text a comment quotes and scrolls to it; false when it isn't there. */
  showQuote(quote: string): boolean
  /** Marks text picked on the other side of Split view (null clears it), scrolling it into view. */
  mirror(span: [number, number] | null): void
  /** Scrolls so this source line (fractional, 0-based) is at the top, or to an end. */
  syncTo(at: ScrollAt): void
}

/** Where a pane is scrolled to, in source lines: fractional, so the panes stay together inside long blocks. */
export interface ScrollAt { line: number; edge: 'top' | 'bottom' | null }
const edgeOf = (el: HTMLElement): ScrollAt['edge'] => (el.scrollTop <= 1 ? 'top' : el.scrollTop >= el.scrollHeight - el.clientHeight - 1 ? 'bottom' : null)

/** Open comment threads, as useQuotedThreads gives them. */
export type Quoted = { id: string; quote: string; before?: string; color?: string; needsYou?: boolean }
/** Where a thread's words are in the text: exact (nearest its `before`), else ignoring Markdown syntax and spacing. */
function locateQuote(text: string, t: Quoted, fold: () => Fold): [number, number] | null {
  const quote = t.quote.trim()
  const at = findExact(text, quote, t.before)
  if (at >= 0) return [at, at + quote.length]
  return text.length > 200_000 ? null : findFolded(quote, fold())
}

const threadsEffect = StateEffect.define<Quoted[]>()
function threadDecos(doc: EditorState['doc'], threads: Quoted[]): DecorationSet {
  if (!threads.length) return Decoration.none
  const text = doc.toString()
  let f: Fold | undefined
  const ranges = threads
    .map(t => {
      const hit = locateQuote(text, t, () => (f ??= foldText(text)))
      return hit && hit[1] > hit[0]
        ? Decoration.mark({ class: `cm-comment-mark${t.needsYou ? ' needs-you' : ''}`, attributes: { 'data-thread': t.id, ...(t.color ? { style: `--cmc: ${t.color}` } : {}) } }).range(hit[0], hit[1])
        : null
    })
    .filter((r): r is NonNullable<typeof r> => !!r)
    .sort((a, b) => a.from - b.from)
  return Decoration.set(ranges)
}
const threadsField = StateField.define<{ threads: Quoted[]; deco: DecorationSet }>({
  create: () => ({ threads: [], deco: Decoration.none }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(threadsEffect)) return { threads: e.value, deco: threadDecos(tr.state.doc, e.value) }
    return tr.docChanged && value.threads.length ? { threads: value.threads, deco: threadDecos(tr.state.doc, value.threads) } : value
  },
  provide: f => EditorView.decorations.from(f, v => v.deco)
})

// Text picked on the rendered side of Split view, drawn like a selection.
const mirrorEffect = StateEffect.define<[number, number] | null>()
const mirrorField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(mirrorEffect)) return e.value ? Decoration.set([Decoration.mark({ class: 'cm-md-mirror' }).range(e.value[0], e.value[1])]) : Decoration.none
    }
    return deco.map(tr.changes)
  },
  provide: f => EditorView.decorations.from(f)
})

export const MdSource = forwardRef<SourceApi, {
  initial: string
  onChange(text: string): void
  /** The person scrolled the source (not when syncTo moved it). */
  onScrollAt?(at: ScrollAt): void
  /** Open comment threads to highlight, and what clicking one does. */
  threads?: Quoted[]
  onOpenThread?(id: string): void
  /** The selection changed while the person was in the source: [from, to) of the text, equal when nothing is picked. */
  onSelect?(from: number, to: number): void
  fontSize?: number
}>(
  function MdSource(props, ref) {
    const host = useRef<HTMLDivElement>(null)
    const view = useRef<EditorView | null>(null)
    const external = useRef(false)
    // Scrolls syncTo makes are not reported back, or the two panes would drive each other.
    const quietUntil = useRef(0)
    const cb = useRef(props)
    cb.current = props

    useEffect(() => {
      const theme = new Compartment()
      const v = new EditorView({
        parent: host.current!,
        state: EditorState.create({
          doc: props.initial,
          extensions: [
            lineNumbers(),
            foldGutter(),
            history(),
            highlightActiveLine(),
            bracketMatching(),
            findWidget(),
            mirrorField,
            threadsField,
            syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
            markdown({ base: markdownLanguage, codeLanguages: languages }),
            EditorView.lineWrapping,
            keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
            theme.of(isDark() ? oneDark : []),
            EditorView.theme({
              '&': { height: '100%', fontSize: `${props.fontSize || 14}px`, backgroundColor: 'var(--surface)' },
              '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
              '.cm-gutters': { backgroundColor: 'var(--surface)', borderRight: '1px solid var(--line-soft)', color: 'var(--muted)' },
              '.cm-content': { padding: '12px 0' }
            }),
            EditorView.updateListener.of(u => {
              if (u.docChanged && !external.current) cb.current.onChange(u.state.doc.toString())
              if (u.selectionSet && u.view.hasFocus) {
                const { from, to } = u.state.selection.main
                cb.current.onSelect?.(from, to)
              }
            }),
            EditorView.domEventHandlers({
              scroll: (_e, vw) => {
                if (Date.now() < quietUntil.current) return
                // The document height at the top of the viewport, and how far into that line's block it is.
                const h = Math.max(0, vw.scrollDOM.getBoundingClientRect().top - vw.documentTop)
                const b = vw.lineBlockAtHeight(h)
                const frac = b.height ? Math.min(1, Math.max(0, (h - b.top) / b.height)) : 0
                cb.current.onScrollAt?.({ line: vw.state.doc.lineAt(b.from).number - 1 + frac, edge: edgeOf(vw.scrollDOM) })
              },
              mousedown: e => {
                const id = (e.target as HTMLElement | null)?.closest?.('.cm-comment-mark')?.getAttribute('data-thread')
                if (id) cb.current.onOpenThread?.(id)
                return false
              }
            })
          ]
        })
      })
      view.current = v
      if (props.threads?.length) v.dispatch({ effects: threadsEffect.of(props.threads) })
      const retheme = () => v.dispatch({ effects: theme.reconfigure(isDark() ? oneDark : []) })
      const mq = matchMedia('(prefers-color-scheme: dark)')
      mq.addEventListener('change', retheme)
      const mo = new MutationObserver(retheme)
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
      return () => {
        mq.removeEventListener('change', retheme)
        mo.disconnect()
        v.destroy()
        view.current = null
      }
    }, [])

    useImperativeHandle(ref, () => ({
      getText: () => view.current?.state.doc.toString() ?? '',
      setText: text => {
        const v = view.current
        if (!v) return
        const cur = v.state.doc.toString()
        if (cur === text) return
        // Minimal change (common prefix/suffix) so the cursor and scroll stay put.
        let a = 0
        while (a < cur.length && a < text.length && cur[a] === text[a]) a++
        let b = 0
        while (b < cur.length - a && b < text.length - a && cur[cur.length - 1 - b] === text[text.length - 1 - b]) b++
        external.current = true
        try {
          v.dispatch({ changes: { from: a, to: cur.length - b, insert: text.slice(a, text.length - b) } })
        } finally {
          external.current = false
        }
      },
      undo: () => view.current && undo(view.current),
      redo: () => view.current && redo(view.current),
      find: () => view.current && openFind(view.current),
      focus: () => view.current?.focus(),
      scrollToLine: line => {
        const v = view.current
        if (!v) return
        const pos = v.state.doc.line(Math.max(1, Math.min(line + 1, v.state.doc.lines))).from
        v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start' }) })
        v.focus()
      },
      showQuote: quote => {
        const v = view.current
        const hit = v && findQuote(v.state.doc.toString(), quoteLine(quote))
        if (!v || !hit) return false
        v.dispatch({ selection: { anchor: hit[0], head: hit[1] }, effects: EditorView.scrollIntoView(hit[0], { y: 'center' }) })
        v.focus()
        return true
      },
      mirror: span => {
        const v = view.current
        if (!v) return
        const len = v.state.doc.length
        const s = span && span[1] > span[0] && span[1] <= len ? span : null
        v.dispatch({ effects: [mirrorEffect.of(s), ...(s ? [EditorView.scrollIntoView(s[0], { y: 'nearest' })] : [])] })
      },
      syncTo: at => {
        const v = view.current
        if (!v) return
        const el = v.scrollDOM
        let top: number
        if (at.edge === 'top') top = 0
        else if (at.edge === 'bottom') top = el.scrollHeight
        else {
          const n = Math.max(0, Math.min(Math.floor(at.line), v.state.doc.lines - 1))
          const b = v.lineBlockAt(v.state.doc.line(n + 1).from)
          const h = b.top + (at.line - n) * b.height
          // From document height to scrollTop: the document starts this far below the scroller's top.
          top = h + (v.documentTop - el.getBoundingClientRect().top) + el.scrollTop
        }
        if (Math.abs(el.scrollTop - top) < 1) return
        quietUntil.current = Date.now() + 120
        el.scrollTop = top
      }
    }))
    useEffect(() => {
      view.current?.dispatch({ effects: threadsEffect.of(props.threads ?? []) })
    }, [props.threads])

    return <div className="md-source" ref={host} />
  }
)

// ---------- Reading: rendered Markdown ----------

export interface ReaderApi {
  /** Scrolls so the block holding this source line (0-based) is at the top. */
  scrollToLine(line: number, smooth?: boolean): void
  scrollToHeading(index: number): void
  /** Highlights the text a comment quotes and scrolls to it; false when it isn't there. */
  showQuote(quote: string): boolean
  /** The rendered page, for mapping a selection to the source. */
  body(): HTMLElement | null
  /** Marks text picked on the other side of Split view (null clears it). */
  mirror(range: Range | null): void
  /** The words picked on the page, if any. */
  selection(): Range | null
  /** Scrolls so this source line (fractional, 0-based) is at the top, or to an end. */
  syncTo(at: ScrollAt): void
}

/** The rendered blocks' source lines and their heights in the scroller, in order. */
function anchors(box: HTMLElement, body: HTMLElement) {
  const top = box.getBoundingClientRect().top - box.scrollTop
  const out: { line: number; y: number }[] = []
  for (const b of body.querySelectorAll<HTMLElement>('.md-block')) {
    const line = Number(b.dataset.line)
    const y = b.getBoundingClientRect().top - top
    const last = out[out.length - 1]
    if (Number.isNaN(line) || (last && (line <= last.line || y < last.y))) continue
    out.push({ line, y })
  }
  return out
}

/** Marks each open thread's words on the page with the same highlight the rich editor draws. */
function markThreads(body: HTMLElement, threads: Quoted[]) {
  for (const m of Array.from(body.querySelectorAll('span.comment-mark[data-thread]'))) m.replaceWith(...Array.from(m.childNodes))
  body.normalize()
  if (!threads.length) return
  const text = body.textContent || ''
  let f: Fold | undefined
  for (const t of threads) {
    const hit = locateQuote(text, t, () => (f ??= foldText(text)))
    if (!hit) continue
    // Wrap the part of every text node the words cover (they may run across bold, links and blocks).
    const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const parts: { node: Text; from: number; to: number }[] = []
    for (let at = 0; walk.nextNode(); ) {
      const n = walk.currentNode as Text
      const end = at + n.data.length
      if (end > hit[0] && at < hit[1] && n.data.trim()) parts.push({ node: n, from: Math.max(0, hit[0] - at), to: Math.min(n.data.length, hit[1] - at) })
      at = end
      if (at >= hit[1]) break
    }
    for (const p of parts) {
      let n = p.node
      if (p.from > 0) n = n.splitText(p.from)
      if (p.to - p.from < n.data.length) n.splitText(p.to - p.from)
      const span = document.createElement('span')
      span.className = `comment-mark${t.needsYou ? ' needs-you' : ''}`
      span.dataset.thread = t.id
      if (t.color) span.style.setProperty('--cmc', t.color)
      n.replaceWith(span)
      span.append(n)
    }
  }
}

const pageSelection = (body: HTMLElement | null) => {
  const s = getSelection()
  if (!body || !s || s.rangeCount === 0 || s.isCollapsed) return null
  const r = s.getRangeAt(0)
  return body.contains(r.commonAncestorContainer) ? r : null
}

const clearShown = (el: HTMLElement | null) => {
  CSS.highlights.delete('comment-active')
  el?.querySelector('.comment-active')?.classList.remove('comment-active')
}

export const MdReader = forwardRef<ReaderApi, {
  markdown: string
  wide?: boolean
  zoom?: number
  /** The person picked text on the page (a Range), or let go of it (null). */
  onSelect?(range: Range | null): void
  /** The person scrolled the page (not when syncTo moved it). */
  onScrollAt?(at: ScrollAt): void
  /** Open comment threads to highlight, and what clicking one does. */
  threads?: Quoted[]
  onOpenThread?(id: string): void
}>(function MdReader(props, ref) {
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const quietUntil = useRef(0)
  const cb = useRef(props)
  cb.current = props
  const onSelect = useRef(props.onSelect)
  onSelect.current = props.onSelect
  useEffect(() => {
    if (!body.current) return
    const page = renderMarkdown(props.markdown)
    box.current?.classList.toggle('md-article-view', page.article)
    body.current.innerHTML = page.html
    markThreads(body.current, props.threads ?? [])
  }, [props.markdown])
  useEffect(() => {
    if (body.current) markThreads(body.current, props.threads ?? [])
  }, [props.threads])
  const onScroll = () => {
    const el = box.current
    if (!el || !body.current || Date.now() < quietUntil.current || !cb.current.onScrollAt) return
    const a = anchors(el, body.current)
    const y = el.scrollTop
    let i = -1
    while (i + 1 < a.length && a[i + 1].y <= y) i++
    const lines = props.markdown.split('\n').length
    const cur = i >= 0 ? a[i] : { line: 0, y: 0 }
    const next = a[i + 1] ?? { line: lines, y: el.scrollHeight }
    const line = cur.line + (next.y > cur.y ? ((y - cur.y) / (next.y - cur.y)) * (next.line - cur.line) : 0)
    cb.current.onScrollAt({ line, edge: edgeOf(el) })
  }
  // Selections made on the page (not ones elsewhere that happen to change the document's selection).
  useEffect(() => {
    let had = false
    const on = () => {
      const s = getSelection()
      const inside = !!s && !!s.anchorNode && !!body.current?.contains(s.anchorNode)
      const r = pageSelection(body.current)
      if (r) {
        had = true
        onSelect.current?.(r)
      } else if (inside && had) {
        had = false
        onSelect.current?.(null)
      }
    }
    document.addEventListener('selectionchange', on)
    return () => {
      document.removeEventListener('selectionchange', on)
      showOnPage(null)
    }
  }, [])

  useImperativeHandle(ref, () => ({
    scrollToLine: (line, smooth) => {
      const el = box.current
      if (!el || !body.current) return
      const blocks = Array.from(body.current.querySelectorAll<HTMLElement>('.md-block'))
      let target: HTMLElement | null = null
      for (const b of blocks) {
        if (Number(b.dataset.line) <= line) target = b
        else break
      }
      el.scrollTo({ top: target ? target.offsetTop - 16 : 0, behavior: smooth ? 'smooth' : 'auto' })
    },
    scrollToHeading: i => {
      const h = body.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')[i]
      if (h && box.current) box.current.scrollTo({ top: h.offsetTop - 16, behavior: 'smooth' })
    },
    showQuote: quote => {
      if (!body.current) return false
      clearShown(body.current)
      const q = quoteLine(quote)
      const nodes: { node: Text; at: number }[] = []
      let text = ''
      const walk = document.createTreeWalker(body.current, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        nodes.push({ node: walk.currentNode as Text, at: text.length })
        text += walk.currentNode.nodeValue
      }
      const hit = findQuote(text, q)
      if (!hit) {
        const img = Array.from(body.current.querySelectorAll('img')).find(i => i.alt && findQuote(i.alt, q))
        img?.classList.add('comment-active')
        img?.scrollIntoView({ block: 'center', behavior: 'smooth' })
        return !!img
      }
      const start = nodes.filter(n => n.at <= hit[0]).pop()!
      const end = nodes.filter(n => n.at < hit[1]).pop()!
      const range = document.createRange()
      range.setStart(start.node, hit[0] - start.at)
      range.setEnd(end.node, hit[1] - end.at)
      CSS.highlights.set('comment-active', new Highlight(range))
      start.node.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      return true
    },
    body: () => body.current,
    mirror: range => showOnPage(range),
    selection: () => pageSelection(body.current),
    syncTo: at => {
      const el = box.current
      if (!el || !body.current) return
      let top: number
      if (at.edge === 'top') top = 0
      else if (at.edge === 'bottom') top = el.scrollHeight
      else {
        const a = anchors(el, body.current)
        let i = -1
        while (i + 1 < a.length && a[i + 1].line <= at.line) i++
        const lines = props.markdown.split('\n').length
        const cur = i >= 0 ? a[i] : { line: 0, y: 0 }
        const next = a[i + 1] ?? { line: lines, y: el.scrollHeight }
        top = cur.y + (next.line > cur.line ? ((at.line - cur.line) / (next.line - cur.line)) * (next.y - cur.y) : 0)
      }
      if (Math.abs(el.scrollTop - top) < 1) return
      quietUntil.current = Date.now() + 120
      el.scrollTop = top
    }
  }))
  useEffect(() => () => clearShown(null), [])

  // In-page anchors scroll the reader; other links open in the browser (the app routes them there).
  const onClick = (e: React.MouseEvent) => {
    clearShown(body.current)
    const id = (e.target as HTMLElement).closest<HTMLElement>('.comment-mark[data-thread]')?.dataset.thread
    if (id && getSelection()?.isCollapsed) cb.current.onOpenThread?.(id)
    const a = (e.target as HTMLElement).closest('a')
    if (!a) return
    const href = a.getAttribute('href') || ''
    if (href.startsWith('#')) {
      e.preventDefault()
      const t = body.current?.querySelector<HTMLElement>(`#${CSS.escape(decodeURIComponent(href.slice(1)))}`)
      if (t && box.current) box.current.scrollTo({ top: t.offsetTop - 16, behavior: 'smooth' })
    } else if (!/^https?:|^mailto:/i.test(href)) e.preventDefault() // relative file links: nothing to open them in yet
  }

  return (
    <div className="md-reader-scroll" ref={box} onClick={onClick} onScroll={onScroll}>
      <article className={`md-reader${props.wide ? ' wide' : ''}`} ref={body} style={props.zoom && props.zoom !== 100 ? { zoom: props.zoom / 100 } : undefined} />
    </div>
  )
})
