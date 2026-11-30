import { frameTimes, layerAt, swapWord, unitState } from '../../../shared/design/animate'
import type { FontSource } from '../../../shared/design/fonts'
import { type Box, type Point, boundsOf, boxOf, fin } from '../../../shared/design/geometry'
import { storedGlyphs } from '../../../shared/design/render'
import { cleanText, onPathOf, OutlinesTooLong, textOverflows, textRuns, textUnits } from '../../../shared/design/text'
import type { Artboard, Design, Layer, TextLayer } from '../../../shared/design/types'
import { type Matrix, IDENTITY, apply, multiply, ownMatrix, placeAll } from './selection'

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
type Group = Extract<Layer, { type: 'group' }>
type Spend = (amount: number) => void
class NoteBudgetSpent extends Error {}

function* textLayers(layers: Layer[], spend: Spend, ancestors: Group[] = [], outer: Matrix = IDENTITY):
  Generator<{ layer: TextLayer; ancestors: Group[]; matrix: Matrix }> {
  for (const layer of layers) {
    spend(1)
    if (!layer.visible || fin(layer.opacity, 1) < 0.0005) continue
    if (layer.type === 'text') yield { layer, ancestors, matrix: multiply(outer, ownMatrix(layer)) }
    else if (layer.type === 'group' && layer.children?.length) {
      // The first child of a clipped group is mask artwork whenever it is visible.
      const hasMask = layer.clip && layer.children.length > 1
      const children = hasMask ? layer.children.slice(1) : layer.children
      yield* textLayers(children, spend, [...ancestors, layer], multiply(outer, ownMatrix(layer)))
    }
  }
}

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

