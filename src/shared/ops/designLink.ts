import { BUILTIN_BRUSHES } from '../design/brushes'
import { clone } from '../design/draft'
import { fin } from '../design/geometry'
import { newId, walk } from '../design/model'
import type { Artboard, BoardLink, BrushDef, Component, Design, DesignFile, Layer, Paint } from '../design/types'
import { assetRefs } from '../design/validate'
import { refit } from './designLayers'
import { copiesFor } from './designPaste'
import { OpError } from './types'

// Linked artboards: an artboard kept the same as one in another design, whichever of the two is changed. The artboard
// holding the link (Artboard.link) remembers what both looked like when they last matched (`here`, `there`), so which
// side changed since is plain. Its layers can also be a component's (Artboard.feeds), so every instance follows.

// ---------- what an artboard shows, the same in any design ----------

type Parts = Pick<Design, 'components' | 'styles' | 'brushes'>

/** Plain data with its keys in order, so equal things read the same whatever order they were written in. */
function ordered(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(ordered)
  if (!v || typeof v !== 'object') return v
  const o = v as Record<string, unknown>
  return Object.fromEntries(Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => [k, ordered(o[k])]))
}

const plainPaint = (d: Parts, p: Paint | null | undefined): unknown => {
  if (p?.type !== 'style') return p
  const color = d.styles.colors.find(c => c.name === p.ref)?.color
  return color === undefined ? p : { type: 'color', color }
}

/** Layers without what differs between two designs showing the same: ids, style names, where a font file is packed. */
function plainLayers(d: Parts, layers: Layer[], within: string[] = []): unknown[] {
  const places = new Map<string, number>()
  walk(layers, l => void places.set(l.id, places.size))
  const one = (l: Layer): unknown => {
    const { id: _id, ...rest } = l as Layer & Record<string, unknown>
    const out: Record<string, unknown> = { ...rest }
    if (l.fill) out.fill = plainPaint(d, l.fill)
    if (l.stroke) out.stroke = plainPaint(d, l.stroke)
    if (l.type === 'group') out.children = l.children.map(one)
    else if (l.type === 'text') {
      out.runs = l.runs.map(r => {
        const { asset: _asset, ...font } = r.font
        return { ...r, font, ...(r.color ? { color: plainPaint(d, r.color) } : {}) }
      })
      for (const k of ['outlines', 'glyphs', 'missingFont']) delete out[k]
    } else if (l.type === 'path' && l.brush) {
      const def = d.brushes?.find(b => b.id === l.brush) ?? BUILTIN_BRUSHES.find(b => b.id === l.brush)
      if (def) {
        const { id: _brush, name: _name, ...look } = def as BrushDef
        out.brush = look
      }
    } else if (l.type === 'connector') {
      out.from = { ...l.from, layer: places.get(l.from.layer) ?? -1 }
      out.to = { ...l.to, layer: places.get(l.to.layer) ?? -1 }
      // worked out from what it joins
      for (const k of ['x', 'y', 'width', 'height', 'points']) delete out[k]
    } else if (l.type === 'instance') {
      const c = d.components.find(x => x.id === l.component)
      if (c && !within.includes(c.id)) {
        const parts = new Map<string, number>()
        walk([c.root], x => void parts.set(x.id, parts.size))
        out.component = plainLayers(d, [c.root], [...within, c.id])
        out.overrides = Object.fromEntries(Object.entries(l.overrides).map(([id, o]) => [parts.get(id) ?? id, {
          ...o, ...(o.fill ? { fill: plainPaint(d, o.fill) } : {}), ...(o.stroke ? { stroke: plainPaint(d, o.stroke) } : {})
        }]))
      }
    }
    return out
  }
  return layers.map(one)
}

/** 64 bits of a text as 16 hex digits (two 32-bit mixes). */
function hashOf(text: string): string {
  let a = 0xdeadbeef
  let b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (b >>> 0).toString(16).padStart(8, '0') + (a >>> 0).toString(16).padStart(8, '0')
}

/** What an artboard shows (size, background and layers), as a hash two linked artboards share while they match. */
export function boardHash(d: Parts, b: Artboard): string {
  return hashOf(JSON.stringify(ordered([b.width, b.height, plainPaint(d, b.background), plainLayers(d, b.layers)])))
}

const componentText = (d: Parts, c: Component): string => JSON.stringify(ordered(plainLayers(d, [c.root], [c.id])))

// ---------- sending an artboard over ----------

