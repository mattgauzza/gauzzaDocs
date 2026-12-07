/**
 * What a notice at the bottom left says and how it looks: plain code with no window, so tests drive it. Notice.tsx
 * draws it.
 *  info     gray, the default: something happened
 *  good     green: something the person asked for is done
 *  warn     yellow: done, but with a catch worth reading
 *  problem  red: it didn't happen
 * Warnings and problems glow, then fade, and stay longer.
 */
export type Tone = 'info' | 'good' | 'warn' | 'problem'

/** How a notice is asked for: a tone, or a tone with a short title over the text, or (old callers) how long it stays. */
export type SayHow = Tone | number | { tone?: Tone; title?: string; ms?: number }

export interface NoticeSpec { tone: Tone; title?: string; ms: number }

/** How long each tone stays. Warnings and problems match their glow and fade (.toast.warn, .toast.problem in shell.css). */
export const NOTICE_MS: Record<Tone, number> = { info: 3500, good: 3500, warn: 6000, problem: 6000 }

/**
 * A short title for a problem's message when one of the common kinds says it, so the person sees what went wrong at
 * a glance and reads the details below. Undefined when none fits: the caller's own title, or none.
 */
export function problemTitle(text: string): string | undefined {
  const t = text.toLowerCase()
  if (/megapixel|pixels a side|px per side|too large|too big|too many pixels|\bmb\b.*(limit|at most|over)|(limit|at most|over).*\bmb\b/.test(t))
    return /picture|image|photo|png|jpe?g/.test(t) ? 'Picture too large' : 'File too large'
  if (/no such file|enoent|no longer there|not found/.test(t)) return 'File not found'
  if (/isn't a document|can't open it|can't edit|isn't a picture|damaged/.test(t)) return "Can't open this file"
  if (/changed by someone else|changed on disk/.test(t)) return 'Changed somewhere else'
  if (/being saved by another program|\bebusy\b|in use by another/.test(t)) return 'File is busy'
  if (/permission|eacces|eperm|doesn't allow|read-only|readonly/.test(t)) return 'No permission'
  if (/no space|enospc|disk is full/.test(t)) return 'Disk is full'
  return undefined
}

/** A notice's tone, title and how long it stays, from what the caller asked for. A problem gets a title when its kind says one. */
export function noticeSpec(text: string, how?: SayHow): NoticeSpec {
  const o = typeof how === 'object' ? how : typeof how === 'string' ? { tone: how } : { ms: how }
  const tone = o.tone ?? 'info'
  const title = o.title ?? (tone === 'problem' || tone === 'warn' ? problemTitle(text) : undefined)
  return { tone, ...(title ? { title } : {}), ms: o.ms ?? NOTICE_MS[tone] }
}
