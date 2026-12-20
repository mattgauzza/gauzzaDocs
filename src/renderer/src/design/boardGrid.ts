import { rowStarts } from '../../../shared/design/boardRows'
import type { Artboard, Design } from '../../../shared/design/types'

// How the canvas lays artboards out: in rows read left to right, in their order, broken where that shows them largest,
// as close to a block as it can be, unless the design says how many go in each row (boardRows).

/** Screen pixels around and between artboards, and the height of a name above one. */
export const PAD = 48
export const GAP = 48
const LABEL = 24

type Size = Pick<Artboard, 'width' | 'height' | 'reference'>

/** An artboard's reference is kept next to it, at its size, when it's shown beside it. */
const beside = (a: Size): boolean => a.reference?.placement === 'beside'
const across = (a: Size, zoom: number): number => a.width * zoom * (beside(a) ? 2 : 1) + (beside(a) ? GAP : 0)

/** Changes when artboards (or references beside them) come or go: the rows are chosen again. */
export const gridCells = (design: Design): number => design.artboards.reduce((n, a) => n + (beside(a) ? 2 : 1), 0)

/** The index each row starts at when artboards fill rows `width` px wide. One wider than that has a row of its own. */
function wrap(boards: Size[], zoom: number, width: number): number[] {
  const starts: number[] = []
  let x = Infinity
  boards.forEach((a, i) => {
    const w = across(a, zoom)
    if (x + GAP + w > width) {
      starts.push(i)
      x = w
    } else x += GAP + w
  })
  return starts
}

/** Where each artboard's name and drawing go, in px from the top left of them all, and the room they take. */
export function placeBoards(boards: Size[], starts: number[], zoom: number): { width: number; height: number; at: { x: number; y: number }[] } {
  const at: { x: number; y: number }[] = []
  const rows = [0, ...starts.filter(s => s > 0 && s < boards.length)]
  let [width, y] = [0, 0]
  rows.forEach((from, r) => {
    const row = boards.slice(from, rows[r + 1])
    const tall = Math.max(0, ...row.map(a => a.height * zoom))
    let x = 0
    for (const a of row) {
      at.push({ x, y: y + (tall - a.height * zoom) / 2 })
      x += across(a, zoom) + GAP
    }
    width = Math.max(width, x - GAP)
    y += LABEL + tall + GAP
  })
  return { width, height: y - GAP, at }
}

/** The largest zoom, 2% to 100%, at which every artboard fits a canvas of this size, and the rows that do it. */
export function fitBoards(design: Design, width: number, height: number): { starts: number[]; zoom: number } {
  const boards = design.artboards
  if (!boards.length) return { starts: [], zoom: 1 }
  // a pixel to spare, so a fraction of one never makes the canvas scroll
  const [w, h] = [width - 2 * PAD - 1, height - 2 * PAD - 1]
  const fits = (starts: number[], zoom: number) => {
    const all = placeBoards(boards, starts, zoom)
    return all.width <= w && all.height <= h
  }
  const chosen = design.boardRows && rowStarts(design.boardRows, boards.length)
  // in thousandths: the last one that fits
  let [low, high] = [20, 1000]
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(chosen ?? wrap(boards, mid / 1000, w), mid / 1000)) low = mid
    else high = mid - 1
  }
  const zoom = low / 1000
  if (chosen) return { starts: chosen, zoom }
  // as few rows as that takes, then as narrow as they can be: 12 icons are 4, 4 and 4 rather than 5, 5 and 2
  const widest = wrap(boards, zoom, w)
  if (!fits(widest, zoom)) return { starts: widest, zoom }
  let starts = widest
  let [narrow, wide] = [0, w]
  while (wide - narrow > 0.5) {
    const mid = (narrow + wide) / 2
    const tried = wrap(boards, zoom, mid)
    if (tried.length <= widest.length && fits(tried, zoom)) [starts, wide] = [tried, mid]
    else narrow = mid
  }
  return { starts, zoom }
}
