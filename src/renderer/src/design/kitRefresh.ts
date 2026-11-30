import { KIT_PREFIX, kitColorRef, kitName, kitPanel, refreshKit, type KitSource } from '../../../shared/design/kit'
import type { DesignFile } from '../../../shared/design/types'
import type { SessionHost, TextSessions } from './textSession'

export function kitRefresh(file: DesignFile, kit: KitSource | null) {
  return { ...refreshKit(file, kit), dirty: false as const }
}

export async function refreshKitWhileEditing(
  file: () => DesignFile, previous: KitSource | null, next: KitSource | null, texts: TextSessions, apply: SessionHost['apply']
) {
  for (;;) {
    const before = file()
    const refreshed = kitRefresh(before, next)
    const refs = texts.current?.runs.flatMap(run =>
      run.color?.type === 'style' && run.color.ref.startsWith(KIT_PREFIX) ? [run.color.ref] : []) ?? []
    if (!refs.length) return refreshed
    const oldBindings = kitPaintBindings(before, previous)
    const newBindings = kitPaintBindings(refreshed.file, next)
    if (!refs.some(ref => oldBindings.has(ref) && oldBindings.get(ref) !== newBindings.get(ref))) return refreshed

    // The queued set of runs must still resolve against the kit the person was using. It is their usual text edit.
    await texts.end(apply)
  }
}

/** A ref can keep its spelling and change identity when two source colors exchange names. */
function kitPaintBindings(file: DesignFile, kit: KitSource | null): Map<string, string> {
  const bindings = new Map<string, string>()
  const linked = file.design.kit
  if (kit && (!linked || linked.kitId === kit.design.id)) {
    const rows = kitPanel(file.design, kit).colors
    for (const [index, style] of kit.design.styles.colors.entries()) {
      bindings.set(rows[index].ref ?? kitName(style.name), `${kit.design.id}\0${style.id ?? style.name}`)
    }
  }
  if (linked) {
    const saved = new Set(file.design.styles.colors.map(style => style.name))
    for (const item of linked.items) {
      const ref = kitColorRef(item)
      if (item.kind === 'color' && saved.has(ref)) bindings.set(ref, `${linked.kitId}\0${item.itemId}`)
    }
  }
  return bindings
}
