import { useLayoutEffect, useRef } from 'react'
import type { Box } from '../../../shared/design/geometry'
import type { BoardParts } from '../../../shared/design/render'
import { type PatchStep, planPatch } from './boardPatch'
import { cullParts } from './cull'

interface Props {
  parts: BoardParts
  className: string
  /** the drawing's RenderOptions.idPrefix: a layer's element is <idPrefix>l-<key> */
  idPrefix?: string
  artboard?: string
  /** the canvas's scroll container and the zoom: layers outside what it shows are drawn as empty placeholders */
  scroller?: React.RefObject<HTMLElement | null>
  zoom?: number
}

declare global {
  interface Window {
    /** How many times a BoardSvg drew its whole artboard (the first drawing included), read by the paint benchmark. */
    __gdBoardRebuilds?: number
  }
}

/** Layers this far (half the view's larger side) beyond the view stay drawn, so a short scroll shows no gaps. */
const marginOf = (v: Box): number => Math.max(v.w, v.h) / 2

/**
 * One artboard's drawing, kept as one <svg> whose changed layers alone are swapped (planPatch), so an edit costs about
 * the same however many layers there are. A new opening or background, or anything not where the patch expects it,
 * draws the whole artboard again. Our own renderer's output: every value in it is escaped, and svg layers are drawn as
 * images. With a scroller, layers outside the view are placeholders, re-planned once scrolling or zooming has moved the
 * view by a quarter of the margin.
 */
export function BoardSvg({ parts, className, idPrefix = '', artboard, scroller, zoom = 1 }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const shown = useRef<BoardParts | null>(null)
  const latest = useRef(parts)
  const viewed = useRef<Box | null>(null)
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
    const svg = el.firstElementChild
    if (prev && svg && prev.open === next.open && prev.background === next.background) {
      try {
        patch(svg, svg, planPatch(prev.layers, next.layers), idPrefix)
        return
      } catch {
        // not as the last drawing left it: drawn whole below
      }
    }
    el.innerHTML = next.open + next.background + next.layers.map(l => l.html).join('') + next.close
    // counted for scripts/bench-design-paint.mjs: a patch that keeps failing shows up as many whole drawings
    window.__gdBoardRebuilds = (window.__gdBoardRebuilds ?? 0) + 1
  }

  useLayoutEffect(() => {
    draw(parts, measure())
  }, [parts, idPrefix, zoom, scroller])

  useLayoutEffect(() => {
    const sc = scroller?.current
    if (!sc) return
    let frame = 0
    const moved = (): void => {
      frame = 0
      const v = measure()
      const w = viewed.current
      if (!v || !w) return void (v !== w && draw(latest.current, v))
      const q = marginOf(v) / 4
      if (Math.abs(v.x - w.x) > q || Math.abs(v.y - w.y) > q || Math.abs(v.w - w.w) > q || Math.abs(v.h - w.h) > q) draw(latest.current, v)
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
