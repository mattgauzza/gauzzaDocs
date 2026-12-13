import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import {
  type BreakPlan, type BreakState, DEFAULT_COLOR, DEFAULT_PAGE, type PagePatch, type PageSetup, isDefaultPage, mergeSetup, pageOp, pageReport,
  patchDocument, sameSetup, splitPageSetup, tidyBreaks, withPageSetup
} from '../../../shared/pageSetup'
import type { AgentOp } from '../../../shared/types'
import { docSetup } from './pagination'

/**
 * Page setup on the open document (File > Page setup, Format > Page orientation, and the `pageSetup` op).
 *
 * The whole document's setup is on the document node; a page break with a setup starts a section (see
 * shared/pageSetup.ts). Giving one page its own setup puts such a break where that page starts (with the new setup) and
 * where the next one starts (with the setup that was in force), unless a break is already there to carry it. Every
 * change is one transaction, so one undo takes it back.
 */

interface BreakAt extends BreakState { pos: number; size: number }

/** The top-level page breaks, in order. */
function breaksOf(doc: PMNode): BreakAt[] {
  const out: BreakAt[] = []
  doc.forEach((node, pos) => {
    if (node.type.name === 'pageBreak') out.push({ pos, size: node.nodeSize, setup: (node.attrs.setup as PageSetup | null) ?? null, auto: !!node.attrs.auto })
  })
  return out
}

/** The setup in force for the block that starts at `pos`. */
export function setupAt(doc: PMNode, pos: number): PageSetup {
  let now = docSetup(doc)
  for (const b of breaksOf(doc)) if (b.pos < pos && b.setup) now = b.setup
  return now
}

export const docColor = (doc: PMNode): string | null => (doc.attrs.pageColor as string | null) ?? null

/** The document's HTML as it is saved: the editor's, with the page setup marker. */
export const docHtml = (editor: Editor) => withPageSetup(editor.getHTML(), editor.state.doc.attrs.page as PageSetup | null, docColor(editor.state.doc))

/** Sets the document from saved HTML in one step; a setup marker in it replaces the document's, none keeps it. */
export function setDocHtml(editor: Editor, html: string) {
  const page = splitPageSetup(html)
  const has = page.html !== html
  editor.chain().setContent(page.html || '<p></p>', { emitUpdate: true }).command(({ tr }) => {
    if (has) setDocAttrs(tr, page.setup, page.color)
    return true
  }).run()
}

function setDocAttrs(tr: Transaction, setup: PageSetup | null, color: string | null) {
  const page = isDefaultPage(setup) ? null : setup
  const was = tr.doc.attrs.page as PageSetup | null
  if (!!page !== !!was || (page && was && !sameSetup(page, was))) tr.setDocAttribute('page', page)
  const c = color && color !== DEFAULT_COLOR ? color : null
  if (c !== docColor(tr.doc)) tr.setDocAttribute('pageColor', c)
}

/** The setup a file was opened with, set without an undo step or a change to save. */
export function loadPageSetup(editor: Editor, setup: PageSetup | null, color: string | null) {
  const tr = editor.state.tr
  setDocAttrs(tr, setup, color)
  if (tr.steps.length) editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta('preventUpdate', true))
}

/** Carries a plan for the breaks out, last first so earlier positions hold. `added` are breaks to put in. */
function commit(tr: Transaction, breaks: BreakAt[], plan: BreakPlan[], added: { pos: number; setup: PageSetup }[] = []) {
  const steps = [
    ...breaks.map((b, i) => ({ pos: b.pos, at: 1, run: () => {
      const p = plan[i]
      if (p.remove && tr.doc.childCount > 1) return void tr.delete(b.pos, b.pos + b.size)
      const same = (!p.setup && !b.setup) || (p.setup && b.setup && sameSetup(p.setup, b.setup))
      if (!same) tr.setNodeMarkup(b.pos, undefined, { setup: p.setup, auto: p.setup ? b.auto : false })
    } })),
    ...added.map(a => ({ pos: a.pos, at: 0, run: () => void tr.insert(a.pos, tr.doc.type.schema.nodes.pageBreak.create({ setup: a.setup, auto: true })) }))
  ]
  // a break put in at a position sits before whatever is there, so it goes in after the node at that position is handled
  steps.sort((x, y) => y.pos - x.pos || y.at - x.at)
  for (const s of steps) s.run()
}

