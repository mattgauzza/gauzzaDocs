import { designToSvg, type RenderOptions } from '../shared/design/render'
import type { BrushDef, Design, Layer } from '../shared/design/types'

// The preview picture of a brush pack: one sample stroke per brush on a light ground, each labeled with its name.
// It is drawn with the shared renderer, and everything that could differ between machines is fixed: the stroke, the
// sizes, the ids, and the text, which names the generic sans-serif family and is spaced with a fixed width per letter.

const WIDTH = 600
const ROW = 80
const LABEL_LETTERS = 24
const INK = '#222222'

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1 }
const color = (c: string) => ({ type: 'color' as const, color: c })

// Spacing and size of a letter for laying out the label, whatever fonts this machine has.
const font = {
  unitsPerEm: 1000, ascent: 800, descent: -200,
  layout: (text: string) => {
    const glyphs = [...text].map(ch => ({ advanceWidth: 500, codePoints: [ch.codePointAt(0)!] }))
    return { glyphs, positions: glyphs.map(() => ({ xAdvance: 500 })) }
  }
}
const loaded = { font, family: 'sans-serif' }
const fonts: RenderOptions['fonts'] = { get: () => loaded, fallback: loaded }

const shortName = (name: string): string => {
  const letters = [...name]
  return letters.length > LABEL_LETTERS ? letters.slice(0, LABEL_LETTERS - 3).join('') + '...' : name
}

/** The picture for a pack's brushes: the same S-shaped stroke for each, in the brush, labeled with its name. */
export function brushPreviewSvg(defs: BrushDef[]): string {
  const layers: Layer[] = defs.flatMap((def, i): Layer[] => [
    {
      ...base, id: `label-${i}`, name: def.name, type: 'text', mode: 'point', align: 'left', valign: 'top',
      x: 16, y: i * ROW + 32, width: 190, height: 20,
      runs: [{ text: shortName(def.name), font: { family: 'sans-serif', weight: 400, style: 'normal' }, size: 14, color: color(INK) }]
    },
    {
      ...base, id: `stroke-${i}`, name: def.name, type: 'path', d: 'M0 40C80 0 140 80 200 40S320 0 368 40', brush: def.id,
      x: 216, y: i * ROW, width: 368, height: ROW, fill: null, stroke: color(INK), strokeWidth: 10
    }
  ])
  const design: Design = {
    format: 1, id: 'brush-preview', components: [], styles: { colors: [], text: [] }, brushes: defs.map(d => ({ ...d })),
    artboards: [{ id: 'preview', name: 'Preview', width: WIDTH, height: Math.max(1, defs.length) * ROW, background: color('#f7f7f4'), layers }]
  }
  const svg = designToSvg(design, 'preview', { mode: 'export', assets: {}, fonts, fontFamily: () => 'sans-serif' })
  // The renderer quotes a family as a name; here it is the generic family, so it is written bare.
  return svg.replaceAll('font-family="&apos;sans-serif&apos;"', 'font-family="sans-serif"')
}
