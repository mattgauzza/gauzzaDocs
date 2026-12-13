import { PRESETS } from '../../../shared/design/model'
import { CATEGORY_NAMES, CATEGORY_ORDER } from '../../../shared/pageSizes'
import type { MenuItem } from '../editor'

/**
 * The sizes a new design can start at, as menu items: one submenu per kind of size (Paper, Print, Social media,
 * Screen, Presentation), like a design app's New document presets, each preset with its size in pixels. The sizes
 * come from the shared catalog (shared/pageSizes.ts), so documents and designs offer the same paper. Kept out of the
 * design editor so the home screen and the File menu can offer them without loading it.
 */
export const designSizeItems = (pick: (preset: string) => void): MenuItem[] =>
  CATEGORY_ORDER.map(category => ({
    label: CATEGORY_NAMES[category],
    submenu: Object.entries(PRESETS)
      .filter(([, p]) => p.category === category)
      .map(([key, p]) => ({
        label: p.transparent ? `${p.label} (transparent)` : p.label,
        shortcut: `${p.width} x ${p.height}`,
        run: () => pick(key)
      }))
  })).filter(group => group.submenu.length)
