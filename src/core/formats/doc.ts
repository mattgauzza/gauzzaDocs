import fs from 'node:fs'
import path from 'node:path'
import { extOf, stem } from '../../shared/kinds'
import { bodyOf, htmlToMarkdown, joinFrontMatter, markdownToHtml, splitFrontMatter, wrapHtml } from '../../shared/convert'
import { splitInstructions, withInstructions } from '../instructions'
import { CHART_ATTR, DESIGN_ATTR, parseDesignLink, parseLink } from '../../shared/sheet/docChart'
import { splitBlocks } from '../../shared/ops/doc'
import { DEFAULT_PAGE, MAX_PAGE_INCHES, MIN_PAGE_INCHES, PAPER, type PageSetup, breakHtml, breakSetup, isBreakTag, mergeSetup, pageColor, pageInches, sameSetup, splitPageSetup, withPageSetup } from '../../shared/pageSetup'

type DocPayload = { kind: 'doc'; html: string; lossy?: boolean; lossyReasons?: string[] }

/** Documents are edited as HTML. Markdown and Word files are converted on open and on save. */
export async function loadDoc(file: string): Promise<DocPayload> {
  const ext = extOf(file)
  if (ext === 'docx') return loadDocx(file)
  return docFromText(file, fs.readFileSync(file, 'utf8'))
}

/** A Markdown or HTML document from its text (already decoded): what loadDoc reads, for text that came another way. */
export function docFromText(file: string, text: string): DocPayload {
  text = text.replace(/^﻿/, '')
  const ext = extOf(file)
  // Agent instructions ride along in the file (see core/instructions.ts) but are not part of the editable text.
  if (ext === 'md' || ext === 'markdown') return { kind: 'doc', html: markdownToHtml(mdParts(file, text).markdown) || '<p></p>' }
  return { kind: 'doc', html: bodyOf(text) || '<p></p>' }
}

/**
 * A Markdown file's agent instructions and the Markdown without them. The instructions comment sits right after the
 * front matter when there is one (where this app writes it), or first in the file (where older versions wrote it).
 */
export function mdParts(file: string, text: string): { instructions: string; markdown: string } {
  const first = splitInstructions(file, text)
  if (first.instructions) return { instructions: first.instructions, markdown: first.rest }
  const { frontMatter, body } = splitFrontMatter(text)
  if (frontMatter === null) return { instructions: '', markdown: text }
  const inner = splitInstructions(file, body)
  return { instructions: inner.instructions, markdown: inner.instructions ? joinFrontMatter(frontMatter, inner.rest) : text }
}

// ---------------------------------------------------------------------------------------------------------------
// Word (.docx)
//
// mammoth turns the document into clean HTML but ignores text color, and has no way to emit inline styles. So before
// handing the file to mammoth, run formatting (font, size, color) and paragraph alignment are encoded into style
// names the style map turns into classes, and those classes are turned back into inline styles afterwards.
// ---------------------------------------------------------------------------------------------------------------

