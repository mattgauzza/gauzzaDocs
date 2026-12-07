import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { type NoticeSpec, type SayHow, noticeSpec } from './noticeKind'

export type { SayHow, Tone } from './noticeKind'
export type Say = (msg: ReactNode, how?: SayHow) => void

type Shown = NoticeSpec & { text: ReactNode; n: number }

/**
 * The notice at the bottom left, and `say` to show one (see noticeKind.ts for tones and titles). A new notice
 * replaces the one showing; `n` remounts it, so a problem said twice glows again. Saying '' clears it.
 */
export function useNotice(): [ReactNode, Say] {
  const [shown, setShown] = useState<Shown | null>(null)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const say = useCallback<Say>((msg, how) => {
    window.clearTimeout(timer.current)
    if (msg === '' || msg === null || msg === undefined || msg === false) return setShown(null)
    const spec = noticeSpec(typeof msg === 'string' ? msg : '', how)
    setShown(s => ({ ...spec, text: msg, n: (s?.n ?? 0) + 1 }))
    timer.current = window.setTimeout(() => setShown(null), spec.ms)
  }, [])
  const view = shown && (
    <div key={shown.n} className={`toast ${shown.tone}`} role={shown.tone === 'problem' || shown.tone === 'warn' ? 'alert' : 'status'}>
      {shown.title && <div className="toast-title">{shown.title}</div>}
      <div className={shown.title ? 'toast-body' : undefined}>{shown.text}</div>
    </div>
  )
  return [view, say]
}
