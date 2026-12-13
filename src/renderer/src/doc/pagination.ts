import { Extension } from '@tiptap/core'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { DEFAULT_PAGE, type PageBox, type PageSetup, pageBox } from '../../../shared/pageSetup'

/**
 * Google Docs style pages while you type. The document stays one ProseMirror document (selection, undo and agent
 * ops are untouched); after each change one animation frame measures where the top-level blocks fall and puts a
 * widget before each block that would cross the bottom of a page. The widget fills the rest of that page, draws the
 * gap between sheets, and the next page's top margin, so the block starts at the top of the next page.
 *
 * Geometry (CSS px at 100%) comes from the page setup (shared/pageSetup.ts): the document's own, and a section's after
 * a page break that carries one. By default Letter 816 x 1056 with 1in (96px) margins -> 864px of text per page. Pages
 * are 24px apart. The sheets themselves are drawn behind the text by the editor (DocEditor) from what this reports, so
 * a landscape page can sit between portrait ones: the text column is as wide as the document's own page allows, and
 * the blocks of a section with another width or margins are shifted and narrowed to fit their sheet.
 */
/** The default page (Letter, 1in margins), for callers that only need a rough page height. */
export const PAGE_H = 1056
export const MARGIN = 96
export const GAP = 24
export const CONTENT_H = PAGE_H - 2 * MARGIN
// Layout rounds sizes to 1/64 of a device pixel; at 125% display scaling or a zoomed page that is not 1/64 CSS px.
let unit = 64
const snap = (px: number) => Math.round(px * unit) / unit

export interface PageBreakAt {
  pos: number // document position the widget sits at (start of the block that begins the new page)
  fill: number // empty space left at the bottom of the previous page, above its margin
  prev: PageBox // the page that ends here
  next: PageBox // the page that starts here
}
/** One sheet of paper as drawn: a page, made taller when a block too tall for a page runs on past its end. */
export interface Sheet { width: number; height: number }
/** Where the text column sits: the widest sheet's width, and the padding that puts the document's own margins in it. */
export interface Frame { width: number; top: number; right: number; bottom: number; left: number }
export interface PageInfo {
  pages: number
  breaks: number[] // positions where pages 2.. start
  sheets: Sheet[]
  frame: Frame
}

interface PState {
  deco: DecorationSet
  breaks: PageBreakAt[]
  sheets: Sheet[]
  pageless: boolean
}

export const paginationKey = new PluginKey<PState>('pagination')

/** The document's own page setup (its `page` attribute), or the default. */
export const docSetup = (doc: PMNode): PageSetup => (doc.attrs.page as PageSetup | null) ?? DEFAULT_PAGE

interface Layout { boxes: PageBox[]; frame: Frame; base: PageBox; text: number }
const layouts = new WeakMap<PMNode, Layout>()
const boxes = new Map<string, PageBox>()
const boxOf = (s: PageSetup) => {
  const key = JSON.stringify(s)
  let b = boxes.get(key)
  if (!b) boxes.set(key, (b = pageBox(s)))
  return b
}

/** Each top-level block's page (its section's), and the frame the text column sits in. */
function layoutOf(doc: PMNode): Layout {
  let l = layouts.get(doc)
  if (l) return l
  const base = boxOf(docSetup(doc))
  let now = base
  let width = base.width
  const list: PageBox[] = []
  doc.forEach(node => {
    list.push(now) // a break belongs to the page it ends
    if (node.type.name === 'pageBreak' && node.attrs.setup) {
      now = boxOf(node.attrs.setup as PageSetup)
      width = Math.max(width, now.width)
    }
  })
  const side = (width - base.width) / 2
  l = { boxes: list, base, text: base.textW, frame: { width, top: (list[0] ?? base).top, bottom: (list[list.length - 1] ?? base).bottom, left: side + base.left, right: side + base.right } }
  layouts.set(doc, l)
  return l
}

/** The frame for a document shown as pages. */
export const frameOf = (doc: PMNode): Frame => layoutOf(doc).frame

const gapHeight = (b: PageBreakAt) => b.fill + b.prev.bottom + GAP + b.next.top

function widget(b: PageBreakAt) {
  const el = document.createElement('div')
  el.className = 'gd-page-gap'
  el.contentEditable = 'false'
  el.style.height = `${gapHeight(b)}px`
  // how empty the page that ends here is, for the layout notes (look/Look.tsx)
  el.dataset.empty = String(b.fill / Math.max(1, b.prev.textH))
  el.dataset.nextText = String(b.next.textH)
  return el
}

function decorate(doc: PMNode, breaks: PageBreakAt[], pageless: boolean) {
  if (pageless) return DecorationSet.empty
  const { boxes: list, frame, text } = layoutOf(doc)
  const decos: Decoration[] = breaks.map((b, i) =>
    // The key ties the DOM to (page, fill) so ProseMirror reuses widgets that did not change.
    Decoration.widget(b.pos, () => widget(b), { side: -1, ignoreSelection: true, key: `pg${i}-${Math.round(b.fill)}-${b.prev.bottom}-${b.next.top}-${b.prev.textH}` })
  )
  // Blocks on a sheet that isn't the document's own: moved to that sheet's text column and made as wide as it.
  let i = 0
  doc.forEach((node, pos) => {
    const box = list[i++]
    const left = (frame.width - box.width) / 2 + box.left - frame.left
    const shrink = text - box.textW
    if (left || shrink) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'gd-sec', style: `--gd-left: ${left}px; --gd-shrink: ${shrink}px` }))
  })
  return DecorationSet.create(doc, decos)
}

