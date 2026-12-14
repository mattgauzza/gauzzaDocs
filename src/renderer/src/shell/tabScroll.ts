import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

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

/** How fast (px per frame, negative is left) the strip scrolls while a dragged tab is held at `x`, for a strip
 *  showing [left, right): nothing in the middle, faster the closer to an end, full speed at or past it. */
export function edgeSpeed(x: number, left: number, right: number, zone = 56, max = 16): number {
  const near = (d: number) => Math.round(max * Math.min(1, Math.max(0, (zone - d) / zone)))
  if (x < left + zone) return -near(x - left)
  if (x > right - zone) return near(right - x)
  return 0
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

  // While a tab is dragged near an end, scroll toward it every frame. dragover keeps firing while the pointer is
  // held still, so it only needs to set the speed; the loop stops when dragover goes quiet (left the strip,
  // dropped) or the strip reaches its end.
  const edge = useRef({ speed: 0, frame: 0, seen: 0 })
  const dragStop = useCallback(() => {
    cancelAnimationFrame(edge.current.frame)
    edge.current.frame = 0
    edge.current.speed = 0
  }, [])
  const dragEdge = useCallback((clientX: number) => {
    if (!el) return
    const r = el.getBoundingClientRect()
    const e = edge.current
    e.speed = edgeSpeed(clientX, r.left, r.right)
    e.seen = performance.now()
    if (!e.speed || e.frame) return
    const step = () => {
      const max = el.scrollWidth - el.clientWidth
      const stuck = (e.speed < 0 && el.scrollLeft <= 0) || (e.speed > 0 && el.scrollLeft >= max)
      if (!e.speed || stuck || performance.now() - e.seen > 200) return dragStop()
      el.scrollLeft += e.speed
      e.frame = requestAnimationFrame(step)
    }
    e.frame = requestAnimationFrame(step)
  }, [el, dragStop])
  useEffect(() => dragStop, [dragStop])

  return { ref, canLeft: ends.left, canRight: ends.right, scrollBy, dragEdge, dragStop }
}
