import { boxOf, centerOf } from './geometry'
import { IDENTITY, mul, scale, translate, type Matrix } from './path'
import type { Artboard, Ease, Layer, TextEffect, Track } from './types'

export function ease(kind: Ease, t: number): number {
  switch (kind) {
    case 'linear': return t
    case 'in': return t ** 3
    case 'out': return 1 - (1 - t) ** 3
    case 'in-out': return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2
    case 'step': return t < 1 ? 0 : 1
  }
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

function interpolateFill(from: string, to: string, t: number): string {
  const channels = (color: string): string => {
    const hex = color.slice(1)
    return hex.length === 3 ? [...hex].map(digit => digit.repeat(2)).join('') : hex
  }
  const a = channels(from)
  const b = channels(to)
  let result = '#'
  for (let i = 0; i < Math.max(a.length, b.length); i += 2) {
    const left = parseInt(a.slice(i, i + 2) || 'ff', 16)
    const right = parseInt(b.slice(i, i + 2) || 'ff', 16)
    result += Math.round(lerp(left, right, t)).toString(16).padStart(2, '0')
  }
  return result
}

export function sample(track: Track, s: number): number | string {
  const { keys } = track
  const first = keys[0]
  if (!first) {
    if (track.prop === 'fill') return ''
    return track.prop === 'opacity' || track.prop === 'scale' ? 1 : 0
  }
  if (s < first.at) return first.value
  const next = keys.findIndex(key => key.at > s)
  if (next < 0) return keys[keys.length - 1].value
  const left = keys[next - 1]
  const right = keys[next]
  const t = ease(left.ease ?? 'in-out', (s - left.at) / (right.at - left.at))
  if (t === 0) return left.value
  if (typeof left.value === 'number' && typeof right.value === 'number') return lerp(left.value, right.value, t)
  return interpolateFill(String(left.value), String(right.value), t)
}

function backOut(t: number): number {
  const overshoot = 1.70158
  return 1 + (t - 1) ** 2 * ((overshoot + 1) * (t - 1) + overshoot)
}

const TEXT_STAGGER = { letter: 0.05, word: 0.12, line: 0.25 }

export function unitState(fx: TextEffect, i: number, s: number, start: number, emSize: number): {
  dy: number; scale: number; opacity: number
} {
  const begins = start + i * (fx.stagger ?? TEXT_STAGGER[fx.by])
  const elapsed = s - begins
  const state = { dy: 0, scale: 1, opacity: 1 }
  // Decimal times may reach the same frame through slightly different floating-point sums.
  if (elapsed < -Number.EPSILON * Math.max(1, Math.abs(begins))) return { ...state, opacity: 0 }
  const length = fx.length ?? 0.4
  if (fx.effect === 'typewriter' || elapsed >= length || length === 0) return state
  const t = Math.max(0, elapsed) / length
  const progress = ease('in-out', t)
  switch (fx.effect) {
    case 'fade': state.opacity = progress; break
    case 'rise':
      state.opacity = progress
      state.dy = 0.5 * emSize * (1 - progress)
      break
    case 'pop': state.scale = t === 0 ? 0.6 : lerp(0.6, 1, backOut(t)); break
  }
  return state
}

/** Index of the word on screen, or -1 before the first word. */
export function swapWord(count: number, s: number, start: number, hold: number): number {
  if (s < start || count === 0) return -1
  const index = Math.floor((s - start) / hold)
  if (index >= count - 1) return count - 1
  // Multiplying the hold and adding the start can accumulate rounding in the boundary.
  const next = start + (index + 1) * hold
  const tolerance = 2 * Number.EPSILON * Math.max(Math.abs(s), Math.abs(next))
  return next - s <= tolerance ? index + 1 : index
}

interface EffectState { dx: number; dy: number; scale: number; opacity: number }

export function effectState(effect: string | undefined, phase: number, entering: boolean, short: number): EffectState {
  const t = entering ? phase : 1 - phase
  const state = { dx: 0, dy: 0, scale: 1, opacity: 1 }
  const progress = ease('in-out', t)
  const distance = short * 0.08 * (entering ? 1 : -1) * (1 - progress)
  switch (effect) {
    case 'fade': state.opacity = progress; break
    case 'rise': state.dy = distance; break
    case 'drop': state.dy = -distance; break
    case 'slide-left': state.dx = distance; break
    case 'slide-right': state.dx = -distance; break
    case 'pop': state.scale = t === 0 ? 0.6 : lerp(0.6, 1, backOut(t)); break
  }
  return state
}

export interface Motion { matrix: Matrix | null; opacity: number; fill?: string; hidden: boolean }

export function layerAt(l: Layer, s: number, board: Artboard): Motion {
  const { timing } = l
  const motion: Motion = { matrix: null, opacity: 1, hidden: false }
  if (!timing) return motion
  const { start, end } = timing
  if ((start !== undefined && s < start) || (end !== undefined && s >= end)) {
    return { ...motion, hidden: true }
  }

  const [cx, cy] = centerOf(boxOf(l))
  let x = 0
  let y = 0
  let rotation = 0
  let factor = 1
  for (const track of timing.tracks ?? []) {
    const value = sample(track, s)
    switch (track.prop) {
      case 'x': x = Number(value); break
      case 'y': y = Number(value); break
      case 'rotation': rotation = Number(value) % 360; break
      case 'scale': factor = Number(value); break
      case 'opacity': motion.opacity = Number(value); break
      case 'fill': if (value) motion.fill = String(value); break
    }
  }

  function append(matrix: Matrix) {
    motion.matrix = motion.matrix ? mul(matrix, motion.matrix) : matrix
  }

  function aboutCenter(matrix: Matrix): Matrix {
    return mul(translate(cx, cy), mul(matrix, translate(-cx, -cy)))
  }

  if (rotation || factor !== 1) {
    const radians = rotation * Math.PI / 180
    const cos = Math.cos(radians) * factor
    const sin = Math.sin(radians) * factor
    append(aboutCenter([cos, sin, -sin, cos, 0, 0]))
  }
  if (x || y) append(translate(x, y))

  const short = Math.min(board.width, board.height)
  function applyEffect(effect: EffectState) {
    if (effect.scale !== 1) append(aboutCenter(scale(effect.scale)))
    if (effect.dx || effect.dy) append(translate(effect.dx, effect.dy))
    motion.opacity *= effect.opacity
  }

  const inLength = timing.inLength ?? 0.5
  const sinceStart = Math.max(0, s - (start ?? 0))
  if (timing.in && sinceStart < inLength) {
    applyEffect(effectState(timing.in, sinceStart / inLength, true, short))
  }
  const outLength = timing.outLength ?? 0.5
  const exitEnd = end ?? board.animation?.duration
  if (timing.out && exitEnd !== undefined && exitEnd - s < outLength) {
    const untilEnd = Math.max(0, exitEnd - s)
    applyEffect(effectState(timing.out, 1 - untilEnd / outLength, false, short))
  }
  if (motion.matrix?.every((v, i) => v === IDENTITY[i])) motion.matrix = null
  return motion
}

export function noAnimation(board: Artboard): string {
  return `${board.name} has no animation. Add some with gdocs design animate, or export a PNG.`
}

export function animationLength(board: Artboard): number {
  return board.animation?.duration ?? 0
}

export function frameTimes(duration: number, fps: number): number[] {
  const times = [0]
  if (!(fps > 0) || !Number.isFinite(fps) || !Number.isFinite(duration)) return times
  for (let i = 1; i / fps < duration; i++) times.push(i / fps)
  return times
}
