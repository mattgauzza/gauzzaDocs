import { useEffect, useMemo, useRef, useState } from 'react'
import type { FontSource } from '../../../shared/design/fonts'
import { type Box, type Point, boundsOf, fin } from '../../../shared/design/geometry'
import { type RenderOptions, designToSvg } from '../../../shared/design/render'
import type { Artboard, Design, DesignFile, Layer, Paint } from '../../../shared/design/types'
import { applyDesignOp } from '../../../shared/ops/design'
import { writeProps } from '../../../shared/ops/designLayers'
import type { AgentOp } from '../../../shared/types'
import {
  HANDLES, type Handle, type Matrix, type Placed, apply, corners, deltaIn, handleCursor, handlePoints, hitTest, inside, invert, marquee, multiply, ownMatrix,
  placeAll, resizeBox, resizeProps, rotateHandle, rotationFor
} from './selection'
import { type Guide, dragGuides, snapBox, snapPoint, snapTargets } from './snap'
import { type Tool, handlesFor, parentSpace, shapeFromDrag } from './tools'

/** What's selected: layers on one artboard, and the group a double-click entered (clicks pick inside it). */
export interface Sel { board: string; ids: string[]; scope: string | null }
/** An artboard as the renderer drew it. */
export interface Drawn { a: Artboard; svg: string; error?: string }

interface Props {
  file: DesignFile
  fonts: FontSource
  /** How this editor draws: its own id prefix and picture URLs (RenderOptions idPrefix and imageUrl). */
  draw: Pick<RenderOptions, 'idPrefix' | 'imageUrl'>
  boards: Drawn[]
  zoom: number
  /** Hidden until the first fit, so nothing jumps. */
  ready: boolean
  pad: number
  gap: number
  sel: Sel
  /** Layers (or artboards) an agent just changed, flashed in its color. */
  flash: { ids: string[]; n: number } | null
  /** Bumped to scroll the selection into view. */
  reveal: number
  active: boolean
  /** View > Snap to layers: moves and resizes catch on the artboard and other layers (Ctrl held skips it). */
  snap: boolean
  /** The tool in hand: select (the default) or one that draws, connects, picks a color or pans. */
  tool: Tool
  /** Asks for another tool (every shape drawn returns to select). */
  onTool(tool: Tool): void
  /** Shows the person a short message. */
  onSay(message: string): void
  scroller: React.RefObject<HTMLDivElement | null>
  onSelect(sel: Sel): void
  /** Applies ops the person made on one artboard as one undo step; settles once they're in. */
  onOps(board: string, ops: AgentOp[]): Promise<unknown>
}

/** Screen pixels around the pointer that still count as on a layer (thin lines). */
const REACH = 4
const HANDLE = 8
/** Screen pixels within which a drag catches on a snap line. */
const SNAP = 6
const pts = (ps: Point[], z: number) => ps.map(p => `${p[0] * z},${p[1] * z}`).join(' ')

/**
 * The design as it would be with `set` given these props on these layers, written by the op's own code
 * (designLayers.writeProps), so a drag's preview is exactly what its op will make: point text turned box text and
 * rewrapped, say. Only those layers (copied) and the groups holding them are new objects, so it's cheap enough for every
 * frame. null when the op would refuse.
 */
function edited(file: DesignFile, fonts: FontSource, board: string, edits: Map<string, Record<string, unknown>>): Design | null {
  const design = file.design
  const at = design.artboards.find(a => a.id === board)
  if (!at) return null
  const doc = { design, assets: file.assets, services: { fonts } }
  const go = (list: Layer[]): Layer[] => {
    let changed = false
    const out = list.map(l => {
      const props = edits.get(l.id)
      if (props) {
        const copy = structuredClone(l)
        writeProps(doc, at, copy, props)
        changed = true
        return copy
      }
      if (l.type === 'group') {
        const kids = go(l.children)
        if (kids !== l.children) {
          changed = true
          return { ...l, children: kids }
        }
      }
      return l
    })
    return changed ? out : list
  }
  try {
    return { ...design, artboards: design.artboards.map(a => (a === at ? { ...a, layers: go(a.layers) } : a)) }
  } catch {
    return null
  }
}

/** A move's props for one layer: its new x and y, only those that change. */
function moveProps(l: Layer, [dx, dy]: Point): Record<string, number> {
  const props: Record<string, number> = {}
  if (dx) props.x = fin(l.x, 0) + dx
  if (dy) props.y = fin(l.y, 0) + dy
  return props
}

