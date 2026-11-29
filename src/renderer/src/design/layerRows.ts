import type { Layer } from '../../../shared/design/types'

export function rowFlags(layer: Layer): { eye: 'shown' | 'hover'; lock: 'shown' | 'hover' } {
  return { eye: layer.visible ? 'hover' : 'shown', lock: layer.locked ? 'shown' : 'hover' }
}

export function sharedValue<T>(layers: Layer[], read: (layer: Layer) => T): T | 'mixed' | null {
  if (!layers.length) return null
  const first = read(layers[0])
  return layers.every(layer => Object.is(read(layer), first)) ? first : 'mixed'
}

export function opacityEdit(draft: string | null, value: number | 'mixed' | null): number | null {
  if (!draft?.trim() || value === null) return null
  const percent = Number(draft)
  if (!Number.isFinite(percent)) return null
  const next = Math.min(100, Math.max(0, percent)) / 100
  return next === value ? null : next
}
