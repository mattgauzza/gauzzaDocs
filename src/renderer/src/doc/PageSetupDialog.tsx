import { useEffect, useRef, useState } from 'react'
import { DEFAULT_COLOR, DEFAULT_PAGE, type Orientation, PAPER, type PageSetup, mergeSetup, pageColor, pageInches, paperLabel } from '../../../shared/pageSetup'
import { type SizeUnit, convert } from '../../../shared/pageSizes'
import { Modal } from '../shell/Dialogs'

/** What a change applies to: every page, or the page the cursor is on. */
export type PageScope = 'document' | 'page'

/** What both dialogs are told about the document. */
export interface PageDialogProps {
  /** The whole document's setup and page color, and the setup of the page the cursor is on. */
  doc: PageSetup
  here: PageSetup
  color: string | null
  /** The cursor's page (1-based) and how many there are. One page: the change can only be for the whole document. */
  page: number
  pages: number
  onClose(): void
}

const DEFAULT_KEY = 'docPageDefault'
/** The setup the person saved with "Set as default", for a new, empty document. */
export function savedPageDefault(): { setup: PageSetup; color: string | null } | null {
  try {
    const v = JSON.parse(localStorage.getItem(DEFAULT_KEY) || 'null') as { setup?: PageSetup; color?: string | null } | null
    return v?.setup ? { setup: mergeSetup(DEFAULT_PAGE, v.setup), color: pageColor(v.color) } : null
  } catch {
    return null
  }
}

function ApplyTo(props: { scope: PageScope; onScope(s: PageScope): void; page: number; pages: number }) {
  return (
    <label>Apply to
      <select value={props.scope} onChange={e => props.onScope(e.target.value as PageScope)}>
        <option value="document">Whole document</option>
        {props.pages > 1 && <option value="page">This page (page {props.page} of {props.pages})</option>}
      </select>
    </label>
  )
}

function OrientationPick(props: { value: Orientation; onChange(o: Orientation): void; inline?: boolean }) {
  return (
    <fieldset className={`page-orient${props.inline ? ' inline' : ''}`}>
      <legend>Orientation</legend>
      {(['portrait', 'landscape'] as const).map(o => (
        <label key={o} className="row">
          <input type="radio" name="page-orientation" checked={props.value === o} onChange={() => props.onChange(o)} />
          {o === 'portrait' ? 'Portrait' : 'Landscape'}
        </label>
      ))}
    </fieldset>
  )
}