function fastWord(layer: TextLayer, fonts: FontSource, times: number[], duration: number, visible: Span[], spend: Spend): string | undefined {
  const fx = layer.timing?.text
  if (!fx || !visible.length || storedGlyphs(fonts, layer, undefined, textRuns(layer)) !== null) return
  const swap = fx.effect === 'word-swap'
  if (!swap && (fx.by !== 'word' || !['typewriter', 'fade', 'rise', 'pop'].includes(fx.effect))) return
  spend((layer.runs ?? []).reduce((length, run) => length + (run?.text.length ?? 0), 0) * 4)
  const words = new Map<number, { text: string; drawn: boolean }>()
  let count = 0
  for (const part of textUnits(layer, fonts, 'word', undefined, { left: 1_000_000 })) {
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
    spend(32)
    const first = firstFrame(times, swap
      ? seconds => swapWord(count, seconds, start, hold) >= index
      : seconds => unitState(fx, index, seconds, start, 0).opacity >= 0.0005)
    const end = swap ? firstFrame(times, seconds => swapWord(count, seconds, start, hold) > index) : times.length
    for (const span of visible) {
      spend(1)
      const from = Math.max(first, span.first)
      const to = Math.min(end, span.end)
      if (from < to && (times[to] ?? duration) - times[from] < 0.3 - 1e-9) return clip(oneLine(word.text))
    }
  }
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/** A hard rectangle's transformed box can rule out text wholly outside the clip. */
function rectangularMask(layer: Layer): Layer | undefined {
  if (layer.type !== 'group' || !layer.clip || layer.children.length < 2 ||
      layer.maskMode === 'alpha' || layer.maskMode === 'luminance') return
  const mask = layer.children[0]
  if (mask.type === 'rect' && mask.visible) return mask
}

function sampleText(
  layer: TextLayer, ancestors: Group[], atRest: Matrix, board: Artboard, times: number[], checkWords: boolean, spend: Spend
): { visible: Span[]; leaves?: number } {
  const chain = [...ancestors, layer].map(layer => {
    const mask = rectangularMask(layer)
    return { layer, own: ownMatrix(layer), mask: mask && { layer: mask, own: ownMatrix(mask) } }
  })
  const timed = chain.flatMap(part => part.mask ? [part.layer, part.mask.layer] : [part.layer])
  const dynamic = timed.some(l => l.timing?.in || l.timing?.out ||
    l.timing?.tracks?.some(track => track.prop !== 'fill' && track.keys.length))
  const movingMask = chain.some(({ mask }) => mask?.layer.timing?.start !== undefined || mask?.layer.timing?.end !== undefined)
  const visible: Span[] = []
  if (!checkWords && !dynamic) return { visible }
  const start = Math.max(0, ...chain.map(part => part.layer.timing?.start ?? 0))
  const end = Math.min(Infinity, ...chain.map(part => part.layer.timing?.end ?? Infinity))
  const firstSample = firstFrame(times, seconds => seconds >= start)
  const afterLast = firstFrame(times, seconds => seconds >= end)
  if (firstSample >= afterLast) return { visible }
  const box = boxOf(layer)
  const artboard = { x: 0, y: 0, w: board.width, h: board.height }
  const workPerFrame = timed.reduce((work, part) =>
    work + 1 + (part.timing?.tracks ?? []).reduce((keys, track) => keys + track.keys.length, 0), 0)
  let leaves: number | undefined
  let first: number | undefined
  const tolerance = 1e-7
  const pastEdge = (b: Box) => b.x < -tolerance || b.y < -tolerance ||
    b.x + b.w > board.width + tolerance || b.y + b.h > board.height + tolerance
  let hasBeenInside = !pastEdge(outline(box, atRest))
  // Static transforms and opacity give one visibility span, even on a long timeline.
  const sampleEnd = dynamic || movingMask ? afterLast : firstSample + 1
  for (let index = firstSample; index < sampleEnd; index++) {
    spend(workPerFrame)
    const seconds = times[index]
    let matrix = IDENTITY
    let shown = true
    const clips: Box[] = []
    for (const { layer, own, mask } of chain) {
      const motion = layerAt(layer, seconds, board)
      if (motion.hidden || fin(layer.opacity, 1) * motion.opacity < 0.0005) {
        shown = false
        break
      }
      matrix = multiply(matrix, motion.matrix ? multiply(motion.matrix, own) : own)
      if (mask) {
        const motion = layerAt(mask.layer, seconds, board)
        if (!motion.hidden) {
          const clipMatrix = multiply(matrix, motion.matrix ? multiply(motion.matrix, mask.own) : mask.own)
          clips.push(outline(boxOf(mask.layer), clipMatrix))
        }
      }
    }
    if (shown) {
      const b = outline(box, matrix)
      if (clips.every(clip => overlaps(b, clip))) {
        if (!pastEdge(b)) hasBeenInside = true
        else if (leaves === undefined && hasBeenInside) leaves = seconds
        shown = overlaps(b, artboard)
      } else shown = false
    }
    if (checkWords) {
      if (shown) first ??= index
      else if (first !== undefined) {
        visible.push({ first, end: index })
        first = undefined
      }
    } else if (leaves !== undefined) break
  }
  if (first !== undefined) visible.push({ first, end: afterLast })
  return { visible, leaves }
}

/** Readability and movement notes from the frames the artboard will play. */
export function animationNotes(design: Design, fonts: FontSource, start = 0, end = design.artboards.length): string[] {
  const notes: string[] = []
  let budget = 300_000
  const spend: Spend = amount => {
    budget -= amount
    if (budget < 0) throw new NoteBudgetSpent()
  }
  try {
    for (let index = start; index < end; index++) {
      const board = design.artboards[index]
      if (!board.animation) continue
      const { duration, fps } = board.animation
      const times = frameTimes(duration, fps)
      const where = end - start > 1 ? `Artboard ${index + 1} (${oneLine(board.name) || board.id}): ` : ''
      for (const { layer, ancestors, matrix } of textLayers(board.layers, spend)) {
        const checkWords = !!layer.timing?.text
        if (!checkWords && !layer.timing && !ancestors.some(group => group.timing)) continue
        const { visible, leaves } = sampleText(layer, ancestors, matrix, board, times, checkWords, spend)
        const name = oneLine(layer.name) || layer.id
        const word = fastWord(layer, fonts, times, duration, visible, spend)
        if (word) notes.push(`${where}"${word}" in ${name} is on screen for under 0.3 seconds.`)
        if (leaves !== undefined) notes.push(`${where}${name} leaves the artboard at ${Number(leaves.toFixed(3))}s.`)
      }
    }
  } catch (error) {
    if (!(error instanceof NoteBudgetSpent || error instanceof OutlinesTooLong)) throw error
    notes.push('Animation notes stopped after checking part of the selection.')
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
