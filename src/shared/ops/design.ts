import { BUILTIN_BRUSHES, brushLoad, checkBrush, sameBrush, withoutMisplaced } from '../design/brushes'
import { bristleSettings, type BristleSettings } from '../design/bristleMarks'
import { arrangeRows, isArrangeDirection } from '../design/arrange'
import { ROWS_HELP, boardRows } from '../design/boardRows'
import { BOOLEAN_OPS, booleanOutlineOf, booleanPaths, outerMatrix, ownMatrix } from '../design/boolean'
import { type DiagramSpec, applyLayout, checkSpec, diagramGraph, diagramOn, diagramSizes, parseDiagramText, pinMoved, specOf } from '../design/diagram'
import { type Box, type Point, boundsOf as pointsBounds, boxOf, centerOf, fin, layerIndex, union } from '../design/geometry'
import { ARTBOARD_TOO_LARGE, MAX_ARTBOARD_SIDE, artboardOf, designSize, eachPaint, findLayers, newId, walk } from '../design/model'
import { IDENTITY, type Matrix, apply, invert, mul, parsePath, pathBounds, pathMeasure, pathToString, transformPath, translate } from '../design/path'
import { type Downgrade, type RasterPicture, designToSvg, rasterBox } from '../design/render'
import { PDF_PICTURE_SCALE, SHAPES_NOTE, designPdfHtml, labelFont, pdfFaceKey, pdfPlan } from '../design/pdf'
import { closedPath, defaultShape, nativeEllipseSegs, rectSegs, shapePath, textOutline } from '../design/shapes'
import { cleanSvg, exportLimits } from '../design/svgClean'
import { importSvg, importSvgAsOne, layerAsSvg } from '../design/svgImport'
import { keepFonts, textFlags } from '../design/keepFonts'
import { cleanText, num as fmt } from '../design/text'
import { type FontSource, embeddableFace } from '../design/fonts'
import { ICONS } from '../design/icons'
import { KIT_NOT_FOUND, linkedKitItem } from '../design/kit'
import { noAnimation } from '../design/animate'
import { COMPACT_STALE, COMPACT_SUMMARY, boardFingerprint, compactEntries, compactProtected } from '../design/compact'
import type {
  Artboard, BlendMode, BrushDef, Component, Design, DesignFile, Diagram, ElkGraph, FontRef, GridTrack, Layer, LayoutGrid, Override, Paint, RulerGuide, TextLayer,
  TextRun
} from '../design/types'
import {
  LIMIT, MAX_GRID_SIZE, MAX_LAYERS, MAX_SVG_MARKUP, MAX_TRACKS, type Past, SVG_LAYERS_FULL, TOO_LONG, heldIn, layerCount, layerCountKept, limitsOf, pastLimit,
  pastLimitKept, pastZipLimitKept,
  assetRefs, svgMarkupIn, svgMarkupOf
} from '../design/validate'
import type { AgentOp } from '../types'
import { animateOp, timelineOp } from './designAnimate'
import { kitOp } from './designKit'
import { copiesFor, paintFor } from './designPaste'
import { LINK_MOVED, boardHash, checkLink, feedComponents, receiveBoard } from './designLink'
import { MAX_PAINT_PIXELS, MAX_PAINT_TOTAL, PAINT_NEEDS_EDITOR, type PaintStroke, checkGround, checkStrokes, paintSeed } from '../design/paint'
import { imageInfo } from '../design/svgClean'
import {
  imageAsset, DEFAULT_FONT, type DesignDoc, type GroupLayer, MAX_SIZE, boundsOf, boundsOfLayers, componentOf, contains, coord, endOf, fontOf,
  assertOwnKitName, bool, brushIdFor, carryGroup, hexColor, hits, layerOn, list, locate, mirrored, nameOf, nextName, number, oneOf, overrideOf, paintOf, pathBox, pathFromStroke, propsOf, refit, shift, shortName,
  STYLE_KEYS, isAlongTarget, isAlongPaint, styleKeysFor, styleProps, styleTakes, text as textOf, upTo, fitConnectors, renameStyleRefs, writeProps
} from './designLayers'
import { shadowsOf, storeShadows } from '../design/effects'
import { keepAssets, keepUnchanged } from './keepUnchanged'
import { clone, draftOf, freshInOf, plain } from '../design/draft'
import { addLayer, draftedBoards, forgetIndexes, handIndexes, takeIndexes } from './designIndex'
import { OpError, type OpHandler, type OpServices, str } from './types'

/**
 * Ops on designs (.gdesign). Every op takes `artboard` (an id, or a name that is unique; the first artboard by default).
 * Layers are named by `layer`: an id, a name that is unique on the artboard, or a Group/Child path.
 *   read { format? }                           -> { artboard, artboards, layers, styles, components }: one line per layer,
 *                                                 `id  name  type  x,y wxh  "text"  flags`, indented by depth
 *   read { format: "text", allArtboards? }      -> { content }: the same as plain lines (every artboard's with allArtboards)
 *   info                                        -> { artboards, layers }: how many of each
 *   icons                                       -> { icons }: the names of the icons a diagram node can show (R9)
 *   export { format?: "svg"|"png"|"pdf"|"gif"|"mp4", width?, scale?, plan? } -> { svg, artboard, width, height, drawn, leftOut? }: the
 *                                                 artboard as an SVG file (no fonts embedded); width sizes the root
 *                                                 and keeps the view box. png: drawn as the editor draws it, sized to
 *                                                 the PNG's pixels (width or the artboard's, times scale 1 or 2).
 *                                                 plan: { artboards: [{ id, name, width, height }] }, nothing drawn
 *   add { type, props?, parent?, index? }       -> { ids }   (type polygon or star adds a path with a shape)
 *                                                 A stroke may be { type: "along", stops } (path, line, rect, ellipse only;
 *                                                 ALONG_ONLY_STROKES elsewhere). A path's brush may be bristle-curve with
 *                                                 bristle { density, length, coverage, edge } (an inline brush needs id and name); any brush but bristle or
 *                                                 soft-edge may carry load { ridges, grooves }, each 0 to 1
 *   set { layer, props, part?, allArtboards? }  -> { ids }   (`part` writes an instance's override for that inner layer)
 *   set { layerIds, props }                    -> { ids }   (opacity, blend, visible and locked on exact layer ids)
 *   delete { layer, allArtboards? }             -> { ids }
 *   move { layer, to: front|back|forward|backward|{ parent, index? }, allArtboards? } -> { ids }
 *   move { layerIds, to: front|back|forward|backward } -> { ids }: reorder layers within each sibling list
 *   group { layers, name? } -> { id }           ungroup { layer } -> { ids }
 *   boolean { layers, operation: union|subtract|intersect|exclude, name? } -> { id }: two or more rects, ellipses,
 *                                                 paths or text combined into one path where the bottom one was (in its
 *                                                 group), with its name, fill, stroke, opacity and blend; the rest go.
 *                                                 Worked bottom to top: subtract takes every shape above from the bottom
 *                                                 one. Nothing left is refused. Runs paper.js, loaded on first use
 *   toPath { layers }                           -> { ids, note? }: convert shapes to editable paths in place
 *   mask { layers, name?, mode?, invert? } -> { id }  groups siblings as group does, masked by the bottom one
 *   unmask { layer } -> { id }                  the group stops clipping
 *   component { action: create, layers, name? } -> { component, id }: sibling layers become a component (their group is
 *                                                 its root) and an instance takes their place, drawn the same.
 *                                                 Connectors joining them to layers outside are refused
 *                                               { action: detach, layer } -> { id }: an instance becomes a group of
 *                                                 copies (new ids) with its overrides applied
 *                                               { action: rename, component, name }   { action: delete, component }
 *                                                 (refused while instances use it, listing up to 20 of their ids)
 *   align { layers, edge, to?: selection|artboard, together? } -> { ids }      distribute { layers, axis: x|y } -> { ids }
 *   flip { layers, axis: x|y }                  -> { ids, note? }: mirrors the layers in place, in their parent's space,
 *                                                 inside their drawn frame: x across (left to right), y down.
 *                                                 Each one's scaleX (or scaleY) and rotation are negated and its box
 *                                                 moves to its mirrored place, so flipping twice gives it back.
 *                                                 Connectors are left to follow their ends (noted); only connectors
 *                                                 is refused. A diagram node flipped is pinned
 *   pasteStyle { layers, from?, style? }       -> { ids }: the look of `from` (a layer) or `style` (props: fill, stroke,
 *                                                 strokeWidth, dash, strokeAlign, cap, join, arrow, opacity, blend,
 *                                                 shadows, blur, radius, font, size, weight, italic, letterSpacing,
 *                                                 lineHeight, underline, strike, caps)
 *                                                 onto the layers, each taking the keys its type has
 *   textPath { layer, text?, keep? }            -> { id }: text along the outline of a rect, ellipse or path (its
 *                                                 first subpath), as a new text layer above it with its box, rotation
 *                                                 and scale: Arial 24 px, centered, "Text along a path" unless `text`
 *                                                 is given. A rect's or ellipse's outline starts at the middle of its
 *                                                 bottom and runs clockwise, so the text sits on top (Ruling 23). The
 *                                                 shape goes unless `keep` (R28)
 *   duplicate { layer, dx?, dy? }               -> { ids }
 *   artboard { action: background, background } -> { id }: a paint, or none for transparent
 *   artboard { action: add|resize|rename|delete, name?, size?, orientation? } -> { id }: size is a preset (a4, instagram,
 *                                               story, hd ...; shared/pageSizes.ts), <w>x<h> in px, or <w>x<h> with a unit
 *                                               (6x9in, 210x297mm); orientation portrait|landscape turns it (alone on
 *                                               resize it turns the artboard)
 *   reference { data?, placement?: beside|beneath, opacity?, remove? } -> { reference }: editor-only painting aid
 *   guide { action: add, axis: x|y, at } -> { index }    { action: move, index, at }    { action: remove, index }
 *                                               { action: clear }: the artboard's ruler guides (R25), numbered from 0
 *                                                 in the order added; `at` is held like a coordinate, to 0.01
 *   grid { size?, columns?, rows?, color?, none? } -> { grid }: the artboard's layout grid, merged over the one there
 *                                                 (null takes a part away); size 1 to 1,000, columns and rows
 *                                                 { count 1 to 1,000, gutter?, margin? } or "count,gutter,margin",
 *                                                 color hex (#ff00001a when left out); none: true removes it.
 *                                                 Guides and the grid are editor aids: nothing draws them but the canvas
 *   animate { layers, ...patch }                -> { ids }: edit layer timing, effects and keyframes
 *   timeline { duration?, fps?, loop?, none? } -> { animation }: edit the artboard's timeline
 *   settings { textAsOutlines: true|false } -> { textAsOutlines }: whether SVG exports draw text as outlines (on
 *                                                 for designs made from the logo preset); inserts always do
 *   settings { boardRows: [n, ...] | null } -> { boardRows }: how the editor arranges artboards (boardRows.ts)
 *   style { color?: { name, color } | "Name=#hex", text?: { name, run }, remove?: name, rename?: { from, to } } -> { colors, text }
 *   svg { svg, name?, asOne?, parent?, index?, x?, y? } -> { id, removed, kept } svg { get: layer | true } -> { svg }
 *   diagram { name?, spec | text }              -> { id, nodes, links, containers }: laid out by ELK (services.layout).
 *     spec: { name, direction?: right|down|left|up, spacing?, nodes: [{ id, label, in?, icon? }],
 *     links: [{ from, to, label? }], containers?: [{ id, label, in? }] } (or its JSON); text: one item per line,
 *     "node <id>: <label> [in <box>] [icon <name>]", "box <id>: <label> [in <box>]" or "<from> -> <to> [: <label>]".
 *     An icon is one of the built-in Lucide icons (the icons op lists them): its node draws "Diagram node with icon",
 *     the icon set by the node's override of the Icon path's d (R9). `id` is the diagram's group; nodes and
 *     containers map spec ids to layer ids, links follow the spec's order. The same name again updates that diagram
 *     by spec id.
 *   tidy { diagram?, unpin? }                   -> the same: lays a diagram out again around the nodes moved by hand
 *     (set or move pins a node); with unpin, every node is laid out again
 *   apply { ops }                               -> { results }
 * Every op runs on a copy, so a failure changes nothing; `apply` runs its ops in order on one copy and stops at the
 * first failure with "op <n>: <message>". An op (or a whole batch) that would leave the design past a limit reading
 * enforces, or with a value reading would cut, is refused in reading's words (pastLimit, and pastZipLimit for the zip's
 * own 10,000 entries and 1 GB), so a design the ops make always saves and opens again as it was. A batch also checks
 * its layer count after each op, and every limit after each copy, so it can't grow far past one before its end.
 * `summary` says what changed in a few plain words, for the undo step.
 * Pure apart from `services`: the design editor applies these live and core/ops to files on disk.
 */
export async function applyDesignOp(
  file: DesignFile, op: AgentOp, services: OpServices = {}
): Promise<{ result: unknown; file?: DesignFile; summary: string }> {
  // A painter can request a color after each stroke. Reading pixels does not need an editable copy or an ID index.
  if (op.op === 'sampleDrawing') return { result: sampleDrawing(file, op, services), summary: '' }
  // the op edits a copy-on-write draft: only what it writes to (and what holds that) is copied, so a failure changes
  // nothing and everything it leaves alone comes back as the very same object (caches keyed on them hold)
  const drafting = draftOf(file.design)
  services = outside(services)
  const draft: Draft = { design: drafting.root, assets: { ...file.assets }, taken: takenOf(file.design), changes: [], services, origin: file.design }
  // the artboards' indexes from the edit that made this design, if it was one (else they're built when first asked for)
  takeIndexes(drafting.root)
  try {
    const out = await runOp(draft, op)
    const summary = describe(draft.changes)
    // what the op answers may hold layers it read: as plain objects, since every draft is retired when this returns
    if (!draft.changes.length) return { result: drafting.finish(out), summary }
    const boards = draft.design === drafting.root ? draftedBoards(drafting.root) : []
    let design = finished(file.design, drafting, draft.design)
    const result = drafting.finish(out)
    // an op other than add that put layers it made into the design may have gone on writing to them out of the index's
    // sight (a batch checks after each of its ops)
    if (op.op !== 'add' && op.op !== 'apply' && freshInOf(drafting.root)) forgetIndexes()
    handIndexes(boards)
    // connectors draw from their ends, so their boxes follow wherever the ends went; and the fonts the op's text
    // brought in travel with the design (packed, or as outlines): part of this one step. Each looks at every layer of
    // its kind, so each runs only when the design holds one.
    const held = heldIn(design)
    const feeds = design.artboards.some(a => a.feeds)
    if (held.connectors || held.texts || feeds) {
      const again = draftOf(design)
      try {
        const doc: Draft = { ...draft, design: again.root }
        if (held.connectors) fitConnectors(doc.design)
        if (held.texts) await keepFonts(doc, file, services)
        if (feeds) feedComponents(doc.design, file.design)
        design = finished(design, again, doc.design)
      } finally {
        again.revoke()
      }
    }
    const assets = keepAssets(file.assets, draft.assets)
    // never make a design reading would refuse or repair: past any of its limits, the file couldn't be opened once saved
    // (or wouldn't come back as it was), and that includes the zip's own limits
    const thumbnail = file.thumbnail?.byteLength
    const past =
      pastLimitKept(design, file.design) ??
      pastZipLimitKept(design, { assets, thumbnail }, { before: { design: file.design, stored: { assets: file.assets, thumbnail } } })
    if (past) throw new OpError(refusal(past))
    TAKEN.set(design, draft.taken)
    return { result, file: { ...file, design, assets }, summary }
  } finally {
    drafting.revoke()
  }
}

/**
 * The services an op on a draft calls, taking plain data: what it hands them is read from the draft (a run's font, a
 * diagram's graph), and a service may send it on over IPC, which can't copy a draft (fontBytes in the editor). `fonts`
 * is the op's own font table, read in place and never sent on, so it is kept as it is (caches hold on to it).
 */
function outside(services: OpServices): OpServices {
  const { fontBytes, layout } = services
  return {
    ...services,
    ...(fontBytes ? { fontBytes: ref => fontBytes(plain(ref)) } : {}),
    ...(layout ? { layout: graph => layout(plain(graph)) } : {})
  }
}

/** What a draft finished as: an op that put a new design in place of the draft has it kept against `before`. */
function finished(before: Design, drafting: { root: Design; finish: <V>(v: V) => V }, value: Design): Design {
  const out = drafting.finish(value)
  return value === drafting.root ? out : keepUnchanged(before, out)
}

/**
 * How an op refuses a design past a limit: what it would have made of the design (a zip or size limit), reading's own
 * sentence where that reads right for an op, else why the design couldn't open.
 */
const refusal = (past: Past): string =>
  past.svg ? SVG_LAYERS_FULL : past.op ?? past.message ?? `That would leave a design that can't be opened: ${past.reason}.`

export const designOps: OpHandler = async (payload, op, ctx) => {
  if (payload.kind !== 'design') throw new OpError('not a design')
  const r = await applyDesignOp(payload.file, op, ctx.services ?? {})
  return { result: r.result, summary: r.summary, payload: r.file ? { ...payload, file: r.file } : undefined }
}

