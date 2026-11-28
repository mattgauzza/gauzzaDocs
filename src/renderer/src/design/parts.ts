import { type Point, boxOf } from '../../../shared/design/geometry'
import { walk } from '../../../shared/design/model'
import type { Design, Layer, Override, Paint } from '../../../shared/design/types'
import { hitTest } from './selection'

// What the panel shows of an instance: the parts of its component that have text or a fill, what each shows now, and
// whether this instance overrides it. No DOM.

type Instance = Layer & { type: 'instance' }

/** One layer inside a component that an instance can override. */
export interface Part {
  id: string
  name: string
  /** the text it shows (null for a part with none) */
  text: string | null
  textChanged: boolean
  /** its color as #rrggbb(aa) (null for a part with no fill, or a gradient) */
  fill: string | null
  fillChanged: boolean
}

function hexOf(design: Design, paint: Paint | null | undefined): string | null {
  if (!paint) return null
  if (paint.type === 'color') return paint.color
  if (paint.type === 'style') return design.styles?.colors?.find(c => c.name === paint.ref)?.color ?? null
  return null
}

/** The parts of an instance's component that have text or a fill (shapes and text), in drawing order. */
export function partsOf(design: Design, inst: Instance): Part[] {
  const comp = design.components?.find(c => c.id === inst.component)
  if (!comp?.root) return []
  const over = inst.overrides ?? {}
  const out: Part[] = []
  walk([comp.root], l => {
    if (l.id === comp.root.id) return
    const o: Override | undefined = Object.hasOwn(over, l.id) ? over[l.id] : undefined
    if (l.type === 'text') {
      const own = l.runs?.[0]?.color ?? l.fill
      out.push({
        id: l.id,
        name: l.name,
        text: o?.text ?? (l.runs ?? []).map(r => r.text).join(''),
        textChanged: o?.text !== undefined,
        fill: hexOf(design, o?.fill ?? own),
        fillChanged: o?.fill !== undefined
      })
    } else if ((l.type === 'rect' || l.type === 'ellipse' || l.type === 'path') && (l.fill || o?.fill)) {
      out.push({ id: l.id, name: l.name, text: null, textChanged: false, fill: hexOf(design, o?.fill ?? l.fill), fillChanged: o?.fill !== undefined })
    }
  })
  return out
}

/** Overrides without one field of one part's override (a part left with nothing drops out). The original isn't changed. */
export function withoutOverride(overrides: Record<string, Override>, part: string, field: 'text' | 'fill'): Record<string, Override> {
  const out: Record<string, Override> = { ...overrides }
  if (!Object.hasOwn(out, part)) return out
  const { [field]: _gone, ...rest } = out[part]
  if (Object.keys(rest).length) out[part] = rest
  else delete out[part]
  return out
}

/**
 * The part under a point on the artboard, for an instance that isn't turned or scaled (its box is its x, y, width and
 * height): the point is mapped from the instance box onto the component's root box, and the topmost part drawn there
 * is the answer. null outside the box or when no part is there.
 */
export function partAt(design: Design, inst: Instance, pt: Point): Part | null {
  const comp = design.components?.find(c => c.id === inst.component)
  if (!comp?.root) return null
  const r = boxOf(comp.root)
  const [lx, ly] = [pt[0] - inst.x, pt[1] - inst.y]
  if (lx < 0 || ly < 0 || lx > inst.width || ly > inst.height) return null
  const q: Point = [r.x + (inst.width ? (lx * r.w) / inst.width : 0), r.y + (inst.height ? (ly * r.h) / inst.height : 0)]
  const board = { id: '', name: '', width: 0, height: 0, background: null, layers: [comp.root] }
  let hit = hitTest(board, q)
  while (hit?.type === 'group') {
    const inner = hitTest(board, q, { scope: hit.id })
    if (!inner || inner.id === hit.id) break
    hit = inner
  }
  return partsOf(design, inst).find(p => p.id === hit?.id) ?? null
}
