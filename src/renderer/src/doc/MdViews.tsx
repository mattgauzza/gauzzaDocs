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
import { findQuote, quoteLine } from '../quote'
import { FrontMatter } from './schema'
import { propertiesHtml, renderMarkdown } from './markdown'
import { showOnPage } from './mdMirror'

export type MdMode = 'edit' | 'read' | 'split' | 'source'
export const MODES: { id: MdMode; label: string; title: string }[] = [
  { id: 'edit', label: 'Edit', title: 'Rich editing, like Google Docs' },
  { id: 'read', label: 'Read', title: 'Clean reading view (GitHub style)' },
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
}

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
  onTopLine?(line: number): void
  /** The selection changed while the person was in the source: [from, to) of the text, equal when nothing is picked. */
  onSelect?(from: number, to: number): void
  fontSize?: number
}>(
  function MdSource(props, ref) {
    const host = useRef<HTMLDivElement>(null)
    const view = useRef<EditorView | null>(null)
    const external = useRef(false)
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
                const top = vw.lineBlockAtHeight(vw.scrollDOM.scrollTop)
                cb.current.onTopLine?.(vw.state.doc.lineAt(top.from).number - 1)
              }
            })
          ]
        })
      })
      view.current = v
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
      }
    }))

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
}>(function MdReader(props, ref) {
  const box = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const onSelect = useRef(props.onSelect)
  onSelect.current = props.onSelect
  useEffect(() => {
    if (body.current) body.current.innerHTML = renderMarkdown(props.markdown)
  }, [props.markdown])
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
    selection: () => pageSelection(body.current)
  }))
  useEffect(() => () => clearShown(null), [])

  // In-page anchors scroll the reader; other links open in the browser (the app routes them there).
  const onClick = (e: React.MouseEvent) => {
    clearShown(body.current)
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
    <div className="md-reader-scroll" ref={box} onClick={onClick}>
      <article className={`md-reader${props.wide ? ' wide' : ''}`} ref={body} style={props.zoom && props.zoom !== 100 ? { zoom: props.zoom / 100 } : undefined} />
    </div>
  )
})