/** A design of only `board`, with what it draws with: what goes to the other side. */
export function boardAlone(file: DesignFile, board: Artboard): DesignFile {
  const { reference: _reference, link: _link, feeds: _feeds, ...rest } = board
  const design: Design = { ...file.design, artboards: [rest] }
  const assets: DesignFile['assets'] = {}
  for (const ref of assetRefs(design)) if (file.assets[ref]) assets[ref] = file.assets[ref]
  return { design, assets }
}

interface Target { design: Design; assets: Record<string, Uint8Array>; taken: Set<string> }

/** The refusal when the other side changed since it was last looked at: the editor looks again. */
export const LINK_MOVED = 'The linked artboard changed meanwhile.'

/**
 * Makes `board` show what the one artboard of `source` does. Layers keep their ids across the link (a layer whose id is
 * used elsewhere in this design gets one made from it, undone on the way back), so comments, overrides and the selection
 * stay on them, and what didn't change is left as it was, named colors included.
 */
export function receiveBoard(d: Target, board: Artboard, source: DesignFile): void {
  const from = source.design.artboards[0]
  if (!from) throw new OpError('There is no artboard to link to.')
  const own = new Map<string, Layer>()
  walk(board.layers, l => void own.set(l.id, clone(l)))
  const used = new Set<string>()
  const elsewhere = (id: string): boolean => d.taken.has(id) && !own.has(id)
  const idFor = (id: string): string => {
    const back = id.startsWith(`${from.id}-`) ? id.slice(from.id.length + 1) : id
    const free = [back, id, `${board.id}-${id}`].find(x => x && x.length <= 64 && !elsewhere(x) && !used.has(x)) ?? newId(d.taken)
    used.add(free)
    d.taken.add(free)
    return free
  }
  const sameComponent = (c: Component): Component | undefined => {
    const text = componentText(source.design, c)
    return d.design.components.find(x => componentText(d.design, x) === text)
  }
  const layers = from.layers.length ? copiesFor(d, source, from.layers, () => false, { idFor, sameComponent, exactColors: true }) : []
  // a paint that looks as it did keeps how this design says it (a color style's name)
  const look = (p: Paint | null | undefined) => JSON.stringify(ordered(plainPaint(d.design, p)))
  const keep = <P extends Paint | null | undefined>(was: P, now: P): P => (was && look(was) === look(now) ? was : now)
  walk(layers, l => {
    const was = own.get(l.id)
    if (was?.type !== l.type) return
    if (l.fill) l.fill = keep(was.fill, l.fill)
    if (l.stroke) l.stroke = keep(was.stroke, l.stroke)
    if (l.type === 'text' && was.type === 'text') l.runs.forEach((r, i) => { if (r.color) r.color = keep(was.runs[i]?.color, r.color) })
  })
  board.width = from.width
  board.height = from.height
  board.background = keep(board.background, clone(plainPaint(source.design, from.background)) as Artboard['background'])
  board.layers = layers
}

export function checkLink(v: unknown): BoardLink {
  const l = v as BoardLink | undefined
  for (const k of ['path', 'artboard', 'name'] as const) if (typeof l?.[k] !== 'string' || !l[k]) throw new OpError(`A link needs ${k}.`)
  return { path: l!.path, artboard: l!.artboard, name: l!.name, here: '', there: '' }
}

/** Undo and redo bring back an artboard, never what its link last matched: so undoing a change undoes it on both sides. */
export function carryLinks(now: Design, restored: Design): Design {
  const links = new Map(now.artboards.map(b => [b.id, b.link]))
  let changed = false
  const artboards = restored.artboards.map(b => {
    const link = links.get(b.id)
    if (!b.link || !link || link.path !== b.link.path || link.artboard !== b.link.artboard || (link.here === b.link.here && link.there === b.link.there)) return b
    changed = true
    return { ...b, link }
  })
  return changed ? { ...restored, artboards } : restored
}

// ---------- the component a linked artboard's layers are ----------

const frameId = (c: Component): string => `${c.id}-frame`
const WHITE = /^#ffffff(ff)?$/i

/** Whether drawing these layers would draw component `id`. */
function draws(d: Design, layers: Layer[], id: string, seen = new Set<string>()): boolean {
  let found = false
  walk(layers, l => {
    if (found || l.type !== 'instance') return
    if (l.component === id) found = true
    else if (!seen.has(l.component)) {
      seen.add(l.component)
      const c = d.components.find(x => x.id === l.component)
      if (c && draws(d, [c.root], id, seen)) found = true
    }
  })
  return found
}

