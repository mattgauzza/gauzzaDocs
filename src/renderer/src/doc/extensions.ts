import { Extension, Node, mergeAttributes } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { ShownQuote } from '../editor'
import { type PageSetup, setupAttrs, setupFromAttrs } from '../../../shared/pageSetup'
import { type QuoteDrag, quoteHandle } from '../shell/quoteHandle'
import { findQuoteInDoc, quoteInDoc } from './live' // used only inside functions, so the import cycle with live.ts is harmless

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    blockAttrs: {
      /** Moves the current paragraphs/headings right (+1) or left (-1) by one indent step (0.5in). */
      indent: (delta: number) => ReturnType
      setBlockLineHeight: (value: string | null) => ReturnType
      setTitle: () => ReturnType
    }
    pageBreak: {
      setPageBreak: () => ReturnType
    }
  }
}

const BLOCKS = ['paragraph', 'heading']

/** Block-level attributes Google Docs has and StarterKit lacks: indent, line spacing, and the "Title" style. */
export const BlockAttrs = Extension.create({
  name: 'blockAttrs',
  addGlobalAttributes() {
    return [
      {
        types: BLOCKS,
        attributes: {
          indent: {
            default: 0,
            parseHTML: el => Math.round((parseFloat(el.style.marginLeft) || 0) / 48),
            renderHTML: a => (a.indent ? { style: `margin-left: ${a.indent * 48}px` } : {})
          },
          lineHeight: {
            default: null,
            parseHTML: el => el.style.lineHeight || null,
            renderHTML: a => (a.lineHeight ? { style: `line-height: ${a.lineHeight}` } : {})
          }
        }
      },
      {
        types: ['heading'],
        attributes: {
          title: {
            default: false,
            parseHTML: el => el.classList.contains('title'),
            renderHTML: a => (a.title ? { class: 'title' } : {})
          }
        }
      }
    ]
  },
  addCommands() {
    const each = (fn: (attrs: Record<string, unknown>) => Record<string, unknown>) => ({ tr, state, dispatch }: any) => {
      const { from, to } = state.selection
      let changed = false
      state.doc.nodesBetween(from, to, (node: any, pos: number) => {
        if (!BLOCKS.includes(node.type.name)) return
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...fn(node.attrs) })
        changed = true
        return false
      })
      if (changed && dispatch) dispatch(tr)
      return changed
    }
    return {
      indent: (delta: number) => each(a => ({ indent: Math.max(0, Math.min(10, (Number(a.indent) || 0) + delta)) })),
      setBlockLineHeight: (value: string | null) => each(() => ({ lineHeight: value })),
      setTitle:
        () =>
        ({ commands }: any) =>
          commands.setNode('heading', { level: 1, title: true })
    }
  },
  addKeyboardShortcuts() {
    return {
      // Tab indents a paragraph (lists handle Tab themselves through their own shortcuts, which run first).
      Tab: () => (this.editor.isActive('listItem') || this.editor.isActive('taskItem') || this.editor.isActive('table') ? false : this.editor.commands.indent(1)),
      'Shift-Tab': () => (this.editor.isActive('listItem') || this.editor.isActive('taskItem') || this.editor.isActive('table') ? false : this.editor.commands.indent(-1))
    }
  }
})

/**
 * A page break: prints as a new page, shows as a dashed line. With a `setup` it also starts a section: the pages after
 * it use that paper size, orientation and margins (shared/pageSetup.ts). `auto` marks one the app put in to give a
 * single page its own setup.
 */
export const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      setup: {
        default: null,
        parseHTML: el => setupFromAttrs(n => el.getAttribute(n)),
        renderHTML: a => (a.setup ? setupAttrs(a.setup as PageSetup) : {})
      },
      auto: {
        default: false,
        parseHTML: el => el.hasAttribute('data-auto'),
        renderHTML: a => (a.auto && a.setup ? { 'data-auto': '' } : {})
      }
    }
  },
  parseHTML: () => [{ tag: 'div.page-break' }, { tag: 'div[style*="page-break-after"]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes({ class: 'page-break' }, HTMLAttributes, { style: 'page-break-after: always' })],
  addCommands() {
    return { setPageBreak: () => ({ commands }) => commands.insertContent({ type: this.name }) }
  },
  addKeyboardShortcuts() {
    return { 'Mod-Enter': () => this.editor.commands.setPageBreak() }
  }
})

