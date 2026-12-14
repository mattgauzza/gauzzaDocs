import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { hexToRgb, hsvToRgb, parseHex, rgbToHsv, toHex, type Hsv } from '../../../shared/colors'
import './color.css'

/** The fixed swatches every editor's color popover starts with. */
export const PALETTE = [
  '#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#cccccc', '#d9d9d9', '#efefef', '#f3f3f3', '#ffffff',
  '#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff',
  '#e6b8af', '#f4cccc', '#fce5cd', '#fff2cc', '#d9ead3', '#d0e0e3', '#c9daf8', '#cfe2f3', '#d9d2e9', '#ead1dc',
  '#cc4125', '#e06666', '#f6b26b', '#ffd966', '#93c47d', '#76a5af', '#6d9eeb', '#6fa8dc', '#8e7cc3', '#c27ba0',
  '#a61c00', '#cc0000', '#e69138', '#f1c232', '#6aa84f', '#45818e', '#3c78d8', '#3d85c6', '#674ea7', '#a64d79',
  '#5b0f00', '#660000', '#783f04', '#7f6000', '#274e13', '#0c343d', '#1c4587', '#073763', '#20124d', '#4c1130'
]

export interface ColorPaletteProps {
  /** The color now in use, marked in the grid and where the custom panel starts. */
  value?: string | null
  /** Colors the open file already uses, shown as the Document colors row (none: no row). */
  docColors?: string[]
  /** A reset choice's label ("Reset", "Transparent" …), shown first when given. */
  reset?: string
  onReset?(): void
  /** Applies a color: a swatch (the popover then closes) or a custom color committed. */
  onPick(color: string): void
  /** A custom color while it is being dragged, before it is committed; leave out to apply only on commit. */
  onLive?(color: string): void
  onClose(): void
}

const lower = (c?: string | null) => (c ? parseHex(c) : null)

/**
 * The body of a color popover, shared by every editor: a reset choice, the palette, the file's own colors, and a
 * custom color with a gradient, hue, eyedropper, hex and R, G, B. Inputs take focus; elsewhere a press keeps the
 * editor's selection.
 */
export function ColorPalette(p: ColorPaletteProps) {
  const [custom, setCustom] = useState(false)
  const now = lower(p.value)
  const swatch = (c: string) => (
    <button key={c} type="button" title={c} aria-label={c} style={{ background: c }} className={c === now ? 'on' : ''} onClick={() => (p.onPick(c), p.onClose())} />
  )
  return (
    <div className="gd-color" onMouseDown={e => e.target instanceof HTMLInputElement || e.preventDefault()}>
      {p.reset && p.onReset && (
        <button type="button" className="gd-color-reset" onClick={() => (p.onReset!(), p.onClose())}>{p.reset}</button>
      )}
      <div className="gd-color-grid">{PALETTE.map(swatch)}</div>
      {!!p.docColors?.length && (
        <>
          <div className="gd-color-head">Document colors</div>
          <div className="gd-color-grid gd-color-doc">{p.docColors.map(swatch)}</div>
        </>
      )}
      <button type="button" className={`gd-color-custom${custom ? ' open' : ''}`} aria-expanded={custom} onClick={() => setCustom(o => !o)}>
        Custom
        <span className="gd-color-chip" style={{ background: now ?? 'transparent' }} />
      </button>
      {custom && <CustomColor start={now ?? '#000000'} onLive={p.onLive} onCommit={p.onPick} />}
    </div>
  )
}

type Dropper = { open(): Promise<{ sRGBHex: string }> }