/** Whether a layer's box has the shape (width to height) of w x h. */
const shaped = (l: Layer, w: number, h: number): boolean => Math.abs(l.width * h - l.height * w) <= 1e-4 * Math.abs(l.height * w)

interface Part { type: string; path: string[]; /** neither it nor a group it's in is hidden */ shown: boolean }

/** Each part of a component by id, with the names on the way to it, its own first. */
function partNames(root: Layer): Map<string, Part> {
  const out = new Map<string, Part>()
  const go = (l: Layer, above: string[], shown: boolean) => {
    const path = [l.name, ...above]
    shown &&= l.visible
    out.set(l.id, { type: l.type, path, shown })
    if (l.type === 'group') for (const c of l.children) go(c, path, shown)
  }
  go(root, [], true)
  return out
}

/**
 * The one new part that is an old one by its name, kind and the groups it's in; undefined when none or several could be.
 * One that shows wins over a hidden one, which is likely an earlier try kept in the artboard.
 */
function samePart(old: Part, parts: Map<string, Part>): string | undefined {
  let best: string | undefined
  let most = 0
  let tied = false
  for (const [id, p] of parts) {
    if (p.type !== old.type) continue
    let n = 0
    while (n < p.path.length && n < old.path.length && p.path[n] === old.path[n]) n++
    if (n && p.shown) n += 1000
    if (n > most) [best, most, tied] = [id, n, false]
    else if (n && n === most) tied = true
  }
  return tied ? undefined : best
}

/**
 * Makes each fed component its artboard's layers, cut to the artboard, with the background unless it's plain white (an
 * icon on a blank artboard stays see-through). `before`: the design as it was; an artboard that's the same object, with
 * the same component, is left alone. Instances that showed other contents keep the place those had on their artboards
 * (one already shaped like the artboard is filled by it),
 * and what they change or hide about a part stays on the part of that name (a favicon without the mountains).
 */
export function feedComponents(design: Design, before: Design): void {
  design.artboards.forEach(board => {
    const c = board.feeds ? design.components.find(x => x.id === board.feeds) : undefined
    if (!c) return
    if (draws(design, board.layers, c.id)) throw new OpError(`${board.name} can't hold "${c.name}": that component is made from it.`)
    const old = before.artboards.find(b => b.id === board.id)
    const { x, y, width, height } = c.root
    const had = partNames(c.root)
    const fed = c.root.children[0]?.id === frameId(c)
    if (fed && old && old.feeds === board.feeds && old.layers === board.layers && old.background === board.background && old.width === board.width && old.height === board.height) return
    const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, x: 0, y: 0, width: board.width, height: board.height, rotation: 0, scaleX: 1, scaleY: 1 }
    const part = (id: string): string => (c.id.length + id.length < 64 ? `${c.id}-${id}` : id)
    const layers = board.layers.map(l => clone(l))
    const inside = new Set<string>()
    walk(layers, l => void inside.add(l.id))
    walk(layers, l => {
      l.id = part(l.id)
      if (l.type !== 'connector') return
      if (inside.has(l.from.layer)) l.from = { ...l.from, layer: part(l.from.layer) }
      if (inside.has(l.to.layer)) l.to = { ...l.to, layer: part(l.to.layer) }
    })
    const bg = plainPaint(design, board.background) as Paint | null
    const shown = bg && !(bg.type === 'color' && WHITE.test(bg.color))
    c.root = {
      ...base, id: `${c.id}-root`, name: c.name, type: 'group', clip: true,
      children: [
        { ...base, id: frameId(c), name: 'Artboard', type: 'rect', fill: { type: 'color', color: '#ffffff' } },
        ...(shown ? [{ ...base, id: `${c.id}-background`, name: 'Background', type: 'rect' as const, fill: clone(board.background!) }] : []),
        ...layers
      ]
    }
    const parts = partNames(c.root)
    const renamed = new Map<string, string>()
    for (const [id, part] of had) {
      const to = parts.has(id) ? undefined : samePart(part, parts)
      if (to) renamed.set(id, to)
    }
    const everywhere = [...design.artboards.flatMap(b => b.layers), ...design.components.map(x => x.root)]
    // the old ids stay too: they're the parts again if this artboard is linked back to what it showed
    if (renamed.size) walk(everywhere, l => {
      if (l.type !== 'instance') return
      const more = Object.entries(l.overrides).flatMap(([id, o]) => (renamed.has(id) && !l.overrides[renamed.get(id)!] ? [[renamed.get(id)!, clone(o)]] : []))
      if (more.length) l.overrides = { ...l.overrides, ...Object.fromEntries(more) }
    })
    if (fed || !(width > 0 && height > 0)) return
    const replace = (l: Layer): boolean => {
      if (l.type !== 'instance' || l.component !== c.id) return false
      // sized to the artboard's shape and not the old contents': the artboard fills it
      if (shaped(l, board.width, board.height) && !shaped(l, width, height)) return false
      const [kx, ky] = [l.width / width, l.height / height]
      const box = { x: l.x + (0 - x) * kx, y: l.y + (0 - y) * ky, w: board.width * kx, h: board.height * ky }
      // it turns and flips about its box's middle, which moved: shifted so what it draws stays where it was
      const [mx, my] = [l.x + l.width / 2 - box.x - box.w / 2, l.y + l.height / 2 - box.y - box.h / 2]
      const a = (fin(l.rotation, 0) * Math.PI) / 180
      const [sx, sy] = [fin(l.scaleX, 1), fin(l.scaleY, 1)]
      const r6 = (v: number) => Math.round(v * 1e6) / 1e6 + 0
      l.x = r6(box.x + mx - (mx * sx * Math.cos(a) - my * sy * Math.sin(a)))
      l.y = r6(box.y + my - (mx * sx * Math.sin(a) + my * sy * Math.cos(a)))
      l.width = r6(box.w)
      l.height = r6(box.h)
      return true
    }
    for (const b of design.artboards) {
      const moved = new Set<string>()
      walk(b.layers, l => { if (replace(l)) moved.add(l.id) })
      if (moved.size) refit(b, moved)
    }
    for (const other of design.components) if (other !== c) walk([other.root], l => void replace(l))
  })
}

