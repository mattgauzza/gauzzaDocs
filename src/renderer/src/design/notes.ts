import { frameTimes, layerAt, swapWord, unitState } from '../../../shared/design/animate'
import type { FontSource } from '../../../shared/design/fonts'
import { type Box, type Point, boundsOf, fin } from '../../../shared/design/geometry'
import { storedGlyphs } from '../../../shared/design/render'
import { cleanText, onPathOf, textOverflows, textRuns, textUnits } from '../../../shared/design/text'
import type { Artboard, Design, Layer, TextLayer } from '../../../shared/design/types'
import { type Matrix, type Placed, IDENTITY, apply, multiply, ownMatrix, placeAll } from './selection'

// What `gdocs look` says about a design next to its pictures: problems an agent should fix, in plain sentences, naming
// each layer by name and id. Pure (no DOM), so it's tested on its own.

/** Most notes given; past it, one line says how many more there are. */
const MAX_NOTES = 20
/** How far past an edge counts as past it, in px (less is rounding). */
const SLACK = 0.5

const oneLine = (s: unknown): string => cleanText(String(s ?? '')).replace(/\s+/g, ' ').trim()
const clip = (s: string): string => (s.length > 48 ? `${s.slice(0, 45).trimEnd()}...` : s)
const named = (l: Layer): string => `layer ${oneLine(l.name) || l.type} (${l.id})`

/** A layer's box on the artboard, through its own and its groups' rotation and scale. */
function outline(box: Box, m: Matrix): Box {
  const corners: Point[] = [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]]
  return boundsOf(corners.map(p => apply(m, p)))
}

export function lookTimes(at: string | undefined, frames: number | undefined, duration: number, fps = 30): number[] | null {
  if (at !== undefined) {
    const parts = typeof at === 'string' ? at.split(',', 31).map(part => part.trim()) : []
    const times = parts.map(Number)
    if (!parts.length || parts.length > 30 || parts.some((part, i) =>
      !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(part) ||
      !Number.isFinite(times[i]) || times[i] < 0 || times[i] > duration
    )) throw new Error('--at takes seconds like 0.5,1.2')
    return times
  }
  if (frames === undefined) return null
  if (!Number.isInteger(frames) || frames < 1 || frames > 30) throw new Error('--frames takes a whole number from 1 to 30')
  if (frames === 1) return [0]
  const times = frameTimes(duration, fps)
  const last = times.length - 1
  if (last === 0) return Array<number>(frames).fill(0)
  return Array.from({ length: frames }, (_, i) => {
    const index = i * last / (frames - 1)
    return frames <= times.length ? times[Math.round(index)] : index / fps
  })
}

type Span = { first: number; end: number }

/** First sampled frame where this word shows (or, for a swap, where it has already passed). */
function firstFrame(times: number[], match: (seconds: number) => boolean): number {
  let low = 0
  let high = times.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (match(times[mid])) high = mid
    else low = mid + 1
  }
  return low
}

function fastWord(layer: TextLayer, fonts: FontSource, times: number[], duration: number, visible: Span[]): string | undefined {
  const fx = layer.timing?.text
  if (!fx || !visible.length || storedGlyphs(fonts, layer, undefined, textRuns(layer)) !== null) return
  const swap = fx.effect === 'word-swap'
  if (!swap && (fx.by !== 'word' || !['typewriter', 'fade', 'rise', 'pop'].includes(fx.effect))) return
  const words = new Map<number, { text: string; drawn: boolean }>()
  let count = 0
  for (const part of textUnits(layer, fonts, 'word')) {
    count = Math.max(count, part.index + 1)
    if (part.index < 0) continue
    const word = words.get(part.index) ?? { text: '', drawn: false }
    word.text += part.text
    word.drawn ||= !!part.d
    words.set(part.index, word)
  }
  const start = layer.timing?.start ?? 0
  const hold = fx.hold ?? 0.8
  for (const [index, word] of words) {
    if (!word.drawn) continue
    const first = firstFrame(times, swap
      ? seconds => swapWord(count, seconds, start, hold) >= index
      : seconds => unitState(fx, index, seconds, start, 0).opacity >= 0.0005)
    const end = swap ? firstFrame(times, seconds => swapWord(count, seconds, start, hold) > index) : times.length
    for (const span of visible) {
      const from = Math.max(first, span.first)
      const to = Math.min(end, span.end)
      if (from < to && (times[to] ?? duration) - times[from] < 0.3 - 1e-9) return clip(oneLine(word.text))
    }
  }
}

