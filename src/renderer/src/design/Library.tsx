import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { strokeOutline } from '../../../shared/design/brush'
import { bristleMarks } from '../../../shared/design/bristleMarks'
import { brushTexture } from '../../../shared/design/brushTexture'
import { fin } from '../../../shared/design/geometry'
import { KIT_PREFIX, linkedKitItem, kitName, kitPanel, type KitPanel } from '../../../shared/design/kit'
import { walk } from '../../../shared/design/model'
import type { BrushDef, Design, Layer, Paint, Styles } from '../../../shared/design/types'
import type { AgentOp } from '../../../shared/types'
import type { brushLibraryRows } from './layerRows'
import { BrushTexturePreview } from './BrushTexturePreview'
import { isLoaded, loadedPreviewSvg } from './loadedPreview'

/** A paint's color, with a style paint's own color; null for none or a gradient. */
export function paintHex(design: Design, paint: Paint | null | undefined): string | null {
  if (!paint) return null
  if (paint.type === 'color') return paint.color
  if (paint.type === 'style') return design.styles?.colors?.find(c => c.name === paint.ref)?.color ?? null
  return null
}

/** The paint a layer's color style would replace: a text's first run (else its fill), a line's stroke, a shape's fill. */
function paintOf(l: Layer): Paint | null | undefined {
  if (l.type === 'text') return l.runs?.[0]?.color ?? l.fill
  if (l.type === 'line') return l.stroke ?? l.fill
  return l.fill
}

/** The prop that writes a layer's main color, or null when it has none. */
function colorProp(l: Layer): 'fill' | 'stroke' | 'color' | null {
  if (l.type === 'rect' || l.type === 'ellipse' || l.type === 'path') return 'fill'
  if (l.type === 'line') return 'stroke'
  if (l.type === 'text') return 'color'
  return null
}

/** The first "<base> <n>" no style has yet. */
function freeName(design: Design, base: string): string {
  const taken = new Set([...(design.styles?.colors ?? []), ...(design.styles?.text ?? [])].map(s => s.name))
  let n = 1
  while (taken.has(`${base} ${n}`)) n++
  return `${base} ${n}`
}

/**
 * Picks a color style for a paint. Choosing one paints with it; "No style" keeps the color it shows as a plain one.
 * Shows only when the design has color styles (or the paint already uses one).
 */
