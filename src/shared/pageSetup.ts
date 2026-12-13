/**
 * Page setup for documents: paper size, orientation, margins and page color (File > Page setup, Format > Page
 * orientation, `gdocs doc page-setup`). Pure and import-free, so the window, main and the CLI share it.
 *
 * In the document's HTML:
 * - the whole document's setup is one empty marker, last in the body:
 *   `<div data-page-setup data-size="a4" data-orientation="landscape" data-margins="1,1,1,1" data-color="#fff"></div>`
 *   (left out when the document is Letter, portrait, 1in margins, white);
 * - a page break that also carries a setup starts a section: the pages after it use that setup until the next one,
 *   `<div class="page-break" data-size=... data-orientation=... data-margins=... style="page-break-after: always"></div>`.
 *   `data-auto` marks a break the app put in to give one page its own setup; it goes again when it changes nothing.
 * Margins are inches in CSS order: top, right, bottom, left.
 */

export type Orientation = 'portrait' | 'landscape'
export interface Margins { top: number; right: number; bottom: number; left: number }
export interface PageSetup { size: string; orientation: Orientation; margins: Margins }
export interface PagePatch { size?: string; orientation?: Orientation; margins?: Partial<Margins> }

const mm = (v: number) => v / 25.4
/** Paper sizes, portrait, in inches. */
export const PAPER: { id: string; name: string; w: number; h: number }[] = [
  { id: 'letter', name: 'Letter', w: 8.5, h: 11 },
  { id: 'tabloid', name: 'Tabloid', w: 11, h: 17 },
  { id: 'legal', name: 'Legal', w: 8.5, h: 14 },
  { id: 'statement', name: 'Statement', w: 5.5, h: 8.5 },
  { id: 'executive', name: 'Executive', w: 7.25, h: 10.5 },
  { id: 'folio', name: 'Folio', w: 8.5, h: 13 },
  { id: 'a3', name: 'A3', w: mm(297), h: mm(420) },
  { id: 'a4', name: 'A4', w: mm(210), h: mm(297) },
  { id: 'a5', name: 'A5', w: mm(148), h: mm(210) },
  { id: 'b4', name: 'B4', w: mm(250), h: mm(353) },
  { id: 'b5', name: 'B5', w: mm(176), h: mm(250) }
]
const inch = (v: number) => String(Math.round(v * 100) / 100)
export const paperLabel = (p: { name: string; w: number; h: number }) => `${p.name} (${inch(p.w)}" x ${inch(p.h)}")`
export const paperOf = (id: string) => PAPER.find(p => p.id === id) ?? PAPER[0]

export const DEFAULT_PAGE: PageSetup = { size: 'letter', orientation: 'portrait', margins: { top: 1, right: 1, bottom: 1, left: 1 } }
export const DEFAULT_COLOR = '#ffffff'
/** Room that must be left for text between the margins, in inches. */
const MIN_TEXT = 1
const PX = 96

const SIDES = ['top', 'right', 'bottom', 'left'] as const

export const sameSetup = (a: PageSetup, b: PageSetup) =>
  a.size === b.size && a.orientation === b.orientation && SIDES.every(s => Math.abs(a.margins[s] - b.margins[s]) < 0.005)
export const isDefaultPage = (s: PageSetup | null | undefined) => !s || sameSetup(s, DEFAULT_PAGE)

/** The page's width and height in inches, turned for its orientation. */
export function pageInches(s: PageSetup): { w: number; h: number } {
  const p = paperOf(s.size)
  return s.orientation === 'landscape' ? { w: p.h, h: p.w } : { w: p.w, h: p.h }
}

/** The page on screen, in CSS px at 100% (whole pixels, so page edges land on the pixel grid). */
export interface PageBox { width: number; height: number; top: number; right: number; bottom: number; left: number; textW: number; textH: number }
export function pageBox(s: PageSetup): PageBox {
  const { w, h } = pageInches(s)
  const r = (v: number) => Math.round(v * PX)
  const b = { width: r(w), height: r(h), top: r(s.margins.top), right: r(s.margins.right), bottom: r(s.margins.bottom), left: r(s.margins.left) }
  return { ...b, textW: b.width - b.left - b.right, textH: b.height - b.top - b.bottom }
}

