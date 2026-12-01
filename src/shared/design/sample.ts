/** Top-left origin, one design unit per pixel, with tightly packed RGBA rows. */
export interface SampleRegion { x: number; y: number; width: number; height: number }

export function sampleRegion(params: Record<string, unknown>): SampleRegion {
  const integer = (key: string, min: number, value: unknown) => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value)))
      throw new Error(`${key} must be an integer of at least ${min}.`)
    const n = Number(value)
    if (!Number.isSafeInteger(n) || n < min) throw new Error(`${key} must be an integer of at least ${min}.`)
    return n
  }
  const x = integer('x', 0, params.x)
  const y = integer('y', 0, params.y)
  const width = integer('width', 1, params.width ?? 1)
  const height = integer('height', 1, params.height ?? 1)
  if (width * height > 1_048_576) throw new Error('Sample at most 1,048,576 pixels per request.')
  return { x, y, width, height }
}