// ---------- the working copy and what changed ----------

export interface Draft extends DesignDoc {
  /** every id in the design, so new ones never repeat one (ids deleted in the same batch stay taken) */
  taken: Set<string>
  changes: Change[]
  /** the design the op started from, as it was (not a draft) */
  origin?: Design
  /**
   * In a batch: the layers whose groups set, delete and move left to fit again, by artboard. They're fitted once (refit
   * of them all) before any other op runs, before an op that reads a group's box, and at the batch's end (refitDue).
   */
  refits?: Map<Artboard, Set<string>>
}

/**
 * Fits the groups holding `ids` again (refit): at once outside a batch, else once for the whole batch. A board with
 * diagrams fits at once, since pinning a moved node reads the boxes around it.
 */
function refitSoon(d: Draft, board: Artboard, ids: Iterable<string>): void {
  if (!d.refits || board.diagrams?.length) return refit(board, new Set(ids))
  let due = d.refits.get(board)
  if (!due) d.refits.set(board, (due = new Set()))
  for (const id of ids) due.add(id)
}

/** Fits the groups a batch left to fit, now (each once, innermost first, as refit does). */
function refitDue(d: Draft): void {
  if (!d.refits?.size) return
  for (const [board, ids] of d.refits) refit(board, ids)
  d.refits.clear()
}
/** One thing an op did: a verb and the layers it did it to ("set" with what: "fill"), or a whole phrase. */
export interface Change { verb: string; names: string[]; what?: string }

type InstanceLayer = Layer & { type: 'instance' }

const OPS = [
  'read', 'info', 'icons', 'export', 'add', 'set', 'delete', 'move', 'group', 'ungroup', 'align', 'distribute', 'duplicate', 'artboard', 'style', 'kit',
  'svg', 'diagram', 'tidy', 'boolean', 'toPath', 'mask', 'unmask', 'component', 'flip', 'pasteStyle', 'textPath', 'guide', 'grid', 'reference', 'settings', 'brush', 'animate', 'timeline', 'compact', 'paint', 'apply'
]

async function runOp(d: Draft, op: AgentOp): Promise<unknown> {
  switch (op.op) {
    case 'read':
      return readOp(d, op)
    case 'info':
      return infoOp(d)
    case 'icons':
      return { icons: Object.keys(ICONS) }
    case 'sampleDrawing':
      return sampleDrawing(d, op, d.services)
    case 'export':
      return exportOp(d, op)
    case 'add':
      return addOp(d, op)
    case 'set':
      return setOp(d, op)
    case 'delete':
      return deleteOp(d, op)
    case 'move':
      return moveOp(d, op)
    case 'group':
      return groupOp(d, op)
    case 'ungroup':
      return ungroupOp(d, op)
    case 'align':
      return alignOp(d, op)
    case 'distribute':
      return distributeOp(d, op)
    case 'duplicate':
      return duplicateOp(d, op)
    case 'paste':
      return pasteOp(d, op)
    case 'artboard':
      return artboardOp(d, op)
    case 'link':
      return linkOp(d, op)
    case 'style':
      return styleOp(d, op)
    case 'kit':
      return kitOp(d, op, addOp)
    case 'svg':
      return svgOp(d, op)
    case 'diagram':
      return diagramOp(d, op)
    case 'tidy':
      return tidyOp(d, op)
    case 'boolean':
      return booleanOp(d, op)
    case 'toPath':
      return toPathOp(d, op)
    case 'mask':
      return maskOp(d, op)
    case 'unmask':
      return unmaskOp(d, op)
    case 'component':
      return componentOp(d, op)
    case 'flip':
      return flipOp(d, op)
    case 'pasteStyle':
      return pasteStyleOp(d, op)
    case 'textPath':
      return textPathOp(d, op)
    case 'guide':
      return guideOp(d, op)
    case 'grid':
      return gridOp(d, op)
    case 'reference':
      return referenceOp(d, op)
    case 'settings':
      return settingsOp(d, op)
    case 'brush':
      return brushOp(d, op)
    case 'animate': {
      const { board, layers } = selection(d, op)
      return animateOp(board, layers, op, d.changes)
    }
    case 'timeline':
      return timelineOp(boardOf(d, op), op, d.changes)
    case 'compact':
      return compactOp(d, op)
    case 'paint':
      return paintOp(d, op)
    case 'apply':
      return applyOp(d, op)
    default:
      throw new OpError(`Unknown op "${op.op}" for designs. Try: ${OPS.join(', ')}`)
  }
}

/** strokeWidth as "stroke width". */
const words = (key: string): string => key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()

/** A name as a summary shows it: at most 40 characters, on one line. */
const named = shortName

/** The changes as one plain past-tense phrase: "added 3 layers", "set fill on Logo and moved Title". */
function describe(changes: Change[]): string {
  const merged: Change[] = []
  for (const c of changes) {
    const same = merged.find(m => m.verb === c.verb && m.what === c.what && m.names.length && c.names.length)
    if (same) for (const n of c.names) same.names.push(n)
    else merged.push({ ...c, names: [...c.names] })
  }
  const phrases = merged.map(c => {
    if (!c.names.length) return c.verb
    const subject = c.names.length === 1 ? named(c.names[0]) : `${c.names.length} layers`
    return c.what ? `${c.verb} ${c.what} on ${subject}` : `${c.verb} ${subject}`
  })
  const parts = [...new Set(phrases)]
  if (!parts.length) return 'no changes'
  if (parts.length > 4) return `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more changes`
  return list(parts)
}

/**
 * The ids a design holds, kept with each design an op makes from it: the set only grows (ids an op made, or that a
 * later edit dropped, stay taken), so new ids never repeat one, without walking the design for every edit.
 */
const TAKEN = new WeakMap<Design, Set<string>>()
function takenOf(design: Design): Set<string> {
  let ids = TAKEN.get(design)
  if (!ids) TAKEN.set(design, (ids = takenIds(design)))
  return ids
}

function takenIds(design: Design): Set<string> {
  const ids = new Set<string>()
  for (const a of design.artboards) {
    ids.add(a.id)
    walk(a.layers, l => ids.add(l.id))
  }
  for (const c of design.components ?? []) {
    ids.add(c.id)
    if (c.root) walk([c.root], l => ids.add(l.id))
  }
  for (const s of [...(design.styles?.colors ?? []), ...(design.styles?.text ?? [])]) {
    if (s.id !== undefined) ids.add(s.id)
  }
  return ids
}

/**
 * The artboard an op names: by id, or by a name only one artboard has (as layers are named); the first by default. A
 * name several share fails and lists their ids, and one that matches nothing lists the artboards.
 */
const boardOf = (d: Pick<DesignFile, 'design'>, op: AgentOp): Artboard => {
  const ref = op.artboard
  if (ref === undefined || ref === null || ref === '') return artboardOf(d.design)
  const want = String(ref)
  const boards = d.design.artboards
  const byId = boards.find(a => a.id === want)
  if (byId) return byId
  const byName = boards.filter(a => a.name === want)
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) throw new OpError(`${byName.length} artboards are named "${want}": ${byName.map(a => a.id).join(', ')}`)
  throw new OpError(`No artboard "${want}". Artboards: ${upTo(boards.map(a => `${named(a.name)} (${a.id})`), 20)}.`)
}

/** The layers an op targets with `layer`: one on the op's artboard, or with allArtboards one per artboard that has it. */
function targets(d: Draft, op: AgentOp): { board: Artboard; layer: Layer }[] {
  if (op.allArtboards !== true) {
    const board = boardOf(d, op)
    return [{ board, layer: layerOn(board, op.layer) }]
  }
  const ref = op.layer
  if (typeof ref !== 'string' || !ref) throw new OpError('Name a layer by its id, name or Group/Child path')
  const out: { board: Artboard; layer: Layer }[] = []
  for (const board of d.design.artboards) if (hits(board, ref).length) out.push({ board, layer: layerOn(board, ref) })
  if (!out.length) throw new OpError(`No layer "${ref}" on any artboard`)
  return out
}

/** The layers `layers` names on the op's artboard (a list, or names separated by commas), each once, back to front. */
function selection(d: Draft, op: AgentOp): { board: Artboard; layers: Layer[] } {
  const board = boardOf(d, op)
  const v = op.layers
  const refs = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(',').map(s => s.trim()).filter(Boolean) : []
  if (!refs.length) throw new OpError(`"${op.op}" needs layers (a list of layers)`)
  const chosen = new Set(refs.map(r => layerOn(board, r)))
  const layers: Layer[] = []
  walk(board.layers, l => {
    if (chosen.has(l)) layers.push(l)
  })
  return { board, layers }
}

/** Puts a layer into `parent` (a group, or the artboard) at `index` (0 is the back; the front by default). */
function insert(board: Artboard, layer: Layer, parentRef: unknown, index: unknown): void {
  let into = board.layers
  if (parentRef !== undefined && parentRef !== null && parentRef !== '') {
    const p = layerOn(board, parentRef)
    if (p.type !== 'group') throw new OpError(`"${p.name}" isn't a group`)
    into = p.children
  }
  const at = index === undefined || index === null || index === '' ? into.length : Math.round(number('index', index, 0))
  into.splice(Math.min(at, into.length), 0, layer)
}

// ---------- the ops ----------

type DesignRead = Pick<Draft, 'design' | 'services'>

/** The editor compares the two committed designs before another queued edit can change the listener's diff. */
export function designReadText(design: Design): string {
  return (readOp({ design, services: {} }, { op: 'read', format: 'text', allArtboards: true }) as { content: string }).content
}

function readOp(d: DesignRead, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const linesOf = (b: Artboard): string[] => {
    const out: string[] = []
    walk(b.layers, (l, _p, path) => out.push('  '.repeat(path.length - 1) + layerLine(d, l)))
    return out
  }
  const styles = { colors: d.design.styles?.colors ?? [], text: d.design.styles?.text ?? [] }
  const components = (d.design.components ?? []).map(c => ({ id: c.id, name: c.name }))
  const source = (kind: 'color' | 'component', ref: string) => linkedKitItem(d.design, kind, ref) ? '(brand kit)' : '(this design)'
  const notes = d.services.kitNotes ?? (d.design.kit && d.services.kit !== undefined &&
    d.services.kit?.design.id !== d.design.kit.kitId ? [KIT_NOT_FOUND] : [])
  const artboards = d.design.artboards.map(a => ({
    id: a.id, name: a.name, width: a.width, height: a.height, ...(a.guides?.length ? { guides: a.guides } : {}), ...(a.grid ? { grid: a.grid } : {}),
    ...(a.animation ? { animation: a.animation } : {}), ...(a.reference ? { reference: a.reference } : {})
  }))
  if (str(op, 'format') !== 'text') {
    return { artboard: { id: board.id, name: board.name }, artboards, layers: linesOf(board), styles, components, ...(notes.length ? { notes } : {}) }
  }
  const out: string[] = ['Artboards:', ...d.design.artboards.map(a => `  ${a.id}  ${a.name}  ${fmt(a.width)}x${fmt(a.height)}${aidsOf(a)}`)]
  for (const b of op.allArtboards === true ? d.design.artboards : [board]) {
    const lines = linesOf(b)
    out.push(`Layers on ${b.name}:`, ...(lines.length ? lines.map(x => '  ' + x) : ['  (none)']))
  }
  if (styles.colors.length) out.push('Color styles:', ...styles.colors.map(c => `  ${c.name}  ${c.color}  ${source('color', c.name)}`))
  if (styles.text.length) {
    out.push('Text styles:', ...styles.text.map(s => `  ${s.name}  ${s.run.font.family} ${s.run.font.weight}${s.run.font.style === 'italic' ? ' italic' : ''} ${fmt(s.run.size)}  (this design)`))
  }
  if (components.length) out.push('Components:', ...components.map(c => `  ${c.id}  ${c.name}  ${source('component', c.id)}`))
  return { content: out.join('\n'), ...(notes.length ? { notes } : {}) }
}

/** How many artboards and layers the design holds (layers inside groups count, a component's own layers don't). */
function infoOp(d: Draft): unknown {
  let layers = 0
  for (const a of d.design.artboards) walk(a.layers, () => void layers++)
  return { artboards: d.design.artboards.length, layers }
}

/** The most a PNG export can be: 16,384 px per side, and 268,435,456 pixels (16,384 squared) in all. */
export const MAX_PNG_SIDE = 16384
export const MAX_PNG_PIXELS = MAX_PNG_SIDE * MAX_PNG_SIDE

const pixelSize = (width: number, height: number) => ({
  width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height))
})

function sampleDrawing(file: Pick<DesignFile, 'design' | 'assets'>, op: AgentOp, services: OpServices) {
  const board = boardOf(file, op)
  if (!services.fonts) throw new OpError('Sampling needs fonts to render this artboard.')
  const size = pixelSize(board.width, board.height)
  const downgrades: Downgrade[] = []
  const svg = designToSvg(file.design, board.id, {
    fonts: services.fonts, assets: file.assets, mode: 'raster', size, editorReference: op.references === true, downgrades
  })
  if (downgrades.length) {
    const first = downgrades[0]
    throw new OpError(`Cannot sample the complete artboard. ${first.name}: ${first.reason}`)
  }
  return { svg, ...size }
}

/**
 * A PNG's size in whole pixels: `width` (else the artboard's), keeping the artboard's shape, times `scale`. Past
 * MAX_PNG_SIDE on a side or MAX_PNG_PIXELS in all it's refused, naming the limit and the size asked for.
 */
export function pngSize(boardWidth: number, boardHeight: number, width: number | undefined, scale: number): { width: number; height: number } {
  const w = (width ?? boardWidth) * scale
  const h = (width === undefined || !boardWidth ? boardHeight : (boardHeight * width) / boardWidth) * scale
  const out = pixelSize(w, h)
  if (out.width > MAX_PNG_SIDE || out.height > MAX_PNG_SIDE || out.width * out.height > MAX_PNG_PIXELS) {
    const n = (v: number) => v.toLocaleString('en-US')
    throw new OpError(
      `A PNG can be at most ${n(MAX_PNG_SIDE)} px per side (${n(MAX_PNG_PIXELS)} pixels in all). This one would be ${n(out.width)} x ${n(out.height)} px.`
    )
  }
  return out
}

/**
 * The size an export of `board` comes out at, and the size its root is given (none when the artboard's own). For png,
 * the PNG's pixels (pngSize, refused past its limits): `width` or the artboard's, times `scale` (1 or 2). For svg,
 * `width` sizes the root, keeping its shape, rounded as the drawing writes it so a reply says exactly what the file
 * holds.
 */
function exportSize(board: Artboard, format: 'svg' | 'png', op: AgentOp): { width: number; height: number; size?: { width: number; height: number } } {
  const width = fin(board.width, 0)
  const height = fin(board.height, 0)
  if (format === 'png') {
    const scale = op.scale === undefined ? 1 : Number(oneOf('scale', String(op.scale), ['1', '2'] as const))
    const size = pngSize(width, height, op.width === undefined ? undefined : number('width', op.width, 1), scale)
    return { ...size, size }
  }
  if (op.width === undefined) return { width, height }
  const round = (v: number) => Math.round(v * 100) / 100
  const w = round(number('width', op.width, 1, MAX_SIZE))
  const size = { width: w, height: round(width ? (height * w) / width : height) }
  return { ...size, size }
}

/**
 * The artboard as a standalone SVG, drawn by designToSvg. For svg, in export mode (fonts are never embedded), its root
 * sized by `width` with the view box kept. For png, as the editor draws it (raster mode), its root sized to the PNG's
 * pixels for the app's window to draw (exportSize). Layers the drawing leaves out are listed in `leftOut`, and `drawn`
 * is what the renderer counted (DrawCounts: what cleaning allows the drawing, exportLimits). With `plan`, nothing is
 * drawn: it gives every artboard (or the one `artboard` names) with the size its export comes out at, checking each
 * PNG's against the limits first, so an export of several refuses before drawing any. `idPrefix` (letters, digits, _
 * and -) goes before every id the drawing writes, so two drawings inlined into one page don't share ids.
 */