export function describePage(s: PageSetup): string {
  const m = s.margins
  const even = SIDES.every(k => Math.abs(m[k] - m.top) < 0.005)
  return `${paperOf(s.size).name}, ${s.orientation}, ${even ? `${inch(m.top)}in margins` : `margins ${SIDES.map(k => `${k} ${inch(m[k])}in`).join(', ')}`}`
}

/** `base` with `patch` over it, checked: a known paper size and margins that leave room for text. Throws otherwise. */
export function mergeSetup(base: PageSetup, patch: PagePatch): PageSetup {
  let size = base.size
  if (patch.size !== undefined) {
    const id = String(patch.size).trim().toLowerCase()
    if (!PAPER.some(p => p.id === id)) throw new Error(`Unknown paper size "${patch.size}". Use one of: ${PAPER.map(p => p.id).join(', ')}`)
    size = id
  }
  let orientation = base.orientation
  if (patch.orientation !== undefined) {
    const o = String(patch.orientation).trim().toLowerCase()
    if (o !== 'portrait' && o !== 'landscape') throw new Error(`orientation must be portrait or landscape (got "${patch.orientation}")`)
    orientation = o
  }
  const margins = { ...base.margins }
  for (const s of SIDES) {
    const v = patch.margins?.[s]
    if (v === undefined) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`The ${s} margin must be a number of inches, 0 or more`)
    margins[s] = Math.round(v * 1000) / 1000
  }
  const out: PageSetup = { size, orientation, margins }
  const { w, h } = pageInches(out)
  if (w - margins.left - margins.right < MIN_TEXT - 1e-6) throw new Error(`The left and right margins leave less than ${MIN_TEXT}in for text on a ${inch(w)}in wide page`)
  if (h - margins.top - margins.bottom < MIN_TEXT - 1e-6) throw new Error(`The top and bottom margins leave less than ${MIN_TEXT}in for text on a ${inch(h)}in tall page`)
  return out
}

/** A color as #rrggbb, or null when it isn't one. */
export function pageColor(v: unknown): string | null {
  const m = typeof v === 'string' ? v.trim().toLowerCase().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/) : null
  if (!m) return null
  const h = m[1].length === 3 ? [...m[1]].map(c => c + c).join('') : m[1]
  return `#${h}`
}

/** What an agent's `pageSetup` op asks for: a patch, a page color, and the one page it is for (else the whole document). */
export function pageOp(op: Record<string, unknown>): { patch: PagePatch; color?: string; page?: number; changes: boolean } {
  const patch: PagePatch = {}
  if (op.size !== undefined) patch.size = String(op.size)
  if (op.orientation !== undefined) patch.orientation = String(op.orientation) as Orientation
  const m = op.margins
  if (typeof m === 'number') patch.margins = { top: m, right: m, bottom: m, left: m }
  else if (m && typeof m === 'object' && !Array.isArray(m)) {
    patch.margins = {}
    for (const s of SIDES) if ((m as Record<string, unknown>)[s] !== undefined) patch.margins[s] = Number((m as Record<string, unknown>)[s])
  } else if (m !== undefined) throw new Error('margins is a number of inches for all four sides, or { top?, right?, bottom?, left? }')
  let color: string | undefined
  if (op.color !== undefined) {
    const c = pageColor(op.color)
    if (!c) throw new Error(`color must be a hex color like #fff8e1 (got "${String(op.color)}")`)
    color = c
  }
  let page: number | undefined
  if (op.page !== undefined) {
    page = Number(op.page)
    if (!Number.isInteger(page) || page < 1) throw new Error('page is a page number, starting at 1')
  }
  const changes = patch.size !== undefined || patch.orientation !== undefined || !!(patch.margins && Object.keys(patch.margins).length) || color !== undefined
  return { patch, color, page, changes }
}