// ---------- which way a change goes ----------

/** What to do about a link, from what both artboards show now: nothing, send it over, bring it here, or ask which. */
export function linkMove(link: BoardLink, here: string, there: string): 'none' | 'push' | 'pull' | 'ask' {
  if (here === there) return 'none'
  const mine = here !== link.here
  const theirs = there !== link.there
  return mine && theirs ? 'ask' : mine ? 'push' : theirs ? 'pull' : 'none'
}

/**
 * Puts linked artboard `id`, as `now` has it, into an undo step. A change brought in from the other design is nobody's
 * step here: undoing something older must not take it back (that would undo the other design's work too).
 */
export function linkGrafter(now: DesignFile, id: string): (step: DesignFile) => DesignFile {
  const board = now.design.artboards.find(b => b.id === id)
  if (!board?.link) return step => step
  const link = board.link
  const components: Component[] = []
  const add = (c?: Component) => {
    if (!c || components.includes(c)) return
    components.push(c)
    walk([c.root], l => { if (l.type === 'instance') add(now.design.components.find(x => x.id === l.component)) })
  }
  walk(board.layers, l => { if (l.type === 'instance') add(now.design.components.find(x => x.id === l.component)) })
  add(now.design.components.find(c => c.id === board.feeds))
  const assets = boardAlone(now, board).assets
  return step => {
    const was = step.design.artboards.find(b => b.id === id)
    if (!was?.link || was.link.path !== link.path || was.link.artboard !== link.artboard || was.feeds !== board.feeds) return step
    const d = step.design
    const lacking = <T>(have: T[], all: T[], same: (a: T, b: T) => boolean): T[] => {
      const more = all.filter(x => !have.some(y => same(x, y)))
      return more.length ? [...have, ...more] : have
    }
    const brushes = lacking(d.brushes ?? [], now.design.brushes ?? [], (a, b) => a.id === b.id)
    const colors = lacking(d.styles.colors, now.design.styles.colors, (a, b) => a.name === b.name)
    return {
      ...step,
      design: {
        ...d,
        artboards: d.artboards.map(b => (b === was ? board : b)),
        components: lacking(d.components.map(c => (c.id === board.feeds ? components.find(x => x.id === c.id) ?? c : c)), components, (a, b) => a.id === b.id),
        ...(brushes.length ? { brushes } : {}),
        styles: colors === d.styles.colors ? d.styles : { ...d.styles, colors }
      },
      assets: { ...assets, ...step.assets }
    }
  }
}