const sameBreaks = (a: PageBreakAt[], b: PageBreakAt[]) =>
  a.length === b.length && a.every((x, i) => x.pos === b[i].pos && Math.abs(x.fill - b[i].fill) < 0.5 && x.prev === b[i].prev && x.next === b[i].next)
const sameSheets = (a: Sheet[], b: Sheet[]) => a.length === b.length && a.every((x, i) => x.width === b[i].width && Math.abs(x.height - b[i].height) < 0.5)

interface Block { pos: number; top: number; bottom: number; manualBreak: boolean; kind: 'heading' | 'figure' | 'break' | 'text'; box: PageBox }
/** Blocks that shouldn't start a page cut off from the words that introduce them. */
const TOGETHER = new Set(['table', 'image', 'figure', 'codeBlock'])

/**
 * Block i doesn't fit on the page. Returns the block the new page should start with instead, the way Word and
 * Google Docs keep things together: a heading never ends a page (it moves with what follows it), and a table, picture
 * or code block takes its short lead-in along (the paragraph or two back to its heading, if that's under a third of a
 * page). Never moves the page's first block, so a page is never left empty.
 */
function keepTogether(blocks: Block[], i: number, pageStart: number, textH: number) {
  let j = i
  while (j > 0 && blocks[j - 1].kind === 'heading') j--
  if (j === i && blocks[i].kind === 'figure') {
    let k = i
    while (k > 0 && i - k < 2 && blocks[k - 1].kind === 'text') k--
    if (k > 0 && blocks[k - 1].kind === 'heading') {
      k--
      while (k > 0 && blocks[k - 1].kind === 'heading') k--
      if (blocks[i].top - blocks[k].top <= textH / 3) j = k
    }
  }
  return blocks[j].top <= pageStart + 0.5 ? i : j
}

/** Measures the laid-out document and works out where pages must break, and the sheets that makes. */
function measure(view: EditorView, current: PState): { breaks: PageBreakAt[]; sheets: Sheet[] } | null {
  const root = view.dom as HTMLElement
  if (!root.offsetParent || root.offsetHeight === 0) return null // hidden tab: measure again when shown
  const layout = layoutOf(view.state.doc)
  // Widgets already in the flow push blocks down; subtract them to get each block's position in plain text flow.
  const widgetBefore: { pos: number; height: number }[] = current.breaks.map(b => ({ pos: b.pos, height: gapHeight(b) }))
  const blocks: Block[] = []
  const rootTop = root.getBoundingClientRect().top
  const scale = root.getBoundingClientRect().height / (root.offsetHeight || 1) || 1 // CSS zoom on the page
  unit = 64 * (window.devicePixelRatio || 1) * scale
  let n = 0
  view.state.doc.forEach((node, offset) => {
    const box = layout.boxes[n++]
    const dom = view.nodeDOM(offset) as HTMLElement | null
    if (!dom || dom.nodeType !== 1) return
    const r = dom.getBoundingClientRect()
    let shift = 0
    for (const w of widgetBefore) if (w.pos <= offset) shift += w.height
    const style = getComputedStyle(dom)
    const mt = parseFloat(style.marginTop) || 0
    const mb = parseFloat(style.marginBottom) || 0
    const top = (r.top - rootTop) / scale - shift
    const name = node.type.name
    const kind: Block['kind'] =
      name === 'pageBreak' ? 'break' : name === 'heading' ? 'heading' : TOGETHER.has(name) ? 'figure' : 'text'
    blocks.push({ pos: offset, top: top - mt, bottom: top + r.height / scale + mb, manualBreak: name === 'pageBreak', kind, box })
  })

  const breaks: PageBreakAt[] = []
  let page = blocks[0]?.box ?? layout.base
  const sheets: Sheet[] = [{ width: page.width, height: page.height }]
  let pageStart = 0 // in text-flow px
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    const prev = blocks[i - 1]
    const H = page.textH
    // A block taller than a page can't fit on any page, so moving it only leaves a gap: it starts where it is,
    // unless the page is nearly full.
    const tooTall = b.bottom - b.top > H && pageStart + H - b.top >= H * 0.2
    if (prev?.manualBreak || (b.bottom - pageStart > H + 0.5 && b.top > pageStart + 0.5 && !tooTall)) {
      const s = blocks[prev?.manualBreak ? i : keepTogether(blocks, i, pageStart, H)]
      // Layout snaps heights to 1/64 px; round the fill the same way and carry the remainder into the next page,
      // so page edges stay on the 1080px grid however long the document gets.
      const exact = Math.max(0, pageStart + H - s.top)
      const fill = snap(exact)
      breaks.push({ pos: s.pos, fill, prev: page, next: s.box })
      pageStart = s.top - (fill - exact)
      page = s.box
      sheets.push({ width: page.width, height: page.height })
    }
    // A block taller than a page (a long table) cannot be split here: it runs over, its sheet grows by a page of text
    // each time, and the next page starts after it.
    while (b.bottom - pageStart > page.textH + 0.5 && b.top <= pageStart + 0.5 && b.bottom - b.top > page.textH) {
      pageStart += page.textH
      sheets[sheets.length - 1].height += page.textH
      if (pageStart >= b.bottom) break
    }
  }
  return { breaks, sheets }
}

