import type { Design, DesignFile } from '../../../shared/design/types'

/** Bytes the objects of a design take, by design object (designs are never changed in place: every change makes a new one). */
const weights = new WeakMap<Design, number>()

/**
 * About how many bytes a design's objects take: 2 per string character, 8 per number (or boolean), 48 per object or
 * array. Assets aren't counted (undo steps share them). One walk with a stack, remembered per design object.
 */
export function designWeight(d: Design): number {
  const known = weights.get(d)
  if (known !== undefined) return known
  let bytes = 0
  const stack: unknown[] = [d]
  while (stack.length) {
    const v = stack.pop()
    if (typeof v === 'string') bytes += 2 * v.length
    else if (typeof v === 'number' || typeof v === 'boolean') bytes += 8
    else if (v && typeof v === 'object') {
      bytes += 48
      if (Array.isArray(v)) for (const x of v) stack.push(x)
      else for (const k of Object.keys(v)) stack.push((v as Record<string, unknown>)[k])
    }
  }
  weights.set(d, bytes)
  return bytes
}

/** Undo steps kept: at most `most` and about `budget` bytes of designs, the oldest dropped first, the newest always kept. */
export function trimUndo<T extends { file: DesignFile }>(steps: T[], most = 100, budget = 256 * 1024 * 1024): T[] {
  let keep = 0
  let total = 0
  for (let i = steps.length - 1; i >= 0 && keep < most; i--) {
    total += designWeight(steps[i].file.design)
    if (keep > 0 && total > budget) break
    keep++
  }
  return keep >= steps.length ? steps : steps.slice(steps.length - keep)
}

/**
 * A queue that runs jobs one at a time, in the order given: each starts once the one before has settled. The design
 * editor's ops, undo and redo all go through one, so an undo always comes after the commits asked for before it.
 */
export function serial(): <T>(job: () => T | Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(job: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(job)
    tail = run.then(() => {}, () => {})
    return run
  }
}
