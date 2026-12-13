/**
 * One catalog of page and canvas sizes for every kind of file: document pages (File > Page setup, `gdocs doc
 * page-setup`), design artboards (new design, artboard resize) and, later, slides. Pure and import-free, so the
 * window, main and the CLI share it.
 *
 * A preset says which kinds offer it (`uses`), so a document lists paper and a design lists paper, social posts,
 * screens and print pieces from the same list. Any size can also be given by hand, in any unit:
 * `6x9in`, `210x297mm`, `1920x1080` (the kind's own unit), `1080 x 1350 px`.
 *
 * Sizes convert at CSS's 96 px per inch, the same scale the document pages and design artboards draw at (Letter is
 * 816 x 1056 px in both).
 */

export type SizeUnit = 'in' | 'mm' | 'cm' | 'pt' | 'px'
export type SizeUse = 'doc' | 'design' | 'slides'
export type SizeCategory = 'paper' | 'print' | 'social' | 'screen' | 'presentation'

export interface SizePreset {
  /** What a CLI flag, an op and the file use. Never change one: files keep it. */
  id: string
  name: string
  category: SizeCategory
  /** In `unit`, as the preset is usually quoted (A4 in mm, Instagram in px). */
  w: number
  h: number
  unit: SizeUnit
  uses: SizeUse[]
  /** A design that starts at this size has no background. */
  transparent?: boolean
  /** Other names it answers to. */
  aliases?: string[]
}

export const PX_PER: Record<SizeUnit, number> = { in: 96, mm: 96 / 25.4, cm: 96 / 2.54, pt: 96 / 72, px: 1 }
export const UNITS = Object.keys(PX_PER) as SizeUnit[]

export const CATEGORY_NAMES: Record<SizeCategory, string> = {
  paper: 'Paper',
  print: 'Print',
  social: 'Social media',
  screen: 'Screen',
  presentation: 'Presentation'
}
export const CATEGORY_ORDER: SizeCategory[] = ['paper', 'print', 'social', 'screen', 'presentation']

const PAPER_USES: SizeUse[] = ['doc', 'design']
const D: SizeUse[] = ['design']

export const SIZE_PRESETS: SizePreset[] = [
  // paper: documents and designs
  { id: 'letter', name: 'Letter', category: 'paper', w: 8.5, h: 11, unit: 'in', uses: PAPER_USES },
  { id: 'legal', name: 'Legal', category: 'paper', w: 8.5, h: 14, unit: 'in', uses: PAPER_USES },
  { id: 'tabloid', name: 'Tabloid', category: 'paper', w: 11, h: 17, unit: 'in', uses: PAPER_USES, aliases: ['ledger'] },
  { id: 'statement', name: 'Statement', category: 'paper', w: 5.5, h: 8.5, unit: 'in', uses: PAPER_USES, aliases: ['half-letter'] },
  { id: 'executive', name: 'Executive', category: 'paper', w: 7.25, h: 10.5, unit: 'in', uses: PAPER_USES },
  { id: 'folio', name: 'Folio', category: 'paper', w: 8.5, h: 13, unit: 'in', uses: PAPER_USES },
  { id: 'a3', name: 'A3', category: 'paper', w: 297, h: 420, unit: 'mm', uses: PAPER_USES },
  { id: 'a4', name: 'A4', category: 'paper', w: 210, h: 297, unit: 'mm', uses: PAPER_USES },
  { id: 'a5', name: 'A5', category: 'paper', w: 148, h: 210, unit: 'mm', uses: PAPER_USES },
  { id: 'a6', name: 'A6', category: 'paper', w: 105, h: 148, unit: 'mm', uses: PAPER_USES },
  { id: 'b4', name: 'B4', category: 'paper', w: 250, h: 353, unit: 'mm', uses: PAPER_USES },
  { id: 'b5', name: 'B5', category: 'paper', w: 176, h: 250, unit: 'mm', uses: PAPER_USES },
  { id: 'trade', name: 'Book (6 x 9)', category: 'paper', w: 6, h: 9, unit: 'in', uses: PAPER_USES, aliases: ['book'] },
  { id: 'envelope10', name: 'Envelope #10', category: 'paper', w: 4.125, h: 9.5, unit: 'in', uses: PAPER_USES },
  // print pieces: designs only (too small for a document's margins, or bigger than a Word page)
  { id: 'business-card', name: 'Business card', category: 'print', w: 3.5, h: 2, unit: 'in', uses: D },
  { id: 'postcard', name: 'Postcard', category: 'print', w: 6, h: 4, unit: 'in', uses: D },
  { id: 'flyer', name: 'Flyer', category: 'print', w: 8.5, h: 11, unit: 'in', uses: D },
  { id: 'poster-18x24', name: 'Poster', category: 'print', w: 18, h: 24, unit: 'in', uses: D, aliases: ['poster'] },
  { id: 'poster-24x36', name: 'Large poster', category: 'print', w: 24, h: 36, unit: 'in', uses: D },
  { id: 'logo', name: 'Logo', category: 'print', w: 1000, h: 1000, unit: 'px', uses: D, transparent: true },
  // social media
  { id: 'instagram', name: 'Instagram post', category: 'social', w: 1080, h: 1080, unit: 'px', uses: D },
  { id: 'portrait', name: 'Portrait post', category: 'social', w: 1080, h: 1350, unit: 'px', uses: D },
  { id: 'story', name: 'Story', category: 'social', w: 1080, h: 1920, unit: 'px', uses: D, aliases: ['reel', 'tiktok'] },
  { id: 'linkedin', name: 'LinkedIn post', category: 'social', w: 1200, h: 627, unit: 'px', uses: D },
  { id: 'x', name: 'X post', category: 'social', w: 1600, h: 900, unit: 'px', uses: D, aliases: ['twitter'] },
  { id: 'facebook', name: 'Facebook post', category: 'social', w: 1200, h: 630, unit: 'px', uses: D },
  { id: 'pinterest', name: 'Pinterest pin', category: 'social', w: 1000, h: 1500, unit: 'px', uses: D },
  { id: 'youtube', name: 'YouTube thumbnail', category: 'social', w: 1280, h: 720, unit: 'px', uses: D },
  // screens
  { id: 'hd', name: 'HD 1080p', category: 'screen', w: 1920, h: 1080, unit: 'px', uses: D, aliases: ['1080p'] },
  { id: '4k', name: '4K', category: 'screen', w: 3840, h: 2160, unit: 'px', uses: D },
  { id: 'desktop', name: 'Desktop', category: 'screen', w: 1440, h: 1024, unit: 'px', uses: D },
  { id: 'tablet', name: 'Tablet', category: 'screen', w: 834, h: 1194, unit: 'px', uses: D },
  { id: 'phone', name: 'Phone', category: 'screen', w: 390, h: 844, unit: 'px', uses: D, aliases: ['mobile'] },
  // presentations
  { id: 'slide-16x9', name: 'Slide 16:9', category: 'presentation', w: 1920, h: 1080, unit: 'px', uses: ['design', 'slides'] },
  { id: 'slide-4x3', name: 'Slide 4:3', category: 'presentation', w: 1024, h: 768, unit: 'px', uses: ['design', 'slides'] }
]

