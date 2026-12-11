/**
 * Split view: text picked on one side shows on the other. Both sides are folded to plain words (Markdown syntax,
 * block markers and spacing set aside, as quote.ts does for comments), the picked words are found in the other
 * side's fold nearest the same block, and mapped back to that side's own offsets.
 */
import { type Fold, foldText } from '../quote'

/** Markdown with the parts the page never shows as words (block markers, table rules and pipes) blanked to spaces,
 * so every offset still points at the same character of the source. */
function blank(src: string): string {
  return src
    .replace(/^[ \t]*(?:```|~~~).*$/gm, m => ' '.repeat(m.length))
    .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, m => ' '.repeat(m.length))
    .replace(/^([ \t]*)((?:(?:#{1,6}|>|[-+*]|\d+[.)])[ \t]+)+(?:\[[ xX]\][ \t]+)?)/gm, (_m, a: string, b: string) => a + ' '.repeat(b.length))
    .replace(/\|/g, ' ')
}

const lowerBound = (a: number[], x: number) => {
  let lo = 0
  let hi = a.length
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (a[m] < x) lo = m + 1
    else hi = m
  }
  return lo
}

/** The folded words of text[from, to), as [start, end) in the fold. */
function foldSpan(f: Fold, from: number, to: number): [number, number] | null {
  let a = lowerBound(f.map, from)
  let b = lowerBound(f.map, to)
  while (a < b && f.s[a] === ' ') a++
  while (b > a && f.s[b - 1] === ' ') b--
  return b > a ? [a, b] : null
}

/** The occurrence of q in s closest to hint. */
function nearest(s: string, q: string, hint: number): number {
  let best = -1
  let dist = Infinity
  for (let at = s.indexOf(q); at >= 0; at = s.indexOf(q, at + 1)) {
    const d = Math.abs(at - hint)
    if (d < dist) {
      best = at
      dist = d
    } else if (at > hint) break
  }
  return best
}

/** Finds the words in the other side's fold; [from, to) in that side's own offsets. */
function locate(words: string, other: Fold, hint: number): [number, number] | null {
  let at = nearest(other.s, words, hint)
  let len = words.length
  // A selection that runs into something the other side shows differently (a table, an image): match as many of
  // its leading words as the other side has.
  for (let cut = words.lastIndexOf(' '), tries = 0; at < 0 && cut > 1 && tries < 60; cut = words.lastIndexOf(' ', cut - 1), tries++) {
    len = cut
    at = nearest(other.s, words.slice(0, cut), hint)
  }
  if (at < 0) return null
  return [other.map[at], other.map[at + len - 1] + 1]
}

// ---------- the rendered side ----------

const textBefore = (body: HTMLElement, node: Node, offset: number) => {
  const r = document.createRange()
  r.setStart(body, 0)
  r.setEnd(node, offset)
  return r.toString().length
}

function rangeAt(body: HTMLElement, from: number, to: number): Range | null {
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const r = document.createRange()
  let at = 0
  let started = false
  while (walk.nextNode()) {
    const n = walk.currentNode as Text
    const len = n.data.length
    if (!started && from < at + len) {
      r.setStart(n, from - at)
      started = true
    }
    if (started && to <= at + len) {
      r.setEnd(n, to - at)
      return r
    }
    at += len
  }
  return null
}

/** The source line (0-based) of the rendered block holding this node. */
const lineOf = (node: Node) => {
  const el = (node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as Element))?.closest<HTMLElement>('.md-block')
  return el ? Number(el.dataset.line) || 0 : 0
}

/** Where, in the source, the line starts. */
const lineStart = (src: string, line: number) => {
  let at = 0
  for (let i = 0; i < line && at >= 0; i++) at = src.indexOf('\n', at) + 1 || -1
  return at < 0 ? src.length : at
}

/** Source text [from, to) → the same words on the page, as a Range, with the words themselves. */
export function sourceToPage(src: string, from: number, to: number, body: HTMLElement): { range: Range; text: string } | null {
  const sf = foldText(blank(src))
  const span = foldSpan(sf, from, to)
  if (!span) return null
  const words = sf.s.slice(span[0], span[1])
  const pageText = body.textContent || ''
  const pf = foldText(pageText)
  // Start looking at the block rendered from the selection's first line.
  const line = src.slice(0, from).split('\n').length - 1
  let block: HTMLElement | null = null
  for (const b of body.querySelectorAll<HTMLElement>('.md-block')) {
    if (Number(b.dataset.line) <= line) block = b
    else break
  }
  const hint = block ? lowerBound(pf.map, textBefore(body, block, 0)) : 0
  const hit = locate(words, pf, hint)
  const range = hit && rangeAt(body, hit[0], hit[1])
  return range ? { range, text: range.toString() } : null
}

/** A selection on the page → [from, to) of the same words in the source. */
export function pageToSource(src: string, range: Range, body: HTMLElement): [number, number] | null {
  const pageText = body.textContent || ''
  const pf = foldText(pageText)
  const span = foldSpan(pf, textBefore(body, range.startContainer, range.startOffset), textBefore(body, range.endContainer, range.endOffset))
  if (!span) return null
  const sf = foldText(blank(src))
  const hint = lowerBound(sf.map, lineStart(src, lineOf(range.startContainer)))
  return locate(pf.s.slice(span[0], span[1]), sf, hint)
}

/** Shows a range on the page as picked text, scrolling it into view when it is off screen. */
export function showOnPage(range: Range | null) {
  if (!range) return void CSS.highlights.delete('md-mirror')
  CSS.highlights.set('md-mirror', new Highlight(range))
  const el = range.startContainer.parentElement
  const scroller = el?.closest('.md-reader-scroll')
  if (!el || !scroller) return
  const r = range.getBoundingClientRect()
  const box = scroller.getBoundingClientRect()
  if (r.top < box.top || r.bottom > box.bottom) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
}
