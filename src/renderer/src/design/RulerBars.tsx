import { useLayoutEffect, useState } from 'react'
import { rulerTicks } from './rulers'
import { boardInView } from './tools'

/** How thick each ruler is, in screen px. */
export const RULER = 20

interface Props {
  /** The canvas that scrolls: the rulers run along its top and left edges. */
  scroller: React.RefObject<HTMLDivElement | null>
  zoom: number
  /** Each artboard's drawn element, by id, and the selected artboard (the one in view when nothing else is). */
  boardEls: () => Map<string, HTMLElement>
  selected: string
  /** Changes whenever the artboards may have moved (the design, the zoom, their rows): the rulers measure again. */
  layout: unknown
  starts: number[]
  /** A press on a ruler: the top one makes a horizontal guide (y), the left one a vertical guide (x), on `board`. */
  onPress(e: React.PointerEvent, axis: 'x' | 'y', board: string): void
}

/** Where the artboard in view sits under the rulers: its id, the screen px of its 0 along each ruler, and its size. */
interface Place { board: string; ox: number; oy: number; w: number; h: number; across: number; down: number }

/**
 * The rulers (R25), along the top and left of the canvas: px counted from the top left of the artboard in view (the one
 * under the middle of the canvas), its extent shaded. Pressing one and dragging onto the artboard makes a guide. They
 * draw nothing of the design and are never part of it.
 */
export function Rulers(p: Props) {
  const [at, setAt] = useState<Place | null>(null)
  useLayoutEffect(() => {
    const el = p.scroller.current
    if (!el) return
    const measure = () => {
      const view = el.getBoundingClientRect()
      const drawn = [...p.boardEls()].map(([id, b]) => ({ id, rect: b.getBoundingClientRect() }))
      const id = boardInView(drawn, view, p.selected)
      const r = drawn.find(d => d.id === id)?.rect
      if (!id || !r) return setAt(null)
      const next: Place = { board: id, ox: r.left - view.left, oy: r.top - view.top, w: r.width, h: r.height, across: el.clientWidth, down: el.clientHeight }
      setAt(v => (v && Object.keys(next).every(k => v[k as keyof Place] === next[k as keyof Place]) ? v : next))
    }
    measure()
    el.addEventListener('scroll', measure, { passive: true })
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => {
      el.removeEventListener('scroll', measure)
      watch.disconnect()
    }
  }, [p.zoom, p.selected, p.layout, p.starts])

  if (!at) return null
  const z = p.zoom
  const top = rulerTicks(z, at.ox, 0, at.across)
  const left = rulerTicks(z, at.oy, 0, at.down)
  const label = (v: number) => String(Math.round(v * 100) / 100)
  return (
    <>
      <div className="de-ruler-corner" style={{ width: RULER, height: RULER }} />
      <svg
        className="de-ruler de-ruler-top"
        style={{ left: RULER, width: at.across, height: RULER }}
        width={at.across}
        height={RULER}
        onPointerDown={e => e.button === 0 && p.onPress(e, 'y', at.board)}
      >
        <title>Drag down onto the artboard to add a guide</title>
        <rect className="de-ruler-board" x={at.ox} y={0} width={at.w} height={RULER} />
        {top.map(t => (
          <g key={t.value}>
            <line className="de-ruler-tick" x1={t.at + 0.5} x2={t.at + 0.5} y1={t.major ? 4 : 14} y2={RULER} />
            {t.major && <text className="de-ruler-label" x={t.at + 3} y={10}>{label(t.value)}</text>}
          </g>
        ))}
      </svg>
      <svg
        className="de-ruler de-ruler-left"
        style={{ top: RULER, width: RULER, height: at.down }}
        width={RULER}
        height={at.down}
        onPointerDown={e => e.button === 0 && p.onPress(e, 'x', at.board)}
      >
        <title>Drag across onto the artboard to add a guide</title>
        <rect className="de-ruler-board" x={0} y={at.oy} width={RULER} height={at.h} />
        {left.map(t => (
          <g key={t.value}>
            <line className="de-ruler-tick" y1={t.at + 0.5} y2={t.at + 0.5} x1={t.major ? 4 : 14} x2={RULER} />
            {t.major && <text className="de-ruler-label" transform={`translate(10 ${t.at + 3}) rotate(-90)`} textAnchor="end">{label(t.value)}</text>}
          </g>
        ))}
      </svg>
    </>
  )
}