function exportOp(d: Draft, op: AgentOp): unknown {
  const video = op.plan === true && (op.format === 'gif' || op.format === 'mp4')
  const format = op.format === undefined || video ? 'svg' : oneOf('format', op.format, ['svg', 'png', 'pdf'] as const)
  // text as outlines: what the op asks, else for SVG the design's own setting (on for designs made from the logo
  // preset). A PDF embeds its fonts whenever their license allows, so it outlines everything only when asked (R27)
  const asked = op.outlines === undefined || op.outlines === null ? undefined : bool('outlines', op.outlines)
  const outlines = format === 'pdf' ? asked === true : (asked ?? d.design.textAsOutlines === true)
  const boards = (): Artboard[] => (op.artboard === undefined || op.artboard === '' ? d.design.artboards : [boardOf(d, op)])
  if (op.plan === true) {
    const selected = boards()
    const targets = video ? selected.filter(b => b.animation) : selected
    if (video && targets.length === 0) throw new OpError(noAnimation(selected[0]))
    return {
      ...(targets.length < selected.length ? { hasStaticArtboards: true } : {}),
      artboards: targets.map(b => {
        const { width, height } = format === 'pdf' ? { width: fin(b.width, 0), height: fin(b.height, 0) } : exportSize(b, format, op)
        return { id: b.id, name: b.name, width, height }
      })
    }
  }
  const fonts = d.services.fonts
  if (!fonts) throw new OpError('Exporting needs fonts to measure text, and none were given')
  if (format === 'pdf') return pdfExport(d, boards(), fonts, outlines, typeof op.title === 'string' ? op.title.slice(0, 200) : '')
  const board = boardOf(d, op)
  const { width, height, size } = exportSize(board, format, op)
  const downgrades: Downgrade[] = []
  const drawn = { svg: 0, fragmentElements: 0, paints: 0 }
  const mode = format === 'png' ? 'raster' : 'export'
  let idPrefix: string | undefined
  if (op.idPrefix !== undefined) {
    if (typeof op.idPrefix !== 'string' || !/^[A-Za-z0-9_-]*$/.test(op.idPrefix)) throw new OpError('idPrefix may hold only letters, digits, _ and -')
    idPrefix = op.idPrefix
  }
  const svg = designToSvg(d.design, board.id, { fonts, assets: d.assets, mode, downgrades, size, counts: drawn, idPrefix, outlines })
  const result: Record<string, unknown> = { svg, artboard: { id: board.id, name: board.name }, width, height, drawn }
  if (downgrades.length) result.leftOut = downgrades
  return result
}

/** What the `export` op gives for a PDF: the page to print, and the pictures to draw into it first. */
export interface PdfExport {
  /** the page (designPdfHtml), each picture's `<image>` pointing at its token until the app draws it */
  html: string
  /** each picture to draw: the SVG of its layer alone over its raster box, at its pixel size, and the token it replaces */
  pictures: { token: string; layer: string; svg: string; width: number; height: number }[]
  /** what the reply says about the PDF (pdfPlan's notes, and any layer too big to be a picture) */
  notes: string[]
  leftOut?: (Downgrade & { artboard: string })[]
}

/**
 * The artboards as the page a PDF is printed from, one page each (designPdfHtml), with text as outlines when `outlines`.
 * Every face the text uses comes from the design's packed fonts, else the installed ones (services.fontBytes), a
 * collection's face as a font of its own; pdfPlan picks which embed. Each planned picture is drawn alone (raster mode,
 * `only`) over its raster box at 300 dpi, unless that's past the PNG limits: then it stays as it is, with a note. The
 * page points each picture at a token for the app to swap for the PNG it draws.
 */
async function pdfExport(d: Draft, boards: Artboard[], fonts: FontSource, outlines: boolean, title: string): Promise<PdfExport> {
  const ids = boards.map(b => b.id)
  const bytes = new Map<string, Uint8Array | null>()
  // the bytes of every face the artboards' text (and their components') draws in, fetched once each, and of the font
  // connector labels draw in (the fallback). Fetched even with every text outlined, so the reply still names the fonts
  // that couldn't have been embedded.
  const refs: { ref: FontRef; label: boolean }[] = []
  const seen = new Set<Layer>()
  const visit = (ls: Layer[]): void => {
    for (const l of ls) {
      if (!l || typeof l !== 'object' || seen.has(l)) continue
      seen.add(l)
      if (l.type === 'text') for (const r of Array.isArray(l.runs) ? l.runs : []) if (r?.font) refs.push({ ref: r.font, label: false })
      if (l.type === 'connector' && cleanText(String(l.label ?? '')).trim()) refs.push({ ref: labelFont(fonts), label: true })
      if (l.type === 'group' && Array.isArray(l.children)) visit(l.children)
      if (l.type === 'instance') {
        const c = d.design.components.find(k => k?.id === l.component)
        if (c?.root) visit([c.root])
      }
    }
  }
  for (const b of boards) visit(b.layers)
  for (const { ref, label } of refs) {
    const key = pdfFaceKey(ref)
    if (bytes.has(key)) continue
    bytes.set(key, null)
    // a label is drawn in the fallback font itself, which fontsFor never lists as a run's font
    const got = label ? fonts.fallback : fonts.get(ref)
    if (got.missing) continue
    const own = typeof ref.asset === 'string' ? d.assets[ref.asset] : undefined
    const file = own ?? (await d.services.fontBytes?.(ref).catch(() => null)) ?? null
    bytes.set(key, file && (await embeddableFace(file, got.font?.postscriptName)))
  }
  let plan = pdfPlan(d.design, ids, fonts, ref => bytes.get(pdfFaceKey(ref)) ?? null)
  // all text as outlines, asked for: no faces, so every run is drawn as outlines, and the reply says so (R27)
  if (outlines) plan = { ...plan, faces: [], notes: [...plan.notes, SHAPES_NOTE] }
  const notes = [...plan.notes]
  const images = new Map<string, RasterPicture>()
  const pixels = (box: Box) => ({
    width: Math.max(1, Math.round(box.w * PDF_PICTURE_SCALE)),
    height: Math.max(1, Math.round(box.h * PDF_PICTURE_SCALE))
  })
  const fits = (box: Box, width: number, height: number): boolean =>
    box.w > 0 && box.h > 0 && width <= MAX_PNG_SIDE && height <= MAX_PNG_SIDE && width * height <= MAX_PNG_PIXELS
  const pictures: PdfExport['pictures'] = []
  for (const id of plan.raster) {
    const board = boards.find(b => findLayers(d.design, b.id, id).some(l => l.id === id))
    const layer = board && findLayers(d.design, board.id, id).find(l => l.id === id)
    if (!board || !layer) continue
    let box = rasterBox(d.design, board, layer, fonts)
    let size = pixels(box)
    let at: Matrix | undefined
    const soft = plan.softRaster.has(id)
    const svg = soft || fits(box, size.width, size.height)
      ? designToSvg(d.design, board.id, {
          fonts, assets: d.assets, mode: 'raster', only: id, viewBox: box, size,
          fitRaster: soft ? (ink, serialized) => {
            box = ink
            size = pixels(box)
            at = serialized
            return fits(box, size.width, size.height) ? size : null
          } : undefined
        })
      : ''
    if (!svg) {
      notes.push(`${shortName(layer.name) || layer.id} is too big for a 300 dpi picture, so it stays vector in the PDF.`)
      continue
    }
    // a token no drawing can write: only this <image> holds it, and the app swaps it for the picture's PNG
    const token = `gdpdf-picture-${newId()}-${pictures.length + 1}`
    images.set(id, { href: token, box, at })
    pictures.push({ token, layer: id, svg, ...size })
  }
  const leftOut: (Downgrade & { artboard: string })[] = []
  const html = designPdfHtml(d.design, ids, { fonts, assets: d.assets, images, downgrades: leftOut, plan, title: title || 'Design' })
  return { html, pictures, notes, ...(leftOut.length ? { leftOut } : {}) }
}

/**
 * `id  name  type  x,y wxh`, then where they apply the text in quotes, the component, the timing in seconds and flags
 * (along a path, missing font, overflow, hidden, locked).
 */
function layerLine(d: DesignRead, l: Layer): string {
  const one = (s: string) => cleanText(String(s ?? '')).replace(/\s*[\r\n]+\s*/g, ' ')
  let line = `${l.id}  ${one(l.name)}  ${l.type}  ${fmt(fin(l.x, 0))},${fmt(fin(l.y, 0))} ${fmt(fin(l.width, 0))}x${fmt(fin(l.height, 0))}`
  const flags: string[] = []
  if (l.type === 'text') {
    const all = one(l.runs.map(r => r.text).join(''))
    line += `  "${all.length > 60 ? all.slice(0, 57) + '...' : all}"`
    if (l.onPath) flags.push('along a path')
    const fonts = d.services.fonts
    if (fonts) {
      const report = textFlags(l, fonts, d.services.installed ? { installed: d.services.installed } : undefined)
      if (report.missingFont) flags.push('missing font')
      if (report.overflow) flags.push('overflow')
    } else if (l.missingFont) flags.push('missing font')
  }
  if (l.type === 'instance') line += `  of ${one((d.design.components ?? []).find(c => c.id === l.component)?.name ?? l.component)}`
  if (l.type === 'group' && l.clip) {
    const mode = l.maskMode === 'luminance' ? 'brightness' : l.maskMode === 'alpha' ? 'transparency' : null
    flags.push(mode ? `${l.maskInvert ? 'inverted ' : ''}${mode} mask` : 'clips to its first layer')
  }
  if (fin(l.scaleX, 1) < 0) flags.push('flipped horizontally')
  if (fin(l.scaleY, 1) < 0) flags.push('flipped vertically')
  if (l.timing && (l.timing.start !== undefined || l.timing.end !== undefined)) {
    line += `  ${fmt(fin(l.timing.start, 0))}s to ${l.timing.end === undefined ? 'end' : `${fmt(fin(l.timing.end, 0))}s`}`
  }
  if (l.timing) {
    const { in: entrance, out, inLength, outLength, tracks, text } = l.timing
    if (entrance) flags.push(`in ${one(entrance)} ${inLength ?? 0.5}s`)
    if (out) flags.push(`out ${one(out)}${outLength === undefined ? '' : ` ${outLength}s`}`)
    const keys = tracks?.reduce((count, track) => count + track.keys.length, 0) ?? 0
    if (keys) flags.push(counted(keys, 'keyframe'))
    if (text) flags.push(`text ${text.effect}${text.effect === 'word-swap' ? '' : ` by ${text.by}`}`)
  }
  const along = l.type !== 'text' && 'stroke' in l ? l.stroke : null
  if (along && along.type === 'along') {
    const first = along.stops[0]?.color
    const last = along.stops[along.stops.length - 1]?.color
    flags.push(`stroke ${first} to ${last} along it${along.stops.length > 2 ? `, ${along.stops.length} colors` : ''}`)
  }
  if (!l.visible) flags.push('hidden')
  if (l.locked) flags.push('locked')
  return flags.length ? `${line}  ${flags.join(', ')}` : line
}

// polygon and star are shorthand for a path with a shape (R22); they're never a layer's type
const TYPES = ['rect', 'ellipse', 'line', 'path', 'polygon', 'star', 'text', 'image', 'group', 'instance', 'connector'] as const
const TYPE_NAMES: Record<string, string> = {
  rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', path: 'Path', polygon: 'Polygon', star: 'Star', text: 'Text', image: 'Image',
  group: 'Group', connector: 'Connector'
}

function addOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const type = op.type
  if (type === 'svg') throw new OpError('Add SVG with the svg op, which cleans it first')
  if (typeof type !== 'string' || !(TYPES as readonly string[]).includes(type)) throw new OpError(`type must be one of ${list([...TYPES]).replace(/ and /, ' or ')}`)
  const shaped = type === 'polygon' || type === 'star'
  const props = propsOf(op, shaped ? 'path' : type)
  if (shaped && props.d !== undefined) throw new OpError(`A ${type} is made from shape, not d`)
  const base = {
    id: newId(d.taken), name: '', visible: true, locked: false, opacity: 1, blend: 'normal' as BlendMode, x: 0, y: 0, width: 100,
    height: 100, rotation: 0, scaleX: 1, scaleY: 1
  }
  const grey: Paint = { type: 'color', color: '#d9d9d9' }
  const black: Paint = { type: 'color', color: '#000000' }
  let layer: Layer
  let sampledPressure: number[] | null = null
  let name = TYPE_NAMES[type]
  switch (type as (typeof TYPES)[number]) {
    case 'rect':
    case 'ellipse':
      layer = { ...base, type: type as 'rect' | 'ellipse', fill: grey }
      break
    case 'line':
      layer = { ...base, type: 'line', height: 0, fill: null, stroke: black, strokeWidth: 1 }
      break
    case 'path': {
      if ('points' in props) {
        if ('d' in props) throw new OpError('Give either d or points.')
        const { d: stroke, x, y, pressure } = pathFromStroke(props.points, props.smoothing, !!props.brush && props.pressure === undefined)
        sampledPressure = pressure
        delete props.points
        props.d = stroke
        props.x ??= x
        props.y ??= y
      } else if ('smoothing' in props) throw new OpError('Smoothing needs stroke points.')
      delete props.smoothing
      if (typeof props.d !== 'string' || !props.d.trim()) throw new OpError('A path needs d (SVG path data in its box)')
      const pb = pathBox(props.d)
      layer = { ...base, type: 'path', d: props.d.trim(), width: pb.w, height: pb.h, fill: black }
      break
    }
    case 'polygon':
    case 'star': {
      const shape = defaultShape(type as 'polygon' | 'star')
      layer = { ...base, type: 'path', d: shapePath(shape, base.width, base.height), shape, fill: grey }
      break
    }
    case 'text':
      if (props.text === undefined && props.runs === undefined) throw new OpError('A text layer needs text')
      // box text when a width is given, point text (sized to its lines) otherwise
      layer = {
        ...base, type: 'text', mode: props.width !== undefined ? 'box' : 'point', align: 'left', valign: 'top',
        runs: [{ text: '', font: DEFAULT_FONT, size: 24 }]
      }
      break
    case 'image':
      if (props.data === undefined && props.asset === undefined) throw new OpError('An image needs data (a data URL or base64) or asset')
      layer = { ...base, type: 'image', asset: '', fit: 'fill' }
      break
    case 'group':
      layer = { ...base, type: 'group', width: 0, height: 0, children: [] }
      break
    case 'instance': {
      if (props.component === undefined) throw new OpError('An instance needs component (its id or name)')
      const c = componentOf(d, props.component)
      const r = c.root ? boxOf(c.root) : { x: 0, y: 0, w: 100, h: 100 }
      layer = { ...base, type: 'instance', component: c.id, overrides: {}, width: r.w, height: r.h }
      name = c.name
      break
    }
    case 'connector': {
      if (props.from === undefined || props.to === undefined) throw new OpError('A connector needs from and to (the layers it joins)')
      const from = endOf(board, 'from', props.from)
      const to = endOf(board, 'to', props.to)
      const [a, b] = [from, to].map(e => centerOf(boxOf(layerOn(board, e.layer))))
      layer = {
        ...base, type: 'connector', from, to, route: 'straight', arrow: 'end', fill: null, stroke: black, strokeWidth: 2,
        // its box is only where it runs (drawing follows its ends), so it's held to a size reading keeps
        x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), width: Math.min(MAX_SIZE, Math.abs(a[0] - b[0])), height: Math.min(MAX_SIZE, Math.abs(a[1] - b[1]))
      }
      break
    }
  }
  layer!.name = nextName(board, name)
  // a polygon or star's data is made at the size it ends up, whether or not the props name a shape
  writeProps(d, board, layer!, shaped && props.shape === undefined ? { ...props, shape: {} } : props)
  if (sampledPressure && layer!.type === 'path' && !layer.pressure && d.design.brushes?.find(b => b.id === layer.brush && !b.unknownKind)?.pressure) {
    layer.pressure = sampledPressure
  }
  // into its group, which grows to hold it (without measuring what was already there), found by the board's index
  const parentRef = op.parent
  const parent = parentRef !== undefined && parentRef !== null && parentRef !== '' ? layerOn(board, parentRef) : null
  if (parent && parent.type !== 'group') throw new OpError(`"${parent.name}" isn't a group`)
  const index = op.index
  const at = index === undefined || index === null || index === '' ? Infinity : Math.round(number('index', index, 0))
  addLayer(board, layer!, parent, at, refit)
  d.changes.push({ verb: 'added', names: [layer!.name] })
  return { ids: [layer!.id] }
}

/**
 * Paints strokes on a paint layer (`layer`), or makes one (`props`: name, x, y, width, height, ground) and paints on it.
 * Stroke points and widths are in the artboard's units; the open editor paints them with its GPU paint model and the
 * layer's picture becomes the result. The layer keeps its strokes in passes (`pass` names one; it's made when new), so
 * `pass` with `visible` shows or hides one, `pass` with `delete` takes one away, and `repaint` paints the picture again
 * from the shown strokes. Each op is one undo step.
 */