/** The layers a fill can be set on (and so can be picked from). */
const FILLED = ['rect', 'ellipse', 'path', 'text']
const CONNECT_HINT = 'Drop on another layer to connect them.'
const PICK_HINT = 'Select a layer first, then pick its color from another.'

/** The ids an add op's result names. */
const idsOf = (r: unknown): string[] => {
  const ids = (r as { ids?: unknown } | null)?.ids
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []
}

/** The outline of a shape `shapeFromDrag` drew, on the artboard (through `m`, the group it goes into, if any). */
function outline(shape: { type: string; props: Record<string, unknown> }, m: Matrix | null): Point[] {
  const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(k => Number(shape.props[k]))
  const map = (q: Point): Point => (m ? apply(m, q) : q)
  if (shape.type === 'line') return shape.props.scaleY === -1 ? [map([x, y + h]), map([x + w, y])] : [map([x, y]), map([x + w, y + h])]
  if (shape.type === 'ellipse') {
    return Array.from({ length: 48 }, (_, i) => {
      const t = (i / 48) * 2 * Math.PI
      return map([x + w / 2 + (w / 2) * Math.cos(t), y + h / 2 + (h / 2) * Math.sin(t)])
    })
  }
  return [map([x, y]), map([x + w, y]), map([x + w, y + h]), map([x, y + h])]
}

/** A drag's preview: the design as its op will make it, the artboard it changes, and which drag set it. */
interface Preview { board: string; design: Design; n: number }

/**
 * The design editor's canvas: every artboard side by side, each drawn by designToSvg (raster), with the selection,
 * handles and agent flashes drawn over it. Click selects (Shift adds), dragging moves, the eight handles resize (Shift
 * keeps the shape), dragging empty canvas draws a marquee, a double-click enters a group, and Space-drag or the middle
 * button pans. A drag shows as a preview and becomes one op when the pointer is released, so it's one undo step.
 */
