import { useLayoutEffect, useRef } from 'react'
import { type Box, union } from '../../../shared/design/geometry'
import type { BoardParts, LayerPart } from '../../../shared/design/render'
import { type PatchStep, planPatch } from './boardPatch'
import { cullParts, marginOf, viewMoved } from './cull'
import { splitForDrag } from './dragLayers'
import { BitmapTiles, type Paint } from './bitmapTiles'

interface Props {
  parts: BoardParts
  className: string
  /** the drawing's RenderOptions.idPrefix: a layer's element is <idPrefix>l-<key> */
  idPrefix?: string
  artboard?: string
  /** the canvas's scroll container and the zoom: layers outside what it shows are drawn as empty placeholders */
  scroller?: React.RefObject<HTMLElement | null>
  zoom?: number
  /**
   * The keys of the layers a drag or a pen preview is changing (the same set for the whole drag; a pen's new layer may
   * be put in it as it comes). While it's given, on an artboard of DRAG_SPLIT_MIN layers or more, the board keeps still
   * and only those layers are drawn again (see BoardSvg).
   */
  moving?: ReadonlySet<string> | null
  /**
   * Draws an area of the artboard to pixels off this window (lib boardPaint). Given, an artboard of DRAG_SPLIT_MIN layers
   * or more is shown as bitmap tiles drawn with it (BitmapTiles), the live SVG kept hidden under them.
   */
  paint?: Paint
}

/**
 * Below this many layers a drag patches the board as any edit does, and the board shows as live SVG: it paints quickly
 * enough. From it on, the board shows as bitmap tiles when it can (see paint).
 */
export const DRAG_SPLIT_MIN = 500

/** How long a board shows its live SVG after the painter failed, before bitmap tiles are tried again. */
const PAINT_RETRY_MS = 60_000

/** The artboard's size from the drawing's opening (its viewBox from 0 0), or null. */
function boardSize(open: string): { width: number; height: number } | null {
  const m = /viewBox="0 0 ([0-9.eE+-]+) ([0-9.eE+-]+)"/.exec(open.slice(0, open.indexOf('>') + 1))
  const width = m ? Number(m[1]) : NaN
  const height = m ? Number(m[2]) : NaN
  return width > 0 && height > 0 ? { width, height } : null
}

/** Whether the parts hold at least `n` layers, through their groups (counted only as far as `n`). */
function atLeast(ps: LayerPart[], n: number): boolean {
  let left = n
  const count = (list: LayerPart[]): boolean => {
    for (const p of list) if (--left <= 0 || (p.children && count(p.children))) return true
    return false
  }
  return n <= 0 || count(ps)
}

/** A drag under way on a large artboard: the layers taken off the board, and the SVGs drawn over it. */
interface Drag {
  keys: ReadonlySet<string>
  zoom: number
  /** each element taken off the board and where it was, in drawing order */
  lifted: { el: Element; parent: Node; next: Node | null }[]
  /** the moving layers, and what they show now */
  over: Element
  drawn: string
  /** the layers drawn after the first moving one, over it (null when there are none) */
  above: Element | null
  /** a picture of what lies under the moving layers where they were, over them on the board (see startDrag) */
  under: HTMLImageElement | null
  url: string | null
  /** whether the moving layers' ids are changed in their sheet: they're still on the board too, where they were */
  rename: boolean
  /** on a bitmap board: what lies under the moving layers and over them, as bitmaps (BitmapTiles.startDrag) */
  bits?: HTMLElement[]
}

/** The moving layers' area on the artboard (where they draw, effects included); null when one's isn't known. */
function movingArea(pieces: LayerPart[], keys: ReadonlySet<string>): Box | null {
  let box: Box | null = null
  const add = (p: LayerPart): boolean => {
    // a piece of a group holding a moving layer: its layers; anything else moves whole
    if (!keys.has(p.key) && p.children?.length) return p.children.every(add)
    if (!p.box) return false
    box = box ? union(box, p.box) : p.box
    return true
  }
  return pieces.every(add) ? box : null
}

declare global {
  interface Window {
    /** How many times a BoardSvg drew its whole artboard (the first drawing included), read by the paint benchmark. */
    __gdBoardRebuilds?: number
  }
}

