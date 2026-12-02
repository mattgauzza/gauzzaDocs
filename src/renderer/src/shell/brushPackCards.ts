import type { BrushPack, BrushPackLabel } from '../lib'

/**
 * What the Brush packs view shows. Marketplace cards are the listed packs. A pack installed from the marketplace and
 * since delisted keeps a card of its own (so it can be removed). Packs installed from a folder only ever show in the
 * folder list, even when a listed pack has the same id.
 */
export function brushPackCards(listed: BrushPack[], installed: BrushPackLabel[]): { market: BrushPack[]; delisted: BrushPackLabel[]; folder: BrushPackLabel[] } {
  const ids = new Set(listed.map(p => p.id))
  return {
    market: listed,
    delisted: installed.filter(p => p.source === 'marketplace' && !ids.has(p.id)),
    folder: installed.filter(p => p.source === 'local')
  }
}
