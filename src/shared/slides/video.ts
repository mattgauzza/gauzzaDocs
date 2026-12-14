/**
 * A deck as a GIF or an MP4: each slide is held for a while, then fades into the next. The look window captures one
 * picture per slide (main/look.ts) and blends them here into frames (renderer/src/slides/video.ts encodes them).
 */

export type SlideVideoFormat = 'gif' | 'mp4'

export interface SlideVideoOptions {
  format: SlideVideoFormat
  /** Pixels across; the height keeps the slide's 16:9 shape. */
  width?: number | string
  /** How long each slide shows, in seconds. */
  seconds?: number | string
  /** How long a slide takes to fade into the next, in seconds; 0 cuts straight across. */
  fade?: number | string
  /** Slides to include, numbered from 1 ("2-5", "1,3,7"). */
  slides?: string
}

/** One picture of the video: slide `a`, with slide `b` faded in over it by `t` (0 to 1). */
export interface SlideFrame { a: number; b?: number; t: number }

export interface SlideVideoPlan {
  format: SlideVideoFormat
  width: number
  height: number
  /** Which slides (indexes into the deck) are captured, in order. Frames index into this list. */
  slides: number[]
  seconds: number
  fade: number
  /** MP4: frames per second. GIF: how often fade frames come. */
  fps: number
  /** The whole video, in seconds. */
  duration: number
}

export const SLIDE_VIDEO_DEFAULTS = { gifWidth: 960, mp4Width: 1920, seconds: 3, fade: 0.5 } as const
const MP4_FPS = 30
const GIF_FADE_FPS = 20
const MAX_WIDTH: Record<SlideVideoFormat, number> = { gif: 1920, mp4: 3840 }

function number(value: number | string | undefined, name: string, fallback: number, min: number, max: number): number {
  if (value === undefined || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be a number from ${min} to ${max}.`)
  return n
}

/** "2-5,8" as slide indexes (from 0), in the order given, each once. */
export function pickSlides(spec: string | undefined, count: number): number[] {
  if (!count) throw new Error('The presentation has no slides.')
  if (spec === undefined || spec.trim() === '') return Array.from({ length: count }, (_, i) => i)
  const picked: number[] = []
  for (const part of spec.split(',').map(p => p.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part)
    if (!m) throw new Error(`"${part}" isn't a slide number or range like 2-5.`)
    const from = Number(m[1])
    const to = m[2] === undefined ? from : Number(m[2])
    for (const n of [from, to]) if (n < 1 || n > count) throw new Error(`There is no slide ${n}; the presentation has ${count}.`)
    const step = to >= from ? 1 : -1
    for (let n = from; n !== to + step; n += step) if (!picked.includes(n - 1)) picked.push(n - 1)
  }
  if (!picked.length) throw new Error('Name at least one slide.')
  return picked
}

export function planSlideVideo(slideCount: number, options: SlideVideoOptions): SlideVideoPlan {
  const format = options.format
  if (format !== 'gif' && format !== 'mp4') throw new Error('The format must be gif or mp4.')
  const slides = pickSlides(options.slides, slideCount)
  const defaultWidth = format === 'gif' ? SLIDE_VIDEO_DEFAULTS.gifWidth : SLIDE_VIDEO_DEFAULTS.mp4Width
  const requested = Math.round(number(options.width, 'The width', defaultWidth, 160, MAX_WIDTH[format]))
  // H.264 needs even sides; a GIF can be any size.
  const even = (n: number) => Math.max(2, 2 * Math.floor(n / 2))
  const width = format === 'mp4' ? even(requested) : requested
  const height = format === 'mp4' ? even(width * 9 / 16) : Math.max(1, Math.round(width * 9 / 16))
  const seconds = number(options.seconds, 'Seconds per slide', SLIDE_VIDEO_DEFAULTS.seconds, 0.5, 600)
  const fade = slides.length > 1 ? number(options.fade, 'The fade', SLIDE_VIDEO_DEFAULTS.fade, 0, 5) : 0
  const fps = format === 'mp4' ? MP4_FPS : GIF_FADE_FPS
  // A GIF loops, so its last slide fades back into the first; a video ends on its last slide.
  const fades = format === 'gif' ? slides.length : slides.length - 1
  const duration = slides.length * seconds + (fade > 0 ? fades * fade : 0)
  return { format, width, height, slides, seconds, fade, fps, duration }
}

/** What shows `time` seconds in (MP4: every frame is drawn from this). */
export function frameAt(plan: SlideVideoPlan, time: number): SlideFrame {
  const n = plan.slides.length
  const span = plan.seconds + plan.fade
  const k = Math.min(n - 1, Math.max(0, Math.floor(time / span)))
  const into = time - k * span
  if (into <= plan.seconds || plan.fade <= 0) return { a: k, t: 0 }
  const next = k + 1 < n ? k + 1 : plan.format === 'gif' ? 0 : null
  if (next === null) return { a: k, t: 0 }
  return { a: k, b: next, t: Math.min(1, (into - plan.seconds) / plan.fade) }
}

/** MP4: how many frames the whole video takes. */
export const mp4FrameCount = (plan: SlideVideoPlan) => Math.max(1, Math.round(plan.duration * plan.fps))

/**
 * GIF: each slide is one frame held for its time, and each fade a few short frames. Delays are in hundredths of a
 * second (what a GIF stores), rounded so the whole adds up to the plan's duration.
 */
export function gifFrames(plan: SlideVideoPlan): (SlideFrame & { delay: number })[] {
  const timed: (SlideFrame & { seconds: number })[] = []
  const steps = plan.fade > 0 ? Math.max(2, Math.round(plan.fade * plan.fps)) : 0
  for (let k = 0; k < plan.slides.length; k++) {
    timed.push({ a: k, t: 0, seconds: plan.seconds })
    const next = k + 1 < plan.slides.length ? k + 1 : 0
    // a single slide has nothing to fade into, and a GIF's last slide fades back into its first
    if (!steps || plan.slides.length < 2) continue
    for (let s = 1; s <= steps; s++) timed.push({ a: k, b: next, t: s / (steps + 1), seconds: plan.fade / steps })
  }
  let clock = 0
  return timed.map(({ seconds, ...frame }) => {
    const start = Math.round(clock * 100)
    clock += seconds
    // GIF players treat a delay under 2 as "as fast as you can": never write one
    return { ...frame, delay: Math.max(2, Math.round(clock * 100) - start) }
  })
}
