import { BUILTIN_BRUSHES, brushWithFreeId } from '../design/brushes'
import { clone } from '../design/draft'
import { newId, walk } from '../design/model'
import type { Component, Design, DesignFile, Layer, Paint } from '../design/types'
import { assetRefs } from '../design/validate'
import { OpError } from './types'

/** The design being pasted into, and every id it uses. */
interface Target { design: Design; assets: Record<string, Uint8Array>; taken: Set<string> }

/** A paint of `from` as `to` draws it: a color style `to` has no style of that name for becomes the color it was. */
export function paintFor<P extends Paint | null | undefined>(to: Design, from: Design, p: P): P | Paint {
  if (p?.type !== 'style' || to.styles.colors.some(c => c.name === p.ref)) return p
  const color = from.styles.colors.find(c => c.name === p.ref)?.color
  return color === undefined ? p : { type: 'color', color }
}

/**
 * Copies of `layers` (from `source`, this design or another) ready to put in `target`: with new ids, connectors between
 * them joining the copies, and everything they draw with brought along. A color style keeps its name where the target has
 * one of that name, else it becomes the color it was; a brush, component or asset the target lacks is copied into it.
 * A connector that would join nothing (its end is neither copied nor in `present`) is left out.
 *
 * `idFor` picks the copies' ids (new ones when left out), `sameComponent` finds one the target already has in place of
 * copying it, and `exactColors` keeps a color style only where the target's of that name is the same color.
 */
export function copiesFor(target: Target, source: DesignFile, layers: Layer[], present: (id: string) => boolean, how: { idFor?(id: string): string; sameComponent?(c: Component): Component | undefined; exactColors?: boolean } = {}): Layer[] {
  const { design } = target
  const same = source.design.id === design.id
  const copies = layers.map(l => clone(l))

  // the components they use, and the components those use
  const here = new Set(design.components.map(c => c.id))
  const theirs = new Map(source.design.components.map(c => [c.id, c]))
  const components = new Map<string, Component>()
  /** components the target has already, by the id they have in the source */
  const known = new Map<string, Component>()
  const gather = (roots: Layer[]) => walk(roots, l => {
    if (l.type !== 'instance' || components.has(l.component) || known.has(l.component) || (same && here.has(l.component))) return
    const c = theirs.get(l.component)
    if (!c) throw new OpError(`The component ${l.name} was made from is gone, so it can't be pasted.`)
    const have = how.sameComponent?.(c)
    if (have) return void known.set(c.id, have)
    const copy = clone(c)
    components.set(c.id, copy)
    gather([copy.root])
  })
  gather(copies)

  // what they're drawn with travels with them
  const roots = [...copies, ...[...components.values()].map(c => c.root)]
  const used: Design = { ...source.design, artboards: [{ id: '', name: '', width: 1, height: 1, background: null, layers: roots }], components: [], styles: { colors: [], text: [] }, brushes: [] }
  for (const ref of assetRefs(used)) if (!target.assets[ref] && source.assets[ref]) target.assets[ref] = source.assets[ref]

  const ids = new Map<string, string>()
  walk(copies, l => void ids.set(l.id, how.idFor ? how.idFor(l.id) : newId(target.taken)))
  const parts = new Map<string, string>()
  for (const c of components.values()) walk([c.root], l => void parts.set(l.id, newId(target.taken)))
  const componentIds = new Map([...components.keys()].map(id => [id, newId(target.taken)]))
  // a component found here has the same parts in the same order
  for (const [id, have] of known) {
    componentIds.set(id, have.id)
    const there: string[] = []
    walk([theirs.get(id)!.root], l => void there.push(l.id))
    let i = 0
    walk([have.root], l => void parts.set(there[i++], l.id))
  }

  const paint = <P extends Paint | null | undefined>(p: P): P | Paint => {
    const here = p?.type === 'style' && how.exactColors ? design.styles.colors.find(c => c.name === p.ref)?.color : undefined
    const there = p?.type === 'style' ? source.design.styles.colors.find(c => c.name === p.ref)?.color : undefined
    return here !== undefined && there !== undefined && here !== there ? { type: 'color', color: there } : paintFor(design, source.design, p)
  }
  const brushes = new Map<string, string | undefined>()
  const brush = (id: string): string | undefined => {
    if (brushes.has(id)) return brushes.get(id)
    const def = source.design.brushes?.find(b => b.id === id)
    const free = def && brushWithFreeId(def, key => design.brushes?.find(b => b.id === key) ?? BUILTIN_BRUSHES.find(b => b.id === key))
    if (free && !design.brushes?.some(b => b.id === free.id)) (design.brushes ??= []).push(clone(free))
    brushes.set(id, free?.id)
    return free?.id
  }
  const adopt = (l: Layer, map: Map<string, string>) => {
    l.id = map.get(l.id) ?? l.id
    if (l.fill) l.fill = paint(l.fill)
    if (l.stroke) l.stroke = paint(l.stroke)
    if (l.type === 'text') for (const r of l.runs) { if (r.color) r.color = paint(r.color) as Paint }
    else if (l.type === 'path' && l.brush) {
      const id = brush(l.brush)
      if (id) l.brush = id
      else delete l.brush
    } else if (l.type === 'connector') {
      l.from = { ...l.from, layer: map.get(l.from.layer) ?? l.from.layer }
      l.to = { ...l.to, layer: map.get(l.to.layer) ?? l.to.layer }
    } else if (l.type === 'instance') {
      l.component = componentIds.get(l.component) ?? l.component
      l.overrides = Object.fromEntries(Object.entries(l.overrides).map(([id, o]) => [parts.get(id) ?? id, {
        ...o, ...(o.fill ? { fill: paint(o.fill) as Paint } : {}), ...(o.stroke ? { stroke: paint(o.stroke) as Paint } : {})
      }]))
    }
  }
  walk(copies, l => adopt(l, ids))
  const names = new Set(design.components.map(c => c.name))
  for (const [id, c] of components) {
    walk([c.root], l => adopt(l, parts))
    c.id = componentIds.get(id)!
    const base = c.name
    for (let n = 2; names.has(c.name); n++) c.name = `${base} ${n}`
    names.add(c.name)
    design.components.push(c)
  }

  const copied = new Set(ids.values())
  const joins = (id: string) => copied.has(id) || present(id)
  const kept = (list: Layer[]): Layer[] => list.filter(l => {
    if (l.type === 'group') l.children = kept(l.children)
    return l.type !== 'connector' || (joins(l.from.layer) && joins(l.to.layer))
  })
  const out = kept(copies)
  if (!out.length) throw new OpError('A connector needs the layers it joins: copy them with it.')
  return out
}
