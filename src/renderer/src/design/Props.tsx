import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { sample } from '../../../shared/design/animate'
import { NO_BRUSH, sameBrush } from '../../../shared/design/brushes'
import type { BooleanOp } from '../../../shared/design/boolean'
import { fin } from '../../../shared/design/geometry'
import type { KitPanel } from '../../../shared/design/kit'
import { PRESETS, walk } from '../../../shared/design/model'
import { CATEGORY_NAMES, CATEGORY_ORDER } from '../../../shared/pageSizes'
import { shadowsOf } from '../../../shared/design/effects'
import type { BrushDef, Design, Ease, Keyframe, Layer, LayerEffect, Override, Paint, Shadow, TextEffect, TextRun, TrackProp } from '../../../shared/design/types'
import { DEFAULT_STAR_RATIO, closedPath } from '../../../shared/design/shapes'
import { isColor, MAX_SHADOWS, MAX_SHAPE_COUNT } from '../../../shared/design/validate'
import { TRACK_PROPS, type AnimatePatch } from '../../../shared/ops/designAnimate'
import { BLENDS, list } from '../../../shared/ops/designLayers'
import { api } from '../lib'
import { gatherColors } from '../../../shared/colors'
import { ColorSwatch } from '../shell/ColorPicker'
import { type PaintType, type StopDrag, addStop, paintAs, paintTypeChoices, removeStop, setAngle, setStopColor, stopDrag } from './gradient'
import { BrushSettings } from './BrushSettings'
import { sharedValue, type BrushChoice } from './layerRows'
import { StylePick } from './Library'
import { type Part, partsOf, withoutOverride } from './parts'
import { normalizeRotation } from './selection'
import { type Toggle, rangeState } from './textEdit'
import { TEXT_STYLE_ATTR } from './textSession'
import { EFFECT_LABELS, keyHere, KEY_LABELS, secondsLabel, snapTime, TEXT_EFFECT_LABELS } from './timeline'
import { PENCIL_SMOOTHING, type PencilSettings } from './tools'

/** "color-dodge" as "Color dodge". */
const said = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/-/g, ' ')
const SHAPES = new Set(['rect', 'ellipse', 'line', 'path'])
const fmt = (v: number) => String(Math.round(v * 100) / 100)

/** Installed font families for the picker, asked of the worker once (its first font scan takes a few seconds). */
let families: Promise<string[]> | null = null
function useFamilies(): string[] | null {
  const [names, setNames] = useState<string[] | null>(null)
  useEffect(() => {
    let alive = true
    families ??= api.fontFaces().then(
      faces => [...new Set(faces.map(f => f.family))].sort((a, b) => a.localeCompare(b)),
      () => ((families = null), [])
    )
    families.then(n => alive && setNames(n))
    return () => void (alive = false)
  }, [])
  return names
}

/**
 * A text field that commits when it loses focus or on Enter (Ctrl+Enter when it holds lines), and goes back on Escape.
 * The panel keys its fields by layer, so a field always commits to the layer it was opened on, even when the selection
 * moves on before it lets go.
 */
function Field(p: { value: string; onCommit(v: string): void; lines?: boolean; label: string; className?: string; focus?: number; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null)
  const el = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  // a new `focus` number takes the focus with the text selected (a double-click on an instance's text)
  useEffect(() => {
    if (p.focus === undefined) return
    el.current?.focus()
    el.current?.select()
  }, [p.focus])
  const live = useRef({ draft, value: p.value, onCommit: p.onCommit })
  live.current = { draft, value: p.value, onCommit: p.onCommit }
  const done = () => {
    const { draft: d, value, onCommit } = live.current
    live.current.draft = null
    setDraft(null)
    if (d !== null && d !== value) onCommit(d)
  }
  useEffect(() => () => done(), [])
  const props = {
    ref: el,
    className: p.className,
    'aria-label': p.label,
    disabled: p.disabled,
    value: draft ?? p.value,
    spellCheck: false,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(e.target.value),
    onBlur: done,
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        live.current.draft = null
        setDraft(null)
        e.currentTarget.blur()
      } else if (e.key === 'Enter' && (!p.lines || e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        e.currentTarget.blur()
      }
    }
  }
  return p.lines ? <textarea rows={3} {...props} /> : <input {...props} />
}

/**
 * A number field: what's typed is read as a number, and anything else puts the old value back. A null value (layers
 * that differ) shows empty.
 */
function Num(p: { value: number | null; onCommit(v: number): void; label: string; suffix?: string; name?: string; disabled?: boolean; title?: string }) {
  return (
    <label className="de-num" title={p.title ?? p.name ?? p.label}>
      <span>{p.label}</span>
      <Field
        label={p.name ?? p.label}
        disabled={p.disabled}
        value={p.value === null ? '' : fmt(p.value)}
        onCommit={v => {
          const n = Number(v.trim())
          if (v.trim() && Number.isFinite(n)) p.onCommit(n)
        }}
      />
      {p.suffix && <i>{p.suffix}</i>}
    </label>
  )
}

/** A paint's color as #rrggbb for a color input, with the style's color for a style paint. */
function colorOf(design: Design, paint: Paint | null | undefined): string | null {
  if (!paint) return null
  if (paint.type === 'color') return paint.color
  if (paint.type === 'style') return design.styles?.colors?.find(c => c.name === paint.ref)?.color ?? null
  return paint.stops?.[0]?.color ?? null
}
/** What text with no color of its own draws in. */
const BLACK: Paint = { type: 'color', color: '#000000' }
const NOT_ON_PATH = 'Not drawn on text along a path'
const six = (c: string | null) => (c && /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7) : '#000000')
/** The picked color, keeping the old one's transparency (a color input has none). */
const keepAlpha = (picked: string, old: string | null) => (old && old.length === 9 ? picked + old.slice(7) : picked)

/** Sets a paint as one undo step; `live` changes to the same thing a moment apart (a color picker dragged) share one. */
type OnPaint = (v: Paint | string | null, live?: boolean) => void
/** Shows a paint on the canvas without applying it (a stop being dragged), or stops showing it (null). */
type OnPreview = (v: Paint | null) => void
type Gradient = Extract<Paint, { stops: unknown }>
const KitColors = createContext<KitPanel['colors'] | undefined>(undefined)
/** The colors the open design uses, for the picker's Document colors row; gathered when a picker opens. */
const FileColors = createContext<() => string[]>(() => [])

/**
 * A color well opening the shared picker. Every change, dragged or picked, is sent as `live` (changes a moment apart
 * share one undo step, as the color input before it did) and keeps the old color's transparency.
 */
function Well(p: { value: string | null; label: string; disabled?: boolean; mixed?: boolean; onColor(c: string, live: boolean): void }) {
  const colors = useContext(FileColors)
  const set = (c: string) => p.onColor(keepAlpha(c, p.value), true)
  return (
    <ColorSwatch
      value={p.mixed ? null : six(p.value)}
      label={p.label}
      className={p.mixed ? 'mixed' : undefined}
      disabled={p.disabled}
      colors={colors}
      onPick={set}
      onLive={set}
    />
  )
}

/**
 * A paint's checkbox, type (color, linear, radial, or along for a stroke), color and style picker, and for a gradient its stops. `mixed`:
 * layers whose paints differ, shown as an empty swatch. `optional` false (text color) has no checkbox. `name` is what
 * screen readers call it, when not its label. `target` names the layers it sets, so another selection starts the
 * gradient editor afresh (a drag under way is cancelled).
 */