async function paintOp(d: Draft, op: AgentOp): Promise<unknown> {
  const fail = (m: string): Error => new OpError(m)
  const strokes = checkStrokes(op.strokes, fail)
  for (const s of strokes) delete s.seed // seeds are the layer's to give
  const paint = d.services.paint
  if (!paint) throw new OpError(PAINT_NEEDS_EDITOR)
  const board = boardOf(d, op)
  const named = op.layer !== undefined && op.layer !== null && op.layer !== ''
  const passName = op.pass === undefined || op.pass === null || op.pass === '' ? null : textOf('pass', op.pass)
  const toggling = op.visible !== undefined
  const deleting = op.delete === true
  const repainting = op.repaint === true
  if ((toggling || deleting) && !passName) throw new OpError('Name the pass to show, hide or delete with pass.')
  if ((toggling || deleting || repainting) && strokes.length) throw new OpError('Show, hide, delete or repaint without strokes; paint strokes in their own op.')
  if (toggling && typeof op.visible !== 'boolean') throw new OpError('visible is true or false')
  let layer: Layer & { type: 'paint' }
  let px: { width: number; height: number }
  if (named) {
    if (op.props !== undefined) throw new OpError('Give layer to paint on a paint layer, or props to make one, not both.')
    const l = layerOn(board, op.layer)
    if (l.type !== 'paint') throw new OpError(`"${l.name}" isn't a paint layer. Make one with the paint op and props.`)
    if (l.locked) throw new OpError(`"${l.name}" is locked.`)
    const info = d.assets[l.asset] && imageInfo(d.assets[l.asset])
    if (!info || !info.width || !info.height) throw new OpError(`"${l.name}" has no picture to paint on.`)
    layer = l as Layer & { type: 'paint' }
    px = { width: info.width, height: info.height }
  } else {
    if (toggling || deleting || repainting) throw new OpError('Name the paint layer with layer.')
    const raw = op.props ?? {}
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new OpError('props must be an object')
    const props = raw as Record<string, unknown>
    for (const k of Object.keys(props)) {
      if (!['name', 'x', 'y', 'width', 'height', 'ground'].includes(k)) throw new OpError(`A new paint layer takes name, x, y, width, height and ground, not ${k}.`)
    }
    const width = props.width === undefined ? board.width : number('width', props.width, 8, 4096)
    const height = props.height === undefined ? board.height : number('height', props.height, 8, 4096)
    layer = {
      id: newId(d.taken), name: '', visible: true, locked: false, opacity: 1, blend: 'normal', rotation: 0, scaleX: 1, scaleY: 1,
      x: props.x === undefined ? 0 : number('x', props.x), y: props.y === undefined ? 0 : number('y', props.y), width, height,
      type: 'paint', asset: '', fit: 'fill', ground: checkGround(props.ground, fail), passes: []
    }
    layer.name = props.name === undefined ? nextName(board, 'Painting') : textOf('name', props.name)
    px = { width: Math.round(width), height: Math.round(height) }
  }
  if (px.width * px.height > MAX_PAINT_PIXELS) throw new OpError(`A paint layer can be at most ${MAX_PAINT_PIXELS.toLocaleString('en-US')} pixels.`)
  if (layer.rotation || layer.scaleX !== 1 || layer.scaleY !== 1) throw new OpError(`"${layer.name}" is rotated or flipped; put it back to paint on it.`)
  const ground = layer.ground ?? checkGround(undefined, fail)
  const passes = layer.passes ?? (layer.passes = [])
  const shown = (): PaintStroke[] => passes.flatMap(p => (p.visible === false ? [] : p.strokes))
  const history = shown()
  let what: string
  let fresh = false
  let fresh_strokes: PaintStroke[] = []
  if (toggling || deleting) {
    const i = passes.findIndex(p => p.name === passName)
    if (i < 0) throw new OpError(`"${layer.name}" has no pass "${passName}". Passes: ${passes.map(p => named_(p.name)).join(', ') || 'none'}.`)
    if (deleting) passes.splice(i, 1)
    else if (op.visible) delete passes[i].visible
    else passes[i].visible = false
    what = `${deleting ? 'deleted' : op.visible ? 'showed' : 'hid'} pass ${passName}`
    fresh = true
  } else if (repainting) {
    what = 'painted again'
    fresh = true
  } else {
    // the artboard's units to the canvas's pixels: strokes are kept in the canvas's own pixels, so moving the layer keeps them
    const sx = px.width / layer.width
    const sy = px.height / layer.height
    const k = Math.sqrt(sx * sy)
    const count = passes.reduce((n, p) => n + p.strokes.length, 0)
    if (count + strokes.length > MAX_PAINT_TOTAL) throw new OpError(`A paint layer keeps at most ${MAX_PAINT_TOTAL.toLocaleString('en-US')} strokes.`)
    fresh_strokes = strokes.map((s, i) => ({
      ...s, width: round2(s.width * k), seed: paintSeed(`${layer.id}:${count + i}`),
      points: s.points.map(p => [round2((p[0] - layer.x) * sx), round2((p[1] - layer.y) * sy), ...p.slice(2)])
    }))
    let pass = passName ? passes.find(p => p.name === passName) : passes[passes.length - 1]
    if (pass && pass.visible === false) throw new OpError(`Pass "${pass.name}" is hidden; show it before painting in it.`)
    if (!pass && fresh_strokes.length) passes.push((pass = { id: newId(d.taken), name: passName ?? 'Strokes', strokes: [] }))
    if (pass) for (const s of fresh_strokes) pass.strokes.push(s)
    what = `${strokes.length} stroke${strokes.length === 1 ? '' : 's'}`
  }
  const bytes = await paint({
    layer: layer.id, asset: named && !fresh ? layer.asset : null, bytes: named && !fresh ? d.assets[layer.asset] : null,
    width: px.width, height: px.height, ground, fresh, history: fresh ? undefined : history, strokes: fresh ? shown() : fresh_strokes
  })
  const { asset } = imageAsset(d, bytes)
  const old = layer.asset
  layer.asset = asset
  // a picture per op adds up: the one painted over goes once nothing else shows it (undo holds the file that had it)
  if (named && old !== asset && !assetRefs(d.design).has(old)) delete d.assets[old]
  if (named) {
    d.changes.push(fresh ? { verb: what, names: [layer.name] } : { verb: 'painted', what, names: [layer.name] })
  } else {
    const parentRef = op.parent
    const parent = parentRef !== undefined && parentRef !== null && parentRef !== '' ? layerOn(board, parentRef) : null
    if (parent && parent.type !== 'group') throw new OpError(`"${parent.name}" isn't a group`)
    const index = op.index
    const at = index === undefined || index === null || index === '' ? Infinity : Math.round(number('index', index, 0))
    addLayer(board, layer, parent, at, refit)
    d.changes.push({ verb: 'added', names: [layer.name] })
  }
  return { ids: [layer.id], strokes: strokes.length, pixels: [px.width, px.height], passes: passes.map(p => ({ name: p.name, strokes: p.strokes.length, ...(p.visible === false ? { hidden: true } : {}) })) }
}
const round2 = (v: number): number => Math.round(v * 100) / 100
const named_ = (n: string): string => `"${n}"`

function targetsById(d: Draft, op: AgentOp): { board: Artboard; layers: Layer[] } {
  if (op.layer !== undefined || op.part !== undefined || op.allArtboards === true) {
    throw new OpError(op.op + " with layerIds can't also use layer, part or allArtboards")
  }
  const ids = op.layerIds
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id)) {
    throw new OpError(op.op + ' with layerIds needs a nonempty list of layer ids')
  }
  if (ids.length > MAX_LAYERS) throw new OpError(`${op.op} takes at most ${MAX_LAYERS.toLocaleString('en-US')} layer ids`)
  const board = boardOf(d, op)
  const index = layerIndex(board.layers)
  const layers = [...new Set(ids)].map(id => {
    const layer = index.get(id)
    if (!layer) throw new OpError(`No layer with id "${id}" on ${board.name}.`)
    return layer
  })
  return { board, layers }
}

function setOp(d: Draft, op: AgentOp): unknown {
  const bulk = op.layerIds !== undefined
  const byId = bulk ? targetsById(d, op) : null
  const found = byId ? byId.layers.map(layer => ({ board: byId.board, layer })) : targets(d, op)
  let what: string[] = []
  const notes: string[] = []
  for (const { board, layer } of found) {
    // a group's own x and y move what it holds from its box, which must be fitted first
    if (layer.type === 'group') refitDue(d)
    if (op.part !== undefined) what = setPart(d, layer, op)
    else {
      const props = propsOf(op, layer.type)
      const keys = Object.keys(props)
      if (!keys.length) throw new OpError('"set" needs props (what to change)')
      if (bulk && keys.some(key => key !== 'opacity' && key !== 'blend' && key !== 'visible' && key !== 'locked')) {
        throw new OpError('set with layerIds takes opacity, blend, visible or locked')
      }
      what = writeProps(d, board, layer, props, notes)
      if (!bulk) refitSoon(d, board, [layer.id])
      // a diagram node placed by hand stays there, and its links re-route to it
      if (GEOMETRY.some(k => k in props)) pinMoved(board, layer)
    }
  }
  const names = found.map(f => f.layer.name)
  // the text's path alone reads as what it is, not as a property name (R28)
  if (what.length === 1 && what[0] === 'onPath') d.changes.push({ verb: "changed the text's path on", names })
  else d.changes.push({ verb: 'set', names, what: what.length > 3 ? `${what.length} properties` : list(what.map(words)) })
  const ids = found.map(f => f.layer.id)
  if (bulk) refitSoon(d, found[0].board, ids)
  return notes.length ? { ids, note: [...new Set(notes)].join(' ') } : { ids }
}

/** The props that move or resize a layer: set with any of them pins a diagram node (pinMoved). */
const GEOMETRY = ['x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY']

/** Writes an instance's override for one of its component's layers. */
function setPart(d: Draft, layer: Layer, op: AgentOp): string[] {
  if (layer.type !== 'instance') throw new OpError(`"${layer.name}" isn't an instance, so it has no parts`)
  const inner = partOf(componentOf(d, layer.component), op.part)
  const raw = op.props
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) throw new OpError('"set" needs props (what to change)')
  const props = raw as Record<string, unknown>
  const o: Override = overrideOf(d, props, layer.overrides?.[inner.id], inner)
  ;(layer as InstanceLayer).overrides = { ...(layer.overrides ?? {}), [inner.id]: o }
  return [...new Set(Object.keys(props).map(k => (k === 'data' || k === 'asset' ? 'image' : k)))]
}

/** A layer inside a component, by id, name or path, for an override. */
function partOf(comp: Component, ref: unknown): Layer {
  if (typeof ref !== 'string' || !ref) throw new OpError('part must name a layer inside the component')
  const found = comp.root ? hits({ id: '', name: comp.name, width: 0, height: 0, background: null, layers: [comp.root] }, ref) : []
  if (found.length === 1) return found[0]
  if (found.length > 1) throw new OpError(`${found.length} layers are named "${ref}" in ${comp.name}: ${found.map(l => l.id).join(', ')}`)
  throw new OpError(`No layer "${ref}" in ${comp.name}`)
}

function deleteOp(d: Draft, op: AgentOp): unknown {
  const found = targets(d, op)
  const ids: string[] = []
  for (const { board, layer } of found) {
    const at = locate(board, layer.id)
    // a group left empty keeps the box it had, so it's fitted to what it held first
    if (at.list.length === 1) refitDue(d)
    at.list.splice(at.index, 1)
    const gone = new Set<string>()
    walk([layer], l => gone.add(l.id))
    dropDangling(board, gone)
    ids.push(...gone)
    if (at.parent) refitSoon(d, board, [at.parent.id])
  }
  d.changes.push({ verb: 'deleted', names: found.map(f => f.layer.name) })
  return { ids }
}

/**
 * Compact (gdocs design compact): removes the layers a scan found nothing shows of, as one step, and the plain groups
 * that leaves empty. `fingerprint` is boardFingerprint of the artboard the scan looked at: any other refuses, so layers
 * that became visible since are never removed. An id that's gone or no longer one Compact may remove is skipped.
 */
function compactOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  if (typeof op.fingerprint !== 'string' || !op.fingerprint) throw new OpError('compact needs the fingerprint of the artboard it scanned')
  if (!Array.isArray(op.ids) || op.ids.some(id => typeof id !== 'string')) throw new OpError('compact needs ids: the layers to remove')
  // what the artboard was when the op started: read plainly, without making drafts of every layer
  const base = (!d.refits && d.origin?.artboards.find(a => a.id === board.id)) || plain(board)
  if (boardFingerprint(base) !== op.fingerprint) throw new OpError(COMPACT_STALE)
  const design = { ...(d.origin ?? plain(d.design)), artboards: [base] } as Design
  const candidates = new Set(compactEntries(design, base.id).filter(e => e.candidate).map(e => e.id))
  const want = new Set<string>()
  const skipped: string[] = []
  for (const id of op.ids as string[]) {
    if (candidates.has(id)) want.add(id)
    else if (!want.has(id)) skipped.push(id)
  }
  if (!want.size) return { removed: [], groups: [], skipped }
  const guarded = compactProtected(base)
  const removed: string[] = []
  const groups: string[] = []
  // what goes from each list (by the group holding it; '' is the artboard), planned on the plain artboard: a group that
  // would be left empty and is plain goes whole, else the layers inside it go
  const cuts = new Map<string, number[]>()
  const plan = (ls: Layer[], owner: string): boolean => {
    const out: number[] = []
    ls.forEach((l, i) => {
      if (want.has(l.id)) {
        removed.push(l.id)
        out.push(i)
      } else if (l.type === 'group' && l.children.length) {
        // a group left empty goes whole when it's plain: everything inside it went (or went whole) already
        const emptied = plan(l.children, l.id)
        if (emptied && !l.timing && !l.clip && l.maskMode === undefined && !guarded.has(l.id)) {
          cuts.delete(l.id)
          groups.push(l.id)
          out.push(i)
        }
      }
    })
    if (out.length) cuts.set(owner, out)
    return out.length === ls.length
  }
  plan(base.layers, '')
  refitDue(d)
  const fit: string[] = []
  for (const [owner, at] of cuts) {
    const at0 = owner ? locate(board, owner) : null
    const list = at0 ? (at0.list[at0.index] as GroupLayer).children : board.layers
    // runs of neighbours go in one splice, from the end so earlier places hold
    for (let k = at.length - 1; k >= 0; ) {
      let start = k
      while (start > 0 && at[start - 1] === at[start] - 1) start--
      list.splice(at[start], k - start + 1)
      k = start - 1
    }
    if (owner) fit.push(owner)
  }
  if (fit.length) refitSoon(d, board, fit)
  d.changes.push({ verb: COMPACT_SUMMARY(removed.length), names: [] })
  return { removed, groups, skipped }
}

/**
 * After the layers in `gone` left the board: connectors left joining nothing go too (and join `gone`), and a diagram
 * whose group went is forgotten, so the same name drawn again starts afresh.
 */
function dropDangling(board: Artboard, gone: Set<string>): void {
  const drop = (ls: Layer[]) => {
    for (let i = ls.length - 1; i >= 0; i--) {
      const l = ls[i]
      if (l.type === 'connector' && (gone.has(l.from?.layer) || gone.has(l.to?.layer))) {
        gone.add(l.id)
        ls.splice(i, 1)
      } else if (l.type === 'group') drop(l.children)
    }
  }
  drop(board.layers)
  if (board.diagrams?.some(x => typeof x.layer === 'string' && gone.has(x.layer))) {
    board.diagrams = board.diagrams.filter(x => !(typeof x.layer === 'string' && gone.has(x.layer)))
  }
}

function moveOp(d: Draft, op: AgentOp): unknown {
  const to = op.to
  if (op.layerIds !== undefined) {
    if (!isArrangeDirection(to)) throw new OpError('move with layerIds takes front, back, forward or backward')
    const { board, layers } = targetsById(d, op)
    const moved: Layer[] = []
    arrangeRows(board.layers, new Set(layers.map(layer => layer.id)), to, (siblings, ordered, rows) => {
      for (let i = 0; i < ordered.length; i++) siblings[i] = ordered[i]
      for (const row of rows) moved.push(row)
    }, d.services.preserveMaskOrder)
    // Only stacking changed, so diagram nodes, geometry and routes stay as they were.
    if (moved.length) d.changes.push({ verb: 'moved', names: moved.map(layer => layer.name) })
    return { ids: moved.map(layer => layer.id) }
  }
  const found = targets(d, op)
  for (const { board, layer } of found) {
    const at = locate(board, layer.id)
    if (isArrangeDirection(to)) {
      at.list.splice(at.index, 1)
      const i = to === 'front' ? at.list.length : to === 'back' ? 0 : to === 'forward' ? Math.min(at.index + 1, at.list.length) : Math.max(at.index - 1, 0)
      at.list.splice(i, 0, layer)
      pinMoved(board, layer)
      continue
    }
    if (!to || typeof to !== 'object' || Array.isArray(to)) throw new OpError('to must be front, back, forward, backward or { parent, index }')
    const dest = to as Record<string, unknown>
    const into = dest.parent !== undefined && dest.parent !== null && dest.parent !== ''
    if (into) {
      const p = layerOn(board, dest.parent)
      if (p.type !== 'group') throw new OpError(`"${p.name}" isn't a group`)
      if (contains(layer, p.id)) throw new OpError("A group can't go inside itself")
    }
    // a group it goes into grows from its fitted box, and a group left empty keeps the box it had
    if (into || layer.type === 'group' || at.list.length === 1) refitDue(d)
    at.list.splice(at.index, 1)
    insert(board, layer, dest.parent, dest.index)
    refitSoon(d, board, [layer.id, ...(at.parent ? [at.parent.id] : [])])
    pinMoved(board, layer)
  }
  d.changes.push({ verb: 'moved', names: found.map(f => f.layer.name) })
  return { ids: found.map(f => f.layer.id) }
}

function groupOp(d: Draft, op: AgentOp): unknown {
  const { board, layers } = selection(d, op)
  const group = groupLayers(d, board, layers, op.name, 'Group')
  d.changes.push({ verb: 'grouped', names: layers.map(l => l.name) })
  return { id: group.id }
}

