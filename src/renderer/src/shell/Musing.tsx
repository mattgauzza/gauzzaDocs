import { useEffect, useState } from 'react'

/**
 * A playful word while something loads ("Unrolling the canvas…"), changing every couple of seconds, so a wait reads
 * as the app working on it rather than stuck. Each kind of wait has its own words; `kind` picks them.
 */
export const MUSINGS = {
  design: ['Unrolling the canvas', 'Mixing the paint', 'Counting pixels', 'Stretching the canvas', 'Sharpening pencils', 'Squinting at it', 'Framing it', 'Developing the film'],
  fonts: ['Kerning', 'Polishing serifs', 'Untangling ligatures', 'Rounding up glyphs', 'Measuring em dashes', 'Hunting for Helvetica', 'Minding the x-height', 'Setting type'],
  pdf: ['Unfolding pages', 'Warming up the press', 'Flattening creases', 'Shuffling pages', 'Smoothing paper', 'Riffling through', 'Lining up margins'],
  history: ['Rewinding', 'Dusting off old drafts', 'Consulting the archives', 'Retracing steps', 'Flipping back', 'Remembering'],
  market: ['Browsing the shelves', 'Window shopping', 'Asking around', 'Checking the catalog', 'Unboxing', 'Scouting']
} as const satisfies Record<string, readonly string[]>

export type MusingKind = keyof typeof MUSINGS

const pick = (words: readonly string[], not?: string) => {
  const from = words.length > 1 ? words.filter(w => w !== not) : words
  return from[Math.floor(Math.random() * from.length)]
}

export function Musing({ kind, every = 2200, className }: { kind: MusingKind; every?: number; className?: string }) {
  const words = MUSINGS[kind]
  const [word, setWord] = useState(() => pick(words))
  useEffect(() => {
    setWord(w => (words.includes(w as never) ? w : pick(words)))
    const t = setInterval(() => setWord(w => pick(words, w)), every)
    return () => clearInterval(t)
  }, [kind, every])
  return (
    <span className={`musing${className ? ` ${className}` : ''}`} role="status" aria-label="Loading">
      <span key={word} className="musing-word">{word}…</span>
    </span>
  )
}