function sampleText(p: Placed, board: Artboard, times: number[], checkWords: boolean): { visible: Span[]; leaves?: number } {
  const chain = [...p.ancestors, p.layer].map(layer => ({ layer, own: ownMatrix(layer) }))
  const visible: Span[] = []
  let leaves: number | undefined
  let first: number | undefined
  const tolerance = 1e-7
  const pastEdge = (b: Box) => b.x < -tolerance || b.y < -tolerance ||
    b.x + b.w > board.width + tolerance || b.y + b.h > board.height + tolerance
  let hasBeenInside = !pastEdge(outline(p.box, p.matrix))
  for (const [index, seconds] of times.entries()) {
    let matrix = IDENTITY
    let shown = true
    for (const { layer, own } of chain) {
      const motion = layerAt(layer, seconds, board)
      if (motion.hidden || fin(layer.opacity, 1) * motion.opacity < 0.0005) {
        shown = false
        break
      }
      matrix = multiply(matrix, motion.matrix ? multiply(motion.matrix, own) : own)
    }
    if (shown) {
      const b = outline(p.box, matrix)
      if (!pastEdge(b)) hasBeenInside = true
      else if (leaves === undefined && hasBeenInside) leaves = seconds
      shown = b.x + b.w > 0 && b.y + b.h > 0 && b.x < board.width && b.y < board.height
    }
    if (checkWords) {
      if (shown) first ??= index
      else if (first !== undefined) {
        visible.push({ first, end: index })
        first = undefined
      }
    } else if (leaves !== undefined) break
  }
  if (first !== undefined) visible.push({ first, end: times.length })
  return { visible, leaves }
}

/** Readability and movement notes from the frames the artboard will play. */
export function animationNotes(design: Design, fonts: FontSource): string[] {
  const notes: string[] = []
  for (const board of design.artboards) {
    if (!board.animation) continue
    const { duration, fps } = board.animation
    const times = frameTimes(duration, fps)
    for (const p of placeAll(board.layers)) {
      const layer = p.layer
      if (p.hidden || layer.type !== 'text') continue
      const checkWords = !!layer.timing?.text
      if (!checkWords && !layer.timing && !p.ancestors.some(group => group.timing)) continue
      const { visible, leaves } = sampleText(p, board, times, checkWords)
      const name = oneLine(layer.name) || layer.id
      const word = fastWord(layer, fonts, times, duration, visible)
      if (word) notes.push(`"${word}" in ${name} is on screen for under 0.3 seconds.`)
      if (leaves !== undefined) notes.push(`${name} leaves the artboard at ${Number(leaves.toFixed(3))}s.`)
    }
  }
  return notes
}

/**
 * Notes for every artboard, in drawing order: visible text that doesn't fit its box (it runs past it), and visible
 * layers at the top of an artboard that go past its edge or sit wholly outside it (and so don't show).
 */
export function designNotes(design: Design, fonts: FontSource): string[] {
  const notes: string[] = []
  design.artboards.forEach((board, i) => {
    const where = `Artboard ${oneLine(board.name) || i + 1}`
    for (const p of placeAll(board.layers, board)) {
      if (p.hidden) continue
      const l = p.layer
      if (l.type === 'text' && textOverflows(l, fonts)) {
        const text = oneLine((l.runs ?? []).map(r => r?.text ?? '').join(''))
        // text along a path that's longer than the path stops at its end (R28)
        notes.push(
          onPathOf(l)
            ? `${where}: the text "${clip(text)}" in ${named(l)} is longer than its path, so the end doesn't show.`
            : `${where}: the text "${clip(text)}" in ${named(l)} doesn't fit its box and runs past it.`
        )
      }
      if (p.ancestors.length) continue
      const b = outline(p.box, p.matrix)
      const W = board.width
      const H = board.height
      if (b.x + b.w <= 0 || b.y + b.h <= 0 || b.x >= W || b.y >= H) notes.push(`${where}: ${named(l)} is outside the artboard, so it doesn't show.`)
      else if (b.x < -SLACK || b.y < -SLACK || b.x + b.w > W + SLACK || b.y + b.h > H + SLACK) notes.push(`${where}: ${named(l)} goes past the edge of the artboard.`)
    }
  })
  if (notes.length <= MAX_NOTES) return notes
  return [...notes.slice(0, MAX_NOTES), `And ${notes.length - MAX_NOTES} more notes like these.`]
}