const ALIGN: Record<string, string> = { center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify' }
const BASE_STYLE_MAP = [
  "p[style-name='Title'] => h1.title:fresh",
  "p[style-name='Subtitle'] => h2.subtitle:fresh",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  "p[style-name='Code'] => pre:separator('\\n')",
  "p[style-name='HTML Preformatted'] => pre:separator('\\n')",
  "r[style-name='Code'] => code",
  "r[style-name='HTML Code'] => code",
  'u => u',
  'strike => s',
  'highlight => mark',
  "br[type='page'] => div.page-break"
]

type JSZipT = InstanceType<typeof import('jszip')>
const loadZip = async (bytes: Buffer): Promise<JSZipT> => {
  const JSZip = (await import('jszip')).default
  return JSZip.loadAsync(bytes)
}
const attr = (xml: string, tag: string, name: string) => {
  const m = xml.match(new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`))
  return m ? m[1] : undefined
}

/** Rewrites document.xml so mammoth carries run formatting and alignment through as style names. */
function encodeFormatting(xml: string) {
  const runStyles: string[] = [] // index -> css
  const runKey = new Map<string, number>()
  // Runs: <w:r ...><w:rPr>...</w:rPr>
  xml = xml.replace(/(<w:r\b[^>]*>\s*)<w:rPr>([\s\S]*?)<\/w:rPr>/g, (_m, open: string, rpr: string) => {
    const css: string[] = []
    const font = attr(rpr, 'w:rFonts', 'w:ascii') || attr(rpr, 'w:rFonts', 'w:hAnsi')
    const sz = attr(rpr, 'w:sz', 'w:val')
    const color = attr(rpr, 'w:color', 'w:val')
    const shd = attr(rpr, 'w:shd', 'w:fill')
    if (font) css.push(`font-family: ${font}`)
    if (sz && /^\d+$/.test(sz)) css.push(`font-size: ${Number(sz) / 2}pt`)
    if (color && /^[0-9a-f]{6}$/i.test(color)) css.push(`color: #${color.toLowerCase()}`)
    if (shd && /^[0-9a-f]{6}$/i.test(shd) && !/<w:highlight\b/.test(rpr)) css.push(`background-color: #${shd.toLowerCase()}`)
    if (!css.length) return `${open}<w:rPr>${rpr}</w:rPr>`
    const key = css.join('; ')
    let n = runKey.get(key)
    if (n === undefined) {
      n = runStyles.length
      runStyles.push(key)
      runKey.set(key, n)
    }
    // The style name is what mammoth sees; a run's own character style (rare in practice) gives way to it.
    const cleaned = rpr.replace(/<w:rStyle\b[^>]*\/>/g, '')
    return `${open}<w:rPr><w:rStyle w:val="gdR${n}"/>${cleaned}</w:rPr>`
  })
  return { xml, runStyles }
}

/** styles.xml needs entries for the encoded style ids, or mammoth reports them as unknown and drops the name. */
function addStyles(stylesXml: string, runStyles: string[]) {
  const extra = runStyles.map((_, n) => `<w:style w:type="character" w:styleId="gdR${n}"><w:name w:val="gdR${n}"/></w:style>`).join('')
  return stylesXml.replace(/<\/w:styles>\s*$/, `${extra}</w:styles>`)
}

/** What this editor cannot keep from a Word file. An empty list means saving gives back an equivalent document. */
export async function docxLoss(zip: JSZipT, messages: { type: string; message: string }[] = []): Promise<string[]> {
  const reasons = new Set<string>()
  const text = async (name: string) => (zip.file(name) ? await zip.file(name)!.async('string') : '')
  const doc = await text('word/document.xml')
  const hasText = (xml: string) => /<w:t[^>]*>[^<]*\S[^<]*<\/w:t>/.test(xml) || /<w:drawing\b|<w:pict\b|PAGE/.test(xml)

  for (const name of Object.keys(zip.files)) {
    if (/^word\/(header|footer)\d*\.xml$/.test(name) && hasText(await text(name))) reasons.add('headers or footers')
  }
  const notes = (await text('word/footnotes.xml')) + (await text('word/endnotes.xml'))
  if (/<w:(footnote|endnote)\b(?![^>]*w:type="(separator|continuationSeparator|continuationNotice)")[^>]*>/.test(notes)) reasons.add('footnotes or endnotes')
  if (/<w:comment\b/.test(await text('word/comments.xml'))) reasons.add('comments')
  if (/<w:(ins|del|moveFrom|moveTo)\b/.test(doc)) reasons.add('tracked changes')
  if (/<w:txbxContent\b/.test(doc)) reasons.add('text boxes')
  if (/<(wps:wsp|v:shape|v:rect|v:oval|v:line)\b/.test(doc) && !/<v:shape\b[^>]*>\s*<v:imagedata\b/.test(doc)) reasons.add('shapes')
  if (/<c:chart\b/.test(doc)) reasons.add('charts')
  if (/<dgm:relIds\b/.test(doc)) reasons.add('SmartArt')
  if (/<m:oMath\b/.test(doc)) reasons.add('equations')
  if (/<(w:object|o:OLEObject)\b/.test(doc)) reasons.add('embedded objects')
  if (/<w:instrText[^>]*>\s*TOC\b/.test(doc) || /<w:docPartGallery w:val="Table of Contents"/.test(doc)) reasons.add('a table of contents')
  else if (/<w:fldSimple\b|<w:instrText\b/.test(doc)) reasons.add('fields (page numbers, cross-references)')
  if (/<w:sdt>[\s\S]*?<w:(text|dropDownList|comboBox|date|checkbox|w14:checkbox)\b/.test(doc)) reasons.add('form fields')
  // Sections that start a new page keep their page size, orientation and margins (docxSections); one that starts
  // mid-page can't, since a page here has one setup.
  if (/<w:sectPr\b(?:(?!<\/w:sectPr>)[\s\S])*?<w:type w:val="(continuous|nextColumn)"/.test(doc)) reasons.add('section breaks inside a page')
  if (docxSections(doc).some(s => s.custom)) reasons.add(`a page bigger than ${MAX_PAGE_INCHES} inches`)
  const cols = doc.match(/<w:cols\b[^>]*w:num="(\d+)"/)
  if (cols && Number(cols[1]) > 1) reasons.add('columns')
  if (/<w:framePr\b/.test(doc)) reasons.add('positioned frames')
  for (const m of messages) if (/unrecognised element/i.test(m.message) && !/w:(proofErr|lastRenderedPageBreak|bookmark)/.test(m.message)) reasons.add('content this editor does not support')
  return [...reasons]
}

