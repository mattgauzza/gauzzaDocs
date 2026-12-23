import type { ArrangeDirection } from '../../../shared/design/arrange'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type FontSource, fontsFor, namesFonts, newFonts } from '../../../shared/design/fonts'
import { sameBrush } from '../../../shared/design/brushes'
import type { BooleanOp } from '../../../shared/design/boolean'
import { fin } from '../../../shared/design/geometry'
import { KIT_PREFIX, kitPanel } from '../../../shared/design/kit'
import { DEFAULT_DESIGN_PRESET, newDesign, walk } from '../../../shared/design/model'
import { describeOps } from '../../../shared/history/describe'
import { COMPACT_SUMMARY, compactLine } from '../../../shared/design/compact'
import { designPrintHtml } from '../../../shared/design/print'
import { type Downgrade, designToParts } from '../../../shared/design/render'
import { LayerReuse } from '../../../shared/design/reuse'
import { IMAGE_FILE_TOO_LARGE, MAX_IMAGE_FILE, MAX_SVG_BYTES, SVG_TOO_LARGE, imageInfo } from '../../../shared/design/svgClean'
import type { Artboard, BrushDef, Design, DesignFile, FontRef, Layer } from '../../../shared/design/types'
import { layersIn } from '../../../shared/design/validate'
import { isPicture, stem } from '../../../shared/kinds'
import { useNotice } from '../shell/Notice'
import { applyDesignOp } from '../../../shared/ops/design'
import { needsLibraryRefresh } from '../../../shared/ops/brushIds'
import { applyAnimate, type AnimatePatch } from '../../../shared/ops/designAnimate'
import { type DesignDoc, locate, nextName, paintOf } from '../../../shared/ops/designLayers'
import type { OpServices } from '../../../shared/ops/types'
import type { AgentInfo, AgentOp, CommentAnchor, FilePayload } from '../../../shared/types'
import type { EditorHandle, EditorProps, MenuItem, MenuName, StatusItem } from '../editor'
import { BRUSHES_CHANGED, OPEN_BRUSH_PACKS, api, type DesignKitResult, type Project } from '../lib'
import { ContextMenu } from '../shell/Projects'
import { stepZoom } from '../shell/zoom'
import { Canvas, type CanvasHandle, type CanvasOps, type Drawn, type PanelEdit, type Sel } from './Canvas'
import { Layers } from './Layers'
import { kitRefresh, refreshKitWhileEditing } from './kitRefresh'
import { ARRANGE_KEYS, brushChoices, brushForDesign, brushLibraryRows, drawTarget, duplicateOps, groupTargets, layerDropOps, layerMenu, moveRowOps, pencilBrush, scopeAfterDuplicate } from './layerRows'
import { Library } from './Library'
import { importMessage, svgSize } from './svgFile'
import { type AlignEdge, Props, type TextRange } from './Props'
import { READY, Tools } from './ToolStrip'
import { type PencilSettings, type Tool, TOOL_KEYS, boardInView } from './tools'
import { thumbnailSize } from './raster'
import { thumbnailSvg } from './thumbnail'
import { type BoardRows, ONE_COLUMN, ONE_ROW } from '../../../shared/design/boardRows'
import { NewArtboardDialog, SaveTemplateDialog } from './BoardDialogs'
import { LinkDialog, type LinkPick } from './LinkDialog'
import { linkedPath, useBoardLinks } from './boardLinks'
import { keepUnchanged } from '../../../shared/ops/keepUnchanged'
import { linkedKitItem } from '../../../shared/design/kit'
import { carryLinks, linkGrafter } from '../../../shared/ops/designLink'
import { linkSheetPath } from '../../../shared/sheet/docChart'
import { templateOf } from './boardTemplate'
import { LayoutDialog } from './LayoutDialog'
import { layoutTemplates } from './layoutTemplates'
import { PAD, fitBoards, gridCells } from './boardGrid'
import { LAYERS_MIME, drawnLayer, heldLayers, holdLayers, pasteOp } from './layerClipboard'
import { markPicture, markPictureSize } from './markPicture'
import type { Stroke } from '../../../shared/design/marks'
import { Timeline, type TimingEdit } from './TimelinePanel'
import { playheadAt } from './timeline'
import { TextSessions, runsIn } from './textSession'
import { type LastChange, historyShortcut, joinsStep, previewSlot, serial, trimUndo, typing } from './undo'
import { DesignSaves, DesignThumbs, LaterThumbs } from './saves'
import { forgetInlined } from './bitmapTiles'
import { designChange, type DesignAgent } from './change'
import { copyStyle, styleToPaste } from './styleClipboard'
import { type Placed, crumbs, deltaIn, layersOn, placeTouched, placedOn, sameStyle, selectableInScope } from './selection'
import './design.css'
import { Musing } from '../shell/Musing'

/**
 * The design editor (.gdesign): every artboard in rows (boardGrid.ts) on a neutral canvas, drawn by the one renderer
 * (designToSvg, raster mode) as inline SVG, with zoom (Ctrl+scroll, the toolbar or View), the layers panel on the left
 * and the selected layer's properties on the right. Everything that changes the design, the person's clicks and drags
 * as much as an agent's ops, goes through applyDesignOp (shared/ops/design.ts) exactly as on disk, one at a time, each
 * one undo step: an agent's named for it ("Claude: added 3 layers"), the person's for what it did ("set fill on Logo").
 * Undo keeps up to 100 designs and about 256 MB of them (trimUndo). Fonts are measured with the installed faces the worker finds, and diagrams are laid out by the
 * worker too (ELK can't run in this window). Layers an agent touches flash in its color.
 */

/** Zoom levels, as a share of the design's own pixels. */
const ZOOMS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4]
/** The picture types the picker offers. */
const PICTURE_FILES = 'image/png,image/jpeg,image/gif,image/webp'
/** How much of a picture file its header needs, to know its size. */
const PICTURE_HEAD = 1024 * 1024
/** How far Ctrl+D puts a copy from its layer. */
const COPY_OFFSET = 10

interface Step { file: DesignFile; label: string }

const P = {
  undo: 'M7 19v-2h7.1q1.58 0 2.74-1T18 13.5T16.84 11T14.1 10H7.8l2.6 2.6L9 14L4 9l5-5l1.4 1.4L7.8 8h6.3q2.43 0 4.16 1.58T20 13.5t-1.74 3.93T14.1 19z',
  redo: 'M9.9 19q-2.43 0-4.16-1.58T4 13.5t1.74-3.92T9.9 8h6.3l-2.6-2.6L15 4l5 5l-5 5l-1.4-1.4l2.6-2.6H9.9q-1.58 0-2.74 1T6 13.5T7.16 16t2.74 1H17v2z',
  out: 'M19 13H5v-2h14v2z',
  in: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z'
}
const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d={d} />
  </svg>
)