/** Puts sibling layers into a new group (named `name`, else the next free "<base> <n>"), where the frontmost was. */
function groupLayers(d: Draft, board: Artboard, layers: Layer[], name: unknown, base: string): GroupLayer {
  const places = layers.map(l => locate(board, l.id))
  if (places.some(p => p.list !== places[0].list)) {
    throw new OpError('Layers to group must sit in the same group (or all at the top). Move them together first.')
  }
  const siblings = places[0].list
  // the group takes the place of the frontmost layer it holds
  const at = Math.max(...places.map(p => p.index)) - (layers.length - 1)
  for (const p of [...places].sort((a, b) => b.index - a.index)) siblings.splice(p.index, 1)
  const b = boundsOfLayers(layers)
  const group: GroupLayer = {
    id: newId(d.taken), name: name === undefined ? nextName(board, base) : nameOf('name', name), type: 'group', visible: true,
    locked: false, opacity: 1, blend: 'normal', x: b.x, y: b.y, width: b.w, height: b.h, rotation: 0, scaleX: 1, scaleY: 1, children: layers
  }
  siblings.splice(at, 0, group)
  if (places[0].parent) refit(board, new Set([places[0].parent.id]))
  return group
}

function ungroupOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const g = layerOn(board, op.layer)
  if (g.type !== 'group') throw new OpError(`"${g.name}" isn't a group`)
  // the group goes, so a connector joining it would join nothing
  const attached: string[] = []
  walk(board.layers, l => {
    if (l.type === 'connector' && (l.from?.layer === g.id || l.to?.layer === g.id)) attached.push(l.id)
  })
  if (attached.length) throw new OpError(`Connectors are attached to ${g.name}: ${attached.join(', ')}. Detach or delete them first.`)
  const at = locate(board, g.id)
  const kids = g.children
  for (const k of kids) carryGroup(g, k)
  const dropped: string[] = []
  if (g.clip && kids.length > 1) dropped.push('clipping')
  const shadows = shadowsOf(g).length
  if (shadows) dropped.push(shadows > 1 ? 'shadows' : 'shadow')
  if (fin(g.blur, 0)) dropped.push('blur')
  if (g.blend && g.blend !== 'normal') dropped.push('blend mode')
  if (g.timing) dropped.push('timing')
  at.list.splice(at.index, 1, ...kids)
  if (at.parent) refit(board, new Set([at.parent.id]))
  d.changes.push({ verb: 'ungrouped', names: [g.name] })
  const ids = kids.map(k => k.id)
  return dropped.length ? { ids, note: `Dropped the group's ${list(dropped)}, which applied to the group as a whole.` } : { ids }
}

/** Bake a shape's outline into editable path data without replacing the layer. */
function toPathOp(d: Draft, op: AgentOp): { ids: string[]; note?: string } {
  const { board, layers } = selection(d, op)
  // A line clips to its box, while an open two-point path clips to an empty outline.
  const lineMasks = new Set<Layer>()
  walk(board.layers, layer => {
    if (layer.type === 'group' && layer.clip && layer.children.length > 1) {
      const first = layer.children[0]
      if (first.type === 'line' && first.width && first.height) lineMasks.add(first)
    }
  })
  const ids: string[] = []
  const names: string[] = []
  const notes: string[] = []
  for (const layer of layers) {
    let data: string
    switch (layer.type) {
      case 'path':
        if (!layer.shape) {
          notes.push(`${layer.name} is already a path.`)
          continue
        }
        data = layer.d
        delete layer.shape
        break
      case 'line':
        if (lineMasks.has(layer)) throw new OpError(`${layer.name} can't become a path while it masks other layers. Release the mask first.`)
        data = pathToString([{ c: 'M', v: [0, 0] }, { c: 'L', v: [layer.width, layer.height] }])
        // A line with no stroke uses its fill as ink. Give that ink to the path's stroke.
        if (!layer.stroke && layer.fill) layer.stroke = layer.fill
        break
      case 'rect':
      case 'ellipse':
        if (!layer.width || !layer.height) throw new OpError(`${layer.name} can't become a path with zero width or height. Resize it first.`)
        data = pathToString(layer.type === 'ellipse'
          ? nativeEllipseSegs(layer)
          : rectSegs({ ...layer, x: 0, y: 0 }))
        break
      default:
        throw new OpError(`${layer.name} can't become a path: only rectangles, ellipses, lines, polygons and stars can.`)
    }
    delete layer.radius
    delete layer.radii
    Object.assign(layer, { type: 'path', d: data })
    ids.push(layer.id)
    names.push(named(layer.name))
  }
  if (ids.length) d.changes.push({ verb: `made ${list(names)} into paths`, names: [] })
  return notes.length ? { ids, note: notes.join(' ') } : { ids }
}

/** The layers `layers` names, refused with `few` unless there are two or more. */
function twoOrMore(d: Draft, op: AgentOp, few: string): { board: Artboard; layers: Layer[] } {
  const v = op.layers
  const refs = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map(s => s.trim()).filter(Boolean) : []
  if (refs.length < 2) throw new OpError(few)
  const picked = selection(d, op)
  if (picked.layers.length < 2) throw new OpError(few)
  return picked
}

/**
 * Two or more shapes combined into one path layer (booleanPaths, worked bottom to top). It takes the bottom layer's
 * place, mapped into its parent's space, with its name (or `name`), fill, stroke, opacity and blend; the others are
 * deleted, with any connectors left joining nothing. A result with nothing left is refused, so no empty layer is made.
 */
async function booleanOp(d: Draft, op: AgentOp): Promise<unknown> {
  const { board, layers } = twoOrMore(d, op, 'Pick two or more shapes for a boolean.')
  const operation = oneOf('operation', op.operation, BOOLEAN_OPS)
  const fonts = d.services.fonts
  if (!fonts && layers.some(l => l.type === 'text')) throw new OpError('Combining text needs fonts to draw it, and none were given.')
  const shapes = layers.map(l => booleanOutlineOf(d.design, board, l, fonts as FontSource))
  const out = await booleanPaths(operation, shapes.map(shape => shape.d))
  if (!out) {
    throw new OpError(
      operation === 'subtract' ? 'Nothing is left once the shapes on top are taken away.'
        : operation === 'union' ? 'These shapes have no area, so nothing is left.'
        : operation === 'exclude' ? 'These shapes cover each other exactly, so nothing is left.'
        : "These shapes don't overlap, so nothing is left."
    )
  }
  const bottom = layers[0]
  const back = invert(outerMatrix(board, bottom))
  if (!back) throw new OpError(`The group holding ${named(bottom.name)} is scaled to nothing, so the result has nowhere to go.`)
  const segs = transformPath(parsePath(out), back)
  const b = pathBounds(segs) ?? { x: 0, y: 0, w: 0, h: 0 }
  const brushed = shapes[0].brushed
  const moved: Paint | null = brushed ? bottom.stroke ?? null
    : bottom.type === 'text' ? bottom.runs[0]?.color ?? bottom.fill ?? { type: 'color', color: '#000000' } : bottom.fill ?? null
  // an along paint only works on a stroke, so a fill made from one takes its first stop as a plain color
  const fill: Paint | null = moved && moved.type === 'along' ? { type: 'color', color: moved.stops[0]?.color ?? '#000000' } : moved
  const layer: Layer = {
    id: newId(d.taken), name: op.name === undefined ? bottom.name : nameOf('name', op.name), type: 'path', visible: bottom.visible,
    locked: false, opacity: bottom.opacity, blend: bottom.blend, x: b.x, y: b.y, width: b.w, height: b.h, rotation: 0, scaleX: 1,
    scaleY: 1, d: pathToString(transformPath(segs, translate(-b.x, -b.y))), fill, stroke: brushed ? null : bottom.stroke ?? null
  }
  if (!brushed) {
    // Ordinary borders keep their stroke look and never change what's combined (R19).
    if (bottom.strokeWidth !== undefined) layer.strokeWidth = bottom.strokeWidth
    if (Array.isArray(bottom.dash)) layer.dash = [...bottom.dash]
    if (bottom.strokeAlign !== undefined) layer.strokeAlign = bottom.strokeAlign
    if (bottom.cap !== undefined) layer.cap = bottom.cap
    if (bottom.join !== undefined) layer.join = bottom.join
  }
  const at = locate(board, bottom.id)
  at.list.splice(at.index, 1, layer)
  const gone = new Set([bottom.id])
  const touched = new Set([layer.id])
  for (const l of layers.slice(1)) {
    const p = locate(board, l.id)
    p.list.splice(p.index, 1)
    gone.add(l.id)
    if (p.parent) touched.add(p.parent.id)
  }
  dropDangling(board, gone)
  refit(board, touched)
  d.changes.push({ verb: 'combined', names: layers.map(l => l.name) })
  return { id: layer.id }
}

/** Groups sibling layers as group does, clipped to the bottom one (the group's first child). */
function maskOp(d: Draft, op: AgentOp): unknown {
  const { board, layers } = twoOrMore(d, op, 'Pick two or more layers: the bottom one becomes the mask.')
  const group = groupLayers(d, board, layers, op.name, 'Group')
  writeProps(d, board, group, {
    clip: true,
    ...(op.mode === undefined ? {} : { maskMode: op.mode }),
    ...(op.invert === undefined ? {} : { maskInvert: op.invert })
  })
  d.changes.push({ verb: 'masked', names: layers.map(l => l.name) })
  return { id: group.id }
}

/** A mask's group stops clipping: its bottom layer is drawn again as itself. */
function unmaskOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const g = layerOn(board, op.layer)
  if (g.type !== 'group') throw new OpError(`"${g.name}" isn't a group`)
  if (!g.clip) throw new OpError(`"${g.name}" isn't masked`)
  delete g.clip
  delete g.maskMode
  delete g.maskInvert
  d.changes.push({ verb: 'unmasked', names: [g.name] })
  return { id: g.id }
}

function layerCorners(layer: Layer, parent: Matrix): Point[] {
  const b = boxOf(layer)
  const matrix = mul(parent, ownMatrix(layer))
  return ([[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]] as Point[])
    .map(([x, y]) => apply(matrix, x, y))
}

function alignOp(d: Draft, op: AgentOp): unknown {
  const { board, layers: selected } = selection(d, op)
  const edge = oneOf('edge', op.edge, ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const)
  const to = op.to === undefined ? (selected.length > 1 ? 'selection' : 'artboard') : oneOf('to', op.to, ['selection', 'artboard'] as const)
  const placements: { layer: Layer; bounds: Box; back: Matrix | null }[] = []
  if (to === 'artboard') {
    const chosen = new Set(selected)
    const visit = (layers: Layer[], parent: Matrix): void => {
      for (const layer of layers) {
        if (chosen.has(layer)) {
          const back = invert(parent)
          if (!back) throw new OpError('Cannot align a layer inside a group with zero scale.')
          placements.push({ layer, bounds: pointsBounds(layerCorners(layer, parent)), back })
        } else if (layer.type === 'group') visit(layer.children, mul(parent, ownMatrix(layer)))
      }
    }
    visit(board.layers, IDENTITY)
  } else for (const layer of selected) placements.push({ layer, bounds: boundsOf(layer), back: null })
  const layers = placements.map(p => p.layer)
  const area: Box = to === 'artboard' ? { x: 0, y: 0, w: fin(board.width, 0), h: fin(board.height, 0) } : boundsOfLayers(layers)
  // together (R30), to the artboard only: the layers keep their arrangement and move by the one shift that lines their
  // combined box up; anywhere else the flag is ignored
  const together = to === 'artboard' && op.together === true
  const whole = together ? placements.map(p => p.bounds).reduce(union) : null
  for (const { layer, bounds, back } of placements) {
    const b = whole ?? bounds
    const dx = edge === 'left' ? area.x - b.x : edge === 'right' ? area.x + area.w - (b.x + b.w) : edge === 'center' ? area.x + area.w / 2 - (b.x + b.w / 2) : 0
    const dy = edge === 'top' ? area.y - b.y : edge === 'bottom' ? area.y + area.h - (b.y + b.h) : edge === 'middle' ? area.y + area.h / 2 - (b.y + b.h / 2) : 0
    if (back) shift(layer, back[0] * dx + back[2] * dy, back[1] * dx + back[3] * dy)
    else shift(layer, dx, dy)
  }
  refit(board, new Set(layers.map(l => l.id)))
  for (const l of layers) pinMoved(board, l)
  d.changes.push({ verb: 'aligned', names: layers.map(l => l.name) })
  return { ids: layers.map(l => l.id) }
}

function distributeOp(d: Draft, op: AgentOp): unknown {
  const { board, layers } = selection(d, op)
  if (layers.length < 3) throw new OpError('distribute needs at least 3 layers')
  const axis = oneOf('axis', op.axis, ['x', 'y'] as const)
  const start = (b: Box) => (axis === 'x' ? b.x : b.y)
  const size = (b: Box) => (axis === 'x' ? b.w : b.h)
  // the outer two stay where they are; the rest move so the gaps between neighbours are equal
  const items = layers.map(l => ({ l, b: boundsOf(l) })).sort((a, b) => start(a.b) - start(b.b))
  const first = items[0].b
  const last = items[items.length - 1].b
  const gap = (start(last) + size(last) - start(first) - items.reduce((a, i) => a + size(i.b), 0)) / (items.length - 1)
  let at = start(first)
  for (const { l, b } of items) {
    if (axis === 'x') shift(l, at - start(b), 0)
    else shift(l, 0, at - start(b))
    at += size(b) + gap
  }
  refit(board, new Set(layers.map(l => l.id)))
  for (const l of layers) pinMoved(board, l)
  d.changes.push({ verb: 'distributed', names: layers.map(l => l.name) })
  return { ids: layers.map(l => l.id) }
}

/**
 * Mirrors layers in place (R23), each in its parent's space, inside their selection frame (Ruling 15b): the middle of
 * where they draw, their combined bounds with their own rotation and scale. A frame mirrored about its own middle is
 * itself, so the layers stay inside it and flipping again finds the same line. Layers that share a parent (the usual
 * case) take that frame in its space; layers in different groups take it on the artboard, carried into each one's
 * parent space, so a group that's turned flips its layer along its own axes. A layer inside another one picked goes
 * with it. Connectors are skipped with a note, since they follow the layers they join; only connectors is refused.
 */
function flipOp(d: Draft, op: AgentOp): unknown {
  const { board, layers } = selection(d, op)
  const axis = oneOf('axis', op.axis, ['x', 'y'] as const)
  const tops = layers.filter(l => !layers.some(o => o !== l && contains(o, l.id)))
  const flips = tops.filter(l => l.type !== 'connector')
  if (!flips.length) throw new OpError('Pick a layer to flip. Connectors follow the layers they join.')
  const parents = new Set(flips.map(l => locate(board, l.id).parent))
  const mid = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2]
  let about: (l: Layer) => number
  if (parents.size === 1) {
    const [cx, cy] = mid(boundsOfLayers(flips))
    about = () => (axis === 'x' ? cx : cy)
  } else {
    // the boxes' corners as drawn on the artboard, and the middle of their bounds carried back into each parent's space
    const corners = flips.flatMap(l => layerCorners(l, outerMatrix(board, l)))
    const [cx, cy] = mid(pointsBounds(corners))
    about = l => {
      const back = invert(outerMatrix(board, l))
      const [x, y] = back ? apply(back, cx, cy) : [cx, cy]
      return axis === 'x' ? x : y
    }
  }
  for (const l of flips) mirrored(l, axis, about(l))
  refit(board, new Set(flips.map(l => l.id)))
  // a diagram node turned by hand stays as it is, as set pins it
  for (const l of flips) pinMoved(board, l)
  d.changes.push({ verb: 'flipped', names: flips.map(l => l.name) })
  const ids = flips.map(l => l.id)
  return flips.length < tops.length ? { ids, note: "Connectors follow the layers they join, so they weren't flipped." } : { ids }
}

/**
 * Pastes a style onto layers (R24): the look of `from` (a layer on this artboard) or `style` (props, STYLE_KEYS only).
 * Each layer takes the keys its type has, through writeProps, so a rect's radius never reaches an ellipse and text
 * takes a fill as its color. The layer the style comes from is left as it is, and so is a layer that takes none of
 * the style's keys; when no layer takes any, it's refused. The keys are fill, stroke, strokeWidth, dash, strokeAlign,
 * cap, join, arrow, opacity, blend, shadows, blur, radius and, for text, font, size, weight, italic, letterSpacing,
 * lineHeight, underline, strike and caps.
 */
