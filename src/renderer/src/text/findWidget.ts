// The find and replace box for the CodeMirror editors (text files and Markdown source):
// a card floating at the top right with a "3 of 17" count, a red "No results" state,
// toggles for case, regex and whole word, a replace row that folds away, and a mark
// on the scrollbar for every match. CodeMirror's own search finds and replaces; this
// only draws the box and the marks.
import {
  SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel as openPanel, replaceAll, replaceNext, search, setSearchQuery
} from '@codemirror/search'
import { type EditorState, type Extension, Prec } from '@codemirror/state'
import { EditorView, type Panel, ViewPlugin, type ViewUpdate, keymap } from '@codemirror/view'

/** Counting stops here, so a one-letter search in a huge file stays quick. */
export const COUNT_CAP = 10000

export type MatchCount = { total: number; current: number; capped: boolean }

/** How many matches the query has, and which one (1-based, 0 for none) the selection sits on. */
export function countMatches(state: EditorState, query: SearchQuery, cap = COUNT_CAP): MatchCount {
  if (!query.valid) return { total: 0, current: 0, capped: false }
  const sel = state.selection.main
  const cursor = query.getCursor(state)
  let total = 0
  let current = 0
  for (let r = cursor.next(); !r.done; r = cursor.next()) {
    total++
    if (!current && r.value.from === sel.from && r.value.to === sel.to) current = total
    if (total >= cap) return { total, current, capped: true }
  }
  return { total, current, capped: false }
}

/** The counter text: "3 of 17", "17 results" before one is picked, "No results", or "" with no search. */
export function countLabel(query: SearchQuery, c: MatchCount): string {
  if (!query.search) return ''
  if (!query.valid) return 'Invalid pattern'
  if (!c.total) return 'No results'
  const total = c.capped ? `${c.total.toLocaleString()}+` : c.total.toLocaleString()
  if (c.current) return `${c.current.toLocaleString()} of ${total}`
  return `${total} ${c.total === 1 ? 'result' : 'results'}`
}

/** Where each match starts, as document positions, at most `cap` of them. */
export function matchStarts(state: EditorState, query: SearchQuery, cap = COUNT_CAP): number[] {
  if (!query.valid) return []
  const out: number[] = []
  const cursor = query.getCursor(state)
  for (let r = cursor.next(); !r.done && out.length < cap; r = cursor.next()) out.push(r.value.from)
  return out
}

// ---------- the box ----------

const ICON = {
  chevron: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  up: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13V3M4 7l4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  down: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
  replace: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 5h8l-2-2M13 11H5l2 2" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  replaceAll: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 8.5l2.5 2.5L9 6.5M7 11l1 1 5.5-5.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (html) e.innerHTML = html
  return e
}

class FindPanel implements Panel {
  dom: HTMLElement
  top = true
  private find: HTMLInputElement
  private repl: HTMLInputElement
  private count: HTMLElement
  private field: HTMLElement
  private replRow: HTMLElement
  private fold: HTMLButtonElement
  private toggles: Record<'caseSensitive' | 'regexp' | 'wholeWord', HTMLButtonElement>
  private query: SearchQuery

