import type { CSSProperties } from 'react'
import { type Range, addr } from '../../../shared/sheet/address'
import type { Cell } from '../../../shared/types'

/** The same cell as when it was taken: not replaced by an edit, though its formula (or the array formula that fills it) may have a new result. */
const same = (now: Cell | undefined, then: Cell | undefined) =>
  now === then || (!!then && !!(now?.f || now?.spill) && now.f === then.f && now.spill === then.spill && now.s === then.s && now.note === then.note && now.validation === then.validation)

/**
 * Are the cut or copied cells still where they were taken from? Edits replace the cells they change, so an edited source,
 * or rows and columns that moved, no longer match: they lose their outline, and pasting a cut leaves them as they are.
 */
export function sourceStands(cells: Record<string, Cell>, clip: { sourceRows: number[]; sourceCols: number[]; cells: (Cell | undefined)[][] }): boolean {
  return clip.sourceRows.every((r, i) => clip.sourceCols.every((c, j) => same(cells[addr(r, c)], clip.cells[i][j])))
}

export type Pane = 'corner' | 'top' | 'left' | 'body'
/**
 * The part of a range in each pane of a sheet with `fr` frozen rows and `fc` frozen columns. `open` lists the sides
 * where the range goes on in the next pane, which get no line.
 */
export function paneParts(g: Range, fr: number, fc: number): { pane: Pane; g: Range; open: string }[] {
  const out: { pane: Pane; g: Range; open: string }[] = []
  for (const top of [true, false]) for (const left of [true, false]) {
    const p = {
      r1: top ? g.r1 : Math.max(g.r1, fr), r2: top ? Math.min(g.r2, fr - 1) : g.r2,
      c1: left ? g.c1 : Math.max(g.c1, fc), c2: left ? Math.min(g.c2, fc - 1) : g.c2
    }
    if (p.r1 > p.r2 || p.c1 > p.c2) continue
    const open = (p.r1 > g.r1 ? 't' : '') + (p.r2 < g.r2 ? 'b' : '') + (p.c1 > g.c1 ? 'l' : '') + (p.c2 < g.c2 ? 'r' : '')
    out.push({ pane: top ? (left ? 'corner' : 'top') : left ? 'left' : 'body', g: p, open })
  }
  return out
}

/** The moving dashes around cells that were cut or copied, until they're pasted (cut) or Escape is pressed. */
export function CopyOutline(props: { left: number; top: number; width: number; height: number; open: string }) {
  const { open, ...box } = props
  const sides = Object.fromEntries([...open].map(side => ['--' + side, 0]))
  return <div className="sg-copied" style={{ ...box, ...sides } as CSSProperties} />
}
