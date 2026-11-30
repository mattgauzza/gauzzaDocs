import type { Artboard, Keyframe, Layer, LayerEffect, TextEffect, Timing, TrackProp } from '../../../shared/design/types'
import { layerRows } from './layerRows'

const MAJOR_TICK_PX = 60

export function timeScale(duration: number, width: number) {
  const toX = (s: number) => duration > 0 ? s * width / duration : 0
  const toS = (x: number) => width > 0 ? x * duration / width : 0
  const ticks: { s: number; major: boolean; label: string }[] = []
  if (duration <= 0 || width <= 0) return { toX, toS, ticks }

  const minimum = Math.max(1, toS(MAJOR_TICK_PX))
  const decade = 10 ** Math.floor(Math.log10(minimum))
  const majorStep = decade * [1, 2, 5, 10].find(step => step * decade >= minimum)!
  const step = majorStep / 2
  for (let i = 0; i <= Math.floor(duration / step); i++) {
    const s = i * step
    ticks.push({ s, major: i % 2 === 0, label: `${s}s` })
  }
  return { toX, toS, ticks }
}

export function snapTime(s: number, fps: number): number {
  return Math.round(s * fps) / fps
}

export function playheadAt(start: number, startClock: number, now: number, duration: number, loop: boolean) {
  const elapsed = start + Math.max(0, now - startClock) / 1000
  if (duration <= 0) return { s: 0, done: true }
  if (loop) return { s: elapsed % duration, done: false }
  return { s: Math.min(elapsed, duration), done: elapsed >= duration }
}

export function timelineRows(board: Artboard, open: Set<string>): { layer: Layer; depth: number }[] {
  return layerRows(board, open).map(({ layer, depth }) => ({ layer, depth }))
}

export type BarPart = 'start' | 'end' | 'move'
export interface BarSpan { start: number; end: number }

const clamp = (value: number, max: number, min = 0) => Math.min(max, Math.max(min, value))

export function barSpan(timing: Timing | undefined, duration: number): BarSpan {
  const start = clamp(timing?.start ?? 0, duration)
  return { start, end: clamp(timing?.end ?? duration, duration, start) }
}

export function barDrag(timing: Timing | undefined, part: BarPart, ds: number, duration: number, fps = 30): BarSpan {
  const { start, end } = barSpan(timing, duration)
  const frame = Math.min(duration, 1 / fps)
  if (part === 'move') {
    const originalStart = timing?.start ?? 0
    const length = clamp((timing?.end ?? duration) - originalStart, duration)
    const at = clamp(originalStart + ds, duration - length)
    return { start: at, end: at + length }
  }
  if (part === 'start') {
    const fixed = Math.max(end, frame)
    return { start: clamp(start + ds, fixed - frame), end: fixed }
  }
  const fixed = Math.min(start, duration - frame)
  return { start: fixed, end: clamp(end + ds, duration, fixed + frame) }
}

export const KEY_LABELS: Record<TrackProp, string> = {
  x: 'Move x', y: 'Move y', scale: 'Scale', rotation: 'Turn', opacity: 'Opacity', fill: 'Color'
}

export const EFFECT_LABELS: Record<LayerEffect, string> = {
  fade: 'Fade', rise: 'Rise', drop: 'Drop', 'slide-left': 'Slide in from the left',
  'slide-right': 'Slide in from the right', pop: 'Pop'
}

export const TEXT_EFFECT_LABELS: Record<TextEffect['effect'], string> = {
  typewriter: 'Type in', fade: 'Fade', rise: 'Rise', pop: 'Pop', 'word-swap': 'Word swap'
}

export interface KeyMark { prop: TrackProp; at: number }

export function keyMarks(layer: Layer): KeyMark[] {
  return (layer.timing?.tracks ?? []).flatMap(({ prop, keys }) => keys.map(({ at }) => ({ prop, at })))
    .sort((a, b) => a.at - b.at)
}

export function keyHere(layer: Layer, prop: TrackProp, s: number, fps = 30): Keyframe | null {
  let nearest: Keyframe | null = null
  let closest = Infinity
  for (const key of layer.timing?.tracks?.find(track => track.prop === prop)?.keys ?? []) {
    const distance = Math.abs(key.at - s)
    if (distance <= 0.5 / fps + Number.EPSILON * Math.max(s, key.at) && distance < closest) {
      nearest = key
      closest = distance
    }
  }
  return nearest
}

export const secondsLabel = (seconds: number) => `${Number(seconds.toFixed(2))}s`