function PaintRow(p: {
  design: Design; label: string; name?: string; paint: Paint | null | undefined; mixed?: boolean; optional?: boolean
  target?: string; types: [PaintType, string][]; onPaint: OnPaint; onPreview?: OnPreview
}) {
  const kitColors = useContext(KitColors)
  const c = p.mixed ? null : colorOf(p.design, p.paint)
  const gradient = !p.mixed && (p.paint?.type === 'linear' || p.paint?.type === 'radial' || p.paint?.type === 'along') ? (p.paint as Gradient) : null
  const name = p.name ?? p.label
  const note = p.mixed ? 'Mixed' : ''
  const styleColor = (ref: string) => p.design.styles?.colors?.find(x => x.name === ref)?.color ?? null
  return (
    <>
    <div className="de-prop-row">
      {p.optional === false ? (
        <span className="de-label de-paint-label">{p.label}</span>
      ) : (
        <label className="de-check">
          <input type="checkbox" checked={p.mixed || !!p.paint} onChange={e => p.onPaint(e.target.checked ? six(c) : null)} />
          {p.label}
        </label>
      )}
      <select
        className="de-paint-type"
        aria-label={`${name} type`}
        value={p.mixed ? '' : (gradient?.type ?? 'color')}
        disabled={!p.mixed && !p.paint}
        onChange={e => e.target.value && p.onPaint(paintAs(p.paint ?? null, e.target.value as PaintType, six(c), styleColor))}
      >
        {p.mixed && <option value="">Mixed</option>}
        {p.types.map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
      {!gradient && (
        <>
          <Well mixed={p.mixed} label={`${name} color`} value={c} disabled={!p.mixed && !p.paint} onColor={p.onPaint} />
          <StylePick design={p.design} kitColors={kitColors} paint={p.mixed ? null : p.paint} label={name} onPick={v => p.onPaint(v)} />
        </>
      )}
      {note && <span className="muted de-note" title={note}>{note}</span>}
    </div>
    {p.paint?.type === 'style' && !p.mixed && (
      <span className="muted de-note de-style-note" title="Picking a plain color here takes this layer off the style">
        {`Style: ${p.paint.ref}`}
      </span>
    )}
    {gradient && <GradientEdit key={p.target} paint={gradient} name={name} onPaint={p.onPaint} onPreview={p.onPreview ?? (() => {})} />}
    </>
  )
}

/** A stop's place on the bar as CSS. */
const stopCss = (g: Gradient): string =>
  `linear-gradient(to right, ${[...g.stops].sort((a, b) => a.offset - b.offset).map(s => `${s.color} ${Math.round(s.offset * 1000) / 10}%`).join(', ')})`

/**
 * A gradient's stops on a bar. A click on the bar adds a stop there in the color the gradient has there; a stop is
 * picked by a click and moved by a drag. A drag only previews (the bar here, the canvas through `onPreview`) and sets
 * the paint once, on release, so it's one undo step; Escape, a lost pointer or window, the panel closing, another
 * selection or the paint changing under it (an agent's change) cancel it, and nothing is set. The picked stop takes a
 * color and can be removed while three or more are left. Linear has an angle.
 */
function GradientEdit(p: { paint: Gradient; name: string; onPaint: OnPaint; onPreview: OnPreview }) {
  const [picked, setPicked] = useState(0)
  /** The gradient as the drag under way shows it. */
  const [dragged, setDragged] = useState<Paint | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const drag = useRef<{ stops: StopDrag; from: string; frame: number; at: number | null } | null>(null)
  const shown = (dragged ?? p.paint) as Gradient
  const index = Math.min(picked, shown.stops.length - 1)
  const stop = shown.stops[index]
  const at = (clientX: number): number => {
    const r = bar.current?.getBoundingClientRect()
    return r && r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0
  }
  /** The dragged stop where the pointer is, shown and previewed. */
  const show = (d: NonNullable<typeof drag.current>) => {
    d.frame = 0
    if (d.at === null) return
    const paint = d.stops.move(d.at)
    setPicked(d.stops.index)
    setDragged(paint)
    p.onPreview(paint)
  }
  /** Ends the drag: released, its paint is set once (the canvas keeps the preview until it's in); cancelled, nothing is. */
  const end = (cancel: boolean) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (d.frame) cancelAnimationFrame(d.frame)
    if (!cancel && d.at !== null) d.stops.move(d.at)
    if (cancel) d.stops.cancel()
    const final = d.stops.release()
    setPicked(d.stops.index)
    setDragged(null)
    if (final) p.onPaint(final)
    else p.onPreview(null)
  }
  const endRef = useRef(end)
  endRef.current = end
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && drag.current && (e.stopPropagation(), endRef.current(true))
    const blur = () => endRef.current(true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', blur)
      // the panel closing (or another selection) mid-drag cancels it
      endRef.current(true)
    }
  }, [])
  // the paint changed under the drag (an agent's change, an undo): the drag stops rather than overwrite it
  const paintNow = JSON.stringify(p.paint)
  useEffect(() => {
    if (drag.current && drag.current.from !== paintNow) end(true)
  }, [paintNow])
  return (
    <div className="de-grad">
      <div
        ref={bar}
        className="de-grad-bar"
        role="group"
        aria-label={`${p.name} gradient stops`}
        title="Click to add a stop; drag a stop to move it"
        onPointerDown={e => {
          if (e.button !== 0 || e.target !== e.currentTarget || drag.current) return
          const added = addStop(p.paint, at(e.clientX))
          setPicked(added.index)
          p.onPaint(added.paint)
        }}
      >
        <div className="de-grad-fill" style={{ background: stopCss(shown) }} />
        {shown.stops.map((s, i) => (
          <button
            key={i}
            type="button"
            className={`de-grad-stop${i === index ? ' on' : ''}`}
            style={{ left: `${Math.min(1, Math.max(0, s.offset)) * 100}%`, background: s.color }}
            aria-label={`Stop ${i + 1} at ${Math.round(s.offset * 100)}%`}
            aria-pressed={i === index}
            onPointerDown={e => {
              if (e.button !== 0) return
              e.stopPropagation()
              e.currentTarget.setPointerCapture(e.pointerId)
              setPicked(i)
              drag.current = { stops: stopDrag(p.paint, i), from: paintNow, frame: 0, at: null }
            }}
            onPointerMove={e => {
              const d = drag.current
              if (!d) return
              d.at = at(e.clientX)
              if (!d.frame) d.frame = requestAnimationFrame(() => drag.current === d && show(d))
            }}
            onPointerUp={() => end(false)}
            onPointerCancel={() => end(true)}
            onLostPointerCapture={() => end(true)}
          />
        ))}
      </div>
      {stop && (
        <div className="de-prop-row">
          <span className="de-label">{`Stop ${index + 1}`}</span>
          <Well label={`${p.name} stop ${index + 1} color`} value={stop.color} onColor={(v, live) => p.onPaint(setStopColor(p.paint, index, v), live)} />
          <button
            type="button"
            className="btn sm"
            disabled={p.paint.stops.length <= 2}
            title={p.paint.stops.length <= 2 ? 'A gradient needs two stops' : 'Remove this stop'}
            onClick={() => {
              const next = removeStop(p.paint, index)
              if (!next) return
              setPicked(Math.max(0, index - 1))
              p.onPaint(next)
            }}
          >
            Remove
          </button>
        </div>
      )}
      {p.paint.type === 'linear' && (
        <div className="de-grid">
          <Num label="Angle" suffix="deg" value={fin(p.paint.angle, 0)} onCommit={v => p.onPaint(setAngle(p.paint, v))} />
        </div>
      )}
    </div>
  )
}

/** One override as words: "text, fill and hidden". */
function overrideWords(o: Override): string {
  const parts: string[] = []
  if (o.text !== undefined) parts.push('text')
  if (o.fill) parts.push('fill')
  if (o.stroke) parts.push('stroke')
  if (o.visible !== undefined) parts.push(o.visible ? 'shown' : 'hidden')
  if (o.asset) parts.push('image')
  if (typeof o.d === 'string') parts.push('shape')
  return list(parts)
}

/**
 * The text a canvas session has selected in the one selected layer (Ruling 24): its runs as typed so far and the
 * selection. The panel's Weight, Italic, Underline, Strikethrough, All caps and Color show its styles and go on it
 * (`apply`, with the same props `set` takes); `refocus` gives the text focus back.
 */
