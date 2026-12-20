/** How many artboards each row of the canvas holds, the last number for every row after it: [4] is 4 across, [1, 5] one and then fives. */
export type BoardRows = number[]

export const MAX_ROWS = 100
export const MAX_ACROSS = 10_000
export const ONE_ROW: BoardRows = [MAX_ACROSS]
export const ONE_COLUMN: BoardRows = [1]
export const ROWS_HELP = `1 to ${MAX_ROWS} whole numbers from 1 to ${MAX_ACROSS.toLocaleString('en-US')}`

/** `v` as rows, or null when it isn't. */
export function boardRows(v: unknown): BoardRows | null {
  if (!Array.isArray(v) || !v.length || v.length > MAX_ROWS) return null
  return v.every(n => Number.isInteger(n) && n >= 1 && n <= MAX_ACROSS) ? [...v] as BoardRows : null
}

/** Rows as typed: "4" or "1, 5". null when they can't be read. */
export function parseRows(text: string): BoardRows | null {
  const parts = text.trim().split(/[\s,]+/)
  return parts.every(p => /^\d+$/.test(p)) ? boardRows(parts.map(Number)) : null
}

/** The index each row starts at, for `count` artboards. */
export function rowStarts(rows: BoardRows, count: number): number[] {
  const starts: number[] = []
  for (let at = 0, r = 0; at < count; at += rows[Math.min(r++, rows.length - 1)]) starts.push(at)
  return starts
}