// ---------- decorations: agent flash and find matches ----------
export const flashKey = new PluginKey<DecorationSet>('agentFlash')
export const findKey = new PluginKey<{ deco: DecorationSet }>('findMatches')

/** Briefly highlights blocks an agent changed. Set meta { from, to } on flashKey; null clears. */
export const AgentFlash = Extension.create({
  name: 'agentFlash',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: flashKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, deco) {
            const meta = tr.getMeta(flashKey) as { from: number; to: number } | null | undefined
            if (meta === null) return DecorationSet.empty
            if (meta) {
              const decos: Decoration[] = []
              tr.doc.nodesBetween(Math.max(0, meta.from), Math.min(tr.doc.content.size, Math.max(meta.from, meta.to)), (node, pos) => {
                if (node.isBlock && (node.isTextblock || node.isAtom)) {
                  decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'agent-flash' }))
                  return false
                }
                return true
              })
              return DecorationSet.create(tr.doc, decos)
            }
            return deco.map(tr.mapping, tr.doc)
          }
        },
        props: { decorations: state => flashKey.getState(state) }
      })
    ]
  }
})

// ---------- comment highlights: the text each open thread quotes ----------
type QuotedThread = ShownQuote & { id: string; needsYou?: boolean }
/** The comment picked in the panel: its text stands out, with grips at its ends, until the person clicks elsewhere. */
type ActiveQuote = ShownQuote & { n: number; drag?: { from: number; to: number } }
interface MarksState { threads: QuotedThread[]; active: ActiveQuote | null; deco: DecorationSet }
type SaveQuote = (id: string, q: { quote: string; before: string }) => Promise<unknown>
export const commentKey = new PluginKey<MarksState>('commentMarks')

/** Marks for each quote where it is in the document (its first line, when the rest isn't there). */
function commentDecos(doc: Parameters<typeof findQuoteInDoc>[0], threads: QuotedThread[], active: ActiveQuote | null, save: SaveQuote) {
  const decos: Decoration[] = []
  const mark = (t: ShownQuote, attrs: Record<string, string>, at?: { from: number; to: number }) => {
    const hit: ReturnType<typeof findQuoteInDoc> = at ?? findQuoteInDoc(doc, t.quote, t.before)
    if (t.id) attrs['data-thread'] = t.id
    // An agent's thread highlights in that agent's color; the person's own comments stay Google Docs yellow.
    if (t.color) attrs.style = `--cmc: ${t.color}`
    if (hit) decos.push(hit.node ? Decoration.node(hit.from, hit.to, attrs) : Decoration.inline(hit.from, hit.to, attrs))
    return hit
  }
  // A thread where an agent asked the person something glows until they answer it.
  for (const t of threads) if (t.id !== active?.id) mark(t, { class: t.needsYou ? 'comment-mark needs-you' : 'comment-mark' })
  if (active) {
    // The changing number redraws the mark, so picking the same comment again pulses it again.
    const hit = mark(active, { class: `${active.id ? 'comment-mark ' : ''}comment-active`, 'data-n': String(active.n) }, active.drag)
    if (hit && !hit.node && active.id) {
      for (const side of ['start', 'end'] as const) {
        decos.push(Decoration.widget(side === 'start' ? hit.from : hit.to, view => quoteHandle(side, () => dragQuote(view, side, save), active.color), {
          side: side === 'start' ? -1 : 1, key: `quote-${side}-${active.id}`, stopEvent: () => true, ignoreSelection: true
        }))
      }
    }
  }
  return DecorationSet.create(doc, decos)
}

