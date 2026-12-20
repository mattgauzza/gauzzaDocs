import type { Stroke } from '../../../shared/design/marks'

/** The long side of the picture a marked-up comment carries, in px (and never more than twice the artboard's size). */
const SIDE = 1400
export function markPictureSize(width: number, height: number): { width: number; height: number; scale: number } {
  const scale = Math.min(2, SIDE / Math.max(width, height, 1))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), scale }
}

/** An artboard's PNG with the strokes drawn over it, as the canvas shows them, so an agent can see what was marked. */
export async function markPicture(png: Uint8Array, strokes: Stroke[], size: { width: number; height: number; scale: number }): Promise<File> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }))
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  try {
    const c = canvas.getContext('2d')
    if (!c) throw new Error('Could not draw the marked-up picture')
    c.drawImage(bitmap, 0, 0, size.width, size.height)
    c.lineCap = c.lineJoin = 'round'
    const line = Math.max(4, Math.max(size.width, size.height) / 220)
    for (const [color, width] of [['#ffffff', line * 1.8], ['#e5252a', line]] as const) {
      c.strokeStyle = color
      c.lineWidth = width
      for (const stroke of strokes) {
        c.beginPath()
        stroke.forEach(([x, y], i) => (i ? c.lineTo(x * size.scale, y * size.scale) : c.moveTo(x * size.scale, y * size.scale)))
        c.stroke()
      }
    }
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('Could not draw the marked-up picture')
    return new File([blob], 'markup.png', { type: 'image/png' })
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}
