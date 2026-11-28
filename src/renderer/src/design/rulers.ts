// The rulers' ticks (R25): where they fall on the screen and the px they stand for. Pure.

/** Screen px the pointer must travel before a press on a guide moves it, as for a layer move. */
export const GUIDE_DEAD_ZONE = 3

/**
 * Where a guide at `at` goes when dragged from `start` to `now` (artboard px along its axis): by the whole px moved, so a
 * fraction it had survives, as a layer move keeps its own. null while the drag hasn't `started` and the pointer has
 * travelled less than 3 screen px (`travel`): a press with a little jitter changes nothing.
 */
export function guideMoveAt(at: number, start: number, now: number, travel: number, started: boolean): number | null {
  if (!started && travel < GUIDE_DEAD_ZONE) return null
  return Math.round((at + Math.round(now - start)) * 100) / 100 + 0
}

/** A major tick is at least this many screen px from the next. */
const MAJOR_PX = 50
/** Minor ticks show only this far apart or more. */
const MINOR_PX = 8
/** Minor ticks split a major step in this many. */
const SPLIT = 5

/** The smallest of 1, 2 or 5 times a power of ten that comes to at least `px` screen pixels at `zoom`. */
function majorStep(zoom: number, px: number): number {
  const least = px / zoom
  let p = 10 ** Math.floor(Math.log10(least))
  for (;;) {
    for (const m of [1, 2, 5]) if (m * p >= least - 1e-9) return m * p
    p *= 10
  }
}

/** Rounded past the dust of floating point steps (so 0.1 * 3 reads 0.3). */
const clean = (v: number): number => Number(v.toPrecision(12)) + 0

/**
 * The ticks a ruler shows from screen position `from` to `to`, where `origin` is the screen position of the artboard's
 * 0 and `zoom` screen px make one artboard px. Each is its screen position `at`, the px `value` it stands for and
 * whether it's `major` (labeled). Majors fall every 1, 2 or 5 times a power of ten px, the smallest that's at least
 * 50 screen px; minor ticks split each step in five when they're at least 8 screen px apart.
 */
export function rulerTicks(zoom: number, origin: number, from: number, to: number): { at: number; value: number; major: boolean }[] {
  if (!(zoom > 0) || !(to >= from) || ![origin, from, to].every(Number.isFinite)) return []
  const major = majorStep(zoom, MAJOR_PX)
  const split = (major / SPLIT) * zoom >= MINOR_PX ? SPLIT : 1
  const step = major / split
  const first = Math.ceil((from - origin) / zoom / step - 1e-9)
  const last = Math.floor((to - origin) / zoom / step + 1e-9)
  const out: { at: number; value: number; major: boolean }[] = []
  for (let i = first; i <= last; i++) {
    const value = clean(i * step)
    out.push({ at: origin + value * zoom, value, major: i % split === 0 })
  }
  return out
}
