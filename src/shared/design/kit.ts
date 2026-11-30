import { newId, walk } from './model'
import type { Component, Design, DesignFile, KitItem, Paint, Styles } from './types'
import { assetRefs } from './validate'

export interface KitSource { design: Design; assets: Record<string, Uint8Array> }

export const KIT_PREFIX = 'kit/'
export const kitName = (name: string): string => KIT_PREFIX + name

function startLink(target: DesignFile, kit: KitSource): { file: DesignFile; items: KitItem[] } {
  if (target.design.kit && target.design.kit.kitId !== kit.design.id) {
    throw new Error('This design already links to another brand kit.')
  }
  const design = structuredClone(target.design)
  const { items } = (design.kit ??= { kitId: kit.design.id, items: [] })
  return { file: { ...target, design, assets: { ...target.assets } }, items }
}

type ColorStyle = Styles['colors'][number]

function copyColor(design: Design, items: KitItem[], source: ColorStyle): string {
  const itemId = source.id ?? source.name
  const item = items.find(i => i.kind === 'color' && i.itemId === itemId)
  // Keep an existing link's saved name until refresh renames its copy and references together.
  const ref = kitName(item?.name ?? source.name)
  const color = design.styles.colors.find(c => c.name === ref)
  if (color) color.color = source.color
  else design.styles.colors.push({ name: ref, color: source.color })
  if (!item) items.push({ kind: 'color', itemId, name: source.name })
  return ref
}

export function linkColor(target: DesignFile, kit: KitSource, name: string): { file: DesignFile; ref: string } {
  const source = kit.design.styles.colors.find(c => c.name === name)
  if (!source) throw new Error(`The brand kit has no color named ${name}.`)
  const { file, items } = startLink(target, kit)
  const ref = copyColor(file.design, items, source)
  return { file, ref }
}

function idsOf(design: Design): Set<string> {
  const ids = new Set<string>()
  const add = (id: string): void => { ids.add(id) }
  for (const board of design.artboards) {
    add(board.id)
    walk(board.layers, layer => add(layer.id))
  }
  for (const component of design.components) {
    add(component.id)
    walk([component.root], layer => add(layer.id))
  }
  return ids
}

export function linkComponent(target: DesignFile, kit: KitSource, name: string): { file: DesignFile; local: string } {
  const source = kit.design.components.find(c => c.name === name)
  if (!source) throw new Error(`The brand kit has no component named ${name}.`)
  if (target.design.kit?.kitId === kit.design.id) {
    const item = target.design.kit.items.find(i => i.kind === 'component' && i.itemId === source.id)
    if (item?.local && target.design.components.some(c => c.id === item.local)) return { file: target, local: item.local }
  }

  const { file, items } = startLink(target, kit)
  const taken = idsOf(file.design)
  // Newly allocated IDs must avoid both the target's IDs and any source parts we can keep as-is.
  const reserved = new Set([...taken, ...idsOf(kit.design)])
  const sources = new Map(kit.design.components.map(c => [c.id, c]))
  const localIds = new Set(file.design.components.map(c => c.id))
  const links = new Map(items.flatMap(item => item.kind === 'component' ? [[item.itemId, item] as const] : []))
  const pending: { copy: Component; ids: ReadonlyMap<string, string> }[] = []
  const allocate = (): string => {
    const id = newId(reserved)
    taken.add(id)
    return id
  }
  // Allocate the component and its layer IDs before following instances. Back edges then reuse the registered copy.
  const ensure = (id: string): { local: string; ids?: KitItem['ids'] } => {
    const existing = links.get(id)
    if (existing?.local && localIds.has(existing.local)) return { local: existing.local, ids: existing.ids }
    const original = sources.get(id)
    if (!original) throw new Error(`The brand kit has no component with id ${id}.`)
    const local = allocate()
    const copy = { ...structuredClone(original), id: local, name: kitName(original.name) }
    const ids = new Map<string, string>()
    walk([copy.root], layer => {
      if (taken.has(layer.id)) {
        const replacement = allocate()
        ids.set(layer.id, replacement)
        layer.id = replacement
      } else taken.add(layer.id)
    })
    const item: KitItem = existing ?? { kind: 'component', itemId: id, name: original.name }
    item.local = local
    if (ids.size) item.ids = Object.fromEntries(ids)
    else delete item.ids
    if (!existing) items.push(item)
    links.set(id, item)
    localIds.add(local)
    file.design.components.push(copy)
    pending.push({ copy, ids })
    return { local, ids: item.ids }
  }

  const colors = new Map<string, ColorStyle>()
  for (const color of kit.design.styles.colors) if (!colors.has(color.name)) colors.set(color.name, color)
  const refs = new Map<string, string>()
  const paint = (value: Paint | null | undefined): void => {
    if (value?.type !== 'style') return
    const color = colors.get(value.ref)
    if (!color) return
    const ref = refs.get(value.ref) ?? copyColor(file.design, items, color)
    refs.set(value.ref, ref)
    value.ref = ref
  }
  const root = ensure(source.id)
  for (const { copy, ids } of pending) {
    walk([copy.root], layer => {
      paint(layer.fill)
      paint(layer.stroke)
      if (layer.type === 'text') {
        for (const run of layer.runs) paint(run.color)
      } else if (layer.type === 'connector') {
        layer.from.layer = ids.get(layer.from.layer) ?? layer.from.layer
        layer.to.layer = ids.get(layer.to.layer) ?? layer.to.layer
      } else if (layer.type === 'instance') {
        const dependency = ensure(layer.component)
        layer.component = dependency.local
        layer.overrides = Object.fromEntries(Object.entries(layer.overrides).map(([id, override]) => {
          paint(override.fill)
          paint(override.stroke)
          return [dependency.ids && Object.hasOwn(dependency.ids, id) ? dependency.ids[id] : id, override]
        }))
      }
    })
  }

  const copied = { ...file.design, artboards: [], components: pending.map(p => p.copy), styles: { colors: [], text: [] } }
  for (const ref of assetRefs(copied)) {
    if (Object.hasOwn(kit.assets, ref)) file.assets[ref] ??= kit.assets[ref]
  }
  return { file, local: root.local }
}
