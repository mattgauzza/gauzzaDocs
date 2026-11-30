const MAJOR_TICK_PX = 60

export function timeScale(duration: number, width: number) {
  const toX = (s: number) => duration > 0 ? s * width / duration : 0
  const toS = (x: number) => width > 0 ? x * duration / width : 0
  const ticks: { s: number; major: boolean; label: string }[] = []
  if (duration <= 0 || width <= 0) return { toX, toS, ticks }

  const minimum = Math.max(1, toS(MAJOR_TICK_PX))
  const decade = 10 ** Math.floor(Math.log10(minimum))
  const majorStep = decade * [1, 2, 5, 10].find(step => step * decade >= minimum)!
  const step = majorStep / 2
  for (let i = 0; i <= Math.floor(duration / step); i++) {
    const s = i * step
    ticks.push({ s, major: i % 2 === 0, label: `${s}s` })
  }
  return { toX, toS, ticks }
}

export function snapTime(s: number, fps: number): number {
  return Math.round(s * fps) / fps
}

export function playheadAt(start: number, startClock: number, now: number, duration: number, loop: boolean) {
  const elapsed = start + Math.max(0, now - startClock) / 1000
  if (duration <= 0) return { s: 0, done: true }
  if (loop) return { s: elapsed % duration, done: false }
  return { s: Math.min(elapsed, duration), done: elapsed >= duration }
}