const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`
const r2 = (v: number) => Math.round(v * 100) / 100

/** Every layer on every artboard, groups' children included. */
function layerTotal(design: Design): number {
  let n = 0
  for (const a of design.artboards) n += layersIn(a.layers)
  return n
}

/** Numbers each editor, so the ids its canvas draws are its own (two tabs can hold copies of one design). */
let editors = 0
/** View > Snap to layers: on until switched off, kept for the session and shared by every open design. */
let snapOn = true
/** View > Rulers (off until switched on), Guides and Layout grid (on until switched off): for the session, as snapping (R25). */
const view = { rulers: false, guides: true, grid: true, timeline: false }

const fontKey = (r: FontRef) => `${r.family.toLowerCase()}|${r.weight}|${r.style}|${r.postscript ?? ''}`

/** The layers and artboards an op's result names ({ ids }, { id }, an apply's results), to flash. */
function touched(result: unknown): string[] {
  const out = new Set<string>()
  const go = (v: unknown, depth: number): void => {
    if (!v || typeof v !== 'object' || depth > 3) return
    if (Array.isArray(v)) return v.forEach(x => go(x, depth + 1))
    const o = v as Record<string, unknown>
    if (Array.isArray(o.ids)) for (const id of o.ids) if (typeof id === 'string') out.add(id)
    if (typeof o.id === 'string') out.add(o.id)
    if (Array.isArray(o.results)) go(o.results, depth + 1)
  }
  go(result, 0)
  return [...out]
}

export default function DesignEditor(props: EditorProps) {
  const propsRef = useRef(props)
  propsRef.current = props
  const loaded = props.payload.kind === 'design' ? props.payload : null
  const [file, setFileState] = useState<DesignFile>(() => loaded?.file ?? { design: newDesign(DEFAULT_DESIGN_PRESET), assets: {} })
  const fileRef = useRef(file)
  const kitRef = useRef<DesignKitResult | null>(null)
  const kitProject = useRef<Project | null>(null)
  const markingKit = useRef(false)
  const kitReady = useRef(false)
  const kitNotes = useRef<string[]>([])
  const shownKitNotes = useRef(new Set<string>())
  const [fonts, setFonts] = useState<FontSource | null>(null)
  /** The fonts the drawing and the ops measure with, and the design they were loaded for. */
  const fontsRef = useRef<{ source: FontSource; built: Design } | null>(null)
  const [failed, setFailed] = useState('')
  const failedRef = useRef('')
  const [zoom, setZoomState] = useState<number | null>(null) // null until the first fit
  const zoomRef = useRef(1)
  /** The artboards' rows, by the index each starts at: chosen when they're fitted, and when one comes or goes; zooming keeps them. */
  const [starts, setStarts] = useState<number[]>([])
  const [layoutOpen, setLayoutOpen] = useState(false)
  const [boardDialog, setBoardDialog] = useState<'new' | 'save' | 'link' | 'relink' | null>(null)
  const anchor = useRef<{ x: number; y: number } | null>(null)
  const [notes, setNotes] = useState<string[]>(loaded?.notes ?? [])
  const [notesOpen, setNotesOpen] = useState(false)
  const past = useRef<Step[]>([])
  const future = useRef<Step[]>([])
  /** The last change that a following one of the same kind may join (see MERGE_MS). */
  const lastMerge = useRef<LastChange | null>(null)
  /**
   * What the panel shows while a gesture in it is under way (a gradient stop dragged): the canvas draws the design with
   * these props set, through the op's own code, and nothing is applied until the gesture ends.
   */
  const [panelEdit, setPanelEdit] = useState<PanelEdit | null>(null)
  /** Where the newest panel preview is held, so a set clears the one it went out with (see previewSlot). */
  const [panelSlot] = useState(() => previewSlot<PanelEdit>(setPanelEdit))
  /** What the file on disk holds: a save sends only the other assets. */
  const saves = useRef(new DesignSaves(loaded?.file.assets ?? {}))
  /** The thumbnail saves carry: drawn after a save when the file's doesn't show the design saved. */
  const thumbs = useRef(new DesignThumbs(loaded?.file))
  /** The saves whose thumbnail is drawn once they're written (they went out marked stale), with what they saved. */
  const staleSaves = useRef(new WeakMap<FilePayload, DesignFile>())
  /** Thumbnails of saved designs, drawn when the editor is idle; a newer save cancels an older one's. */
  const laterThumbs = useRef<LaterThumbs<DesignFile> | null>(null)
  /** Ops, undo and redo, one at a time in the order asked for (so an undo comes after a text session's commit). */
  const enqueue = useRef(serial()).current
  const scroller = useRef<HTMLDivElement>(null)
  const canvas = useRef<CanvasHandle>(null)
  const root = useRef<HTMLDivElement>(null)
  const [sel, setSelState] = useState<Sel>(() => ({ board: file.design.artboards[0]?.id ?? '', ids: [], scope: null }))
  const board = file.design.artboards.find(a => a.id === sel.board) ?? file.design.artboards[0]
  const animation = board?.animation
  const [timingEdit, setTimingEdit] = useState<TimingEdit | null>(null)
  const timingPreview = useMemo(() => {
    if (!timingEdit || board !== timingEdit.board) return null
    const copy = structuredClone(board)
    const { list, index } = locate(copy, timingEdit.id)
    applyAnimate(list[index], timingEdit.patch, copy)
    return { ...file.design, artboards: file.design.artboards.map(a => a === board ? copy : a) }
  }, [board, file.design, timingEdit])
  const [time, setTime] = useState<number | null>(null)
  const [playback, setPlayback] = useState<{ start: number; clock: number } | null>(null)
  const previewTime = time !== null && animation ? Math.min(time, animation.duration) : null
  const scrubTime = (next: number | null) => {
    setPlayback(null)
    setTime(next)
  }
  const togglePlayback = () => {
    if (!animation) return
    if (playback) {
      setPlayback(null)
      return
    }
    const start = previewTime !== null && previewTime < animation.duration ? previewTime : 0
    setTime(start)
    setPlayback({ start, clock: performance.now() })
  }
  const duration = animation?.duration
  const loop = animation?.loop
  useLayoutEffect(() => {
    if (!props.active || duration === undefined) setPlayback(null)
    if (duration === undefined) setTime(null)
  }, [props.active, duration])
  useLayoutEffect(() => {
    if (!props.active || !playback || duration === undefined) return
    const tick = (now: number) => {
      const frame = playheadAt(playback.start, playback.clock, now, duration, !!loop)
      setTime(frame.s)
      if (frame.done) setPlayback(null)
      else request = requestAnimationFrame(tick)
    }
    let request = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(request)
  }, [props.active, playback, duration, loop])

  const [context, setContext] = useState<{ at: { x: number; y: number }; target: Sel; file: DesignFile } | null>(null)
  const pendingContext = useRef(0)
  const [contextBusy, setContextBusy] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const selRef = useRef(sel)
  /**
   * Markup shown over an artboard: what the person is drawing for a comment (`draft`), or a comment's own, shown when
   * it's clicked. Never part of the design, so nothing here is an op or an undo step.
   */
  const [marks, setMarksState] = useState<{ board: string; strokes: Stroke[]; draft: boolean } | null>(null)
  const marksRef = useRef(marks)
  const setMarks = (m: typeof marks) => {
    marksRef.current = m
    setMarksState(m)
  }
  const addMark = (board: string, stroke: Stroke) => {
    const m = marksRef.current
    setMarks({ board, strokes: m?.draft && m.board === board ? [...m.strokes, stroke] : [stroke], draft: true })
  }
  const undoMark = () => {
    const m = marksRef.current
    if (m?.draft) setMarks(m.strokes.length > 1 ? { ...m, strokes: m.strokes.slice(0, -1) } : null)
  }
  /** Opens the comment box on what was drawn (commentAnchor hands it over). */
  const commentOnMarks = () => {
    if (!marksRef.current?.draft) return say('Draw on the artboard first.')
    setTool('select')
    propsRef.current.comment?.()
  }
  const select = (s: Sel) => {
    if (marksRef.current && toolRef.current === 'select') setMarks(null)
    if (s.board !== selRef.current.board) scrubTime(null)
    selRef.current = s
    setSelState(s)
  }
  const openContext = (e: React.MouseEvent, target: Sel) => {
    e.preventDefault()
    if (pendingContext.current || fileRef.current !== file) return
    if (target.ids.length && target !== selRef.current) select(target)
    setContext({ at: { x: e.clientX, y: e.clientY }, target, file })
  }
  useEffect(() => {
    if (!props.active) setContext(null)
  }, [props.active])
  useEffect(() => {
    if (!props.active) return
    const key = (e: KeyboardEvent) => {
      if (pendingContext.current) {
        const target = e.target as Node | null
        if (target && target !== document.body && !root.current?.contains(target)) return
        const mod = (e.ctrlKey || e.metaKey) && !e.altKey
        const k = e.key.toLowerCase()
        if (mod && k === 'z' && !e.shiftKey) live.current.undo()
        else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) live.current.redo()
        e.preventDefault()
        e.stopImmediatePropagation()
        return
      }
      if (!context || e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setContext(null)
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [props.active, context])
  const holdContextQueue = (job: () => Promise<void>) => {
    pendingContext.current++
    setContextBusy(true)
    void enqueue(job).finally(() => {
      if (--pendingContext.current === 0) setContextBusy(false)
    })
  }
  const guardContextInput = (e: React.SyntheticEvent) => {
    if (!pendingContext.current) return
    if ((e.target as Element).closest('[data-design-history]')) {
      if (e.type === 'mousedown') e.preventDefault()
      return
    }
    e.preventDefault()
    e.stopPropagation()
  }
  const [flash, setFlash] = useState<{ ids: string[]; n: number } | null>(null)
  const [reveal, setReveal] = useState(0)
  /** A double-click on an instance's text: the panel focuses that part's field. */
  const [focusPart, setFocusPart] = useState<{ instance: string; part: string | null; n: number } | null>(null)
  // it asks once: when the selection moves off that instance the request is forgotten
  useEffect(() => {
    setFocusPart(f => (f && !(sel.ids.length === 1 && sel.ids[0] === f.instance) ? null : f))
  }, [sel])
  const handleRef = useRef<EditorHandle | null>(null)
  const [, redraw] = useState(0)
  /** The menus' check marks changed: the shell builds its menus again only for a new handle. */
  const remenu = () => {
    redraw(n => n + 1)
    if (handleRef.current) props.setHandle((handleRef.current = { ...handleRef.current }))
  }
  const toggleSnap = () => {
    snapOn = !snapOn
    remenu()
  }
  /** View options don't end sessions or change the design. */
  const toggleView = (k: keyof typeof view, on = !view[k]) => {
    if (view[k] === on) return
    view[k] = on
    remenu()
  }
  /** Where the rulers go while they're on: beside the canvas, over the strips it leaves for them. */
  const [rulerHost, setRulerHost] = useState<HTMLDivElement | null>(null)
  const [tool, setToolState] = useState<Tool>('select')
  const toolRef = useRef<Tool>('select')
  const [pencilSettings, setPencilSettings] = useState<PencilSettings>({ size: 2, smoothing: 'medium' })
  const [libraryBrushes, setLibraryBrushes] = useState<BrushDef[]>([])
  // the library the panel already loaded: ops find a brush in it by id, and nothing reads the folder again
  const libraryRef = useRef(libraryBrushes)
  libraryRef.current = libraryBrushes
  const [brushPacks, setBrushPacks] = useState<ReadonlyMap<string, string>>(new Map())
  const choices = useMemo(() => brushChoices(file.design, libraryBrushes), [file.design.brushes, libraryBrushes])
  const brushRows = useMemo(() => brushLibraryRows(choices, libraryBrushes, brushPacks), [choices, libraryBrushes, brushPacks])
  const chosenBrush = pencilSettings.brush
  const pencil = {
    ...pencilSettings,
    brush: pencilBrush(chosenBrush, brushRows)
  }
  const brushRead = useRef(0)
  const pictureInput = useRef<HTMLInputElement>(null)
  const referenceTarget = useRef<string | null>(null)
  const svgInput = useRef<HTMLInputElement>(null)
  // the notice at the bottom left (shell/Notice.tsx): a problem gets a title when its kind says one
  const [notice, say] = useNotice()
  /** The read in flight (or the last one): an op waits for it, so a brush the library has is found even in a tab not yet shown. */
  const brushLoad = useRef<Promise<void>>(Promise.resolve())
  const refreshBrushes = (): Promise<void> => {
    const read = ++brushRead.current
    const load = (async () => {
      try {
        const entries = await api.brushes()
        if (read === brushRead.current) {
          const brushes = entries.map(entry => entry.def)
          libraryRef.current = brushes
          setLibraryBrushes(brushes)
          setBrushPacks(new Map(entries.flatMap(entry => entry.pack ? [[entry.def.id, entry.pack.name] as const] : [])))
        }
      } catch (error) {
        if (read === brushRead.current) say((error as Error)?.message || String(error), 'problem')
      }
    })()
    brushLoad.current = load
    return load
  }
  /** Waits for the newest read: one started while this waited (a tab shown, a brush imported) is the one that counts. */
  const brushesSettled = async () => {
    let load: Promise<void>
    do await (load = brushLoad.current)
    while (load !== brushLoad.current)
  }
  // read on mount even when not shown (a design opened in the background, or a stream's first batch, may need a brush
  // before the tab shows), and again each time the tab is shown; mounting shown is one read
  const brushesRead = useRef(false)
  useEffect(() => {
    if (!props.active && brushesRead.current) return
    brushesRead.current = true
    void refreshBrushes()
  }, [props.active])
  useEffect(() => () => { brushRead.current++ }, [])
  // a pack installed or removed in the marketplace window: every open editor reads the library again
  useEffect(() => {
    const changed = () => void refreshBrushes()
    window.addEventListener(BRUSHES_CHANGED, changed)
    return () => window.removeEventListener(BRUSHES_CHANGED, changed)
  }, [])
  const exportBrush = async (def: BrushDef) => {
    try {
      const saved = await api.exportBrush(def.id, def.name)
      if (saved) say(`Saved ${def.name} to ${saved}.`)
    } catch (error) {
      say((error as Error)?.message || String(error), 'problem')
    }
  }
  const importBrush = async (file: File, pattern: boolean) => {
    try {
      const path = window.gd.pathFor(file)
      const { brushes, notes } = await api.importBrush(path, { pattern })
      await refreshBrushes()
      const added = brushes.length === 1 ? `Imported ${brushes[0].name}.`
        : brushes.length ? `Imported ${brushes.length} brushes.` : ''
      say([added, ...notes].filter(Boolean).join(' ') || 'No brushes imported.')
    } catch (error) {
      say((error as Error)?.message || String(error), 'problem')
    }
  }
  const deleteBrush = async (id: string) => {
    try {
      await api.removeBrush(id)
      await refreshBrushes()
    } catch (error) {
      say((error as Error)?.message || String(error), 'problem')
    }
  }
  /** Text edited on the canvas: at most one session at a time, each ending in at most one op (textSession.ts). */
  const textsRef = useRef<TextSessions | null>(null)
  textsRef.current ??= new TextSessions({
    runsOf: (board, id) => runsIn(fileRef.current.design, board, id),
    apply: (board, ops) => live.current.userOps(board, ops),
    changed: () => propsRef.current.onChange(),
    say: m => live.current.say(m),
    added: (board, ids, parent) => select({ board, ids, scope: parent }),
    doneDrawing: () => toolRef.current === 'text' && live.current.setTool('select')
  })
  const texts = textsRef.current
  /** Ends any text session and waits for its op and everything already queued (before a save, a close or quitting). */
  const flush = async (): Promise<void> => {
    if (pendingContext.current) await enqueue(() => {})
    await texts.flush()
    await enqueue(() => {})
  }

  // ---------- fonts (installed faces and the fallback come from the worker; bytes fetched once per face) ----------
  const fallback = useRef<Promise<Uint8Array> | null>(null)
  const faces = useRef(new Map<string, Promise<Uint8Array | null>>())
  const fetchFace = (ref: FontRef): Promise<Uint8Array | null> => {
    const k = fontKey(ref)
    let p = faces.current.get(k)
    if (!p) faces.current.set(k, (p = api.designFontBytes(ref).catch(() => null)))
    return p
  }
  const loads = useRef(0)
  /** The first load of the design's fonts (settled either way): ops wait for it. */
  const firstFonts = useRef<Promise<unknown> | null>(null)
  /** Loads every font `f` names; the newest load wins. */
  const loadFonts = async (f: DesignFile): Promise<FontSource> => {
    const n = ++loads.current
    if (!fallback.current) {
      const p = api.designFallbackFont()
      fallback.current = p
      p.catch(() => (fallback.current = null))
    }
    const source = await fontsFor(f.design, f.assets, fetchFace, await fallback.current)
    if (n === loads.current) {
      fontsRef.current = { source, built: f.design }
      setFonts(source)
    }
    return source
  }

  // ---------- changes and history ----------
  const hasAnimation = (f: DesignFile) => f.design.artboards.some(board => !!board.animation)
  const setFile = (next: DesignFile, dirty = true, summary = 'Changed the design', agent?: DesignAgent) => {
    const before = fileRef.current.design
    const flipped = (fileRef.current.design.textAsOutlines === true) !== (next.design.textAsOutlines === true)
    const animationChanged = hasAnimation(fileRef.current) !== hasAnimation(next)
    fileRef.current = next
    setContext(null)
    setFileState(next)
    if (dirty) propsRef.current.onChange(designChange(before, next.design, summary, agent))
    if (flipped || animationChanged || before.boardRows?.join() !== next.design.boardRows?.join()) remenu()
  }
  const failedKitRefresh = (snapshot: DesignFile, error: unknown): ReturnType<typeof kitRefresh> => ({
    file: snapshot, dirty: false, changed: false,
    notes: [`Could not refresh the brand kit: ${(error as Error)?.message || error}`]
  })
  const showKitNotes = (refreshed: ReturnType<typeof kitRefresh>) => {
    kitNotes.current = refreshed.notes
    const unseen = refreshed.notes.filter(note => !shownKitNotes.current.has(note))
    if (unseen.length) {
      unseen.forEach(note => shownKitNotes.current.add(note))
      say(unseen.join(' '))
    }
  }
  const refreshCopies = (snapshot: DesignFile) => {
    let refreshed: ReturnType<typeof kitRefresh>
    try {
      refreshed = kitRefresh(snapshot, kitRef.current?.file ?? null)
    } catch (error) {
      refreshed = failedKitRefresh(snapshot, error)
    }
    showKitNotes(refreshed)
    return refreshed
  }
  const fetchKit = async (force: boolean, current = () => kitReady.current) => {
    const path = propsRef.current.path
    const project = await api.projectFor(path).catch(() => null)
    const previous = kitRef.current
    const before = kitProject.current
    const projectChanged = project?.path !== before?.path || project?.kit?.id !== before?.kit?.id || project?.kit?.path !== before?.kit?.path
    if (!force && !projectChanged) {
      if (!project?.kit) return
      if (previous && await api.mtime(previous.path).catch(() => 0) === previous.mtime) return
    }
    const next = project?.kit ? await api.designKit(path).catch(() => null) : null
    if (!current() || propsRef.current.path !== path) return
    const refreshed = await refreshKitWhileEditing(() => fileRef.current, previous?.file ?? null, next?.file ?? null, texts, applyUserOps)
      .catch(error => failedKitRefresh(fileRef.current, error))
    if (!current() || propsRef.current.path !== path) return
    kitProject.current = project
    kitRef.current = next
    showKitNotes(refreshed)
    if (refreshed.changed) setFile(refreshed.file, refreshed.dirty)
    if (projectChanged || previous !== next) remenu()
  }
  /** One undo step; `merge` joins it to the step before when that was the same kind of change a moment ago. */
  const commit = (next: DesignFile, label: string, merge?: string, agent?: DesignAgent) => {
    const now = Date.now()
    const last = lastMerge.current
    const top = past.current.at(-1)
    if (top && joinsStep(last, merge, now, true)) top.label = label
    else {
      past.current.push({ file: fileRef.current, label })
      past.current = trimUndo(past.current)
    }
    lastMerge.current = merge ? { key: merge, at: now } : null
    future.current = []
    setFile(next, true, label, agent)
  }
  /** Undo and redo end a text session first and go in the queue behind its commit, so they undo or redo whole steps. */
  const history = (run: () => void) => {
    if (pendingContext.current) {
      // A submitted context command owns the unfinished session until its slot runs or is refused.
      holdContextQueue(async () => {
        await texts.end(applyUserOps)
        texts.forget()
        run()
      })
      return
    }
    void texts.end()
    texts.forget()
    void enqueue(run)
  }
  const undo = () => history(undoNow)
  const redo = () => history(redoNow)
  const restored = (f: DesignFile): DesignFile => ({ ...f, design: carryLinks(fileRef.current.design, f.design) })
  /** A linked artboard's change brought in: no undo step, and the steps there are get it too (linkGrafter). */
  const takeLinked = (next: DesignFile, id: string, label: string) => {
    const graft = linkGrafter(next, id)
    // a step that only changed what was brought in would do nothing now
    const through = (steps: Step[]): Step[] => {
      const out: Step[] = []
      let after = next
      for (const step of steps.toReversed()) {
        const file = graft(step.file)
        if (keepUnchanged(after.design, file.design) === after.design) continue
        out.unshift({ ...step, file })
        after = file
      }
      return out
    }
    past.current = through(past.current)
    future.current = through(future.current)
    lastMerge.current = null
    setFile(next, true, label)
  }
  const undoNow = () => {
    const step = past.current.pop()
    if (!step) return
    lastMerge.current = null
    future.current.push({ file: fileRef.current, label: step.label })
    setFile(refreshCopies(restored(step.file)).file, true, `Undo ${step.label}`)
  }
  const redoNow = () => {
    const step = future.current.pop()
    if (!step) return
    lastMerge.current = null
    past.current.push({ file: fileRef.current, label: step.label })
    setFile(refreshCopies(restored(step.file)).file, true, `Redo ${step.label}`)
  }
  // Undo or redo can bring back a font the loaded ones don't cover: load it (the drawing uses the fallback meanwhile).
  useEffect(() => {
    const built = fontsRef.current?.built
    if (built && newFonts(built, file.design)) void loadFonts(file).catch(() => {})
  }, [file])
  // What's selected and gone (an agent deleted it, an undo) drops out of the selection.
  useEffect(() => {
    const s = selRef.current
    const board = file.design.artboards.find(a => a.id === s.board) ?? file.design.artboards[0]
    if (!board) return
    // nothing selected on the artboard shown: nothing can have gone (and a large artboard isn't placed for nothing)
    if (board.id === s.board && !s.ids.length && !s.scope) return
    const have = placedOn(board)
    const ids = s.ids.filter(id => have.has(id))
    const scope = s.scope && have.has(s.scope) ? s.scope : null
    if (board.id !== s.board || ids.length !== s.ids.length || scope !== s.scope) select({ board: board.id, ids, scope })
  }, [file])
  useEffect(() => {
    if (!flash) return
    const t = window.setTimeout(() => setFlash(null), 1800)
    return () => window.clearTimeout(t)
  }, [flash])

  // ---------- ops: the person's and agents', one at a time, each one undo step ----------
  /**
   * Works an op out on the design as it is, then applies the result in one step. An op that brings in a font not loaded
   * yet (a new text family, an svg import) is worked out again once it's loaded, so its text is measured in it. If the
   * design changed while an op waited (layout, fonts), it's worked out again on what's there now. An op made while the
   * design's fonts are still loading (the panels show before the canvas) waits for them.
   */
  type AppliedOp = Awaited<ReturnType<typeof applyDesignOp>>
  type OpLabel = ((summary: string) => string) | DesignAgent
  function applyOp(op: AgentOp, name: OpLabel, merge?: string, preserveMaskOrder?: boolean, take?: (file: DesignFile, summary: string) => void): Promise<AppliedOp>
  function applyOp(op: (file: DesignFile) => AgentOp | null, name: (summary: string) => string, merge?: string, preserveMaskOrder?: boolean): Promise<AppliedOp | null>
  async function applyOp(
    action: AgentOp | ((file: DesignFile) => AgentOp | null), name: OpLabel,
    merge?: string, preserveMaskOrder = false, take?: (file: DesignFile, summary: string) => void
  ): Promise<AppliedOp | null> {
    await firstFonts.current
    await brushesSettled()
    if (failedRef.current) throw new Error(failedRef.current)
    const ready = fontsRef.current
    if (!ready) throw new Error('The fonts for this design are still loading. Try again in a moment.')
    // the library is read again at most once per op, however often the op is worked out again
    let libraryChecked = false
    for (let tries = 0; ; tries++) {
      const before = fileRef.current
      const op = typeof action === 'function' ? action(before) : action
      if (!op) return null
      // a brush no list has (a pack installed since the library was read): read the library again, only for such an id
      if (!libraryChecked && needsLibraryRefresh(before.design, op, libraryRef.current.map(def => def.id))) {
        libraryChecked = true
        void refreshBrushes()
        await brushesSettled()
      }
      // the fonts this op measures with, and the design they were loaded for
      let { source: fonts, built } = fontsRef.current ?? ready
      const load = async (f: DesignFile) => {
        fonts = await loadFonts(f)
        built = f.design
      }
      // fetchFace: the installed font files ops pack into the design (or outline), fetched once per face
      const services = (): OpServices => ({
        fonts, layout: api.designLayout, fontBytes: fetchFace, preserveMaskOrder,
        kit: kitRef.current?.file ?? null, kitNotes: before.design.kit ? kitNotes.current : undefined,
        libraryBrush: id => libraryRef.current.find(def => def.id === id),
        // paint layers are painted on the GPU, by the paint model (loaded the first time something is painted)
        paint: job => {
          painted.current = true
          return import('./paint/service').then(m => m.paintJob(job, draw.idPrefix))
        }
      })
      if (newFonts(built, before.design)) await load(before)
      let r = await applyDesignOp(before, op, services())
      if (r.file && newFonts(built, r.file.design)) {
        await load(r.file)
        r = await applyDesignOp(before, op, services())
      }
      if (fileRef.current !== before) {
        if (tries < 3) continue
        throw new Error('The design kept changing while this ran. Try again.')
      }
      if (r.file) {
        if (take) take(r.file, r.summary)
        else if (typeof name === 'function') commit(r.file, name(r.summary), merge)
        else commit(r.file, `${name.name}: ${r.summary}`, merge, name)
      }
      return r
    }
  }
  /** A linked copy's change saved back to this design, the original: one undo step, the person's. */
  const linkedOp = (op: AgentOp): Promise<unknown> =>
    enqueue(async () => {
      const before = fileRef.current.design
      const r = await applyOp(op, s => s)
      texts.agentChanged(before, fileRef.current.design)
      return r.result
    })
  const links = useBoardLinks(file, props.active, {
    path: props.path,
    now: () => fileRef.current,
    flush: () => flush(),
    pull: op => enqueue(async () => {
      const before = fileRef.current.design
      await applyOp(op, s => s, undefined, false, (next, summary) => takeLinked(next, String(op.artboard), summary))
      texts.agentChanged(before, fileRef.current.design)
    }),
    settle: (id, link) => enqueue(() => {
      const f = fileRef.current
      const was = f.design.artboards.find(b => b.id === id)?.link
      if (!was || was.path !== link.path || was.artboard !== link.artboard) return
      if (was.here === link.here && was.there === link.there && was.name === link.name) return
      setFile({ ...f, design: { ...f.design, artboards: f.design.artboards.map(b => (b.id === id ? { ...b, link } : b)) } }, true, 'Saved a linked artboard')
    }),
    say: m => say(m)
  })
  const showBoard = (id: string) => {
    select({ board: id, ids: [], scope: null })
    requestAnimationFrame(() => scroller.current?.querySelector(`.de-board-area[data-board="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }
  /** Insert > Linked artboard, or another artboard for the link the current one has. False when refused. */
  const linkArtboard = async (pick: LinkPick, change: boolean): Promise<boolean> => {
    const { file: source } = await api.linkedBoard(pick.path, pick.artboard)
    if (!source) throw new Error('That artboard is gone.')
    const link = { path: linkSheetPath(propsRef.current.path, pick.path), artboard: pick.artboard, name: source.design.artboards[0].name }
    const r = await userOps(
      selRef.current.board, [{ op: 'link', action: 'set', link, source, ...(change ? {} : { to: 'new', feeds: pick.feeds }) }],
      undefined, change ? `Switched to ${link.name}` : `Linked ${link.name}`
    )
    const id = (r as { id?: string } | null)?.id
    if (!id) return false
    if (!change) showBoard(id)
    return true
  }
  const unlink = (id: string) => void userOps(id, [{ op: 'link', action: 'unlink' }])
  const agentOp = (op: AgentOp, agent: AgentInfo): Promise<unknown> =>
    enqueue(async () => {
      const before = fileRef.current.design
      const r = await applyOp(op, { name: agent?.name || 'Agent', op: op.op })
      if (r.file) {
        const ids = touched(r.result)
        if (ids.length) {
          // the flash places just what the op touched (an artboard of 10,000 layers isn't placed for 20 new strokes)
          const now = fileRef.current.design
          for (const b of now.artboards) {
            const was = before.artboards.find(x => x.id === b.id)
            if (was && was !== b) placeTouched(b, was, ids)
          }
          setFlash({ ids, n: Date.now() })
        }
        // the text being edited changed or went: the session ends (the person's text goes in after this step)
        texts.agentChanged(before, fileRef.current.design)
      }
      return r.result
    })
  /**
   * The person's ops on one artboard, as one undo step named for what they did; several go as one apply. A refusal shows
   * as a message. Resolves with the result, or null when nothing changed.
   */
  const applyUserOps = (board: string, action: CanvasOps, merge?: string, label?: string): Promise<unknown> => {
    if (typeof action !== 'function' && !action.length) return Promise.resolve(null)
    const opFor = (file: DesignFile): AgentOp | null => {
      const ops = typeof action === 'function' ? action(file) : action
      if (!ops.length) return null
      return ops.length === 1 ? { ...ops[0], artboard: board } : { op: 'apply', artboard: board, ops }
    }
    return applyOp(opFor, s => label ?? s, merge, true).then(
      r => r?.result ?? null,
      e => {
        say((e as Error)?.message || String(e), 'problem')
        return null
      }
    )
  }
  const userOps = (...args: Parameters<typeof applyUserOps>): Promise<unknown> => {
    const [, ops] = args
    if (typeof ops !== 'function' && !ops.length) return Promise.resolve(null)
    return enqueue(() => applyUserOps(...args))
  }
  const animateLayers = (ids: string[], build: (layer: Layer) => AnimatePatch | null) => {
    if (!board) return
    void userOps(board.id, current => {
      const artboard = current.design.artboards.find(a => a.id === board.id)
      if (!artboard) return []
      return ids.flatMap(id => {
        const { list, index } = locate(artboard, id)
        const patch = build(list[index])
        return patch ? [{ op: 'animate', layers: [id], ...patch }] : []
      })
    })
  }

  // ---------- the selection and what it can do ----------
  const boardOf = (id: string): Artboard | undefined => fileRef.current.design.artboards.find(a => a.id === id)
  /** The selected layers that can be acted on: any inside a selected group goes with it. */
  const tops = (s = selRef.current): { board: string; layers: Placed[] } => {
    const b = boardOf(s.board)
    if (!b) return { board: s.board, layers: [] }
    const placed = placedOn(b)
    const layers = s.ids.map(id => placed.get(id)).filter((p): p is Placed => !!p && !p.ancestors.some(a => s.ids.includes(a.id)))
    return { board: s.board, layers }
  }
  const chooseBrush = (brush: BrushDef) => {
    setPencilSettings(settings => ({ ...settings, brush }))
    const { board, layers } = tops()
    const paths = layers.filter(({ layer, locked }) => layer.type === 'path' && !locked)
    if (!paths.length) return
    void texts.end()
    void userOps(board, file => {
      const usable = brushForDesign(file.design, brush)
      return paths.map(({ layer }) => ({ op: 'set', layer: layer.id, props: { brush: usable } }))
    })
  }
  const idsIn = (r: unknown): string[] => touched(r).filter(id => id !== selRef.current.board)
  const nudge = (dx: number, dy: number) => {
    const { board, layers } = tops()
    const ops: AgentOp[] = []
    for (const p of layers.filter(x => !x.locked)) {
      // along the screen, in the layer's own parent space (a group may be turned)
      const [x, y] = deltaIn(p.outer, [0, 0], [dx, dy])
      const props: Record<string, number> = {}
      if (r2(x)) props.x = r2(fin(p.layer.x, 0) + x)
      if (r2(y)) props.y = r2(fin(p.layer.y, 0) + y)
      if (Object.keys(props).length) ops.push({ op: 'set', layer: p.layer.id, props })
    }
    void userOps(board, ops, `nudge:${layers.map(p => p.layer.id).join(',')}`)
  }
  const remove = (submit = userOps) => {
    const { board, layers } = tops()
    return submit(board, layers.map(p => ({ op: 'delete', layer: p.layer.id })))
  }
  /** Holds the selected layers for pasting, back to front; null with none. Cutting leaves locked ones alone. */
  const holdSelected = (cut: boolean) => {
    const { board, layers } = tops()
    const taken = new Set((cut ? layers.filter(p => !p.locked) : layers).map(p => p.layer.id))
    const b = boardOf(board)
    if (!b || !taken.size) return null
    return { board, ids: [...taken], ...holdLayers(fileRef.current, board, [...placedOn(b).values()].filter(p => taken.has(p.layer.id)), cut) }
  }
  const cutHeld = (h: { board: string; ids: string[] }) => userOps(h.board, h.ids.map(layer => ({ op: 'delete', layer })))
  const pasteLayers = async () => {
    const b = boardOf(selRef.current.board)
    const paste = b && pasteOp(fileRef.current, b, selRef.current.scope)
    if (!b || !paste) return say('Copy a layer first (Ctrl+C).')
    const ids = idsIn(await userOps(b.id, [paste.op]))
    if (ids.length) select({ board: b.id, ids, scope: paste.parent })
  }
  /** Edit > Cut, Copy and Paste; the keys go through the browser's own events (below), which say what was copied last. */
  const clipboardCommand = async (id: 'cut' | 'copy' | 'paste') => {
    if (id !== 'paste') {
      const h = holdSelected(id === 'cut')
      if (!h) return say('Select a layer first.')
      await navigator.clipboard.writeText(h.names).catch(() => {})
      if (id === 'cut') await cutHeld(h)
      return
    }
    // a picture is on the clipboard only when it was copied after the layers (copying them puts their names there)
    const items = await navigator.clipboard.read().catch(() => [])
    for (const item of items) {
      const type = item.types.find(t => t.startsWith('image/'))
      if (type) return placePicture(new File([await item.getType(type)], 'picture', { type }), null)
    }
    return pasteLayers()
  }
  const newLayer = async () => {
    await flush()
    const { board, scope } = selRef.current
    const r = await userOps(board, file => {
      const artboard = file.design.artboards.find(a => a.id === board)
      if (!artboard) return []
      const parent = drawTarget(artboard, { ids: [], scope })
      return [{ op: 'add', type: 'group', props: { name: nextName(artboard, 'Layer') }, ...(parent ? { parent } : {}) }]
    })
    const [id] = idsIn(r)
    if (id) select({ board, ids: [id], scope: id })
  }
  const duplicate = async (inPlace = false, submit = userOps) => {
    const { board, layers } = tops()
    const originals = layers.map(p => p.layer.id)
    const r = await submit(board, duplicateOps(originals, inPlace, COPY_OFFSET))
    if (r) {
      const ids = idsIn(r)
      select({ board, ids, scope: scopeAfterDuplicate(selRef.current.scope, originals, ids) })
    }
  }
  const arrange = (to: ArrangeDirection, submit = userOps) => {
    const { board, ids } = selRef.current
    if (!ids.length) return
    return submit(board, file => {
      const artboard = file.design.artboards.find(a => a.id === board)
      if (!artboard) return []
      const selected = new Set(ids)
      const layerIds: string[] = []
      walk(artboard.layers, layer => {
        if (selected.has(layer.id)) layerIds.push(layer.id)
      })
      return layerIds.length ? [{ op: 'apply', ops: [{ op: 'move', layerIds, to }] }] : []
    })
  }
  const group = async (submit = userOps) => {
    const { board, ids } = selRef.current
    const artboard = boardOf(board)
    const layers = artboard ? groupTargets(artboard, ids) : []
    if (!layers.length) return
    const r = await submit(board, [{ op: 'group', layers }])
    if (r) select({ ...selRef.current, board, ids: idsIn(r) })
  }
  const ungroup = async (submit = userOps) => {
    const { board, layers } = tops()
    const groups = layers.filter(p => p.layer.type === 'group')
    const r = await submit(board, groups.map(p => ({ op: 'ungroup', layer: p.layer.id })))
    if (r) select({ ...selRef.current, board, ids: idsIn(r) })
  }
  /** The selected shapes combined into one path, selected (booleans need two or more). */
  const combine = async (operation: BooleanOp) => {
    const { board, layers } = tops()
    if (layers.length < 2) return say('Pick two or more shapes for a boolean.')
    const r = await userOps(board, [{ op: 'boolean', layers: layers.map(p => p.layer.id), operation }])
    if (r) select({ ...selRef.current, board, ids: idsIn(r) })
  }
  const convertToPath = async (board: string, ids: string[]): Promise<boolean> => {
    if (!ids.length) return false
    const result = await userOps(board, [{ op: 'toPath', layers: ids }], undefined, describeOps(['toPath'], 'design')) as
      { ids: string[]; note?: string } | null
    if (result?.note) say(result.note)
    return !!result?.ids.length
  }
  const convertSelection = async () => {
    await flush()
    const { board, layers } = tops()
    await convertToPath(board, layers.map(p => p.layer.id))
  }
  /**
   * Object > Compact: removes the layers nothing shows of, as one undo step, once the hidden window has checked the
   * drawing looks the same. One selected group is the group, other selected layers are themselves, and nothing selected
   * is the artboard. The scan runs outside the edit queue (it can take minutes on a large painting); its op then goes
   * in turn like any other of the person's edits, and refuses if the artboard changed meanwhile.
   */
  const compacting = useRef(false)
  const compact = async (target = selRef.current) => {
    if (compacting.current) return say('Compact is already running.')
    await flush()
    const b = boardOf(target.board)
    if (!b) return
    const picked = tops(target).layers
    const req = picked.length === 1 && picked[0].layer.type === 'group'
      ? { layer: picked[0].layer.id }
      : picked.length ? { ids: picked.map(p => p.layer.id) } : {}
    compacting.current = true
    say('Compacting: looking for layers nothing shows of...')
    try {
      const r = await api.designCompact(propsRef.current.path, { artboard: b.id, ...req })
      if (r.op && !(await userOps(b.id, [r.op], undefined, COMPACT_SUMMARY(r.removed)))) return
      say(compactLine(r))
    } catch (e) {
      say((e as Error)?.message || String(e), 'problem')
    } finally {
      compacting.current = false
    }
  }
  /** The selected layers grouped with the bottom one as the mask, and the group selected. */
  const mask = async (submit = userOps) => {
    const { board, layers } = tops()
    if (layers.length < 2) return say('Pick two or more layers: the bottom one becomes the mask.')
    const r = await submit(board, [{ op: 'mask', layers: layers.map(p => p.layer.id) }])
    if (r) select({ ...selRef.current, board, ids: idsIn(r) })
  }
  /** A text layer the canvas is asked to edit, all of its text selected (numbered, so each ask starts one session). */
  const [editRequest, setEditRequest] = useState<{ board: string; id: string; n: number } | null>(null)
  // counts every ask, never reset (the canvas skips an `n` it has already seen)
  const editAsks = useRef(0)
  // once a session starts the ask is done, so a canvas drawn afresh never starts it again
  useEffect(() => texts.listen(({ type }) => type === 'start' && setEditRequest(null)), [texts])
  // the panel shows the selected text's styles while a session goes on (Ruling 24), so it's drawn again as they change
  // (a caret moving while typing changes nothing it shows, so that alone doesn't draw it again)
  const [, textChanged] = useState(0)
  const ranged = useRef(false)
  useEffect(
    () =>
      texts.listen(({ type, session: s }) => {
        const now = type !== 'end' && s.sel.end > s.sel.start
        if (type === 'select' && !now && !ranged.current) return
        ranged.current = now
        textChanged(n => n + 1)
      }),
    [texts]
  )
  /**
   * Styles the text selected in the session under way (Ruling 24). With none selected (a caret, or the session ended as
   * focus left it) the panel's change goes on the whole layer as one step, as it always has. `refocus`: the text gets
   * focus back, so typing and Ctrl+B, I and U go on.
   */
  /** A panel style with its color checked and read as the op reads it, or null (said) when the op would refuse it. */
  const textStyle = (patch: Record<string, unknown>): Record<string, unknown> | null => {
    const style: Record<string, unknown> = { ...patch }
    // any color, written or a paint object, is checked here: one the op would refuse would lose the session's typing
    if (style.color !== undefined && style.color !== null) {
      try {
        const { design, assets } = fileRef.current
        // Checking an unlinked kit paint may make a copy. Keep it in the draft until the text session commits its runs.
        const doc: DesignDoc = {
          design: { ...design, styles: { ...design.styles } }, assets: { ...assets }, services: { kit: kitRef.current?.file }
        }
        style.color = paintOf(doc, 'color', style.color)
      } catch (e) {
        say((e as Error)?.message || String(e), 'problem')
        return null
      }
    }
    return style
  }
  const styleText = (board: string, id: string, patch: Record<string, unknown>, refocus?: boolean) => {
    const style = textStyle(patch)
    if (!style) return
    if (texts.style(style)) return refocus && texts.focus()
    void texts.end()
    void userOps(board, [{ op: 'set', layer: id, props: patch }])
  }
  /** A text session's preview names faces the loaded fonts don't cover: they're loaded (one load at a time, the newest kept). */
  const previewFonts = useRef<{ busy: boolean; next: Design | null }>({ busy: false, next: null })
  const loadPreviewFonts = (d: Design) => {
    const built = fontsRef.current?.built
    if (!built || !newFonts(built, d)) return
    const q = previewFonts.current
    q.next = d
    if (q.busy) return
    q.busy = true
    const go = async () => {
      while (q.next) {
        const want = q.next
        q.next = null
        const had = fontsRef.current?.built
        if (had && newFonts(had, want)) await loadFonts({ design: want, assets: fileRef.current.assets }).catch(() => {})
      }
      q.busy = false
    }
    void go()
  }
  // an ask whose layer is gone (undone before its session started) is dropped, so a redo never starts one out of nowhere
  useEffect(() => {
    if (editRequest && !runsIn(fileRef.current.design, editRequest.board, editRequest.id)) setEditRequest(null)
  }, [file, editRequest])
  /** Text along the one selected rect, ellipse or path, in its place (R28), then edited with all of its text selected. */
  const textOnPath = async () => {
    const { board, layers } = tops()
    const one = layers.length === 1 ? layers[0].layer : null
    if (!one || (one.type !== 'rect' && one.type !== 'ellipse' && one.type !== 'path')) return say('Select one rectangle, ellipse or path to put text on.')
    const r = await userOps(board, [{ op: 'textPath', layer: one.id }])
    const id = r ? idsIn(r)[0] : undefined
    if (id) setEditRequest({ board, id, n: ++editAsks.current })
  }
  /** The selected layers that aren't locked, as ids: locked layers stay where they are, as they do for a drag or nudge. */
  const movable = (layers: Placed[]): string[] => layers.filter(p => !p.locked).map(p => p.layer.id)
  /** The selected layers mirrored in place, horizontally (x) or vertically (y), as one undo step. */
  /** File > Export > Text as outlines in SVG: the design's setting turned over, as one op and one undo step. */
  const toggleOutlines = () => {
    const on = fileRef.current.design.textAsOutlines !== true
    void userOps(selRef.current.board, [{ op: 'settings', textAsOutlines: on }])
  }
  /** View > Artboard layout: how many artboards go in each row, or null to let the window decide. */
  const arrangeBoards = (rows: BoardRows | null) => void userOps(selRef.current.board, [{ op: 'settings', boardRows: rows }])
  /** The layouts to pick from: the built-in ones, then the saved templates. */
  const layoutItems = (): MenuItem[] => {
    const now = fileRef.current.design.boardRows?.join()
    const item = (label: string, rows: BoardRows | null): MenuItem => ({ label, checked: now === rows?.join(), run: () => live.current.arrangeBoards(rows) })
    const saved = layoutTemplates()
    return [
      item('Automatic', null), item('One row', ONE_ROW), item('One column', ONE_COLUMN), { label: '', sep: true },
      ...saved.map(t => item(t.name, t.rows)), ...(saved.length ? [{ label: '', sep: true }] : []),
      { label: 'Define a layout...', run: () => setLayoutOpen(true) }
    ]
  }
  /** Insert > New artboard: blank (the current one's size) or from a template; it's selected and scrolled to. False when refused. */
  const addArtboard = async (name: string, template: string | null): Promise<boolean> => {
    const source = template ? await api.boardTemplate(template) : undefined
    const now = boardOf(selRef.current.board) ?? fileRef.current.design.artboards[0]
    const [id] = idsIn(await userOps(now.id, [{
      op: 'artboard', action: 'add', ...(name ? { name } : {}), ...(source ? { source } : { size: { width: now.width, height: now.height } })
    }]))
    if (!id) return false
    showBoard(id)
    return true
  }
  /** Insert > Save artboard as a template: the current one, with all its layers or the selected ones as they're drawn. */
  const saveTemplate = async (name: string, onlySelected: boolean): Promise<void> => {
    await flush()
    const { board, layers } = tops()
    const b = boardOf(board)
    if (!b) throw new Error('That artboard is gone.')
    const ids = new Set(layers.map(p => p.layer.id))
    const f = await templateOf(fileRef.current, b, name, onlySelected ? [...placedOn(b).values()].filter(p => ids.has(p.layer.id)).map(drawnLayer) : undefined)
    // without its picture the template still works
    const thumbnail = await drawThumbnail(f).catch(() => undefined)
    await api.saveBoardTemplate({ ...f, thumbnail })
    say(`Saved the template "${name}". Insert > New artboard uses it.`)
  }
  const flip = (axis: 'x' | 'y') => {
    const { board, layers } = tops()
    const ids = movable(layers)
    if (ids.length) void userOps(board, [{ op: 'flip', layers: ids, axis }])
  }
  /** What several layers line up to; the panel's switch and Alt+H and Alt+V share it (one layer always goes to the artboard). */
  const [alignTarget, setAlignTarget] = useState<'selection' | 'artboard'>('selection')
  const alignTargetRef = useRef(alignTarget)
  const chooseAlignTarget = (to: 'selection' | 'artboard') => {
    alignTargetRef.current = to
    setAlignTarget(to)
  }
  /**
   * The selected layers lined up along an edge or their middles: to each other or to the artboard (the switch's value
   * unless one is given). Several layers to the artboard move as one block, centered by their combined box (R30).
   */
  const alignTo = (edge: AlignEdge, target?: 'selection' | 'artboard') => {
    const { board, layers } = tops()
    const ids = movable(layers)
    if (!ids.length) return
    const to = ids.length > 1 ? target ?? alignTargetRef.current : 'artboard'
    void userOps(board, [{ op: 'align', layers: ids, edge, to, ...(to === 'artboard' && ids.length > 1 ? { together: true } : {}) }])
  }
  /** Three or more selected layers spaced evenly across (x) or down (y). */
  const distribute = (axis: 'x' | 'y') => {
    const { board, layers } = tops()
    const ids = movable(layers)
    if (ids.length < 3) return say('Pick three or more layers that aren\'t locked to space them evenly.')
    void userOps(board, [{ op: 'distribute', layers: ids, axis }])
  }
  /** Holds the first selected layer's style for Paste style, in this design tab or another (styleClipboard.ts). */
  const copyStyleNow = () => {
    const l = tops().layers[0]?.layer
    if (!l) return say('Select a layer to copy its style.')
    copyStyle(fileRef.current.design, l)
    say(`Copied the style of ${l.name}.`)
  }
  /** The held style onto the selected layers that aren't locked, as one undo step. */
  const pasteStyleNow = () => {
    const style = styleToPaste(fileRef.current.design)
    if (!style) return say("Copy a layer's style first (Ctrl+Alt+C).")
    const { board, layers } = tops()
    const ids = movable(layers)
    if (!ids.length) return say('Select layers to paste the style onto.')
    void userOps(board, [{ op: 'pasteStyle', layers: ids, style }])
  }
  /** Every selected mask group stops clipping. */
  const unmask = (submit = userOps) => {
    const { board, layers } = tops()
    const masks = layers.filter(p => p.layer.type === 'group' && p.layer.clip)
    return submit(board, masks.map(p => ({ op: 'unmask', layer: p.layer.id })))
  }
  /** The selected layers become a component and an instance takes their place, selected. */
  const createComponent = async (submit = userOps) => {
    const { board, layers } = tops()
    if (!layers.length) return say('Select the layers to make a component of.')
    const r = await submit(board, [{ op: 'component', action: 'create', layers: layers.map(p => p.layer.id) }])
    if (r) select({ ...selRef.current, board, ids: idsIn(r) })
  }
  /** Every selected instance becomes a plain group of copies. */
  const detach = async () => {
    const { board, layers } = tops()
    const found = layers.filter(p => p.layer.type === 'instance')
    if (!found.length) return say('Select an instance to detach.')
    const r = await userOps(board, found.map(p => ({ op: 'component', action: 'detach', layer: p.layer.id })))
    if (r) select({ ...selRef.current, board, ids: idsIn(r) })
  }
  const selectAll = () => {
    const s = selRef.current
    const b = boardOf(s.board)
    if (!b) return
    select({ ...s, ids: selectableInScope(b, s.scope).map(p => p.layer.id) })
  }
  const deselect = () => select({ ...selRef.current, ids: [] })
  /** Shows a layer's points on the canvas, a shape turned into a path first. */
  const editPoints = async (id: string) => {
    const board = boardOf(selRef.current.board)
    if (!board) return
    await flush()
    if (!propsRef.current.active || !canvas.current) return
    const current = boardOf(board.id)
    const target = current && placedOn(current).get(id)
    if (!target || target.locked) return
    const layer = target.layer
    if ((layer.type !== 'path' || layer.shape) && !(await convertToPath(board.id, [id]))) return
    if (!propsRef.current.active || !canvas.current) return
    setTool('select')
    scroller.current?.focus({ preventScroll: true })
    canvas.current.editPoints(board.id, id, fileRef.current)
  }
  const contextItems = ({ target, file: openedOn }: NonNullable<typeof context>): MenuItem[] => {
    const b = boardOf(target.board)
    if (!b) return []
    const command = (run: (submit: typeof applyUserOps) => unknown): (() => void) => () => {
      // The guard, session completion and action share one queue slot, ahead of later agent edits.
      holdContextQueue(async () => {
        if (fileRef.current !== openedOn || !propsRef.current.active) return
        await texts.end(applyUserOps)
        if (!propsRef.current.active) return
        if (selRef.current !== target) select(target)
        await run(applyUserOps)
        if (!target.ids.length) scroller.current?.focus({ preventScroll: true })
      })
    }
    if (!target.ids.length) return [{ label: 'Paste', shortcut: 'Ctrl+V', run: command(() => void clipboardCommand('paste')) }, { label: 'Select all', shortcut: 'Ctrl+A', run: command(selectAll) }]
    const selected = layersOn(b, target.ids)
    if (!selected.length) return []
    const effective = tops(target).layers
    const update = (submit: typeof applyUserOps, property: 'visible' | 'locked', value: boolean) => {
      const layerIds = selected.filter(layer => layer[property] !== value).map(layer => layer.id)
      if (layerIds.length) return submit(b.id, [{ op: 'set', layerIds, props: { [property]: value } }])
    }
    const actions = {
      rename: () => {
        select({ ...target })
        setRenaming(selected[0].id)
      },
      duplicate: (submit: typeof applyUserOps) => duplicate(false, submit),
      delete: remove,
      group,
      ungroup,
      visible: (submit: typeof applyUserOps) => update(submit, 'visible', selected.every(layer => !layer.visible)),
      locked: (submit: typeof applyUserOps) => update(submit, 'locked', !selected.every(layer => layer.locked)),
      forward: (submit: typeof applyUserOps) => arrange('forward', submit),
      backward: (submit: typeof applyUserOps) => arrange('backward', submit),
      component: createComponent,
      mask,
      unmask,
      // not awaited: the scan runs outside the edit queue this menu holds
      compact: () => void compact(target)
    }
    const [only] = selected.length === 1 ? selected : []
    const points: MenuItem[] = only && ['rect', 'ellipse', 'line', 'path'].includes(only.type)
      // not awaited: it waits for the edit queue this menu holds
      ? [{ label: 'Edit points', shortcut: only.type === 'path' ? 'Enter' : undefined, disabled: !!placedOn(b).get(only.id)?.locked, run: command(() => void editPoints(only.id)) }, { label: '', sep: true }]
      : []
    points.push(
      { label: 'Cut', shortcut: 'Ctrl+X', disabled: selected.every(l => placedOn(b).get(l.id)?.locked), run: command(() => void clipboardCommand('cut')) },
      { label: 'Copy', shortcut: 'Ctrl+C', run: command(() => void clipboardCommand('copy')) },
      { label: 'Paste', shortcut: 'Ctrl+V', run: command(() => void clipboardCommand('paste')) },
      { label: '', sep: true }
    )
    return points.concat(layerMenu(selected, groupTargets(b, target.ids).length > 0).map(({ label, id, enabled }) => {
      if (id === '-') return { label, sep: true }
      if (id === 'component') enabled ||= effective.length === 1
      if (id === 'unmask') enabled = effective.some(({ layer }) => layer.type === 'group' && !!layer.clip)
      if (id === 'forward' || id === 'backward') enabled &&= moveRowOps(b, target.ids, id).length > 0
      return { label, disabled: !enabled, run: command(actions[id]) }
    }))
  }
  /** Escape: out of the group entered (selecting it), else nothing selected. */
  const escape = () => {
    const s = selRef.current
    if (!s.scope) return select({ ...s, ids: [] })
    const b = boardOf(s.board)
    const up = b && s.scope ? placedOn(b).get(s.scope)?.ancestors.at(-1)?.id ?? null : null
    select({ board: s.board, ids: [s.scope], scope: up })
  }
  /** The selected layers on the current artboard, as they are now. */
  const chosen = (): Layer[] => {
    const s = selRef.current
    const b = boardOf(s.board)
    return b ? layersOn(b, s.ids) : []
  }
  const samePaint = (key: 'fill' | 'stroke'): Layer | undefined => {
    const [layer] = selRef.current.ids.length === 1 ? chosen() : []
    return layer?.[key] ? layer : undefined
  }
  const selectSame = (key: 'fill' | 'stroke') => {
    const s = selRef.current
    const b = boardOf(s.board)
    const like = samePaint(key)
    if (b && like) select({ ...s, ids: sameStyle(b, like, key, s.scope) })
  }
  const leaveTo = async (scope: string | null) => {
    const before = selRef.current
    if (before.scope === scope) return
    await flush()
    const s = selRef.current
    const b = boardOf(s.board)
    if (!b || !propsRef.current.active || s.board !== before.board || s.scope !== before.scope) return
    const trail = crumbs(b, s.scope)
    const at = trail.findIndex(c => c.id === scope)
    const child = at >= 0 ? trail[at + 1]?.id : null
    if (child) select({ ...s, ids: [child], scope })
  }
  // ---------- tools ----------
  /** Picks a tool. The picture tool opens the file picker instead. */
  const setTool = (t: Tool) => {
    if (t !== 'pencil' && toolRef.current === 'pencil') void texts.end()
    if (t === 'image') {
      referenceTarget.current = null
      return pictureInput.current?.click()
    }
    if (!READY.includes(t)) return
    if (t !== 'select' && t !== toolRef.current) setMarks(null)
    toolRef.current = t
    setToolState(t)
  }
  /** The artboard in view: the one drawn under the middle of the canvas, else the one showing most, else the selected one. */
  const boardInSight = (): Artboard | undefined => {
    const view = scroller.current?.getBoundingClientRect()
    const drawn = [...(scroller.current?.querySelectorAll<HTMLElement>('.de-board-area[data-board]') ?? [])].map(el => ({ id: el.dataset.board!, rect: el.getBoundingClientRect() }))
    const id = view ? boardInView(drawn, view, selRef.current.board) : null
    return boardOf(id ?? selRef.current.board) ?? fileRef.current.design.artboards[0]
  }
  /** An instance of a component at the middle of the artboard in view, selected. */
  const placeInstance = async (component: string) => {
    const b = boardInSight()
    const kit = kitRef.current?.file
    const source = kit && component.startsWith(KIT_PREFIX)
      ? kitPanel(fileRef.current.design, kit).components.find(c => (c.ref ?? KIT_PREFIX + c.name) === component) : undefined
    const c = fileRef.current.design.components.find(x => x.id === component || x.name === component) ??
      (source && kit?.design.components.find(c => c.name === source.name))
    if (!b || !c) return
    const w = c.root ? fin(c.root.width, 100) : 100
    const h = c.root ? fin(c.root.height, 100) : 100
    const props = { component, x: r2((b.width - w) / 2), y: r2((b.height - h) / 2) }
    const r = await userOps(b.id, [{ op: 'add', type: 'instance', props }])
    const ids = idsIn(r)
    if (ids.length) select({ board: b.id, ids, scope: null })
  }
  /**
   * Places a picture file at the middle of the artboard in view (the one drawn under the middle of the canvas, else the
   * one showing most, else the selected one), as one layer: refused when the file is too big, before it's read; scaled
   * down to fit the artboard (never up) when it's larger. Its size comes from its header, else from decoding it.
   */
  const placePicture = async (f: File, reference: string | null) => {
    if (f.size > MAX_IMAGE_FILE) return say(IMAGE_FILE_TOO_LARGE)
    const b = reference ? boardOf(reference) : boardInSight()
    if (!b) return
    try {
      if (reference) {
        const data = new Uint8Array(await f.arrayBuffer())
        await userOps(b.id, [{ op: 'reference', data }])
        return
      }
      const data = await new Promise<string>((ok, no) => {
        const r = new FileReader()
        r.onload = () => ok(String(r.result))
        r.onerror = () => no(new Error(`Can't read ${f.name}.`))
        r.readAsDataURL(f)
      })
      let info: { width: number; height: number } | null = imageInfo(new Uint8Array(await f.slice(0, PICTURE_HEAD).arrayBuffer()))
      if (!info) {
        // a header we can't read: decode it for its size (or give it a default one; the op refuses what isn't a picture)
        info = await createImageBitmap(f).then(m => (m.close(), { width: m.width, height: m.height }), () => ({ width: 200, height: 200 }))
      }
      const k = Math.min(1, b.width / Math.max(1, info.width), b.height / Math.max(1, info.height))
      const [w, h] = [r2(info.width * k), r2(info.height * k)]
      const props: Record<string, unknown> = { data, width: w, height: h, x: r2((b.width - w) / 2), y: r2((b.height - h) / 2) }
      const r = await userOps(b.id, [{ op: 'add', type: 'image', props }])
      const ids = idsIn(r)
      if (ids.length) select({ board: b.id, ids, scope: null })
    } catch (e) {
      say((e as Error)?.message || String(e), 'problem')
    }
  }
  /**
   * File > Import SVG: the picked file's layers (the svg op cleans it first), centered on the artboard in view and
   * selected. When it's too big to turn into layers the person is asked whether to place it as one layer instead.
   */
  const importSvgFile = async (f: File) => {
    if (f.size > MAX_SVG_BYTES) return say(SVG_TOO_LARGE)
    const b = boardInSight()
    if (!b) return
    try {
      const svg = await f.text()
      const name = stem(f.name) || 'SVG'
      const size = svgSize(svg) ?? { w: 300, h: 150 }
      const props = { svg, name, x: r2((b.width - size.w) / 2), y: r2((b.height - size.h) / 2), artboard: b.id }
      const place = (asOne: boolean) => enqueue(() => applyOp({ op: 'svg', ...props, ...(asOne ? { asOne: true } : {}) }, s => s))
      let r
      try {
        r = await place(false)
      } catch (e) {
        if (!/too large to convert/.test((e as Error)?.message ?? '')) throw e
        const yes = await askUser('This SVG is too big to turn into layers. Place it as one layer instead?', 'Place as one layer')
        if (!yes) return
        r = await place(true)
      }
      const ids = idsIn(r.result)
      if (ids.length) select({ board: b.id, ids, scope: null })
      say(importMessage(name, r.result as { removed?: string[]; kept?: string[] }))
    } catch (e) {
      say((e as Error)?.message || String(e), 'problem')
    }
  }
  /** Asks in the shell's dialog; without one (nothing to ask with) the answer is no. */
  const askUser = (text: string, yes: string): Promise<boolean> => propsRef.current.ask?.('Import SVG', text, yes) ?? Promise.resolve(false)
  /** Selects what a comment points at, and shows it. */
  const showAnchor = (a: CommentAnchor) => {
    const boards = fileRef.current.design.artboards
    let board = boards.find(b => b.id === a.artboard)
    let found: Placed | undefined
    for (const b of board ? [board, ...boards.filter(x => x !== board)] : boards) {
      found = a.layer ? placedOn(b).get(a.layer) : undefined
      if (found) {
        board = b
        break
      }
    }
    if (a.layer && !found) say('The layer this comment is on was deleted.')
    if (!board) return
    if (toolRef.current === 'markup') setTool('select')
    select({ board: board.id, ids: found ? [found.layer.id] : [], scope: found?.ancestors.at(-1)?.id ?? null })
    if (a.marks?.length && board.id === a.artboard) setMarks({ board: board.id, strokes: a.marks, draft: false })
    setReveal(n => n + 1)
  }

  // ---------- zoom ----------
  const setZoom = (z: number) => {
    const el = scroller.current
    if (el && el.scrollWidth && el.scrollHeight) {
      // keep the middle of the view where it is
      anchor.current = { x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth, y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight }
    }
    zoomRef.current = z
    setZoomState(z)
  }
  const zoomBy = (dir: 1 | -1) => setZoom(stepZoom(ZOOMS, zoomRef.current, dir))
  const fit = () => {
    const el = scroller.current
    if (!el) return
    const f = fitBoards(fileRef.current.design, el.clientWidth, el.clientHeight)
    setStarts(f.starts)
    setZoom(f.zoom)
  }
  useLayoutEffect(() => {
    const el = scroller.current
    const a = anchor.current
    if (!el || !a) return
    anchor.current = null
    el.scrollLeft = a.x * el.scrollWidth - el.clientWidth / 2
    el.scrollTop = a.y * el.scrollHeight - el.clientHeight / 2
  }, [zoom])

  // ---------- the drawing ----------
  /**
   * How this editor's canvas draws: ids of its own, and pictures from blob: URLs made once per asset, so a drawing
   * never carries a photo as base64. URLs of assets the design no longer holds are let go after each change (an undo
   * that brings one back makes it again), and all of them when the editor closes. Each layer's drawing is kept (reuse)
   * while it and what it reads are the same objects, so an edit redraws only what it changed; it's let go on close.
   */
  const blobs = useRef(new Map<Uint8Array, string>())
  /** this editor has painted: its wet paint is let go on close */
  const painted = useRef(false)
  const draw = useMemo(
    () => ({
      idPrefix: `e${++editors}-`,
      editorReference: true,
      reuse: new LayerReuse(),
      imageUrl: (bytes: Uint8Array, mime: string): string => {
        let url = blobs.current.get(bytes)
        if (!url) blobs.current.set(bytes, (url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mime }))))
        return url
      }
    }),
    []
  )
  useEffect(() => {
    const held = new Set(Object.values(file.assets))
    for (const [bytes, url] of blobs.current) {
      if (held.has(bytes)) continue
      URL.revokeObjectURL(url)
      forgetInlined(url)
      blobs.current.delete(bytes)
      // a kept drawing may name the URL just let go: an undo bringing its layer back must draw it again
      draw.reuse.clear()
    }
  }, [file])
  useEffect(
    () => () => {
      for (const url of blobs.current.values()) {
        URL.revokeObjectURL(url)
        forgetInlined(url)
      }
      blobs.current.clear()
      draw.reuse.clear()
      if (painted.current) void import('./paint/service').then(m => m.closePaint(draw.idPrefix))
    },
    []
  )
  const drawn = useMemo(() => {
    if (!fonts) return null
    const downgrades: Downgrade[] = []
    const boards: Drawn[] = file.design.artboards.map(a => {
      try {
        let besideUrl: string | undefined
        if (a.reference?.placement === 'beside') {
          const bytes = file.assets[a.reference.asset]
          const info = bytes && imageInfo(bytes)
          if (info) besideUrl = draw.imageUrl(bytes, `image/${info.type === 'jpg' ? 'jpeg' : info.type}`)
        }
        return { a, besideUrl, parts: designToParts(file.design, a.id, { ...draw, fonts, assets: file.assets, mode: 'raster', downgrades }) }
      } catch (e) {
        return { a, parts: null, error: (e as Error).message }
      }
    })
    return { boards, downgrades }
  }, [file, fonts])
  // Keep the painting and its newly placed side reference together in the viewport.
  const besideCount = file.design.artboards.filter(a => a.reference?.placement === 'beside').length
  const previousBesideCount = useRef(besideCount)
  useLayoutEffect(() => {
    const added = besideCount > previousBesideCount.current
    previousBesideCount.current = besideCount
    const el = scroller.current
    if (added && el?.clientWidth && el.clientHeight) {
      const z = fitBoards(file.design, el.clientWidth, el.clientHeight).zoom
      if (z < zoomRef.current) setZoom(z)
    }
  }, [besideCount])
  // An artboard came or went: the rows are chosen again, and the artboard in view stays where it is on screen.
  const cells = gridCells(file.design)
  const held = useRef<{ id: string; left: number; top: number } | null>(null)
  const spotOf = (id: string) => scroller.current?.querySelector(`.de-board-area[data-board="${CSS.escape(id)}"]`)?.getBoundingClientRect()
  useLayoutEffect(() => {
    const el = scroller.current
    if (zoom === null || !el?.clientWidth || !el.clientHeight) return
    const next = fitBoards(file.design, el.clientWidth, el.clientHeight).starts
    if (next.join() === starts.join()) return
    const id = boardInSight()?.id
    const r = id ? spotOf(id) : undefined
    held.current = id && r ? { id, left: r.left, top: r.top } : null
    setStarts(next)
  }, [cells])
  // Another layout was chosen (or undone): everything is fitted again, so it's seen whole.
  const rowsKey = file.design.boardRows?.join() ?? ''
  const shownRows = useRef(rowsKey)
  useLayoutEffect(() => {
    if (shownRows.current === rowsKey) return
    shownRows.current = rowsKey
    if (zoom !== null && scroller.current?.clientWidth) fit()
  }, [rowsKey])
  useLayoutEffect(() => {
    const was = held.current
    held.current = null
    const r = was && spotOf(was.id)
    if (!was || !r || !scroller.current) return
    scroller.current.scrollLeft += r.left - was.left
    scroller.current.scrollTop += r.top - was.top
  }, [starts])
  // The first fit, once there is something to fit and a canvas with a size to fit it in. A tab opened behind another
  // has none yet (it isn't shown): it fits when it first gets one.
  useLayoutEffect(() => {
    if (zoom !== null || !drawn || !scroller.current) return
    const el = scroller.current
    const fitted = (): boolean => {
      if (!el.clientWidth || !el.clientHeight) return false
      const { starts: rows, zoom: z } = fitBoards(fileRef.current.design, el.clientWidth, el.clientHeight)
      setStarts(rows)
      zoomRef.current = z
      setZoomState(z)
      return true
    }
    if (fitted()) return
    const watch = new ResizeObserver(() => fitted() && watch.disconnect())
    watch.observe(el)
    return () => watch.disconnect()
  }, [drawn, zoom])

  // ---------- status bar (cached; the shell polls it) ----------
  const statusRef = useRef<StatusItem[]>([])
  useEffect(() => {
    const boards = file.design.artboards.length
    const left = drawn?.downgrades ?? []
    statusRef.current = [
      { text: plural(boards, 'artboard') },
      { text: plural(layerTotal(file.design), 'layer') },
      ...(zoom !== null ? [{ text: `${Math.round(zoom * 100)}%`, title: 'Zoom (Ctrl+scroll)', run: () => live.current.fit() }] : []),
      ...(left.length
        ? [{ text: `${plural(left.length, 'layer')} not drawn`, title: left.map(d => `${d.name || d.layer}: ${d.reason}`).join('\n') }]
        : [])
    ]
  }, [file, zoom, drawn])

  // ---------- keyboard while this tab is in front ----------
  useEffect(() => {
    if (!props.active) return
    const k = (e: KeyboardEvent) => {
      if (context) return
      const history = historyShortcut(e, root.current)
      const input = typing(e.target)
      if (input && !history) return
      const L = live.current
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      // the editor's own keys only while focus is in it (not in the explorer or a dialog)
      const here = !document.activeElement || document.activeElement === document.body || !!root.current?.contains(document.activeElement)
      let run: (() => void) | null = null
      if (mod && !e.altKey) {
        const arrangement = !input && here && ARRANGE_KEYS.find(binding => binding.code === e.code && binding.shift === e.shiftKey)
        if (arrangement) run = () => L.arrange(arrangement.to)
        else if (history) run = history === 'undo' && !input && toolRef.current === 'markup' && marksRef.current ? L.undoMark : L[history]
        else if (here && key === 'g') run = e.shiftKey ? L.ungroup : L.group
        else if (here && key === 'd' && !e.shiftKey) run = L.duplicate
        else if (here && key === 'j' && !e.shiftKey) run = () => void L.duplicate(true)
        else if (here && e.code === 'KeyN' && e.shiftKey) run = L.newLayer
        else if (here && key === 'a' && !e.shiftKey) run = L.selectAll
        else if (here && e.code === 'KeyA' && e.shiftKey) run = () => {
          void L.flush().then(() => { if (propsRef.current.active) L.deselect() })
        }
        else if (here && key === 'k' && e.shiftKey) run = () => L.setTool('image')
        // the 7 key by its place, as in Illustrator (a layout may type another character there)
        else if (here && e.code === 'Digit7' && !e.shiftKey) run = () => void L.mask()
        // the 4 key by its place too: Shift turns it into another character on most layouts
        else if (here && e.code === 'Digit4' && e.shiftKey) run = () => L.toggleView('grid')
      } else if (mod && e.altKey && !e.shiftKey && here && e.code === 'Digit7') {
        run = L.unmask
      } else if (mod && e.altKey && !e.shiftKey && here && e.code === 'KeyK') {
        run = () => void L.createComponent()
      } else if (mod && e.altKey && !e.shiftKey && here && e.code === 'KeyB') {
        run = () => void L.detach()
      } else if (mod && e.altKey && !e.shiftKey && here && e.code === 'KeyC') {
        run = L.copyStyleNow
      } else if (mod && e.altKey && !e.shiftKey && here && e.code === 'KeyV') {
        run = L.pasteStyleNow
      } else if (!mod && e.altKey && !e.shiftKey && here && (e.code === 'KeyH' || e.code === 'KeyV') && selRef.current.ids.length) {
        // center across (H) or down (V), by the key's place; to what the panel's switch says
        const edge = e.code === 'KeyH' ? 'center' : 'middle'
        run = () => L.alignTo(edge)
      } else if (here && !mod && !e.altKey) {
        // with nothing selected these keys keep doing what they do (the arrows scroll the canvas)
        const s = selRef.current
        const step = e.shiftKey ? 10 : 1
        if (key === 'escape' && marksRef.current) run = () => {
          setMarks(null)
          if (toolRef.current === 'markup') L.setTool('select')
        }
        else if (key === 'enter' && toolRef.current === 'markup' && !(e.target instanceof HTMLButtonElement)) run = L.commentOnMarks
        else if (key === 'escape') run = toolRef.current !== 'select' ? () => L.setTool('select') : s.ids.length || s.scope ? L.escape : null
        else if (!e.shiftKey && key === 'k' && !e.repeat) run = L.togglePlayback
        else if (!e.shiftKey && TOOL_KEYS[key]) run = () => L.setTool(TOOL_KEYS[key])
        else if (e.shiftKey && e.code === 'KeyR') run = () => L.toggleView('rulers')
        else if (!s.ids.length) run = null
        else if (key === 'delete' || key === 'backspace') run = L.remove
        // by the key's place, as the 7 of the mask keys is
        else if (e.shiftKey && e.code === 'KeyH') run = () => L.flip('x')
        else if (e.shiftKey && e.code === 'KeyV') run = () => L.flip('y')
        else if (key === 'arrowleft') run = () => L.nudge(-step, 0)
        else if (key === 'arrowright') run = () => L.nudge(step, 0)
        else if (key === 'arrowup') run = () => L.nudge(0, -step)
        else if (key === 'arrowdown') run = () => L.nudge(0, step)
      }
      if (!run) return
      e.preventDefault()
      run()
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [props.active, context])

  // Ctrl+C, Ctrl+X and Ctrl+V on layers. In a field, the text being edited or words selected elsewhere they stay the browser's.
  useEffect(() => {
    if (!props.active) return
    const ours = (e: ClipboardEvent) => {
      if (e.defaultPrevented || pendingContext.current || typing(e.target) || live.current.texts.current) return false
      const on = document.activeElement
      if (on && on !== document.body && !root.current?.contains(on)) return false
      return e.type === 'paste' || !!window.getSelection()?.isCollapsed || !window.getSelection()?.rangeCount
    }
    const take = (e: ClipboardEvent) => {
      if (!ours(e)) return
      const h = live.current.holdSelected(e.type === 'cut')
      if (!h) return
      e.preventDefault()
      e.clipboardData?.setData(LAYERS_MIME, h.id)
      e.clipboardData?.setData('text/plain', h.names)
      if (e.type === 'cut') void live.current.cutHeld(h)
    }
    const paste = (e: ClipboardEvent) => {
      if (!ours(e)) return
      const picture = [...(e.clipboardData?.files ?? [])].find(f => f.type.startsWith('image/'))
      const text = e.clipboardData?.getData('text/plain') ?? ''
      if (e.clipboardData?.getData(LAYERS_MIME) === heldLayers() && heldLayers()) void live.current.pasteLayers()
      else if (picture) void (picture.type === 'image/svg+xml' ? live.current.importSvgFile(picture) : live.current.placePicture(picture, null))
      else if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(text)) void live.current.importSvgFile(new File([text], 'Pasted.svg', { type: 'image/svg+xml' }))
      else if (heldLayers()) void live.current.pasteLayers()
      else return
      e.preventDefault()
    }
    window.addEventListener('copy', take)
    window.addEventListener('cut', take)
    window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('copy', take)
      window.removeEventListener('cut', take)
      window.removeEventListener('paste', paste)
    }
  }, [props.active])

  // ---------- the handle the shell and agents use ----------
  /** The first artboard as a PNG thumbnail, THUMBNAIL_SIDE px on its long side, drawn as the canvas draws it. */
  const drawThumbnail = async (f: DesignFile): Promise<Uint8Array> => {
    const fonts = fontsRef.current?.source
    const a = f.design.artboards[0]
    if (!fonts || !a) throw new Error('There is nothing to draw a thumbnail with yet.')
    const size = thumbnailSize(a.width, a.height)
    // from the canvas's own layer drawings, its pictures as data: URLs (thumbnailSvg)
    const svg = await thumbnailSvg(f.design, a.id, draw, { fonts, assets: f.assets, size })
    // drawn in the hidden window, so a design that takes long to draw never holds up this one
    return api.designRaster(svg, size.width, size.height)
  }
  /** One artboard as the canvas draws it, with the person's markup over it: the picture their comment carries. */
  const drawMarked = async (f: DesignFile, board: Artboard, strokes: Stroke[]): Promise<File> => {
    if (!fontsRef.current) await firstFonts.current
    const fonts = fontsRef.current?.source
    if (!fonts) throw new Error('The fonts of this design are not loaded yet.')
    const size = markPictureSize(board.width, board.height)
    const svg = await thumbnailSvg(f.design, board.id, draw, { fonts, assets: f.assets, size })
    return markPicture(await api.designRaster(svg, size.width, size.height), strokes, size)
  }
  /**
   * Each artboard on its own page, drawn as the canvas draws it and scaled to fit (File > Print). It waits for the
   * design's fonts, and refuses (the shell says why) rather than print a design it can't draw.
   */
  const printHtml = async (): Promise<string> => {
    if (!fontsRef.current) await firstFonts.current
    const fonts = fontsRef.current?.source
    if (!fonts) throw new Error(failedRef.current || 'This design is still loading. Try again in a moment.')
    const f = fileRef.current
    return designPrintHtml(f.design, { fonts, assets: f.assets }, stem(propsRef.current.path))
  }
  // (the shell builds its menus once per tab, not per selection, so these act on whatever is selected when run)
  const isProjectKit = () => kitProject.current?.kit?.id === fileRef.current.design.id
  const toggleProjectKit = async () => {
    if (!kitProject.current || markingKit.current) return
    const on = !isProjectKit()
    const path = propsRef.current.path
    markingKit.current = true
    try {
      if (on) {
        const board = fileRef.current.design.artboards[0]
        if (!board || !await userOps(board.id, [{ op: 'style', ids: true }])) return
      }
      await api.markDesignKit(path, on)
      say(on ? "Marked as this project's brand kit" : 'Cleared the brand kit mark')
    } catch (error) {
      say((error as Error).message, 'problem')
    } finally {
      markingKit.current = false
    }
  }
  const menus = (): Partial<Record<MenuName, MenuItem[]>> => {
    // These menus keep focus where it was, so end any text session before running the item.
    const ending = (items: MenuItem[], wait = false): MenuItem[] =>
      items.map(i => i.run ? {
        ...i,
        get disabled() { return i.disabled },
        run: () => {
          if (pendingContext.current || i.disabled) return
          if (wait) {
            void live.current.flush().then(() => { if (propsRef.current.active) i.run!() })
          } else {
            void live.current.texts.end()
            i.run!()
          }
        }
      } : i)
    // The shell keeps the menu items between selections. Evaluate their availability when it opens the menu.
    const selectItems: MenuItem[] = [
      { label: 'Select all', shortcut: 'Ctrl+A', run: () => live.current.selectAll() },
      { label: 'Deselect', shortcut: 'Ctrl+Shift+A', get disabled() { return !selRef.current.ids.length }, run: () => live.current.deselect() },
      { label: '', sep: true },
      ...(['fill', 'stroke'] as const).map(key => ({
        label: `Select same ${key}`,
        get disabled() { return !live.current.samePaint(key) },
        run: () => live.current.selectSame(key)
      }))
    ]
    const m = {
      File: [{ label: 'Import SVG...', run: () => live.current.pickSvg() }],
      Edit: [
        { label: 'Duplicate', shortcut: 'Ctrl+D', run: () => void live.current.duplicate() },
        { label: 'Duplicate in place', shortcut: 'Ctrl+J', run: () => void live.current.duplicate(true) },
        { label: 'Delete', shortcut: 'Del', run: () => live.current.remove() },
        { label: '', sep: true },
        { label: 'Copy style', shortcut: 'Ctrl+Alt+C', run: () => live.current.copyStyleNow() },
        { label: 'Paste style', shortcut: 'Ctrl+Alt+V', run: () => live.current.pasteStyleNow() },
        { label: '', sep: true },
        { label: 'Group', shortcut: 'Ctrl+G', run: () => void live.current.group() },
        { label: 'Ungroup', shortcut: 'Ctrl+Shift+G', run: () => void live.current.ungroup() }
      ],
      Insert: [
        { label: 'New artboard...', run: () => setBoardDialog('new') },
        { label: 'Linked artboard...', run: () => void live.current.texts.end().then(() => setBoardDialog('link')) },
        { label: 'Save artboard as a template...', run: () => void live.current.texts.end().then(() => setBoardDialog('save')) },
        { label: '', sep: true },
        { label: 'Rectangle', shortcut: 'R', run: () => live.current.setTool('rect') },
        { label: 'Ellipse', shortcut: 'O', run: () => live.current.setTool('ellipse') },
        { label: 'Polygon', shortcut: 'Y', run: () => live.current.setTool('polygon') },
        { label: 'Star', shortcut: 'S', run: () => live.current.setTool('star') },
        { label: 'Line', shortcut: 'L', run: () => live.current.setTool('line') },
        { label: 'Pen', shortcut: 'P', run: () => live.current.setTool('pen') },
        { label: 'Pencil', shortcut: 'N', run: () => live.current.setTool('pencil') },
        { label: 'Text', shortcut: 'T', run: () => live.current.setTool('text') },
        { label: 'Connector', shortcut: 'X', run: () => live.current.setTool('connector') },
        { label: 'Markup for a comment', shortcut: 'C', run: () => live.current.setTool('markup') },
        { label: 'Picture...', shortcut: 'Ctrl+Shift+K', run: () => live.current.setTool('image') }
      ],
      Object: [
        { label: 'Bring forward', shortcut: 'Ctrl+]', run: () => live.current.arrange('forward') },
        { label: 'Send backward', shortcut: 'Ctrl+[', run: () => live.current.arrange('backward') },
        { label: 'Bring to front', shortcut: 'Ctrl+Shift+]', run: () => live.current.arrange('front') },
        { label: 'Send to back', shortcut: 'Ctrl+Shift+[', run: () => live.current.arrange('back') },
        { label: '', sep: true },
        { label: 'Union', run: () => void live.current.combine('union') },
        { label: 'Subtract', run: () => void live.current.combine('subtract') },
        { label: 'Intersect', run: () => void live.current.combine('intersect') },
        { label: 'Exclude', run: () => void live.current.combine('exclude') },
        { label: '', sep: true },
        { label: 'Use as mask', shortcut: 'Ctrl+7', run: () => void live.current.mask() },
        { label: 'Release mask', shortcut: 'Ctrl+Alt+7', run: () => live.current.unmask() },
        { label: '', sep: true },
        { label: 'Flip horizontal', shortcut: 'Shift+H', run: () => live.current.flip('x') },
        { label: 'Flip vertical', shortcut: 'Shift+V', run: () => live.current.flip('y') },
        { label: '', sep: true },
        { label: 'Convert to path', run: () => void live.current.convertSelection() },
        { label: 'Put text on path', run: () => void live.current.textOnPath() },
        { label: 'Compact', run: () => void live.current.compact() },
        { label: '', sep: true },
        { label: 'Create component', shortcut: 'Ctrl+Alt+K', run: () => void live.current.createComponent() },
        { label: 'Detach instance', shortcut: 'Ctrl+Alt+B', run: () => void live.current.detach() }
      ],
      View: [
        { label: 'Zoom in', run: () => zoomBy(1) },
        { label: 'Zoom out', run: () => zoomBy(-1) },
        { label: 'Fit artboards', run: fit },
        { label: 'Artboard layout', submenu: layoutItems() },
        { label: '', sep: true },
        { label: 'Rulers', shortcut: 'Shift+R', checked: view.rulers, run: () => live.current.toggleView('rulers') },
        { label: 'Guides', checked: view.guides, run: () => live.current.toggleView('guides') },
        { label: 'Layout grid', shortcut: 'Ctrl+Shift+4', checked: view.grid, run: () => live.current.toggleView('grid') },
        { label: '', sep: true },
        { label: 'Snap to layers', checked: snapOn, run: toggleSnap },
        { label: 'Timeline', checked: view.timeline, run: () => live.current.toggleView('timeline') }
      ]
    }
    const kitItem: MenuItem = {
      label: "Use as this project's brand kit",
      checked: isProjectKit(),
      get disabled() { return !kitProject.current || markingKit.current },
      title: kitProject.current ? undefined : 'Add this folder as a project first',
      run: () => void toggleProjectKit()
    }
    return {
      ...m, File: [...ending(m.File), ...ending([kitItem], true)], Edit: ending(m.Edit),
      Insert: ending(m.Insert), Object: ending(m.Object), Select: ending(selectItems, true)
    }
  }
  const pickSvg = () => svgInput.current?.click()
  const live = useRef({
    pickSvg, agentOp, undo, redo, zoomBy, fit, menus, nudge, remove, newLayer, duplicate, arrange, group, ungroup, combine, mask, unmask, createComponent, detach, selectAll, deselect, samePaint, selectSame, escape, showAnchor,
    linkedOp, startLinks: links.start, chosen, arrangeBoards, holdSelected, cutHeld, pasteLayers, clipboardCommand, placePicture, importSvgFile, printHtml, drawMarked, undoMark, commentOnMarks, setTool, userOps, say, texts, flush, flip, alignTo, copyStyleNow, pasteStyleNow, toggleView, textOnPath, toggleOutlines, convertSelection, togglePlayback, compact
  })
  live.current = {
    pickSvg, agentOp, undo, redo, zoomBy, fit, menus, nudge, remove, newLayer, duplicate, arrange, group, ungroup, combine, mask, unmask, createComponent, detach, selectAll, deselect, samePaint, selectSame, escape, showAnchor,
    linkedOp, startLinks: links.start, chosen, arrangeBoards, holdSelected, cutHeld, pasteLayers, clipboardCommand, placePicture, importSvgFile, printHtml, drawMarked, undoMark, commentOnMarks, setTool, userOps, say, texts, flush, flip, alignTo, copyStyleNow, pasteStyleNow, toggleView, textOnPath, toggleOutlines, convertSelection, togglePlayback, compact
  }

  useEffect(() => {
    let gone = false
    let pendingKitChange = false
    const stopKit = api.onKitChanged(({ project }) => {
      if (kitProject.current && kitProject.current.path !== project) return
      if (!kitReady.current) pendingKitChange = true
      else void enqueue(() => fetchKit(true))
    })
    const L = () => live.current
    const later = (): LaterThumbs<DesignFile> =>
      (laterThumbs.current ??= new LaterThumbs<DesignFile>(
        run => requestIdleCallback(run, { timeout: 2000 }),
        f => drawThumbnail(f),
        (f, png, mtime) => {
          if (gone) return
          thumbs.current.drawn(f.design, png)
          if (mtime !== undefined) void api.designThumbCache(propsRef.current.path, png, { mtime }).catch(() => {})
        }
      ))
    const handle: EditorHandle = {
      language: 'design',
      // Only the assets the file on disk doesn't hold yet go along: the worker copies the rest from the file. The first
      // artboard is drawn as a new thumbnail when the file's is out of date.
      getPayload: async (): Promise<FilePayload> => {
        const file = fileRef.current
        // a picture is drawn flat from the whole design, and the file is its own thumbnail
        if (isPicture(propsRef.current.path)) return saves.current.full(file)
        const { file: f, shows, stale } = await thumbs.current.prepare(file, 'later')
        const p = thumbs.current.handOut(saves.current.partial(f), shows)
        if (stale) staleSaves.current.set(p, file)
        return p
      },
      // Everything: for a copy somewhere else (save as, a version kept before a restore, gdocs look), and for a save
      // again when a partial one failed (the file was replaced from outside). It never draws a thumbnail.
      peekPayload: async (): Promise<FilePayload> => {
        const { file: f, shows } = await thumbs.current.prepare(fileRef.current, null)
        return thumbs.current.handOut(saves.current.full(f), shows)
      },
      saved: (p, mtime) => {
        saves.current.saved(p)
        thumbs.current.saved(p)
        // written without a thumbnail that shows it: one is drawn now, kept for the Home card and the next save
        const file = staleSaves.current.get(p)
        if (file) later().ask(file, mtime)
      },
      getPrintHtml: () => L().printHtml(),
      textAsOutlines: () => fileRef.current.design.textAsOutlines === true,
      hasAnimation: () => hasAnimation(fileRef.current),
      agent: (op, agent) => L().agentOp(op, agent),
      linked: op => L().linkedOp(op),
      command: id => {
        // the shell's Edit menu keeps focus in a text session: it ends first
        if (id === 'undo') L().undo()
        else if (id === 'redo') L().redo()
        else if (id === 'selectAll' && !pendingContext.current) {
          void L().texts.end()
          L().selectAll()
        }
        else if ((id === 'cut' || id === 'copy' || id === 'paste') && !pendingContext.current) void L().clipboardCommand(id)
        // File > Export > Text as outlines in SVG (the shell finished the text session before asking)
        else if (id === 'textAsOutlines') L().toggleOutlines()
      },
      menus: () => L().menus(),
      flush: () => L().flush(),
      zoomBy: dir => L().zoomBy(dir),
      focus: () => scroller.current?.focus({ preventScroll: true }),
      status: () => statusRef.current,
      // a comment on the first selected layer, quoted by its name
      // (or on what was just drawn with the markup tool, which the comment takes over)
      commentAnchor: () => {
        const m = marksRef.current
        const marked = m?.draft ? boardOf(m.board) : undefined
        if (m && marked) {
          setMarks({ ...m, draft: false })
          if (toolRef.current === 'markup') L().setTool('select')
          return { anchor: { artboard: marked.id, marks: m.strokes }, quote: `Markup on ${marked.name}`, picture: L().drawMarked(fileRef.current, marked, m.strokes) }
        }
        const l = L().chosen()[0]
        return l ? { anchor: { artboard: selRef.current.board, layer: l.id }, quote: l.name } : null
      },
      showAnchor: a => L().showAnchor(a)
    }
    // Ready for agents (and for gdocs look to picture it) once the fonts are in; a failure is reported to each op.
    firstFonts.current = loadFonts(fileRef.current)
      .catch(e => {
        const msg = `Could not load fonts for this design: ${(e as Error)?.message || e}`
        failedRef.current = msg
        setFailed(msg)
      })
    const ready = firstFonts.current
      .then(() => {
        if (!gone && !failedRef.current) return enqueue(() => fetchKit(true, () => !gone))
      })
      .finally(() => {
        if (gone) return
        kitReady.current = true
        if (pendingKitChange) void enqueue(() => fetchKit(true))
        handleRef.current = handle
        props.setHandle(handle)
        L().startLinks()
      })
    void ready.then(() => {
      // A design opened with no thumbnail, or a stale one: draw it once the fonts are in and keep it for the Home card,
      // in the home folder. Opening never writes the design file or adds a version.
      const opened = loaded?.file
      if (gone || failedRef.current || !opened || (opened.thumbnail && !opened.design.thumbnailStale)) return
      // kept only while the file is still the one it was drawn from (loaded.opened); one drawn after its last save in
      // the app (the save went out stale) is kept already
      return api.designThumbnail(propsRef.current.path).then(kept => {
        if (kept || gone) return
        return drawThumbnail(opened).then(png => api.designThumbCache(propsRef.current.path, png, loaded?.opened))
      })
    }).catch(() => {})
    return () => {
      gone = true
      kitReady.current = false
      laterThumbs.current?.stop()
      stopKit()
      props.setHandle(null)
    }
  }, [])
  useEffect(() => {
    if (props.active && kitReady.current) void enqueue(() => fetchKit(false))
  }, [props.active, props.path])

  const z = zoom ?? 1
  const canUndo = past.current.length > 0
  const canRedo = future.current.length > 0
  const kitSource = kitRef.current?.file ?? null
  const brand = !isProjectKit() && (kitProject.current?.kit || file.design.kit) ? kitPanel(file.design, kitSource) : undefined
  const picked = board ? layersOn(board, sel.ids) : []
  const trail = board && sel.scope ? crumbs(board, sel.scope) : []
  const groupable = board ? groupTargets(board, sel.ids).length : 0
  // the text a session on the one picked layer has selected, which the panel's text styles go on (Ruling 24)
  const session = texts.current
  const textRange: TextRange | null =
    session && board && session.board === board.id && session.id && !session.fresh && picked.length === 1 && picked[0].id === session.id && session.sel.end > session.sel.start
      ? {
          runs: session.runs,
          start: session.sel.start,
          end: session.sel.end,
          apply: (patch, refocus) => styleText(session.board, session.id!, patch, refocus),
          preview: patch => {
            const style = patch && textStyle(patch)
            if (!patch || style) texts.preview(style)
          }
        }
      : null
  return (
    <div
      className="de-editor" ref={root} aria-busy={contextBusy || undefined}
      onPointerDownCapture={guardContextInput} onMouseDownCapture={guardContextInput}
      onClickCapture={guardContextInput} onDoubleClickCapture={guardContextInput}
      onContextMenuCapture={guardContextInput}
    >
      <div className="toolbar de-toolbar">
        <button className="tb" data-design-history disabled={!canUndo && !contextBusy} title={canUndo ? `Undo ${past.current.at(-1)!.label} (Ctrl+Z)` : 'Undo (Ctrl+Z)'} onClick={undo}>
          <Glyph d={P.undo} />
        </button>
        <button className="tb" data-design-history disabled={!canRedo} title={canRedo ? `Redo ${future.current.at(-1)!.label} (Ctrl+Y)` : 'Redo (Ctrl+Y)'} onClick={redo}>
          <Glyph d={P.redo} />
        </button>
        <span className="tb-sep" />
        <button className="tb" title="Zoom out" onClick={() => zoomBy(-1)}>
          <Glyph d={P.out} />
        </button>
        <button className="tb de-zoom" title="Fit artboards" onClick={fit}>
          {Math.round(z * 100)}%
        </button>
        <button className="tb" title="Zoom in" onClick={() => zoomBy(1)}>
          <Glyph d={P.in} />
        </button>
        <span className="tb-sep" />
        <Tools tool={tool} onTool={setTool} />
        <input
          ref={pictureInput}
          type="file"
          accept={PICTURE_FILES}
          hidden
          onChange={e => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void placePicture(f, referenceTarget.current)
            referenceTarget.current = null
          }}
        />
        <input
          ref={svgInput}
          type="file"
          accept=".svg,image/svg+xml"
          hidden
          onChange={e => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void importSvgFile(f)
          }}
        />
      </div>
      {notes.length > 0 && (
        <div className="de-notes" role="status">
          <div className="de-notes-row">
            <span className="grow">
              {notes.length === 1 ? `Opening this design fixed ${notes[0]}.` : `Opening this design fixed ${notes.length} things.`}
            </span>
            {notes.length > 1 && (
              <button className="de-link" onClick={() => setNotesOpen(!notesOpen)}>
                {notesOpen ? 'Hide' : 'Show'}
              </button>
            )}
            <button className="icon-btn sm" title="Dismiss" onClick={() => setNotes([])}>
              <Glyph d={P.close} />
            </button>
          </div>
          {notesOpen && (
            <ul>
              {notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {links.trouble.map(t => (
        <div key={t.board} className="de-notes" role="status">
          <div className="de-notes-row">
            <span className="grow">{t.message}{t.kind === 'ask' ? ' Which one should both be?' : ''}</span>
            {t.kind === 'ask' ? <>
              <button className="de-link" onClick={() => void links.sync(t.board, 'here')}>The one here</button>
              <button className="de-link" onClick={() => void links.sync(t.board, 'there')}>The one in {t.original}</button>
            </> : <>
              <button className="de-link" onClick={() => void links.sync(t.board)}>Try again</button>
              {t.kind === 'lost' && <button className="de-link" onClick={() => (showBoard(t.board), setBoardDialog('relink'))}>Pick another</button>}
              <button className="de-link" onClick={() => unlink(t.board)}>Unlink</button>
              <button className="icon-btn sm" title="Dismiss" onClick={() => links.dismiss(t.board)}>
                <Glyph d={P.close} />
              </button>
            </>}
          </div>
        </div>
      ))}
      <div className="de-body">
        {board && (
          <Layers
            design={file.design}
            board={board}
            sel={sel}
            renaming={renaming}
            onRename={setRenaming}
            onSelect={select}
            onContextMenu={openContext}
            onBoard={id => select({ board: id, ids: [], scope: null })}
            onReferencePick={() => {
              referenceTarget.current = board.id
              pictureInput.current?.click()
            }}
            onReferenceChange={patch => void userOps(board.id, [{ op: 'reference', ...patch }])}
            onSet={(ids, p) => void userOps(board.id, ids.map(id => ({ op: 'set', layer: id, props: p })))}
            onSetMany={(ids, p) => void userOps(board.id, [{ op: 'apply', ops: [{ op: 'set', layerIds: ids, props: p }] }])}
            onMove={(id, target, open) => void userOps(board.id, file => {
              const current = file.design.artboards.find(a => a.id === board.id)
              return current ? layerDropOps(current, id, target, open) : []
            })}
            onNewLayer={newLayer}
            onGroup={() => void group()}
            onUngroup={() => void ungroup()}
            onMask={() => void mask()}
            onDuplicate={() => void duplicate(true)}
            onDelete={() => void remove()}
            onPaintPass={(id, pass, change) => void userOps(board.id, [{ op: 'paint', layer: id, pass, ...change }])}
            onMoveRows={arrange}
          />
        )}
        <div className="de-workspace">
          {trail.length > 1 && (
            <nav className="de-crumbs" aria-label="Group path">
              {trail.map(({ id, name }, i) => (
                <span key={id ?? ''}>
                  {i > 0 && <span aria-hidden="true">&gt;</span>}
                  <button type="button" className="btn sm" aria-current={id === sel.scope ? 'location' : undefined}
                    onClick={() => void leaveTo(id)}>{name}</button>
                </span>
              ))}
            </nav>
          )}
          <div className={`de-stage${view.rulers ? ' rulers' : ''}`}>
            {view.rulers && <div className="de-rulers" ref={setRulerHost} />}
            {(tool === 'markup' || marks?.draft) && (
              <div className="de-mark-bar" role="toolbar" aria-label="Markup">
                <span>{marks?.draft ? 'Draw more, or comment on it.' : 'Draw on an artboard to show what you mean.'}</span>
                {marks?.draft && <button className="btn sm" title="Undo the last stroke (Ctrl+Z)" onClick={undoMark}>Undo</button>}
                <button className="btn sm" title="Discard the markup (Esc)" onClick={() => (setMarks(null), setTool('select'))}>Cancel</button>
                <button className="btn sm primary" title="Comment on the markup (Enter)" disabled={!marks?.draft} onClick={commentOnMarks}>Comment</button>
              </div>
            )}
            <div className="de-canvas" ref={scroller} tabIndex={-1}>
              {failed ? (
                <div className="editor-placeholder">{failed}</div>
              ) : !drawn || !fonts ? (
                <div className="editor-placeholder"><Musing kind={namesFonts(file.design) ? 'fonts' : 'design'} /></div>
              ) : (
                <Canvas
              kit={kitSource}
                  ref={canvas}
                  file={file}
                  fonts={fonts}
                  draw={draw}
                  boards={drawn.boards}
                  time={timingPreview ? previewTime ?? 0 : previewTime}
                  timingPreview={timingPreview}
                  zoom={z}
                  ready={zoom !== null}
                  pad={PAD}
                  starts={starts}
                  sel={sel}
                  flash={flash}
                  reveal={reveal}
                  active={props.active}
                  snap={snapOn}
                  rulers={view.rulers ? rulerHost : null}
                  guides={view.guides}
                  grid={view.grid}
                  onShowGuides={() => toggleView('guides', true)}
                  tool={tool}
                  pencil={pencil}
                  marks={marks}
                  onMark={addMark}
                  onTool={setTool}
                  onSay={say}
                  scroller={scroller}
                  onSelect={select}
                  contextOpen={!!context || contextBusy}
                  contextBusy={contextBusy}
                  onContextMenu={openContext}
                  onOps={userOps}
                  texts={texts}
                  onPart={(instance, part) => setFocusPart(f => ({ instance, part, n: (f?.n ?? 0) + 1 }))}
                  panelEdit={panelEdit}
                  editRequest={editRequest}
                  onPreviewFonts={loadPreviewFonts}
                />
              )}
            </div>
          </div>
        </div>
        <Props
          kitColors={brand?.colors}
          onAnimate={board ? animateLayers : undefined}
          keyframes={board && (animation || view.timeline) ? {
            time: previewTime ?? 0,
            duration: animation?.duration ?? 3,
            fps: animation?.fps ?? 30
          } : undefined}
          design={file.design}
          board={board ? { width: board.width, height: board.height, background: board.background } : undefined}
          onBackground={board ? background => void userOps(board.id, [{ op: 'artboard', action: 'background', background }], `background:${board.id}`) : undefined}
          link={board?.link ? {
            name: board.link.name,
            design: stem(linkedPath(props.path, board.link)),
            component: file.design.components.find(c => c.id === board.feeds)?.name,
            onOpen: () => window.dispatchEvent(new CustomEvent('gd-open-file', { cancelable: true, detail: { path: linkedPath(props.path, board.link!) } })),
            onChange: () => void texts.end().then(() => setBoardDialog('relink')),
            onUnlink: () => unlink(board.id)
          } : undefined}
          onBoardSize={board ? size => void userOps(board.id, [{ op: 'artboard', action: 'resize', artboard: board.id, size }]) : undefined}
          layers={picked}
          brushes={choices}
          pencil={tool === 'pencil' ? pencil : undefined}
          onPencil={setPencilSettings}
          textRange={textRange}
          onSet={(ids, p, liveChange) => {
            // a text session under way goes in first (Ruling 8): focus left it for the panel, but its end may not have run yet
            if (texts.current) void texts.end()
            // a panel preview stays until its op is in, so the layer never shows its old paint for a frame; the newest
            // preview (shown even if not yet rendered) is the one this set clears
            const done = panelSlot.sending()
            if (!board) return done()
            void userOps(board.id, ids.map(id => ({ op: 'set', layer: id, props: p })), liveChange ? `props:${ids.join(',')}:${Object.keys(p).join(',')}` : undefined).finally(done)
          }}
          onPreview={(ids, p) => panelSlot.show(p && board ? { board: board.id, edits: new Map(ids.map(id => [id, p])) } : null)}
          onCombine={op => void combine(op)}
          onGroup={groupable ? () => void group() : undefined}
          onMask={groupable >= 2 && groupable === picked.length ? () => void mask() : undefined}
          onEditMask={async group => {
            if (!board) return
            await flush()
            if (!propsRef.current.active || selRef.current.board !== board.id) return
            const current = boardOf(board.id)
            const layer = current && placedOn(current).get(group)?.layer
            if (layer?.type === 'group' && layer.clip && layer.children[0]) {
              select({ board: board.id, ids: [layer.children[0].id], scope: group })
            }
          }}
          onReleaseMask={async group => {
            if (!board) return
            await flush()
            if (propsRef.current.active) await userOps(board.id, [{ op: 'unmask', layer: group }])
          }}
          onFlip={flip}
          onEditPoints={id => void editPoints(id)}
          onAlign={alignTo}
          alignTo={alignTarget}
          onAlignTo={chooseAlignTarget}
          onDistribute={distribute}
          focusPart={focusPart}
          onPart={(instance, part, props, liveChange) =>
            board && void userOps(board.id, [{ op: 'set', layer: instance, part, props }], liveChange ? `part:${instance}:${part}:${Object.keys(props).join(',')}` : undefined)
          }
        >
          <Library
            design={file.design}
            brand={brand}
            kitText={kitSource?.design.styles.text}
            layers={picked}
            pencilActive={tool === 'pencil'}
            brushes={brushRows}
            pencilBrush={pencil.brush}
            onBrush={chooseBrush}
            onImportBrush={(file, pattern) => void importBrush(file, pattern)}
            onExportBrush={def => void exportBrush(def)}
            onMoreBrushes={() => window.dispatchEvent(new Event(OPEN_BRUSH_PACKS))}
            onDeleteBrush={id => void deleteBrush(id)}
            run={ops => {
              void texts.end()
              if (board) void userOps(board.id, ops)
            }}
            onPlace={c => void placeInstance(c)}
            onCreate={() => void createComponent()}
          />
        </Props>
      </div>
      {board && boardDialog === 'new' && <NewArtboardDialog board={board} onAdd={addArtboard} onClose={() => setBoardDialog(null)} />}
      {(boardDialog === 'link' || (boardDialog === 'relink' && board?.link)) && (
        <LinkDialog
          designPath={props.path}
          components={file.design.components.filter(c => !linkedKitItem(file.design, 'component', c.id) && !file.design.artboards.some(b => b.feeds === c.id))}
          current={boardDialog === 'relink' && board?.link ? { path: linkedPath(props.path, board.link), artboard: board.link.artboard } : undefined}
          onLink={pick => linkArtboard(pick, boardDialog === 'relink')}
          onClose={() => setBoardDialog(null)}
        />
      )}
      {board && boardDialog === 'save' && <SaveTemplateDialog board={board} selected={tops().layers.length} onSave={saveTemplate} onClose={() => setBoardDialog(null)} />}
      {layoutOpen && (
        <LayoutDialog
          boards={file.design.artboards}
          rows={file.design.boardRows}
          onUse={rows => (arrangeBoards(rows), setLayoutOpen(false))}
          onSaved={remenu}
          onClose={() => setLayoutOpen(false)}
        />
      )}
      {board && (animation || view.timeline) && (
        <Timeline
          key={board.id}
          board={board}
          active={props.active}
          texts={texts}
          selected={sel.ids}
          timingEdit={timingEdit}
          time={previewTime}
          playing={!!playback}
          onPlay={togglePlayback}
          onTime={scrubTime}
          onSettings={patch => void userOps(board.id, [{ op: 'timeline', ...patch }])}
          onSelect={id => select({ board: board.id, ids: [id], scope: locate(board, id).parent?.id ?? null })}
          onTimingPreview={setTimingEdit}
          onTimingCommit={({ id, patch }) => void userOps(board.id, [{ op: 'animate', layers: [id], ...patch }])}
        />
      )}
      {props.active && context && <ContextMenu at={context.at} items={contextItems(context)} preserveFocus onClose={() => setContext(null)} />}
      {notice}
    </div>
  )
}