export interface TextRange {
  runs: TextRun[]
  start: number
  end: number
  apply(patch: Record<string, unknown>, refocus?: boolean): void
  /** Shows a style on it while a gesture in the panel is under way (a gradient stop dragged); null: cancelled. */
  preview(patch: Record<string, unknown> | null): void
}

/** A checkbox that can show mixed (some of the selected text has it). */
function Tri(p: { state: Toggle; disabled?: boolean; onChange(on: boolean): void }) {
  const el = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (el.current) el.current.indeterminate = p.state === 'mixed'
  })
  return <input ref={el} type="checkbox" disabled={p.disabled} checked={p.state === 'on'} onChange={e => p.onChange(e.target.checked)} />
}

interface Props {
  design: Design
  /** The artboard shown, whose size the panel edits when no layer is selected. */
  board?: { width: number; height: number; background: Paint | null }
  /** Sets the artboard's background; null makes it transparent. */
  onBackground?(paint: Paint | string | null): void
  /** The artboard of another design it's kept the same as. */
  link?: { name: string; design: string; component?: string; onOpen(): void; onChange(): void; onUnlink(): void }
  /** Resizes the artboard: a preset id, or a size in px. One undo step. */
  onBoardSize?(size: string | { width: number; height: number }): void
  kitColors?: KitPanel['colors']
  layers: Layer[]
  brushes: BrushChoice[]
  pencil?: PencilSettings
  onPencil?(settings: PencilSettings): void
  /** The text a canvas session has selected in the one selected layer, which the text styles go on; else null. */
  textRange?: TextRange | null
  /** Writes props onto layers as one undo step; `live` changes to the same thing within a second share one. */
  onSet(ids: string[], props: Record<string, unknown>, live?: boolean): void
  /**
   * Shows props on layers on the canvas without applying them, while a gesture in the panel is under way (a gradient
   * stop dragged); null stops showing them. The gesture ends with one onSet, or (cancelled) with null and nothing set.
   */
  onPreview?(ids: string[], props: Record<string, unknown> | null): void
  /** Combines the selected shapes into one (a boolean). */
  onCombine?(op: BooleanOp): void
  onGroup?(): void
  onMask?(): void
  /** Writes one part's override on an instance as one undo step (`live` changes to the same thing share one). */
  onPart?(instance: string, part: string, props: Record<string, unknown>, live?: boolean): void
  /** A double-click on an instance's text asks for this part's field (null: the first text part); `n` is new each time. */
  focusPart?: { instance: string; part: string | null; n: number } | null
  /** Flips the selected layers in place (Shift+H and Shift+V do the same). */
  onFlip?(axis: 'x' | 'y'): void
  onEditPoints?(id: string): void
  onEditMask?(group: string): void
  onReleaseMask?(group: string): void
  /** Lines the selected layers up: to each other (selection) or to the artboard; one layer always goes to the artboard. */
  onAlign?(edge: AlignEdge, to: 'selection' | 'artboard'): void
  /** What several layers line up to, and a change of it (the editor keeps it, so Alt+H and Alt+V agree with the panel). */
  alignTo?: 'selection' | 'artboard'
  onAlignTo?(to: 'selection' | 'artboard'): void
  /** Spaces three or more selected layers evenly across (x) or down (y). */
  onDistribute?(axis: 'x' | 'y'): void
  onAnimate?(ids: string[], build: (layer: Layer) => AnimatePatch | null): void
  keyframes?: { time: number; fps: number; duration: number }
  /** Shown below the layer's properties (the library of styles and components). */
  children?: React.ReactNode
}

const EASE_OPTIONS: [Ease, string][] = [
  ['linear', 'Linear'], ['in', 'Ease in'], ['out', 'Ease out'], ['in-out', 'Ease in and out'], ['step', 'Step']
]

function Keyframes({ design, layer, controls, onAnimate }: {
  design: Design; layer: Layer; controls: NonNullable<Props['keyframes']>; onAnimate: NonNullable<Props['onAnimate']>
}) {
  const { time, duration, fps } = controls
  const at = Math.min(duration, snapTime(time, fps))
  const edit = (prop: TrackProp, at: number, change: Partial<Pick<Keyframe, 'value' | 'ease'>>) => {
    onAnimate([layer.id], current => {
      const key = current.timing?.tracks?.find(track => track.prop === prop)?.keys.find(key => key.at === at)
      return key ? { keys: [{ ...key, prop, ...change }] } : null
    })
  }
  const hasColor = layer.type === 'text' || !!layer.fill || layer.timing?.tracks?.some(t => t.prop === 'fill')
  const props = TRACK_PROPS.filter(prop => layer.type === 'connector' ? prop === 'opacity' : prop !== 'fill' || hasColor)
  return (
    <section className="de-keyframes">
      <h4>Keyframes</h4>
      {props.map(prop => {
        const label = KEY_LABELS[prop]
        const key = keyHere(layer, prop, time, fps)
        const add = () => onAnimate([layer.id], current => {
          if (keyHere(current, prop, time, fps)) return null
          const track = current.timing?.tracks?.find(track => track.prop === prop)
          const paint = current.type === 'text' ? current.runs[0]?.color ?? current.fill : current.fill
          const rest = prop === 'fill' ? colorOf(design, paint) ?? '#000000' : Number(prop === 'opacity' || prop === 'scale')
          return { keys: [{ prop, at, value: track?.keys.length ? sample(track, time) : rest }] }
        })
        const title = `Add a keyframe at ${secondsLabel(at)}`
        return key ? (
          <div className="de-grid" key={`${prop}:${key.at}`} role="group" aria-label={`${label} keyframe`}>
            {typeof key.value === 'string' ? (
              <label className="de-num">
                <span>{label}</span>
                <Field label={`${label} keyframe value`} value={key.value} onCommit={value => {
                  const color = value.trim()
                  if (isColor(color)) edit(prop, key.at, { value: color })
                }} />
              </label>
            ) : (
              <Num label={label} name={`${label} keyframe value`} value={key.value} onCommit={value => edit(prop, key.at, { value })} />
            )}
            <Choice label="Ease" title={`${label} keyframe ease`} options={EASE_OPTIONS} value={key.ease ?? 'in-out'}
              onPick={ease => edit(prop, key.at, { ease: ease as Ease })} />
          </div>
        ) : (
          <div className="de-keyframe-add" key={prop}>
            <span>{label}</span>
            <button type="button" className="tb" title={title} aria-label={`${label}. ${title}`} onClick={add}>
              <span className="de-keyframe-icon" aria-hidden="true" />
            </button>
          </div>
        )
      })}
    </section>
  )
}

const EFFECTS = Object.entries(EFFECT_LABELS)
const TEXT_EFFECTS = Object.entries(TEXT_EFFECT_LABELS)
const TEXT_UNITS: [string, string][] = [['word', 'Word'], ['letter', 'Letter'], ['line', 'Line']]
const TEXT_STAGGER = { word: 0.12, letter: 0.05, line: 0.25 }

function effectOptions(mixed: boolean, options: [string, string][]): [string, string][] {
  return [...(mixed ? [['mixed', 'Mixed'] as [string, string]] : []), ['none', 'None'], ...options]
}

function TimingBound({ label, value, onCommit }: { label: string; value: number | 'mixed' | null; onCommit(value: number | null): void }) {
  return (
    <label className="de-num">
      <span>{label}</span>
      <Field label={label} value={typeof value === 'number' ? fmt(value) : value === 'mixed' ? 'Mixed' : ''}
        onCommit={input => {
          const text = input.trim()
          const next = text ? Number(text) : null
          if (next === null || Number.isFinite(next)) onCommit(next)
        }} />
      <i>s</i>
    </label>
  )
}

