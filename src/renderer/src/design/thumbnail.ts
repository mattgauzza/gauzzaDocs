import type { FontSource } from '../../../shared/design/fonts'
import { type RenderOptions, designToSvg } from '../../../shared/design/render'
import type { Design } from '../../../shared/design/types'
import { inlineBlobs } from './bitmapTiles'

/** How the editor's canvas draws (its ids, its picture URLs and its kept layer drawings). */
export type CanvasDraw = Pick<RenderOptions, 'idPrefix' | 'imageUrl' | 'reuse'>

/**
 * The SVG of a thumbnail of one artboard, drawn as the canvas draws it: from the canvas's own layer drawings (what
 * changed since it drew is all that's drawn now), with no reference beneath it (a thumbnail shows the design). The
 * canvas names pictures by blob: URLs, which the window that draws thumbnails can't load, so they're turned into data:
 * URLs (fetched once per URL, off this thread). Should one fail, the drawing is made again without the canvas's.
 */
export async function thumbnailSvg(
  design: Design, artboardId: string, draw: CanvasDraw, opts: { fonts: FontSource; assets: Record<string, Uint8Array>; size: { width: number; height: number } },
  inline: (svg: string) => Promise<string> = inlineBlobs
): Promise<string> {
  const base = { fonts: opts.fonts, assets: opts.assets, mode: 'raster' as const, size: opts.size }
  const svg = designToSvg(design, artboardId, { ...base, ...draw, editorReference: false })
  if (!svg.includes('blob:')) return svg
  const out = await inline(svg)
  return out.includes('blob:') ? designToSvg(design, artboardId, { ...base, idPrefix: draw.idPrefix }) : out
}
