import { useState } from 'react'
import type { Artboard } from '../../../shared/design/types'
import { type BoardRows, ONE_ROW, parseRows, rowStarts } from '../../../shared/design/boardRows'
import { Modal } from '../shell/Dialogs'
import { GAP, placeBoards } from './boardGrid'
import { type LayoutTemplate, layoutTemplates, saveTemplates, withTemplate } from './layoutTemplates'

/** The design's own artboards as boxes, in the rows given, with references beside them fainter. */
function Preview({ boards, rows }: { boards: Artboard[]; rows: BoardRows }) {
  const zoom = 180 / Math.max(1, ...boards.map(b => Math.max(b.width, b.height)))
  const all = placeBoards(boards, rowStarts(rows, boards.length), zoom)
  return (
    <svg className="de-layout-preview" viewBox={`0 0 ${Math.max(1, all.width)} ${Math.max(1, all.height)}`} role="img" aria-label="How the artboards will be arranged">
      {boards.map((b, i) => <rect key={b.id} x={all.at[i].x} y={all.at[i].y} width={b.width * zoom} height={b.height * zoom} rx={6} />)}
      {boards.map((b, i) => b.reference?.placement === 'beside' && (
        <rect key={`reference-${b.id}`} className="reference" x={all.at[i].x + b.width * zoom + GAP} y={all.at[i].y} width={b.width * zoom} height={b.height * zoom} rx={6} />
      ))}
    </svg>
  )
}

/** View > Artboard layout > Define a layout: how many artboards go in each row, used here and saved by name for any design. */
export function LayoutDialog(props: { boards: Artboard[]; rows: BoardRows | undefined; onUse(rows: BoardRows): void; onSaved(): void; onClose(): void }) {
  const [text, setText] = useState(props.rows && props.rows[0] !== ONE_ROW[0] ? props.rows.join(', ') : '4')
  const [name, setName] = useState('')
  const [saved, setSaved] = useState(layoutTemplates)
  const [error, setError] = useState('')
  const rows = parseRows(text)
  const store = (list: LayoutTemplate[]) => {
    if (!saveTemplates(list)) return setError("The template couldn't be saved on this PC.")
    setSaved(list)
    setError('')
    props.onSaved()
  }
  const save = () => {
    if (!rows || !name.trim()) return
    store(withTemplate(saved, { name: name.trim(), rows }))
    setName('')
  }
  return (
    <Modal
      title="Artboard layout"
      onClose={props.onClose}
      footer={<>
        <button className="btn" onClick={props.onClose}>Close</button>
        <button className="btn primary" disabled={!rows} onClick={() => rows && props.onUse(rows)}>Use this layout</button>
      </>}
    >
      <div className="form">
        <label>Artboards in each row
          <input autoFocus value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && rows && props.onUse(rows)} />
        </label>
        <p className="de-layout-hint">{rows ? '4 puts four in every row. 1, 5 puts one in the first row and five in each row after it.' : 'Type whole numbers separated by commas, like 4 or 1, 5.'}</p>
        {rows && <Preview boards={props.boards} rows={rows} />}
        <label>Save as a template
          <span className="de-layout-save">
            <input placeholder="Template name" maxLength={60} value={name} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} />
            <button className="btn" disabled={!rows || !name.trim()} onClick={save}>{saved.some(t => t.name === name.trim()) ? 'Replace' : 'Save'}</button>
          </span>
        </label>
        {error && <p className="de-layout-hint" role="alert">{error}</p>}
        {saved.map(t => (
          <div key={t.name} className="de-layout-template">
            <span title={t.name}>{t.name}</span><span className="muted">{t.rows.join(', ')}</span>
            <button className="btn sm" onClick={() => setText(t.rows.join(', '))}>Show</button>
            <button className="btn sm" aria-label={`Delete ${t.name}`} onClick={() => store(saved.filter(x => x !== t))}>Delete</button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