export function StylePick(p: { design: Design; kitColors?: KitPanel['colors']; paint: Paint | null | undefined; label: string; onPick(paint: Paint | string): void }) {
  const names = p.design.styles?.colors?.filter(c => !linkedKitItem(p.design, 'color', c.name)).map(c => c.name) ?? []
  const brand = p.kitColors ?? []
  const current = p.paint?.type === 'style' ? p.paint.ref : ''
  if (!p.paint || (!names.length && !brand.length && !current)) return null
  return (
    <select
      className="de-style-pick"
      aria-label={`${p.label} style`}
      title={current ? `Style ${current}` : 'Paint with a color style'}
      value={current}
      onChange={e => {
        const v = e.target.value
        const hex = paintHex(p.design, p.paint)
        if (v) p.onPick(names.includes(v) || brand.some(c => c.linked && (c.ref ?? kitName(c.name)) === v)
          ? { type: 'style', ref: v } : `style:${v}`)
        else if (hex) p.onPick(hex)
      }}
    >
      <option value="">{current ? 'No style' : 'Style'}</option>
      {current && !names.includes(current) && !brand.some(c => (c.ref ?? kitName(c.name)) === current) &&
        <option value={current}>{current}{paintHex(p.design, p.paint) ? '' : ' (missing)'}</option>}
      {names.map(n => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
      {brand.length > 0 && <optgroup label="Brand kit">
        {brand.map(c => <option key={c.ref ?? c.name} value={c.ref ?? kitName(c.name)}>{c.name}</option>)}
      </optgroup>}
    </select>
  )
}

/**
 * A swatch that is a color input: dragging in the picker shows live, and the color is committed once when the picker
 * lets go (the native change event), so one change is one undo step.
 */
function SwatchPick(p: { color: string; label: string; onCommit(color: string): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const el = useRef<HTMLInputElement>(null)
  const live = useRef({ draft, color: p.color, onCommit: p.onCommit })
  live.current = { draft, color: p.color, onCommit: p.onCommit }
  useEffect(() => {
    const node = el.current
    if (!node) return
    const done = () => {
      const { draft: d, color, onCommit } = live.current
      live.current.draft = null
      setDraft(null)
      if (d && d.toLowerCase() !== color.toLowerCase()) onCommit(d)
    }
    node.addEventListener('change', done)
    node.addEventListener('blur', done)
    return () => {
      node.removeEventListener('change', done)
      node.removeEventListener('blur', done)
    }
  }, [])
  const six = /^#[0-9a-f]{6}/i.test(p.color) ? p.color.slice(0, 7) : '#000000'
  return (
    <input
      ref={el}
      type="color"
      className="de-swatch-pick"
      aria-label={p.label}
      title="Change this style's color"
      value={draft ?? six}
      onChange={e => {
        live.current.draft = e.target.value
        setDraft(e.target.value)
      }}
    />
  )
}

/** A name with a rename button that turns it into a field, committing on Enter or blur and going back on Escape. */
function Named(p: { value: string; label: string; onCommit(v: string): void; onClick?(): void; title?: string; children?: React.ReactNode }) {
  const [draft, setDraft] = useState<string | null>(null)
  const done = (ok: boolean) => {
    const v = draft?.trim()
    setDraft(null)
    if (ok && v && v !== p.value) p.onCommit(v)
  }
  if (draft !== null) {
    return (
      <input
        className="de-rename"
        aria-label={p.label}
        autoFocus
        value={draft}
        spellCheck={false}
        onChange={e => setDraft(e.target.value)}
        onFocus={e => e.currentTarget.select()}
        onBlur={() => done(true)}
        onKeyDown={e => {
          if (e.key === 'Enter') done(true)
          else if (e.key === 'Escape') done(false)
          e.stopPropagation()
        }}
      />
    )
  }
  return (
    <>
      <button className="de-lib-name" title={p.title} onClick={p.onClick}>
        {p.children}
        <span>{p.value}</span>
      </button>
      <button className="de-x" aria-label={`Rename ${p.value}`} title="Rename" onClick={() => setDraft(p.value)}>
        <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
          <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" />
        </svg>
      </button>
    </>
  )
}

const PREVIEW_PATH = 'M7 12C36 -1 83 25 113 12'

function BrushPreview({ def }: { def: BrushDef }) {
  const unique = useId()
  const d = useMemo(() => def.kind === 'bristle-curve' ? '' : strokeOutline(PREVIEW_PATH, def, 10), [def])
  const marks = useMemo(() => def.kind === 'bristle-curve' ? bristleMarks(PREVIEW_PATH, def, 10, undefined, def.id) : null, [def])
  const kind = brushTexture(def.kind)
  // a loaded brush: drawn by the shared renderer, so its ridges and grooves show as they do on the canvas
  const loaded = useMemo(() => isLoaded(def) ? loadedPreviewSvg(def, PREVIEW_PATH, 10, 120, 24, unique) : null, [def])
  if (loaded) return <span className="de-brush-preview" aria-hidden="true" dangerouslySetInnerHTML={{ __html: loaded }} />
  if (marks) {
    return (
      <svg className="de-brush-preview" width="120" height="24" viewBox="0 0 120 24" aria-hidden="true">
        {marks.core && <path d={marks.core} fill="currentColor" />}
        {marks.marks.map(m => (
          <path key={m.tone} d={m.d} fill="none" stroke="currentColor" strokeWidth={marks.markWidth} strokeLinecap="round" strokeLinejoin="round" />
        ))}
      </svg>
    )
  }
  return (
    <svg className="de-brush-preview" width="120" height="24" viewBox="0 0 120 24" aria-hidden="true">
      {kind ? <BrushTexturePreview kind={kind} size={10} ink={{ x: 1, y: 1, w: 118, h: 22 }}>
        <path d={d} fill="currentColor" />
      </BrushTexturePreview> : <path d={d} fill="currentColor" fillRule="evenodd" />}
    </svg>
  )
}

interface LibraryProps {
  design: Design
  brand?: KitPanel
  kitText?: Styles['text']
  brushes: ReturnType<typeof brushLibraryRows>
  pencilActive: boolean
  pencilBrush?: BrushDef
  onBrush(def: BrushDef): void
  onImportBrush(file: File, pattern: boolean): void
  onDeleteBrush(id: string): void
  onExportBrush(def: BrushDef): void
  /** Opens the marketplace on its Brush packs view. */
  onMoreBrushes(): void
  /** the selected layers */
  layers: Layer[]
  /** Runs ops on the current artboard as one undo step (a refusal shows as a message). */
  run(ops: AgentOp[]): void
  /** Places an instance of a component at the middle of the artboard in view. */
  onPlace(component: string): void
  /** Makes a component of the selected layers. */
  onCreate(): void
}

/**
 * The design's color styles, text styles and components, below the layer properties. A color style click paints the
 * selection with it; a text style click gives the selected text its font, size and weight; "Place" puts an instance of
 * a component on the artboard in view. The pencil renames.
 */
export function Library(p: LibraryProps) {
  const { design, layers } = p
  const [pattern, setPattern] = useState(false)
  const brushInput = useRef<HTMLInputElement>(null)
  const colors = design.styles?.colors?.filter(c => !linkedKitItem(design, 'color', c.name)) ?? []
  const texts = design.styles?.text ?? []
  const comps = design.components ?? []
  const ownComponents = comps.filter(c => !linkedKitItem(design, 'component', c.id))
  // A source item that disappeared still has a saved copy the user can detach.
  const saved = p.brand?.note === null && design.kit ? kitPanel(design, null) : undefined
  const liveColorRefs = new Set(p.brand?.colors.map(c => c.ref ?? kitName(c.name)))
  const liveComponentRefs = new Set(p.brand?.components.map(c => c.ref ?? kitName(c.name)))
  const kitColors = [...(p.brand?.colors ?? []), ...(saved?.colors.filter(c => !liveColorRefs.has(c.ref ?? kitName(c.name))) ?? [])]
  const kitComponents = [...(p.brand?.components ?? []), ...(saved?.components.filter(c => !liveComponentRefs.has(c.ref ?? kitName(c.name))) ?? [])]
  const counts = useMemo(() => {
    const n = new Map<string, number>()
    // only the design's own components show a count: with none, no layer is walked (an edit to a large design would
    // walk them all on every render)
    if (!ownComponents.length) return n
    const roots = [...design.artboards.flatMap(a => a.layers), ...comps.flatMap(c => (c.root ? [c.root] : []))]
    walk(roots, l => {
      if (l.type === 'instance') n.set(l.component, (n.get(l.component) ?? 0) + 1)
    })
    return n
  }, [design])

  const paintable = layers.filter(l => colorProp(l))
  const apply = (paint: Paint | string) =>
    p.run(paintable.map(l => ({ op: 'set', layer: l.id, props: { [colorProp(l)!]: paint } })))
  const one = layers.length === 1 ? layers[0] : null
  const fillHex = one ? paintHex(design, paintOf(one)) : null
  const addColor = () => fillHex && p.run([{ op: 'style', color: { name: freeName(design, 'Color'), color: fillHex } }])

  const texted = layers.filter(l => l.type === 'text')
  const applyText = (run: Styles['text'][number]['run'], fromKit = false) => {
    // Applying a kit text style copies its font properties. The saved asset in the kit belongs to that document.
    const props: Record<string, unknown> = {
      font: fromKit ? { family: run.font.family, weight: run.font.weight, style: run.font.style, postscript: run.font.postscript } : run.font,
      size: run.size
    }
    if (run.letterSpacing !== undefined) props.letterSpacing = run.letterSpacing
    if (run.lineHeight !== undefined) props.lineHeight = run.lineHeight
    p.run(texted.map(l => ({ op: 'set', layer: l.id, props })))
  }
  const oneText = one?.type === 'text' ? one : null
  const addText = () => {
    const r = oneText?.runs?.[0]
    if (!r) return
    const { text: _text, ...run } = r
    p.run([{ op: 'style', text: { name: freeName(design, 'Text'), run } }])
  }
  const detach = (kind: 'color' | 'component', name: string) => p.run([{ op: 'kit', action: 'detach', kind, name }])

  return (
    <>
      {p.brand && <section className="de-lib de-brand-kit" aria-label="Brand kit">
        <h4>Brand kit</h4>
        {p.brand.note && <p className="de-line muted">{p.brand.note}</p>}
        {kitColors.map(c => (
          <div className="de-lib-row" key={c.ref ?? c.name}>
            <button type="button" className="de-lib-name" disabled={!paintable.length}
              title={`Paint the selection with ${c.name}`} onClick={() => apply(c.linked ? { type: 'style', ref: c.ref ?? kitName(c.name) } : `style:${c.ref ?? kitName(c.name)}`)}>
              <span className="de-swatch" style={{ backgroundColor: c.color }} />
              <span>{c.ref?.slice(KIT_PREFIX.length) ?? c.name}</span>
            </button>
            {c.linked && <button type="button" className="btn sm" aria-label={`Detach color ${c.name}`} onClick={() => detach('color', c.ref ?? kitName(c.name))}>Detach</button>}
          </div>
        ))}
        {p.brand.text.map(s => {
          const style = p.kitText?.find(t => t.name === s.name)
          return style && <div className="de-lib-row" key={s.name}>
            <button type="button" className="de-lib-name" disabled={!texted.length}
              title={`Apply the ${s.name} text style to the selection`} onClick={() => applyText(style.run, true)}>
              <span>{s.name}</span>
            </button>
            <span className="muted de-note">{`${fin(style.run.size, 0)} / ${style.run.font.weight}`}</span>
          </div>
        })}
        {kitComponents.map(c => {
          const ref = c.ref ?? kitName(c.name)
          const saved = c.linked ? comps.find(comp => comp.name === ref) : undefined
          return <div className="de-lib-row wrap" key={ref}>
            <span className="de-kit-component">{c.ref?.slice(KIT_PREFIX.length) ?? c.name}</span>
            <button type="button" className="btn sm" aria-label={`Place ${c.name}`} onClick={() => p.onPlace(saved?.id ?? ref)}>Place</button>
            {c.linked && <button type="button" className="btn sm" aria-label={`Detach component ${c.name}`} onClick={() => detach('component', ref)}>Detach</button>}
          </div>
        })}
      </section>}
      {(p.pencilActive || layers.some(layer => layer.type === 'path')) && (
        <details className="de-brush-library">
          <summary>Brush library</summary>
          <div className="de-brush-library-body">
            {p.brushes.map(({ def, removable, shadowed, pack }) => (
              <div className={`de-lib-row${removable ? ' wrap de-own' : ''}`} key={`${def.id}:${shadowed}`}>
                <button
                  type="button"
                  className="de-lib-name de-brush-choice"
                  aria-pressed={def === p.pencilBrush}
                  title={shadowed ? `${def.name} (library)` : def.name}
                  onClick={() => p.onBrush(def)}
                >
                  <BrushPreview def={def} />
                  <span>{def.name}{shadowed ? ' (library)' : ''}{pack ? <span className="muted"> &middot; {pack}</span> : null}</span>
                </button>
                {removable && (
                  <button type="button" className="de-x de-export" aria-label={`Export ${def.name}`} title="Save this brush as a .gbrush file" onClick={() => p.onExportBrush(def)}>
                    Export...
                  </button>
                )}
                {removable && (
                  <button type="button" className="de-x" aria-label={`Delete ${def.name} from the brush library`} title="Delete from the brush library"
                    onClick={() => p.onDeleteBrush(def.id)}>
                    &times;
                  </button>
                )}
              </div>
            ))}
            <label className="de-check">
              <input type="checkbox" checked={pattern} onChange={e => setPattern(e.currentTarget.checked)} />
              Import SVG as a pattern
            </label>
            <button type="button" className="btn sm" onClick={() => brushInput.current?.click()}>Import brush...</button>
            <button type="button" className="btn sm" onClick={p.onMoreBrushes}>Get more brushes</button>
            <input
              ref={brushInput}
              type="file"
              accept=".svg,.gbrush"
              hidden
              onChange={e => {
                const file = e.currentTarget.files?.[0]
                e.currentTarget.value = ''
                if (file) p.onImportBrush(file, pattern)
              }}
            />
          </div>
        </details>
      )}
      <section className="de-lib">
        <h4>Color styles</h4>
        {!colors.length && <p className="de-line muted">No color styles yet</p>}
        {colors.map(c => (
          <div className="de-lib-row" key={c.name}>
            <SwatchPick color={c.color} label={`Color of ${c.name}`} onCommit={color => p.run([{ op: 'style', color: { name: c.name, color } }])} />
            <Named
              value={c.name}
              label="Style name"
              title={paintable.length ? `Paint the selection with ${c.name}` : 'Select a shape or text to paint it with this style'}
              onClick={() => paintable.length && apply({ type: 'style', ref: c.name })}
              onCommit={to => p.run([{ op: 'style', rename: { from: c.name, to } }])}
            />
            <button className="de-x" aria-label={`Delete style ${c.name}`} title="Delete this style" onClick={() => p.run([{ op: 'style', remove: c.name }])}>
              &times;
            </button>
          </div>
        ))}
        <button className="btn sm" disabled={!fillHex} onClick={addColor}>
          Add the fill as a color style
        </button>
      </section>
      <section className="de-lib">
        <h4>Text styles</h4>
        {!texts.length && <p className="de-line muted">No text styles yet</p>}
        {texts.map(s => (
          <div className="de-lib-row" key={s.name}>
            <Named
              value={s.name}
              label="Style name"
              title={texted.length ? `Give the selected text ${s.run.font?.family} ${fin(s.run.size, 0)}` : 'Select text to apply this style'}
              onClick={() => texted.length && applyText(s.run)}
              onCommit={to => p.run([{ op: 'style', rename: { from: s.name, to } }])}
            />
            <span className="muted de-note">{`${fin(s.run.size, 0)} / ${s.run.font?.weight ?? 400}`}</span>
            <button className="de-x" aria-label={`Delete style ${s.name}`} title="Delete this style" onClick={() => p.run([{ op: 'style', remove: s.name }])}>
              &times;
            </button>
          </div>
        ))}
        <button className="btn sm" disabled={!oneText} onClick={addText}>
          Add the text as a text style
        </button>
      </section>
      <section className="de-lib">
        <h4>Components</h4>
        {!ownComponents.length && <p className="de-line muted">No components yet</p>}
        {ownComponents.map(c => {
          const n = counts.get(c.id) ?? 0
          return (
            <div className="de-lib-row wrap" key={c.id}>
              <Named value={c.name} label="Component name" onCommit={name => p.run([{ op: 'component', action: 'rename', component: c.id, name }])} />
              <button className="de-x" aria-label={`Delete component ${c.name}`} title="Delete this component" onClick={() => p.run([{ op: 'component', action: 'delete', component: c.id }])}>
                &times;
              </button>
              <div className="de-lib-sub">
                <span className="muted de-note">{n === 1 ? '1 instance' : `${n} instances`}</span>
                <button className="btn sm" title="Put an instance on the artboard in view" onClick={() => p.onPlace(c.id)}>
                  Place
                </button>
              </div>
            </div>
          )
        })}
        <button className="btn sm" disabled={!layers.length} onClick={p.onCreate}>
          Create component from selection
        </button>
      </section>
    </>
  )
}
