export interface LookShot { index: number; seconds?: number; suffix: string }

/** Keep an artboard's moments on the same page, so the next request can start at the next artboard. */
export function planLook(
  start: number, count: number, limit: number, moments: (index: number, remaining: number) => number[] | null
): LookShot[] {
  const shots: LookShot[] = []
  for (let index = start; index < start + count && shots.length < limit; index++) {
    const remaining = limit - shots.length
    const times = moments(index, remaining)
    if (!times) {
      shots.push({ index, suffix: '' })
      continue
    }
    if (!times.length || times.length > remaining) break
    const seen = new Map<number, number>()
    for (const seconds of times) {
      const occurrence = (seen.get(seconds) ?? 0) + 1
      seen.set(seconds, occurrence)
      shots.push({ index, seconds, suffix: `-${seconds}s${occurrence > 1 ? `-${occurrence}` : ''}` })
    }
  }
  return shots
}

export function lookContinuation(file: string, last: number, opts: {
  at?: string; frames?: string; count?: string; all?: boolean; width?: string; height?: string; theme?: string; out?: string
}): string {
  const arg = (value: string) => /\s/.test(value) ? `"${value}"` : value
  const parts = ['gdocs', 'look', arg(file), '--from', String(last + 1)]
  if (opts.all) parts.push('--all')
  else if (opts.count && opts.count !== '3') parts.push('--count', arg(opts.count))
  for (const flag of ['at', 'frames', 'width', 'height', 'theme', 'out'] as const) {
    if (opts[flag] !== undefined) parts.push(`--${flag}`, arg(opts[flag]))
  }
  return parts.join(' ')
}
