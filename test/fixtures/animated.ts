import { newDesign } from '../../src/shared/design/model'
import type { Design, Layer } from '../../src/shared/design/types'

const base = {
  visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: 100, height: 30,
  rotation: 0, scaleX: 1, scaleY: 1
} as const

export function animatedDesign(): Design {
  const design = newDesign('instagram')
  const board = design.artboards[0]
  board.animation = { duration: 4, fps: 30, loop: false }
  const layers: Layer[] = [
    {
      ...base, id: 'title', name: 'Title', type: 'text', mode: 'box', align: 'left', valign: 'top',
      runs: [{ text: 'Hello big world', font: { family: 'Liberation Sans', weight: 400, style: 'normal' }, size: 12 }],
      timing: { text: { by: 'word', effect: 'fade', stagger: 0.2, length: 0.4 } }
    },
    {
      ...base, id: 'box', name: 'Box', type: 'rect', fill: { type: 'color', color: '#ff0000' },
      timing: { tracks: [
        { prop: 'x', keys: [{ at: 0, value: 0, ease: 'linear' }, { at: 4, value: 40 }] },
        { prop: 'opacity', keys: [{ at: 0, value: 1 }, { at: 4, value: 0.5 }] }
      ] }
    }
  ]
  board.layers = layers
  return design
}