// ---------- page setup: sections (w:sectPr) <-> the document's setup and its section breaks (shared/pageSetup.ts) ----------

const TWIP = 1440
/** A paragraph only this code writes: it marks where a section ends, through mammoth and html-to-docx. */
const SECTION_MARK = 'gdsec-7f3a91-'
const SECT = /<w:sectPr\b[^>]*\/>|<w:sectPr\b[\s\S]*?<\/w:sectPr>/g

interface DocxSection { setup: PageSetup; custom: boolean; inPage: boolean; end: number; inParagraph: boolean }

/**
 * A section's page setup from its w:sectPr: a paper preset when it is one, else a custom size. `custom` (lossy): the
 * page is bigger than a document's page can be, so the nearest paper stands in.
 */
function sectionSetup(xml: string): { setup: PageSetup; custom: boolean } {
  const num = (tag: string, name: string) => {
    const v = Number(attr(xml, tag, name))
    return Number.isFinite(v) && attr(xml, tag, name) !== undefined ? v / TWIP : null
  }
  const w = num('w:pgSz', 'w:w')
  const h = num('w:pgSz', 'w:h')
  let size = DEFAULT_PAGE.size
  let orientation = DEFAULT_PAGE.orientation
  let custom = false
  let dims: { width: number; height: number } | undefined
  if (w && h) {
    orientation = w > h ? 'landscape' : 'portrait'
    const [pw, ph] = [Math.min(w, h), Math.max(w, h)]
    const near = PAPER.map(p => ({ id: p.id, d: Math.abs(p.w - pw) + Math.abs(p.h - ph) })).sort((a, b) => a.d - b.d)[0]
    size = near.id
    if (near.d > 0.08) {
      if (pw >= MIN_PAGE_INCHES && ph <= MAX_PAGE_INCHES) (size = 'custom'), (dims = { width: Math.round(pw * 1000) / 1000, height: Math.round(ph * 1000) / 1000 })
      else custom = true
    }
  }
  const side = (name: string, fallback: number) => {
    const v = num('w:pgMar', name)
    return v === null ? fallback : Math.round(Math.abs(v) * 1000) / 1000
  }
  const margins = { top: side('w:top', 1), right: side('w:right', 1), bottom: side('w:bottom', 1), left: side('w:left', 1) }
  try {
    return { setup: mergeSetup(DEFAULT_PAGE, { size, ...dims, orientation, margins }), custom }
  } catch {
    return { setup: mergeSetup(DEFAULT_PAGE, { size, ...dims, orientation }), custom }
  }
}