const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places

/** A length in one unit, in another. */
export const convert = (v: number, from: SizeUnit, to: SizeUnit) => (v * PX_PER[from]) / PX_PER[to]

/** The presets a kind offers, in catalog order. */
export const presetsFor = (use: SizeUse) => SIZE_PRESETS.filter(p => p.uses.includes(use))

/** A preset by id or alias (any case), or undefined. */
export function findPreset(id: string, use?: SizeUse): SizePreset | undefined {
  const key = id.trim().toLowerCase()
  return SIZE_PRESETS.find(p => (p.id === key || p.aliases?.includes(key)) && (!use || p.uses.includes(use)))
}

/** A preset's size in a unit, portrait or landscape as the preset is. */
export const presetIn = (p: SizePreset, unit: SizeUnit) => ({ w: convert(p.w, p.unit, unit), h: convert(p.h, p.unit, unit) })

/** How a preset shows in a list: `A4 (210 x 297 mm)`. */
export const presetLabel = (p: SizePreset) => `${p.name} (${fmt(p.w)} x ${fmt(p.h)} ${p.unit})`
const fmt = (v: number) => String(round(v, 3))

/** A size as asked for: a preset, or a width and height in a unit. */
export interface SizeSpec { preset?: SizePreset; w: number; h: number; unit: SizeUnit }

const UNIT_RE = '(in|inch|inches|"|mm|cm|pt|px)?'
const unitOf = (u: string | undefined, fallback: SizeUnit): SizeUnit =>
  !u ? fallback : u === '"' || u.startsWith('inch') ? 'in' : (u as SizeUnit)

/**
 * A size from what a person or an agent typed: a preset id (`a4`, `instagram`) or `<w>x<h>` with an optional unit on
 * the end or on each side (`6x9in`, `210 x 297 mm`, `8.5in x 11in`, `1920x1080`). `unit` is the kind's own unit, used
 * when none is given. Throws with the presets this kind offers when it is neither.
 */
export function parseSize(text: string, use: SizeUse, unit: SizeUnit): SizeSpec {
  const raw = String(text).trim().toLowerCase()
  const p = findPreset(raw, use)
  if (p) return { preset: p, ...presetIn(p, unit), unit }
  const m = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*${UNIT_RE}\\s*[x×*]\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT_RE}$`).exec(raw)
  if (!m) {
    const other = findPreset(raw)
    if (other) throw new Error(`"${other.name}" isn't a size for ${use === 'doc' ? 'documents' : `${use}s`}. ${sizeHelp(use)}`)
    throw new Error(`Unknown size "${text}". ${sizeHelp(use)}`)
  }
  const [, a, ua, b, ub] = m
  if (ua && ub && unitOf(ua, unit) !== unitOf(ub, unit)) throw new Error(`Give both sides in one unit (got "${text}")`)
  const given = unitOf(ub || ua, unit)
  const w = convert(Number(a), given, unit)
  const h = convert(Number(b), given, unit)
  if (!(w > 0 && h > 0)) throw new Error('A size must be more than 0 on each side')
  return { w, h, unit }
}

/** What to tell someone who gave a size that isn't one. */
export const sizeHelp = (use: SizeUse) =>
  `Use a preset (${presetsFor(use).map(p => p.id).join(', ')}) or <width>x<height> with a unit, e.g. 6x9in, 210x297mm or 1080x1350px.`

/** The preset whose size this is (either way round), within `tolerance` px per side; for naming a custom size. */
export function matchPreset(wPx: number, hPx: number, use: SizeUse, tolerance = 1): SizePreset | undefined {
  const [a, b] = [Math.min(wPx, hPx), Math.max(wPx, hPx)]
  return presetsFor(use).find(p => {
    const s = presetIn(p, 'px')
    const [c, d] = [Math.min(s.w, s.h), Math.max(s.w, s.h)]
    return Math.abs(a - c) <= tolerance && Math.abs(b - d) <= tolerance
  })
}