/** Format > Page orientation: portrait or landscape, for the whole document or the page the cursor is on. */
export function PageOrientationDialog(props: PageDialogProps & { onApply(orientation: Orientation, scope: PageScope): string | void }) {
  const [scope, setScope] = useState<PageScope>('document')
  const [picked, setPicked] = useState<Orientation | null>(null)
  const [error, setError] = useState('')
  // until one is picked, the dialog shows what the pages it would change have now
  const value = picked ?? (scope === 'page' ? props.here : props.doc).orientation
  return (
    <Modal
      title="Page orientation"
      onClose={props.onClose}
      footer={<>
        <button className="btn" onClick={props.onClose}>Cancel</button>
        <button className="btn primary" autoFocus onClick={() => setError(props.onApply(value, scope) || '')}>OK</button>
      </>}
    >
      <div className="form page-dlg narrow">
        <ApplyTo scope={scope} onScope={setScope} page={props.page} pages={props.pages} />
        <OrientationPick value={value} onChange={o => (setPicked(o), setError(''))} />
        {error && <p className="page-note print-error" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

const SWATCHES = ['#ffffff', '#f8f9fa', '#fef7e0', '#fce8e6', '#e6f4ea', '#e8f0fe', '#f3e8fd', '#fff8e1', '#e0f7fa', '#202124']

function ColorPick(props: { value: string; onChange(c: string): void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const down = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', down, true)
    return () => window.removeEventListener('pointerdown', down, true)
  }, [open])
  return (
    <div className="page-color" ref={ref}>
      <button type="button" className="page-color-btn" aria-label={`Page color ${props.value}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="page-swatch" style={{ background: props.value }} />
        <span className="page-caret">▾</span>
      </button>
      {open && (
        <div className="page-color-pop">
          <div className="page-swatches">
            {SWATCHES.map(c => (
              <button type="button" key={c} className={`page-swatch${c === props.value ? ' on' : ''}`} style={{ background: c }} title={c} aria-label={c} onClick={() => (props.onChange(c), setOpen(false))} />
            ))}
          </div>
          <label className="row page-color-custom">Custom
            <input type="color" value={props.value} onChange={e => props.onChange(e.target.value)} />
          </label>
        </div>
      )}
    </div>
  )
}

const SIDES = ['top', 'bottom', 'left', 'right'] as const
type Fields = { size: string; orientation: Orientation; top: string; bottom: string; left: string; right: string; width: string; height: string; unit: SizeUnit }
/** Units a custom page can be typed in. */
const PAGE_UNITS: [SizeUnit, string][] = [['in', 'in'], ['mm', 'mm'], ['cm', 'cm'], ['pt', 'pt']]
const num3 = (v: number) => String(Math.round(v * 1000) / 1000)
const fieldsOf = (s: PageSetup): Fields => {
  // the custom fields start at the page's own size (portrait), so picking Custom begins from what is there
  const { w, h } = pageInches({ ...s, orientation: 'portrait' })
  return {
    size: s.size, orientation: s.orientation, top: String(s.margins.top), bottom: String(s.margins.bottom), left: String(s.margins.left), right: String(s.margins.right),
    width: num3(w), height: num3(h), unit: 'in'
  }
}

/**
 * File > Page setup: orientation, paper size, page color and margins, for the whole document or the page the cursor is
 * on; or pages off altogether (Pageless). The page color is the whole document's.
 */
export function PageSetupDialog(props: PageDialogProps & {
  pageless: boolean
  onApply(setup: PageSetup, color: string | null, scope: PageScope): string | void
  onPageless(): void
}) {
  const [tab, setTab] = useState<'pages' | 'pageless'>(props.pageless ? 'pageless' : 'pages')
  const [scope, setScopeState] = useState<PageScope>('document')
  const [f, setF] = useState<Fields>(() => fieldsOf(props.doc))
  const [touched, setTouched] = useState(false)
  const [color, setColor] = useState(props.color ?? DEFAULT_COLOR)
  const [error, setError] = useState('')
  const [savedDefault, setSavedDefault] = useState(false)
  const set = (patch: Partial<Fields>) => (setF({ ...f, ...patch }), setTouched(true), setError(''), setSavedDefault(false))
  const setScope = (s: PageScope) => {
    setScopeState(s)
    // until something is changed, the dialog shows what the pages it would change have now
    if (!touched) setF(fieldsOf(s === 'page' ? props.here : props.doc))
  }

  /** The setup as filled in; throws with what is wrong with it. */
  const read = (): PageSetup => {
    const margins = Object.fromEntries(SIDES.map(s => {
      const v = Number(f[s])
      if (f[s].trim() === '' || !Number.isFinite(v) || v < 0) throw new Error(`The ${s} margin must be a number of inches, 0 or more`)
      return [s, v]
    })) as unknown as PageSetup['margins']
    if (f.size !== 'custom') return mergeSetup(DEFAULT_PAGE, { size: f.size, orientation: f.orientation, margins })
    const [w, h] = [Number(f.width), Number(f.height)]
    if (!(w > 0 && h > 0)) throw new Error('A custom page needs a width and a height more than 0')
    const inches = (v: number) => convert(v, f.unit, 'in')
    // typed as width x height: the orientation buttons still say which way round it goes
    return mergeSetup(DEFAULT_PAGE, { size: `${inches(w)}x${inches(h)}in`, orientation: f.orientation, margins })
  }
  const attempt = (then: (s: PageSetup) => void) => {
    try {
      then(read())
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const ok = () => (tab === 'pageless' ? props.onPageless() : attempt(s => setError(props.onApply(s, color === DEFAULT_COLOR ? null : color, scope) || '')))
  const saveDefault = () => attempt(s => {
    try {
      localStorage.setItem(DEFAULT_KEY, JSON.stringify({ setup: s, color: color === DEFAULT_COLOR ? null : color }))
      setSavedDefault(true)
    } catch { /* storage off */ }
  })

  return (
    <Modal
      title="Page setup"
      onClose={props.onClose}
      footer={<>
        {tab === 'pages' && <button className="btn page-default" onClick={saveDefault} title="New documents start with this page setup">Set as default</button>}
        <button className="btn" onClick={props.onClose}>Cancel</button>
        <button className="btn primary" autoFocus onClick={ok}>OK</button>
      </>}
    >
      <div className="page-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'pages'} className={tab === 'pages' ? 'on' : ''} onClick={() => setTab('pages')}>Pages</button>
        <button role="tab" aria-selected={tab === 'pageless'} className={tab === 'pageless' ? 'on' : ''} onClick={() => setTab('pageless')}>Pageless</button>
      </div>
      {tab === 'pageless' ? (
        <div className="form page-dlg">
          <p className="page-note">Show the document as one continuous page, with no page breaks: wide tables and pictures have room, and the text is the same.</p>
          <p className="page-note muted small">The page setup is kept, and is used again when pages are on, when printing and in exports.</p>
        </div>
      ) : (
        <div className="form page-dlg" onKeyDown={e => e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT' && ok()}>
          <ApplyTo scope={scope} onScope={setScope} page={props.page} pages={props.pages} />
          <OrientationPick inline value={f.orientation} onChange={orientation => set({ orientation })} />
          <div className="page-row">
            <label className="grow">Paper size
              <select value={f.size} onChange={e => set({ size: e.target.value })}>
                {PAPER.map(p => <option key={p.id} value={p.id}>{paperLabel(p)}</option>)}
                <option value="custom">Custom size…</option>
              </select>
            </label>
            <label>Page color
              <ColorPick value={color} onChange={c => (setColor(c), setSavedDefault(false))} />
            </label>
          </div>
          {f.size === 'custom' && (
            <div className="page-row page-custom">
              <label>Width
                <input type="number" min={0} step={0.125} value={f.width} onChange={e => set({ width: e.target.value })} />
              </label>
              <label>Height
                <input type="number" min={0} step={0.125} value={f.height} onChange={e => set({ height: e.target.value })} />
              </label>
              <label>Unit
                <select value={f.unit} onChange={e => {
                  // the numbers follow the unit, so the page stays the same size
                  const unit = e.target.value as SizeUnit
                  const to = (v: string) => (Number.isFinite(Number(v)) && v.trim() ? num3(convert(Number(v), f.unit, unit)) : v)
                  set({ unit, width: to(f.width), height: to(f.height) })
                }}>
                  {PAGE_UNITS.map(([u, label]) => <option key={u} value={u}>{label}</option>)}
                </select>
              </label>
            </div>
          )}
          {scope === 'page' && color !== (props.color ?? DEFAULT_COLOR) && <p className="page-note muted small">The page color is the whole document's.</p>}
          <fieldset className="page-margins">
            <legend>Margins (inches)</legend>
            {SIDES.map(s => (
              <label key={s}>{s[0].toUpperCase() + s.slice(1)}
                <input type="number" min={0} step={0.25} value={f[s]} onChange={e => set({ [s]: e.target.value })} />
              </label>
            ))}
          </fieldset>
          {error && <p className="page-note print-error" role="alert">{error}</p>}
          {savedDefault && <p className="page-note muted small" role="status">Saved. New documents will start with this page setup.</p>}
        </div>
      )}
    </Modal>
  )
}
