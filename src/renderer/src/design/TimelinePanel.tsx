import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import type { Artboard } from '../../../shared/design/types'
import { snapTime, timeScale } from './timeline'

interface TimelineProps {
  animation: Artboard['animation']
  time: number | null
  playing: boolean
  onPlay: () => void
  onTime: (time: number | null) => void
  onSettings: (patch: Partial<NonNullable<Artboard['animation']>>) => void
}

const secondsLabel = (seconds: number) => `${Number(seconds.toFixed(2))}s`

function NumberSetting({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label>
      {label}
      <input
        key={value}
        type="number"
        defaultValue={value}
        step="any"
        onBlur={e => {
          const next = e.currentTarget.valueAsNumber
          e.currentTarget.value = String(value)
          if (Number.isFinite(next) && next !== value) onChange(next)
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') e.currentTarget.value = String(value)
          if (e.key === 'Enter' || e.key === 'Escape') {
            e.stopPropagation()
            e.currentTarget.blur()
          }
        }}
      />
    </label>
  )
}

export function Timeline({ animation, time, playing, onPlay, onTime, onSettings }: TimelineProps) {
  const ruler = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const hasAnimation = !!animation
  useLayoutEffect(() => {
    const el = ruler.current
    if (!hasAnimation || !el) return
    const measure = () => setWidth(el.clientWidth)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [hasAnimation])

  if (!animation) {
    return (
      <section className="de-timeline" aria-label="Timeline">
        <button className="tb" onClick={() => onSettings({ duration: 3 })}>Add animation</button>
      </section>
    )
  }
  const { duration, fps, loop } = animation
  const scale = timeScale(duration, width)
  const labelMinor = scale.ticks.length > 1 && scale.toX(scale.ticks[1].s) >= 50
  const lastFrame = Math.floor(duration * fps + 1e-9) / fps
  const setTime = (s: number) => onTime(Math.min(duration, lastFrame, Math.max(0, s)))
  const scrub = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left
    if (rect.width) setTime(snapTime(scale.toS(x * width / rect.width), fps))
  }
  return (
    <section className="de-timeline" aria-label="Timeline">
      <div className="de-timeline-controls">
        <button className="tb" title="Play or pause (K)" onClick={onPlay}>{playing ? 'Pause' : 'Play'}</button>
        <span className="de-timeline-time">{secondsLabel(time ?? 0)} / {secondsLabel(duration)}</span>
        <button className="tb" disabled={time === null && !playing} onClick={() => onTime(null)}>At rest</button>
        <NumberSetting label="Duration" value={duration} onChange={value => onSettings({ duration: value })} />
        <NumberSetting label="Frame rate" value={fps} onChange={value => onSettings({ fps: value })} />
        <label>Loop <input type="checkbox" checked={loop} onChange={e => onSettings({ loop: e.currentTarget.checked })} /></label>
      </div>
      <div
        ref={ruler}
        className="de-timeline-ruler"
        role="slider"
        tabIndex={0}
        aria-label="Playhead"
        aria-valuemin={0}
        aria-valuemax={duration}
        aria-valuenow={time ?? 0}
        aria-valuetext={time === null ? 'At rest' : secondsLabel(time)}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return
          e.currentTarget.setPointerCapture(e.pointerId)
          scrub(e)
        }}
        onPointerMove={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e)
        }}
        onPointerUp={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e)
        }}
        onKeyDown={e => {
          const frame = (time ?? 0) * fps
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') setTime((Math.ceil(frame - 1e-9) - 1) / fps)
          else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') setTime((Math.floor(frame + 1e-9) + 1) / fps)
          else if (e.key === 'Home') setTime(0)
          else if (e.key === 'End') setTime(lastFrame)
          else return
          e.preventDefault()
          e.stopPropagation()
        }}
      >
        {scale.ticks.map(({ s, major, label }) => (
          <span key={s} aria-hidden="true" className={`de-timeline-tick${major ? ' major' : ''}`} style={{ left: scale.toX(s) }}>
            {(major || labelMinor) && <span className={width - scale.toX(s) < 30 && s > 0 ? 'at-end' : undefined}>{label}</span>}
          </span>
        ))}
        {time !== null && <span aria-hidden="true" className="de-timeline-playhead" style={{ left: scale.toX(time) }} />}
      </div>
    </section>
  )
}