/**
 * One artboard's drawing, kept as one <svg> whose changed layers alone are swapped (planPatch), so an edit costs about
 * the same however many layers there are. A new opening or background, or anything not where the patch expects it,
 * draws the whole artboard again. Our own renderer's output: every value in it is escaped, and svg layers are drawn as
 * images. With a scroller, layers outside the view are placeholders, re-planned once scrolling or zooming has moved the
 * view by a quarter of the margin.
 */
export function BoardSvg({ parts, className, idPrefix = '', artboard, scroller, zoom = 1, moving, paint }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const shown = useRef<BoardParts | null>(null)
  const latest = useRef(parts)
  const viewed = useRef<Box | null>(null)
  const drag = useRef<Drag | null>(null)
  /** a bitmap board's tiles, and whether the live SVG was on screen before them */
  const tiles = useRef<BitmapTiles | null>(null)
  const liveShown = useRef(false)
  /** when the painter last failed for good (the bitmap is given up for PAINT_RETRY_MS) */
  const paintDown = useRef(0)
  /** a drag over a bitmap board that has ended, its sheets kept until the tiles show where it ended: their removal */
  const ending = useRef<(() => void) | null>(null)
  latest.current = parts

  /** What the scroller shows, in this artboard's coordinates; null when it can't be told (then nothing is culled). */
  const measure = (): Box | null => {
    const el = host.current
    const sc = scroller?.current
    if (!el || !sc || !sc.clientWidth || !sc.clientHeight || !(zoom > 0)) return null
    const a = el.getBoundingClientRect()
    const s = sc.getBoundingClientRect()
    return { x: (s.left - a.left) / zoom, y: (s.top - a.top) / zoom, w: sc.clientWidth / zoom, h: sc.clientHeight / zoom }
  }

  const draw = (raw: BoardParts, view: Box | null): void => {
    const el = host.current
    if (!el) return
    viewed.current = view
    const next = view ? { ...raw, layers: cullParts(raw.layers, view, marginOf(view), idPrefix) } : raw
    const prev = shown.current
    shown.current = next
    if (prev === next) return
    const svg = boardOf(el)
    if (prev && svg && prev.open === next.open && prev.background === next.background) {
      try {
        patch(svg, svg, planPatch(prev.layers, next.layers), idPrefix)
        return
      } catch {
        // not as the last drawing left it: drawn whole below
      }
    }
    // the board's own SVG only: a bitmap board's tiles and a drag's sheets beside it stay
    const whole = next.open + next.background + next.layers.map(l => l.html).join('') + next.close
    if (!svg && el.childElementCount === 0) el.innerHTML = whole
    else {
      parser ??= document.createElement('template')
      parser.innerHTML = whole
      const fresh = parser.content.firstElementChild!
      if (svg) svg.replaceWith(fresh)
      else el.prepend(fresh)
    }
    // counted for scripts/bench-design-paint.mjs: a patch that keeps failing shows up as many whole drawings
    window.__gdBoardRebuilds = (window.__gdBoardRebuilds ?? 0) + 1
  }

  /**
   * A large artboard (DRAG_SPLIT_MIN layers or more, with `paint`) shows as bitmap tiles: they're made, told of the
   * drawing and the view, and the live SVG is hidden, at once on a first drawing, else once the tiles show the view (so
   * the board never goes blank). A smaller one, or a new size, goes back to the live SVG (or to new tiles).
   */
  const bitmap = (raw: BoardParts, view: Box | null): void => {
    const el = host.current
    if (!el) return
    const down = Date.now() - paintDown.current < PAINT_RETRY_MS
    const size = paint && !down && atLeast(raw.layers, DRAG_SPLIT_MIN) ? boardSize(raw.open) : null
    let t = tiles.current
    if (t && (!size || t.board.width !== size.width || t.board.height !== size.height)) {
      ending.current?.()
      t.dispose()
      tiles.current = t = null
      el.classList.remove('de-bitmap')
    }
    if (size && paint) {
      if (!t) {
        const made: BitmapTiles = new BitmapTiles(size, raw, paint, {
          drawn: () => {
            if (tiles.current === made && !el.classList.contains('de-bitmap') && made.coverage().shown) el.classList.add('de-bitmap')
          },
          // the painter is gone or hung: the live SVG shows again (slow to paint, but never stale), for a while. A drag
          // over the tiles ends at once, its moving layers drawn on the board where they are now (the next drawing in
          // the drag splits the live board for it, as on any board shown live)
          failed: () => {
            if (tiles.current !== made) return
            paintDown.current = Date.now()
            ending.current?.()
            const d = drag.current
            if (d?.bits) {
              drag.current = null
              d.over.remove()
              for (const b of d.bits) b.remove()
            }
            made.dispose()
            tiles.current = null
            el.classList.remove('de-bitmap')
            liveShown.current = true
            if (d?.bits) draw(latest.current, measure())
          }
        })
        t = tiles.current = made
        el.append(made.el)
        if (!liveShown.current) el.classList.add('de-bitmap')
      } else t.setParts(raw)
      t.setView(view, zoom, window.devicePixelRatio || 1)
    }
    liveShown.current = !el.classList.contains('de-bitmap')
  }

  /**
   * The drag starts: the moving layers, and every layer drawn after the first of them, are taken off the board (each
   * element kept to go back), and the layers above are drawn in an SVG of their own over the moving ones. From then on
   * the board's own SVG never changes, so the browser keeps its pixels (at the screen's resolution) and paints only the
   * moving layers each frame. Nothing is taken off (the drag patches the board as before) on a small artboard, or when
   * the board isn't as the last drawing left it.
   */
  const startDrag = (keys: ReadonlySet<string>): void => {
    ending.current?.()
    const el = host.current
    const svg = el && boardOf(el)
    const prev = shown.current
    if (!el || !svg || !prev || !atLeast(prev.layers, DRAG_SPLIT_MIN)) return
    if (tiles.current) return startBitmapDrag(keys, svg, prev)
    const split = splitForDrag(prev.layers, keys)
    const under = underPicture(prev, split.below, movingArea(split.moving, keys))
    // with a picture of what's under them, the moving layers stay on the board, covered by it
    const staying = new Set<string>()
    if (under) for (const p of split.moving) walkWhole(p, keys, k => staying.add(k))
    const lifted: Drag['lifted'] = []
    try {
      for (const key of split.lifted) {
        if (staying.has(key)) continue
        const l = find(svg, `${idPrefix}l-${key}`)
        lifted.push({ el: l, parent: l.parentNode!, next: l.nextSibling })
        l.remove()
      }
    } catch {
      for (const l of lifted.reverse()) l.parent.insertBefore(l.el, l.next)
      return
    }
    // the svg's own opening (its size and view), without the definitions the board holds
    const tag = prev.open.slice(0, prev.open.indexOf('>') + 1)
    const sheet = (html: string): Element => {
      parser ??= document.createElement('template')
      parser.innerHTML = tag + html + '</svg>'
      const s = parser.content.firstElementChild!
      s.classList.add('de-drag')
      s.setAttribute('aria-hidden', 'true')
      // before the board (drawn over it all the same): what's looked for by its name is found moving
      svg.before(s)
      return s
    }
    let img: HTMLImageElement | null = null
    let url: string | null = null
    if (under) {
      // shown once it's drawn: until then the moving layers still show where they were too
      img = document.createElement('img')
      img.className = 'de-drag'
      img.alt = ''
      Object.assign(img.style, { left: `${under.x * zoom}px`, top: `${under.y * zoom}px`, width: `${under.w * zoom}px`, height: `${under.h * zoom}px` })
      url = URL.createObjectURL(new Blob([under.svg], { type: 'image/svg+xml' }))
      img.src = url
    }
    const over = sheet('')
    if (img) {
      const shownImg = img
      shownImg.decode().then(() => {
        if (drag.current?.under === shownImg) over.before(shownImg)
      }, () => {})
    }
    const above = split.above.length ? sheet(split.above.map(p => p.html).join('')) : null
    drag.current = { keys, zoom, lifted, over, drawn: '', above, under: img, url, rename: !!under }
  }

  /**
   * A drag over a bitmap board: nothing is taken off the board. Bitmaps of what lies under the moving layers and over
   * them come from the tiles (BitmapTiles.startDrag), the moving layers draw live in a sheet between them.
   */
  const startBitmapDrag = (keys: ReadonlySet<string>, svg: Element, prev: BoardParts): void => {
    const t = tiles.current!
    const split = splitForDrag(t.drawing.layers, keys)
    const bits = t.startDrag(split, movingArea(split.moving, keys))
    parser ??= document.createElement('template')
    parser.innerHTML = prev.open.slice(0, prev.open.indexOf('>') + 1) + '</svg>'
    const over = parser.content.firstElementChild!
    over.classList.add('de-drag')
    over.setAttribute('aria-hidden', 'true')
    // in drawing order, before the board (over it all the same): under them, the moving layers, over them
    svg.before(bits.below, over, bits.above)
    drag.current = { keys, zoom, lifted: [], over, drawn: '', above: null, under: null, url: null, rename: true, bits: [bits.below, bits.above] }
  }

  /**
   * What lies under the moving layers where they were, without them, as an SVG picture of just that area (the layers
   * outside it left out), at the screen's resolution: so the board itself needn't change at all when a drag starts
   * (painting even part of it again can take the browser long with many filtered strokes). Null when it can't stand in
   * for the board: no area, a see-through artboard (the moving layers would show through), or pictures in the area
   * (an SVG drawn as an image loads none).
   */
  const underPicture = (prev: BoardParts, below: LayerPart[], area: Box | null): (Box & { svg: string }) | null => {
    if (!area || !prev.background || !(zoom > 0)) return null
    // on whole device pixels, a pixel wider each way for the moving layers' edges
    const k = zoom * (window.devicePixelRatio || 1)
    const x = Math.floor(area.x * k - 1) / k
    const y = Math.floor(area.y * k - 1) / k
    const w = Math.ceil((area.x + area.w) * k + 1) / k - x
    const h = Math.ceil((area.y + area.h) * k + 1) / k - y
    if (!(w > 0 && h > 0) || w * h * k * k > 4096 * 4096) return null
    const view = { x, y, w, h }
    const body = prev.background + cullParts(below, view, 0, idPrefix).map(p => p.html).join('')
    if (body.includes('<image')) return null
    const at = prev.open.indexOf('>') + 1
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w * zoom}" height="${h * zoom}" ` +
      `viewBox="${x} ${y} ${w} ${h}">${prev.open.slice(at)}${body}</svg>`
    return { ...view, svg }
  }

  /** The moving layers as `raw` draws them, in their sheet (over a bitmap board, the tiles told where they are). */
  const drawMoving = (raw: BoardParts): void => {
    const d = drag.current!
    const moving = splitForDrag(raw.layers, d.keys).moving
    const html = moving.map(p => p.html).join('')
    if (html === d.drawn) return
    if (d.bits) tiles.current?.dragAt(movingArea(moving, d.keys))
    // ids (and what refers to them) of their own, so a definition looked up by id is the moving layer's, not the board's
    d.over.innerHTML = d.rename && idPrefix ? html.replace(movedIds(idPrefix), `$1${idPrefix}d-`) : html
    d.drawn = html
  }

  /**
   * The drag ends: the sheets go and the board's elements go back where they were, as the last drawing left them. Over
   * a bitmap board the sheets stay until the tiles in view that waited then are drawn, a second at most (BitmapTiles
   * endDrag; a new drag or a new board ends it sooner).
   */
  const endDrag = (): void => {
    const d = drag.current
    if (!d) return
    drag.current = null
    const finish = (): void => {
      d.over.remove()
      d.above?.remove()
      d.under?.remove()
      for (const b of d.bits ?? []) b.remove()
      if (d.url) URL.revokeObjectURL(d.url)
      for (const l of [...d.lifted].reverse()) l.parent.insertBefore(l.el, l.next)
    }
    const t = tiles.current
    if (!d.bits || !t) return finish()
    const now = (): void => {
      if (ending.current === now) ending.current = null
      finish()
      t.endDragNow()
    }
    ending.current = now
    void t.endDrag().then(() => {
      if (ending.current === now) now()
    })
  }

  useLayoutEffect(() => {
    const d = drag.current
    if (d && (d.keys !== moving || d.zoom !== zoom)) endDrag()
    if (moving && !drag.current && moving !== d?.keys) startDrag(moving)
    if (drag.current) {
      drawMoving(parts)
      tiles.current?.setParts(parts)
    } else {
      const v = measure()
      draw(parts, v)
      bitmap(parts, v)
    }
  }, [parts, idPrefix, zoom, scroller, moving, paint])

  useLayoutEffect(() => () => {
    ending.current?.()
    tiles.current?.dispose()
    tiles.current = null
  }, [])

  useLayoutEffect(() => {
    const sc = scroller?.current
    if (!sc) return
    let frame = 0
    const moved = (): void => {
      frame = 0
      const v = measure()
      tiles.current?.setView(v, zoom, window.devicePixelRatio || 1)
      if (!viewMoved(v, viewed.current)) return
      const d = drag.current
      // over a bitmap board a drag takes nothing off the board: the hidden board is drawn for the new view as it is
      if (!d || d.bits) return draw(latest.current, v)
      // in a drag: the board is drawn for the new view (its layers back first, then culled again with the drag's
      // latest drawing), and the drag split again over it, so layers scrolled into view show while it goes on
      const keys = d.keys
      endDrag()
      draw(latest.current, v)
      startDrag(keys)
      if (drag.current) drawMoving(latest.current)
    }
    const ask = (): void => {
      if (!frame) frame = requestAnimationFrame(moved)
    }
    sc.addEventListener('scroll', ask, { passive: true })
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(ask)
    watch?.observe(sc)
    return () => {
      sc.removeEventListener('scroll', ask)
      watch?.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [scroller, zoom, idPrefix])
  return <div ref={host} className={className} data-artboard={artboard} />
}

/** An id with the drawing's prefix, where it's given or referred to (id="…", url(#…), href="#…"). */
const movedIds = (prefix: string): RegExp => new RegExp(`(id="|#)${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g')

/** The keys of the layers that move whole in a moving piece (inside the pieces of groups holding them). */
function walkWhole(p: LayerPart, keys: ReadonlySet<string>, f: (key: string) => void): void {
  if (!keys.has(p.key) && p.children?.length) for (const k of p.children) walkWhole(k, keys, f)
  else f(p.key)
}

/** The board's own SVG in its host (a drag's sheets, also SVGs, come before it). */
const boardOf = (host: Element): Element | null => host.querySelector(':scope > svg:not(.de-drag)')

let parser: HTMLTemplateElement | null = null
/** One layer's element from its markup, parsed inside an <svg> so it's an SVG element. */
function parse(html: string): Element {
  parser ??= document.createElement('template')
  parser.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg">${html}</svg>`
  const el = parser.content.firstElementChild?.firstElementChild
  if (!el || el.nextSibling) throw new Error('A layer is not one element.')
  return el
}

/** A layer's element in this drawing; throws when it isn't there. */
function find(svg: Element, id: string): Element {
  const el = document.getElementById(id)
  if (el && svg.contains(el)) return el
  const found = svg.querySelector(`[id="${CSS.escape(id)}"]`)
  if (!found) throw new Error(`No element ${id}.`)
  return found
}

/**
 * Applies one list of siblings' steps inside `parent`: removes first, then the new order, each insert going after the
 * element placed before it, or before the first that stays, or at the end (layers are their element's last children).
 * A kept element is looked up only when an insert goes after it, so unchanged layers cost nothing here.
 */
function patch(svg: Element, parent: Element, steps: PatchStep[], prefix: string): void {
  const at = (key: string): Element => {
    const el = find(svg, `${prefix}l-${key}`)
    if (el.parentElement !== parent) throw new Error(`${key} is not where it was.`)
    return el
  }
  for (const s of steps) if (s.kind === 'remove') at(s.key).remove()
  // the element placed last, or the key of a kept one not looked up yet
  let last: Element | string | null = null
  for (const s of steps) {
    if (s.kind === 'remove' || s.kind === 'keep') {
      if (s.kind === 'keep') last = s.key
      continue
    }
    if (s.kind === 'insert') {
      const el = parse(s.html!)
      if (last !== null) (typeof last === 'string' ? at(last) : last).after(el)
      else {
        const stays = steps.find(t => t.kind !== 'remove' && t.kind !== 'insert')
        if (stays) at(stays.key).before(el)
        else parent.append(el)
      }
      last = el
    } else if (s.kind === 'replace') {
      const fresh = parse(s.html!)
      at(s.key).replaceWith(fresh)
      last = fresh
    } else {
      descend(svg, at(s.key), s.steps!, prefix)
      last = s.key
    }
  }
}

/** A group's layers patched inside the element that holds them: the parent of one drawn before, within the group's. */
function descend(svg: Element, group: Element, steps: PatchStep[], prefix: string): void {
  const before = steps.find(s => s.kind !== 'insert')
  if (!before) throw new Error('No layer of the group was drawn before.')
  const parent = find(svg, `${prefix}l-${before.key}`).parentElement
  if (!parent || !group.contains(parent)) throw new Error('A group layer is not in its group.')
  patch(svg, parent, steps, prefix)
}
