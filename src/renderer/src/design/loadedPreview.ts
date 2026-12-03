import { brushLoad } from '../../../shared/design/brushes'
import type { FontSource } from '../../../shared/design/fonts'
import { designToSvg } from '../../../shared/design/render'
import type { BrushDef, Design, Layer } from '../../../shared/design/types'

/** A placeholder ink the drawing is made in, then swapped for the page's text color. */
const INK = '#000001'

/** Whether a brush draws a load: its kind takes one and it has ridges or grooves to show. */
export const isLoaded = (def: BrushDef): boolean => {
  const load = brushLoad(def)
  return !!load && (load.ridges > 0 || load.grooves > 0)
}

/**
 * A loaded brush's preview stroke as an SVG, drawn by the shared renderer as the canvas draws it (its body, then its
 * ridges and grooves), in the page's text color. The drawing is one stroke of `d`, `width` px wide, in a w by h box.
 */
export function loadedPreviewSvg(def: BrushDef, d: string, width: number, w: number, h: number, unique = ''): string {
  const layer = {
    type: 'path', id: 'preview', name: 'preview', visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: w, height: h,
    rotation: 0, scaleX: 1, scaleY: 1, d, fill: null, stroke: { type: 'color', color: INK }, strokeWidth: width, brush: def.id
  } as Layer
  const design: Design = {
    format: 1, id: 'preview', artboards: [{ id: 'preview', name: 'preview', width: w, height: h, background: null, layers: [layer] }],
    components: [], styles: { colors: [], text: [] }, brushes: [def]
  }
  const svg = designToSvg(design, 'preview', { fonts: {} as FontSource, assets: {}, mode: 'raster', size: { width: w, height: h }, editorReference: false, idPrefix: `bp${safe(def.id)}${safe(unique)}-` })
  return svg.split(INK).join('currentColor')
}
const safe = (s: string) => s.replace(/[^\w-]/g, '')
