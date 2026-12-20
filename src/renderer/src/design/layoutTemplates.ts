import { type BoardRows, boardRows } from '../../../shared/design/boardRows'

// Artboard layouts saved by name on this PC, offered to every design (View > Artboard layout).

export interface LayoutTemplate { name: string; rows: BoardRows }

const KEY = 'designLayouts'

/** The saved layouts by name; what isn't one (another version's, an edited store) is left out. */
export function readTemplates(text: string | null): LayoutTemplate[] {
  try {
    const list = JSON.parse(text || '[]') as unknown
    if (!Array.isArray(list)) return []
    return list.flatMap(t => {
      const rows = boardRows((t as LayoutTemplate | null)?.rows)
      const name = (t as LayoutTemplate | null)?.name
      return rows && typeof name === 'string' && name.trim() ? [{ name, rows }] : []
    })
  } catch {
    return []
  }
}
/** With `t` saved, in place of the one of its name. */
export const withTemplate = (list: LayoutTemplate[], t: LayoutTemplate): LayoutTemplate[] =>
  [...list.filter(x => x.name !== t.name), t].sort((a, b) => a.name.localeCompare(b.name))

export function layoutTemplates(): LayoutTemplate[] {
  try {
    return readTemplates(localStorage.getItem(KEY))
  } catch {
    return []
  }
}
/** False when this PC won't store it. */
export function saveTemplates(list: LayoutTemplate[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}