  constructor(private view: EditorView) {
    this.query = getSearchQuery(view.state)
    const btn = (cls: string, label: string, html: string, run: () => void) => {
      const b = el('button', { type: 'button', class: `gd-find-btn ${cls}`, title: label, 'aria-label': label }, html)
      b.addEventListener('mousedown', e => e.preventDefault())
      b.addEventListener('click', run)
      return b
    }
    const toggle = (key: 'caseSensitive' | 'regexp' | 'wholeWord', label: string, text: string) => {
      const b = btn('gd-find-toggle', label, '', () => this.commit({ [key]: !this.query[key] }))
      b.textContent = text
      return b
    }

    this.fold = btn('gd-find-fold', 'Show replace (Ctrl+H)', ICON.chevron, () => this.showReplace(!this.dom.classList.contains('with-replace'), true))
    this.find = el('input', { class: 'gd-find-input', placeholder: 'Find', 'aria-label': 'Find', 'main-field': 'true', spellcheck: 'false' })
    this.find.value = this.query.search
    this.count = el('span', { class: 'gd-find-count', 'aria-live': 'polite' })
    this.field = el('div', { class: 'gd-find-field' })
    this.field.append(this.find, this.count)
    this.toggles = {
      caseSensitive: toggle('caseSensitive', 'Match case', 'Aa'),
      regexp: toggle('regexp', 'Use regular expression', '.*'),
      wholeWord: toggle('wholeWord', 'Match whole word', 'ab')
    }
    this.toggles.wholeWord.classList.add('gd-find-word')
    const findRow = el('div', { class: 'gd-find-row' })
    findRow.append(
      this.fold, this.field, this.toggles.caseSensitive, this.toggles.regexp, this.toggles.wholeWord,
      btn('', 'Previous match (Shift+Enter)', ICON.up, () => this.keep(findPrevious)),
      btn('', 'Next match (Enter)', ICON.down, () => this.keep(findNext)),
      btn('', 'Close (Esc)', ICON.close, () => closeSearchPanel(this.view))
    )

    this.repl = el('input', { class: 'gd-find-input', placeholder: 'Replace', 'aria-label': 'Replace', spellcheck: 'false' })
    this.repl.value = this.query.replace
    const replField = el('div', { class: 'gd-find-field' })
    replField.append(this.repl)
    this.replRow = el('div', { class: 'gd-find-row gd-find-replace' })
    this.replRow.append(
      replField,
      btn('', 'Replace (Enter)', ICON.replace, () => this.keep(replaceNext)),
      btn('', 'Replace all (Ctrl+Alt+Enter)', ICON.replaceAll, () => this.keep(replaceAll))
    )

    this.dom = el('div', { class: 'gd-find', role: 'search' })
    this.dom.append(findRow, this.replRow)
    this.dom.addEventListener('keydown', e => this.keydown(e))
    this.find.addEventListener('input', () => this.commit({ search: this.find.value }))
    this.repl.addEventListener('input', () => this.commit({ replace: this.repl.value }))
    this.render()
  }

  mount() {
    // Ctrl+H opens straight into replace; Ctrl+F leaves it as it was last time.
    if (wantReplace) this.showReplace(true, false)
    wantReplace = false
    this.find.select()
  }

  private showReplace(on: boolean, focus: boolean) {
    this.dom.classList.toggle('with-replace', on)
    this.fold.title = on ? 'Hide replace' : 'Show replace (Ctrl+H)'
    this.fold.setAttribute('aria-expanded', String(on))
    if (focus) (on ? this.repl : this.find).focus()
  }

  private commit(change: Partial<{ search: string; replace: string; caseSensitive: boolean; regexp: boolean; wholeWord: boolean }>) {
    const q = this.query
    const next = new SearchQuery({
      search: q.search, replace: q.replace, caseSensitive: q.caseSensitive, regexp: q.regexp, wholeWord: q.wholeWord, literal: q.literal,
      ...change
    })
    if (next.eq(q)) return
    this.view.dispatch({ effects: setSearchQuery.of(next) })
    // Typing moves to the first match from the cursor, like every other editor, so you see it land.
    if ('search' in change || 'caseSensitive' in change || 'regexp' in change || 'wholeWord' in change) {
      if (next.valid) {
        const { from } = this.view.state.selection.main
        this.view.dispatch({ selection: { anchor: from } })
        this.keep(findNext)
      }
    }
  }

  /** Runs a CodeMirror search command without it selecting all of the find field, which made each typed letter replace the last. */
  private keep(cmd: (view: EditorView) => boolean) {
    const input = document.activeElement === this.repl ? this.repl : document.activeElement === this.find ? this.find : null
    const a = input?.selectionStart
    const b = input?.selectionEnd
    cmd(this.view)
    if (input && a != null && b != null) {
      input.focus()
      input.setSelectionRange(a, b)
    }
  }