/** The document's sections in order. All but the last end in a paragraph (their w:sectPr sits in its w:pPr). */
export function docxSections(documentXml: string): DocxSection[] {
  const out: DocxSection[] = []
  for (const m of documentXml.matchAll(SECT)) {
    const at = m.index!
    // inside a paragraph when a w:pPr is open at this point
    const before = documentXml.slice(Math.max(0, at - 4000), at)
    const inParagraph = before.lastIndexOf('<w:pPr') > before.lastIndexOf('</w:pPr>')
    out.push({ ...sectionSetup(m[0]), inPage: /<w:type w:val="(continuous|nextColumn)"/.test(m[0]), end: at + m[0].length, inParagraph })
  }
  return out
}

/** document.xml with a marker paragraph after each paragraph that ends a section, for docxSectionHtml to find. */
function markSections(xml: string): string {
  const sections = docxSections(xml)
  for (let k = sections.length - 2; k >= 0; k--) {
    if (!sections[k].inParagraph) continue
    const close = xml.indexOf('</w:p>', sections[k].end)
    if (close < 0) continue
    const at = close + '</w:p>'.length
    xml = `${xml.slice(0, at)}<w:p><w:r><w:t>${SECTION_MARK}${k}</w:t></w:r></w:p>${xml.slice(at)}`
  }
  return xml
}

/** The loaded HTML with each marker turned into the break that starts the next section, and the document's setup marker. */
function docxSectionHtml(html: string, documentXml: string): string {
  const sections = docxSections(documentXml)
  let now = sections[0]?.setup ?? DEFAULT_PAGE
  html = html.replace(new RegExp(`<p[^>]*>(?:<[^>]+>)*${SECTION_MARK}(\\d+)(?:<[^>]+>)*</p>`, 'g'), (_m, n: string) => {
    const next = sections[Number(n) + 1]
    if (!next || next.inPage) return ''
    const same = sameSetup(next.setup, now)
    now = next.setup
    return breakHtml(same ? null : next.setup)
  })
  const color = pageColor(attr(documentXml, 'w:background', 'w:color'))
  return withPageSetup(html, sections[0]?.setup ?? null, color)
}

const sectPrInner = (s: PageSetup) => {
  const { w, h } = pageInches(s)
  const t = (v: number) => Math.round(v * TWIP)
  const m = s.margins
  return {
    size: `<w:pgSz w:w="${t(w)}" w:h="${t(h)}"${s.orientation === 'landscape' ? ' w:orient="landscape"' : ''}/>`,
    margins: `<w:pgMar w:top="${t(m.top)}" w:right="${t(m.right)}" w:bottom="${t(m.bottom)}" w:left="${t(m.left)}" w:header="${Math.min(720, t(m.top))}" w:footer="${Math.min(720, t(m.bottom))}" w:gutter="0"/>`
  }
}

/**
 * The document's HTML for html-to-docx, with each break that starts a section swapped for a marker paragraph, and the
 * setup of every section in order (the first is the document's own).
 */
function docxSectionsOut(html: string): { html: string; setups: PageSetup[]; color: string | null; any: boolean } {
  const page = splitPageSetup(html)
  const setups: PageSetup[] = [page.setup ?? DEFAULT_PAGE]
  const blocks = splitBlocks(page.html).map(b => {
    const s = isBreakTag(b) ? breakSetup(b).setup : null
    if (!s) return b
    setups.push(s)
    return `<p>${SECTION_MARK}${setups.length - 2}</p>`
  })
  const any = !!page.setup || !!page.color || setups.length > 1
  return { html: any ? blocks.join('\n') : page.html, setups, color: page.color, any }
}

