import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { Artboard, Keyframe, Layer } from '../../../shared/design/types'
import { TRACK_PROPS, type AnimatePatch } from '../../../shared/ops/designAnimate'
import type { TextSessions } from './textSession'
import { barDrag, barSpan, keyMarks, KEY_LABELS, secondsLabel, snapTime, timelineRows, timeScale, type BarPart, type KeyMark } from './timeline'

export interface TimingEdit { board: Artboard; id: string; patch: AnimatePatch }

type DragSubject = { part: BarPart } | { mark: KeyMark; frame: Keyframe }
type DragSession = DragSubject & {
  layer: Layer
  target: HTMLElement
  pointer: number
  x: number
}

type SelectedKey = KeyMark & { id: string }
const matches = (key: SelectedKey | null, id: string, mark: KeyMark) =>
  key?.id === id && key.at === mark.at && key.prop === mark.prop

interface TimelineProps {
  board: Artboard
  active: boolean
  texts: TextSessions
  selected: string[]
  timingEdit: TimingEdit | null
  time: number | null
  playing: boolean
  onPlay: () => void
  onTime: (time: number | null) => void
  onSettings: (patch: Partial<NonNullable<Artboard['animation']>> | { none: true }) => void
  onSelect: (id: string) => void
  onTimingPreview: (edit: TimingEdit | null) => void
  onTimingCommit: (edit: TimingEdit) => void
}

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