  private keydown(e: KeyboardEvent) {
    const inFind = e.target === this.find
    const inRepl = e.target === this.repl
    if (e.key === 'Escape') {
      e.preventDefault()
      closeSearchPanel(this.view)
    } else if (e.key === 'Enter' && inFind) {
      e.preventDefault()
      this.keep(e.shiftKey ? findPrevious : findNext)
    } else if (e.key === 'Enter' && inRepl) {
      e.preventDefault()
      this.keep((e.ctrlKey || e.metaKey) && e.altKey ? replaceAll : replaceNext)
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'h') {
      e.preventDefault()
      this.showReplace(true, true)
    } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      this.find.select()
    } else if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const k = e.key.toLowerCase()
      const key = k === 'c' ? 'caseSensitive' : k === 'r' ? 'regexp' : k === 'w' ? 'wholeWord' : null
      if (key) {
        e.preventDefault()
        this.commit({ [key]: !this.query[key] })
      }
    }
  }

  update(u: ViewUpdate) {
    const q = getSearchQuery(u.state)
    const changed = !q.eq(this.query)
    this.query = q
    if (changed) {
      if (this.find.value !== q.search) this.find.value = q.search
      if (this.repl.value !== q.replace) this.repl.value = q.replace
    }
    if (changed || u.docChanged || u.selectionSet) this.render()
  }

  private render() {
    const q = this.query
    for (const k of ['caseSensitive', 'regexp', 'wholeWord'] as const) {
      this.toggles[k].classList.toggle('on', q[k])
      this.toggles[k].setAttribute('aria-pressed', String(q[k]))
    }
    const c = countMatches(this.view.state, q)
    const label = countLabel(q, c)
    this.count.textContent = label
    const miss = !!q.search && (!q.valid || !c.total)
    this.field.classList.toggle('miss', miss)
    this.find.setAttribute('aria-invalid', String(miss))
  }
}

/** Set by Ctrl+H just before the panel opens, so it opens with the replace row showing. */
let wantReplace = false

// ---------- the marks on the scrollbar ----------

const scrollMarks = ViewPlugin.fromClass(class {
  rail: HTMLElement
  private key = ''

  constructor(private view: EditorView) {
    this.rail = el('div', { class: 'gd-find-rail', 'aria-hidden': 'true' })
    view.dom.appendChild(this.rail)
    this.schedule()
  }

  update(u: ViewUpdate) {
    if (u.docChanged || u.geometryChanged || u.selectionSet || u.heightChanged || !getSearchQuery(u.state).eq(getSearchQuery(u.startState)) ||
        u.transactions.some(t => t.effects.length)) this.schedule()
  }

  private schedule() {
    this.view.requestMeasure({
      key: this,
      read: view => {
        const open = !!view.dom.querySelector('.gd-find')
        const q = getSearchQuery(view.state)
        if (!open || !q.search || !q.valid) return null
        const starts = matchStarts(view.state, q)
        const height = Math.max(1, view.contentHeight)
        const sel = view.state.selection.main.from
        // Each mark lands where its line sits in the whole document, scaled to the rail.
        return {
          marks: starts.map(p => ({ at: view.lineBlockAt(p).top / height, cur: p === sel })),
          top: view.scrollDOM.offsetTop,
          railHeight: view.scrollDOM.clientHeight
        }
      },
      write: m => {
        if (!m) {
          if (this.key) this.rail.replaceChildren()
          this.key = ''
          this.rail.style.display = 'none'
          return
        }
        const rail = m.railHeight
        // Marks closer than a pixel apart merge, so ten thousand matches stay ten thousand-cheap.
        const rows = new Map<number, boolean>()
        for (const k of m.marks) {
          const y = Math.min(rail - 3, Math.max(0, Math.round(k.at * rail)))
          rows.set(y, rows.get(y) || k.cur)
        }
        const key = `${m.top}:${rail}:${[...rows].map(([y, c]) => (c ? `${y}*` : y)).join(',')}`
        this.rail.style.display = ''
        this.rail.style.top = `${m.top}px`
        this.rail.style.height = `${rail}px`
        if (key === this.key) return
        this.key = key
        const frag = document.createDocumentFragment()
        for (const [y, cur] of rows) {
          const t = el('div', { class: cur ? 'gd-find-tick cur' : 'gd-find-tick' })
          t.style.top = `${y}px`
          frag.appendChild(t)
        }
        this.rail.replaceChildren(frag)
      }
    })
  }

  destroy() {
    this.rail.remove()
  }
})

