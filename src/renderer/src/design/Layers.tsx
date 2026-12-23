import { useEffect, useRef, useState } from 'react'
import { fin } from '../../../shared/design/geometry'
import { walk } from '../../../shared/design/model'
import type { Artboard, Design, Layer } from '../../../shared/design/types'
import { BLENDS, contains, locate } from '../../../shared/ops/designLayers'
import type { Sel } from './Canvas'
import { groupTargets, layerDragSource, layerRows, moveRowOps, opacityEdit, rowDropZone, rowFlags, sharedValue, type LayerDropTarget, type LayerRow } from './layerRows'

/** 24px glyphs: filled ones (eye, lock, caret) and outlined ones for each layer type. */
const FILLED: Record<string, string> = {
  eye: 'M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z',
  eyeOff:
    'M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46A11.8 11.8 0 0 0 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78 3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01z',
  lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z',
  unlock: 'M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm6-9h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6h1.9c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm0 12H6V10h12v10z',
  caret: 'M10 17l5-5-5-5z'
}
const OUTLINED: Record<string, string> = {
  rect: 'M5 6h14v12H5z',
  ellipse: 'M5 12a7 6 0 1 0 14 0a7 6 0 1 0-14 0',
  line: 'M5 19L19 5',
  path: 'M4 18C6 7 18 17 20 6',
  text: 'M6 6h12M12 6v13M9 19h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5',
  paint: 'M14 4l6 6-8 8-6-6zM6 12l-2 8 8-2',
  brush: 'M20 4c-3 1-8 6-10 9l2 2c3-2 8-7 9-10zM9 14c-2 0-4 1-4 4 0 1-1 2-2 2 2 1 6 1 7-2 .5-1 .4-2 0-3z',
  group: 'M3 6h7l2 2h9v11H3z',
  instance: 'M12 3l8 9-8 9-8-9z',
  connector: 'M4 17h8V7h8M17 4l3 3-3 3',
  svg: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
  newLayer: 'M4 5h8l2 3h6v12H4zM8 14h8m-4-4v8',
  groupLayers: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M7 7h10v10H7z',
  ungroup: 'M3 3h8v8H3zM13 13h8v8h-8z',
  duplicate: 'M8 8h12v12H8zM4 16V4h12',
  delete: 'M4 6h16m-11 0V3h6v3m3 0-1 15H7L6 6m4 4v7m4-7v7',
  up: 'M5 13l7-7 7 7m-7-7v13',
  down: 'M5 11l7 7 7-7m-7-6v13',
  clip: 'M3 5h13v13H3zM12 13a5 5 0 1 0 10 0 5 5 0 1 0-10 0'
}
export function Glyph({ name, size = 16 }: { name: string; size?: number }) {
  const filled = FILLED[name]
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {filled ? <path d={filled} fill="currentColor" /> : <path d={OUTLINED[name] ?? OUTLINED.rect} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" />}
    </svg>
  )
}

interface Props {
  design: Design
  board: Artboard
  sel: Sel
  renaming: string | null
  onRename(id: string | null): void
  onSelect(sel: Sel): void
  onContextMenu(e: React.MouseEvent, target: Sel): void
  onBoard(id: string): void
  onReferencePick(): void
  onReferenceChange(patch: { placement?: 'beside' | 'beneath'; opacity?: number; remove?: true }): void
  onSet(ids: string[], props: Record<string, unknown>): void
  onSetMany(ids: string[], props: Record<string, unknown>): void
  onMove(id: string, target: LayerDropTarget | null, open: Set<string>): void
  onNewLayer(): void
  onGroup(): void
  onUngroup(): void
  onMask(): void
  onDuplicate(): void
  onDelete(): void
  onMoveRows(to: 'forward' | 'backward'): void
  /** a paint layer's pass shown, hidden or deleted: the picture is painted again from the strokes that show */
  onPaintPass(layerId: string, pass: string, change: { visible: boolean } | { delete: true }): void
}