/** Writes the sections into a saved Word file: a w:sectPr where each marker is, the last section's on the body's own. */
async function patchSections(bytes: Buffer, setups: PageSetup[], color: string | null): Promise<Buffer> {
  const zip = await loadZip(bytes)
  let xml = await zip.file('word/document.xml')?.async('string')
  if (!xml) return bytes
  // a section's settings sit in the paragraph that ends it, so marker k carries the setup of section k
  xml = xml.replace(new RegExp(`<w:p\\b(?:(?!</w:p>)[\\s\\S])*?${SECTION_MARK}(\\d+)(?:(?!</w:p>)[\\s\\S])*?</w:p>`, 'g'), (_m, n: string) => {
    const s = sectPrInner(setups[Number(n)] ?? DEFAULT_PAGE)
    return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/><w:sectPr>${s.size}${s.margins}</w:sectPr></w:pPr></w:p>`
  })
  const last = sectPrInner(setups[setups.length - 1])
  const at = xml.lastIndexOf('<w:sectPr')
  if (at >= 0) {
    let tail = xml.slice(at)
    tail = /<w:pgSz\b[^>]*\/>/.test(tail) ? tail.replace(/<w:pgSz\b[^>]*\/>/, last.size) : tail.replace(/(<w:sectPr\b[^>]*>)/, `$1${last.size}`)
    tail = /<w:pgMar\b[^>]*\/>/.test(tail) ? tail.replace(/<w:pgMar\b[^>]*\/>/, last.margins) : tail.replace(/(<w:pgSz\b[^>]*\/>)/, `$1${last.margins}`)
    xml = xml.slice(0, at) + tail
  }
  if (color) {
    xml = xml.replace(/<w:background\b[^>]*\/>/, '').replace(/<w:body>/, `<w:background w:color="${color.slice(1).toUpperCase()}"/><w:body>`)
    // Word draws the page color only when the settings say to
    const settings = await zip.file('word/settings.xml')?.async('string')
    if (settings && !/<w:displayBackgroundShape\b/.test(settings)) {
      zip.file('word/settings.xml', settings.replace(/(<w:settings\b[^>]*>)((?:\s*<w:(?:writeProtection|view|zoom|removePersonalInformation|removeDateAndTime|doNotDisplayPageBoundaries)\b[^>]*\/>)*)/, '$1$2<w:displayBackgroundShape/>'))
    }
  }
  zip.file('word/document.xml', xml)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

async function loadDocx(file: string): Promise<DocPayload> {
  const mammoth = await import('mammoth')
  const zip = await loadZip(fs.readFileSync(file))
  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) throw new Error('This .docx has no document body')
  const { xml, runStyles } = encodeFormatting(docXml)
  zip.file('word/document.xml', markSections(xml))
  const styles = await zip.file('word/styles.xml')?.async('string')
  if (styles) zip.file('word/styles.xml', addStyles(styles, runStyles))
  else zip.file('word/styles.xml', addStyles('<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:styles>', runStyles))
  const buffer = await zip.generateAsync({ type: 'nodebuffer' })

  // Alignment: mammoth reads it into the paragraph model but never writes it. A marker run is put at the start of
  // each aligned paragraph and turned into text-align on the block afterwards.
  const styleMap = [...BASE_STYLE_MAP, ...runStyles.map((_, n) => `r[style-name='gdR${n}'] => span.gdr${n}`)]
  const marker = (a: string) => `⟦gda:${a}⟧`
  const plainRun = (text: string) => ({
    type: 'run', children: [{ type: 'text', value: text }], styleId: null, styleName: null, isBold: false, isItalic: false,
    isUnderline: false, isStrikethrough: false, isAllCaps: false, isSmallCaps: false, verticalAlignment: 'baseline', font: null, fontSize: null, highlight: null
  })
  const transformDocument = (mammoth as any).transforms.paragraph((p: any) => {
    const a = ALIGN[p.alignment]
    return a ? { ...p, children: [plainRun(marker(a)), ...p.children] } : p
  })

  const result = await mammoth.convertToHtml({ buffer }, { styleMap, transformDocument, includeDefaultStyleMap: true } as any)
  let html = withImageFacts(result.value || '<p></p>', imageFacts(docXml))
  // Run formatting classes -> inline styles the editor understands.
  html = html.replace(/<span class="gdr(\d+)">/g, (_m, n) => `<span style="${runStyles[Number(n)]}">`)
  html = html.replace(/<(p|h[1-6])((?:\s[^>]*)?)>((?:<[^>]+>)*)⟦gda:(center|right|justify)⟧/g, (_m, tag: string, attrs: string, inner: string, a: string) => {
    const at = /style="/.test(attrs) ? attrs.replace(/style="/, `style="text-align: ${a}; `) : `${attrs} style="text-align: ${a}"`
    return `<${tag}${at}>${inner}`
  })
  html = html.replace(/⟦gda:\w+⟧/g, '')
  html = docxSectionHtml(html, docXml)
  const lossyReasons = await docxLoss(await loadZip(fs.readFileSync(file)), result.messages as any)
  return { kind: 'doc', html, lossy: lossyReasons.length > 0, lossyReasons }
}

