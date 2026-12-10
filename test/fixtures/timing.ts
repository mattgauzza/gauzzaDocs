import assert from 'node:assert/strict'

/**
 * Time limits in stress tests catch work that grows far faster than it should, not a busy machine. A run that
 * misses the limit is tried again, up to `tries` times in all, and the test fails only when every run misses: a slow
 * moment (other test files, a browser eating RAM) passes on the next run, while a real slowdown misses all of them.
 * `measure` runs the work once and returns the milliseconds it counts; its own assertions still fail at once.
 */
export async function bestOf(
  label: string,
  limit: number,
  measure: () => number | Promise<number>,
  tries = 3
): Promise<void> {
  const took: number[] = []
  for (let i = 0; i < tries; i++) {
    const ms = await measure()
    if (ms < limit) return
    took.push(Math.round(ms))
  }
  assert.fail(`${label} missed ${limit} ms on all ${tries} runs: ${took.join(', ')} ms`)
}

/** Wall-clock milliseconds `fn` takes. */
export async function wallMs(fn: () => unknown): Promise<number> {
  const start = performance.now()
  await fn()
  return performance.now() - start
}
