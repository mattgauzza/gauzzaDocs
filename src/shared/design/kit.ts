import { eachPaint, newId, renameStyleRefs, walk } from './model'
import type { Component, Design, DesignFile, KitItem, Paint, Styles } from './types'
import { assetRefs } from './validate'

export interface KitSource { design: Design; assets: Record<string, Uint8Array> }

export const KIT_PREFIX = 'kit/'
export const kitName = (name: string): string => KIT_PREFIX + name
export const KIT_NOT_FOUND = 'Brand kit not found: using saved copies'

export interface KitPanel {
  colors: { name: string; color: string; linked: boolean }[]
  text: { name: string }[]
  components: { name: string; linked: boolean }[]
  note: string | null
}

export function kitPanel(design: Design, kit: KitSource | null): KitPanel {
  const items = design.kit?.items ?? []
  const linkedColors = new Set(items.filter(i => i.kind === 'color').map(i => i.itemId))
  const linkedComponents = new Set(items.filter(i => i.kind === 'component').map(i => i.itemId))
  if (kit && (!design.kit || design.kit.kitId === kit.design.id)) {
    return {
      colors: kit.design.styles.colors.map(c => ({ name: c.name, color: c.color, linked: linkedColors.has(c.id ?? c.name) })),
      text: kit.design.styles.text.map(s => ({ name: s.name })),
      components: kit.design.components.map(c => ({ name: c.name, linked: linkedComponents.has(c.id) })),
      note: null
    }
  }
  const colors = new Map(design.styles.colors.map(c => [c.name, c.color]))
  const components = new Set(design.components.map(c => c.id))
  return {
    colors: items.flatMap(i => {
      const color = i.kind === 'color' ? colors.get(kitName(i.name)) : undefined
      return color === undefined ? [] : [{ name: i.name, color, linked: true }]
    }),
    text: [],
    components: items.flatMap(i => i.kind === 'component' && i.local && components.has(i.local) ? [{ name: i.name, linked: true }] : []),
    note: KIT_NOT_FOUND
  }
}

export function refreshKit(target: DesignFile, kit: KitSource | null): { file: DesignFile; changed: boolean; notes: string[] } {
  const linked = target.design.kit
  if (!linked?.items.length) return { file: target, changed: false, notes: [] }
  if (!kit || linked.kitId !== kit.design.id) return { file: target, changed: false, notes: [KIT_NOT_FOUND] }

  const { file, items } = startLink(target, kit)
  const notes: string[] = []
  const colorsById = new Map(kit.design.styles.colors.filter(c => c.id !== undefined).map(c => [c.id, c]))
  const colorsByName = new Map(kit.design.styles.colors.map(c => [c.name, c]))
  const copiesByName = new Map(file.design.styles.colors.map(c => [c.name, c]))
  const components = new Map(kit.design.components.map(c => [c.id, c]))
  const refreshComponents: Component[] = []
  const renames = new Map<string, string>()
  for (const item of items) {
    if (item.kind === 'component') {
      const component = components.get(item.itemId)
      if (component) {
        refreshComponents.push(component)
        continue
      }
    } else {
      // Links from before styles had IDs used the source name as their identity.
      const color = colorsById.get(item.itemId) ??
        (item.itemId === item.name ? colorsByName.get(item.name) : undefined)
      if (color) {
        const from = kitName(item.name)
        const to = kitName(color.name)
        const copy = copiesByName.get(from)
        if (copy) {
          copy.name = to
          copy.color = color.color
        } else file.design.styles.colors.push({ name: to, color: color.color })
        if (from !== to) renames.set(from, to)
        item.name = color.name
        item.itemId = color.id ?? item.itemId
        continue
      }
    }
    notes.push(`${item.name} isn't in the brand kit any more: using its saved copy.`)
  }
  // Renames are simultaneous so even two colors exchanging names keep their own uses.
  if (renames.size) {
    const visited = new Set<Paint>()
    eachPaint(file.design, paint => {
      if (paint.type !== 'style' || visited.has(paint)) return
      const ref = renames.get(paint.ref)
      if (ref === undefined) return
      visited.add(paint)
      paint.ref = ref
    })
  }
  if (refreshComponents.length) copyComponents(file, kit, items, refreshComponents)
  const changed = JSON.stringify(file.design) !== JSON.stringify(target.design) ||
    Object.keys(file.assets).length !== Object.keys(target.assets).length
  return { file: changed ? file : target, changed, notes }
}

export function detachKitItem(target: DesignFile, name: string, kind?: KitItem['kind']): DesignFile {
  const design = structuredClone(target.design)
  const items = design.kit?.items
  const index = items?.findIndex(item => (!kind || item.kind === kind) && (item.name === name || kitName(item.name) === name)) ?? -1
  if (!items || index < 0) throw new Error(`This design has no brand kit link named ${name}.`)
  const item = items[index]
  const ref = kitName(item.name)
  const styles = [...design.styles.colors, ...design.styles.text]
  const copy = item.kind === 'color' ? design.styles.colors.find(c => c.name === ref)
    : design.components.find(c => c.id === item.local)
  if (!copy) throw new Error(`This design has no saved copy of ${ref}.`)
  const names = new Set((item.kind === 'color' ? styles : design.components).map(c => c.name))
  let available = item.name
  for (let i = 2; names.has(available); i++) available = `${item.name} ${i}`
  copy.name = available
  if (item.kind === 'color') renameStyleRefs(design, ref, available)
  items.splice(index, 1)
  if (!items.length) delete design.kit
  return { ...target, design }
}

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
  if (target.design.kit?.kitId === kit.design.id) {
    const item = target.design.kit.items.find(i => i.kind === 'color' && i.itemId === (source.id ?? source.name))
    if (item) {
      const ref = kitName(item.name)
      if (target.design.styles.colors.find(c => c.name === ref)?.color === source.color) return { file: target, ref }
    }
  }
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