function pasteStyleOp(d: Draft, op: AgentOp): unknown {
  const given = (v: unknown) => v !== undefined && v !== null && v !== ''
  if (given(op.from) === given(op.style)) throw new OpError('Give either from (a layer) or style (its properties).')
  const refs = op.layers
  if (!(Array.isArray(refs) ? refs.length : typeof refs === 'string' && refs.split(',').some(s => s.trim()))) {
    throw new OpError('Pick layers to paste the style onto.')
  }
  const { board, layers } = selection(d, op)
  let source: Layer | null = null
  let style: Record<string, unknown>
  if (given(op.from)) {
    source = layerOn(board, op.from)
    style = styleProps(d.design, source, { resolve: false, exactPaints: true })
  } else {
    const s = op.style
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new OpError('style must be an object of properties, like { "fill": "#ff0000" }')
    style = s as Record<string, unknown>
    for (const k of Object.keys(style)) if (k !== 'brushDef' && !STYLE_KEYS.includes(k)) throw new OpError(`A style doesn't take "${k}". It takes: ${STYLE_KEYS.join(', ')}`)
  }
  if (style.brushDef != null) style = { ...style, brush: style.brushDef }
  const others = layers.filter(l => l !== source)
  if (!others.length) throw new OpError('Pick layers to paste the style onto.')
  // each layer with the keys its type takes, in STYLE_KEYS order whatever order the style came in (a font before its
  // weight); a layer that takes none of them is left out
  const writes = others
    // an arrow only goes where the layer can draw it (styleTakes), so a layer that can't leaves its own as it was
    .map(l => ({ l, props: Object.fromEntries(styleKeysFor(l.type).filter(k => k in style && styleTakes(l, k, style[k])).map(k => [k, style[k]])) }))
    .filter(w => Object.keys(w.props).length)
  if (!writes.length) throw new OpError('None of these layers take that style.')
  let brushId: string | undefined
  for (const { l, props } of writes) {
    if (brushId && 'brush' in props) props.brush = brushId
    writeProps(d, board, l, props)
    if (!brushId && 'brush' in props && l.type === 'path') brushId = l.brush
  }
  const onto = writes.map(w => w.l)
  refit(board, new Set(onto.map(l => l.id)))
  d.changes.push({ verb: 'pasted a style onto', names: onto.map(l => l.name) })
  // a layer that can't take an along-stroke color keeps its own stroke, and says so
  const left = isAlongPaint(style.stroke) ? others.filter(l => !isAlongTarget(l, 'stroke') && styleKeysFor(l.type).includes('stroke')) : []
  const note = left.map(l => `${shortName(l.name) || l.id} can't take an along-stroke color, so its stroke was left as it was.`).join(' ')
  return note ? { ids: onto.map(l => l.id), note } : { ids: onto.map(l => l.id) }
}

/**
 * Puts text along a shape's outline (R28): a new text layer above a rect, ellipse or path, in the same parent, with its
 * box, rotation and scale, running along textOutline (a rect or ellipse from the middle of its bottom, clockwise; a
 * path's first subpath), centered, so on a rect or ellipse it sits on top (Ruling 23). The text is `text`, or "Text
 * along a path", in the default font at 24 px. The shape is deleted (with any connector left joining nothing) unless
 * `keep`.
 */
function textPathOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const shape = layerOn(board, op.layer)
  const segs = textOutline(shape)
  if (!segs) throw new OpError('Text goes along a rectangle, an ellipse or a path.')
  const b = boxOf(shape)
  const path = pathToString(segs)
  if (!pathMeasure(path)) throw new OpError(`${named(shape.name)} has no length to put text along.`)
  const words = op.text === undefined ? 'Text along a path' : textOf('text', op.text)
  if (!words.trim()) throw new OpError('Text along a path needs some text.')
  const keep = op.keep === undefined ? false : op.keep === true || op.keep === 'true' ? true : op.keep === false || op.keep === 'false' ? false : null
  if (keep === null) throw new OpError('keep must be true or false')
  const layer: TextLayer = {
    id: newId(d.taken), name: nextName(board, 'Text'), visible: shape.visible, locked: false, opacity: 1, blend: 'normal',
    x: b.x, y: b.y, width: b.w, height: b.h, rotation: fin(shape.rotation, 0), scaleX: fin(shape.scaleX, 1), scaleY: fin(shape.scaleY, 1),
    type: 'text', mode: 'point', align: 'center', valign: 'top', runs: [{ text: words, font: DEFAULT_FONT, size: 24 }], onPath: { d: path }
  }
  const at = locate(board, shape.id)
  at.list.splice(at.index + 1, 0, layer)
  if (!keep) {
    at.list.splice(at.index, 1)
    dropDangling(board, new Set([shape.id]))
  }
  refit(board, new Set([layer.id]))
  d.changes.push({ verb: 'put text along', names: [shape.name] })
  return { id: layer.id }
}

/**
 * Refuses when `layers` would take the design's svg layers past 16 MB of markup between them: past that, opening the
 * file again would drop layers.
 */
function roomForSvg(d: Draft, layers: Layer[]): void {
  const adding = svgMarkupIn(layers)
  if (adding && svgMarkupOf(d.design) + adding > MAX_SVG_MARKUP) throw new OpError(SVG_LAYERS_FULL)
}

/** Gives every layer in `root` (a copy) a new id, and connectors inside it follow the copies of their ends. */
function freshIds(d: Draft, root: Layer): void {
  const map = new Map<string, string>()
  walk([root], l => {
    const id = newId(d.taken)
    map.set(l.id, id)
    l.id = id
  })
  walk([root], l => {
    if (l.type !== 'connector') return
    if (l.from && map.has(l.from.layer)) l.from = { ...l.from, layer: map.get(l.from.layer)! }
    if (l.to && map.has(l.to.layer)) l.to = { ...l.to, layer: map.get(l.to.layer)! }
  })
}

function duplicateOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const src = layerOn(board, op.layer)
  roomForSvg(d, [src])
  const copy = clone(src)
  freshIds(d, copy)
  shift(copy, op.dx === undefined ? 0 : coord('dx', op.dx), op.dy === undefined ? 0 : coord('dy', op.dy))
  const at = locate(board, src.id)
  at.list.splice(at.index + 1, 0, copy)
  if (at.parent) refit(board, new Set([at.parent.id]))
  d.changes.push({ verb: 'duplicated', names: [src.name] })
  return { ids: [copy.id] }
}

/**
 * The editor's paste: copies of `layers` from `source` (a DesignFile, this one or another) on top of the artboard or of
 * group `parent`, moved by dx and dy, with what they need from their own design (designPaste.ts). Not listed for agents,
 * who have `duplicate`.
 */
function pasteOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const source = op.source as DesignFile | undefined
  const layers = op.layers as Layer[] | undefined
  if (!source?.design || !Array.isArray(layers) || !layers.length) throw new OpError('There are no layers to paste.')
  roomForSvg(d, layers)
  const present = new Set<string>()
  walk(board.layers, l => void present.add(l.id))
  const copies = copiesFor(d, source, layers, id => present.has(id))
  const [dx, dy] = [op.dx === undefined ? 0 : coord('dx', op.dx), op.dy === undefined ? 0 : coord('dy', op.dy)]
  for (const copy of copies) {
    shift(copy, dx, dy)
    insert(board, copy, op.parent, undefined)
  }
  refit(board, new Set(copies.map(l => l.id)))
  d.changes.push({ verb: 'pasted', names: copies.map(l => l.name) })
  return { ids: copies.map(l => l.id) }
}

/**
 * A size from a preset (shared/pageSizes.ts), "<w>x<h>" with an optional unit (px when none: 1080x1350, 6x9in,
 * 210x297mm) or { width, height } in px, at most 8192 px per side. `orientation` turns it.
 */
function sizeOf(v: unknown, orientation?: unknown): { width: number; height: number } {
  if (orientation !== undefined) oneOf('orientation', orientation, ['portrait', 'landscape'] as const)
  const turn = orientation as 'portrait' | 'landscape' | undefined
  if (typeof v === 'string') {
    try {
      const { width, height } = designSize(v, turn)
      return { width, height }
    } catch (e) {
      throw new OpError((e as Error).message)
    }
  }
  if (v && typeof v === 'object') {
    const s = v as Record<string, unknown>
    let width = number('width', s.width)
    let height = number('height', s.height)
    if ((turn === 'landscape' && height > width) || (turn === 'portrait' && width > height)) [width, height] = [height, width]
    if (!(width >= 1 && height >= 1)) throw new OpError('An artboard must be at least 1 px per side')
    if (width > MAX_ARTBOARD_SIDE || height > MAX_ARTBOARD_SIDE) throw new OpError(ARTBOARD_TOO_LARGE)
    return { width, height }
  }
  throw new OpError('artboard needs size (a preset such as a4 or instagram, or <w>x<h> such as 1080x1350 or 6x9in)')
}

/** A board's size turned to an orientation (its own when left out). */
function turned(b: { width: number; height: number }, orientation: unknown): { width: number; height: number } {
  const o = orientation === undefined ? undefined : oneOf('orientation', orientation, ['portrait', 'landscape'] as const)
  const flip = (o === 'landscape' && b.height > b.width) || (o === 'portrait' && b.width > b.height)
  return flip ? { width: b.height, height: b.width } : { width: b.width, height: b.height }
}

/**
 * A copy of the first artboard of `source` (a DesignFile: the editor's artboard templates) with new ids and what it
 * draws with, named after it unless `name` is given. Its reference image and diagram records aren't copied: the
 * diagrams' layers are, as ordinary ones. Not listed for agents.
 */
function boardFrom(d: Draft, source: DesignFile, name?: string): Artboard {
  const from = source?.design?.artboards?.[0]
  if (!from) throw new OpError('There is no artboard to copy.')
  roomForSvg(d, from.layers)
  const layers = from.layers.length ? copiesFor(d, source, from.layers, () => false) : []
  const { reference: _reference, diagrams: _diagrams, link: _link, feeds: _feeds, ...rest } = clone(from)
  const taken = new Set(d.design.artboards.map(a => a.name))
  let free = name ?? from.name
  for (let n = 2; taken.has(free); n++) free = `${from.name} ${n}`
  return { ...rest, id: newId(d.taken), name: nameOf('name', free), background: paintFor(d.design, source.design, rest.background), layers }
}

function artboardOp(d: Draft, op: AgentOp): unknown {
  const action = oneOf('action', op.action, ['add', 'resize', 'rename', 'background', 'delete'] as const)
  const boards = d.design.artboards
  const fresh = (v: unknown): string => {
    const name = nameOf('name', v)
    if (boards.some(a => a.name === name)) throw new OpError(`There is already an artboard named "${name}"`)
    return name
  }
  if (action === 'add' && op.source !== undefined) {
    const board = boardFrom(d, op.source as DesignFile, op.name === undefined ? undefined : fresh(op.name))
    boards.push(board)
    d.changes.push({ verb: `added artboard ${named(board.name)}`, names: [] })
    return { id: board.id }
  }
  if (action === 'add') {
    const first = boards[0]
    const size = op.size === undefined && first ? turned(first, op.orientation) : sizeOf(op.size, op.orientation)
    let n = boards.length + 1
    while (boards.some(a => a.name === `Artboard ${n}`)) n++
    const board: Artboard = {
      id: newId(d.taken), name: op.name === undefined ? `Artboard ${n}` : fresh(op.name), ...size, background: { type: 'color', color: '#ffffff' }, layers: []
    }
    boards.push(board)
    d.changes.push({ verb: `added artboard ${named(board.name)}`, names: [] })
    return { id: board.id }
  }
  const board = boardOf(d, op)
  if (action === 'resize') {
    const size = op.size === undefined && op.orientation !== undefined ? turned(board, op.orientation) : sizeOf(op.size, op.orientation)
    Object.assign(board, size)
    d.changes.push({ verb: `resized ${named(board.name)} to ${fmt(size.width)}x${fmt(size.height)}`, names: [] })
  } else if (action === 'background') {
    if (op.background === undefined) throw new OpError('artboard background needs background: a color, style:<name>, a gradient, or none for transparent')
    board.background = paintOf(d, 'background', op.background)
    d.changes.push({ verb: `${board.background ? 'changed the background of' : 'made the background transparent on'} ${named(board.name)}`, names: [] })
  } else if (action === 'rename') {
    const old = board.name
    board.name = fresh(op.name)
    d.changes.push({ verb: `renamed ${named(old)} to ${named(board.name)}`, names: [] })
  } else {
    if (boards.length === 1) throw new OpError('A design needs at least one artboard')
    boards.splice(boards.indexOf(board), 1)
    d.changes.push({ verb: `deleted artboard ${named(board.name)}`, names: [] })
  }
  return { id: board.id }
}

/**
 * Linked artboards (designLink.ts), for the editor; not listed for agents, whose edits to either artboard go across.
 *   link { action: set, link: { path, artboard, name }, source, to?: 'new', feeds? } -> { id }: the artboard becomes a
 *     linked copy of `source`'s (a design of one artboard). `feeds` is the component its layers are: an id, 'new', or
 *     null for none; left out, it stays as it is.
 *   link { action: receive, source, expect, from?, settle? } -> { hash }: what the other side shows now, refused when
 *     this artboard doesn't show `expect` any more. `settle` (on the side holding the link) notes that they match.
 *   link { action: unlink }
 */
function linkOp(d: Draft, op: AgentOp): unknown {
  const action = oneOf('action', op.action, ['set', 'receive', 'unlink'] as const)
  const source = op.source as DesignFile
  if (action !== 'unlink' && !source?.design?.artboards?.[0]) throw new OpError('There is no artboard to link to.')
  if (action === 'set' && op.to === 'new') {
    const { id } = artboardOp(d, { op: 'artboard', action: 'add', size: { width: 1, height: 1 } }) as { id: string }
    const board = boardOf(d, { op: 'link', artboard: id })
    const names = new Set(d.design.artboards.filter(a => a !== board).map(a => a.name))
    const want = source.design.artboards[0].name
    let name = want
    for (let n = 2; names.has(name); n++) name = `${want} ${n}`
    board.name = nameOf('name', name)
    op = { ...op, artboard: id }
  }
  const board = boardOf(d, op)
  if (action === 'unlink') {
    delete board.link
    delete board.feeds
    d.changes.push({ verb: `unlinked ${named(board.name)}`, names: [] })
    return { id: board.id }
  }
  if (action === 'receive' && boardHash(d.design, board) !== op.expect) throw new OpError(LINK_MOVED)
  const link = action === 'set' ? checkLink(op.link) : board.link
  // an artboard named for what it showed is named for what it shows now
  if (action === 'set' && board.link?.name === board.name && link && !d.design.artboards.some(a => a.name === link.name)) board.name = nameOf('name', link.name)
  roomForSvg(d, source.design.artboards[0].layers)
  receiveBoard(d, board, source)
  // its diagrams' layers were replaced, so they're ordinary layers now
  delete board.diagrams
  const hash = boardHash(d.design, board)
  if (link && (action === 'set' || op.settle === true)) {
    board.link = { ...link, here: hash, there: boardHash(source.design, source.design.artboards[0]) }
  }
  if (action === 'set' && op.feeds !== undefined) {
    if (op.feeds === null) delete board.feeds
    else if (op.feeds === 'new') {
      const taken = new Set(d.design.components.map(c => c.name))
      let name = board.name
      for (let n = 2; taken.has(name); n++) name = `${board.name} ${n}`
      const id = newId(d.taken)
      d.design.components.push({
        id, name, root: { id: newId(d.taken), name, type: 'group', visible: true, locked: false, opacity: 1, blend: 'normal', x: 0, y: 0, width: board.width, height: board.height, rotation: 0, scaleX: 1, scaleY: 1, children: [] }
      })
      board.feeds = id
    } else {
      const c = componentOf(d, op.feeds, true)
      if (linkedKitItem(d.design, 'component', c.id)) throw new OpError(`"${c.name}" comes from the brand kit. Detach it first.`)
      if (d.design.artboards.some(a => a !== board && a.feeds === c.id)) throw new OpError(`Another artboard already updates "${c.name}".`)
      board.feeds = c.id
    }
  }
  d.changes.push({ verb: action === 'set' ? `linked ${named(board.name)}` : `updated ${named(board.name)} from ${op.from ? textOf('from', op.from) : 'its link'}`, names: [] })
  return { id: board.id, hash }
}

/** Install or adjust the artboard's locked painting reference. It never enters the layer tree. */
function referenceOp(d: Draft, op: AgentOp): unknown {
  if (op.imagePath !== undefined) throw new OpError('Use the reference command with --image, or supply image data in an op.')
  const board = boardOf(d, op)
  const old = board.reference
  if (op.remove === true) {
    if (op.data !== undefined || op.placement !== undefined || op.opacity !== undefined) throw new OpError('Use remove on its own.')
    if (!old) return {}
    delete board.reference
  } else {
    if (op.remove !== undefined) throw new OpError('remove must be true to remove the reference.')
    const asset = op.data === undefined ? old?.asset : imageAsset(d, op.data).asset
    if (!asset) throw new OpError('A new reference needs image data.')
    const placement = op.placement === undefined ? old?.placement ?? 'beside' : oneOf('placement', op.placement, ['beside', 'beneath'] as const)
    const opacity = op.opacity === undefined ? old?.opacity ?? 1 : number('opacity', op.opacity, 0, 1)
    if (old?.asset === asset && old.placement === placement && old.opacity === opacity) return { reference: old }
    board.reference = { ...old, asset, placement, opacity }
  }
  if (old && old.asset !== board.reference?.asset && !assetRefs(d.design).has(old.asset)) delete d.assets[old.asset]
  d.changes.push({ verb: board.reference ? 'set the reference image' : 'removed the reference image', names: [] })
  return { reference: board.reference ?? null }
}

