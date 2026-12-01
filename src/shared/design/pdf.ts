import { hasEffects } from './effects'
import { brushTexture } from './brushTexture'
import { type FontSource, canEmbedInPdf, faceKey } from './fonts'
import { fin } from './geometry'
import { artboardOf, instanceOverride } from './model'
import { type Downgrade, type RasterPicture, MAX_INSTANCES, MAX_INSTANCE_DEPTH, designToSvg, esc } from './render'
import { cleanText, num as n, textRuns } from './text'
import type { Component, Design, FontRef, Layer, Override, TextLayer } from './types'

// A design as a PDF (Global Constraints: vector, one page per artboard at its own size; blur, shadows and painted
// layers and soft masks as 300 dpi pictures; fonts embedded when their license allows, outlines otherwise). This module plans it and
// writes the page the app prints: every artboard drawn by designToSvg in export mode, live text naming the faces the
// page embeds (gdpdf-1, gdpdf-2, ...), the text it can't embed as outlines, and the planned layers as pictures. The
// app draws the pictures (core/design/export.ts) and prints the page to PDF in a window, where Chromium subsets the
// faces it embeds (R10).

/** Pixels in a 300 dpi picture per CSS pixel (96 to the inch). */
export const PDF_PICTURE_SCALE = 300 / 96
export const RASTER_NOTE = 'Blur, shadows, soft masks and painted layers are pictures at 300 dpi in the PDF.'
/** What the reply says once for each family whose license doesn't allow embedding it. */
export const licenseNote = (family: string): string => `Text in ${family} is drawn as shapes, since its license doesn't allow embedding it.`
/** What the reply says once for each family that isn't installed here (nor packed in the design). */
export const missingNote = (family: string): string => `Text in ${family} is drawn as shapes, since its font isn't installed.`
/** What the reply says once for each family that's installed but whose font file couldn't be read. */
export const unreadableNote = (family: string): string => `Text in ${family} is drawn as shapes, since its font file couldn't be read.`
/** What the reply says when connector labels can't embed the font they're drawn in. */
export const LABELS_NOTE = "Connector labels are drawn as shapes, since their font couldn't be embedded."
/** What the reply says when every text is drawn as shapes, as asked (outlines: true). */
export const SHAPES_NOTE = 'Text is drawn as shapes.'

/** The font connector labels are drawn in: the fallback, at regular weight (as render.ts's labelParts draws them). */
export const labelFont = (fonts: FontSource): FontRef => ({ family: fonts.fallback.family, weight: 400, style: 'normal' })

/** A face the page embeds: a run's font, by pdfFaceKey, under the family the page loads it as. */
export interface PdfFace { key: string; family: string; weight: number; style: string; bytes: Uint8Array }
export interface PdfPlan {
  faces: PdfFace[]
  /** text layers (by id) drawn as outlines: a font of theirs is missing or can't be embedded */
  outlined: Set<string>
  /** layers (by id) drawn as pictures */
  raster: string[]
  /** Pictures containing a soft mask or textured stroke, fitted to the renderer's ink bounds. */
  softRaster: Set<string>
  notes: string[]
}

/** The face a run's font is embedded as, by family, weight, style, PostScript name and packed asset. */
export const pdfFaceKey = (ref: FontRef): string => `${faceKey(ref)}|${typeof ref?.asset === 'string' ? ref.asset : ''}`

const softMask = (l: Layer): boolean =>
  l.type === 'group' && l.clip === true && (l.maskMode === 'luminance' || l.maskMode === 'alpha')

/**
 * What a PDF of these artboards needs: the faces to embed, the text to outline and the layers to draw as pictures, with
 * what the reply says about them. A visible layer with a shadow, blur, paint or a soft mask is a picture (and so is an
 * instance whose component holds one, as instances aren't looked into); a layer inside one needs nothing more. A
 * visible text layer stays live when every run's font is here and `faceBytes` gives bytes whose license allows
 * embedding (canEmbedInPdf); otherwise it's outlined, and the reply says why once per family. Text drawn as outlines
 * anyway (the layer asks for it) needs nothing.
 */