export function linkComponent(target: DesignFile, kit: KitSource, name: string, occupied?: ReadonlySet<string>): { file: DesignFile; local: string } {
  const source = kit.design.components.find(c => c.name === name)
  if (!source) throw new Error(`The brand kit has no component named ${name}.`)
  if (target.design.kit?.kitId === kit.design.id) {
    const item = target.design.kit.items.find(i => i.kind === 'component' && i.itemId === source.id)
    if (item?.local && target.design.components.some(c => c.id === item.local)) return { file: target, local: item.local }
  }

  const { file, items } = startLink(target, kit)
  const local = copyComponents(file, kit, items, [source], occupied).get(source.id)!
  return { file, local }
}

function copyComponents(file: DesignFile, kit: KitSource, items: KitItem[], originals: Component[], occupied?: ReadonlySet<string>): Map<string, string> {
  const taken = idsOf(file.design)
  if (occupied) for (const id of occupied) taken.add(id)
  // Newly allocated IDs must avoid both the target's IDs and any source parts we can keep as-is.
  const reserved = new Set([...taken, ...idsOf(kit.design)])
  const sources = new Map(kit.design.components.map(c => [c.id, c]))
  const locals = new Map(file.design.components.map(c => [c.id, c]))
  const links = new Map(items.flatMap(item => item.kind === 'component' ? [[item.itemId, item] as const] : []))
  const pending: { copy: Component; ids: ReadonlyMap<string, string> }[] = []
  const refreshed = new Map<string, string>()
  const allocate = (): string => {
    const id = newId(reserved)
    taken.add(id)
    return id
  }
  // Allocate the copy and its layer IDs before following instances. Back edges reuse the registered copy.
  const prepare = (original: Component): { local: string; ids?: KitItem['ids'] } => {
    const id = original.id
    const existing = links.get(id)
    const previous = existing?.local ? locals.get(existing.local) : undefined
    const local = previous?.id ?? allocate()
    const mapped = new Map(Object.entries(existing?.ids ?? {}))
    const reverse = new Map([...mapped].map(([from, to]) => [to, from]))
    const own = new Map<string, string>()
    if (previous) walk([previous.root], layer => { own.set(layer.id, reverse.get(layer.id) ?? layer.id) })
    const copy = previous ?? structuredClone(original)
    const root = previous ? structuredClone(original.root) : copy.root
    const assigned = new Set<string>()
    walk([root], layer => {
      const sourceId = layer.id
      const preferred = mapped.get(sourceId) ?? sourceId
      const heldBy = reverse.get(preferred)
      const available = (!taken.has(preferred) || own.get(preferred) === sourceId) &&
        (heldBy === undefined || heldBy === sourceId) && !assigned.has(preferred)
      layer.id = available ? preferred : allocate()
      if (layer.id !== sourceId) mapped.set(sourceId, layer.id)
      reserved.add(layer.id)
      taken.add(layer.id)
      assigned.add(layer.id)
    })
    copy.id = local
    copy.name = kitName(original.name)
    copy.root = root
    const item: KitItem = existing ?? { kind: 'component', itemId: id, name: original.name }
    item.name = original.name
    item.local = local
    if (mapped.size) item.ids = Object.fromEntries(mapped)
    else delete item.ids
    if (!existing) items.push(item)
    links.set(id, item)
    locals.set(local, copy)
    if (!previous) file.design.components.push(copy)
    pending.push({ copy, ids: mapped })
    refreshed.set(id, local)
    return { local, ids: item.ids }
  }
  const ensure = (id: string): { local: string; ids?: KitItem['ids'] } => {
    const existing = links.get(id)
    if (existing?.local && locals.has(existing.local)) return { local: existing.local, ids: existing.ids }
    const original = sources.get(id)
    if (!original) throw new Error(`The brand kit has no component with id ${id}.`)
    return prepare(original)
  }

  const colors = new Map<string, ColorStyle>()
  for (const color of kit.design.styles.colors) if (!colors.has(color.name)) colors.set(color.name, color)
  const savedColors = new Set(items.filter(i => i.kind === 'color').map(i => i.name))
  const refs = new Map<string, string>()
  const paint = (value: Paint | null | undefined): void => {
    if (value?.type !== 'style') return
    const color = colors.get(value.ref)
    if (!color) {
      if (savedColors.has(value.ref)) value.ref = kitName(value.ref)
      return
    }
    const ref = refs.get(value.ref) ?? copyColor(file.design, items, color)
    refs.set(value.ref, ref)
    value.ref = ref
  }
  for (const original of originals) if (!refreshed.has(original.id)) prepare(original)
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
  return refreshed
}