/** The custom color: saturation/value square, hue slider, eyedropper, and hex and R, G, B fields kept in step. */
function CustomColor(p: { start: string; onLive?(c: string): void; onCommit(c: string): void }) {
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(hexToRgb(p.start)!))
  const hex = toHex(hsvToRgb(hsv))
  const rgb = hsvToRgb(hsv)
  // what the fields show while typed in; null shows the color
  const [hexText, setHexText] = useState<string | null>(null)
  const [rgbText, setRgbText] = useState<Record<'r' | 'g' | 'b', string | null>>({ r: null, g: null, b: null })
  const committed = useRef(p.start)
  const square = useRef<HTMLDivElement>(null)
  const commit = (c: string) => {
    if (c === committed.current) return
    committed.current = c
    p.onCommit(c)
  }
  /** A new color from a field or the eyedropper: the hue stays put for grays, where it isn't defined. */
  const setFromHex = (c: string, now = false) => {
    const next = rgbToHsv(hexToRgb(c)!)
    setHsv(h => (next.s === 0 || next.v === 0 ? { ...next, h: h.h } : next))
    if (now) commit(c)
    else p.onLive?.(c)
  }
  const fromSquare = (e: React.PointerEvent) => {
    const r = square.current!.getBoundingClientRect()
    const s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    const v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))
    const next = { h: hsv.h, s, v }
    setHsv(next)
    p.onLive?.(toHex(hsvToRgb(next)))
  }
  const hexOk = hexText === null || parseHex(hexText) !== null
  const commitHex = () => {
    if (hexText === null) return
    const c = parseHex(hexText)
    setHexText(null)
    if (c) setFromHex(c, true)
  }
  const commitRgb = () => {
    if (!Object.values(rgbText).some(v => v !== null)) return
    setRgbText({ r: null, g: null, b: null })
    commit(hex)
  }
  const channel = (k: 'r' | 'g' | 'b', label: string) => (
    <label className="gd-color-field">
      <input
        aria-label={label}
        inputMode="numeric"
        value={rgbText[k] ?? String(rgb[k])}
        onChange={e => {
          const t = e.target.value.replace(/[^\d]/g, '').slice(0, 3)
          setRgbText(x => ({ ...x, [k]: t }))
          if (t === '') return
          const n = Math.min(255, Number(t))
          setFromHex(toHex({ ...rgb, [k]: n }))
        }}
        onKeyDown={e => {
          if (e.key === 'Enter') (e.preventDefault(), commitRgb())
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            const n = Math.min(255, Math.max(0, rgb[k] + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)))
            setRgbText(x => ({ ...x, [k]: null }))
            setFromHex(toHex({ ...rgb, [k]: n }), true)
          }
        }}
        onBlur={commitRgb}
      />
      <span>{label[0]}</span>
    </label>
  )
  const dropper = (window as unknown as { EyeDropper?: new () => Dropper }).EyeDropper
  const pure = toHex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }))
  return (
    <div className="gd-color-panel">
      <div
        ref={square}
        className="gd-color-sv"
        style={{ backgroundColor: pure }}
        onPointerDown={e => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          fromSquare(e)
        }}
        onPointerMove={e => e.currentTarget.hasPointerCapture(e.pointerId) && fromSquare(e)}
        onPointerUp={() => commit(hex)}
      >
        <span className="gd-color-sv-knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }} />
      </div>
      <div className="gd-color-row">
        {dropper && (
          <button
            type="button"
            className="gd-color-dropper"
            title="Pick a color from the screen"
            aria-label="Pick a color from the screen"
            onClick={() => new dropper().open().then(r => { const c = parseHex(r.sRGBHex); if (c) setFromHex(c, true) }, () => {})}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M20.7 5.6 18.4 3.3a1 1 0 0 0-1.4 0l-3.1 3.1-1.9-1.9-1.4 1.4 1.4 1.4L3 16.3V21h4.7l9-9 1.4 1.4 1.4-1.4-1.9-1.9 3.1-3.1a1 1 0 0 0 0-1.4ZM6.9 19H5v-1.9l8.1-8.1 1.9 1.9L6.9 19Z" /></svg>
          </button>
        )}
        <span className="gd-color-preview" style={{ background: hex }} />
        <input
          type="range"
          className="gd-color-hue"
          aria-label="Hue"
          min={0}
          max={359}
          value={Math.round(hsv.h)}
          onChange={e => {
            const next = { ...hsv, h: Number(e.target.value) }
            setHsv(next)
            p.onLive?.(toHex(hsvToRgb(next)))
          }}
          onPointerUp={() => commit(hex)}
          onKeyUp={() => commit(hex)}
        />
      </div>
      <div className="gd-color-row gd-color-fields">
        <label className="gd-color-field gd-color-hex">
          <input
            aria-label="Hex"
            className={hexOk ? '' : 'bad'}
            spellCheck={false}
            maxLength={9}
            value={hexText ?? hex}
            onChange={e => {
              setHexText(e.target.value)
              const c = parseHex(e.target.value)
              if (c) setFromHex(c)
            }}
            onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), commitHex())}
            onBlur={commitHex}
          />
          <span>Hex</span>
        </label>
        {channel('r', 'Red')}
        {channel('g', 'Green')}
        {channel('b', 'Blue')}
      </div>
    </div>
  )
}

/**
 * A color well that opens the shared palette in a popover beside it (the design panel's paints). `colors` is read when
 * it opens, so a file's colors are gathered only then.
 */
export function ColorSwatch(p: {
  value: string | null; label: string; disabled?: boolean; className?: string
  colors?: () => string[]; onPick(c: string): void; onLive?(c: string): void
}) {
  const btn = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number; colors: string[] } | null>(null)
  useDismiss(!!at, () => setAt(null), [btn, pop])
  // keep it on screen once it has a size (the custom panel makes it taller)
  useLayoutEffect(() => {
    const el = pop.current
    if (!el || !at) return
    const r = el.getBoundingClientRect()
    const left = Math.max(4, Math.min(at.left, innerWidth - r.width - 8))
    const top = r.bottom > innerHeight - 8 ? Math.max(4, innerHeight - r.height - 8) : at.top
    if (left !== at.left || top !== at.top) setAt({ ...at, left, top })
  })
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`gd-color-well${p.className ? ` ${p.className}` : ''}`}
        aria-label={p.label}
        title={p.value ?? p.label}
        disabled={p.disabled}
        style={{ background: p.value ?? 'transparent' }}
        onClick={() => {
          if (at) return setAt(null)
          const r = btn.current!.getBoundingClientRect()
          setAt({ left: r.left, top: r.bottom + 4, colors: p.colors?.() ?? [] })
        }}
      />
      {at &&
        createPortal(
          <div ref={pop} className="gd-color-pop" style={{ left: at.left, top: at.top }}>
            <ColorPalette value={p.value} docColors={at.colors} onPick={p.onPick} onLive={p.onLive} onClose={() => setAt(null)} />
          </div>,
          document.body
        )}
    </>
  )
}

/** Closes on a press outside `inside` or on Escape. */
function useDismiss(open: boolean, close: () => void, inside: React.RefObject<HTMLElement | null>[]) {
  const shut = useRef(close)
  shut.current = close
  useEffect(() => {
    if (!open) return
    const down = (e: PointerEvent) => !inside.some(r => r.current?.contains(e.target as Node)) && shut.current()
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), shut.current())
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('keydown', key, true)
    }
  }, [open])
}