export function pdfPlan(
  design: Design, artboards: string[], fonts: FontSource, faceBytes: (ref: FontRef) => Uint8Array | null
): PdfPlan {
  const faces = new Map<string, PdfFace>()
  const outlined = new Set<string>()
  const raster: string[] = []
  const softRaster = new Set<string>()
  const textured = new Set(design.brushes?.filter(b => brushTexture(b.kind)).map(b => b.id))
  const fitInk = (l: Layer): boolean => softMask(l) || (l.type === 'path' && !!l.brush && textured.has(l.brush))
  const picture = (l: Layer): boolean => hasEffects(l) || l.type === 'paint' || fitInk(l)
  const notes = new Set<string>()
  const comps = new Map<string, Component>()
  for (const c of Array.isArray(design.components) ? design.components : []) if (c && !comps.has(c.id)) comps.set(c.id, c)

  type Overrides = readonly Record<string, Override>[]
  const visible = (layer: Layer, overrides: Overrides): boolean => {
    const over = instanceOverride(overrides, layer.id)?.visible
    return typeof over === 'boolean' ? over : layer.visible !== false
  }
  const nestedOverrides = (overrides: Overrides, layer: Layer & { type: 'instance' }): Overrides =>
    layer.overrides && typeof layer.overrides === 'object' ? [...overrides, layer.overrides] : overrides

  /** A component can have different visible parts in sibling instances. Only cycles on the current path stop a walk. */
  const hasLayer = (root: Layer, test: (layer: Layer) => boolean): boolean => {
    let remaining = MAX_INSTANCES
    const visit = (l: Layer, inside: string[], overrides: Overrides): boolean => {
      if (!l || !visible(l, overrides)) return false
      if (test(l)) return true
      if (l.type === 'group') return l.children?.some(k => visit(k, inside, overrides)) ?? false
      if (l.type !== 'instance' || inside.length >= MAX_INSTANCE_DEPTH || inside.includes(l.component)) return false
      const c = comps.get(l.component)
      return !!c?.root && remaining-- > 0 && visit(c.root, [...inside, c.id], nestedOverrides(overrides, l))
    }
    return visit(root, [], [])
  }

  const text = (l: TextLayer): void => {
    if (l.outlines) return
    const why: string[] = []
    const want: { key: string; ref: FontRef; bytes: Uint8Array }[] = []
    for (const r of textRuns(l)) {
      const ref = r.font
      const family = String(ref?.family ?? '')
      if (fonts.get(ref).missing) {
        why.push(missingNote(family))
        continue
      }
      const bytes = faceBytes(ref)
      if (!bytes) why.push(unreadableNote(family))
      else if (!canEmbedInPdf(bytes)) why.push(licenseNote(family))
      else want.push({ key: pdfFaceKey(ref), ref, bytes })
    }
    if (why.length) {
      outlined.add(l.id)
      for (const w of why) notes.add(w)
      return
    }
    for (const w of want) addFace(w.key, w.ref, w.bytes)
  }
  const addFace = (key: string, ref: FontRef, bytes: Uint8Array): void => {
    if (faces.has(key)) return
    const style = ref.style === 'italic' ? 'italic' : 'normal'
    faces.set(key, { key, family: `gdpdf-${faces.size + 1}`, weight: fin(ref.weight, 400), style, bytes })
  }
  /** A connector's label, drawn in the fallback font: embedded when it may be, else drawn as shapes with a note. */
  const label = (): void => {
    const ref = labelFont(fonts)
    const bytes = faceBytes(ref)
    if (bytes && canEmbedInPdf(bytes)) addFace(pdfFaceKey(ref), ref, bytes)
    else notes.add(LABELS_NOTE)
  }

  let remaining = MAX_INSTANCES
  const visit = (ls: Layer[], inside: string[], overrides: Overrides): void => {
    for (const l of ls) {
      if (!l || typeof l !== 'object' || !visible(l, overrides)) continue
      // a picture is drawn whole: what it holds needs nothing more (nothing in an instance is drawn as a picture)
      if (!inside.length && (picture(l) || (l.type === 'instance' && hasLayer(l, picture)))) {
        raster.push(l.id)
        if (hasLayer(l, fitInk)) softRaster.add(l.id)
        continue
      }
      if (l.type === 'text') text(l)
      else if (l.type === 'connector' && cleanText(String(l.label ?? '')).trim()) label()
      else if (l.type === 'group' && Array.isArray(l.children)) visit(l.children, inside, overrides)
      else if (l.type === 'instance') {
        const c = comps.get(l.component)
        if (c?.root && inside.length < MAX_INSTANCE_DEPTH && !inside.includes(c.id) && remaining-- > 0) {
          visit([c.root], [...inside, c.id], nestedOverrides(overrides, l))
        }
      }
    }
  }
  for (const id of artboards) {
    remaining = MAX_INSTANCES
    visit(artboardOf(design, id).layers, [], [])
  }

  return { faces: [...faces.values()], outlined, raster, softRaster, notes: [...(raster.length ? [RASTER_NOTE] : []), ...notes] }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** Bytes as base64, in node and in the window alike. */
export function base64Of(bytes: Uint8Array): string {
  const B = (globalThis as any).Buffer
  if (B) return B.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  const out: string[] = []
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]]
    out.push(B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)] + (b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]) + (c === undefined ? '=' : B64[c & 63]))
  }
  return out.join('')
}