function AnimationSettings({ layers, onAnimate }: { layers: Layer[]; onAnimate: NonNullable<Props['onAnimate']> }) {
  const set = (patch: AnimatePatch) => onAnimate(layers.map(layer => layer.id), () => patch)
  const effectChoices = layers.some(layer => layer.type === 'connector') ? EFFECTS.filter(([id]) => id === 'fade') : EFFECTS
  const textIds = layers.filter(layer => layer.type === 'text').map(layer => layer.id)
  const textEffect = sharedValue(layers, layer => layer.timing?.text?.effect ?? 'none') ?? 'none'
  const by = sharedValue(layers, layer => layer.timing?.text?.by ?? 'word') ?? 'word'
  const editText = (patch: Partial<TextEffect>) => onAnimate(textIds, layer => {
    const text = layer.timing?.text
    return text ? { text: { ...text, ...patch } } : null
  })
  const pickText = (effect: TextEffect['effect'] | 'none') => onAnimate(textIds, layer => ({
    text: effect === 'none' ? 'none' : { by: 'word', ...layer.timing?.text, effect }
  }))
  return (
    <section className="de-animation" aria-label="Animation">
      <h4>Animation</h4>
      <div className="de-grid">
        <TimingBound label="Start" value={sharedValue(layers, layer => layer.timing?.start ?? null)} onCommit={start => set({ start })} />
        <TimingBound label="End" value={sharedValue(layers, layer => layer.timing?.end ?? null)} onCommit={end => set({ end })} />
      </div>
      {(['in', 'out'] as const).map(side => {
        const label = side === 'in' ? 'Entrance' : 'Exit'
        const lengthKey = side === 'in' ? 'inLength' : 'outLength'
        const current = sharedValue(layers, layer => {
          const given = layer.timing?.[side]
          return given && Object.hasOwn(EFFECT_LABELS, given) ? given : 'none'
        }) ?? 'none'
        const effect = current === 'none' || effectChoices.some(([id]) => id === current) ? current : 'mixed'
        const length = sharedValue(layers, layer => layer.timing?.[lengthKey] ?? 0.5)
        return (
          <div className="de-grid" key={side} role="group" aria-label={label}>
            <Choice label={label} title={label} value={effect} options={effectOptions(effect === 'mixed', effectChoices)}
              onPick={value => { if (value !== 'mixed') set({ [side]: value as LayerEffect | 'none' }) }} />
            <Num label="Length" name={`${label} length`} value={length === 'mixed' ? null : length} suffix="s" disabled={effect === 'none'}
              onCommit={value => set({ [lengthKey]: value })} />
          </div>
        )
      })}
      {textIds.length === layers.length && (
        <div className="de-grid de-animation-text">
          <Choice label="Text effect" title="Text effect" value={textEffect} options={effectOptions(textEffect === 'mixed', TEXT_EFFECTS)}
            onPick={value => { if (value !== 'mixed') pickText(value as TextEffect['effect'] | 'none') }} />
          {textEffect !== 'none' && textEffect !== 'mixed' && (
            <>
              {textEffect !== 'word-swap' && (
                <Choice label="By" title="Text effect unit" value={by}
                  options={by === 'mixed' ? [['mixed', 'Mixed'], ...TEXT_UNITS] : TEXT_UNITS}
                  onPick={value => { if (value !== 'mixed') editText({ by: value as TextEffect['by'] }) }} />
              )}
              <Num label="Stagger" value={sharedNumber(layers, layer => layer.timing?.text?.stagger ?? TEXT_STAGGER[layer.timing?.text?.by ?? 'word'])}
                suffix="s" onCommit={stagger => editText({ stagger })} />
              <Num label="Length" name="Text effect length" value={sharedNumber(layers, layer => layer.timing?.text?.length ?? 0.4)}
                suffix="s" onCommit={length => editText({ length })} />
              {textEffect === 'word-swap' && (
                <Num label="Hold" value={sharedNumber(layers, layer => layer.timing?.text?.hold ?? 0.8)} suffix="s" onCommit={hold => editText({ hold })} />
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}

function sharedNumber(layers: Layer[], read: (layer: Layer) => number): number | null {
  const value = sharedValue(layers, read)
  return value === 'mixed' ? null : value
}

export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/** 24px outlined glyphs for the panel's icon buttons. */
const ICONS: Record<string, string> = {
  flipX: 'M12 3v18M9 6L3 18h6zM15 6l6 12h-6z',
  flipY: 'M3 12h18M6 9L18 3v6zM6 15l12 6v-6z',
  left: 'M4 3v18M8 7h10v4H8zM8 13h6v4H8z',
  center: 'M12 3v18M6 7h12v4H6zM9 13h6v4H9z',
  right: 'M20 3v18M6 7h10v4H6zM10 13h6v4h-6z',
  top: 'M3 4h18M7 8h4v10H7zM13 8h4v6h-4z',
  middle: 'M3 12h18M7 6h4v12H7zM13 9h4v6h-4z',
  bottom: 'M3 20h18M7 6h4v10H7zM13 10h4v6h-4z',
  across: 'M4 4v16M20 4v16M9 8h6v8H9z',
  down: 'M4 4h16M4 20h16M8 9h8v6H8z',
  corners: 'M4 10V6a2 2 0 0 1 2-2h4M14 4h4a2 2 0 0 1 2 2v4M20 14v4a2 2 0 0 1-2 2h-4M10 20H6a2 2 0 0 1-2-2v-4'
}
function Icon({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
    </svg>
  )
}
/** An icon button whose label is its tooltip and its name for screen readers. */
function IconButton(p: { icon: string; label: string; on?: boolean; onClick(): void }) {
  return (
    <button type="button" className={`tb${p.on ? ' on' : ''}`} title={p.label} aria-label={p.label} aria-pressed={p.on} onClick={p.onClick}>
      <Icon name={p.icon} />
    </button>
  )
}

const ALIGN: [AlignEdge, string][] = [
  ['left', 'Align left'], ['center', 'Align centers'], ['right', 'Align right'],
  ['top', 'Align top'], ['middle', 'Align middles'], ['bottom', 'Align bottom']
]
/** Layer types that draw a fill the panel can set on several at once. */
const FILLED = new Set(['rect', 'ellipse', 'path', 'text'])
/** Whether every value is the same (paints compared by what they hold; no paint and null count as the same). */
const sameAll = (values: unknown[]): boolean => values.every(v => JSON.stringify(v ?? null) === JSON.stringify(values[0] ?? null))
/** The value every layer shares, else null. */
function same<T>(values: T[]): T | null {
  return values.length && sameAll(values) ? values[0] : null
}

/** A text layer's first run, which the text fields show. */
const run0 = (l: Layer) => (l.type === 'text' ? l.runs?.[0] : undefined)

/** What a boolean can combine, and its four buttons. */
const COMBINABLE = new Set(['rect', 'ellipse', 'path', 'text'])
const COMBINE: [BooleanOp, string][] = [['union', 'Union'], ['subtract', 'Subtract'], ['intersect', 'Intersect'], ['exclude', 'Exclude']]

/**
 * The properties panel: the selected layer's name, position, size, rotation, flip, opacity and blend; fill, stroke,
 * stroke width and dash for shapes, and a rect's corner radius (one, or each corner on its own); text, font, size,
 * color, weight, italic, align, vertical align, letter spacing, line height and box or point for text; and an
 * instance's overrides with Reset overrides. Two or more layers get their opacity and fill (set on all of them as one
 * step), and two or more shapes buttons that combine them. Any selection can be aligned (one layer to the artboard),
 * and three or more distributed. Every field is one set, so one undo step.
 */
export function Props(p: Props) {
  const l = p.layers.length === 1 ? p.layers[0] : null
  return (
    <KitColors.Provider value={p.kitColors}><FileColors.Provider value={() => gatherColors(p.design)}><aside className="de-panel de-props">
      <header>
        <b>{p.layers.length > 1 ? `${p.layers.length} layers selected` : 'Properties'}</b>
      </header>
      <div className="de-props-body">
        {!p.layers.length && (p.pencil && p.onPencil
          ? <PencilProps settings={p.pencil} brushes={p.brushes} onChange={p.onPencil} />
          : <>
            {p.board && p.onBoardSize && <ArtboardSize board={p.board} onSize={p.onBoardSize} />}
            {p.board && p.onBackground && (
              <section className="de-board-background">
                <PaintRow design={p.design} label="Background" types={paintTypeChoices('rect', 'fill')} paint={p.board.background} onPaint={p.onBackground} />
              </section>
            )}
            {p.link && (
              <section className="de-board-link">
                <h4>Linked artboard</h4>
                <p>Kept the same as {p.link.name} in {p.link.design}.{p.link.component ? ` The component "${p.link.component}" shows it.` : ''}</p>
                <div className="de-reference-actions">
                  <button type="button" className="btn sm" onClick={p.link.onChange}>Change…</button>
                  <button type="button" className="btn sm" onClick={p.link.onOpen}>Open</button>
                  <button type="button" className="btn sm" title="Keep the artboard and stop updating it" onClick={p.link.onUnlink}>Unlink</button>
                </div>
              </section>
            )}
            <p className="de-empty">Select a layer to see its properties</p>
          </>)}
        {p.layers.length > 1 && <ManyProps design={p.design} layers={p.layers} onSet={p.onSet} onPreview={p.onPreview} />}
        {p.layers.length > 1 && (
          <section>
            <div className="de-icons">
              <button type="button" className="btn sm" disabled={!p.onGroup} onClick={p.onGroup}>Group</button>
              {p.onMask && <button type="button" className="btn sm" onClick={p.onMask}>Use as mask</button>}
            </div>
          </section>
        )}
        {p.layers.length > 1 && p.onCombine && p.layers.every(x => COMBINABLE.has(x.type)) && (
          <section>
            <h4>Combine shapes</h4>
            <div className="de-grid">
              {COMBINE.map(([op, label]) => (
                <button key={op} className="btn sm" onClick={() => p.onCombine?.(op)}>
                  {label}
                </button>
              ))}
            </div>
          </section>
        )}
        {l && ['rect', 'ellipse', 'line', 'path'].includes(l.type) && p.onEditPoints && (
          <section>
            <button type="button" className="btn sm" onClick={() => p.onEditPoints?.(l.id)}>Edit points</button>
          </section>
        )}
        {l && <LayerProps key={l.id} design={p.design} brushes={p.brushes} layer={l} range={p.textRange ?? null} onSet={p.onSet} onPreview={p.onPreview} onPart={p.onPart} focusPart={p.focusPart} onFlip={p.onFlip} />}
        {p.layers.length > 0 && p.onAnimate && <AnimationSettings key={`animation:${JSON.stringify(p.layers.map(layer => layer.id))}`} layers={p.layers} onAnimate={p.onAnimate} />}
        {l && p.keyframes && p.onAnimate && <Keyframes key={`keyframes:${l.id}`} design={p.design} layer={l} controls={p.keyframes} onAnimate={p.onAnimate} />}
        {l?.type === 'group' && l.clip && (
          <section>
            <h4>Mask</h4>
            <div className="de-grid">
              <Choice label="Mode" title="How the bottom layer masks the group" value={l.maskMode ?? 'clip'}
                options={MASK_MODES} onPick={maskMode => p.onSet([l.id], { maskMode })} />
              <label className="de-check">
                <Tri state={l.maskInvert ? 'on' : 'off'} disabled={!l.maskMode} onChange={maskInvert => p.onSet([l.id], { maskInvert })} />
                Invert
              </label>
              <button type="button" className="btn sm" disabled={!l.children.length} onClick={() => p.onEditMask?.(l.id)}>Edit mask</button>
              <button type="button" className="btn sm" onClick={() => p.onReleaseMask?.(l.id)}>Release mask</button>
            </div>
          </section>
        )}
        {p.layers.length > 0 && p.onAlign && (
          <section>
            <h4>{p.layers.length > 1 ? 'Align' : 'Align to artboard'}</h4>
            {p.layers.length > 1 && p.onAlignTo && (
              <div className="de-icons" role="group" aria-label="Align to">
                <span className="de-label">Align to</span>
                {(['selection', 'artboard'] as const).map(to => (
                  <button
                    key={to}
                    type="button"
                    className={`btn sm${(p.alignTo ?? 'selection') === to ? ' on' : ''}`}
                    aria-pressed={(p.alignTo ?? 'selection') === to}
                    onClick={() => p.onAlignTo?.(to)}
                  >
                    {to === 'selection' ? 'Selection' : 'Artboard'}
                  </button>
                ))}
              </div>
            )}
            <div className="de-icons">
              {ALIGN.map(([edge, label]) => (
                <IconButton key={edge} icon={edge} label={label} onClick={() => p.onAlign?.(edge, p.layers.length > 1 ? (p.alignTo ?? 'selection') : 'artboard')} />
              ))}
            </div>
            {p.layers.length > 2 && p.onDistribute && (
              <div className="de-icons">
                <span className="de-label">Distribute</span>
                <IconButton icon="across" label="Distribute across" onClick={() => p.onDistribute?.('x')} />
                <IconButton icon="down" label="Distribute down" onClick={() => p.onDistribute?.('y')} />
              </div>
            )}
          </section>
        )}
        {p.children}
      </div>
    </aside></FileColors.Provider></KitColors.Provider>
  )
}

/** Two or more layers: their opacity and fill, each set on all of them as one undo step. */
function ManyProps({ design, layers, onSet, onPreview }: { design: Design; layers: Layer[]; onSet: Props['onSet']; onPreview: Props['onPreview'] }) {
  const filled = layers.filter(x => FILLED.has(x.type))
  const fill = (x: Layer) => (x.type === 'text' ? (x.runs?.[0]?.color ?? x.fill) : x.fill)
  const all = layers.map(x => x.id)
  const opacity = same(layers.map(x => fin(x.opacity, 1)))
  return (
    <section>
      <h4>Appearance</h4>
      <div className="de-grid">
        <Num label="Opacity" suffix="%" value={opacity === null ? null : opacity * 100} onCommit={v => onSet(all, { opacity: Math.min(100, Math.max(0, v)) / 100 })} />
      </div>
      {filled.length > 0 && (
        <PaintRow
          design={design}
          label="Fill"
          types={paintTypeChoices('rect', 'fill')}
          paint={fill(filled[0])}
          mixed={!sameAll(filled.map(fill))}
          target={filled.map(x => x.id).join(',')}
          onPaint={(v, live) => onSet(filled.map(x => x.id), { fill: v }, live)}
          onPreview={v => onPreview?.(filled.map(x => x.id), v === null ? null : { fill: v })}
        />
      )}
    </section>
  )
}

const MASK_MODES: [string, string][] = [['clip', 'Clip'], ['luminance', 'Brightness'], ['alpha', 'Transparency']]
const ALIGNS: [string, string][] = [['center', 'Center'], ['inside', 'Inside'], ['outside', 'Outside']]
const CAPS: [string, string][] = [['butt', 'Flat'], ['round', 'Round'], ['square', 'Square']]
const JOINS: [string, string][] = [['miter', 'Miter'], ['round', 'Round'], ['bevel', 'Bevel']]
const ARROWS: [string, string][] = [['none', 'None'], ['start', 'Start'], ['end', 'End'], ['both', 'Both']]

/** A labelled select of a few values, each shown by its own words. */
/**
 * The artboard's size: a preset from the shared catalog (grouped like a design app's New document presets), or any
 * width and height in px, and a button that turns it between portrait and landscape.
 */
function ArtboardSize(p: { board: { width: number; height: number }; onSize(size: string | { width: number; height: number }): void }) {
  const { width, height } = p.board
  const match = Object.entries(PRESETS).find(([, s]) => (s.width === width && s.height === height) || (s.width === height && s.height === width))
  return (
    <section className="de-artboard-size">
      <h4>Artboard</h4>
      <div className="de-grid">
        <label className="de-num de-span" title="Size preset">
          <span>Size</span>
          <select aria-label="Size preset" value={match?.[0] ?? ''} onChange={e => {
            const s = PRESETS[e.target.value]
            if (!s) return
            // a preset keeps the artboard's orientation
            const turn = (width > height) !== (s.width > s.height) && s.width !== s.height
            p.onSize(turn ? { width: s.height, height: s.width } : { width: s.width, height: s.height })
          }}>
            <option value="" disabled>Custom</option>
            {CATEGORY_ORDER.map(c => {
              const items = Object.entries(PRESETS).filter(([, s]) => s.category === c)
              return items.length ? (
                <optgroup key={c} label={CATEGORY_NAMES[c]}>
                  {items.map(([id, s]) => <option key={id} value={id}>{`${s.label} (${s.width} x ${s.height})`}</option>)}
                </optgroup>
              ) : null
            })}
          </select>
        </label>
        <Num label="W" name="Artboard width" suffix="px" value={width} onCommit={w => w >= 1 && p.onSize({ width: Math.round(w), height })} />
        <Num label="H" name="Artboard height" suffix="px" value={height} onCommit={h => h >= 1 && p.onSize({ width, height: Math.round(h) })} />
        <button type="button" className="btn sm de-span" disabled={width === height} title="Swap width and height"
          onClick={() => p.onSize({ width: height, height: width })}>
          {width > height ? 'Make portrait' : 'Make landscape'}
        </button>
      </div>
    </section>
  )
}

function Choice(p: { label: string; title: string; value: string; options: [string, string][]; disabled?: boolean; onPick(v: string): void }) {
  return (
    <label className="de-num" title={p.title}>
      <span>{p.label}</span>
      <select aria-label={p.label} disabled={p.disabled} value={p.value} onChange={e => p.onPick(e.target.value)}>
        {p.options.map(([v, words]) => (
          <option key={v} value={v}>
            {words}
          </option>
        ))}
      </select>
    </label>
  )
}

function BrushPick(p: { brushes: BrushChoice[]; value?: string; alternate?: string; onPick(def?: BrushDef): void }) {
  const options: [string, string][] = [[NO_BRUSH, 'None']]
  if (p.alternate) options.push(['', p.alternate])
  for (const { def } of p.brushes) options.push([def.id, def.name])
  return <Choice label="Brush" title="Shape of the stroke" value={p.alternate ? '' : p.value ?? NO_BRUSH}
    options={options} onPick={id => {
      if (id) p.onPick(p.brushes.find(({ def }) => def.id === id)?.def)
    }} />
}

function PencilProps({ settings, brushes, onChange }: { settings: PencilSettings; brushes: BrushChoice[]; onChange(settings: PencilSettings): void }) {
  const brush = settings.brush
  const alternate = brush && !brushes.some(({ def }) => def.id === brush.id && (def === brush || sameBrush(def, brush)))
    ? `${brush.name} (${brushes.some(({ def }) => def.id === brush.id) ? 'edited' : 'library'})` : undefined
  return (
    <section>
      <h4>Pencil</h4>
      <div className="de-grid">
        <BrushPick brushes={brushes} value={brush?.id} alternate={alternate} onPick={brush => onChange({ ...settings, brush })} />
        <Num label="Size" name="Pencil size" title="Pencil size (1 to 200 px)" value={settings.size} suffix="px"
          onCommit={size => onChange({ ...settings, size: Math.max(1, Math.min(200, size)) })} />
        <Choice label="Smoothing" title="How closely the stroke follows what you draw" value={settings.smoothing}
          options={Object.keys(PENCIL_SMOOTHING).map(v => [v, said(v)])}
          onPick={smoothing => onChange({ ...settings, smoothing: smoothing as PencilSettings['smoothing'] })} />
      </div>
      {brush && <BrushSettings key={brush.id} def={brush} onChange={edited => onChange({ ...settings, brush: edited })} />}
    </section>
  )
}

const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900]
const CORNERS = ['Top left', 'Top right', 'Bottom right', 'Bottom left']

function LayerProps({ design, brushes, layer: l, range, onSet, onPreview, onPart, focusPart, onFlip }: { design: Design; brushes: BrushChoice[]; layer: Layer; range: TextRange | null; onSet: Props['onSet']; onPreview: Props['onPreview']; onPart: Props['onPart']; focusPart: Props['focusPart']; onFlip: Props['onFlip'] }) {
  const set = (props: Record<string, unknown>, live?: boolean) => onSet([l.id], props, live)
  const brush = l.type === 'path' ? l.brush : undefined
  const brushed = !!brush && !!design.brushes?.some(def => def.id === brush && !def.unknownKind)
  const brushDef = brushed ? design.brushes?.find(def => def.id === brush) : undefined
  const brushHint = 'Brushes draw their own shape'
  /** Previews one paint prop on this layer (null: stop). */
  const preview = (key: string) => (v: Paint | null) => onPreview?.([l.id], v === null ? null : { [key]: v })
  const radii: number[] = Array.isArray(l.radii) && l.radii.length === 4 ? l.radii : Array(4).fill(fin(l.radius, 0))
  const [corners, setCorners] = useState(() => Array.isArray(l.radii))
  const weight = fin(run0(l)?.font?.weight, 400)
  const fams = useFamilies()
  const text = l.type === 'text' ? l : null
  const run = text?.runs?.[0]
  // text along a path (R28)
  const onPath = !!text?.onPath
  const family = run?.font?.family ?? ''
  // text selected in a session: these styles show and set it, not the whole layer (Ruling 24)
  const part = text && range ? rangeState(range.runs, range.start, range.end) : null
  const firstOn = (has: boolean): Toggle => (has ? 'on' : 'off')
  const shows = {
    italic: part?.italic ?? firstOn(run?.font?.style === 'italic'),
    underline: part?.underline ?? firstOn(run?.underline === true),
    strike: part?.strike ?? firstOn(run?.strike === true),
    caps: part?.caps ?? firstOn(run?.caps === true)
  }
  const shownWeight = part ? part.weight : weight
  /** Sets a text style on the selected text, or on the whole layer. */
  const setStyle = (props: Record<string, unknown>, refocus = true) => (range ? range.apply(props, refocus) : set(props))
  // a press on a checkbox keeps focus in the text, so its selection stays and typing goes on
  const keep = range ? (e: React.MouseEvent) => e.preventDefault() : undefined
  const mark = { [TEXT_STYLE_ATTR]: '' }
  const comp = l.type === 'instance' ? design.components?.find(c => c.id === l.component) : undefined
  const names = new Map<string, string>()
  if (comp?.root) walk([comp.root], x => names.set(x.id, x.name))
  const overrides = l.type === 'instance' ? Object.entries(l.overrides ?? {}) : []
  const parts = l.type === 'instance' ? partsOf(design, l) : []
  const ask = focusPart && focusPart.instance === l.id ? focusPart : null
  const askedFor = ask ? (ask.part ?? parts.find(x => x.text !== null)?.id ?? null) : null
  /** Clears one field of a part's override, through the same whole-set the Reset overrides button uses. */
  const clear = (part: string, field: 'text' | 'fill') => l.type === 'instance' && set({ overrides: withoutOverride(l.overrides ?? {}, part, field) })
  return (
    <>
      <section>
        <Field className="de-name" label="Name" value={l.name} onCommit={v => set({ name: v })} />
        <div className="de-grid">
          <Num label="X" value={fin(l.x, 0)} onCommit={v => set({ x: v })} />
          <Num label="Y" value={fin(l.y, 0)} onCommit={v => set({ y: v })} />
          <Num label="W" value={fin(l.width, 0)} onCommit={v => set({ width: v })} />
          <Num label="H" value={fin(l.height, 0)} onCommit={v => set({ height: v })} />
        </div>
      </section>
      <section>
        <h4>Appearance</h4>
        <div className="de-grid">
          {l.type !== 'connector' && (
            <Num label="Rotation" suffix="deg" value={fin(l.rotation, 0)} onCommit={v => set({ rotation: normalizeRotation(v) })} />
          )}
          {l.type !== 'connector' && onFlip && (
            <div className="de-num">
              <span>Flip</span>
              <div className="de-icons">
                <IconButton icon="flipX" label="Flip horizontal (Shift+H)" onClick={() => onFlip('x')} />
                <IconButton icon="flipY" label="Flip vertical (Shift+V)" onClick={() => onFlip('y')} />
              </div>
            </div>
          )}
          <Num label="Opacity" suffix="%" value={fin(l.opacity, 1) * 100} onCommit={v => set({ opacity: Math.min(100, Math.max(0, v)) / 100 })} />
          <label className="de-num" title="Blend">
            <span>Blend</span>
            <select aria-label="Blend" value={l.blend || 'normal'} onChange={e => set({ blend: e.target.value })}>
              {BLENDS.map(b => (
                <option key={b} value={b}>
                  {said(b)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>
      {SHAPES.has(l.type) && (
        <section>
          <h4>Fill and stroke</h4>
          {l.type !== 'line' && <PaintRow design={design} label="Fill" types={paintTypeChoices(l.type, 'fill')} paint={l.fill} onPaint={(v, live) => set({ fill: v }, live)} onPreview={preview('fill')} />}
          <PaintRow design={design} label="Stroke" types={paintTypeChoices(l.type, 'stroke')} paint={l.type === 'line' ? (l.stroke ?? l.fill) : l.stroke} onPaint={(v, live) => set({ stroke: v }, live)} onPreview={preview('stroke')} />
          <div className="de-grid">
            <Num label="Stroke width" value={fin(l.strokeWidth, l.type === 'line' ? 1 : 0)} onCommit={v => set({ strokeWidth: v })} />
            {l.type === 'path' && <BrushPick brushes={brushes} value={brush} alternate={brush && !brushed ? `${brush} (missing)` : undefined}
              onPick={def => set({ brush: def ?? NO_BRUSH })} />}
            <label className="de-num" title={brushed ? brushHint : 'Dash: the lengths of each dash and gap, like 4 2'}>
              <span>Dash</span>
              <Field label="Dash" disabled={brushed} value={Array.isArray(l.dash) ? l.dash.map(fmt).join(' ') : ''} onCommit={v => set({ dash: v.trim() ? v : null })} />
            </label>
            {(brushed || l.type === 'rect' || l.type === 'ellipse' || (l.type === 'path' && closedPath(l.d))) && (
              <Choice label="Align" disabled={brushed} title={brushed ? brushHint : 'Where the stroke sits on the outline'} value={l.strokeAlign ?? 'center'} options={ALIGNS} onPick={v => set({ strokeAlign: v })} />
            )}
            {(brushed || l.type === 'line' || (l.type === 'path' && !closedPath(l.d))) && (
              <Choice label="Caps" disabled={brushed} title={brushed ? brushHint : 'How the ends of the stroke look'} value={l.cap ?? 'butt'} options={CAPS} onPick={v => set({ cap: v })} />
            )}
            {(l.type === 'rect' || l.type === 'path') && <Choice label="Joins" disabled={brushed} title={brushed ? brushHint : 'How the stroke turns its corners'} value={l.join ?? 'miter'} options={JOINS} onPick={v => set({ join: v })} />}
            {(l.type === 'line' || (l.type === 'path' && (brushed || !closedPath(l.d) || (l.arrow ?? 'none') !== 'none'))) && (
              <Choice label="Arrows" disabled={brushed} title={brushed ? brushHint : 'An arrowhead at the start, the end or both'} value={l.arrow ?? 'none'} options={ARROWS} onPick={v => set({ arrow: v })} />
            )}
          </div>
          {brushDef && <BrushSettings key={brushDef.id} def={brushDef} onChange={edited => set({ brush: edited })} />}
          {l.type === 'rect' && (
            <>
              <div className="de-grid">
                <Num label="Corner radius" value={same(radii)} onCommit={v => set({ radius: v })} />
                <div className="de-num">
                  <span>Corners</span>
                  <div className="de-icons">
                    <IconButton icon="corners" label="Each corner on its own" on={corners} onClick={() => setCorners(c => !c)} />
                  </div>
                </div>
              </div>
              {corners && (
                <div className="de-grid">
                  {CORNERS.map((label, i) => (
                    <Num key={label} label={label} value={radii[i]} onCommit={v => set({ radius: radii.map((r, j) => (j === i ? v : r)) })} />
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      )}
      {l.type === 'path' && l.shape && (
        <section>
          <h4>{l.shape.kind === 'star' ? 'Star' : 'Polygon'}</h4>
          <div className="de-grid">
            <Num
              label={l.shape.kind === 'star' ? 'Points' : 'Sides'}
              value={l.shape.count}
              onCommit={v => set({ shape: { count: Math.min(MAX_SHAPE_COUNT, Math.max(3, Math.round(v))) } })}
            />
            {l.shape.kind === 'star' && (
              <Num
                label="Inner radius"
                suffix="%"
                value={Math.round(fin(l.shape.ratio, DEFAULT_STAR_RATIO) * 1000) / 10}
                onCommit={v => set({ shape: { ratio: Math.min(100, Math.max(1, v)) / 100 } })}
              />
            )}
          </div>
        </section>
      )}
      {text && (
        <section>
          <h4>Text</h4>
          <Field lines className="de-text" label="Text" value={text.runs.map(r => r.text).join('')} onCommit={v => set({ text: v })} />
          <label className="de-num de-wide" title="Font">
            <span>Font</span>
            <select aria-label="Font" value={family} onChange={e => set({ font: e.target.value })}>
              {!fams && <option value={family}>{family}</option>}
              {fams && !fams.includes(family) && <option value={family}>{family} (not installed)</option>}
              {fams?.map(f => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>
          {/* the first run's color (or the layer's fill), set on every run; or the selected text's */}
          <div className="de-contents" {...mark}>
            {part ? (
              <PaintRow
                design={design}
                label="Color"
                name="Text"
                types={paintTypeChoices('text', 'text')}
                optional={false}
                paint={part.color ?? l.fill ?? BLACK}
                mixed={part.color === undefined}
                onPaint={v => setStyle({ color: v }, false)}
                onPreview={v => range?.preview(v === null ? null : { color: v })}
              />
            ) : (
              <PaintRow design={design} label="Color" name="Text" types={paintTypeChoices('text', 'text')} optional={false} paint={run?.color ?? l.fill ?? BLACK} onPaint={(v, live) => set({ color: v }, live)} onPreview={preview('color')} />
            )}
          </div>
          <div className="de-grid">
            <Num label="Size" value={fin(run?.size, 24)} onCommit={v => set({ size: v })} />
            <label className="de-num" title="Weight" {...mark}>
              <span>Weight</span>
              <select aria-label="Weight" value={shownWeight === null ? '' : String(shownWeight)} onChange={e => e.target.value && setStyle({ weight: Number(e.target.value) })}>
                {shownWeight === null && <option value="">Mixed</option>}
                {shownWeight !== null && !WEIGHTS.includes(shownWeight) && <option value={String(shownWeight)}>{shownWeight}</option>}
                {WEIGHTS.map(w => (
                  <option key={w} value={String(w)}>
                    {w}
                  </option>
                ))}
              </select>
            </label>
            <label className="de-check de-grid-check" onMouseDown={keep} {...mark}>
              <Tri state={shows.italic} onChange={on => setStyle({ italic: on })} />
              Italic
            </label>
            {/* underline and strikethrough aren't drawn along a path (R28) */}
            <label className="de-check de-grid-check" title={onPath ? NOT_ON_PATH : undefined} onMouseDown={keep} {...mark}>
              <Tri state={shows.underline} disabled={onPath} onChange={on => setStyle({ underline: on })} />
              Underline
            </label>
            <label className="de-check de-grid-check" title={onPath ? NOT_ON_PATH : undefined} onMouseDown={keep} {...mark}>
              <Tri state={shows.strike} disabled={onPath} onChange={on => setStyle({ strike: on })} />
              Strikethrough
            </label>
            <label className="de-check de-grid-check" onMouseDown={keep} {...mark}>
              <Tri state={shows.caps} onChange={on => setStyle({ caps: on })} />
              All caps
            </label>
            <label className="de-num" title="Align">
              <span>Align</span>
              <select aria-label="Align" value={text.align || 'left'} onChange={e => set({ align: e.target.value })}>
                {['left', 'center', 'right', 'justify'].map(a => (
                  <option key={a} value={a}>
                    {said(a)}
                  </option>
                ))}
              </select>
            </label>
            {/* text along a path sits on its path, so it has no vertical alignment (R28) */}
            {!onPath && (
              <label className="de-num" title="Vertical align">
                <span>Vertical align</span>
                <select aria-label="Vertical align" value={text.valign || 'top'} onChange={e => set({ valign: e.target.value })}>
                  {['top', 'middle', 'bottom'].map(a => (
                    <option key={a} value={a}>
                      {said(a)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Num label="Letter spacing" suffix="px" value={fin(run?.letterSpacing, 0)} onCommit={v => set({ letterSpacing: v })} />
            <Num label="Line height" value={fin(run?.lineHeight, 1.2)} onCommit={v => set({ lineHeight: v })} />
            {!onPath && (
              <label className="de-num" title="Box text wraps in its width; point text grows to fit its lines">
                <span>Box or point</span>
                <select aria-label="Box or point" value={text.mode || 'box'} onChange={e => set({ mode: e.target.value })}>
                  <option value="box">Box</option>
                  <option value="point">Point</option>
                </select>
              </label>
            )}
          </div>
          {onPath && (
            <>
              <p className="de-line">Along a path</p>
              <div className="de-grid">
                {/* the offset moves left text; centered and right text keep to the path's middle and end (R28) */}
                <Num
                  label="Offset"
                  suffix="px"
                  value={fin(text.onPath?.offset, 0)}
                  disabled={text.align === 'center' || text.align === 'right'}
                  title={text.align === 'center' || text.align === 'right' ? 'Offset moves left aligned text along the path' : 'Offset'}
                  onCommit={v => set({ onPath: { offset: v } })}
                />
                <button type="button" className="btn sm" title="Make it point text on one line again" onClick={() => set({ onPath: 'none' })}>
                  Take it off the path
                </button>
              </div>
            </>
          )}
        </section>
      )}
      <Effects layer={l} set={set} />
      {l.type === 'instance' && (
        <section>
          <h4>Component</h4>
          <p className="de-line">{comp?.name ?? 'Missing component'}</p>
          {parts.length > 0 && onPart && (
            <div className="de-parts">
              {parts.map(x => (
                <PartRow
                  key={x.id}
                  part={x}
                  focus={ask && askedFor === x.id ? ask.n : undefined}
                  onText={v => onPart(l.id, x.id, { text: v })}
                  onFill={(v, live) => onPart(l.id, x.id, { fill: v }, live)}
                  onClear={f => clear(x.id, f)}
                />
              ))}
            </div>
          )}
          {overrides.length ? (
            <ul className="de-overrides">
              {overrides.map(([id, o]) => (
                <li key={id}>
                  <b>{names.get(id) ?? id}</b> <span className="muted">{overrideWords(o)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="de-line muted">No overrides</p>
          )}
          <button className="btn sm" disabled={!overrides.length} onClick={() => set({ overrides: {} })}>
            Reset overrides
          </button>
        </section>
      )}
    </>
  )
}

/** What Add shadow adds: a soft drop shadow just below. */
const NEW_SHADOW: Shadow = { x: 0, y: 4, blur: 8, color: '#00000040' }
const SHADOW_KINDS: [string, string][] = [['drop', 'Drop'], ['inner', 'Inner']]

/**
 * A layer's shadows, each Drop or Inner with its offset, blur, spread, color and Remove, in paint order (the first
 * drawn lowest), with Add shadow (up to 8); and the layer's blur. Every change sets the whole list as one undo step,
 * a color picker dragged sharing one.
 */
function Effects({ layer: l, set }: { layer: Layer; set(props: Record<string, unknown>, live?: boolean): void }) {
  const list = shadowsOf(l)
  const write = (next: Shadow[], live?: boolean) => set({ shadows: next.length ? next : 'none' }, live)
  const change = (i: number, patch: Partial<Shadow>, live?: boolean) => write(list.map((s, j) => (j === i ? { ...s, ...patch } : s)), live)
  const full = list.length >= MAX_SHADOWS
  return (
    <section>
      <h4>Effects</h4>
      {list.map((s, i) => {
        const name = `Shadow ${i + 1}`
        return (
          <div key={i} className="de-shadow" role="group" aria-label={name}>
            <div className="de-prop-row">
              <select className="de-shadow-kind" aria-label={`${name} kind`} value={s.inner ? 'inner' : 'drop'} onChange={e => change(i, { inner: e.target.value === 'inner' })}>
                {SHADOW_KINDS.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
              <Well label={`${name} color`} value={s.color} onColor={(v, live) => change(i, { color: v }, live)} />
              <button type="button" className="btn sm" title={`Remove ${name.toLowerCase()}`} onClick={() => write(list.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
            <div className="de-grid de-grid-4">
              <Num label="X" name={`${name} x`} value={fin(s.x, 0)} onCommit={v => change(i, { x: v })} />
              <Num label="Y" name={`${name} y`} value={fin(s.y, 0)} onCommit={v => change(i, { y: v })} />
              <Num label="Blur" name={`${name} blur`} value={fin(s.blur, 0)} onCommit={v => change(i, { blur: Math.max(0, v) })} />
              <Num label="Spread" name={`${name} spread`} value={fin(s.spread, 0)} onCommit={v => change(i, { spread: v })} />
            </div>
          </div>
        )
      })}
      <button type="button" className="btn sm" disabled={full} title={full ? `A layer can have at most ${MAX_SHADOWS} shadows` : 'Add a drop shadow'} onClick={() => write([...list, NEW_SHADOW])}>
        Add shadow
      </button>
      <div className="de-grid">
        <Num label="Blur" name="Layer blur" value={fin(l.blur, 0)} onCommit={v => set({ blur: Math.max(0, v) })} />
      </div>
    </section>
  )
}

/** One part of an instance: its text field and fill color, each with Reset once this instance changed it. */
function PartRow(p: { part: Part; focus?: number; onText(v: string): void; onFill(v: string, live?: boolean): void; onClear(field: 'text' | 'fill'): void }) {
  const { part: x } = p
  return (
    <div className="de-part">
      <b className="de-part-name" title={x.name}>{x.name}</b>
      {x.text !== null && (
        <div className="de-prop-row">
          <Field className="de-part-text" label={`${x.name} text`} value={x.text} focus={p.focus} onCommit={p.onText} />
          {x.textChanged && (
            <button className="btn sm" aria-label={`Reset ${x.name} text`} title="Back to the component's text" onClick={() => p.onClear('text')}>
              Reset
            </button>
          )}
        </div>
      )}
      {x.fill !== null && (
        <div className="de-prop-row">
          <span className="de-label">Fill</span>
          <Well label={`${x.name} fill`} value={x.fill} onColor={p.onFill} />
          {x.fillChanged && (
            <button className="btn sm" aria-label={`Reset ${x.name} fill`} title="Back to the component's color" onClick={() => p.onClear('fill')}>
              Reset
            </button>
          )}
        </div>
      )}
    </div>
  )
}