export function Timeline({
  board, active, texts, selected, timingEdit, time, playing, onPlay, onTime, onSettings, onSelect, onTimingPreview, onTimingCommit
}: TimelineProps) {
  const { animation } = board
  const ruler = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const rows = useMemo(() => timelineRows(board, open), [board, open])
  const drag = useRef<DragSession | null>(null)
  const [selectedKey, setSelectedKey] = useState<SelectedKey | null>(null)
  const focusNextKey = useRef<SelectedKey | null>(null)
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
  useLayoutEffect(() => {
    if (!active) return
    const cancel = () => cancelDrag()
    const stop = texts.onEnd(cancel)
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drag.current) return
      e.preventDefault()
      e.stopImmediatePropagation()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('keydown', escape, true)
      stop()
      cancel()
    }
  }, [active, board, texts, onTimingPreview])

  const cancelDrag = () => {
    const session = drag.current
    if (!session) return
    drag.current = null
    onTimingPreview(null)
    if (session.target.hasPointerCapture(session.pointer)) session.target.releasePointerCapture(session.pointer)
  }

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
  const editAt = (e: PointerEvent<HTMLElement>, session: DragSession): TimingEdit | null => {
    const ds = snapTime(scale.toS(e.clientX - session.x), fps)
    if (!ds) return null
    const id = session.layer.id
    if ('mark' in session) {
      const { mark, frame } = session
      const at = Math.min(lastFrame, Math.max(0, snapTime(mark.at + ds, fps)))
      const track = session.layer.timing?.tracks?.find(track => track.prop === mark.prop)
      if (at === mark.at || track?.keys.some(key => key.at === at)) return null
      return { board, id, patch: { removeKeys: [mark], keys: [{ ...frame, prop: mark.prop, at }] } }
    }
    const before = barSpan(session.layer.timing, duration)
    const patch = barDrag(session.layer.timing, session.part, ds, duration, fps)
    return Math.abs(patch.start - before.start) < 1e-9 && Math.abs(patch.end - before.end) < 1e-9
      ? null : { board, id, patch }
  }
  const beginDrag = (e: PointerEvent<HTMLElement>, layer: Layer, subject: DragSubject) => {
    if (e.button !== 0 || !e.isPrimary || drag.current || !width) return
    void texts.end()
    const target = e.currentTarget
    drag.current = { ...subject, layer, target, pointer: e.pointerId, x: e.clientX }
    target.setPointerCapture(e.pointerId)
    if ('part' in subject) setSelectedKey(null)
    if (playing) onTime(time)
  }
  const pointerSession = (e: PointerEvent<HTMLElement>) => {
    const session = drag.current
    return session?.pointer === e.pointerId && session.target === e.currentTarget ? session : null
  }
  const chooseKey = (id: string, mark: KeyMark) => {
    setSelectedKey({ id, ...mark })
    onSelect(id)
    onTime(Math.min(duration, mark.at))
  }
  const dragEvents = {
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const session = pointerSession(e)
      if (session) onTimingPreview(editAt(e, session))
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const session = pointerSession(e)
      if (!session) return
      const edit = editAt(e, session)
      cancelDrag()
      if ('mark' in session) {
        const moved = edit?.patch.keys?.[0]
        if (moved) focusNextKey.current = { id: session.layer.id, prop: moved.prop, at: moved.at }
        chooseKey(session.layer.id, moved ?? session.mark)
      }
      if (edit) onTimingCommit(edit)
    },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => { if (pointerSession(e)) cancelDrag() },
    onLostPointerCapture: (e: PointerEvent<HTMLElement>) => { if (pointerSession(e)) cancelDrag() }
  }
  const pick = (id: string) => {
    void texts.end()
    setSelectedKey(null)
    onSelect(id)
  }
  const toggle = (id: string) => {
    const next = new Set(open)
    if (!next.delete(id)) next.add(id)
    setOpen(next)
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
        <button className="tb" onClick={() => onSettings({ none: true })}>Remove animation</button>
      </div>
      <div className="de-timeline-tracks">
        <div className="de-timeline-ruler-row">
          <div
            ref={ruler}
            className={`de-timeline-ruler${rows.length ? ' with-rows' : ''}`}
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
              else if (e.key !== 'Delete') return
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
        </div>
        {rows.map(({ layer, depth }) => {
          const expanded = open.has(layer.id)
          const patch = timingEdit?.board === board && timingEdit.id === layer.id ? timingEdit.patch : null
          const { start, end } = typeof patch?.start === 'number' && typeof patch.end === 'number'
            ? { start: patch.start, end: patch.end } : barSpan(layer.timing, duration)
          const length = end - start
          const enter = layer.timing?.in ? Math.min(length, layer.timing.inLength ?? 0.5) : 0
          const exit = layer.timing?.out ? Math.min(length, layer.timing.outLength ?? 0.5) : 0
          const isSelected = selected.includes(layer.id)
          const marks = keyMarks(layer)
          const lanes = TRACK_PROPS.filter(prop => marks.some(mark => mark.prop === prop))
          const moving = patch?.removeKeys?.[0]
          const destination = patch?.keys?.[0]?.at
          return (
            <div key={layer.id} className={`de-timeline-row${isSelected ? ' on' : ''}`} data-layer={layer.id}>
              <div className="de-timeline-label" style={{ paddingLeft: depth * 14 }}>
                {layer.type === 'group' && (
                  <button type="button" className="de-timeline-toggle" aria-expanded={expanded}
                    aria-label={`${expanded ? 'Collapse' : 'Expand'} ${layer.name}`} onClick={() => toggle(layer.id)}>
                    {expanded ? '▾' : '▸'}
                  </button>
                )}
                <button type="button" className="de-timeline-name" title={layer.name} aria-pressed={isSelected} onClick={() => pick(layer.id)}>
                  {layer.name}
                </button>
              </div>
              <div className="de-timeline-track" style={{ minHeight: 27 + lanes.length * 16 }}>
                <div className="de-timeline-bar" style={{ left: scale.toX(start), width: scale.toX(length) }}
                  title={`${layer.name}, ${secondsLabel(start)} to ${secondsLabel(end)}`}
                  onPointerDown={e => {
                    const edge = (e.target as HTMLElement).dataset.edge
                    beginDrag(e, layer, { part: edge === 'start' || edge === 'end' ? edge : 'move' })
                  }}
                  {...dragEvents}
                >
                  {enter > 0 && <span className="de-timeline-entrance" style={{ width: scale.toX(enter) }} />}
                  {exit > 0 && <span className="de-timeline-exit" style={{ width: scale.toX(exit) }} />}
                  <span className="de-timeline-edge" data-edge="start" />
                  <span className="de-timeline-edge" data-edge="end" />
                </div>
                {marks.map(mark => {
                  const at = moving?.prop === mark.prop && moving.at === mark.at ? destination ?? mark.at : mark.at
                  const title = `${layer.name}, ${KEY_LABELS[mark.prop]} at ${secondsLabel(at)}`
                  const picked = isSelected && matches(selectedKey, layer.id, mark)
                  return (
                    <button key={`${mark.prop}:${mark.at}`} type="button" className="de-timeline-key"
                      style={{ left: scale.toX(Math.min(duration, at)), top: 25 + lanes.indexOf(mark.prop) * 16 }}
                      title={title} aria-label={title} aria-pressed={picked}
                      ref={el => {
                        if (el && matches(focusNextKey.current, layer.id, mark)) {
                          focusNextKey.current = null
                          el.focus({ preventScroll: true })
                        }
                      }}
                      onPointerDown={e => {
                        const frame = layer.timing?.tracks?.find(track => track.prop === mark.prop)?.keys.find(key => key.at === mark.at)
                        if (frame) beginDrag(e, layer, { mark, frame })
                      }}
                      {...dragEvents}
                      onClick={e => {
                        if (e.detail !== 0) return
                        void texts.end()
                        chooseKey(layer.id, mark)
                      }}
                      onBlur={() => {
                        if (picked && !focusNextKey.current) setSelectedKey(null)
                      }}
                      onKeyDown={e => {
                        if (e.key !== 'Delete') return
                        e.preventDefault()
                        e.stopPropagation()
                        if (!picked || drag.current) return
                        setSelectedKey(null)
                        ruler.current?.focus({ preventScroll: true })
                        onTimingCommit({ board, id: layer.id, patch: { removeKeys: [mark] } })
                      }}
                    ><span className="de-keyframe-icon" aria-hidden="true" /></button>
                  )
                })}
                {time !== null && <span aria-hidden="true" className="de-timeline-playhead" style={{ left: scale.toX(time) }} />}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
