/**
 * What File > Import SVG works out about a picked file before it asks for the import. Plain code with no window, so
 * tests drive it.
 */

/** The shown size of an SVG in px: its width and height (plain numbers or px), else its view box's. null when it has neither. */
export function svgSize(text: string): { w: number; h: number } | null {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0]
  if (!tag) return null
  const attr = (name: string): string | null => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find(v => v !== undefined) ?? null
  const px = (v: string | null): number | null => {
    const m = v === null ? null : /^\s*(\d+(?:\.\d*)?|\.\d+)\s*(?:px)?\s*$/i.exec(v)
    return m && +m[1] > 0 ? +m[1] : null
  }
  const vb = (attr('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const box = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0 ? { w: vb[2], h: vb[3] } : null
  let w = px(attr('width'))
  let h = px(attr('height'))
  if (w !== null && h !== null) return { w, h }
  if (!box) return null
  if (w !== null) h = (w * box.h) / box.w
  else if (h !== null) w = (h * box.w) / box.h
  else [w, h] = [box.w, box.h]
  return { w, h }
}

/** What the import says it did: what cleaning removed and what stayed an SVG layer, in one short message. */
export function importMessage(name: string, r: { removed?: string[]; kept?: string[] }): string {
  const rows = [`Imported ${name}.`]
  const removed = r.removed ?? []
  const kept = r.kept ?? []
  if (removed.length) rows.push(`Cleaning removed ${removed.slice(0, 3).join(', ')}${removed.length > 3 ? ` and ${removed.length - 3} more` : ''}.`)
  if (kept.length) rows.push(`${kept[0]}${kept.length > 1 ? ` (and ${kept.length - 1} more)` : ''}.`)
  return rows.join(' ')
}