/** How many of something: "1 guide", "3 guides". */
const counted = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`

/** What an artboard line says of its guides, layout grid and animation. */
function aidsOf(a: Artboard): string {
  const parts: string[] = []
  if (a.reference) parts.push(`reference ${a.reference.placement}`)
  if (a.guides?.length) parts.push(counted(a.guides.length, 'guide'))
  const g = a.grid
  if (g?.size !== undefined) parts.push(`${fmt(g.size)} px grid`)
  const tracks = [g?.columns && counted(g.columns.count, 'column'), g?.rows && counted(g.rows.count, 'row')].filter(Boolean)
  if (tracks.length) parts.push(`grid ${tracks.join(' and ')}`)
  if (a.animation) {
    const { duration, fps, loop } = a.animation
    parts.push(`${duration}s at ${fps} fps`)
    if (loop) parts.push('loops')
  }
  return parts.map(p => `, ${p}`).join('')
}

/** A guide's place: held like a coordinate and rounded to 0.01. */
const guideAt = (v: unknown): number => Math.round(coord('at', v) * 100) / 100 + 0

/**
 * Changes `board`'s ruler guides as a guide op says (add, move, remove or clear), in place, and gives the index of the
 * guide added, moved or removed and whether anything changed (a guide moved to where it is, or clearing none, changes
 * nothing). The list goes when it's left empty, so an artboard without guides is written as before. The canvas
 * previews a guide drag with this, on a copy.
 */
export function changeGuides(board: Artboard, op: AgentOp): { index: number; changed: boolean } {
  const action = oneOf('action', op.action, ['add', 'move', 'remove', 'clear'] as const)
  const list: RulerGuide[] = board.guides ? [...board.guides] : []
  const index = (): number => {
    const i = number('index', op.index)
    if (!Number.isInteger(i) || i < 0 || i >= list.length) {
      throw new OpError(`No guide ${op.index}. This artboard has ${counted(list.length, 'guide')}${list.length ? ', numbered from 0' : ''}.`)
    }
    return i
  }
  let at: number
  if (action === 'add') {
    list.push({ axis: oneOf('axis', op.axis, ['x', 'y'] as const), at: guideAt(op.at) })
    at = list.length - 1
  } else if (action === 'move') {
    at = index()
    const to = guideAt(op.at)
    if (list[at].at === to) return { index: at, changed: false }
    list[at] = { ...list[at], at: to }
  } else if (action === 'remove') {
    at = index()
    list.splice(at, 1)
  } else {
    if (!list.length) return { index: 0, changed: false }
    list.length = 0
    at = 0
  }
  if (list.length) board.guides = list
  else delete board.guides
  return { index: at, changed: true }
}

/** The artboard's ruler guides (R25): add, move, remove or clear, one step each. */
function guideOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const { index, changed } = changeGuides(board, op)
  if (changed) d.changes.push({ verb: 'changed guides', names: [] })
  return op.action === 'clear' ? {} : { index }
}

/** Columns or rows as the grid op takes them: `{ count, gutter?, margin? }` or "count,gutter,margin". */
function trackOf(key: 'columns' | 'rows', v: unknown): GridTrack {
  let o: Record<string, unknown>
  if (typeof v === 'string' || typeof v === 'number') {
    const [count, gutter, margin] = String(v).split(',').map(s => s.trim())
    o = { count, gutter: gutter || 0, margin: margin || 0 }
  } else if (v && typeof v === 'object' && !Array.isArray(v)) o = v as Record<string, unknown>
  else throw new OpError(`${key} must be { count, gutter?, margin? } or "count,gutter,margin"`)
  const count = number(`${key} count`, o.count)
  if (Number.isInteger(count) && count > MAX_TRACKS) throw new OpError(TOO_LONG.tracks)
  if (!Number.isInteger(count) || count < 1) throw new OpError(`${key} count must be a whole number from 1 to ${MAX_TRACKS.toLocaleString('en-US')}`)
  return {
    count,
    gutter: number(`${key} gutter`, o.gutter ?? 0, 0, MAX_SIZE),
    margin: number(`${key} margin`, o.margin ?? 0, 0, MAX_SIZE)
  }
}

/** Whether two layout grids say the same, whatever order their keys were written in. */
function sameGrid(a: LayoutGrid | undefined, b: LayoutGrid | undefined): boolean {
  const norm = (g: LayoutGrid | undefined): string =>
    JSON.stringify(g, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v)) ?? ''
  return norm(a) === norm(b)
}

/**
 * The artboard's layout grid (R25), merged over the one it has: each part given replaces that part, and null (or
 * "none") takes it away. `none: true`, on its own, removes the grid. A grid left with no size, columns or rows is
 * refused, since it would draw nothing, and one that comes out as it was records no change.
 */
function gridOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const given = (['size', 'columns', 'rows', 'color'] as const).filter(k => op[k] !== undefined)
  if (op.none === true) {
    if (given.length) throw new OpError('Use none on its own to turn the grid off.')
    if (!board.grid) return {}
    delete board.grid
    d.changes.push({ verb: 'changed the layout grid', names: [] })
    return {}
  }
  if (!given.length) throw new OpError('"grid" needs size, columns, rows, color or none')
  const grid: LayoutGrid = { ...board.grid }
  for (const k of given) {
    const v = op[k]
    if (v === null || v === 'none') delete grid[k]
    else if (k === 'size') grid.size = number('size', v, 1, MAX_GRID_SIZE)
    else if (k === 'color') {
      const c = hexColor(v)
      if (!c) throw new OpError('color must be a hex color, like #ff00001a')
      grid.color = c
    } else grid[k] = trackOf(k, v)
  }
  if (grid.size === undefined && !grid.columns && !grid.rows) throw new OpError('A layout grid needs a size, columns or rows.')
  if (sameGrid(grid, board.grid)) return { grid: board.grid }
  board.grid = grid
  d.changes.push({ verb: 'changed the layout grid', names: [] })
  return { grid }
}

/**
 * The design's own settings: `textAsOutlines`, whether SVG exports draw text as outlines (on for designs made from
 * the logo preset), and `boardRows`, how many artboards each row of the canvas holds (null for automatic; only the
 * editor's view). Inserts into documents always draw text as outlines, whatever it says. Off is stored by leaving the key out, as a design made before it was.
 */
function settingsOp(d: Draft, op: AgentOp): unknown {
  if (op.boardRows !== undefined) {
    if (op.textAsOutlines !== undefined) throw new OpError('Change one setting at a time: textAsOutlines or boardRows')
    const rows = op.boardRows === null ? null : boardRows(op.boardRows)
    if (!rows && op.boardRows !== null) throw new OpError(`boardRows must be a list of ${ROWS_HELP}, or null for automatic`)
    if ((d.design.boardRows ?? []).join() !== (rows ?? []).join()) {
      if (rows) d.design.boardRows = rows
      else delete d.design.boardRows
      d.changes.push({ verb: 'changed the artboard layout', names: [] })
    }
    return { boardRows: rows }
  }
  if (op.textAsOutlines === undefined) throw new OpError('"settings" needs textAsOutlines (true or false) or boardRows')
  const on = bool('textAsOutlines', op.textAsOutlines)
  if ((d.design.textAsOutlines === true) === on) return { textAsOutlines: on }
  if (on) d.design.textAsOutlines = true
  else delete d.design.textAsOutlines
  d.changes.push({ verb: `turned text as outlines ${on ? 'on' : 'off'}`, names: [] })
  return { textAsOutlines: on }
}

function styleOp(d: Draft, op: AgentOp): unknown {
  const styles = (d.design.styles ??= { colors: [], text: [] })
  styles.colors ??= []
  styles.text ??= []
  if (op.color === undefined && op.text === undefined && op.remove === undefined && op.rename === undefined && op.ids !== true) {
    throw new OpError('"style" needs color, text, remove, rename or ids: true')
  }
  if (op.rename !== undefined) {
    const r = (op.rename ?? {}) as Record<string, unknown>
    if (typeof op.rename !== 'object' || Array.isArray(op.rename)) throw new OpError('rename must be { from, to }')
    const from = nameOf('style name', r.from)
    const to = nameOf('new style name', r.to)
    assertOwnKitName(d.design, 'color', from)
    assertOwnKitName(d.design, 'color', to)
    const hit = [...styles.colors, ...styles.text].filter(s => s.name === from)
    if (!hit.length) throw new OpError(`No style "${from}"`)
    if (from !== to) {
      if ([...styles.colors, ...styles.text].some(s => s.name === to)) throw new OpError(`There's already a style "${to}"`)
      for (const s of hit) s.name = to
      renameStyleRefs(d.design, from, to)
      d.changes.push({ verb: `renamed style ${named(from)}`, names: [] })
    }
  }
  if (op.color !== undefined) {
    let name: string
    let value: unknown
    if (typeof op.color === 'string' && op.color.includes('=')) {
      const eq = op.color.indexOf('=')
      ;[name, value] = [nameOf('style name', op.color.slice(0, eq)), op.color.slice(eq + 1).trim()]
    } else if (op.color && typeof op.color === 'object') {
      const c = op.color as Record<string, unknown>
      ;[name, value] = [nameOf('style name', c.name), c.color]
    } else throw new OpError('color must be { name, color } or Name=#rrggbb')
    assertOwnKitName(d.design, 'color', name)
    const color = hexColor(value)
    if (!color) throw new OpError('A color style needs a color like #rrggbb')
    const had = styles.colors.find(c => c.name === name)
    if (had) had.color = color
    else styles.colors.push({ id: newId(d.taken), name, color })
    d.changes.push({ verb: `${had ? 'changed' : 'added'} style ${named(name)}`, names: [] })
  }
  if (op.text !== undefined) {
    if (!op.text || typeof op.text !== 'object') throw new OpError('text must be { name, run: { font, size } }')
    const t = op.text as Record<string, unknown>
    const name = nameOf('style name', t.name)
    assertOwnKitName(d.design, 'color', name)
    const r = (t.run ?? {}) as Record<string, unknown>
    const run: Omit<TextRun, 'text'> = { font: fontOf(r.font ?? DEFAULT_FONT.family), size: Math.min(MAX_SIZE, number('size', r.size ?? 24, 0.1)) }
    if (r.color !== undefined) {
      const p = paintOf(d, 'color', r.color)
      if (p) run.color = p
    }
    if (r.letterSpacing !== undefined) run.letterSpacing = Math.min(MAX_SIZE, Math.max(-MAX_SIZE, number('letterSpacing', r.letterSpacing)))
    if (r.lineHeight !== undefined) run.lineHeight = Math.min(MAX_SIZE, number('lineHeight', r.lineHeight, 0))
    const had = styles.text.find(s => s.name === name)
    if (had) had.run = run
    else styles.text.push({ id: newId(d.taken), name, run })
    d.changes.push({ verb: `${had ? 'changed' : 'added'} style ${named(name)}`, names: [] })
  }
  if (op.remove !== undefined) {
    const name = nameOf('style name', op.remove)
    assertOwnKitName(d.design, 'color', name)
    if (!styles.colors.some(c => c.name === name) && !styles.text.some(s => s.name === name)) throw new OpError(`No style "${name}"`)
    const users = styleUsers(d.design, name)
    if (users.length) {
      const shown = users.length > 20 ? `${users.slice(0, 20).join(', ')} and ${users.length - 20} more` : users.join(', ')
      throw new OpError(`Layers use the style "${name}": ${shown}. Change their colors first.`)
    }
    styles.colors = styles.colors.filter(c => c.name !== name)
    styles.text = styles.text.filter(s => s.name !== name)
    d.changes.push({ verb: `removed style ${named(name)}`, names: [] })
  }
  if (op.ids === true) {
    const missing = [...styles.colors, ...styles.text].filter(s => s.id === undefined)
    if (missing.length) {
      for (const s of missing) s.id = newId(d.taken)
      d.changes.push({ verb: 'gave styles ids', names: [] })
    }
  }
  return { colors: styles.colors.map(c => c.name), text: styles.text.map(s => s.name) }
}

/** Who paints with the color style `name`: see eachPaint (each once). */
function styleUsers(design: Design, name: string): string[] {
  const out = new Set<string>()
  eachPaint(design, (p, owner) => {
    if (p.type === 'style' && p.ref === name) out.add(owner)
  })
  return [...out]
}

function svgOp(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  if (op.get !== undefined && op.get !== false) {
    const fonts = d.services.fonts
    if (!fonts) throw new OpError('Getting SVG needs fonts to measure text, and none were given')
    const opts = { fonts, assets: d.assets, mode: 'export' as const }
    if (op.get === true || op.get === '') {
      const counts = { svg: 0, fragmentElements: 0, paints: 0 }
      const whole = designToSvg(d.design, board.id, { ...opts, counts })
      return { svg: cleanSvg(whole, exportLimits(whole, counts)).svg }
    }
    return { svg: layerAsSvg(d.design, layerOn(board, op.get), opts) }
  }
  if (typeof op.svg !== 'string' || !op.svg.trim()) throw new OpError('"svg" needs svg (the SVG text to import) or get (a layer)')
  const name = op.name === undefined ? nextName(board, 'SVG') : nameOf('name', op.name)
  const asOne = op.asOne === undefined ? false : bool('asOne', op.asOne)
  // asOne keeps all of it as one raw svg layer: for SVG too big to turn into layers
  let g: Layer
  let r: { removed: string[]; kept: string[]; assets: Record<string, Uint8Array> }
  if (asOne) {
    const one = importSvgAsOne(op.svg, name, { taken: d.taken })
    g = one.layer
    r = { ...one, assets: {} }
  } else {
    const many = importSvg(op.svg, name, { fonts: d.services.fonts, taken: d.taken })
    g = many.group
    r = many
  }
  roomForSvg(d, [g])
  Object.assign(d.assets, r.assets)
  shift(g, op.x === undefined ? 0 : coord('x', op.x) - g.x, op.y === undefined ? 0 : coord('y', op.y) - g.y)
  insert(board, g, op.parent, op.index)
  refit(board, new Set([g.id]))
  d.changes.push({ verb: `imported SVG as ${named(name)}`, names: [] })
  return { id: g.id, removed: r.removed, kept: r.kept }
}

// ---------- brushes ----------

function brushOp(d: Draft, op: AgentOp): unknown {
  const saved = d.design.brushes ?? []
  if (op.action === 'list') {
    type Row = {
      id: string; name: string; kind: string; builtIn: boolean; unknownKind?: true; bristle?: BristleSettings
      load?: { ridges: number; grooves: number }
    }
    // a bristle-curve brush lists its settings, the defaults filled in; a loaded brush its load
    const row = (def: BrushDef, builtIn: boolean): Row => {
      const { id, name, kind } = def
      const out: Row = kind === 'bristle-curve' ? { id, name, kind, builtIn, bristle: bristleSettings(def) } : { id, name, kind, builtIn }
      const load = brushLoad(def)
      if (load) out.load = { ridges: load.ridges, grooves: load.grooves }
      return out
    }
    const brushes = new Map<string, Row>(BUILTIN_BRUSHES.map(def => [def.id, row(def, true)]))
    for (const def of saved) {
      const { id, name, kind } = def
      const stock = BUILTIN_BRUSHES.find(b => b.id === id)
      brushes.set(id, def.unknownKind ? { id, name, kind, builtIn: false, unknownKind: true } : row(def, !!stock && sameBrush(stock, def)))
    }
    return { brushes: [...brushes.values()] }
  }
  if (op.action === 'add') {
    const def = checkBrush(op.def)
    if (typeof def === 'string') throw new OpError(def)
    const before = saved.length
    const id = brushIdFor(d.design, def, d.services)
    if (d.design.brushes!.length !== before) d.changes.push({ verb: `added brush ${named(def.name)}`, names: [] })
    return { id }
  }
  if (op.action !== 'remove' && op.action !== 'rename') throw new OpError('Choose brush add, remove, rename or list.')
  const id = str(op, 'id')
  const brush = saved.find(b => b.id === id)
  if (!brush) {
    if (BUILTIN_BRUSHES.some(b => b.id === id)) throw new OpError('Choose a brush saved in this design.')
    throw new OpError(`No brush "${id}".`)
  }
  if (op.action === 'rename') {
    if (brush.unknownKind) throw new OpError(`Brush "${id}" needs a newer gauzzaDocs.`)
    const stock = BUILTIN_BRUSHES.find(b => b.id === id)
    if (stock && sameBrush(stock, brush)) throw new OpError('Built-in brushes keep their names.')
    const def = checkBrush({ ...withoutMisplaced(brush), name: op.name })
    if (typeof def === 'string') throw new OpError(def)
    if (def.name !== brush.name) {
      d.changes.push({ verb: `renamed brush ${named(brush.name)}`, names: [] })
      brush.name = def.name
    }
  } else {
    const refs = new Set<string>()
    const roots = [...d.design.artboards.flatMap(a => a.layers), ...(d.design.components ?? []).flatMap(c => c.root ? [c.root] : [])]
    walk(roots, l => {
      if (refs.size < 20 && l.type === 'path' && l.brush === id) refs.add(l.id)
    })
    if (refs.size) throw new OpError(`Brush "${id}" is used by paths: ${[...refs].join(', ')}.`)
    d.design.brushes = saved.filter(b => b !== brush)
    if (!d.design.brushes.length) delete d.design.brushes
    d.changes.push({ verb: `removed brush ${named(brush.name)}`, names: [] })
  }
  return { id }
}

