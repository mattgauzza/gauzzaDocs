import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { brushTexture, type BrushTexture } from '../../../shared/design/brushTexture'
import { BrushTexturePreview } from './BrushTexturePreview'
import { BoardSvg } from './BoardSvg'
import { api } from '../lib'
import { simplifyPoints, type StrokePoint } from '../../../shared/design/fit'
import { type Stroke, cleanStroke } from '../../../shared/design/marks'
import type { FontSource } from '../../../shared/design/fonts'
import { type Box, type Point, boundsOf, boxOf, fin, grow, layerIndex } from '../../../shared/design/geometry'
import { parsePath, pathToString, transformPath } from '../../../shared/design/path'
import { type BoardParts, type RenderOptions, designToParts, partKey } from '../../../shared/design/render'
import { defaultShape, shapePath } from '../../../shared/design/shapes'
import { cleanText } from '../../../shared/design/text'
import type { Artboard, Design, DesignFile, Layer, Paint } from '../../../shared/design/types'
import { applyDesignOp, changeGuides } from '../../../shared/ops/design'
import type { KitSource } from '../../../shared/design/kit'
import { writeProps } from '../../../shared/ops/designLayers'
import { MAX_POINTS } from '../../../shared/design/validate'
import type { AgentOp } from '../../../shared/types'
import {
  HANDLES, type Handle, type Matrix, type Placed, apply, corners, deltaIn, handleCursor, handlePoints, hitTarget, hitTest, inside, invert, leafAt, marquee, multiply, ownMatrix,
  placedOn, placedOne, placedVia, pressAction, resizeBox, resizeProps, rotateHandle, rotationFor
} from './selection'
import {
  type Anchor, type PointSelection, type Sub, EDIT_POINTS_HINT, anchorsOf, deleteAnchor, insertAnchor, isSmooth, isSmoothAt, mapAnchors, nodeMatrix, nodePathProps,
  moveAnchor, moveHandle, pathSegs, penPress, pointPress, renderedTransform, segmentAt, selectedPointOn, toggleSmooth, toLayerPath
} from './pen'
import { partAt } from './parts'
import { GAP, placeBoards } from './boardGrid'
import { brushForDesign, drawTarget } from './layerRows'
import { GRID_COLOR, gridLines } from './grid'
import { Rulers } from './RulerBars'
import { guideMoveAt } from './rulers'
import { type Gap, type Guide, type Targets, dragGuides, gapLabel, movedBounds, snapBox, snapPoint, snapTargets, spacingGaps } from './snap'
import { type CaretStop, caretLine, caretStops, moveStop, nearestStop, stopFor } from './textEdit'
import { type Fresh, type SessionHost, TEXT_STYLE_ATTR, type TextSession, type TextSessions, freshOp } from './textSession'
import { type PencilSettings, type Tool, PENCIL_SMOOTHING, fitPencilPath, handlesFor, parentSpace, shapeFromDrag } from './tools'

/** What's selected: layers on one artboard, and the group a double-click entered (clicks pick inside it). */
export interface Sel { board: string; ids: string[]; scope: string | null }
/** An artboard as the renderer drew it. */
export interface Drawn { a: Artboard; parts: BoardParts | null; besideUrl?: string; error?: string }

export interface CanvasHandle { editPoints(board: string, id: string, file?: DesignFile): void }
/** A factory resolves against the file in the op queue, including when the op must be retried. */
export type CanvasOps = AgentOp[] | ((file: DesignFile) => AgentOp[])

interface Props {
  ref?: React.Ref<CanvasHandle>
  file: DesignFile
  kit?: KitSource | null
  fonts: FontSource
  /** How this editor draws: its own id prefix, picture URLs and kept layer drawings (RenderOptions idPrefix, imageUrl, reuse). */
  draw: Pick<RenderOptions, 'idPrefix' | 'imageUrl' | 'editorReference' | 'reuse'>
  boards: Drawn[]
  time: number | null
  zoom: number
  /** Hidden until the first fit, so nothing jumps. */
  ready: boolean
  pad: number
  /** The index of the artboard each row starts with (boardGrid.ts). */
  starts: number[]
  sel: Sel
  /** Layers (or artboards) an agent just changed, flashed in its color. */
  flash: { ids: string[]; n: number } | null
  /** Bumped to scroll the selection into view. */
  reveal: number
  active: boolean
  /** View > Snap to layers: moves and resizes catch on the artboard and other layers (Ctrl held skips it). */
  snap: boolean
  /** View > Rulers: where the rulers go (beside the canvas), or null while they're off. */
  rulers: HTMLElement | null
  /** View > Guides and View > Layout grid: shown (and caught on when snapping) or hidden, for the session (R25). */
  guides: boolean
  grid: boolean
  /** A guide was dragged out of a ruler while guides were hidden: they're shown again, so it doesn't vanish. */
  onShowGuides?(): void
  /** The tool in hand: select (the default) or one that draws, connects, picks a color or pans. */
  tool: Tool
  pencil: PencilSettings
  /** Markup for a comment, drawn over its artboard and never part of the design; onMark adds a stroke. */
  marks: { board: string; strokes: Stroke[] } | null
  onMark(board: string, stroke: Stroke): void
  /** Asks for another tool (every shape drawn returns to select). */
  onTool(tool: Tool): void
  /** Shows the person a short message. */
  onSay(message: string): void
  scroller: React.RefObject<HTMLDivElement | null>
  onSelect(sel: Sel): void
  contextOpen: boolean
  contextBusy: boolean
  onContextMenu(e: React.MouseEvent, target: Sel): void
  /** Applies ops the person made on one artboard as one undo step; settles once they're in. */
  onOps(board: string, ops: CanvasOps): Promise<unknown>
  /** The editor's text sessions: the canvas starts them, shows them and feeds them what's typed. */
  texts: TextSessions
  /** A double-click on an instance: its panel focuses this part's text field (null: the first text part). */
  onPart?(instance: string, part: string | null): void
  /** A gesture in the properties panel under way: drawn as a preview, as a drag here is. */
  panelEdit?: PanelEdit | null
  /** Timing being dragged in the timeline, for the animated pose only. */
  timingPreview?: Design | null
  /** A text layer to edit, all of its text selected, once it's in the design (each new `n` starts one session). */
  editRequest?: { board: string; id: string; n: number } | null
  /**
   * A text session's preview names a face the loaded fonts may not cover (a word made bold or italic): the editor loads
   * it, and the preview is worked out again once it's in.
   */
  onPreviewFonts?(design: Design): void
}

/** Props the panel is previewing on layers of one artboard (a gradient stop dragged), before any op is applied. */
export interface PanelEdit { board: string; edits: Map<string, Record<string, unknown>> }

/** Screen pixels around the pointer that still count as on a layer (thin lines). */
const REACH = 4
const HANDLE = 8
/** Screen pixels within which a drag catches on a snap line. */
const SNAP = 6
const pts = (ps: Point[], z: number) => ps.map(p => `${p[0] * z},${p[1] * z}`).join(' ')
/** A square layout grid's lines every `size` px across a `w` x `h` artboard, as one path in screen px. */
const squareLines = (size: number, w: number, h: number, z: number): string => {
  const out: string[] = []
  for (let x = 0; x <= w + 1e-9; x += size) out.push(`M${x * z} 0V${h * z}`)
  for (let y = 0; y <= h + 1e-9; y += size) out.push(`M0 ${y * z}H${w * z}`)
  return out.join('')
}

/**
 * The design as it would be with `set` given these props on these layers, written by the op's own code
 * (designLayers.writeProps), so a drag's preview is exactly what its op will make: point text turned box text and
 * rewrapped, say. Only those layers (copied) and the groups holding them are new objects, so it's cheap enough for every
 * frame. null when the op would refuse.
 */
function edited(file: DesignFile, fonts: FontSource, board: string, edits: Map<string, Record<string, unknown>>, kit?: KitSource | null): Design | null {
  // A preview can resolve a kit paint before it has been linked. Keep the copied style on this preview only.
  const design = kit ? { ...file.design, styles: { ...file.design.styles } } : file.design
  const at = design.artboards.find(a => a.id === board)
  if (!at) return null
  const doc = { design, assets: kit ? { ...file.assets } : file.assets, services: { fonts, kit } }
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
  if (shape.type === 'polygon' || shape.type === 'star') {
    return parsePath(shapePath(defaultShape(shape.type), w, h)).filter(sg => sg.c !== 'Z').map(sg => map([x + sg.v[0], y + sg.v[1]]))
  }
  return [map([x, y]), map([x + w, y]), map([x + w, y + h]), map([x, y + h])]
}

/** A drag's preview: the design as its op will make it, the artboard it changes, and which drag set it. */
interface Preview {
  board: string; design: Design; n: number
  /** only the editor aids changed (a guide dragged): the overlay draws it, and the artboard isn't drawn again */
  aidsOnly?: boolean
  /** the keys of the layers the drag changes, one set for the whole drag (BoardSvg keeps the rest of the board still) */
  moving?: ReadonlySet<string>
}

/**
 * How the canvas shows one text session (textSession.ts holds the session itself): its preview's number, where its
 * caret goes first (a point on the artboard, all of the text, or the start), and a new layer's preview, one add worked
 * out at a time with the newest text last.
 */
interface View { n: number; place: Point | 'all' | null; busy: boolean; queued: boolean }

/** A pen path under way: its anchors on the artboard, the group it goes into, and its preview. */
interface Pen {
  board: string
  n: number
  anchors: Anchor[]
  parent: string | null
  toParent: (p: Point) => Point
  hover: Point | null
  preview: { request(op: AgentOp): void; stop(): void }
}
/** The path whose points and handles are being edited, and the point chosen in it (subpath, anchor). */
interface Nodes { board: string; id: string; session: symbol; sel: PointSelection | null }

/** The pen's stroke: what `add` gets besides the path data (R3). */
const PEN_PROPS = { stroke: '#000000', strokeWidth: 2, fill: 'none' }
const NO_NODES = "This path can't be edited by its points."

/** A text session's selection, as the textarea holds it. */
interface Caret { s: number; e: number; back: boolean }

