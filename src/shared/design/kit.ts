import { BUILTIN_BRUSHES, MAX_BRUSHES, brushWithFreeId } from './brushes'
import { eachPaint, newId, renameStyleRefs, walk } from './model'
import type { Component, Design, DesignFile, KitItem, Paint, Styles } from './types'
import { MAX_KIT_ITEMS, MAX_NAME, TOO_LONG, assetRefs } from './validate'

export interface KitSource { design: Design; assets: Record<string, Uint8Array> }

export const KIT_PREFIX = 'kit/'
export const kitName = (name: string): string => KIT_PREFIX + name
export const KIT_NOT_FOUND = 'Brand kit not found: using saved copies'

export const kitColorRef = (item: KitItem): string => item.local ?? kitName(item.name)

export function linkedKitItem(design: Design, kind: KitItem['kind'], ref: string): KitItem | undefined {
  return design.kit?.items.find(i => i.kind === kind && (kind === 'color' ? kitColorRef(i) === ref : i.local === ref))
}

function freeRef(base: string, occupied: ReadonlySet<string>, reserved?: ReadonlySet<string>): string {
  let ref = base.slice(0, MAX_NAME)
  if (!occupied.has(ref)) return ref
  for (let n = 2; ; n++) {
    const suffix = ' ' + n
    ref = base.slice(0, MAX_NAME - suffix.length) + suffix
    if (!occupied.has(ref) && !reserved?.has(ref)) return ref
  }
}

class KitLinkLimitError extends Error {
  constructor() {
    super(TOO_LONG.kitItems)
  }
}

function addKitItem(items: KitItem[], item: KitItem): void {
  if (items.length >= MAX_KIT_ITEMS) throw new KitLinkLimitError()
  items.push(item)
}

function setColorIdentity(item: KitItem, source: ColorStyle): void {
  item.name = source.name
  item.itemId = source.id ?? source.name
  if (item.name === item.itemId) item.byName = source.id === undefined
  else delete item.byName
}

function setColorRef(item: KitItem, ref: string): void {
  if (ref === kitName(item.name)) delete item.local
  else item.local = ref
}

function styleNames(design: Design): Set<string> {
  return new Set([...design.styles.colors, ...design.styles.text].map(s => s.name))
}

export interface KitPanel {
  colors: { name: string; color: string; linked: boolean; ref?: string }[]
  text: { name: string }[]
  components: { name: string; linked: boolean; ref?: string }[]
  note: string | null
}

export function kitPanel(design: Design, kit: KitSource | null): KitPanel {
  const items = design.kit?.items ?? []
  const linkedColors = new Map(items.filter(i => i.kind === 'color').map(i => [i.itemId, i]))
  const linkedComponents = new Map(items.filter(i => i.kind === 'component').map(i => [i.itemId, i]))
  const colorNames = styleNames(design)
  const componentNames = new Map(design.components.map(c => [c.id, c.name]))
  const occupied = new Set(componentNames.values())
  const alias = (name: string, ref: string) => ref === kitName(name) ? {} : { ref }
  if (kit && (!design.kit || design.kit.kitId === kit.design.id)) {
    const reserved = new Set(kit.design.styles.colors.map(c => kitName(c.name)))
    const reservedComponents = new Set(kit.design.components.map(c => kitName(c.name)))
    return {
      colors: kit.design.styles.colors.map(c => {
        const item = linkedColors.get(c.id ?? c.name)
        const ref = item ? kitColorRef(item) : freeRef(kitName(c.name), colorNames, reserved)
        return { name: c.name, color: c.color, linked: !!item, ...alias(c.name, ref) }
      }),
      text: kit.design.styles.text.map(s => ({ name: s.name })),
      components: kit.design.components.map(c => {
        const item = linkedComponents.get(c.id)
        const ref = (item?.local && componentNames.get(item.local)) || freeRef(kitName(c.name), occupied, reservedComponents)
        return { name: c.name, linked: !!item, ...alias(c.name, ref) }
      }),
      note: null
    }
  }
  const colors = new Map(design.styles.colors.map(c => [c.name, c.color]))
  return {
    colors: items.flatMap(i => {
      const color = i.kind === 'color' ? colors.get(kitColorRef(i)) : undefined
      return color === undefined ? [] : [{ name: i.name, color, linked: true, ...alias(i.name, kitColorRef(i)) }]
    }),
    text: [],
    components: items.flatMap(i => i.kind === 'component' && i.local && componentNames.has(i.local) ? [{ name: i.name, linked: true, ...alias(i.name, componentNames.get(i.local)!) }] : []),
    note: KIT_NOT_FOUND
  }
}