const EMU_PER_PX = 9525
const unXml = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const toXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const DRAWING = /<w:drawing\b[\s\S]*?<\/w:drawing>/g
/** Text boxes, shapes, charts and SmartArt are drawings too, but they never become an <img>. */
const isPicture = (drawing: string) => /<pic:pic\b/.test(drawing) && /\br:embed="/.test(drawing)

/**
 * A chart linked to a sheet, or a design linked to its file (shared/sheet/docChart.ts), keeps its link in the picture's
 * title, which Word keeps and doesn't show (the alt text is the description); the prefix marks it as ours and says which.
 */
const LINKS: { title: string; attr: string; ok: (raw: string) => boolean }[] = [
  { title: 'gdocs-chart:', attr: CHART_ATTR, ok: raw => !!parseLink(raw) },
  { title: 'gdocs-design:', attr: DESIGN_ATTR, ok: raw => !!parseDesignLink(raw) }
]

type ImageFact = { alt: string; width: number; link?: { attr: string; value: string } }

/** Each picture's alt text, width in pixels and chart link, in document order (wp:docPr descr and title, wp:extent cx). */
export function imageFacts(documentXml: string): ImageFact[] {
  return (documentXml.match(DRAWING) || []).filter(isPicture).map((d) => {
    const cx = Number(d.match(/<wp:extent\b[^>]*\bcx="(\d+)"/)?.[1] || 0)
    const f: ImageFact = { alt: unXml(d.match(/<wp:docPr\b[^>]*\bdescr="([^"]*)"/)?.[1] || ''), width: Math.round(cx / EMU_PER_PX) }
    const title = unXml(d.match(/<wp:docPr\b[^>]*\btitle="([^"]*)"/)?.[1] || '')
    for (const l of LINKS) {
      const raw = title.slice(l.title.length)
      if (title.startsWith(l.title) && l.ok(raw)) f.link = { attr: l.attr, value: raw }
    }
    return f
  })
}

/** Sets alt and width on the nth <img> that lacks them (mammoth keeps alt only sometimes, and never the width). */
export function withImageFacts(html: string, facts: ImageFact[]): string {
  // Pairing is by position, so a count mismatch means some picture was skipped: a missing alt beats a wrong one.
  if ((html.match(/<img\b/g) || []).length !== facts.length) return html
  let n = 0
  return html.replace(/<img\b([^>]*?)(\s*\/?)>/g, (m, attrs: string, end: string) => {
    const f = facts[n++]
    if (!f) return m
    let a = attrs
    if (f.alt && !/\salt="[^"]*"/.test(a)) a += ` alt="${toXml(f.alt)}"`
    else if (f.alt && /\salt=""/.test(a)) a = a.replace(/\salt=""/, ` alt="${toXml(f.alt)}"`)
    if (f.width > 1 && !/\swidth="/.test(a)) a += ` width="${f.width}"`
    if (f.link && !a.includes(f.link.attr)) a += ` ${f.link.attr}="${toXml(f.link.value)}"`
    return `<img${a}${end}>`
  })
}

/** The pictures' alt text, widths and chart links as written in the editor html, in order. */
function htmlImageFacts(html: string): ImageFact[] {
  return (html.match(/<img\b[^>]*>/g) || []).map((tag) => {
    const w = tag.match(/\swidth="?(\d+(?:\.\d+)?)(?:px)?"?/) || tag.match(/\bwidth:\s*(\d+(?:\.\d+)?)px/)
    const alt = tag.match(/\salt="([^"]*)"/)?.[1] || ''
    const f: ImageFact = { alt: unXml(alt), width: w ? Math.round(Number(w[1])) : 0 }
    for (const l of LINKS) {
      const raw = tag.match(new RegExp(`\\s${l.attr}="([^"]*)"`))?.[1]
      if (raw && l.ok(unXml(raw))) f.link = { attr: l.attr, value: unXml(raw) }
    }
    return f
  })
}

/** html-to-docx writes the page settings (w:sectPr) first in the body; Word's format wants them last. */
export async function sectionLast(bytes: Buffer): Promise<Buffer> {
  const zip = await loadZip(bytes)
  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) return bytes
  const m = docXml.match(/(<w:body>\s*)(<w:sectPr\b[\s\S]*?<\/w:sectPr>)\s*/)
  if (!m || m.index === undefined) return bytes
  const without = docXml.slice(0, m.index) + m[1] + docXml.slice(m.index + m[0].length)
  const end = without.lastIndexOf('</w:body>')
  if (end < 0) return bytes
  zip.file('word/document.xml', without.slice(0, end) + m[2] + without.slice(end))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/** html-to-docx puts alt text only on pic:cNvPr, where Word ignores it. Sets wp:docPr descr (and the width when wrong). */
export async function patchImageFacts(bytes: Buffer, html: string): Promise<Buffer> {
  const want = htmlImageFacts(html)
  if (!want.some((f) => f.alt || f.width || f.link)) return bytes
  const zip = await loadZip(bytes)
  const docXml = await zip.file('word/document.xml')?.async('string')
  if (!docXml) return bytes
  // Pairing is by position: if html-to-docx dropped or added a picture, patch nothing rather than the wrong ones.
  if ((docXml.match(DRAWING) || []).filter(isPicture).length !== want.length) return bytes
  let n = 0
  const patched = docXml.replace(DRAWING, (d) => {
    if (!isPicture(d)) return d
    const f = want[n++]
    if (!f) return d
    if (f.alt) {
      const descr = toXml(f.alt)
      d = d.replace(/<wp:docPr\b([^>]*?)(\/?)>/, (_m, a: string, end: string) =>
        `<wp:docPr${/\bdescr="/.test(a) ? a.replace(/\bdescr="[^"]*"/, `descr="${descr}"`) : `${a} descr="${descr}"`}${end}>`)
    }
    if (f.link) {
      const title = toXml(LINKS.find(l => l.attr === f.link!.attr)!.title + f.link.value)
      d = d.replace(/<wp:docPr\b([^>]*?)(\/?)>/, (_m, a: string, end: string) =>
        `<wp:docPr${/\btitle="/.test(a) ? a.replace(/\btitle="[^"]*"/, `title="${title}"`) : `${a} title="${title}"`}${end}>`)
    }
    const ext = d.match(/<wp:extent\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/)
    if (f.width && ext && Number(ext[1]) > 0) {
      const cx = f.width * EMU_PER_PX
      if (Number(ext[1]) !== cx) {
        const cy = Math.round((Number(ext[2]) * cx) / Number(ext[1]))
        d = d.replace(/(<(?:wp:extent|a:ext)\b[^>]*?)\bcx="\d+"([^>]*?)\bcy="\d+"/g, `$1cx="${cx}"$2cy="${cy}"`)
      }
    }
    return d
  })
  if (patched === docXml) return bytes
  zip.file('word/document.xml', patched)
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/** Editor HTML -> what html-to-docx reads best: highlights as background colors, strike as <del>, page breaks it knows. */
function forDocx(html: string) {
  return html
    .replace(/<mark\b([^>]*)>/g, (_m, attrs: string) => {
      const color = attrs.match(/background-color:\s*([^;"]+)/)?.[1] || attrs.match(/data-color="([^"]+)"/)?.[1] || '#ffff00'
      return `<span style="background-color: ${color}">`
    })
    .replace(/<\/mark>/g, '</span>')
    .replace(/<s>/g, '<del>')
    .replace(/<\/s>/g, '</del>')
    .replace(/<div class="page-break"[^>]*><\/div>/g, '<div class="page-break" style="page-break-after: always;"></div>')
}

export async function docBytes(file: string, html: string): Promise<Buffer> {
  const ext = extOf(file)
  if (ext === 'docx') {
    const { default: htmlToDocx } = await import('@turbodocx/html-to-docx')
    const sections = docxSectionsOut(html)
    const first = sections.setups[0]
    const paper = pageInches(first)
    const tw = (v: number) => Math.round(v * TWIP)
    // html-to-docx turns the <!doctype> line into an empty first paragraph, which Word shows as a blank line at the top.
    const page = wrapHtml(forDocx(sections.html), stem(file)).replace(/^\s*<!doctype[^>]*>\s*/i, '')
    const out = await htmlToDocx(page, null, {
      title: stem(file),
      font: 'Arial',
      fontSize: 22, // half-points: 11pt, the editor's default
      orientation: first.orientation,
      pageSize: { width: tw(paper.w), height: tw(paper.h) },
      margins: { top: tw(first.margins.top), right: tw(first.margins.right), bottom: tw(first.margins.bottom), left: tw(first.margins.left), header: 720, footer: 720, gutter: 0 },
      table: { row: { cantSplit: true } },
      pageBreak: true
    })
    const bytes = Buffer.isBuffer(out) ? out : out instanceof ArrayBuffer ? Buffer.from(out) : Buffer.from(await (out as Blob).arrayBuffer())
    const done = await patchImageFacts(await sectionLast(bytes), html)
    return sections.any ? patchSections(done, sections.setups, sections.color) : done
  }
  if (ext === 'md' || ext === 'markdown') {
    let instructions = ''
    try {
      instructions = mdParts(file, fs.readFileSync(file, 'utf8')).instructions
    } catch { /* new file */ }
    // Front matter stays on line 1 (static-site tools and skill loaders look only there); instructions follow it.
    const { frontMatter, body } = splitFrontMatter(htmlToMarkdown(html))
    return Buffer.from(joinFrontMatter(frontMatter, withInstructions(file, body, instructions)))
  }
  // An existing HTML file keeps its own <head>; only the body is replaced.
  let page = wrapHtml(html, stem(file))
  try {
    const old = fs.readFileSync(file, 'utf8')
    if (/<body[^>]*>[\s\S]*<\/body>/i.test(old)) page = old.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/i, (_m, a, b) => `${a}\n${html}\n${b}`)
  } catch { /* new file */ }
  return Buffer.from(page)
}

/** Where the untouched original of a Word file is kept before the first save that could lose something. */
export const backupPath = (file: string) => path.join(path.dirname(file), `${stem(file)}.original.docx`)

/** What the Word file on disk holds that this editor drops (docxLoss); none when it can't be read as a Word file. */
export async function docxFileLoss(file: string): Promise<string[]> {
  try {
    return await docxLoss(await loadZip(fs.readFileSync(file)))
  } catch {
    return []
  }
}

/** Keeps the untouched Word file beside it, once, when it holds things this editor would drop. Runs before the first save. */
export async function backupDocOriginal(file: string) {
  if (extOf(file) === 'docx' && fs.existsSync(file) && !fs.existsSync(backupPath(file))) {
    // Only when the file on disk holds something this editor drops; once saved here it no longer does, so this runs once.
    try {
      const reasons = await docxLoss(await loadZip(fs.readFileSync(file)))
      if (reasons.length) fs.copyFileSync(file, backupPath(file))
    } catch { /* not a readable docx: nothing worth backing up as Word */ }
  }
}

/** Saves through saveFile, so every write is atomic and keeps a version. */
export async function saveDoc(file: string, html: string) {
  const { saveFile } = await import('../files')
  await saveFile(file, { kind: 'doc', html })
}