export function Canvas(p: Props) {
  const pr = useRef(p)
  pr.current = p
  const z = p.zoom
  const rowRef = useRef<HTMLDivElement>(null)
  const boardEls = useRef(new Map<string, HTMLDivElement>())
  /** The design while a drag is under way (until its op is in). */
  const [preview, setPreview] = useState<Preview | null>(null)
  /** Drags so far, numbering each one's preview. */
  const drags = useRef(0)
  /** Ends the drag under way without applying it. */
  const stopDrag = useRef<(() => void) | null>(null)
  /** A preview waiting for the next frame: each one redraws a whole artboard, so a drag draws at most one a frame. */
  const pending = useRef<{ n: number; board: string; build: () => Design | null } | null>(null)
  const frame = useRef(0)
  const [box, setBox] = useState<Box | null>(null)
  /** The snap guides of the drag under way. */
  const [guides, setGuides] = useState<{ board: string; lines: Guide[] } | null>(null)
  /** The shape a drawing tool is drawing, as an outline on its artboard. */
  const [draft, setDraft] = useState<{ board: string; pts: Point[]; closed: boolean } | null>(null)
  /** The connector being dragged out: where it starts, the pointer, and the layer it would join. */
  const [link, setLink] = useState<{ board: string; from: Point; to: Point; target: Placed | null } | null>(null)
  const [space, setSpace] = useState(false)
  const spaceRef = useRef(false)
  const [panning, setPanning] = useState(false)

  const design = preview?.design ?? p.file.design
  /** Each artboard's layers by id, where they're drawn (following a drag). */
  const placedBy = useMemo(() => {
    const m = new Map<string, Map<string, Placed>>()
    for (const a of design.artboards) m.set(a.id, new Map(placeAll(a.layers, a).map(x => [x.layer.id, x])))
    return m
  }, [design])
  const previewSvg = useMemo(
    () => (preview ? designToSvg(preview.design, preview.board, { ...p.draw, fonts: p.fonts, assets: p.file.assets, mode: 'raster' }) : ''),
    [preview]
  )

  /** Placed layers on the design as committed (what a new drag starts from). */
  const committed = (board: string): Map<string, Placed> => {
    const a = pr.current.file.design.artboards.find(x => x.id === board)
    return new Map(a ? placeAll(a.layers, a).map(x => [x.layer.id, x]) : [])
  }
  const boardOf = (id: string): Artboard | undefined => pr.current.file.design.artboards.find(a => a.id === id)
  const boardAt = (cx: number, cy: number): string | null => {
    for (const [id, el] of boardEls.current) {
      const r = el.getBoundingClientRect()
      if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return id
    }
    return null
  }
  const toBoard = (id: string, cx: number, cy: number): Point => {
    const r = boardEls.current.get(id)?.getBoundingClientRect()
    const k = pr.current.zoom
    return r ? [(cx - r.left) / k, (cy - r.top) / k] : [0, 0]
  }
  const parentOf = (placed: Map<string, Placed>, id: string): string | null => placed.get(id)?.ancestors.at(-1)?.id ?? null

  // ---------- drags: one at a time, previewed once a frame, applied on release, dropped on cancel ----------
  /** Draws the preview waiting for a frame now. */
  const drawPending = () => {
    cancelAnimationFrame(frame.current)
    frame.current = 0
    const job = pending.current
    pending.current = null
    const design = job?.build()
    if (job && design) setPreview({ board: job.board, design, n: job.n })
  }
  /** Shows drag n's preview of `board` on the next frame (the newest asked for wins). */
  const showPreview = (n: number, board: string, build: () => Design | null) => {
    pending.current = { n, board, build }
    if (!frame.current) frame.current = requestAnimationFrame(drawPending)
  }
  /** Drops drag n's preview, and only its own: a newer drag's stays. */
  const dropPreview = (n: number) => {
    if (pending.current?.n === n) {
      pending.current = null
      cancelAnimationFrame(frame.current)
      frame.current = 0
    }
    setPreview(v => (v && v.n === n ? null : v))
  }
  /**
   * Window listeners for one drag. `up` runs when the pointer is released; `abort` when the drag ends any other way:
   * pointercancel, Escape, the window losing focus, a release that never arrived (a move with no button down), or the
   * canvas going away. Either way the listeners go. A new drag aborts one still under way.
   */
  const track = (move: (e: PointerEvent) => void, up: (e: PointerEvent) => void, abort: () => void) => {
    stopDrag.current?.()
    const off = () => {
      setDraft(null)
      setLink(null)
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', u)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', stop)
      if (stopDrag.current === stop) stopDrag.current = null
    }
    const stop = () => {
      off()
      setGuides(null)
      abort()
    }
    const mv = (e: PointerEvent) => (e.buttons === 0 ? stop() : move(e))
    const u = (e: PointerEvent) => {
      off()
      setGuides(null)
      up(e)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // this Escape is the drag's: the editor doesn't also clear the selection
      e.preventDefault()
      e.stopImmediatePropagation()
      stop()
    }
    window.addEventListener('pointermove', mv)
    window.addEventListener('pointerup', u)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', stop)
    stopDrag.current = stop
  }
  useEffect(
    () => () => {
      stopDrag.current?.()
      cancelAnimationFrame(frame.current)
    },
    []
  )

  // Space held over the canvas turns a drag into a pan (in a field or on a button it keeps typing or pressing).
  useEffect(() => {
    if (!p.active) return
    const elsewhere = (e: KeyboardEvent) => {
      const t = e.target as Node | null
      return !!t && t !== document.body && !pr.current.scroller.current?.contains(t)
    }
    const set = (on: boolean) => {
      spaceRef.current = on
      setSpace(on)
    }
    const down = (e: KeyboardEvent) => {
      if (e.key !== ' ' || elsewhere(e)) return
      e.preventDefault()
      if (!e.repeat) set(true)
    }
    const up = (e: KeyboardEvent) => e.key === ' ' && set(false)
    const blur = () => set(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
      set(false)
    }
  }, [p.active])

  // A comment clicked (or anything else that bumps reveal): bring the selection into view.
  useEffect(() => {
    if (!p.reveal) return
    const el = rowRef.current?.querySelector('.de-sel')
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [p.reveal])

  const pan = (e: React.PointerEvent) => {
    const s = pr.current.scroller.current
    if (!s) return
    e.preventDefault()
    const [x0, y0] = [s.scrollLeft, s.scrollTop]
    setPanning(true)
    track(
      ev => {
        s.scrollLeft = x0 - (ev.clientX - e.clientX)
        s.scrollTop = y0 - (ev.clientY - e.clientY)
      },
      () => setPanning(false),
      () => {
        s.scrollLeft = x0
        s.scrollTop = y0
        setPanning(false)
      }
    )
  }

  const startMove = (e: React.PointerEvent, board: string, ids: string[]): boolean => {
    const placed = committed(board)
    // a layer inside a group that's moving moves with it; locked layers stay
    const movers = ids.map(id => placed.get(id)).filter((x): x is Placed => !!x && !x.locked && !x.ancestors.some(a => ids.includes(a.id)))
    if (!movers.length) return false
    e.preventDefault()
    const n = ++drags.current
    const start = toBoard(board, e.clientX, e.clientY)
    let deltas: Point[] | null = null
    const edits = (ds: Point[]) => new Map(movers.map((m, i) => [m.layer.id, moveProps(m.layer, ds[i])]))
    // what the moving layers catch on, and where they sit as a whole (as drawn) when the drag starts
    const b = boardOf(board)
    const targets = b ? snapTargets(b, new Set(movers.map(m => m.layer.id))) : null
    const held = boundsOf(movers.flatMap(m => corners(m)))
    track(
      ev => {
        if (!deltas && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        let now = toBoard(board, ev.clientX, ev.clientY)
        let fine = false
        if (targets && pr.current.snap && !ev.ctrlKey) {
          const r = snapBox({ ...held, x: held.x + now[0] - start[0], y: held.y + now[1] - start[1] }, targets, SNAP / pr.current.zoom)
          setGuides(r.guides.length ? { board, lines: r.guides } : null)
          // the axis that caught moves exactly onto the line; the other keeps moving in whole pixels
          fine = r.guides.length > 0
          now = [r.guides.some(g => g.axis === 'x') ? now[0] + r.dx : start[0] + Math.round(now[0] - start[0]),
            r.guides.some(g => g.axis === 'y') ? now[1] + r.dy : start[1] + Math.round(now[1] - start[1])]
        } else setGuides(null)
        // in each layer's own parent space, so a layer inside a turned group follows the pointer
        const ds = movers.map(m => deltaIn(m.outer, start, now).map(fine ? v => Math.round(v * 100) / 100 : Math.round) as Point)
        deltas = ds
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, edits(ds)))
      },
      () => {
        drawPending()
        const ops: AgentOp[] = deltas
          ? [...edits(deltas)].filter(([, props]) => Object.keys(props).length).map(([layer, props]) => ({ op: 'set', layer, props }))
          : []
        if (!ops.length) return dropPreview(n)
        // the preview stays until the op is in, so the layer never jumps back for a frame
        void pr.current.onOps(board, ops).finally(() => dropPreview(n))
      },
      () => dropPreview(n)
    )
    return true
  }

  const startResize = (e: React.PointerEvent, board: string, target: Placed, k: Handle) => {
    e.stopPropagation()
    if (e.button !== 0) return
    e.preventDefault()
    const inv = invert(target.outer)
    if (!inv) return
    const l = target.layer
    const n = ++drags.current
    const start = toBoard(board, e.clientX, e.clientY)
    const from = apply(inv, start)
    // the dragged handle's snap: where it sits, and what it catches on (a side handle only moves one way)
    const grip = handlePoints(target)[k]
    const b = boardOf(board)
    const targets = b ? snapTargets(b, new Set([l.id])) : null
    const held = boundsOf(corners(target))
    const onX = k.includes('e') || k.includes('w')
    const onY = k.includes('n') || k.includes('s')
    // only what changed (the undo step names it: "set width on Logo"); point text becomes box text at the new size
    let props: Record<string, unknown> = {}
    track(
      ev => {
        let now = toBoard(board, ev.clientX, ev.clientY)
        const live = targets && pr.current.snap && !ev.ctrlKey ? targets : null
        if (live) {
          const at: Point = [grip[0] + now[0] - start[0], grip[1] + now[1] - start[1]]
          const r = snapPoint(at, live, SNAP / pr.current.zoom, held)
          const gx = onX && r.guides.some(g => g.axis === 'x')
          const gy = onY && r.guides.some(g => g.axis === 'y')
          now = [now[0] + (gx ? r.pt[0] - at[0] : 0), now[1] + (gy ? r.pt[1] - at[1] : 0)]
        }
        const nb = resizeBox(l, k, from, apply(inv, now), ev.shiftKey)
        // guides come from the shape as it will be drawn, and only for lines it touches (Shift can pull the handle off)
        if (live) {
          const after: Placed = { ...target, matrix: multiply(target.outer, ownMatrix({ ...l, x: nb.x, y: nb.y, width: nb.w, height: nb.h })), box: nb }
          const lines = dragGuides(handlePoints(after)[k], { x: onX, y: onY }, boundsOf(corners(after)), live)
          setGuides(lines.length ? { board, lines } : null)
        } else setGuides(null)
        const next = resizeProps(l, nb)
        props = next
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, new Map([[l.id, next]])))
      },
      () => {
        drawPending()
        if (!Object.keys(props).length) return dropPreview(n)
        void pr.current.onOps(board, [{ op: 'set', layer: l.id, props }]).finally(() => dropPreview(n))
      },
      () => dropPreview(n)
    )
  }

  const startRotate = (e: React.PointerEvent, board: string, target: Placed) => {
    e.stopPropagation()
    if (e.button !== 0) return
    e.preventDefault()
    const l = target.layer
    const n = ++drags.current
    const from = toBoard(board, e.clientX, e.clientY)
    let rotation: number | null = null
    track(
      ev => {
        const r = rotationFor(target, from, toBoard(board, ev.clientX, ev.clientY), ev.shiftKey)
        rotation = r
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, new Map([[l.id, { rotation: r }]])))
      },
      () => {
        drawPending()
        if (rotation === null || rotation === fin(l.rotation, 0)) return dropPreview(n)
        void pr.current.onOps(board, [{ op: 'set', layer: l.id, props: { rotation } }]).finally(() => dropPreview(n))
      },
      () => dropPreview(n)
    )
  }

  /** `before`: the selection a cancelled marquee goes back to. */
  const startMarquee = (e: React.PointerEvent, board: string, scope: string | null, base: string[], before: Sel) => {
    const row = rowRef.current
    const b = boardOf(board)
    if (!row || !b) return
    e.preventDefault()
    const a = toBoard(board, e.clientX, e.clientY)
    let moved = false
    let last = base.join('\n')
    track(
      ev => {
        if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        moved = true
        const r = row.getBoundingClientRect()
        setBox({ x: Math.min(e.clientX, ev.clientX) - r.left, y: Math.min(e.clientY, ev.clientY) - r.top, w: Math.abs(ev.clientX - e.clientX), h: Math.abs(ev.clientY - e.clientY) })
        const c = toBoard(board, ev.clientX, ev.clientY)
        const rect = { x: Math.min(a[0], c[0]), y: Math.min(a[1], c[1]), w: Math.abs(c[0] - a[0]), h: Math.abs(c[1] - a[1]) }
        const ids = [...new Set([...base, ...marquee(b, rect, scope).map(l => l.id)])]
        if (ids.join('\n') === last) return
        last = ids.join('\n')
        pr.current.onSelect({ board, ids, scope })
      },
      () => setBox(null),
      () => {
        setBox(null)
        pr.current.onSelect(before)
      }
    )
  }

  /** Drawing a rectangle, ellipse or line: the outline follows the drag, and release adds it as one layer. */
  const startDraw = (e: React.PointerEvent, board: string, kind: 'rect' | 'ellipse' | 'line') => {
    const b = boardOf(board)
    if (!b) return
    e.preventDefault()
    const P = pr.current
    // it goes into the group that was entered, with its box in that group's space
    const scope = board === P.sel.board ? P.sel.scope : null
    const { parent, matrix: m, toParent } = parentSpace(scope ? committed(board).get(scope) : undefined)
    const n = ++drags.current
    const addOf = (s: { type: string; props: Record<string, unknown> }): AgentOp => ({ op: 'add', type: s.type, props: s.props, ...(parent ? { parent } : {}) })
    // The preview is the design as the add op itself makes it (applied to a copy), one at a time, the newest asked for last.
    let over = false
    let busy = false
    let queued: AgentOp | null = null
    const render = async (op: AgentOp): Promise<void> => {
      busy = true
      try {
        const r = await applyDesignOp(pr.current.file, { ...op, artboard: board }, { fonts: pr.current.fonts })
        const d = r.file?.design
        if (d && !over) showPreview(n, board, () => d)
      } catch {
        // nothing to draw: the add says why when it's applied
      }
      busy = false
      const next = queued
      queued = null
      if (next && !over) void render(next)
    }
    const request = (op: AgentOp) => {
      if (busy) queued = op
      else void render(op)
    }
    const targets = snapTargets(b, new Set())
    const catches = (ev: { ctrlKey: boolean }) => pr.current.snap && !ev.ctrlKey
    const tol = () => SNAP / pr.current.zoom
    const raw = toBoard(board, e.clientX, e.clientY)
    const first = catches(e) ? snapPoint(raw, targets, tol()).pt : raw
    let shape: { type: string; props: Record<string, unknown> } | null = null
    track(
      ev => {
        if (!shape && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        let now = toBoard(board, ev.clientX, ev.clientY)
        if (catches(ev)) now = snapPoint(now, targets, tol()).pt
        shape = shapeFromDrag(kind, first, now, { shift: ev.shiftKey, alt: ev.altKey }, toParent)
        const pts = outline(shape, m)
        setDraft({ board, pts, closed: kind !== 'line' })
        request(addOf(shape))
        if (!catches(ev)) return setGuides(null)
        // guides for the ends dragged (the corner of the drawn shape nearest each), and only where it sits on a line
        const span = boundsOf(pts)
        const ends: Point[] = kind === 'line' ? pts : [[span.x, span.y], [span.x + span.w, span.y], [span.x + span.w, span.y + span.h], [span.x, span.y + span.h]]
        const nearest = (to: Point) => ends.reduce((a, c) => (Math.hypot(c[0] - to[0], c[1] - to[1]) < Math.hypot(a[0] - to[0], a[1] - to[1]) ? c : a))
        const lines = [first, now].flatMap(q => dragGuides(nearest(q), { x: true, y: true }, span, targets))
        setGuides(lines.length ? { board, lines } : null)
      },
      () => {
        const drawn = shape ?? shapeFromDrag(kind, raw, raw, { shift: false, alt: false }, toParent)
        over = true
        P.onTool('select')
        // the preview stays until the op is in, so the shape never blinks out for a frame
        void pr.current.onOps(board, [addOf(drawn)]).then(r => {
          const ids = idsOf(r)
          if (ids.length) pr.current.onSelect({ board, ids, scope: parent })
        }).finally(() => dropPreview(n))
      },
      () => {
        over = true
        dropPreview(n)
      }
    )
  }

  /** The connector tool: press on a layer, drag, release on another to join them. */
  const startConnect = (e: React.PointerEvent, board: string) => {
    const b = boardOf(board)
    if (!b) return
    e.preventDefault()
    const P = pr.current
    const scope = board === P.sel.board ? P.sel.scope : null
    const placed = committed(board)
    const pick = (cx: number, cy: number): Placed | null => {
      const h = hitTest(b, toBoard(board, cx, cy), { scope, tolerance: REACH / pr.current.zoom })
      const at = h && h.type !== 'connector' ? placed.get(h.id) : undefined
      return at ?? null
    }
    const from = pick(e.clientX, e.clientY)
    const centre = (q: Placed): Point => apply(q.matrix, [q.box.x + q.box.w / 2, q.box.y + q.box.h / 2])
    track(
      ev => {
        if (!from) return
        const t = pick(ev.clientX, ev.clientY)
        setLink({ board, from: centre(from), to: toBoard(board, ev.clientX, ev.clientY), target: t && t.layer.id !== from.layer.id ? t : null })
      },
      ev => {
        const to = pick(ev.clientX, ev.clientY)
        if (!from || !to || to.layer.id === from.layer.id) return pr.current.onSay(CONNECT_HINT)
        P.onTool('select')
        const op: AgentOp = { op: 'add', type: 'connector', props: { from: from.layer.id, to: to.layer.id, route: 'orthogonal', arrow: 'end' } }
        void pr.current.onOps(board, [op]).then(r => {
          const ids = idsOf(r)
          if (ids.length) pr.current.onSelect({ board, ids, scope: null })
        })
      },
      () => {}
    )
  }

  /** The eyedropper: the selected layers take the fill of the topmost layer under the pointer, as one change. */
  const eyedrop = (e: React.PointerEvent, board: string) => {
    const P = pr.current
    e.preventDefault()
    const ids = P.sel.ids
    if (!ids.length) return P.onSay(PICK_HINT)
    const b = boardOf(board)
    if (!b || !boardAt(e.clientX, e.clientY)) return
    const pt = toBoard(board, e.clientX, e.clientY)
    const reach = REACH / P.zoom
    // the layer itself, not the group holding it
    let hit = hitTest(b, pt, { tolerance: reach })
    while (hit?.type === 'group') {
      const inner = hitTest(b, pt, { scope: hit.id, tolerance: reach })
      if (!inner || inner.id === hit.id) break
      hit = inner
    }
    const fill = (hit as { fill?: Paint | null } | null)?.fill ?? (hit?.type === 'text' ? hit.runs[0]?.color : null)
    if (!hit || !fill) return P.onSay(hit ? 'That layer has no fill to pick.' : 'Click a layer to pick its color.')
    const placed = committed(P.sel.board)
    const ops: AgentOp[] = ids
      .map(id => placed.get(id))
      .filter((x): x is Placed => !!x && !x.locked && FILLED.includes(x.layer.type) && !x.ancestors.some(a => ids.includes(a.id)))
      .map(x => ({ op: 'set', layer: x.layer.id, props: { fill: structuredClone(fill) } }))
    if (!ops.length) return P.onSay("Those layers don't take a fill.")
    P.onTool('select')
    void P.onOps(P.sel.board, ops)
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const P = pr.current
    if (e.button === 1 || (e.button === 0 && (spaceRef.current || P.tool === 'hand'))) return pan(e)
    if (e.button !== 0) return
    P.scroller.current?.focus({ preventScroll: true })
    const over = boardAt(e.clientX, e.clientY)
    const board = over ?? P.sel.board
    const b = boardOf(board)
    if (!b) return
    if (P.tool === 'rect' || P.tool === 'ellipse' || P.tool === 'line') return startDraw(e, board, P.tool)
    if (P.tool === 'connector') return startConnect(e, board)
    if (P.tool === 'eyedropper') return eyedrop(e, board)
    // (text and pen draw nothing yet)
    if (P.tool !== 'select') return
    const same = board === P.sel.board
    const scope = same ? P.sel.scope : null
    const current = same ? P.sel.ids : []
    const placed = committed(board)
    const pt = toBoard(board, e.clientX, e.clientY)
    const hit = over ? hitTest(b, pt, { scope, tolerance: REACH / P.zoom }) : null
    const before = P.sel
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (!hit) return startMarquee(e, board, scope, current, before)
      // Shift-click adds or removes at one level; a layer at another level starts a new selection there
      const level = parentOf(placed, hit.id)
      const base = level === scope ? current : []
      P.onSelect({ board, ids: base.includes(hit.id) ? base.filter(x => x !== hit.id) : [...base, hit.id], scope: level })
      return
    }
    if (hit) {
      const ids = current.includes(hit.id) ? current : [hit.id]
      if (!current.includes(hit.id)) P.onSelect({ board, ids, scope: parentOf(placed, hit.id) })
      startMove(e, board, ids)
      return
    }
    // nothing drawn here, but inside what's selected (between a group's layers): drag the selection
    if (over && current.some(id => placed.get(id) && inside(placed.get(id)!, pt)) && startMove(e, board, current)) return
    P.onSelect({ board, ids: [], scope: null })
    startMarquee(e, board, null, [], before)
  }

  // A double-click on a group enters it, selecting the layer inside under the pointer.
  const onDoubleClick = (e: React.MouseEvent) => {
    const P = pr.current
    if (P.tool !== 'select') return
    const over = boardAt(e.clientX, e.clientY)
    const b = over ? boardOf(over) : undefined
    if (!over || !b) return
    const scope = over === P.sel.board ? P.sel.scope : null
    const pt = toBoard(over, e.clientX, e.clientY)
    const reach = REACH / P.zoom
    const hit = hitTest(b, pt, { scope, tolerance: reach })
    if (hit?.type !== 'group') return
    const inner = hitTest(b, pt, { scope: hit.id, tolerance: reach })
    P.onSelect({ board: over, ids: inner && inner.id !== hit.id ? [inner.id] : [], scope: hit.id })
  }

  const cls = `de-row tool-${p.tool}${space ? ' panning-ready' : ''}${panning ? ' panning' : ''}`
  return (
    <div
      className={cls}
      ref={rowRef}
      style={{ padding: p.pad, gap: p.gap, visibility: p.ready ? undefined : 'hidden' }}
      onPointerDown={onPointerDown}
      onMouseDown={e => e.button === 1 && e.preventDefault()}
      onDoubleClick={onDoubleClick}
    >
      {p.boards.map(({ a, svg, error }) => {
        const w = a.width * z
        const h = a.height * z
        const placed = placedBy.get(a.id)
        const chosen = p.sel.board === a.id ? p.sel.ids.map(id => placed?.get(id)).filter((x): x is Placed => !!x) : []
        const one = handlesFor(p.tool) && chosen.length === 1 && !chosen[0].locked && chosen[0].layer.type !== 'connector' ? chosen[0] : null
        const scope = p.sel.board === a.id && p.sel.scope ? placed?.get(p.sel.scope) : undefined
        const flashed = p.flash ? p.flash.ids.map(id => placed?.get(id)).filter((x): x is Placed => !!x) : []
        const handles = one ? handlePoints(one) : null
        const rot = one ? rotateHandle(one, z) : null
        return (
          <figure key={a.id} className={`de-board-wrap${p.sel.board === a.id ? ' current' : ''}`} style={{ width: w }}>
            <figcaption
              className="de-board-name"
              title={`${a.name}  ${a.width} x ${a.height}`}
              onPointerDown={e => {
                if (e.button !== 0 || !handlesFor(p.tool)) return
                e.stopPropagation()
                p.onSelect({ board: a.id, ids: [], scope: null })
              }}
            >
              {a.name} <span className="muted">{a.width} x {a.height}</span>
            </figcaption>
            <div
              className="de-board-area"
              data-board={a.id}
              style={{ width: w, height: h }}
              ref={el => {
                if (!el) return
                boardEls.current.set(a.id, el)
                return () => void boardEls.current.delete(a.id)
              }}
            >
              {error ? (
                <div className="de-board de-board-error">{error}</div>
              ) : (
                <div
                  className={`de-board${a.background ? '' : ' clear'}`}
                  data-artboard={a.id}
                  // our own renderer's output: every value in it is escaped, and svg layers are drawn as images
                  dangerouslySetInnerHTML={{ __html: preview?.board === a.id ? previewSvg : svg }}
                />
              )}
              <svg className="de-over" width={w} height={h} aria-hidden>
                {scope && <polygon className="de-scope" points={pts(corners(scope), z)} />}
                {p.flash?.ids.includes(a.id) && <rect key={`b${p.flash.n}`} className="de-flash" width={w} height={h} />}
                {flashed.map(f => (
                  <polygon key={`${f.layer.id}:${p.flash!.n}`} className="de-flash" points={pts(corners(f), z)} />
                ))}
                {chosen.map(c => (
                  <polygon key={c.layer.id} className={`de-sel${c.locked ? ' locked' : ''}`} points={pts(corners(c), z)} />
                ))}
                {guides?.board === a.id &&
                  guides.lines.map((g, i) =>
                    g.axis === 'x' ? (
                      <line key={i} className="de-guide" x1={g.at * z} x2={g.at * z} y1={g.from * z} y2={g.to * z} />
                    ) : (
                      <line key={i} className="de-guide" y1={g.at * z} y2={g.at * z} x1={g.from * z} x2={g.to * z} />
                    )
                  )}
                {draft?.board === a.id &&
                  (draft.closed ? (
                    <polygon className="de-draft" points={pts(draft.pts, z)} />
                  ) : (
                    <polyline className="de-draft" points={pts(draft.pts, z)} />
                  ))}
                {link?.board === a.id && (
                  <>
                    {link.target && <polygon className="de-sel" points={pts(corners(link.target), z)} />}
                    <line className="de-draft" x1={link.from[0] * z} y1={link.from[1] * z} x2={link.to[0] * z} y2={link.to[1] * z} />
                  </>
                )}
                {one &&
                  handles &&
                  HANDLES.map(k => (
                    <rect
                      key={k}
                      className="de-handle"
                      x={handles[k][0] * z - HANDLE / 2}
                      y={handles[k][1] * z - HANDLE / 2}
                      width={HANDLE}
                      height={HANDLE}
                      rx={2}
                      style={{ cursor: handleCursor(one, k) }}
                      onPointerDown={e => startResize(e, a.id, one, k)}
                    />
                  ))}
                {one && handles && (
                  <g className="de-rotate" onPointerDown={e => startRotate(e, a.id, one)}>
                    <line x1={handles.n[0] * z} y1={handles.n[1] * z} x2={rot![0] * z} y2={rot![1] * z} />
                    <circle cx={rot![0] * z} cy={rot![1] * z} r={HANDLE / 2 + 1} />
                  </g>
                )}
              </svg>
            </div>
          </figure>
        )
      })}
      {box && <div className="de-marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
    </div>
  )
}