// ---------- components ----------

function componentOp(d: Draft, op: AgentOp): unknown {
  switch (op.action) {
    case 'create':
      return createComponent(d, op)
    case 'detach':
      return detachInstance(d, op)
    case 'rename': {
      const c = componentOf(d, op.component, true)
      const name = nameOf('name', op.name)
      assertOwnKitName(d.design, 'component', c.name)
      assertOwnKitName(d.design, 'component', name)
      if ((d.design.components ?? []).some(x => x !== c && x.name === name)) throw new OpError(`There's already a component named "${name}"`)
      c.name = name
      d.changes.push({ verb: `renamed component ${named(name)}`, names: [] })
      return { component: c.id }
    }
    case 'delete': {
      const c = componentOf(d, op.component, true)
      assertOwnKitName(d.design, 'component', c.name)
      const users: string[] = []
      const roots = [...d.design.artboards.flatMap(a => a.layers), ...(d.design.components ?? []).flatMap(x => (x.root ? [x.root] : []))]
      walk(roots, l => {
        if (l.type === 'instance' && l.component === c.id) users.push(l.id)
      })
      if (users.length) throw new OpError(`Instances use the component "${c.name}": ${upTo(users, 20)}. Delete or detach them first.`)
      if (d.design.artboards.some(a => a.diagrams?.some(x => x.nodeComponent === c.id || x.iconComponent === c.id))) {
        throw new OpError(`A diagram draws its nodes with the component "${c.name}".`)
      }
      d.design.components = d.design.components.filter(x => x !== c)
      d.changes.push({ verb: `deleted component ${named(c.name)}`, names: [] })
      return { component: c.id }
    }
    default:
      throw new OpError('component needs action: create, detach, rename or delete')
  }
}

/** The ids of the layers the board's diagrams are made of: each one's group, its nodes, containers and links. */
function diagramParts(board: Artboard): Set<string> {
  const ids = new Set<string>()
  for (const x of board.diagrams ?? []) {
    if (typeof x.layer === 'string') ids.add(x.layer)
    for (const part of [...(x.nodes ?? []), ...(x.links ?? []), ...(x.containers ?? [])]) if (typeof part?.layer === 'string') ids.add(part.layer)
  }
  return ids
}

/** The layers become a component and an instance of it takes their place, so the artboard looks the same. */
function createComponent(d: Draft, op: AgentOp): unknown {
  const { board, layers } = selection(d, op)
  const comps = (d.design.components ??= [])
  let name: string
  if (op.name === undefined) {
    let n = 1
    while (comps.some(c => c.name === `Component ${n}`)) n++
    name = `Component ${n}`
  } else {
    name = nameOf('name', op.name)
    assertOwnKitName(d.design, 'component', name)
    if (comps.some(c => c.name === name)) throw new OpError(`There's already a component named "${name}"`)
  }
  // a diagram's layers stay where its group keeps them
  const parts = diagramParts(board)
  for (const l of layers) {
    let bad: Layer | undefined
    walk([l], x => {
      if (!bad && parts.has(x.id)) bad = x
    })
    if (bad) throw new OpError(`"${bad.name}" is part of a diagram, so it can't become part of a component. Use tidy to change a diagram.`)
  }
  // what the component would take with it: connectors must join layers on the same side
  const inside = new Set<string>()
  walk(layers, l => inside.add(l.id))
  const cut: string[] = []
  walk(board.layers, l => {
    if (l.type !== 'connector') return
    const ends = [l.from?.layer, l.to?.layer].filter((x): x is string => typeof x === 'string')
    const within = inside.has(l.id)
    if (ends.some(e => inside.has(e) !== within)) cut.push(l.id)
  })
  if (cut.length) throw new OpError(`Connectors join these layers to others: ${upTo(cut, 20)}. Delete them first.`)
  const group = groupLayers(d, board, layers, name, 'Component')
  const at = locate(board, group.id)
  const id = newId(d.taken)
  comps.push({ id, name, root: group })
  const instance: Layer = {
    id: newId(d.taken), name, type: 'instance', visible: true, locked: false, opacity: 1, blend: 'normal', x: group.x, y: group.y,
    width: group.width, height: group.height, rotation: 0, scaleX: 1, scaleY: 1, component: id, overrides: {}
  }
  at.list.splice(at.index, 1, instance)
  d.changes.push({ verb: `made component ${named(name)}`, names: [] })
  return { component: id, id: instance.id }
}

/** An instance becomes a plain group of copies of its component's layers, with its overrides applied. */
function detachInstance(d: Draft, op: AgentOp): unknown {
  const board = boardOf(d, op)
  const inst = layerOn(board, op.layer)
  if (inst.type !== 'instance') throw new OpError(`"${inst.name}" isn't an instance`)
  const comp = componentOf(d, inst.component)
  if (!comp.root) throw new OpError(`The component "${comp.name}" has nothing in it`)
  if (diagramParts(board).has(inst.id)) throw new OpError(`"${inst.name}" is a node of a diagram, so it can't be detached. Use tidy to change a diagram.`)
  const attached: string[] = []
  walk(board.layers, l => {
    if (l.type === 'connector' && (l.from?.layer === inst.id || l.to?.layer === inst.id)) attached.push(l.id)
  })
  if (attached.length) throw new OpError(`Connectors are attached to ${inst.name}: ${attached.join(', ')}. Detach or delete them first.`)
  roomForSvg(d, [comp.root])
  const root = clone(comp.root) as GroupLayer
  const overrides = inst.overrides && typeof inst.overrides === 'object' ? inst.overrides : {}
  walk([root], l => {
    const o: Override | undefined = Object.hasOwn(overrides, l.id) ? overrides[l.id] : undefined
    if (!o) return
    if (o.fill !== undefined) {
      if (l.type === 'text') for (const r of l.runs) r.color = clone(o.fill)
      else l.fill = clone(o.fill)
    }
    if (o.stroke !== undefined) l.stroke = clone(o.stroke)
    if (typeof o.visible === 'boolean') l.visible = o.visible
    if (typeof o.asset === 'string' && (l.type === 'image' || l.type === 'paint')) l.asset = o.asset
    if (typeof o.d === 'string' && l.type === 'path') {
      // the path is its own shape now: no polygon or star to remake it from, and no inside or outside on an open one
      l.d = o.d
      delete l.shape
      if ((l.strokeAlign === 'inside' || l.strokeAlign === 'outside') && !closedPath(l.d)) delete l.strokeAlign
    }
    if (typeof o.text === 'string' && l.type === 'text') {
      l.runs = l.runs.slice(0, 1).map(r => ({ ...r, text: o.text as string }))
      delete l.glyphs
    }
  })
  freshIds(d, root)
  // the instance draws the root mapped onto its own box: scaled about the center, then moved to the instance's center
  const r = boxOf(comp.root)
  const b = boxOf(inst)
  const [rx, ry] = centerOf(r)
  const [bx, by] = centerOf(b)
  shift(root, bx - rx, by - ry)
  const sx = r.w ? b.w / r.w : 1
  const sy = r.h ? b.h / r.h : 1
  const plain =
    !fin(root.rotation, 0) && fin(root.scaleX, 1) === 1 && fin(root.scaleY, 1) === 1 && fin(root.opacity, 1) === 1 &&
    (!root.blend || root.blend === 'normal') && !shadowsOf(root).length && !fin(root.blur, 0) && !root.timing
  let group: GroupLayer
  if (plain) group = root
  else {
    const c = boxOf(root)
    group = {
      id: newId(d.taken), name: inst.name, type: 'group', visible: true, locked: false, opacity: 1, blend: 'normal', x: c.x, y: c.y,
      width: c.w, height: c.h, rotation: 0, scaleX: 1, scaleY: 1, children: [root]
    }
  }
  group.name = inst.name
  group.visible = inst.visible
  group.locked = inst.locked
  group.opacity = fin(inst.opacity, 1)
  group.blend = inst.blend ?? 'normal'
  group.rotation = fin(inst.rotation, 0)
  group.scaleX = sx * fin(inst.scaleX, 1)
  group.scaleY = sy * fin(inst.scaleY, 1)
  const shadows = shadowsOf(inst)
  if (shadows.length) storeShadows(group, shadows)
  if (fin(inst.blur, 0)) group.blur = inst.blur
  if (inst.timing) group.timing = inst.timing
  const at = locate(board, inst.id)
  at.list.splice(at.index, 1, group)
  if (at.parent) refit(board, new Set([at.parent.id]))
  d.changes.push({ verb: 'detached', names: [inst.name] })
  return { id: group.id }
}

// ---------- diagrams ----------

const NO_LAYOUT = "Diagram layout isn't available here. Run this with the gdocs command or in gauzzaDocs."
const ICON_LABEL_HINT = 'In lines, "icon <name>" at the end of a node always names an icon. For a label that ends that way, give the diagram as a JSON spec.'

/** What reading a spec throws, as an op's error. */
function asOp<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    throw e instanceof OpError ? e : new OpError(e instanceof Error ? e.message : String(e))
  }
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

async function diagramOp(d: Draft, op: AgentOp): Promise<unknown> {
  const board = boardOf(d, op)
  let spec: DiagramSpec
  if (op.text !== undefined) {
    if (typeof op.text !== 'string') throw new OpError('text must be text, one node, box or link per line')
    const text = op.text
    try {
      spec = asOp(() => checkSpec(parseDiagramText(text), op.name))
    } catch (e) {
      // a line's last two words "icon <word>" always name an icon: a label that ends that way needs the JSON spec
      if (/^Unknown icon /.test((e as Error).message)) throw new OpError(`${(e as Error).message} ${ICON_LABEL_HINT}`)
      throw e
    }
  } else if (op.spec !== undefined) spec = asOp(() => checkSpec(op.spec, op.name))
  else throw new OpError('diagram needs spec (JSON) or text')
  return drawDiagram(d, board, spec, diagramOn(board, spec.name) ? 'redrew' : 'drew')
}

async function tidyOp(d: Draft, op: AgentOp): Promise<unknown> {
  const board = boardOf(d, op)
  const all = board.diagrams ?? []
  const ref = op.diagram ?? op.name
  let rec: Diagram | undefined
  if (ref === undefined || ref === null || ref === '') {
    if (all.length !== 1) throw new OpError(all.length ? `Name the diagram to tidy: ${all.map(x => x.name).join(', ')}` : `No diagram on ${board.name}`)
    rec = all[0]
  } else {
    if (typeof ref !== 'string') throw new OpError('diagram must be the name of a diagram')
    rec = diagramOn(board, ref)
    if (!rec) throw new OpError(`No diagram "${ref}" on ${board.name}`)
  }
  if (op.unpin === true) for (const n of rec.nodes) if (n && typeof n === 'object') delete n.pinned
  const found = rec
  const now = specOf(d.design, board, found)
  if (!now.nodes.length) throw new OpError(`Every node of the diagram "${found.name}" was deleted. Draw it again with the diagram op.`)
  const spec = asOp(() => checkSpec(now, found.name))
  return drawDiagram(d, board, spec, 'tidied')
}

/**
 * Lays a checked spec out with services.layout (ELK, which runs in node only) and writes it onto the board: the
 * diagram's own layers, mapped from spec ids in the result, with a note when it runs past the artboard.
 */
async function drawDiagram(d: Draft, board: Artboard, spec: DiagramSpec, verb: 'drew' | 'redrew' | 'tidied'): Promise<unknown> {
  const layout = d.services.layout
  if (!layout) throw new OpError(NO_LAYOUT)
  const sizes = diagramSizes(d.design, board, spec, d.services.fonts)
  let laidOut: ElkGraph
  try {
    laidOut = await layout(diagramGraph(spec, sizes))
  } catch (e) {
    throw new OpError(`The diagram could not be laid out: ${e instanceof Error ? e.message : String(e)}`)
  }
  // a box larger than this is cut to it on reading, as the ops cut sizes
  const [lw, lh] = [fin(laidOut?.width, 0), fin(laidOut?.height, 0)]
  if (lw > MAX_SIZE || lh > MAX_SIZE) {
    throw new OpError(`That diagram would be ${fmt(lw, 0)}x${fmt(lh, 0)} px, and a diagram can be at most ${MAX_SIZE.toLocaleString('en-US')} px per side. Split it, or try another direction.`)
  }
  asOp(() => applyLayout(d.design, board.id, spec, laidOut, { taken: d.taken, sizes }))
  const rec = diagramOn(board, spec.name)!
  const group = rec.layer ? layerOn(board, rec.layer) : null
  if (group) refit(board, new Set([group.id]))
  const result: Record<string, unknown> = {
    id: rec.layer,
    nodes: Object.fromEntries(rec.nodes.map(n => [n.id, n.layer])),
    links: rec.links.map(k => k.layer),
    containers: Object.fromEntries(rec.containers.map(c => [c.id, c.layer]))
  }
  const notes: string[] = []
  if (group) {
    const b = boundsOf(group)
    const [W, H] = [fin(board.width, 0), fin(board.height, 0)]
    if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) {
      notes.push(`The diagram is ${fmt(b.w, 0)}x${fmt(b.h, 0)} px, so it runs past the artboard (${fmt(W, 0)}x${fmt(H, 0)}).`)
    }
  }
  // links the layout couldn't route (to a node placed by hand, or one moved out of its way) are drawn as elbows
  const index = layerIndex(board.layers)
  const elbows = rec.links.filter(k => {
    const c = index.get(k.layer)
    return c?.type === 'connector' && !c.points
  }).length
  if (elbows) {
    notes.push(`${elbows === 1 ? '1 link is' : `${elbows} links are`} drawn as plain elbows around nodes placed by hand, so ${elbows === 1 ? 'it' : 'they'} may cross a box.`)
  }
  if (notes.length) result.note = notes.join(' ')
  const boxes = spec.containers?.length ?? 0
  const counts = `${plural(spec.nodes.length, 'node', 'nodes')}, ${plural(boxes, 'box', 'boxes')}, ${plural(spec.links.length, 'link', 'links')}`
  d.changes.push({ verb: verb === 'tidied' ? `tidied diagram ${named(spec.name)}` : `${verb} diagram ${named(spec.name)} (${counts})`, names: [] })
  return result
}

/** Most ops one apply batch may hold. */
export const MAX_BATCH = 1000

async function applyOp(d: Draft, op: AgentOp): Promise<unknown> {
  if (!Array.isArray(op.ops)) throw new OpError('apply needs ops (a list of ops)')
  if (op.ops.length > MAX_BATCH) throw new OpError(`apply takes at most ${MAX_BATCH.toLocaleString('en-US')} ops at once; send the rest in another batch`)
  const results: unknown[] = []
  // The layer count is checked after each op, so a batch can't grow far past the limit (copying a group again and
  // again doubles it) before the check at its end. What the design held at the start plus a new id for every layer made
  // since bounds it for nothing; it's counted again only when that bound passes the limit. A copy is the one op that
  // multiplies what a design holds (a long text copied again and again), so after each one every limit is checked.
  const start = d.origin ? layerCountKept(d.origin) : layerCount(d.design)
  let known = start
  let minted = d.taken.size
  const copies = op.ops.some(o => !!o && typeof o === 'object' && (o as AgentOp).op === 'duplicate')
  const before = copies ? limitsOf(d.design) : undefined
  // set, delete and move leave their groups to be fitted once for the batch (refitSoon)
  d.refits = new Map()
  try {
    for (let i = 0; i < op.ops.length; i++) {
      const sub = op.ops[i] as AgentOp
      try {
        if (!sub || typeof sub !== 'object' || Array.isArray(sub) || typeof sub.op !== 'string') throw new OpError('each op needs an op name')
        if (sub.op === 'apply') throw new OpError("apply can't hold another apply")
        // only set, delete and move run with groups left to fit
        if (sub.op !== 'set' && sub.op !== 'delete' && sub.op !== 'move') refitDue(d)
        // the batch's artboard is each op's default
        const made = freshInOf(d.design)
        results.push(await runOp(d, op.artboard !== undefined && sub.artboard === undefined ? { ...sub, artboard: op.artboard } : sub))
        // the index follows what writes do through the draft; an op other than add that put layers it made into the design
        // may have gone on writing to them directly, out of its sight
        if (sub.op !== 'add' && freshInOf(d.design) !== made) forgetIndexes()
        if (known + d.taken.size - minted > MAX_LAYERS) {
          known = layerCount(d.design)
          minted = d.taken.size
          if (known > MAX_LAYERS && known > start) throw new OpError(`That would leave a design that can't be opened: ${LIMIT.layers}.`)
        }
        if (before && sub.op === 'duplicate') {
          const past = pastLimit(d.design, before)
          if (past) throw new OpError(refusal(past))
        }
      } catch (e) {
        throw new OpError(`op ${i + 1}: ${(e as Error).message}`)
      }
    }
    // fitted before anything reads the design: the batch's result and its limits (a failed batch keeps nothing)
    refitDue(d)
  } finally {
    d.refits = undefined
  }
  return { results }
}
