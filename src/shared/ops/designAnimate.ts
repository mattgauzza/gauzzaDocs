import { walk } from '../design/model'
import type { Artboard, Ease, Keyframe, Layer, LayerEffect, TextEffect, Timing, TrackProp } from '../design/types'
import { checkedAnimationTiming, isColor, MAX_COORD, MAX_DURATION, MAX_KEYS, TOO_LONG } from '../design/validate'
import type { AgentOp } from '../types'
import type { Change } from './design'
import { bool, number, oneOf } from './designLayers'
import { OpError } from './types'

export const TRACK_PROPS = ['x', 'y', 'scale', 'rotation', 'opacity', 'fill'] as const
const EFFECTS = ['fade', 'rise', 'drop', 'slide-left', 'slide-right', 'pop'] as const
const MIN_DURATION = 0.1
const MAX_FPS = 60
const SAME_TIME = 0.001

export interface AnimatePatch {
  start?: number | null
  end?: number | null
  in?: LayerEffect | 'none'
  out?: LayerEffect | 'none'
  inLength?: number
  outLength?: number
  keys?: ({ prop: TrackProp; at: number; value: number | string; ease?: Ease })[]
  removeKeys?: { prop: TrackProp; at: number }[]
  text?: TextEffect | 'none'
  clear?: boolean
}

const reject = (message: string): never => { throw new OpError(message) }

function entriesOf(v: unknown, name: string): Record<string, unknown>[] {
  if (v === undefined) return []
  if (!Array.isArray(v)) throw new OpError(`${name} must be a list`)
  return Array.from(v, item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new OpError(`${name} needs a property and time for each keyframe`)
    return item
  })
}

function keyPlace(entry: Record<string, unknown>): { prop: TrackProp; at: number } {
  return {
    prop: oneOf('prop', entry.prop, TRACK_PROPS),
    at: number('keyframe time', entry.at, 0, MAX_DURATION)
  }
}

function frameOf(entry: Record<string, unknown>, prop: TrackProp, at: number): Keyframe {
  const value = prop === 'fill' ? entry.value : number(`${prop} key value`, entry.value)
  if (prop === 'fill' && !isColor(value)) throw new OpError('fill keys need a color like #rrggbb')
  const frame = { at, value, ...(entry.ease === undefined ? {} : { ease: entry.ease }) }
  return checkedAnimationTiming({ tracks: [{ prop, keys: [frame] }] }, reject).tracks![0].keys[0]
}

function removeKey(timing: Timing, prop: TrackProp, at: number): void {
  const track = timing.tracks?.find(t => t.prop === prop)
  if (!track) return
  let nearest: number | undefined
  let bestDistance = Infinity
  for (const key of track.keys) {
    const distance = Math.abs(key.at - at)
    // Decimal time differences can round up at the inclusive boundary.
    const tolerance = SAME_TIME + Number.EPSILON * Math.max(key.at, at)
    if (distance <= tolerance && distance < bestDistance) {
      nearest = key.at
      bestDistance = distance
    }
  }
  if (nearest !== undefined) track.keys = track.keys.filter(k => k.at !== nearest)
}

