import { useCallback, useEffect, useLayoutEffect, useState } from 'react'

/** How far one arrow click moves the strip: about three tabs' worth, never more than most of what shows. */
export function arrowStep(viewport: number): number {
  return Math.max(120, Math.min(420, viewport * 0.75))
}

/** The scrollLeft that brings [left, left + width) fully into a viewport of `viewport` px now scrolled to `scroll`,
 *  keeping `margin` px clear at each end (where the arrows sit). Unchanged when it already shows. */
export function scrollToShow(scroll: number, viewport: number, left: number, width: number, margin = 0): number {
  if (left - margin < scroll) return Math.max(0, left - margin)
  if (left + width + margin > scroll + viewport) return Math.max(0, Math.min(left, left + width + margin - viewport))
  return scroll
}

/** Scroll state for the tab strip: which ends have more to show, arrow scrolling, the wheel turned sideways,
 *  and the active tab kept in view. `activeKey` changes whenever another tab comes to the front. Pass `ref` to the
 *  scrolling box: a callback ref, since the strip mounts later than the shell (after settings load). */
export function useTabScroll(activeKey: unknown, count: number) {
  const [el, ref] = useState<HTMLDivElement | null>(null)
  const [ends, setEnds] = useState({ left: false, right: false })

  const measure = useCallback(() => {
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setEnds(e => (e.left === left && e.right === right ? e : { left, right }))
  }, [el])

  useEffect(() => {
    if (!el) return
    // the wheel over the strip moves it sideways; a trackpad's own sideways swipe still works as is
    const wheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (!d) return
      e.preventDefault()
      el.scrollLeft += e.deltaMode === 1 ? d * 40 : d
    }
    el.addEventListener('wheel', wheel, { passive: false })
    el.addEventListener('scroll', measure, { passive: true })
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('scroll', measure)
      ro.disconnect()
    }
  }, [el, measure])

  // the tab in front is always on screen: after opening a file, Ctrl+Tab, a click in the explorer
  useLayoutEffect(() => {
    if (!el) return
    const tab = el.querySelector<HTMLElement>('.tab.on')
    if (tab) {
      const to = scrollToShow(el.scrollLeft, el.clientWidth, tab.offsetLeft, tab.offsetWidth, 24)
      if (to !== el.scrollLeft) el.scrollTo({ left: to })
    }
    measure()
  }, [el, activeKey, count, measure])

  const scrollBy = useCallback((dir: -1 | 1, smooth = true) => {
    if (el) el.scrollBy({ left: dir * arrowStep(el.clientWidth), behavior: smooth ? 'smooth' : 'auto' })
  }, [el])

  return { ref, canLeft: ends.left, canRight: ends.right, scrollBy }
}
