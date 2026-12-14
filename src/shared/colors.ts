// Color helpers shared by the color picker: hex parsing, RGB/HSV conversion, and gathering the colors a file already uses.

export interface Rgb { r: number; g: number; b: number }
export interface Hsv { h: number; s: number; v: number }

const clamp255 = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
const hex2 = (n: number) => clamp255(n).toString(16).padStart(2, '0')

/**
 * A hex color as `#rrggbb` (lower case), or null. Takes `#rrggbb`, `rrggbb`, the short `#rgb`/`rgb`, and the same
 * with alpha (`#rrggbbaa`, `#rgba`), whose alpha is dropped. Spaces around it are ignored.
 */
export function parseHex(text: string): string | null {
  const m = /^#?([0-9a-f]{3,8})$/i.exec(text.trim())
  if (!m) return null
  const h = m[1].toLowerCase()
  if (h.length === 3 || h.length === 4) return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`
  if (h.length === 6 || h.length === 8) return `#${h.slice(0, 6)}`
  return null
}

export const toHex = ({ r, g, b }: Rgb) => `#${hex2(r)}${hex2(g)}${hex2(b)}`

export function hexToRgb(hex: string): Rgb | null {
  const h = parseHex(hex)
  if (!h) return null
  return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) }
}

/** h in degrees [0, 360), s and v in [0, 1]. */
export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const R = r / 255, G = g / 255, B = b / 255
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min
  let h = 0
  if (d) {
    if (max === R) h = ((G - B) / d) % 6
    else if (max === G) h = (B - R) / d + 2
    else h = (R - G) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return { r: clamp255((r + m) * 255), g: clamp255((g + m) * 255), b: clamp255((b + m) * 255) }
}

/**
 * A CSS color value as `#rrggbb`, or null when it isn't one we read or is fully transparent: hex (3, 4, 6 or 8
 * digits, with the `#`) and `rgb()`/`rgba()`. Names other than black and white aren't read.
 */
export function normalizeColor(value: string): string | null {
  const v = value.trim().toLowerCase()
  if (v.startsWith('#')) {
    const m = /^#([0-9a-f]{3,8})$/.exec(v)
    if (!m || m[1].length === 5 || m[1].length === 7) return null
    const a = m[1].length === 4 ? m[1][3] : m[1].length === 8 ? m[1].slice(6) : null
    if (a !== null && parseInt(a, 16) === 0) return null
    return parseHex(v)
  }
  const m = /^rgba?\(\s*([\d.]+)%?\s*[, ]\s*([\d.]+)%?\s*[, ]\s*([\d.]+)%?\s*(?:[,/]\s*([\d.]+%?)\s*)?\)$/.exec(v)
  if (m) {
    if (m[4] !== undefined && parseFloat(m[4]) === 0) return null
    return toHex({ r: +m[1], g: +m[2], b: +m[3] })
  }
  if (v === 'black') return '#000000'
  if (v === 'white') return '#ffffff'
  return null
}

/** Keys whose string value is a color: color, textColor, backgroundColor, fill, stroke, bg, highlight, accent and the like. */
const COLOR_KEY = /(colou?r|fill|stroke|bg|background|highlight|accent)$/i
/** CSS declarations of a color inside a style string: `color: #333; background-color: rgb(1, 2, 3)`. */
const CSS_COLOR = /(?:^|;)\s*(?:color|background(?:-color)?|fill|stroke|border(?:-\w+)?-color)\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]*\))/gi

/**
 * The colors a file uses, most used first (ties in the order they first appear), each once as `#rrggbb`, at most
 * `limit`. `model` is the file's data as plain JSON (a document's ProseMirror JSON, a workbook, a deck, a design):
 * every string under a color-named key counts, and so does each color in a `style` string. Walks at most
 * `maxNodes` values so a huge file can't stall the picker.
 */
export function gatherColors(model: unknown, limit = 20, maxNodes = 300_000): string[] {
  const count = new Map<string, number>()
  const add = (raw: string) => {
    const c = normalizeColor(raw)
    if (c) count.set(c, (count.get(c) ?? 0) + 1)
  }
  let seen = 0
  const stack: unknown[] = [model]
  // depth-first in document order: children pushed in reverse
  while (stack.length && seen < maxNodes) {
    const v = stack.pop()
    seen++
    if (!v || typeof v !== 'object') continue
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) if (v[i] && typeof v[i] === 'object') stack.push(v[i])
      continue
    }
    const entries = Object.entries(v as Record<string, unknown>)
    const kids: unknown[] = []
    for (const [k, x] of entries) {
      if (typeof x === 'string') {
        if (COLOR_KEY.test(k)) add(x)
        else if (k === 'style') for (const m of x.matchAll(CSS_COLOR)) add(m[1])
      } else if (x && typeof x === 'object') kids.push(x)
    }
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  // Map keeps insertion order, and sort is stable: equal counts stay in first-seen order
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([c]) => c)
}
