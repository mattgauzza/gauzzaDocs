import { useState } from 'react'
import type { BrushDef } from '../../../shared/design/types'
import { BRISTLE_DEFAULTS, BRISTLE_RANGES, editedBrush, takesBristle, takesLoad } from './brushEdit'

/**
 * A slider that shows a drag as it goes but sets the value once, on release (a pointer let go, a key let go, or focus
 * leaving), so a drag is one undo step.
 */
function Slider(p: { label: string; value: number; min: number; max: number; step: number; onCommit(v: number): void }) {
  const [drag, setDrag] = useState<number | null>(null)
  const shown = drag ?? p.value
  const commit = () => {
    if (drag !== null && drag !== p.value) p.onCommit(drag)
    setDrag(null)
  }
  return (
    <label className="de-num de-slider" title={p.label}>
      <span>{p.label}</span>
      <input
        type="range"
        aria-label={p.label}
        min={p.min}
        max={p.max}
        step={p.step}
        value={shown}
        onChange={e => setDrag(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <i>{Math.round(shown * 100) / 100}</i>
    </label>
  )
}

const BRISTLE_ROWS: ['density' | 'length' | 'coverage' | 'edge', string, number][] = [
  ['density', 'Density', 0.05], ['length', 'Length', 0.01], ['coverage', 'Coverage', 0.01], ['edge', 'Edge', 0.01]
]

/**
 * Sliders for a brush's own settings: a bristle-curve brush's Density, Length, Coverage and Edge, and the Ridges and
 * Grooves of a brush that can be loaded. A change gives the edited copy of the brush to `onChange`.
 */
export function BrushSettings(p: { def: BrushDef; onChange(def: BrushDef): void }) {
  const bristle = takesBristle(p.def)
  const load = takesLoad(p.def)
  if (!bristle && !load) return null
  const settings = { ...BRISTLE_DEFAULTS, ...p.def.bristle }
  return (
    <div className="de-grid de-brush-settings">
      {bristle && BRISTLE_ROWS.map(([key, label, step]) => (
        <Slider key={key} label={label} min={BRISTLE_RANGES[key][0]} max={BRISTLE_RANGES[key][1]} step={step} value={settings[key]}
          onCommit={v => p.onChange(editedBrush(p.def, { bristle: { [key]: v } }))} />
      ))}
      {load && (['ridges', 'grooves'] as const).map(key => (
        <Slider key={key} label={key === 'ridges' ? 'Ridges' : 'Grooves'} min={0} max={1} step={0.01} value={p.def.load?.[key] ?? 0}
          onCommit={v => p.onChange(editedBrush(p.def, { load: { ridges: p.def.load?.ridges ?? 0, grooves: p.def.load?.grooves ?? 0, [key]: v } }))} />
      ))}
    </div>
  )
}