export interface PageChange { patch: PagePatch; color?: string | null; page?: number }

/**
 * Changes the page setup of the whole document, or of one page (`page`, with `starts`: where each page begins, from
 * pagination). Returns false when nothing changed. Throws for a setup that can't be (margins with no room for text).
 */
export function applyPageSetup(editor: Editor, change: PageChange, starts: number[] | null): boolean {
  const { state } = editor
  const doc = state.doc
  const tr = state.tr
  const breaks = breaksOf(doc)
  const color = change.color === undefined ? docColor(doc) : change.color
  if (change.page === undefined) {
    const plan = patchDocument(docSetup(doc), breaks, change.patch)
    commit(tr, breaks, plan.breaks)
    setDocAttrs(tr, plan.doc, color)
  } else {
    if (!starts) throw new Error('This document is shown without pages (View > Pageless), so it has no page to set up. Turn pages on, or set up the whole document.')
    if (change.page > starts.length) throw new Error(starts.length === 1 ? 'The document has only 1 page.' : `The document has only ${starts.length} pages.`)
    const from = starts[change.page - 1]
    const to: number | undefined = starts[change.page]
    const next = mergeSetup(setupAt(doc, from), change.patch)
    const states: (BreakState & { pos: number; old?: number; add?: boolean })[] = breaks.map((b, i) => ({ pos: b.pos, setup: b.setup, auto: b.auto, old: i }))
    let docNow = docSetup(doc)
    // `setup` at `pos`: on the break that ends just there when there is one, else on a new break
    const put = (pos: number, setup: PageSetup, keep: boolean) => {
      const before = doc.resolve(pos).nodeBefore
      const at = before?.type.name === 'pageBreak' ? states.find(s => s.pos === pos - before.nodeSize) : undefined
      if (at) {
        if (!keep || !at.setup) at.setup = setup
      } else states.push({ pos, setup, auto: true, add: true })
    }
    // after this page, what was in force goes on (a break already carrying a setup there says so itself)
    if (to !== undefined) put(to, setupAt(doc, to), true)
    if (from === 0) docNow = next
    else put(from, next, false)
    states.sort((a, b) => a.pos - b.pos || (a.add ? 0 : 1) - (b.add ? 0 : 1))
    const plan = tidyBreaks(docNow, states)
    const kept: BreakPlan[] = []
    const added: { pos: number; setup: PageSetup }[] = []
    states.forEach((s, i) => {
      if (s.add) plan[i].setup && added.push({ pos: s.pos, setup: plan[i].setup! })
      else kept[s.old!] = plan[i]
    })
    commit(tr, breaks, kept, added)
    setDocAttrs(tr, docNow, color)
  }
  if (!tr.steps.length) return false
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

/** What the document's page setup is now: its own, and each section's with the block it starts at. */
export function pageSetupReport(doc: PMNode) {
  const sections: { block: number; setup: PageSetup }[] = []
  let n = 0
  doc.forEach(node => {
    n++
    if (node.type.name === 'pageBreak' && node.attrs.setup) sections.push({ block: n + 1, setup: node.attrs.setup as PageSetup })
  })
  return pageReport(docSetup(doc), docColor(doc), sections)
}

/** The `pageSetup` agent op on the open document (src/shared/ops.md, "doc"). */
export function runPageSetupOp(editor: Editor, op: AgentOp, starts: number[] | null): unknown {
  const ask = pageOp(op)
  if (!ask.changes) return { ...pageSetupReport(editor.state.doc), ...(starts ? { pages: starts.length } : {}) }
  applyPageSetup(editor, { patch: ask.patch, color: ask.color, page: ask.page }, starts)
  return { ok: true, ...pageSetupReport(editor.state.doc) }
}

export { DEFAULT_PAGE }