/** A background refresh may acquire new dependencies. Keep the whole saved snapshot if it cannot fit. */
export function refreshKitForUse(target: DesignFile, kit: KitSource | null): ReturnType<typeof refreshKit> {
  try {
    return refreshKit(target, kit)
  } catch (error) {
    if (!(error instanceof KitLinkLimitError)) throw error
    return { file: target, changed: false, notes: [`Brand kit refresh skipped. ${error.message} Still using saved copies.`] }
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
  // Allocate all live names before saved-only copies. This also handles swaps without claiming a
  // neighbor's old style object, and reserves names in the source that have not been linked yet.
  const savedRefs = new Set(items.filter(i => i.kind === 'color').map(kitColorRef))
  const occupied = new Set([...copiesByName.keys()].filter(ref => !savedRefs.has(ref)))
  for (const text of file.design.styles.text) occupied.add(text.name)
  const reserved = new Set(kit.design.styles.colors.map(c => kitName(c.name)))
  const removed: KitItem[] = []
  const assign = (item: KitItem, ref: string, source?: ColorStyle) => {
    const from = kitColorRef(item)
    const copy = copiesByName.get(from)
    if (copy) {
      copy.name = ref
      if (source) copy.color = source.color
    } else if (source) file.design.styles.colors.push({ name: ref, color: source.color })
    if (from !== ref) renames.set(from, ref)
    if (source) setColorIdentity(item, source)
    setColorRef(item, ref)
    occupied.add(ref)
  }
  for (const item of items) {
    if (item.kind === 'component') {
      const component = components.get(item.itemId)
      if (component) {
        refreshComponents.push(component)
        continue
      }
    } else {
      const color = (item.byName ? undefined : colorsById.get(item.itemId)) ??
        (item.byName !== false && item.itemId === item.name ? colorsByName.get(item.name) : undefined)
      if (color) {
        assign(item, freeRef(kitName(color.name), occupied, reserved), color)
        continue
      }
      removed.push(item)
    }
    notes.push(`${item.name} isn't in the brand kit any more: using its saved copy.`)
  }
  for (const ref of reserved) occupied.add(ref)
  for (const item of removed) assign(item, freeRef(kitColorRef(item), occupied))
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

export function findKitItem(design: Design, name: string, kind?: KitItem['kind']): KitItem | undefined {
  const items = design.kit?.items.filter(i => !kind || i.kind === kind) ?? []
  const ref = name.startsWith(KIT_PREFIX) ? name : kitName(name)
  const component = kind !== 'color' && design.components.find(c => c.name === ref)
  return items.find(i => i.kind === 'color' ? kitColorRef(i) === ref : component && component.id === i.local) ??
    items.find(i => i.itemId === name || i.name === name)
}

export function detachKitItem(target: DesignFile, name: string, kind?: KitItem['kind']): DesignFile {
  const design = structuredClone(target.design)
  const items = design.kit?.items
  const item = findKitItem(design, name, kind)
  if (!items || !item) throw new Error(`This design has no brand kit link named ${name}.`)
  const index = items.indexOf(item)
  const ref = kitColorRef(item)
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
  if ((target.design.kit?.items.length ?? 0) > MAX_KIT_ITEMS) throw new Error(TOO_LONG.kitItems)
  if (target.design.kit && target.design.kit.kitId !== kit.design.id) {
    throw new Error('This design already links to another brand kit.')
  }
  const design = structuredClone(target.design)
  const { items } = (design.kit ??= { kitId: kit.design.id, items: [] })
  return { file: { ...target, design, assets: { ...target.assets } }, items }
}

type ColorStyle = Styles['colors'][number]

function copyColor(design: Design, items: KitItem[], source: ColorStyle, reserved: ReadonlySet<string>): string {
  const itemId = source.id ?? source.name
  const item = items.find(i => i.kind === 'color' && i.itemId === itemId)
  // Keep an existing link's saved name until refresh renames its copy and references together.
  const ref = item ? kitColorRef(item) : freeRef(kitName(source.name), styleNames(design), reserved)
  const color = design.styles.colors.find(c => c.name === ref)
  if (color) color.color = source.color
  else design.styles.colors.push({ name: ref, color: source.color })
  if (!item) {
    const link: KitItem = { kind: 'color', itemId, name: source.name }
    setColorIdentity(link, source)
    setColorRef(link, ref)
    addKitItem(items, link)
  }
  return ref
}

export function linkColor(target: DesignFile, kit: KitSource, name: string): { file: DesignFile; ref: string } {
  const source = kit.design.styles.colors.find(c => c.name === name)
  if (!source) throw new Error(`The brand kit has no color named ${name}.`)
  if (target.design.kit?.kitId === kit.design.id) {
    const item = target.design.kit.items.find(i => i.kind === 'color' && i.itemId === (source.id ?? source.name))
    if (item) {
      const ref = kitColorRef(item)
      if (target.design.styles.colors.find(c => c.name === ref)?.color === source.color) return { file: target, ref }
    }
  }
  const { file, items } = startLink(target, kit)
  const ref = copyColor(file.design, items, source, new Set(kit.design.styles.colors.map(c => kitName(c.name))))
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
  const reservedNames = new Set(kit.design.components.map(c => kitName(c.name)))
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
    copy.name = freeRef(kitName(original.name), new Set([...locals.values()].filter(c => c !== previous).map(c => c.name)), reservedNames)
    copy.root = root
    const item: KitItem = existing ?? { kind: 'component', itemId: id, name: original.name }
    item.name = original.name
    item.local = local
    if (mapped.size) item.ids = Object.fromEntries(mapped)
    else delete item.ids
    if (!existing) addKitItem(items, item)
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
  const reservedColors = new Set([...colors.keys()].map(kitName))
  const savedColors = new Map(items.filter(i => i.kind === 'color').map(i => [i.name, kitColorRef(i)]))
  // Only saved definitions can produce brush outlines in the kit's renderer.
  const sourceBrushes = new Map(kit.design.brushes?.map(b => [b.id, b]))
  const builtin = new Map(BUILTIN_BRUSHES.map(b => [b.id, b]))
  const savedBrushes = new Map(file.design.brushes?.map(b => [b.id, b]))
  const brushRefs = new Map<string, string>()
  const copyBrush = (id: string): string | undefined => {
    const previous = brushRefs.get(id)
    if (previous) return previous
    const source = sourceBrushes.get(id)
    if (!source) return undefined
    const brush = brushWithFreeId(source, key => savedBrushes.get(key) ?? builtin.get(key))
    if (!savedBrushes.has(brush.id)) {
      if (savedBrushes.size >= MAX_BRUSHES) throw new Error(TOO_LONG.brushes)
      const brushes = file.design.brushes ??= []
      brushes.push(structuredClone(brush))
      savedBrushes.set(brush.id, brush)
    }
    brushRefs.set(id, brush.id)
    return brush.id
  }
  const refs = new Map<string, string>()
  const paint = (value: Paint | null | undefined): void => {
    if (value?.type !== 'style') return
    const color = colors.get(value.ref)
    if (!color) {
      value.ref = savedColors.get(value.ref) ?? value.ref
      return
    }
    const ref = refs.get(value.ref) ?? copyColor(file.design, items, color, reservedColors)
    refs.set(value.ref, ref)
    value.ref = ref
  }
  for (const original of originals) if (!refreshed.has(original.id)) prepare(original)
  for (const { copy, ids } of pending) {
    walk([copy.root], layer => {
      if (layer.type === 'path' && layer.brush) {
        const brush = copyBrush(layer.brush)
        if (brush) layer.brush = brush
        else delete layer.brush
      }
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