/**
 * The design editor's canvas: every artboard, in rows, each drawn by designToParts (raster) and patched layer by
 * layer (BoardSvg), with the selection, handles and agent flashes drawn over it. Click selects (Shift adds), dragging
 * moves, the eight handles resize (Shift keeps the shape), dragging empty canvas draws a marquee, a double-click enters a group, and Space-drag or the middle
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
  const pending = useRef<{ n: number; board: string; build: () => Design | null; aidsOnly?: boolean; moving?: ReadonlySet<string> } | null>(null)
  const frame = useRef(0)
  const [box, setBox] = useState<Box | null>(null)
  /** The snap guides of the drag under way. */
  const [guides, setGuides] = useState<{ board: string; lines: Guide[] } | null>(null)
  /** The spacing labels of the move under way (R26): the gaps to the nearest layers around the moving selection. */
  const [gaps, setGaps] = useState<{ board: string; list: Gap[] } | null>(null)
  /** The shape a drawing tool is drawing, as an outline on its artboard. */
  const [draft, setDraft] = useState<{ board: string; pts: Point[]; closed: boolean } | null>(null)
  /** The connector being dragged out: where it starts, the pointer, and the layer it would join. */
  const [link, setLink] = useState<{ board: string; from: Point; to: Point; target: Placed | null } | null>(null)
  /** A Pencil stroke under way, with its latest preview drawn once per frame. */
  const pencilRef = useRef<{ finish(apply?: SessionHost['apply']): Promise<void> | undefined } | null>(null)
  const [pencilView, setPencilView] = useState<{ board: string; points: StrokePoint[]; size: number; texture?: BrushTexture } | null>(null)
  /** The markup stroke under way. */
  const [markView, setMarkView] = useState<{ board: string; points: Stroke } | null>(null)
  /** The pen path under way (kept in a ref for the handlers; the state draws it), and the path being edited by its points. */
  const penRef = useRef<Pen | null>(null)
  const [penView, setPenView] = useState<{ board: string; anchors: Anchor[]; hover: Point | null } | null>(null)
  const [nodes, setNodes] = useState<Nodes | null>(null)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  /** Whether a drag of a point or handle is under way (it cancels when the editor's sessions end). */
  const nodeDrag = useRef(false)
  const nodeSelection = useRef(0)
  const [space, setSpace] = useState(false)
  const spaceRef = useRef(false)
  const [panning, setPanning] = useState(false)
  /** How each text session shows, its hidden textarea, and the selection it holds. */
  const views = useRef(new WeakMap<TextSession, View>())
  const [, bump] = useState(0)
  const ta = useRef<HTMLTextAreaElement>(null)
  const [caret, setCaret] = useState<Caret | null>(null)
  /** Whether an IME is composing in the textarea (a style given at the caret stays on what it composes). */
  const composing = useRef(false)
  /** Set by a press that places the caret, so the mousedown after it keeps focus in the textarea. */
  const keepFocus = useRef(false)

  // the panel's preview, worked out on the design as it is now (an agent's change under it shows too); a drag here wins
  const panelDesign = useMemo(
    () => (p.panelEdit ? edited(p.file, p.fonts, p.panelEdit.board, p.panelEdit.edits) : null),
    [p.panelEdit, p.file, p.fonts]
  )
  const shown = useMemo<Preview | null>(
    () => preview ?? (panelDesign && p.panelEdit ? { board: p.panelEdit.board, design: panelDesign, n: -1 } : null),
    [preview, panelDesign]
  )
  const design = shown?.design ?? p.file.design
  /**
   * Each artboard's layers by id, where they're drawn (following a drag): placed when first asked for, and kept per
   * artboard object, so an edit doesn't place every layer of every artboard again. A preview's artboard (new each frame)
   * places only the layers asked for, through where they sit in the committed one (placedVia).
   */
  const placedBy = useMemo(() => {
    const boards = new Map(design.artboards.map(a => [a.id, a]))
    const committedBoards = new Map(p.file.design.artboards.map(a => [a.id, a]))
    const getters = new Map<string, Pick<Map<string, Placed>, 'get'>>()
    return {
      get: (board: string): Pick<Map<string, Placed>, 'get'> | undefined => {
        const a = boards.get(board)
        if (!a) return undefined
        let g = getters.get(board)
        if (!g) {
          const was = committedBoards.get(board)
          if (!was || was === a) g = { get: (id: string) => placedOne(a, id) }
          else {
            const seen = new Map<string, Placed | undefined>()
            g = {
              get: (id: string) => {
                if (!seen.has(id)) seen.set(id, placedVia(a, id, placedOne(was, id)))
                return seen.get(id)
              }
            }
          }
          getters.set(board, g)
        }
        return g
      }
    }
  }, [design, p.file.design])
  const previewBoard = shown && !shown.aidsOnly ? shown.board : null
  const timeBoard = p.time === null ? null : p.sel.board
  const renderedPreviews = useMemo(() => {
    if (!previewBoard && !timeBoard) return null
    // the editor's kept layer drawings (p.draw.reuse): a drag redraws only the layers it moves
    const render = (id: string, design: Design, time: number | null) => {
      try {
        return { parts: designToParts(design, id, { ...p.draw, fonts: p.fonts, assets: p.file.assets, mode: 'raster', seconds: time ?? undefined }) }
      } catch (e) {
        return { parts: null, error: (e as Error).message }
      }
    }
    const boards = new Map<string, { parts: BoardParts | null; error?: string }>()
    if (previewBoard && shown) boards.set(previewBoard, render(previewBoard, shown.design, timeBoard === previewBoard ? p.time : null))
    if (timeBoard && (timeBoard !== previewBoard || p.timingPreview)) {
      boards.set(timeBoard, render(timeBoard, p.timingPreview ?? p.file.design, p.time))
    }
    return boards
  }, [previewBoard, shown, timeBoard, p.time, p.timingPreview, p.draw, p.fonts, p.file])
  const placedRef = useRef(placedBy)
  placedRef.current = placedBy
  /** The layer a text session edits, as drawn now (its preview's), and where the caret can stand in it. */
  const edit = p.texts.current
  const editing = edit?.id ? placedBy.get(edit.board)?.get(edit.id) : undefined
  const editLayer = editing?.layer.type === 'text' ? editing.layer : null
  const stops = useMemo(() => (editLayer ? caretStops(editLayer, p.fonts) : []), [editLayer, p.fonts])
  const stopsRef = useRef(stops)
  stopsRef.current = stops

  /** Placed layers on the design as committed (what a new drag starts from). */
  const committed = (board: string, file = pr.current.file): Map<string, Placed> => {
    const a = file.design.artboards.find(x => x.id === board)
    return a ? placedOn(a) : new Map()
  }
  const boardOf = (id: string): Artboard | undefined => pr.current.file.design.artboards.find(a => a.id === id)
  const drawingGroup = (board: Artboard) => {
    const sel = pr.current.sel
    const id = sel.board === board.id ? drawTarget(board, sel) : null
    return id ? committed(board.id).get(id) : undefined
  }
  const drawingSpace = (board: Artboard) => parentSpace(drawingGroup(board))
  /** What a drag catches on: the artboard and other layers, and the guides and layout grid while they're shown (R25). */
  const targetsOf = (b: Artboard, skip: Set<string>): Targets => snapTargets(b, skip, { guides: pr.current.guides, grid: pr.current.grid })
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
    if (job && design) setPreview({ board: job.board, design, n: job.n, ...(job.aidsOnly ? { aidsOnly: true } : {}), ...(job.moving ? { moving: job.moving } : {}) })
  }
  /**
   * Shows drag n's preview of `board` on the next frame (the newest asked for wins). `aidsOnly`: only guides change, so
   * the artboard keeps its drawing and only the overlay follows. `moving`: the keys of the layers the drag changes.
   */
  const showPreview = (n: number, board: string, build: () => Design | null, aidsOnly = false, moving?: ReadonlySet<string>) => {
    pending.current = { n, board, build, aidsOnly, moving }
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
   * Previews an add op for drag n as the op itself makes it (applied to a copy of the design), one at a time, the newest
   * asked for last. `stop` ends it (nothing more is shown).
   */
  const addPreview = (n: number, board: string) => {
    let over = false
    let busy = false
    let queued: AgentOp | null = null
    // the new layer: each preview makes it anew, with an id of its own
    const moving = new Set<string>()
    const render = async (op: AgentOp): Promise<void> => {
      busy = true
      try {
        const r = await applyDesignOp(pr.current.file, { ...op, artboard: board }, { fonts: pr.current.fonts })
        const d = r.file?.design
        if (d && !over) {
          const keys = idsOf(r.result).map(partKey)
          showPreview(n, board, () => {
            moving.clear()
            for (const k of keys) moving.add(k)
            return d
          }, false, moving)
        }
      } catch {
        // nothing to draw: the add says why when it's applied
      }
      busy = false
      const next = queued
      queued = null
      if (next && !over) void render(next)
    }
    return {
      request(op: AgentOp) {
        if (busy) queued = op
        else void render(op)
      },
      stop() {
        over = true
      }
    }
  }
  /**
   * Window listeners for one drag. `up` runs when the pointer is released; `abort` when the drag ends any other way:
   * pointercancel, Escape, the window losing focus, a release that never arrived (a move with no button down), or the
   * canvas going away. Either way the listeners go. A new drag aborts one still under way.
   */
  const track = (move: (e: PointerEvent) => void, up: (e: PointerEvent) => void, abort: () => void, pointer?: { id: number; target: Element }) => {
    stopDrag.current?.()
    const off = () => {
      if (stopDrag.current !== stop) return
      stopDrag.current = null
      setDraft(null)
      setLink(null)
      window.removeEventListener('pointermove', mv)
      window.removeEventListener('pointerup', u)
      window.removeEventListener('pointercancel', cancel)
      pointer?.target.removeEventListener('lostpointercapture', cancel)
      if (pointer?.target.hasPointerCapture(pointer.id)) pointer.target.releasePointerCapture(pointer.id)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', stop)
    }
    const stop = () => {
      off()
      setGuides(null)
      setGaps(null)
      abort()
    }
    const matches = (e: PointerEvent) => !pointer || e.pointerId === pointer.id
    const cancel = (e: Event) => {
      if (matches(e as PointerEvent)) stop()
    }
    const mv = (e: PointerEvent) => {
      if (!matches(e)) return
      if (pointer ? !(e.buttons & 1) : e.buttons === 0) stop()
      else move(e)
    }
    const u = (e: PointerEvent) => {
      if (!matches(e)) return
      if (pointer && e.button !== 0) return stop()
      off()
      setGuides(null)
      setGaps(null)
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
    window.addEventListener('pointercancel', cancel)
    pointer?.target.addEventListener('lostpointercapture', cancel)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', stop)
    stopDrag.current = stop
    return off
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
      if (pr.current.contextOpen || elsewhere(e) || e.target === ta.current) return
      if (e.key === 'Enter' && !e.repeat && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) return enter(e)
      if (e.key !== ' ') return
      e.preventDefault()
      if (!e.repeat) set(true)
    }
    // Enter on one selected text layer edits it, all of its text selected; on a path, its points; in the pen it finishes the path
    const enter = (e: KeyboardEvent) => {
      const P = pr.current
      if (P.tool === 'pen' && penRef.current) {
        e.preventDefault()
        return finishPen(false)
      }
      if (P.tool !== 'select' || P.texts.current || P.sel.ids.length !== 1) return
      const q = committed(P.sel.board).get(P.sel.ids[0])
      if (!q || q.locked) return
      if (q.layer.type === 'path') {
        if (nodesRef.current) return
        e.preventDefault()
        return startNodes(P.sel.board, q.layer.id)
      }
      if (q.layer.type !== 'text') return
      e.preventDefault()
      startEdit(P.sel.board, { id: q.layer.id }, 'all')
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
    const el = rowRef.current?.querySelector('.de-marks, .de-sel')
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

  const startMove = (e: React.PointerEvent, board: string, ids: string[], segment?: { click(): void; drag(): void }): boolean => {
    const placed = committed(board)
    // a layer inside a group that's moving moves with it; locked layers stay
    const movers = ids.map(id => placed.get(id)).filter((x): x is Placed => !!x && !x.locked && !x.ancestors.some(a => ids.includes(a.id)))
    if (!movers.length) return false
    e.preventDefault()
    const n = ++drags.current
    const start = toBoard(board, e.clientX, e.clientY)
    let deltas: Point[] | null = null
    const travelled = (ev: PointerEvent) => Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= 3
    const edits = (ds: Point[]) => new Map(movers.map((m, i) => [m.layer.id, moveProps(m.layer, ds[i])]))
    const moving = new Set(movers.map(m => partKey(m.layer.id)))
    // what the moving layers catch on, and where they sit as a whole (as drawn) when the drag starts
    const b = boardOf(board)
    const targets = b ? targetsOf(b, new Set(movers.map(m => m.layer.id))) : null
    const heldPts = movers.map(m => corners(m))
    const held = boundsOf(heldPts.flat())
    track(
      ev => {
        if (!deltas) {
          if (!travelled(ev)) return
          segment?.drag()
        }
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
        // spacing labels (R26): measured from where the layers are really drawn (after rounding), Ctrl or not
        const list = targets ? spacingGaps(movedBounds(movers.map((m, i) => ({ pts: heldPts[i], outer: m.outer, d: ds[i] }))), targets.boxes) : []
        setGaps(list.length ? { board, list } : null)
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, edits(ds)), false, moving)
      },
      ev => {
        if (segment) {
          nodeDrag.current = false
          if (!deltas && !travelled(ev)) segment.click()
        }
        drawPending()
        const ds = deltas
        if (!ds) return dropPreview(n)
        const moveOps = (placed: Map<string, Placed>): AgentOp[] => movers.flatMap((m, i) => {
          const q = placed.get(m.layer.id)
          if (!q || q.locked || !m.outer.every((value, k) => value === q.outer[k])) return []
          const props = moveProps(q.layer, ds[i])
          return Object.keys(props).length ? [{ op: 'set', layer: q.layer.id, props }] : []
        })
        // The preview stays until the op is in. A segment drag may follow a queued point edit that changed the box.
        const action = segment ? (file: DesignFile) => moveOps(committed(board, file)) : moveOps(placed)
        void pr.current.onOps(board, action).finally(() => dropPreview(n))
      },
      () => {
        if (segment) nodeDrag.current = false
        dropPreview(n)
      }
    )
    if (segment) nodeDrag.current = true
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
    const targets = b ? targetsOf(b, new Set([l.id])) : null
    const held = boundsOf(corners(target))
    const onX = k.includes('e') || k.includes('w')
    const onY = k.includes('n') || k.includes('s')
    // only what changed (the undo step names it: "set width on Logo"); point text becomes box text at the new size
    let props: Record<string, unknown> = {}
    const moving = new Set([partKey(l.id)])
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
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, new Map([[l.id, next]])), false, moving)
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
    const moving = new Set([partKey(l.id)])
    track(
      ev => {
        const r = rotationFor(target, from, toBoard(board, ev.clientX, ev.clientY), ev.shiftKey)
        rotation = r
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, new Map([[l.id, { rotation: r }]])), false, moving)
      },
      () => {
        drawPending()
        if (rotation === null || rotation === fin(l.rotation, 0)) return dropPreview(n)
        void pr.current.onOps(board, [{ op: 'set', layer: l.id, props: { rotation } }]).finally(() => dropPreview(n))
      },
      () => dropPreview(n)
    )
  }

  const toggleHit = (board: string, hit: Placed, scope: string | null, current: string[]) => {
    // Toggle at one level. A layer at another level starts a new selection there.
    const id = hit.layer.id
    const level = hit.ancestors.at(-1)?.id ?? null
    const base = level === scope ? current : []
    pr.current.onSelect({ board, ids: base.includes(id) ? base.filter(x => x !== id) : [...base, id], scope: level })
  }

  /** `before`: the selection a cancelled marquee goes back to. */
  const startMarquee = (e: React.PointerEvent, board: string, scope: string | null, base: string[], before: Sel, clickHit?: Placed) => {
    const row = rowRef.current
    const b = boardOf(board)
    if (!row || !b) return
    e.preventDefault()
    const a = toBoard(board, e.clientX, e.clientY)
    let moved = false
    let last = base.join('\n')
    const update = (ev: PointerEvent) => {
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
    }
    track(
      update,
      ev => {
        if (!moved) update(ev)
        setBox(null)
        if (!moved && clickHit) toggleHit(board, clickHit, scope, base)
      },
      () => {
        setBox(null)
        pr.current.onSelect(before)
      }
    )
  }

  /** Drawing a rectangle, ellipse, polygon, star or line: the outline follows the drag, and release adds it as one layer. */
  const startDraw = (e: React.PointerEvent, board: string, kind: 'rect' | 'ellipse' | 'polygon' | 'star' | 'line') => {
    const b = boardOf(board)
    if (!b) return
    e.preventDefault()
    const P = pr.current
    const { parent, matrix: m, toParent } = drawingSpace(b)
    const n = ++drags.current
    const addOf = (s: { type: string; props: Record<string, unknown> }): AgentOp => ({ op: 'add', type: s.type, props: s.props, ...(parent ? { parent } : {}) })
    // The preview is the design as the add op itself makes it (applied to a copy).
    const preview = addPreview(n, board)
    const request = preview.request
    const targets = targetsOf(b, new Set())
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
        preview.stop()
        P.onTool('select')
        // the preview stays until the op is in, so the shape never blinks out for a frame
        void pr.current.onOps(board, [addOf(drawn)]).then(r => {
          const ids = idsOf(r)
          if (ids.length) pr.current.onSelect({ board, ids, scope: parent })
        }).finally(() => dropPreview(n))
      },
      () => {
        preview.stop()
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
      const h = hitTest(b, toBoard(board, cx, cy), { scope, tolerance: REACH / pr.current.zoom, fonts: pr.current.fonts })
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

  // ---------- ruler guides (R25): dragged out of a ruler, moved by dragging, removed by dragging off ----------
  /** Whether the pointer is over a ruler. */
  const overRuler = (cx: number, cy: number): boolean =>
    [...(pr.current.rulers?.querySelectorAll('.de-ruler') ?? [])].some(el => {
      const r = el.getBoundingClientRect()
      return cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom
    })
  /** Whether the pointer is on the artboard `board` as drawn, and not over a ruler. */
  const overBoard = (board: string, cx: number, cy: number): boolean => {
    const r = boardEls.current.get(board)?.getBoundingClientRect()
    return !!r && cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom && !overRuler(cx, cy)
  }
  /** The design with a guide op done to `board`'s guides by the op's own code (on a copy); null when it would refuse. */
  const withGuides = (board: string, op: AgentOp): Design | null => {
    const d = pr.current.file.design
    try {
      return {
        ...d,
        artboards: d.artboards.map(a => {
          if (a.id !== board) return a
          const copy = { ...a }
          changeGuides(copy, op)
          return copy
        })
      }
    } catch {
      return null
    }
  }
  /** Whether a guide drag is under way (it cancels when the editor's sessions end, so an undo can't renumber it). */
  const guideDrag = useRef(false)
  /**
   * A guide drag on `board`: a new one along `axis` out of a ruler (`index` null), or guide `index` moved. The guide
   * follows the pointer while it's on the artboard, caught by the artboard's and layers' edges and centers (and the grid
   * when shown) unless Ctrl is held. Where it catches nothing, a new guide lands on a whole pixel and a moved one moves by
   * whole pixels (so a fraction it had survives), only once the pointer passes the 3 px dead zone: a press with a little
   * jitter changes nothing. Released on the artboard, a new guide
   * is added and a moved one moves; released off it or over a ruler, a moved one is removed and a new one is dropped.
   * One op, one undo step; Escape changes nothing.
   */
  const startGuide = (e: React.PointerEvent, board: string, axis: 'x' | 'y', index: number | null) => {
    e.stopPropagation()
    if (e.button !== 0) return
    const b = boardOf(board)
    const was = index === null ? undefined : b?.guides?.[index]
    if (!b || (index !== null && !was)) return
    e.preventDefault()
    // a press here ends a text session or a pen path, as a press on the canvas does
    endEdit()
    pr.current.scroller.current?.focus({ preventScroll: true })
    const n = ++drags.current
    const targets = snapTargets(b, new Set(), { grid: pr.current.grid })
    const along = (pt: Point): number => (axis === 'x' ? pt[0] : pt[1])
    const start = along(toBoard(board, e.clientX, e.clientY))
    // a moved guide waits for the pointer to travel past the dead zone, as a layer move does
    let started = index === null
    const opFor = (to: number | 'off'): AgentOp =>
      index === null ? { op: 'guide', action: 'add', axis, at: to } : to === 'off' ? { op: 'guide', action: 'remove', index } : { op: 'guide', action: 'move', index, at: to }
    // where it's going: a place on the artboard, off it, or nowhere yet
    let to: number | 'off' | null = null
    guideDrag.current = true
    track(
      ev => {
        const now = along(toBoard(board, ev.clientX, ev.clientY))
        if (!started) {
          if (guideMoveAt(was!.at, start, now, Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY), false) === null) return
          started = true
        }
        if (!overBoard(board, ev.clientX, ev.clientY)) {
          to = index === null ? null : 'off'
          if (to === null) return dropPreview(n)
        } else {
          // a new guide goes where the pointer is; a moved one by the whole px moved, so a fraction it had survives
          const free = index === null ? Math.round(now) : guideMoveAt(was!.at, start, now, 0, true)!
          let caught: number | null = null
          if (pr.current.snap && !ev.ctrlKey) {
            const raw = index === null ? now : was!.at + (now - start)
            const q: Point = axis === 'x' ? [raw, 0] : [0, raw]
            const r = snapPoint(q, targets, SNAP / pr.current.zoom)
            if (r.guides.some(g => g.axis === axis)) caught = along(r.pt)
          }
          // exactly on what it caught, else in whole pixels
          to = caught === null ? free : Math.round(caught * 100) / 100 + 0
        }
        const op = opFor(to)
        showPreview(n, board, () => withGuides(board, op), true)
      },
      () => {
        guideDrag.current = false
        drawPending()
        // a guide changed under the drag (an agent's op) is left as it is now
        const now = index === null ? undefined : boardOf(board)?.guides?.[index]
        const changed = index !== null && (!now || now.axis !== was!.axis || now.at !== was!.at)
        if (to === null || changed || (index !== null && to === was!.at)) return dropPreview(n)
        if (index === null && !pr.current.guides) pr.current.onShowGuides?.()
        void pr.current.onOps(board, [opFor(to)]).finally(() => dropPreview(n))
      },
      () => {
        guideDrag.current = false
        dropPreview(n)
      }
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
    let hit = hitTest(b, pt, { tolerance: reach, fonts: pr.current.fonts })
    while (hit?.type === 'group') {
      const inner = hitTest(b, pt, { scope: hit.id, tolerance: reach, fonts: pr.current.fonts })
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

  // ---------- the pen: clicks add anchors, a drag pulls handles; the path is one add when it's finished ----------
  /** The add op for a pen path, its anchors mapped into the space it goes into; null with fewer than two anchors. */
  const penOp = (s: Pen, closed: boolean): AgentOp | null => {
    if (s.anchors.length < 2) return null
    const lp = toLayerPath(mapAnchors(s.anchors, s.toParent), closed)
    return { op: 'add', type: 'path', props: { d: lp.d, x: lp.x, y: lp.y, ...PEN_PROPS }, ...(s.parent ? { parent: s.parent } : {}) }
  }
  const syncPen = () => {
    const s = penRef.current
    setPenView(s ? { board: s.board, anchors: s.anchors, hover: s.hover } : null)
  }
  const showPen = (s: Pen) => {
    const op = penOp(s, false)
    if (op) s.preview.request(op)
  }
  /**
   * Finishes the pen path: one add (closed when asked), or nothing with fewer than two anchors. Back to the select tool
   * with the new path selected (unless another tool was picked, which is what finished it).
   */
  const finishPen = (closed: boolean, keepTool = false, apply: SessionHost['apply'] = pr.current.onOps) => {
    const s = penRef.current
    if (!s) return
    penRef.current = null
    setPenView(null)
    s.preview.stop()
    const op = penOp(s, closed)
    if (!op) return dropPreview(s.n)
    const P = pr.current
    if (P.tool === 'pen' && !keepTool) P.onTool('select')
    // the preview stays until the op is in, so the path never blinks out for a frame
    return apply(s.board, [op]).then(r => {
      const ids = idsOf(r)
      if (ids.length) pr.current.onSelect({ board: s.board, ids, scope: s.parent })
    }).finally(() => dropPreview(s.n))
  }
  /** The pen tool: a press adds an anchor (on the first one it closes the path), and a drag from it pulls out handles. */
  const startPen = (e: React.PointerEvent, board: string) => {
    const b = boardOf(board)
    if (!b) return
    e.preventDefault()
    const P = pr.current
    if (penPress(penRef.current, board) === 'switch') finishPen(false, true)
    let s = penRef.current
    if (!s) {
      const { parent, toParent } = drawingSpace(b)
      const n = ++drags.current
      s = { board, n, anchors: [], parent, toParent, hover: null, preview: addPreview(n, board) }
      penRef.current = s
    }
    const session = s
    const raw = toBoard(board, e.clientX, e.clientY)
    const first = session.anchors[0]
    if (first && session.anchors.length >= 2 && Math.hypot((raw[0] - first.x) * P.zoom, (raw[1] - first.y) * P.zoom) <= HANDLE) return finishPen(true)
    const targets = targetsOf(b, new Set())
    const snapped = (ev: { ctrlKey: boolean }, pt: Point): Point => (pr.current.snap && !ev.ctrlKey ? snapPoint(pt, targets, SNAP / pr.current.zoom).pt : pt)
    const at = snapped(e, raw)
    const i = session.anchors.length
    const base: Anchor[] = [...session.anchors, { x: at[0], y: at[1] }]
    session.anchors = base
    session.hover = null
    syncPen()
    showPen(session)
    // a drag pulls the new anchor's handles out, mirrored (Alt breaks the mirror)
    track(
      ev => {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        session.anchors = moveHandle(base, i, 'out', toBoard(board, ev.clientX, ev.clientY), !ev.altKey)
        syncPen()
        showPen(session)
      },
      () => {},
      () => {}
    )
  }

  // ---------- the pencil: a freehand stroke becomes one editable path ----------
  /** Samples in artboard space so the live stroke follows the pointer even inside a transformed group. */
  const startPencil = (e: React.PointerEvent, b: Artboard) => {
    if (!e.isPrimary || pencilRef.current) return
    e.preventDefault()
    const P = pr.current
    const board = b.id
    const group = drawingGroup(b)
    const rendered = group && renderedTransform([...group.ancestors, group.layer])
    const toParent = rendered ? invert(rendered) : null
    const parent = toParent ? group!.layer.id : null
    const { size, smoothing, brush } = P.pencil
    const target = e.currentTarget
    const pointer = { id: e.pointerId, target }
    target.setPointerCapture(pointer.id)
    let points: StrokePoint[] = []
    let length = 0
    let gap = 0.5 / P.zoom
    let previewFrame = 0

    const append = (event: PointerEvent, moving: boolean) => {
      const coalesced = moving ? event.getCoalescedEvents?.() : undefined
      for (const sample of coalesced?.length ? coalesced : [event]) {
        const [x, y] = toBoard(board, sample.clientX, sample.clientY)
        const last = points.at(-1)
        const distance = last ? Math.hypot(x - last.x, y - last.y) : 0
        if (last && distance === 0) continue
        length += distance
        points.push({ x, y, p: brush?.pressure && sample.pointerType === 'pen' && (sample.buttons & 1) ? sample.pressure : undefined })
        while (points.length > MAX_POINTS) {
          points = simplifyPoints(points, gap)
          gap *= 2
        }
      }
      if (!previewFrame) previewFrame = requestAnimationFrame(() => {
        previewFrame = 0
        setPencilView({ board, points: points.slice(), size, texture: brushTexture(brush?.kind) })
      })
    }
    const clear = () => {
      pencilRef.current = null
      cancelAnimationFrame(previewFrame)
      setPencilView(null)
    }
    const finish = (apply: SessionHost['apply'] = pr.current.onOps) => {
      off()
      clear()
      if (points.length < 2 || length * P.zoom < 3) return
      const tolerance = Math.min(length, PENCIL_SMOOTHING[smoothing] / P.zoom)
      const usable = brush && brushForDesign(pr.current.file.design, brush)
      const fitted = fitPencilPath(points, tolerance, toParent, usable)
      if (!fitted) return
      const op: AgentOp = {
        op: 'add', type: 'path', ...(parent ? { parent } : {}),
        props: { ...PEN_PROPS, strokeWidth: size, ...fitted }
      }
      return apply(board, [op]).then(result => {
        const ids = idsOf(result)
        if (ids.length) pr.current.onSelect({ board, ids, scope: parent })
      })
    }
    const off = track(ev => append(ev, true), ev => {
      append(ev, false)
      void finish()
    }, clear, pointer)
    pencilRef.current = { finish }
    append(e.nativeEvent, false)
  }

  // ---------- markup for a comment: freehand strokes over the artboard, kept with the comment ----------
  const startMark = (e: React.PointerEvent, board: string) => {
    if (!e.isPrimary) return
    e.preventDefault()
    const pointer = { id: e.pointerId, target: e.currentTarget }
    pointer.target.setPointerCapture(pointer.id)
    const points: Stroke = [toBoard(board, e.clientX, e.clientY)]
    track(
      ev => {
        const samples = ev.getCoalescedEvents?.()
        for (const s of samples?.length ? samples : [ev]) points.push(toBoard(board, s.clientX, s.clientY))
        setMarkView({ board, points: points.slice() })
      },
      ev => {
        points.push(toBoard(board, ev.clientX, ev.clientY))
        setMarkView(null)
        const stroke = cleanStroke(points, pr.current.zoom)
        if (stroke) pr.current.onMark(board, stroke)
      },
      () => setMarkView(null),
      pointer
    )
  }

  // ---------- editing a path by its points: anchors and handles drawn through the layer's matrix ----------
  /** A path's subpaths in the space its x and y are read in. */
  const subsOf = (l: Layer): Sub[] | null => (l.type === 'path' ? anchorsOf(l.d, { x: fin(l.x, 0), y: fin(l.y, 0) }) : null)
  /** Starts editing the points of a path layer (selecting it). */
  const startNodes = (board: string, id: string, file?: DesignFile) => {
    const placed = committed(board, file)
    const q = placed.get(id)
    if (!q || q.layer.type !== 'path' || q.locked) return
    if (!subsOf(q.layer)) return pr.current.onSay(NO_NODES)
    const P = pr.current
    if (P.sel.board !== board || P.sel.ids.length !== 1 || P.sel.ids[0] !== id) P.onSelect({ board, ids: [id], scope: parentOf(placed, id) })
    setNodes({ board, id, session: Symbol(), sel: null })
  }
  useImperativeHandle(p.ref, () => ({ editPoints: startNodes }))

  /** Index-based gestures must still refer to the same geometry when their op runs. */
  const sameNodePath = (seen: Placed, current: Placed): boolean =>
    seen.layer.type === 'path' && current.layer.type === 'path' &&
    seen.layer.d === current.layer.d && seen.box.x === current.box.x && seen.box.y === current.box.y &&
    seen.box.w === current.box.w && seen.box.h === current.box.h &&
    seen.matrix.every((value, i) => value === current.matrix[i])

  const selectNodeAfterEdit = (session: symbol, selection: number, chosen: PointSelection | null) => {
    setNodes(current =>
      current?.session === session && nodeSelection.current === selection ? { ...current, sel: chosen } : current)
  }

  const changeNode = (nd: Nodes, change: (q: Placed, subs: Sub[]) => { s: number; i: number; next: Sub; split?: boolean } | null) => {
    const selection = nodeSelection.current
    let chosen: Nodes['sel'] = null
    void pr.current.onOps(nd.board, file => {
      const q = committed(nd.board, file).get(nd.id)
      const subs = q && !q.locked ? subsOf(q.layer) : null
      if (!q || !subs) return []
      const edit = change(q, subs)
      if (!edit || edit.next === subs[edit.s]) return []
      const { s, i, next } = edit
      const props = nodePathProps(q, subs.map((sub, k) => (k === s ? next : sub)), edit.split)
      chosen = { s, i, d: props.d }
      return [{ op: 'set', layer: nd.id, props }]
    }).then(result => {
      if (result) selectNodeAfterEdit(nd.session, selection, chosen)
    })
  }
  const toggleNode = (board: string, seen: Placed, s: number, i: number) => {
    const nd = nodesRef.current
    if (!nd || nd.board !== board || nd.id !== seen.layer.id) return
    changeNode(nd, (q, subs) => sameNodePath(seen, q) && subs[s]?.anchors[i]
      ? { s, i, next: toggleSmooth(subs[s], i) }
      : null)
  }
  /** A click commits at release, so a drag or cancelled press doesn't edit the path. */
  const trackNodeClick = (e: React.PointerEvent, click: () => void) => {
    const moved = (ev: PointerEvent) => Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= 3
    let dragged = false
    track(
      ev => { dragged ||= moved(ev) },
      ev => {
        nodeDrag.current = false
        if (!dragged && !moved(ev)) click()
      },
      () => { nodeDrag.current = false }
    )
    nodeDrag.current = true
  }
  /** A press on a point or handle of the path being edited: it's chosen, and a drag moves it. One drag is one set of the path. */
  const startNode = (e: React.PointerEvent, board: string, q: Placed, s: number, i: number, part: 'anchor' | 'in' | 'out') => {
    e.stopPropagation()
    if (e.button !== 0) return
    e.preventDefault()
    if (pointPress(part === 'anchor', part !== 'anchor', false, e.altKey, false) === 'toggle') {
      trackNodeClick(e, () => toggleNode(board, q, s, i))
      return
    }
    const nd = nodesRef.current
    const l = q.layer
    if (!nd || l.type !== 'path') return
    const matrix = nodeMatrix(q)
    const inv = invert(matrix)
    const subs = subsOf(l)
    const b = boardOf(board)
    if (!inv || !subs || !b) return
    const selection = ++nodeSelection.current
    selectNodeAfterEdit(nd.session, selection, { s, i, d: l.d })
    const n = ++drags.current
    const start = toBoard(board, e.clientX, e.clientY)
    const grabbed = part === 'anchor' ? ([subs[s].anchors[i].x, subs[s].anchors[i].y] as Point) : subs[s].anchors[i][part]
    if (!grabbed) return
    const held = apply(matrix, grabbed)
    const targets = targetsOf(b, new Set([l.id]))
    let props: ReturnType<typeof nodePathProps> | null = null
    nodeDrag.current = true
    track(
      ev => {
        if (!props && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        const now = toBoard(board, ev.clientX, ev.clientY)
        let to: Point = [held[0] + now[0] - start[0], held[1] + now[1] - start[1]]
        // a point catches on lines (Ctrl skips it); a handle goes where it's pulled
        if (part === 'anchor' && pr.current.snap && !ev.ctrlKey) {
          const r = snapPoint(to, targets, SNAP / pr.current.zoom)
          to = r.pt
          setGuides(r.guides.length ? { board, lines: r.guides } : null)
        } else setGuides(null)
        const p = apply(inv, to)
        const a = subs[s].anchors
        const moved = part === 'anchor' ? moveAnchor(a, i, p) : moveHandle(a, i, part, p, !ev.altKey && isSmooth(a[i]))
        const next = nodePathProps(q, subs.map((x, k) => (k === s ? { ...x, anchors: moved } : x)))
        props = next
        showPreview(n, board, () => edited(pr.current.file, pr.current.fonts, board, new Map([[l.id, next]])))
      },
      () => {
        nodeDrag.current = false
        drawPending()
        const next = props
        if (!next) return dropPreview(n)
        void pr.current.onOps(board, file => {
          const current = committed(board, file).get(l.id)
          return current && !current.locked && sameNodePath(q, current) ? [{ op: 'set', layer: l.id, props: next }] : []
        }).then(result => {
          if (result) selectNodeAfterEdit(nd.session, selection, { s, i, d: next.d })
        }).finally(() => dropPreview(n))
      },
      () => {
        nodeDrag.current = false
        dropPreview(n)
      }
    )
  }
  /** Delete on a chosen point removes it (the whole path goes when fewer than two points are left). */
  const deleteNode = () => {
    const nd = nodesRef.current
    const q = nd ? committed(nd.board).get(nd.id) : undefined
    const subs = q ? subsOf(q.layer) : null
    if (!nd || q?.layer.type !== 'path' || !subs) return
    const selected = selectedPointOn(nd.sel, q.layer.d)
    if (!selected) return
    const { s, i } = selected
    if (!subs[s]?.anchors[i]) return
    const selection = ++nodeSelection.current
    let removedLayer = false
    void pr.current.onOps(nd.board, file => {
      const current = committed(nd.board, file).get(nd.id)
      if (!current || current.locked || !sameNodePath(q, current)) return []
      const left = subs.map((x, k) => (k === s ? { ...x, anchors: deleteAnchor(x.anchors, i) } : x)).filter(x => x.anchors.length >= 2)
      removedLayer = !left.length
      return removedLayer ? [{ op: 'delete', layer: nd.id }] : [{ op: 'set', layer: nd.id, props: nodePathProps(current, left) }]
    }).then(result => {
      if (result) setNodes(current =>
        current?.session === nd.session && nodeSelection.current === selection ? (removedLayer ? null : { ...current, sel: null }) : current)
    })
  }
  // Ending the editor's sessions finishes a pen or pencil stroke and cancels a point or guide drag.
  // They hang on the text sessions' end, so every command that flushes them flushes these.
  const endOthers = useRef<(apply?: SessionHost['apply']) => void | Promise<void>>(() => {})
  endOthers.current = apply => {
    if (nodeDrag.current || guideDrag.current) stopDrag.current?.()
    if (pencilRef.current) return pencilRef.current.finish(apply)
    return finishPen(false, false, apply)
  }
  useEffect(() => p.texts.onEnd(apply => endOthers.current(apply)), [p.texts])
  useEffect(() => {
    if (!p.active && pencilRef.current) stopDrag.current?.()
  }, [p.active])
  // Escape leaves the points (the editor doesn't also clear the selection), and Delete removes the chosen one.
  useEffect(() => {
    if (!nodes) return
    const key = (e: KeyboardEvent) => {
      if (pr.current.contextOpen) return
      const t = e.target as HTMLElement | null
      if (nodeDrag.current || e.altKey || e.ctrlKey || e.metaKey || (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')))) return
      if (e.key === 'Escape') setNodes(null)
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        // with no point chosen the key does nothing: it must not fall through to deleting the whole layer
        if (nodesRef.current?.sel) deleteNode()
      } else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [!!nodes])
  // Leaving the select tool, the tab, the path or its selection leaves the points.
  useEffect(() => {
    if (nodes && (p.tool !== 'select' || !p.active || p.sel.board !== nodes.board || p.sel.ids.length !== 1 || p.sel.ids[0] !== nodes.id)) setNodes(null)
  }, [nodes, p.tool, p.active, p.sel])
  // The design changed under a pen path (an agent's op): its preview is worked out again on it.
  useEffect(() => {
    const s = penRef.current
    if (s) showPen(s)
  }, [p.file])

  // ---------- editing text: a hidden textarea holds the plain text, the canvas previews it and draws its caret ----------
  /** The session under way. */
  const cur = (): TextSession | null => pr.current.texts.current
  /** The layer a session edits, as drawn now. */
  const editPlaced = (s: TextSession): Placed | undefined => (s.id ? placedRef.current.get(s.board)?.get(s.id) : undefined)
  /** A point on the artboard in a placed layer's box coordinates, and back. */
  const toBox = (q: Placed, pt: Point): Point | null => {
    const inv = invert(q.matrix)
    if (!inv) return null
    const [x, y] = apply(inv, pt)
    return [x - q.box.x, y - q.box.y]
  }
  const fromBox = (q: Placed, [x, y]: Point): Point => apply(q.matrix, [q.box.x + x, q.box.y + y])
  /** The selection as the textarea holds it now. */
  const syncCaret = () => {
    const t = ta.current
    if (!t || !cur()) return
    const next: Caret = { s: t.selectionStart, e: t.selectionEnd, back: t.selectionDirection === 'backward' }
    setCaret(c => (c && c.s === next.s && c.e === next.e && c.back === next.back ? c : next))
    // the session keeps it too: the panel styles it, and a caret moved forgets a style given for the next text
    pr.current.texts.select(next.s, next.e, composing.current)
  }
  /** Shows the session's text: a set of its runs on the layer, or a new layer's add op, worked out as the op does it. */
  const previewEdit = (s: TextSession) => {
    const v = views.current.get(s)
    if (!v) return
    if (!s.fresh) {
      const id = s.id!
      const runs = s.runs
      return showPreview(v.n, s.board, () => {
        const d = edited(pr.current.file, pr.current.fonts, s.board, new Map([[id, { runs }]]), pr.current.kit)
        if (d) pr.current.onPreviewFonts?.(d)
        return d
      })
    }
    if (v.busy) return void (v.queued = true)
    v.busy = true
    const live = () => cur() === s
    void applyDesignOp(pr.current.file, { ...freshOp(s.fresh, s.text), artboard: s.board }, { fonts: pr.current.fonts })
      .then(
        r => {
          const d = r.file?.design
          if (!d || !live()) return
          s.id = idsOf(r.result)[0] ?? s.id
          showPreview(v.n, s.board, () => d)
        },
        () => {}
      )
      .finally(() => {
        v.busy = false
        if (v.queued && live()) {
          v.queued = false
          previewEdit(s)
        }
      })
  }
  /**
   * Starts editing an existing text layer (`id`) or a new one (`fresh`), ending any session under way first. `place` is
   * where the caret goes: a point on the artboard, all of the text, or the start.
   */
  const startEdit = (board: string, target: { id: string } | { fresh: Fresh }, place: View['place']) => {
    const P = pr.current
    if ('id' in target) {
      const q = committed(board).get(target.id)
      if (!q || q.layer.type !== 'text' || q.locked) return
    }
    const n = ++drags.current
    const s = P.texts.start(board, target)
    if (!s) return
    views.current.set(s, { n, place, busy: false, queued: false })
    if (s.id) P.onSelect({ board, ids: [s.id], scope: parentOf(committed(board), s.id) })
    else {
      // a new layer: nothing else stays selected while it's typed, and it shows (empty, with its caret) straight away
      P.onSelect({ board, ids: [], scope: P.sel.board === board ? P.sel.scope : null })
      previewEdit(s)
    }
    // (the session started before its view was set: draw again now that it has one)
    bump(x => x + 1)
  }
  /** Ends the session under way (textSession.ts applies its op). */
  const endEdit = () => {
    if (!pr.current.contextBusy) void pr.current.texts.end()
  }
  // A session starting or ending: the canvas draws it again. An ended one's preview shows its last text until its op
  // is in, so the text never blinks back.
  useEffect(
    () =>
      p.texts.listen(({ type, session: s, done }) => {
        // part of the text styled (the panel, Ctrl+B, I or U): shown as typing is
        if (type === 'style') return previewEdit(s)
        if (type === 'select') return
        if (type === 'end') {
          const v = views.current.get(s)
          if (v) {
            if (pending.current?.n === v.n) drawPending()
            void done.finally(() => dropPreview(v.n))
          }
          setCaret(null)
        }
        bump(x => x + 1)
      }),
    [p.texts]
  )
  // A new session: the textarea gets the text and focus, and the caret goes where it was asked for.
  const editN = edit ? (views.current.get(edit)?.n ?? 0) : 0
  useLayoutEffect(() => {
    const s = cur()
    const t = ta.current
    const v = s ? views.current.get(s) : undefined
    if (!s || !t || !v) return
    t.value = s.text
    t.focus({ preventScroll: true })
    const q = editPlaced(s)
    if (v.place === 'all') t.setSelectionRange(0, s.text.length)
    else if (v.place && q && q.layer.type === 'text') {
      const at = toBox(q, v.place)
      const stop = at ? nearestStop(caretStops(q.layer, pr.current.fonts), at) : null
      s.line = stop?.line ?? null
      t.setSelectionRange(stop?.index ?? 0, stop?.index ?? 0)
    } else t.setSelectionRange(0, 0)
    syncCaret()
  }, [editN])
  // Switching tools or tabs ends the session.
  useEffect(() => endEdit(), [p.tool, p.active])
  // The editor asked to edit a layer (Put text on path): once it's in the design, a session starts with its text selected.
  const editAsked = useRef(0)
  useEffect(() => {
    const r = p.editRequest
    if (!r || r.n === editAsked.current || !committed(r.board).get(r.id)) return
    editAsked.current = r.n
    startEdit(r.board, { id: r.id }, 'all')
  }, [p.editRequest, p.file])
  // The design changed under a session (an agent's op on another layer), or a face its preview names came in: its
  // preview is worked out again.
  useEffect(() => {
    const s = cur()
    if (s && (s.fresh || s.runs !== s.start)) previewEdit(s)
  }, [p.file, p.fonts])
  useEffect(() => {
    if (!editN) return
    const on = () => syncCaret()
    document.addEventListener('selectionchange', on)
    // focus leaving the panel's text style controls (to the page, or another field) is checked as leaving the text is
    const out = (e: FocusEvent) => {
      if (e.target !== ta.current && (e.target as Element | null)?.closest?.(`[${TEXT_STYLE_ATTR}]`)) onTextBlur()
    }
    document.addEventListener('focusout', out, true)
    // Ctrl+B, I and U styling the text, and the panel styling it, give focus back to the text here
    const off = p.texts.onFocus(() => ta.current?.focus({ preventScroll: true }))
    return () => {
      document.removeEventListener('selectionchange', on)
      document.removeEventListener('focusout', out, true)
      off()
    }
  }, [editN])

  /** Each change to the textarea: the runs take it (a splice where it changed), and the preview shows it. */
  const onTextInput = (ev: React.FormEvent<HTMLTextAreaElement>) => {
    const s = cur()
    const t = ta.current
    if (!s || !t) return
    // what a design can't hold (control characters) goes, as the op would drop it (not while an IME is composing)
    if (!(ev.nativeEvent as InputEvent).isComposing && cleanText(t.value) !== t.value) {
      const at = t.selectionEnd - (t.value.slice(0, t.selectionEnd).length - cleanText(t.value.slice(0, t.selectionEnd)).length)
      t.value = cleanText(t.value)
      t.setSelectionRange(at, at)
    }
    if (pr.current.texts.input(t.value, t.selectionEnd, (ev.nativeEvent as InputEvent).isComposing)) previewEdit(s)
    s.line = null
    s.goal = null
    syncCaret()
  }
  const onTextKey = (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const s = cur()
    const t = ta.current
    if (!s || !t || ev.nativeEvent.isComposing) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      endEdit()
      pr.current.scroller.current?.focus({ preventScroll: true })
      return
    }
    // Ctrl+B, I and U: bold, italic and underline on the selection, or on what's typed next at a caret (Ruling 24). They
    // stop here, so no other editor's keys see them. Text along a path has no underline (R28).
    const style = { KeyB: 'bold', KeyI: 'italic', KeyU: 'underline' }[ev.code] as 'bold' | 'italic' | 'underline' | undefined
    if (style && (ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey) {
      ev.preventDefault()
      ev.stopPropagation()
      const q = editPlaced(s)
      if (!(style === 'underline' && q?.layer.type === 'text' && q.layer.onPath)) pr.current.texts.toggle(style)
      return
    }
    if ((ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      const all = stopsRef.current
      if (!all.length) return
      ev.preventDefault()
      const back = t.selectionDirection === 'backward'
      const focus = back ? t.selectionStart : t.selectionEnd
      const anchor = back ? t.selectionEnd : t.selectionStart
      const from = stopFor(all, focus, s.line)
      const to = moveStop(all, focus, ev.key === 'ArrowUp' ? 'up' : 'down', { line: s.line, x: s.goal })
      s.goal = s.goal ?? from.x
      s.line = to.line
      if (ev.shiftKey) t.setSelectionRange(Math.min(anchor, to.index), Math.max(anchor, to.index), to.index < anchor ? 'backward' : 'forward')
      else t.setSelectionRange(to.index, to.index)
      syncCaret()
      return
    }
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key)) {
      s.line = null
      s.goal = null
    }
  }
  const onTextBlur = () => {
    const s = cur()
    // focus going elsewhere in the window ends the session; the window losing focus (another app) doesn't, nor focus
    // going to the panel's text style controls while text is selected: they style it (Ruling 24)
    window.setTimeout(() => {
      if (!s || cur() !== s || !document.hasFocus()) return
      const at = document.activeElement
      if (at === ta.current) return
      if (s.sel.end > s.sel.start && at?.closest(`[${TEXT_STYLE_ATTR}]`)) return
      endEdit()
    }, 0)
  }
  /** A press inside the layer being edited places the caret (Shift extends the selection), and a drag selects. */
  const pressInEdit = (e: React.PointerEvent, board: string): boolean => {
    const s = cur()
    const t = ta.current
    const q = s ? editPlaced(s) : undefined
    if (!s || !t || !q || board !== s.board || q.layer.type !== 'text') return false
    const at = toBox(q, toBoard(board, e.clientX, e.clientY))
    const reach = REACH / pr.current.zoom
    if (!at || at[0] < -reach || at[1] < -reach || at[0] > q.box.w + reach || at[1] > q.box.h + reach) return false
    keepFocus.current = true
    e.preventDefault()
    t.focus({ preventScroll: true })
    const pick = (cx: number, cy: number): CaretStop | null => {
      const b = toBox(q, toBoard(board, cx, cy))
      return b ? nearestStop(stopsRef.current, b) : null
    }
    const first = pick(e.clientX, e.clientY)
    if (!first) return true
    const back = t.selectionDirection === 'backward'
    const anchor = e.shiftKey ? (back ? t.selectionEnd : t.selectionStart) : first.index
    const select = (to: CaretStop) => {
      s.line = to.line
      s.goal = null
      t.setSelectionRange(Math.min(anchor, to.index), Math.max(anchor, to.index), to.index < anchor ? 'backward' : 'forward')
      syncCaret()
    }
    select(first)
    track(ev => {
      const to = pick(ev.clientX, ev.clientY)
      if (to) select(to)
    }, () => {}, () => {})
    return true
  }
  /** The text tool: a press on a text layer edits it; elsewhere a click starts point text and a drag a text box. */
  const startText = (e: React.PointerEvent, board: string) => {
    const b = boardOf(board)
    if (!b) return
    e.preventDefault()
    const P = pr.current
    const scope = board === P.sel.board ? P.sel.scope : null
    const raw = toBoard(board, e.clientX, e.clientY)
    const hit = boardAt(e.clientX, e.clientY) ? hitTest(b, raw, { scope, tolerance: REACH / P.zoom, fonts: P.fonts }) : null
    if (hit?.type === 'text' && !committed(board).get(hit.id)?.locked) {
      // the mousedown after this press mustn't take focus from the text
      keepFocus.current = true
      return startEdit(board, { id: hit.id }, raw)
    }
    const { parent, matrix: m, toParent } = drawingSpace(b)
    let shape: { type: string; props: Record<string, unknown> } | null = null
    track(
      ev => {
        if (!shape && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) return
        shape = shapeFromDrag('rect', raw, toBoard(board, ev.clientX, ev.clientY), { shift: false, alt: false }, toParent)
        setDraft({ board, pts: outline(shape, m), closed: true })
      },
      () => {
        const at = toParent(raw)
        const r2 = (v: number) => Math.round(v * 100) / 100 + 0
        const props: Record<string, unknown> = shape && Number(shape.props.width) > 0
          ? { x: shape.props.x, y: shape.props.y, width: shape.props.width, height: shape.props.height, mode: 'box' }
          : { x: r2(at[0]), y: r2(at[1]), mode: 'point' }
        startEdit(board, { fresh: { props, parent } }, null)
      },
      () => {}
    )
  }
  /** A double-click in the text being edited selects the word under it (a run of letters, or of spaces). */
  const selectWord = () => {
    const s = cur()
    const t = ta.current
    if (!s || !t) return
    const text = t.value
    const i = t.selectionStart
    const kind = (c: string | undefined) => (c === undefined || c === '\n' ? 0 : c === ' ' ? 1 : 2)
    const k = kind(text[i]) || kind(text[i - 1])
    if (!k) return
    let a = i
    let z = i
    while (a > 0 && kind(text[a - 1]) === k) a--
    while (z < text.length && kind(text[z]) === k) z++
    t.setSelectionRange(a, z)
    syncCaret()
  }

  const onPointerDown = (e: React.PointerEvent) => {
    const P = pr.current
    if (e.button === 1 || (e.button === 0 && (spaceRef.current || P.tool === 'hand'))) return pan(e)
    if (e.button !== 0) return
    if (cur()) {
      if (pressInEdit(e, boardAt(e.clientX, e.clientY) ?? '')) return
      // a press anywhere else ends the session, then does what it does (ending a new layer's just ends it: the tool
      // goes back to select)
      const fresh = !!cur()?.fresh
      endEdit()
      if (fresh) return
    }
    P.scroller.current?.focus({ preventScroll: true })
    const over = boardAt(e.clientX, e.clientY)
    const board = over ?? P.sel.board
    const b = boardOf(board)
    if (!b) return
    if (P.tool === 'rect' || P.tool === 'ellipse' || P.tool === 'polygon' || P.tool === 'star' || P.tool === 'line') return startDraw(e, board, P.tool)
    if (P.tool === 'connector') return startConnect(e, board)
    if (P.tool === 'eyedropper') return eyedrop(e, board)
    if (P.tool === 'text') return startText(e, board)
    if (P.tool === 'pen') return startPen(e, board)
    if (P.tool === 'pencil' && over) return startPencil(e, b)
    if (P.tool === 'markup' && over) return startMark(e, over)
    if (P.tool !== 'select') return
    const same = board === P.sel.board
    const scope = same ? P.sel.scope : null
    const current = same ? P.sel.ids : []
    const placed = committed(board)
    const pt = toBoard(board, e.clientX, e.clientY)
    const hitOptions = { scope, tolerance: REACH / P.zoom, fonts: P.fonts }
    const before = P.sel
    // a press on the path being edited leaves its points unchosen (and a drag moves it); anywhere else leaves the points
    const editing = nodesRef.current
    if (editing) {
      const q = board === editing.board ? placed.get(editing.id) : undefined
      if (q && !q.locked && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const subs = subsOf(q.layer)
        const zoom = P.zoom
        if (subs && segmentAt(subs, pt, zoom, nodeMatrix(q)) && pointPress(false, false, true, e.altKey, false) === 'insert') {
          startMove(e, board, [editing.id], {
            click: () => {
              if (nodesRef.current?.session !== editing.session) return
              changeNode(editing, (current, paths) => {
                const hit = segmentAt(paths, pt, zoom, nodeMatrix(current))
                if (!hit) return null
                const { sub: s, seg, t } = hit
                return { s, i: seg + 1, next: insertAnchor(paths[s], seg, t), split: true }
              })
            },
            drag: () => {
              nodeSelection.current++
              setNodes(current => current?.session === editing.session ? { ...current, sel: null } : current)
            }
          })
          return
        }
      }
      if (over && !e.shiftKey && !e.ctrlKey && !e.metaKey && hitTest(b, pt, hitOptions)?.id === editing.id) {
        nodeSelection.current++
        setNodes({ ...editing, sel: null })
        startMove(e, board, [editing.id])
        return
      }
      setNodes(null)
    }
    const picked = over ? hitTarget(b, pt, { ...hitOptions, includeLocked: true }) : null
    const hit = picked ? placed.get(picked.layer.id) : undefined
    const mods = { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }
    switch (pressAction(picked, mods)) {
      case 'marquee':
        if (mods.ctrl || mods.shift) {
          const clickHit = picked?.locked ? undefined : hit
          return startMarquee(e, board, scope, current, before, clickHit)
        }
        // Nothing drawn here, but inside what's selected (between a group's layers): drag the selection.
        if (!hit && over && current.some(id => placed.get(id) && inside(placed.get(id)!, pt)) && startMove(e, board, current)) return
        P.onSelect({ board, ids: [], scope: null })
        return startMarquee(e, board, null, [], before)
      case 'toggle':
        return toggleHit(board, hit!, scope, current)
      case 'move': {
        const id = hit!.layer.id
        const ids = current.includes(id) ? current : [id]
        if (!current.includes(id)) P.onSelect({ board, ids, scope: parentOf(placed, id) })
        startMove(e, board, ids)
        return
      }
    }
  }

  const onContextMenu = (e: React.MouseEvent) => {
    if (cur()) return
    if (pencilRef.current) stopDrag.current?.()
    if (stopDrag.current) {
      e.preventDefault()
      return
    }
    const P = pr.current
    const over = boardAt(e.clientX, e.clientY)
    const board = over ?? P.sel.board
    const b = boardOf(board)
    if (!b) return
    const same = board === P.sel.board
    const scope = same ? P.sel.scope : null
    const hit = over ? hitTest(b, toBoard(board, e.clientX, e.clientY), {
      scope, tolerance: REACH / P.zoom, fonts: P.fonts, includeLocked: true, preferred: same ? P.sel.ids : undefined
    }) : null
    // Inside what's selected (picked in the Layers panel, say, and mostly under other artwork) the menu is for it. A
    // selection as big as a backdrop doesn't hold the menu from what's on it.
    const onSel = same && !!over && P.sel.ids.some(id => {
      const q = committed(board).get(id)
      if (!q || q.hidden || !inside(q, toBoard(board, e.clientX, e.clientY))) return false
      const r = boundsOf(corners(q))
      return r.w * r.h < (b.width * b.height) / 2
    })
    const target = onSel ? P.sel : hit ? (
      same && P.sel.ids.includes(hit.id) ? P.sel : { board, ids: [hit.id], scope: parentOf(committed(board), hit.id) }
    ) : { board, ids: [], scope }
    P.onContextMenu(e, target)
  }

  // A double-click goes straight to the artwork under the pointer, through every group around it: a text layer is edited,
  // the caret under the pointer; a path shows its points; anything else is selected inside its group. The breadcrumbs lead
  // back out to the groups. In the text being edited it selects a word.
  const onDoubleClick = (e: React.MouseEvent) => {
    const P = pr.current
    if (cur()) return selectWord()
    if (P.tool !== 'select') return
    const over = boardAt(e.clientX, e.clientY)
    const b = over ? boardOf(over) : undefined
    if (!over || !b) return
    const pt = toBoard(over, e.clientX, e.clientY)
    // on the path being edited, a double-click belongs to its points, whatever is drawn over it
    const editing = nodesRef.current
    const q = editing?.board === over ? committed(over).get(editing.id) : undefined
    const subs = q && subsOf(q.layer)
    if (subs && segmentAt(subs, pt, P.zoom, nodeMatrix(q))) return
    const found = leafAt(b, pt, { tolerance: REACH / P.zoom, fonts: P.fonts })
    if (!found) return
    const { layer: hit, parent: scope } = found
    if (hit.type === 'text') return startEdit(over, { id: hit.id }, pt)
    if (hit.type === 'path') {
      if (nodesRef.current?.board !== over || nodesRef.current.id !== hit.id) startNodes(over, hit.id)
      return
    }
    if (hit.type === 'instance') {
      // no editing inside instances in 1b: the instance is chosen and the panel's field for the part under the pointer opens
      P.onSelect({ board: over, ids: [hit.id], scope })
      const q = committed(over).get(hit.id)
      const inv = q ? invert(q.matrix) : null
      const part = inv ? partAt(P.file.design, hit as Layer & { type: 'instance' }, apply(inv, pt)) : null
      return P.onPart?.(hit.id, part?.id ?? null)
    }
    P.onSelect({ board: over, ids: [hit.id], scope })
  }

  /** The selection of the text being edited, or its caret, on the artboard (screen pixels). */
  const textMarks = (q: Placed, c: Caret) => {
    const at = (x: number, y: number) => fromBox(q, [x, y])
    if (c.s === c.e) {
      if (!stops.length) return null
      const s = stopFor(stops, c.s, edit?.line)
      // square to the path for text along one (R28)
      const [a, b] = caretLine(s)
      const [p0, p1] = [at(a[0], a[1]), at(b[0], b[1])]
      // keyed by where it is, so it starts each blink showing
      return <line key={`c${c.s}:${s.line}`} className="de-text-caret" x1={p0[0] * z} y1={p0[1] * z} x2={p1[0] * z} y2={p1[1] * z} />
    }
    const out: React.ReactNode[] = []
    if (stops.some(s => s.angle !== undefined)) {
      // along a path: a band between each two stops in the selection, following the path (R28)
      const on = stops.filter(s => s.index >= c.s && s.index <= c.e)
      for (let i = 1; i < on.length; i++) {
        const [a0, a1] = caretLine(on[i - 1])
        const [b0, b1] = caretLine(on[i])
        out.push(<polygon key={i} className="de-text-sel" points={pts([at(...a0), at(...b0), at(...b1), at(...a1)], z)} />)
      }
      return out
    }
    const lines = new Set(stops.map(s => s.line))
    for (const line of lines) {
      const on = stops.filter(s => s.line === line && s.index >= c.s && s.index <= c.e)
      if (on.length < 2) continue
      const [x0, x1] = [Math.min(...on.map(s => s.x)), Math.max(...on.map(s => s.x))]
      const { y, height } = on[0]
      out.push(<polygon key={line} className="de-text-sel" points={pts([at(x0, y), at(x1, y), at(x1, y + height), at(x0, y + height)], z)} />)
    }
    return out
  }
  /** Where the hidden textarea sits: at the caret, so the IME's window and the emoji panel open beside it. */
  const inputAt = (q: Placed | undefined): React.CSSProperties => {
    if (!q || !caret || !stops.length) return { left: 0, top: 0 }
    const s = stopFor(stops, caret.back ? caret.s : caret.e, edit?.line)
    const [x, y] = fromBox(q, [s.x, s.y])
    return { left: x * z, top: y * z, height: Math.max(1, s.height * z), fontSize: Math.max(1, s.height * z * 0.8) }
  }

  /** The path whose points are being edited, as drawn now (a drag's preview too), and its subpaths. */
  const nodeQ = nodes ? placedBy.get(nodes.board)?.get(nodes.id) : undefined
  const nodeEditMatrix = nodeQ ? nodeMatrix(nodeQ) : null
  const nodeSubs = nodeQ?.layer.type === 'path' && !nodeQ.locked ? subsOf(nodeQ.layer) : null
  const nodeData = useMemo(() => {
    if (!nodes) return undefined
    const board = p.file.design.artboards.find(a => a.id === nodes.board)
    const layer = board && layerIndex(board.layers).get(nodes.id)
    return layer?.type === 'path' ? layer.d : undefined
  }, [p.file, nodes?.board, nodes?.id])
  const nodeSel = selectedPointOn(nodes?.sel ?? null, nodeData)
  useEffect(() => {
    const stale = nodes?.sel
    if (stale && !nodeSel) setNodes(current => current?.sel === stale ? { ...current, sel: null } : current)
  }, [nodes?.sel, nodeSel])
  /** An outline through the pen's anchors (artboard pixels), for the overlay. */
  const penPath = (anchors: Anchor[], closed: boolean) => pathToString(transformPath(pathSegs([{ anchors, closed }]), [z, 0, 0, z, 0, 0]))
  const penHover = (e: React.PointerEvent) => {
    const s = penRef.current
    if (!s || pr.current.tool !== 'pen' || e.buttons !== 0) return
    const to = toBoard(s.board, e.clientX, e.clientY)
    if (s.hover && s.hover[0] === to[0] && s.hover[1] === to[1]) return
    s.hover = to
    syncPen()
  }

  const layout = placeBoards(p.boards.map(b => b.a), p.starts, z)
  const cls = `de-row tool-${p.tool}${space ? ' panning-ready' : ''}${panning ? ' panning' : ''}`
  return (
    <div
      className={cls}
      ref={rowRef}
      style={{ padding: p.pad, visibility: p.ready ? undefined : 'hidden' }}
      onPointerDown={onPointerDown}
      onContextMenu={onContextMenu}
      onPointerMove={penHover}
      onMouseDown={e => {
        // the middle button doesn't autoscroll, and a press placing the caret keeps focus in the text
        if (e.button === 1 || keepFocus.current) e.preventDefault()
        keepFocus.current = false
      }}
      onDoubleClick={onDoubleClick}
    >
      <div className="de-boards-area" style={{ width: layout.width, height: layout.height }}>
      {p.boards.map((board, i) => {
        const { a } = board
        const { parts, error } = renderedPreviews?.get(a.id) ?? board
        const w = a.width * z
        const h = a.height * z
        const placed = placedBy.get(a.id)
        const chosen = p.sel.board === a.id ? p.sel.ids.map(id => placed?.get(id)).filter((x): x is Placed => !!x) : []
        const one = !edit && !nodes && handlesFor(p.tool) && chosen.length === 1 && !chosen[0].locked && chosen[0].layer.type !== 'connector' ? chosen[0] : null
        const scope = p.sel.board === a.id && p.sel.scope ? placed?.get(p.sel.scope) : undefined
        const flashed = p.flash ? p.flash.ids.map(id => placed?.get(id)).filter((x): x is Placed => !!x) : []
        const handles = one ? handlePoints(one) : null
        const rot = one ? rotateHandle(one, z) : null
        // the editor aids (R25), as drawn now (a guide drag's preview too); only this overlay ever draws them
        const aided = design.artboards.find(x => x.id === a.id) ?? a
        const grid = p.grid && aided.grid ? aided.grid : null
        const bands = grid ? gridLines(aided).bands : []
        const tint = grid?.color ?? GRID_COLOR
        const square = grid?.size && grid.size * z >= 4 ? squareLines(grid.size, a.width, a.height, z) : ''
        const shownGuides = p.guides ? aided.guides ?? [] : []
        const grab = !edit && !nodes && handlesFor(p.tool)
        return (
          <div key={a.id} className="de-cell" style={{ left: layout.at[i].x, top: layout.at[i].y, gap: GAP }}>
          <figure className={`de-board-wrap${p.sel.board === a.id ? ' current' : ''}`} style={{ width: w }}>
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
              {error || !parts ? (
                <div className="de-board de-board-error">{error}</div>
              ) : (
                <BoardSvg parts={parts} className={`de-board${a.background ? '' : ' clear'}`} artboard={a.id} idPrefix={p.draw.idPrefix} scroller={p.scroller} zoom={z} paint={api.boardPaint}
                  moving={previewBoard === a.id && renderedPreviews?.get(a.id)?.parts === parts ? shown?.moving : undefined} />
              )}
              <svg className="de-over" width={w} height={h} aria-hidden>
                {grid && (
                  <g className="de-lgrid">
                    {bands.map((r, i) => (
                      <rect key={i} x={r.x * z} y={r.y * z} width={r.w * z} height={r.h * z} fill={tint} />
                    ))}
                    {square && <path d={square} stroke={tint} />}
                  </g>
                )}
                {shownGuides.map((g, i) => {
                  const [x1, y1, x2, y2] = g.axis === 'x' ? [g.at * z, 0, g.at * z, h] : [0, g.at * z, w, g.at * z]
                  return (
                    <g key={`guide${i}`} className="de-rguide-g">
                      <line className="de-rguide" x1={x1} y1={y1} x2={x2} y2={y2} />
                      {grab && (
                        <line
                          className="de-rguide-hit"
                          x1={x1}
                          y1={y1}
                          x2={x2}
                          y2={y2}
                          style={{ cursor: g.axis === 'x' ? 'col-resize' : 'row-resize' }}
                          onPointerDown={e => startGuide(e, a.id, g.axis, i)}
                        />
                      )}
                    </g>
                  )
                })}
                {scope && !nodes && <polygon className="de-scope" points={pts(corners(scope), z)} />}
                {p.flash?.ids.includes(a.id) && <rect key={`b${p.flash.n}`} className="de-flash" width={w} height={h} />}
                {flashed.map(f => (
                  <polygon key={`${f.layer.id}:${p.flash!.n}`} className="de-flash" points={pts(corners(f), z)} />
                ))}
                {/* while a path's points are edited, its box would only hide them */}
                {chosen.filter(c => c.layer.id !== nodes?.id).map(c => (
                  <polygon key={c.layer.id} className={`de-sel de-layer-outline${c.locked ? ' locked' : ''}`} points={pts(corners(c), z)} />
                ))}
                {guides?.board === a.id &&
                  guides.lines.map((g, i) =>
                    g.axis === 'x' ? (
                      <line key={i} className="de-guide" x1={g.at * z} x2={g.at * z} y1={g.from * z} y2={g.to * z} />
                    ) : (
                      <line key={i} className="de-guide" y1={g.at * z} y2={g.at * z} x1={g.from * z} x2={g.to * z} />
                    )
                  )}
                {gaps?.board === a.id &&
                  gaps.list.map((g, i) => {
                    // a measure line with a tick at each end, and its label on a backing; sizes are screen pixels
                    const [x1, y1, x2, y2] = g.axis === 'x' ? [g.from * z, g.at * z, g.to * z, g.at * z] : [g.at * z, g.from * z, g.at * z, g.to * z]
                    const text = gapLabel(g.px)
                    const t = 3
                    return (
                      <g key={`gap${i}`} className="de-gap">
                        <line x1={x1} y1={y1} x2={x2} y2={y2} />
                        {g.axis === 'x' ? (
                          <path d={`M${x1} ${y1 - t}V${y1 + t}M${x2} ${y2 - t}V${y2 + t}`} />
                        ) : (
                          <path d={`M${x1 - t} ${y1}H${x1 + t}M${x2 - t} ${y2}H${x2 + t}`} />
                        )}
                        <text x={(x1 + x2) / 2} y={(y1 + y2) / 2} textAnchor="middle" dominantBaseline="central">
                          {text}
                        </text>
                      </g>
                    )
                  })}
                {draft?.board === a.id &&
                  (draft.closed ? (
                    <polygon className="de-draft" points={pts(draft.pts, z)} />
                  ) : (
                    <polyline className="de-draft" points={pts(draft.pts, z)} />
                  ))}
                {pencilView?.board === a.id && (pencilView.texture ? (
                  <g transform={`scale(${z})`} pointerEvents="none">
                    <BrushTexturePreview kind={pencilView.texture} size={pencilView.size}
                      ink={grow(boundsOf(pencilView.points.map(({ x, y }) => [x, y])), pencilView.size / 2)}>
                      <polyline points={pencilView.points.map(({ x, y }) => `${x},${y}`).join(' ')} fill="none"
                        stroke={PEN_PROPS.stroke} strokeWidth={pencilView.size} strokeLinecap="round" strokeLinejoin="round" />
                    </BrushTexturePreview>
                  </g>
                ) : (
                  <polyline
                    className="de-pencil-line"
                    points={pencilView.points.map(({ x, y }) => `${x * z},${y * z}`).join(' ')}
                    fill="none" stroke={PEN_PROPS.stroke} strokeWidth={pencilView.size * z} pointerEvents="none"
                  />
                ))}
                {(p.marks?.board === a.id || markView?.board === a.id) && (
                  <g className="de-marks">
                    {[...(p.marks?.board === a.id ? p.marks.strokes : []), ...(markView?.board === a.id ? [markView.points] : [])].map((s, i) => (
                      <g key={i}>
                        <polyline className="de-mark-halo" points={pts(s, z)} />
                        <polyline className="de-mark" points={pts(s, z)} />
                      </g>
                    ))}
                  </g>
                )}
                {penView?.board === a.id && penView.anchors.length > 0 && (
                  <>
                    {penView.hover && <path className="de-pen-rubber" d={penPath([penView.anchors[penView.anchors.length - 1], { x: penView.hover[0], y: penView.hover[1] }], false)} />}
                    {penView.anchors.length > 1 && <path className="de-line-halo" d={penPath(penView.anchors, false)} />}
                    {penView.anchors.length > 1 && <path className="de-pen-line" d={penPath(penView.anchors, false)} />}
                    {penView.anchors.map((q, i) => {
                      const last = i === penView.anchors.length - 1
                      return (
                        <g key={i}>
                          {last && [q.in, q.out].map((h, k) => h && (
                            <g key={k}>
                              <line className="de-node-arm" x1={q.x * z} y1={q.y * z} x2={h[0] * z} y2={h[1] * z} />
                              <circle className="de-node-handle" cx={h[0] * z} cy={h[1] * z} r={3.5} />
                            </g>
                          ))}
                          <rect className={`de-node${i === 0 ? ' first' : ''}${last ? ' on' : ''}`} x={q.x * z - 3.5} y={q.y * z - 3.5} width={7} height={7} />
                        </g>
                      )
                    })}
                  </>
                )}
                {nodes?.board === a.id && nodeQ && nodeEditMatrix && nodeSubs &&
                  nodeSubs.map((sub, si) => {
                    const line = pathToString(transformPath(pathSegs([sub]), [nodeEditMatrix[0] * z, nodeEditMatrix[1] * z, nodeEditMatrix[2] * z, nodeEditMatrix[3] * z, nodeEditMatrix[4] * z, nodeEditMatrix[5] * z]))
                    return <g key={si}>
                      <path className="de-line-halo" d={line} />
                      <path className="de-pen-line" d={line} />
                      {sub.anchors.map((q, i) => {
                        const chosen = nodeSel?.s === si && nodeSel.i === i
                        const [x, y] = apply(nodeEditMatrix, [q.x, q.y])
                        return (
                          <g key={i}>
                            {chosen && [['in', q.in], ['out', q.out]].map(([which, h]) => {
                              if (!h) return null
                              const [hx, hy] = apply(nodeEditMatrix, h as Point)
                              return (
                                <g key={which as string}>
                                  <line className="de-line-halo" x1={x * z} y1={y * z} x2={hx * z} y2={hy * z} />
                                  <line className="de-node-arm" x1={x * z} y1={y * z} x2={hx * z} y2={hy * z} />
                                  <circle className="de-node-handle" cx={hx * z} cy={hy * z} r={5} onDoubleClick={e => e.stopPropagation()} onPointerDown={e => startNode(e, a.id, nodeQ, si, i, which as 'in' | 'out')} />
                                </g>
                              )
                            })}
                            <rect
                              className={`de-node${chosen ? ' on' : ''}`}
                              x={x * z - 5}
                              y={y * z - 5}
                              width={10}
                              height={10}
                              rx={isSmoothAt(sub, i) ? 5 : 0}
                              onDoubleClick={e => {
                                e.stopPropagation()
                                if (!e.altKey && pointPress(true, false, false, e.altKey, true) === 'toggle') {
                                  toggleNode(a.id, nodeQ, si, i)
                                }
                              }}
                              onPointerDown={e => startNode(e, a.id, nodeQ, si, i, 'anchor')}
                            />
                          </g>
                        )
                      })}
                    </g>
                  })}
                {link?.board === a.id && (
                  <>
                    {link.target && <polygon className="de-sel" points={pts(corners(link.target), z)} />}
                    <line className="de-draft" x1={link.from[0] * z} y1={link.from[1] * z} x2={link.to[0] * z} y2={link.to[1] * z} />
                  </>
                )}
                {edit?.board === a.id && editing && <polygon className="de-sel" points={pts(corners(editing), z)} />}
                {edit?.board === a.id && editing && caret && textMarks(editing, caret)}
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
              {edit?.board === a.id && (
                <textarea
                  ref={ta}
                  className="de-text-input"
                  style={inputAt(editing)}
                  aria-label="Text"
                  readOnly={p.contextBusy}
                  spellCheck={false}
                  autoComplete="off"
                  onInput={onTextInput}
                  onKeyDown={onTextKey}
                  onKeyUp={syncCaret}
                  onSelect={syncCaret}
                  onBlur={onTextBlur}
                  onCompositionStart={() => void (composing.current = true)}
                  onCompositionEnd={() => {
                    composing.current = false
                    syncCaret()
                  }}
                />
              )}
            </div>
          </figure>
          {a.reference?.placement === 'beside' && (
            <figure className="de-board-wrap de-reference-board" style={{ width: w }}
              onPointerDown={e => { if (e.button === 0 && !spaceRef.current && p.tool !== 'hand') e.stopPropagation() }}
              onDoubleClick={e => e.stopPropagation()}
              onContextMenu={e => { e.stopPropagation(); e.preventDefault() }}
            >
              <figcaption className="de-board-name">Reference <span className="muted">{a.name}</span></figcaption>
              {board.besideUrl
                ? <img src={board.besideUrl} alt={`Reference for ${a.name}`} draggable={false} style={{ width: w, height: h, opacity: a.reference.opacity }} />
                : <div className="de-board-error" style={{ width: w, height: h }}>Reference image unavailable</div>}
            </figure>
          )}
          </div>
        )
      })}
      </div>
      {box && <div className="de-marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      {nodeSubs && p.scroller.current?.parentElement && createPortal(
        <div className="de-points-hint" role="status">{EDIT_POINTS_HINT}</div>,
        p.scroller.current.parentElement
      )}
      {p.rulers &&
        createPortal(
          <Rulers
            scroller={p.scroller}
            zoom={z}
            boardEls={() => boardEls.current}
            selected={p.sel.board}
            layout={p.boards}
            starts={p.starts}
            onPress={(e, axis, board) => startGuide(e, board, axis, null)}
          />,
          p.rulers
        )}
    </div>
  )
}
