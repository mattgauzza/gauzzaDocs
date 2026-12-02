/**
 * While the person is looking somewhere, agents don't move the page. Clicking a comment or scrolling by hand holds
 * the page still for a few seconds (each scroll starts the wait again); edits agents make meanwhile still flash, but
 * the page stays where it is.
 */
export const HOLD_MS = 10_000
let until = 0

/** Keeps automatic scrolling off for `ms` from now (never shortens a longer hold). */
export const holdScroll = (ms = HOLD_MS, now = Date.now()) => {
  until = Math.max(until, now + ms)
}
/** True while agents' changes must not scroll the page. */
export const scrollHeld = (now = Date.now()) => now < until

const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End'])

/** Is this event the person scrolling? Wheel, touch, scroll keys, or a press on a scrollbar. */
export function isManualScroll(e: Event): boolean {
  if (e.type === 'wheel' || e.type === 'touchmove') return true
  if (e.type === 'keydown') {
    const k = e as KeyboardEvent
    const el = k.target as HTMLElement | null
    const typing = !!el?.closest?.('input, textarea, [contenteditable="true"], .cm-content')
    return SCROLL_KEYS.has(k.key) || (k.key === ' ' && !typing)
  }
  if (e.type === 'mousedown') {
    // A press past an element's content box is on its scrollbar.
    const m = e as MouseEvent
    const el = m.target as HTMLElement | null
    if (!el || el.nodeType !== 1 || !(el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) return false
    const r = el.getBoundingClientRect()
    return m.clientX - r.left >= el.clientLeft + el.clientWidth || m.clientY - r.top >= el.clientTop + el.clientHeight
  }
  return false
}

if (typeof window !== 'undefined') {
  const onInput = (e: Event) => isManualScroll(e) && holdScroll()
  for (const type of ['wheel', 'touchmove', 'keydown', 'mousedown']) window.addEventListener(type, onInput, { capture: true, passive: true })
}