export interface PaginationOptions {
  onPages: (info: PageInfo) => void
}

export const Pagination = Extension.create<PaginationOptions>({
  name: 'pagination',
  addOptions() {
    return { onPages: () => {} }
  },
  addProseMirrorPlugins() {
    const onPages = this.options.onPages
    let frame = 0
    let lastInfo = ''
    const report = (st: PState, doc: PMNode) => {
      const info: PageInfo = st.pageless
        ? { pages: 1, breaks: [], sheets: [], frame: frameOf(doc) }
        : { pages: st.breaks.length + 1, breaks: st.breaks.map(b => b.pos), sheets: st.sheets, frame: frameOf(doc) }
      const key = JSON.stringify(info)
      if (key !== lastInfo) {
        lastInfo = key
        onPages(info)
      }
    }
    return [
      new Plugin<PState>({
        key: paginationKey,
        state: {
          init: (_config, state) => {
            const b = boxOf(docSetup(state.doc))
            return { deco: decorate(state.doc, [], false), breaks: [], sheets: [{ width: b.width, height: b.height }], pageless: false }
          },
          apply(tr: Transaction, value: PState): PState {
            const meta = tr.getMeta(paginationKey) as { breaks?: PageBreakAt[]; sheets?: Sheet[]; pageless?: boolean } | undefined
            if (meta?.pageless !== undefined) return { ...value, deco: decorate(tr.doc, [], meta.pageless), breaks: [], pageless: meta.pageless }
            if (meta?.breaks) return { ...value, breaks: meta.breaks, sheets: meta.sheets ?? value.sheets, deco: decorate(tr.doc, meta.breaks, value.pageless) }
            if (!tr.docChanged) return value
            // Keep widgets where they were (mapped) until the next measurement replaces them; the sections' own
            // widths follow the document at once, since the measurement needs them in place.
            const breaks = value.breaks.map(b => ({ ...b, pos: tr.mapping.map(b.pos, -1) }))
            return { ...value, breaks, deco: decorate(tr.doc, breaks, value.pageless) }
          }
        },
        props: {
          decorations: state => paginationKey.getState(state)?.deco,
          // the first page's text height, for the layout notes (look/Look.tsx)
          attributes: state => ({ 'data-page-text': String(layoutOf(state.doc).boxes[0]?.textH ?? layoutOf(state.doc).base.textH) })
        },
        view: view => {
          const schedule = () => {
            if (frame) return
            frame = requestAnimationFrame(() => {
              frame = 0
              if ((view as any).isDestroyed) return
              const st = paginationKey.getState(view.state)!
              if (st.pageless) return report(st, view.state.doc)
              const next = measure(view, st)
              if (next && (!sameBreaks(next.breaks, st.breaks) || !sameSheets(next.sheets, st.sheets))) view.dispatch(view.state.tr.setMeta(paginationKey, next).setMeta('addToHistory', false))
              else report(st, view.state.doc)
            })
          }
          // Re-measure when fonts or images finish loading, and when the tab becomes visible again.
          const onLoad = () => schedule()
          view.dom.addEventListener('load', onLoad, true)
          document.fonts?.ready.then(onLoad).catch(() => {})
          const ro = new ResizeObserver(onLoad)
          ro.observe(view.dom as HTMLElement)
          schedule()
          return {
            update: (v, prev) => {
              const st = paginationKey.getState(v.state)!
              const was = paginationKey.getState(prev)
              if (v.state.doc !== prev.doc || was !== st) schedule()
              if (was?.breaks !== st.breaks || was?.sheets !== st.sheets || v.state.doc.attrs !== prev.doc.attrs) report(st, v.state.doc)
            },
            destroy: () => {
              cancelAnimationFrame(frame)
              frame = 0
              view.dom.removeEventListener('load', onLoad, true)
              ro.disconnect()
            }
          }
        }
      })
    ]
  }
})

/** Page (1-based) that a document position falls on, given the break positions. */
export function pageAt(breaks: number[], pos: number) {
  let page = 1
  for (const b of breaks) if (pos >= b) page++
  return page
}

export const setPageless = (view: EditorView, pageless: boolean) =>
  view.dispatch(view.state.tr.setMeta(paginationKey, { pageless }).setMeta('addToHistory', false))

/** Where each page starts (document positions; page 1 starts at 0), or null when pages aren't shown. */
export function pageStarts(state: EditorState): number[] | null {
  const st = paginationKey.getState(state)
  return !st || st.pageless ? null : [0, ...st.breaks.map(b => b.pos)]
}