// ---------- in the document's HTML ----------

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
/** An attribute's value in a tag's source, or null. */
export const tagAttr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`))
  return m ? m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : null
}

/** The data attributes that carry a setup. */
export function setupAttrs(s: PageSetup): Record<string, string> {
  return { 'data-size': s.size, 'data-orientation': s.orientation, 'data-margins': SIDES.map(k => String(Math.round(s.margins[k] * 1000) / 1000)).join(',') }
}

/** A setup read back from those attributes; null when the element carries none. What it leaves out is the default. */
export function setupFromAttrs(get: (name: string) => string | null): PageSetup | null {
  const size = get('data-size')
  const orientation = get('data-orientation')
  const margins = get('data-margins')
  if (size === null && orientation === null && margins === null) return null
  const patch: PagePatch = {}
  if (size && PAPER.some(p => p.id === size.trim().toLowerCase())) patch.size = size
  if (orientation === 'landscape' || orientation === 'portrait') patch.orientation = orientation
  const nums = (margins ?? '').split(/[\s,]+/).filter(Boolean).map(Number)
  if (nums.length === 4 && nums.every(n => Number.isFinite(n) && n >= 0)) patch.margins = { top: nums[0], right: nums[1], bottom: nums[2], left: nums[3] }
  try {
    return mergeSetup(DEFAULT_PAGE, patch)
  } catch {
    // margins that leave no room on this paper: the paper and orientation still hold
    return mergeSetup(DEFAULT_PAGE, { size: patch.size, orientation: patch.orientation })
  }
}

const attrText = (a: Record<string, string>) => Object.entries(a).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')

const MARKER = /<div\b[^>]*\sdata-page-setup\b[^>]*>\s*<\/div>\s*/gi

/** The whole document's setup marker. */
export const pageSetupHtml = (setup: PageSetup | null, color: string | null) =>
  `<div data-page-setup=""${attrText(setupAttrs(setup ?? DEFAULT_PAGE))}${color ? ` data-color="${esc(color)}"` : ''}></div>`

/** The document's own setup (null: the default) and page color (null: white), and the HTML without the marker. */
export function splitPageSetup(html: string): { setup: PageSetup | null; color: string | null; html: string } {
  let setup: PageSetup | null = null
  let color: string | null = null
  let seen = false
  const rest = html.replace(MARKER, (tag) => {
    if (!seen) {
      seen = true
      setup = setupFromAttrs(n => tagAttr(tag, n))
      color = pageColor(tagAttr(tag, 'data-color'))
    }
    return ''
  })
  if (!seen) return { setup: null, color: null, html }
  return { setup: isDefaultPage(setup) ? null : setup, color: color === DEFAULT_COLOR ? null : color, html: rest }
}

/** The HTML with the document's setup marker last (none when everything is the default). */
export function withPageSetup(html: string, setup: PageSetup | null, color: string | null): string {
  const body = html.replace(MARKER, '')
  const c = color && color !== DEFAULT_COLOR ? color : null
  return isDefaultPage(setup) && !c ? body : body + pageSetupHtml(setup, c)
}

/** Whether a top-level block of the document's HTML is a page break (with or without a setup). */
export const isBreakTag = (block: string) =>
  /^<div\b[^>]*>\s*<\/div>$/i.test(block.trim()) && /\sclass="(?:[^"]*\s)?page-break(?:\s[^"]*)?"|page-break-after/i.test(block)

/** A page break's setup (null: a plain page break) and whether the app put it in. */
export const breakSetup = (tag: string): { setup: PageSetup | null; auto: boolean } => ({
  setup: setupFromAttrs(n => tagAttr(tag, n)),
  auto: tagAttr(tag, 'data-auto') !== null
})

/** A page break as the editor writes it; with a setup it starts a section. */
export const breakHtml = (setup: PageSetup | null, auto = false) =>
  `<div class="page-break"${setup ? attrText(setupAttrs(setup)) : ''}${setup && auto ? ' data-auto=""' : ''} style="page-break-after: always"></div>`

// ---------- sections ----------

export interface BreakState { setup: PageSetup | null; auto: boolean }
export interface BreakPlan { setup: PageSetup | null; remove: boolean }

/**
 * What each page break becomes once setups that change nothing are dropped: a break whose setup is the one already in
 * force turns into a plain page break, or goes altogether when the app put it in.
 */
export function tidyBreaks(doc: PageSetup, breaks: BreakState[]): BreakPlan[] {
  let now = doc
  return breaks.map(b => {
    if (!b.setup) return { setup: null, remove: false }
    if (sameSetup(b.setup, now)) return { setup: null, remove: b.auto }
    now = b.setup
    return { setup: b.setup, remove: false }
  })
}

/** A change to the whole document: the patch goes over the document's setup and over every section's. */
export function patchDocument(doc: PageSetup, breaks: BreakState[], patch: PagePatch): { doc: PageSetup; breaks: BreakPlan[] } {
  const next = mergeSetup(doc, patch)
  const patched = breaks.map(b => ({ ...b, setup: b.setup && mergeSetup(b.setup, patch) }))
  return { doc: next, breaks: tidyBreaks(next, patched) }
}

/** The answer of the `pageSetup` op. */
export function pageReport(doc: PageSetup, color: string | null, sections: { block: number; setup: PageSetup }[]) {
  const one = (s: PageSetup) => ({ size: s.size, orientation: s.orientation, margins: s.margins, width: Math.round(pageInches(s).w * 100) / 100, height: Math.round(pageInches(s).h * 100) / 100 })
  return {
    document: { ...one(doc), color: color ?? DEFAULT_COLOR },
    sections: sections.map(s => ({ block: s.block, ...one(s.setup) }))
  }
}

// ---------- print ----------

const cssPage = (s: PageSetup) => {
  const { w, h } = pageInches(s)
  const m = s.margins
  // to a thousandth of an inch: A4 is 8.268in wide, and 8.27 would print a hair off
  const n = (v: number) => String(Math.round(v * 1000) / 1000)
  return `size: ${n(w)}in ${n(h)}in; margin: ${n(m.top)}in ${n(m.right)}in ${n(m.bottom)}in ${n(m.left)}in`
}

/**
 * The print page for a document: its blocks grouped by section, each on its own named @page (size and margins), and
 * the CSS that sets them. `blocks` are the top-level blocks of the HTML without the document marker.
 */
export function printSections(blocks: string[], doc: PageSetup | null, color: string | null): { css: string; body: string } {
  const base = doc ?? DEFAULT_PAGE
  const groups: { setup: PageSetup; blocks: string[] }[] = [{ setup: base, blocks: [] }]
  for (const b of blocks) {
    const s = isBreakTag(b) ? breakSetup(b).setup : null
    if (s) groups.push({ setup: s, blocks: [] })
    else groups[groups.length - 1].blocks.push(b)
  }
  const css = [
    `@page { ${cssPage(base)} }`,
    ...groups.slice(1).map((g, i) => `@page gdsec${i + 1} { ${cssPage(g.setup)} }`),
    // the margins are the page's own now, not the screen page's padding
    `html, body { max-width: none; margin: 0; padding: 0; }`,
    ...(color && color !== DEFAULT_COLOR ? [`html { background: ${color}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }`] : []),
    `.gd-print-section { break-before: page; } .gd-print-section:first-child { break-before: auto; }`,
    // a section starts a page by itself: the break that ended the one before it would add an empty page
    `.gd-print-section > .page-break:last-child { display: none; }`
  ].join('\n')
  if (groups.length === 1) return { css, body: blocks.join('\n') }
  const body = groups.map((g, i) => `<div class="gd-print-section"${i ? ` style="page: gdsec${i}"` : ''}>${g.blocks.join('\n')}</div>`).join('\n')
  return { css, body }
}