const theme = EditorView.theme({
  // The box floats over the text instead of pushing it down.
  '.cm-panels-top:has(.gd-find)': {
    position: 'absolute', top: '8px', right: '22px', left: 'auto', border: 'none', background: 'transparent', zIndex: '5'
  },
  '.gd-find': {
    display: 'flex', flexDirection: 'column', gap: '4px', padding: '6px', width: '380px', maxWidth: 'calc(100vw - 80px)',
    background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: '10px',
    boxShadow: 'var(--shadow)', fontFamily: 'var(--ui-font, system-ui, sans-serif)', fontSize: '13px'
  },
  '.gd-find-row': { display: 'flex', alignItems: 'center', gap: '2px' },
  '.gd-find-replace': { display: 'none', paddingLeft: '28px' },
  '.gd-find.with-replace .gd-find-replace': { display: 'flex' },
  '.gd-find-field': {
    flex: '1', minWidth: '0', display: 'flex', alignItems: 'center', gap: '6px', height: '28px', padding: '0 8px', marginRight: '4px',
    background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: '6px'
  },
  '.gd-find-field:focus-within': { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' },
  '.gd-find-field.miss': { borderColor: 'var(--danger)', boxShadow: '0 0 0 1px var(--danger)' },
  '.gd-find-input': {
    flex: '1', minWidth: '0', border: 'none', outline: 'none', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: '14px', padding: '0'
  },
  '.gd-find-count': { flex: 'none', fontSize: '12px', color: 'var(--muted)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
  '.gd-find-field.miss .gd-find-count': { color: 'var(--danger)', fontWeight: '600' },
  '.gd-find-btn': {
    flex: 'none', width: '26px', height: '26px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: '0',
    border: 'none', borderRadius: '6px', background: 'transparent', color: 'var(--muted)', cursor: 'pointer',
    fontFamily: 'var(--mono, monospace)', fontSize: '12px', fontWeight: '600'
  },
  '.gd-find-btn:hover': { background: 'var(--hover)', color: 'var(--text)' },
  '.gd-find-toggle.on': { background: 'var(--accent-soft)', color: 'var(--accent)' },
  '.gd-find-word': { textDecoration: 'underline', textUnderlineOffset: '3px' },
  '.gd-find-fold svg': { transition: 'transform .12s' },
  '.gd-find.with-replace .gd-find-fold svg': { transform: 'rotate(90deg)' },
  // Every match, and the one you're on standing out.
  '.cm-searchMatch': { backgroundColor: 'rgba(250, 199, 117, .45)', outline: 'none', borderRadius: '2px' },
  '.cm-searchMatch.cm-searchMatch-selected, .cm-searchMatch-selected': {
    backgroundColor: '#f59e0b', color: '#1f1300', outline: '1px solid #b45309', borderRadius: '2px'
  },
  '.cm-searchMatch-selected *': { color: '#1f1300 !important' },
  '.gd-find-rail': { position: 'absolute', right: '0', width: '12px', pointerEvents: 'none', zIndex: '4' },
  '.gd-find-tick': { position: 'absolute', left: '2px', right: '2px', height: '3px', borderRadius: '1px', background: 'rgba(245, 158, 11, .75)' },
  '.gd-find-tick.cur': { background: 'var(--text)', height: '3px', left: '0', right: '0' }
})

const darkMatches = EditorView.theme({
  '.cm-searchMatch': { backgroundColor: 'rgba(245, 158, 11, .3)' }
}, { dark: true })

/** Find and replace for a CodeMirror editor, with Ctrl+F and Ctrl+H bound. */
export function findWidget(): Extension {
  return [
    search({
      top: true,
      createPanel: view => new FindPanel(view)
    }),
    Prec.high(keymap.of([
      { key: 'Mod-f', run: openFind, scope: 'editor search-panel', preventDefault: true },
      { key: 'Mod-h', run: openReplace, scope: 'editor search-panel', preventDefault: true }
    ])),
    scrollMarks,
    theme,
    darkMatches
  ]
}

/** Opens the box with the replace row showing (Ctrl+H). */
export function openReplace(view: EditorView): boolean {
  wantReplace = true
  const box = view.dom.querySelector('.gd-find')
  if (box) {
    wantReplace = false
    box.classList.add('with-replace')
    ;(box.querySelector('.gd-find-replace input') as HTMLInputElement | null)?.focus()
    return true
  }
  return openFind(view)
}

/** Opens the box (Ctrl+F), or puts the cursor back in it when it is already open. */
export function openFind(view: EditorView): boolean {
  const input = view.dom.querySelector('.gd-find .gd-find-input') as HTMLInputElement | null
  if (input) {
    const word = selectedWord(view.state)
    if (word) view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ ...queryConfig(getSearchQuery(view.state)), search: word })) })
    input.select()
    wantReplace = false
    return true
  }
  return openPanel(view)
}

function queryConfig(q: SearchQuery) {
  return { search: q.search, replace: q.replace, caseSensitive: q.caseSensitive, regexp: q.regexp, wholeWord: q.wholeWord, literal: q.literal }
}

function selectedWord(state: EditorState): string {
  const { from, to } = state.selection.main
  if (from === to || to - from > 200) return ''
  const s = state.sliceDoc(from, to)
  return s.includes('\n') ? '' : s
}