/** Edits a copy for both the persisted op and the timeline preview. Assign only after the patch validates. */
export function applyAnimate(layer: Layer, patch: AnimatePatch, _board: Artboard): void {
  const clear = patch.clear === undefined ? false : bool('clear', patch.clear)
  const timing: Timing = clear || !layer.timing ? {} : { ...layer.timing }
  if (timing.tracks) timing.tracks = timing.tracks.map(track => ({ ...track, keys: [...track.keys] }))

  for (const entry of entriesOf(patch.removeKeys, 'removeKeys')) {
    const { prop, at } = keyPlace(entry)
    removeKey(timing, prop, at)
  }
  for (const side of ['start', 'end'] as const) {
    const value = patch[side]
    if (value === null) delete timing[side]
    else if (value !== undefined) timing[side] = number(side, value, 0, MAX_COORD)
  }
  if (timing.start !== undefined && timing.end !== undefined && timing.start > timing.end) {
    throw new OpError('start must be at or before end')
  }
  for (const side of ['in', 'out'] as const) {
    const effect = patch[side]
    if (effect === undefined) continue
    if (effect === 'none') {
      delete timing[side]
      continue
    }
    if (!EFFECTS.includes(effect)) {
      const name = typeof effect === 'string' ? effect : side
      throw new OpError(`${name} isn't an effect: ${EFFECTS.join(', ')}`)
    }
    if (layer.type === 'connector' && effect !== 'fade') {
      throw new OpError(`${effect} can't move a connector: connectors fade only`)
    }
    timing[side] = effect
  }
  if (patch.text !== undefined && patch.text !== 'none' && layer.type !== 'text') {
    throw new OpError('text effects go on text layers')
  }
  Object.assign(timing, checkedAnimationTiming({
    inLength: patch.inLength,
    outLength: patch.outLength,
    text: patch.text === 'none' ? undefined : patch.text
  }, reject))
  if (patch.text === 'none') delete timing.text

  for (const entry of entriesOf(patch.keys, 'keys')) {
    const { prop, at } = keyPlace(entry)
    if (layer.type === 'connector' && prop !== 'opacity') {
      throw new OpError(`${prop} can't move a connector: connectors fade only`)
    }
    const frame = frameOf(entry, prop, at)
    timing.tracks ??= []
    let track = timing.tracks.find(t => t.prop === prop)
    if (!track) {
      track = { prop, keys: [] }
      timing.tracks.push(track)
    }
    const previous = track.keys.findLast(k => k.at === at)
    if (previous) {
      const { ease: _ease, ...rest } = previous
      track.keys = track.keys.filter(k => k.at !== at)
      track.keys.push({ ...rest, ...frame })
    } else {
      if (track.keys.length >= MAX_KEYS) throw new OpError(TOO_LONG.keyframes)
      track.keys.push(frame)
    }
    track.keys.sort((a, b) => a.at - b.at)
  }
  if (timing.tracks) {
    timing.tracks = timing.tracks.filter(t => t.keys.length)
    if (!timing.tracks.length) delete timing.tracks
  }
  if (Object.keys(timing).length) layer.timing = timing
  else delete layer.timing
}

type Animation = NonNullable<Artboard['animation']>

function defaultAnimation(board: Artboard): Animation {
  let duration = 3
  walk(board.layers, layer => {
    duration = Math.max(duration, layer.timing?.end ?? 0)
    for (const track of layer.timing?.tracks ?? []) {
      for (const key of track.keys) duration = Math.max(duration, key.at)
    }
  })
  return { duration: Math.min(duration, MAX_DURATION), fps: 30, loop: true }
}

function normalizedTiming(timing: Timing | undefined): string | undefined {
  return JSON.stringify(timing, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
    : value)
}

export function animateOp(board: Artboard, layers: Layer[], op: AgentOp, changes: Change[]): { ids: string[] } {
  const names: string[] = []
  for (const layer of layers) {
    const before = normalizedTiming(layer.timing)
    applyAnimate(layer, op as AnimatePatch, board)
    if (before !== normalizedTiming(layer.timing)) names.push(layer.name)
  }
  if (!board.animation) {
    board.animation = defaultAnimation(board)
    if (!names.length) names.push(...layers.map(l => l.name))
  }
  if (names.length) changes.push({ verb: 'animated', names })
  return { ids: layers.map(l => l.id) }
}

export function timelineOp(board: Artboard, op: AgentOp, changes: Change[]): { animation?: Animation } {
  const { none, duration, fps, loop } = op
  const previous = board.animation
  if (none !== undefined && bool('none', none)) {
    if (duration !== undefined || fps !== undefined || loop !== undefined) {
      throw new OpError('Use none on its own to turn the timeline off.')
    }
    if (previous) {
      delete board.animation
      changes.push({ verb: 'changed the timeline', names: [] })
    }
    return {}
  }
  const animation = previous ? { ...previous } : defaultAnimation(board)
  if (duration !== undefined) {
    const value = number('duration', duration)
    if (value < MIN_DURATION || value > MAX_DURATION) throw new OpError(`duration must be from ${MIN_DURATION} to ${MAX_DURATION} seconds`)
    animation.duration = value
  }
  if (fps !== undefined) {
    const value = number('fps', fps)
    if (!Number.isInteger(value) || value < 1 || value > MAX_FPS) throw new OpError(`fps must be a whole number from 1 to ${MAX_FPS}`)
    animation.fps = value
  }
  if (loop !== undefined) animation.loop = bool('loop', loop)
  if (previous?.duration === animation.duration && previous.fps === animation.fps && previous.loop === animation.loop) return { animation: previous }
  board.animation = animation
  changes.push({ verb: 'changed the timeline', names: [] })
  return { animation }
}
