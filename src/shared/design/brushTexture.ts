import { grow, type Box } from './geometry'
import { num } from './text'
import type { BrushDef } from './types'

export type BrushTexture = 'bristle' | 'soft-edge'

export function brushTexture(kind?: BrushDef['kind']): BrushTexture | undefined {
  return kind === 'bristle' || kind === 'soft-edge' ? kind : undefined
}

const edgeDisplacement = (size: number): number => Math.min(7, size * 0.14)
const softness = (size: number): number => size * 0.13

/** How far a texture's filter draws past the ink it's given: a soft edge's fade, or bristles' rough edge. */
export const textureMargin = (kind: BrushTexture, size: number): number =>
  kind === 'soft-edge' ? 3 * softness(size) : edgeDisplacement(size) / 2

export function textureExtent(ink: Box, kind: BrushTexture, size: number): Box {
  return grow(ink, textureMargin(kind, size))
}

/** A stable unsigned number from a key: what a layer's id picks its grain and its art variant with. */
export function seedOf(key: string): number {
  let seed = 17
  for (let i = 0; i < key.length; i++) seed = (Math.imul(seed, 31) + key.charCodeAt(i)) >>> 0
  return seed
}

/** A filter over the stroke ink only, in the editable path's own coordinates. */
export function brushTextureFilter(kind: BrushTexture, size: number, ink: Box, seedKey: string, id: string): string {
  const box = textureExtent(ink, kind, size)
  const region = `filterUnits="userSpaceOnUse" x="${num(box.x)}" y="${num(box.y)}" width="${num(box.w)}" height="${num(box.h)}"`
  let body: string
  if (kind === 'soft-edge') {
    body = `<feGaussianBlur stdDeviation="${num(softness(size), 4)}"/>`
  } else {
    // Cap the tooth size in document pixels. Making the footprint wider deposits more
    // independent flecks instead of stretching a fixed number of marks into ribbons.
    const tooth = Math.min(2.6, Math.max(0.65, size * 0.075))
    const along = num(1 / (tooth * 5), 4)
    const across = num(1 / (tooth * 1.45), 4)
    const frequency = ink.w >= ink.h ? `${along} ${across}` : `${across} ${along}`
    const seed = seedOf(seedKey)
    body = `<feTurbulence type="fractalNoise" baseFrequency="${frequency}" numOctaves="2" seed="${seed % 65521}" result="grain"/>`
      + `<feDisplacementMap in="SourceGraphic" in2="grain" scale="${num(edgeDisplacement(size), 4)}" xChannelSelector="R" yChannelSelector="G" result="ink"/>`
      + '<feComponentTransfer in="grain" result="coverage"><feFuncA type="linear" slope="3.5" intercept="-0.96"/></feComponentTransfer>'
      + '<feComposite in="ink" in2="coverage" operator="in"/>'
  }
  return `<filter id="${id}" ${region} color-interpolation-filters="sRGB">${body}</filter>`
}