/** A face as @font-face: its bytes as a data: URL (the page's policy allows fonts from data: only), at its weight and style. */
function fontFace(f: PdfFace): string {
  const otf = f.bytes.length >= 4 && String.fromCharCode(f.bytes[0], f.bytes[1], f.bytes[2], f.bytes[3]) === 'OTTO'
  const [mime, format] = otf ? ['font/otf', 'opentype'] : ['font/ttf', 'truetype']
  return `@font-face { font-family: '${f.family}'; src: url(data:${mime};base64,${base64Of(f.bytes)}) format('${format}'); font-weight: ${n(f.weight, 0)}; font-style: ${f.style} }`
}

export interface PdfHtmlOptions {
  fonts: FontSource
  assets: Record<string, Uint8Array>
  plan: PdfPlan
  /** the pictures drawn for plan.raster, by layer id: a layer without one is drawn as it is */
  images: Map<string, RasterPicture>
  /** the page's title */
  title?: string
  /** each layer a drawing leaves out is added here, with its artboard's name */
  downgrades?: (Downgrade & { artboard: string })[]
}

/**
 * The page a PDF of these artboards is printed from: one `<div class="page p<n>">` per artboard holding its export-mode
 * SVG, on an `@page p<n>` of the artboard's size with no margin, and an `@font-face` per planned face. Live text names
 * those faces; the planned text is outlined (and any run without a face, so nothing falls back to another font); the
 * pictures stand in for their layers. Each artboard's ids start with `p<n>-`, so no url(#id) finds another page's.
 */
export function designPdfHtml(design: Design, artboards: string[], opts: PdfHtmlOptions): string {
  const byKey = new Map(opts.plan.faces.map(f => [f.key, f.family]))
  const fontFamily = (ref: FontRef): string | undefined => byKey.get(pdfFaceKey(ref))
  const css: string[] = opts.plan.faces.map(fontFace)
  css.push(
    'html, body { margin: 0; padding: 0 }',
    '.page { overflow: hidden; break-after: page }',
    '.page:last-child { break-after: auto }',
    '.page > svg { display: block }',
    'svg text { white-space: pre }',
    '* { -webkit-print-color-adjust: exact; print-color-adjust: exact }'
  )
  const pages = artboards.map((id, i) => {
    const board = artboardOf(design, id)
    const p = `p${i + 1}`
    const [w, h] = [n(Math.max(1, fin(board.width, 0))), n(Math.max(1, fin(board.height, 0)))]
    css.push(`@page ${p} { size: ${w}px ${h}px; margin: 0 }`, `.${p} { page: ${p}; width: ${w}px; height: ${h}px }`)
    const left: Downgrade[] = []
    const svg = designToSvg(design, board.id, {
      fonts: opts.fonts, assets: opts.assets, mode: 'export', downgrades: left, idPrefix: `${p}-`, fontFamily,
      outlineLayers: opts.plan.outlined, asImage: opts.images
    })
    for (const d of left) opts.downgrades?.push({ artboard: board.name, ...d })
    return `<div class="page ${p}">${svg}</div>`
  })
  return (
    `<!doctype html><html><head><meta charset="utf-8"><title>${esc(opts.title ?? '')}</title><style>\n${css.join('\n')}\n</style></head><body>` +
    pages.join('') +
    '</body></html>'
  )
}
