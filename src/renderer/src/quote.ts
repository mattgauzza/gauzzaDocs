/**
 * Finding the words a comment quotes. The exact text wins; failing that, the match ignores what differs between a
 * file's source and the page: Markdown syntax (agents quote the source), curly or straight quotes, and spacing.
 */
export interface Fold { s: string; map: number[] } // map[i]: where folded character i is in the text

const TOKEN = /!?\[|\]\([^)\n]*\)|\]|[*_`~\\]+|\s+|[\s\S]/g

export function foldText(text: string): Fold {
  let s = ''
  const map: number[] = []
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0]
    if (/^(!?\[|\]|[*_`~\\])/.test(t)) continue
    s += /^\s/.test(t) ? ' ' : t === '‘' || t === '’' ? "'" : t === '“' || t === '”' ? '"' : t
    map.push(m.index!)
  }
  return { s, map }
}

/** [from, to] of the quote in the text, or null. */
export function findQuote(text: string, quote: string): [number, number] | null {
  const at = quote ? text.indexOf(quote) : -1
  return at >= 0 ? [at, at + quote.length] : findFolded(quote, foldText(text))
}

export function findFolded(quote: string, f: Fold): [number, number] | null {
  // A quoted line of Markdown source starts with its block's marker, which the page doesn't show as text.
  const q = foldText(quote.trim().replace(/^(?:(?:#{1,6}|>|[-+*]|\d+[.)])\s+)+(?:\[[ xX]\]\s+)?/, '')).s.trim()
  const i = q ? f.s.indexOf(q) : -1
  // Ends just after the last matched character, so skipped syntax after it stays outside.
  return i < 0 ? null : [f.map[i], f.map[i + q.length - 1] + 1]
}

/**
 * Where the exact quote starts in the text, or -1. When the words are there more than once, the one that follows
 * `before` best wins (the first, when nothing tells them apart).
 */
export function findExact(text: string, quote: string, before = ''): number {
  if (!quote) return -1
  let best = -1
  let score = -1
  for (let at = text.indexOf(quote), n = 0; at >= 0 && n < 5000; at = text.indexOf(quote, at + 1), n++) {
    let same = 0
    while (same < before.length && same < at && text[at - 1 - same] === before[before.length - 1 - same]) same++
    if (same > score) {
      best = at
      score = same
    }
    if (score === before.length) break
  }
  return best
}

/** What a comment on text[from, to) stores: its words, without the space around them, and the words before. */
export function quoteAt(text: string, from: number, to: number): { quote: string; before: string; from: number; to: number } | null {
  while (from < to && /\s/.test(text[from])) from++
  while (to > from && /\s/.test(text[to - 1])) to--
  return to > from ? { quote: text.slice(from, to), before: text.slice(Math.max(0, from - 60), from), from, to } : null
}

/** The part of a quote to look for inside one block: its first line with text. */
export const quoteLine = (quote: string) => (quote.split('\n').map(s => s.trim()).find(Boolean) || '').slice(0, 300)