function OpacityField({ value, onCommit }: { value: number | 'mixed' | null; onCommit(value: number): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const percent = typeof value === 'number' ? String(Number((value * 100).toPrecision(15))) : ''
  return (
    <label>
      <span>Opacity</span>
      <input
        type="number"
        min={0}
        max={100}
        step="any"
        disabled={value === null}
        value={draft ?? percent}
        placeholder={value === 'mixed' ? 'Mixed' : undefined}
        onChange={e => setDraft(e.target.value)}
        onBlur={() => {
          setDraft(null)
          const next = opacityEdit(draft, value)
          if (next !== null) onCommit(next)
        }}
        onKeyDown={e => {
          if (e.key === 'Escape') setDraft(null)
          else if (e.key === 'Enter') {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
      />
      <i>%</i>
    </label>
  )
}

/**
 * The layers panel: the current artboard's layers as a tree, front to back like the canvas stacks them. Click selects
 * (Shift or Ctrl adds), a double-click renames, the eye hides and the lock locks, and dragging a row moves the layer in
 * front of or behind another, or into a group.
 */
export function Layers(p: Props) {
  const [open, setOpen] = useState<Set<string>>(() => new Set())
  const { renaming, onRename } = p
  const [drop, setDrop] = useState<LayerDropTarget | null>(null)
  const dragging = useRef<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const ids = p.sel.board === p.board.id ? p.sel.ids : []
  const selected: Layer[] = []
  if (ids.length) {
    const selectedIds = new Set(ids)
    walk(p.board.layers, l => { if (selectedIds.has(l.id)) selected.push(l) })
  }
  const opacity = sharedValue(selected, l => fin(l.opacity, 1))
  const blend = sharedValue(selected, l => l.blend ?? 'normal')
  const selectedIds = selected.map(l => l.id)

  // What's selected on the canvas shows here: its groups open and its row scrolled into view.
  useEffect(() => {
    const add = new Set<string>(p.sel.scope ? [p.sel.scope] : [])
    for (const id of [...ids, ...add]) {
      try {
        for (let at = locate(p.board, id); at.parent; at = locate(p.board, at.parent.id)) add.add(at.parent.id)
      } catch {
        // gone already
      }
    }
    setOpen(o => ([...add].every(id => o.has(id)) ? o : new Set([...o, ...add])))
    const f = requestAnimationFrame(() => listRef.current?.querySelector('.de-layer.on')?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(f)
    // only when the selection changes: a group closed by hand stays closed while edits come in
  }, [p.sel])

  const pick = (e: React.MouseEvent, l: Layer, parent: string | null) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) p.onSelect({ board: p.board.id, ids: ids.includes(l.id) ? ids.filter(x => x !== l.id) : [...ids, l.id], scope: parent })
    else p.onSelect({ board: p.board.id, ids: [l.id], scope: parent })
  }
  const toggle = (id: string) => {
    const next = new Set(open)
    if (!next.delete(id)) next.add(id)
    setOpen(next)
  }

  const zoneOf = (e: React.DragEvent, row: LayerRow, next: LayerRow | undefined) => {
    const src = layerDragSource(p.board, dragging.current)
    // A group can't go inside itself.
    if (!src || contains(src.list[src.index], row.layer.id)) return null
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return rowDropZone(row, next, open, (e.clientY - r.top) / r.height)
  }

  const rows = layerRows(p.board, open)
  const hidden = new Set<string>()
  const renderRow = (row: LayerRow, next: LayerRow | undefined) => {
    const { layer: l, depth, parent, role } = row
    const on = ids.includes(l.id)
    const passes = l.type === 'paint' ? (l.passes ?? []) : []
    const group = l.type === 'group' || passes.length > 0
    const expanded = group && open.has(l.id)
    const hiddenHere = !l.visible || (parent !== null && hidden.has(parent))
    if (hiddenHere) hidden.add(l.id)
    const clipLabel = role === 'mask' ? 'Mask' : role === 'masked' ? 'Masked group' : null
    const flags = rowFlags(l)
    const mark = drop?.id === l.id ? ` drop-${drop.zone}` : ''
    return [
      <div key={l.id}
        className={`de-layer${on ? ' on' : ''}${hiddenHere ? ' dim' : ''}${p.sel.scope === l.id ? ' scope' : ''}${mark}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        draggable={renaming !== l.id && role !== 'mask'}
        onClick={e => pick(e, l, parent)}
        onDoubleClick={() => onRename(l.id)}
        onMouseDown={e => {
          if (e.button === 2 && !(e.target as Element).closest('input')) e.preventDefault()
        }}
        onContextMenu={e => {
          if ((e.target as Element).closest('input')) return
          p.onContextMenu(e, on ? p.sel : { board: p.board.id, ids: [l.id], scope: parent })
        }}
        onDragStart={e => {
          dragging.current = l.id
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', l.name)
        }}
        onDragEnd={() => {
          dragging.current = null
          setDrop(null)
        }}
        onDragOver={e => {
          const zone = zoneOf(e, row, next)
          e.stopPropagation()
          if (!zone) {
            if (drop) setDrop(null)
            return
          }
          e.preventDefault()
          if (drop?.id !== l.id || drop.zone !== zone) setDrop({ id: l.id, zone })
        }}
        onDrop={e => {
          const zone = zoneOf(e, row, next)
          const from = dragging.current
          e.preventDefault()
          e.stopPropagation()
          setDrop(null)
          if (zone && from) p.onMove(from, { id: l.id, zone }, open)
        }}
      >
        {group ? (
          <button
            className={`de-caret${expanded ? ' open' : ''}`}
            title={expanded ? 'Collapse' : 'Expand'}
            onClick={e => (e.stopPropagation(), toggle(l.id))}
          >
            <Glyph name="caret" />
          </button>
        ) : (
          <span className="de-caret" />
        )}
        <span className="de-type">
          <Glyph name={l.type} />
        </span>
        {clipLabel && (
          <span className="de-layer-clip" title={clipLabel} role="img" aria-label={clipLabel}>
            <Glyph name="clip" />
          </span>
        )}
        {renaming === l.id ? (
          <input
            className="de-rename"
            autoFocus
            defaultValue={l.name}
            onClick={e => e.stopPropagation()}
            onFocus={e => e.target.select()}
            onKeyDown={e => {
              if (e.key === 'Enter') e.currentTarget.blur()
              else if (e.key === 'Escape') {
                e.currentTarget.value = l.name
                e.currentTarget.blur()
              }
            }}
            onBlur={e => {
              const name = e.target.value.trim()
              onRename(null)
              if (name && name !== l.name) p.onSet([l.id], { name })
            }}
          />
        ) : (
          <span className="de-layer-name" title={l.name}>
            {l.name || l.type}
          </span>
        )}
        <button
          className={`de-toggle ${flags.eye}`}
          title={l.visible ? 'Hide' : 'Show'}
          onClick={e => (e.stopPropagation(), p.onSet([l.id], { visible: !l.visible }))}
        >
          <Glyph name={l.visible ? 'eye' : 'eyeOff'} />
        </button>
        <button
          className={`de-toggle ${flags.lock}`}
          title={l.locked ? 'Unlock' : 'Lock'}
          onClick={e => (e.stopPropagation(), p.onSet([l.id], { locked: !l.locked }))}
        >
          <Glyph name={l.locked ? 'lock' : 'unlock'} />
        </button>
      </div>,
      // a paint layer's passes, top pass first like the layers above them: what the picture was painted from
      ...(expanded && l.type === 'paint'
        ? [...passes].reverse().map(pass => (
          <div key={`${l.id}/${pass.id}`} className={`de-layer de-pass${hiddenHere || pass.visible === false ? ' dim' : ''}`}
            style={{ paddingLeft: 6 + (depth + 1) * 14 }} title={`${pass.strokes.length} strokes`}>
            <span className="de-caret" />
            <span className="de-type"><Glyph name="brush" /></span>
            <span className="de-layer-name">{pass.name}</span>
            <span className="de-pass-count">{pass.strokes.length.toLocaleString()}</span>
            <button className={`de-toggle${pass.visible === false ? ' on' : ''}`} title={pass.visible === false ? 'Show (paints the picture again)' : 'Hide (paints the picture again without it)'}
              disabled={l.locked}
              onClick={e => (e.stopPropagation(), p.onPaintPass(l.id, pass.name, { visible: pass.visible === false }))}>
              <Glyph name={pass.visible === false ? 'eyeOff' : 'eye'} />
            </button>
            <button className="de-toggle" title="Delete this pass (paints the picture again without it)" disabled={l.locked}
              onClick={e => (e.stopPropagation(), p.onPaintPass(l.id, pass.name, { delete: true }))}>
              <Glyph name="delete" />
            </button>
          </div>
        ))
        : [])
    ]
  }

  const boards = p.design.artboards
  const canGroup = groupTargets(p.board, ids).length > 0
  const buttons = [
    { icon: 'newLayer', title: 'New layer (Ctrl+Shift+N)', run: p.onNewLayer },
    { icon: 'groupLayers', title: 'Group (Ctrl+G)', run: p.onGroup, disabled: !canGroup },
    { icon: 'ungroup', title: 'Ungroup (Ctrl+Shift+G)', run: p.onUngroup, disabled: !selected.some(l => l.type === 'group') },
    { icon: 'duplicate', title: 'Duplicate in place (Ctrl+J)', run: p.onDuplicate, disabled: !selected.length },
    { icon: 'delete', title: 'Delete', run: p.onDelete, disabled: !selected.length },
    { icon: 'up', title: 'Move up', run: () => p.onMoveRows('forward'), disabled: !moveRowOps(p.board, ids, 'forward').length },
    { icon: 'down', title: 'Move down', run: () => p.onMoveRows('backward'), disabled: !moveRowOps(p.board, ids, 'backward').length },
    { icon: 'clip', title: 'Add mask', run: p.onMask, disabled: !canGroup }
  ]
  return (
    <aside className="de-panel de-layers">
      <header>
        <b>Layers</b>
        {boards.length > 1 && (
          <select className="de-boards" value={p.board.id} title="Artboard" onChange={e => p.onBoard(e.target.value)}>
            {boards.map(a => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
      </header>
      <div className="de-layer-controls">
        <OpacityField
          key={JSON.stringify([p.board.id, ...selectedIds])}
          value={opacity}
          onCommit={value => p.onSetMany(selectedIds, { opacity: value })}
        />
        <label>
          <span>Blend</span>
          <select
            disabled={blend === null}
            value={blend ?? ''}
            onChange={e => p.onSetMany(selectedIds, { blend: e.target.value })}
          >
            {blend === null && <option value="" />}
            {blend === 'mixed' && <option value="mixed" disabled>Mixed</option>}
            {BLENDS.map(mode => (
              <option key={mode} value={mode}>{mode[0].toUpperCase() + mode.slice(1).replace(/-/g, ' ')}</option>
            ))}
          </select>
        </label>
      </div>
      <div
        className={`de-layer-list${drop?.id === '' ? ' drop-end' : ''}`}
        ref={listRef}
        onDragOver={e => {
          // below the last row: to the back of the artboard
          if (!layerDragSource(p.board, dragging.current)) return
          e.preventDefault()
          if (drop?.id !== '') setDrop({ id: '', zone: 'after' })
        }}
        onDragLeave={e => e.target === e.currentTarget && setDrop(null)}
        onDrop={e => {
          e.preventDefault()
          const from = dragging.current
          setDrop(null)
          if (from) p.onMove(from, null, open)
        }}
      >
        {p.board.layers.length ? rows.map((row, index) => renderRow(row, rows[index + 1])) : <p className="de-empty">No layers yet</p>}
      </div>
      <details className="de-reference-controls" key={p.board.id}>
        <summary title="Locked painting reference, visible only in the editor">Reference image</summary>
        {p.board.reference && (
          <div className="de-layer-controls">
            <OpacityField value={p.board.reference.opacity} onCommit={opacity => p.onReferenceChange({ opacity })} />
            <label>
              <span>Placement</span>
              <select value={p.board.reference.placement} onChange={e => p.onReferenceChange({ placement: e.target.value === 'beneath' ? 'beneath' : 'beside' })}>
                <option value="beside">Beside artboard</option>
                <option value="beneath">Beneath painting</option>
              </select>
            </label>
          </div>
        )}
        <div className="de-reference-actions">
          <button type="button" className="btn sm" onClick={p.onReferencePick}>{p.board.reference ? 'Replace image…' : 'Add image…'}</button>
          {p.board.reference && <button type="button" className="btn sm" onClick={() => p.onReferenceChange({ remove: true })}>Remove</button>}
        </div>
      </details>
      <div className="de-layer-toolbar" role="group" aria-label="Layer actions">
        {buttons.map(({ icon, title, run, disabled }) => (
          <button key={icon} type="button" className="tb" title={title} aria-label={title} disabled={disabled} onClick={run}>
            <Glyph name={icon} />
          </button>
        ))}
      </div>
    </aside>
  )
}