/** One drag of a grip: moves that end of the picked comment, and saves what it covers when let go. */
function dragQuote(view: EditorView, side: 'start' | 'end', save: SaveQuote): QuoteDrag {
  const set = (active: ActiveQuote | null) => view.isDestroyed || view.dispatch(view.state.tr.setMeta(commentKey, { active }).setMeta('addToHistory', false))
  const now = () => commentKey.getState(view.state)?.active ?? null
  const id = now()?.id
  return {
    scroller: view.dom.closest<HTMLElement>('.doc-canvas'),
    posAt: (left, top) => view.posAtCoords({ left, top })?.pos ?? null,
    move: pos => {
      const a = now()
      if (!a || a.id !== id) return
      const at = a.drag ?? findQuoteInDoc(view.state.doc, a.quote, a.before)
      if (!at) return
      const drag = side === 'start' ? { from: Math.min(pos, at.to - 1), to: at.to } : { from: at.from, to: Math.max(pos, at.from + 1) }
      // The grips sit against words: between blocks there is no line to sit on. An end that would leave no words
      // in the comment stays where it was.
      const q = quoteInDoc(view.state.doc, drag.from, drag.to)
      if (q) set({ ...a, drag: { from: q.from, to: q.to } })
    },
    end: commit => {
      const a = now()
      if (!a?.drag || !a.id || a.id !== id) return
      const { drag, ...was } = a
      const q = commit ? quoteInDoc(view.state.doc, drag.from, drag.to) : null
      if (!q) return void set(was)
      const { quote, before } = q
      set({ ...was, quote, before })
      save(a.id, { quote, before }).catch(() => now()?.id === a.id && set(was))
    }
  }
}

/**
 * Soft yellow marks on text that open comment threads quote, like Google Docs. Set meta { threads } or { active } on commentKey;
 * marks follow edits and are found again when the text changes. Clicking one calls onOpen with the thread id.
 */
export const CommentMarks = Extension.create<{ onOpen: (id: string) => void; onResize: SaveQuote }>({
  name: 'commentMarks',
  addOptions: () => ({ onOpen: () => {}, onResize: async () => {} }),
  addProseMirrorPlugins() {
    const { onOpen, onResize } = this.options
    return [
      new Plugin<MarksState>({
        key: commentKey,
        state: {
          init: () => ({ threads: [], active: null, deco: DecorationSet.empty }),
          apply(tr, value) {
            const meta = tr.getMeta(commentKey) as Partial<Pick<MarksState, 'threads' | 'active'>> | undefined
            if (!meta && (!tr.docChanged || (!value.threads.length && !value.active))) return value
            const { threads, active: picked } = { ...value, ...meta }
            const drag = picked?.drag && tr.docChanged ? { from: tr.mapping.map(picked.drag.from), to: tr.mapping.map(picked.drag.to) } : picked?.drag
            const active = picked && { ...picked, drag: drag && drag.to > drag.from ? drag : undefined }
            return { threads, active, deco: commentDecos(tr.doc, threads, active, onResize) }
          }
        },
        props: {
          decorations: state => commentKey.getState(state)?.deco,
          handleClick: (view, _pos, event) => {
            const mark = (event.target as HTMLElement | null)?.closest?.('.comment-mark') as HTMLElement | null
            const id = mark?.getAttribute('data-thread')
            if (id) onOpen(id)
            const marks = commentKey.getState(view.state)
            const t = marks?.threads.find(x => x.id === id)
            // Clicking marked text picks its comment; clicking anywhere else lets go of it.
            if (marks && (t?.id ?? null) !== (marks.active?.id ?? null) || (marks?.active && !t)) {
              view.dispatch(view.state.tr.setMeta(commentKey, { active: t ? { id: t.id, quote: t.quote, before: t.before, color: t.color, n: 0 } : null }).setMeta('addToHistory', false))
            }
            return false
          }
        }
      })
    ]
  }
})

/** Highlights find matches. Set meta { ranges: [from, to][], current } on findKey. */
export const FindMatches = Extension.create({
  name: 'findMatches',
  addProseMirrorPlugins() {
    return [
      new Plugin<{ deco: DecorationSet }>({
        key: findKey,
        state: {
          init: () => ({ deco: DecorationSet.empty }),
          apply(tr, value) {
            const meta = tr.getMeta(findKey) as { ranges: [number, number][]; current: number } | undefined
            if (meta)
              return {
                deco: DecorationSet.create(
                  tr.doc,
                  meta.ranges.map(([a, b], i) => Decoration.inline(a, b, { class: i === meta.current ? 'find-hit current' : 'find-hit' }))
                )
              }
            return { deco: value.deco.map(tr.mapping, tr.doc) }
          }
        },
        props: { decorations: state => findKey.getState(state)?.deco }
      })
    ]
  }
})
