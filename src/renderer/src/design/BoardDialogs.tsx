import { useEffect, useState } from 'react'
import type { BoardTemplate } from '../../../core/design/boardTemplates'
import type { Artboard } from '../../../shared/design/types'
import { api } from '../lib'
import { Modal } from '../shell/Dialogs'

const messageOf = (e: unknown): string => (e as Error)?.message || String(e)

function useTemplates() {
  const [templates, setTemplates] = useState<BoardTemplate[] | null>(null)
  const [error, setError] = useState('')
  const load = () => api.boardTemplates().then(setTemplates, e => (setTemplates([]), setError(messageOf(e))))
  useEffect(() => void load(), [])
  return { templates, load, error, setError }
}

/** Insert > New artboard: a blank one the size of the current one, or a copy of a template. `onAdd` is false when it was refused. */
export function NewArtboardDialog(props: { board: Artboard; onAdd(name: string, template: string | null): Promise<boolean>; onClose(): void }) {
  const { templates, load, error, setError } = useTemplates()
  const [picked, setPicked] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [sure, setSure] = useState(false)
  const chosen = templates?.find(t => t.id === picked)
  const pick = (id: string | null) => (setPicked(id), setSure(false))
  const add = async () => {
    if (busy) return
    setBusy(true)
    const ok = await props.onAdd(name.trim(), picked).catch(e => (setError(messageOf(e)), false))
    if (ok) props.onClose()
    else setBusy(false)
  }
  const remove = async () => {
    if (!chosen) return
    if (!sure) return setSure(true)
    await api.removeBoardTemplate(chosen.id).catch(e => setError(messageOf(e)))
    pick(null)
    await load()
  }
  const card = (id: string | null, label: string, size: string, picture?: string) => (
    <button key={id ?? 'blank'} type="button" className={`de-template${picked === id ? ' on' : ''}`} aria-pressed={picked === id} onClick={() => pick(id)} onDoubleClick={() => void add()}>
      <span className="de-template-art">{picture && <img src={picture} alt="" draggable={false} />}</span>
      <span className="de-template-name" title={label}>{label}</span>
      <span className="muted">{size}</span>
    </button>
  )
  return (
    <Modal
      title="New artboard"
      onClose={props.onClose}
      footer={<>
        {chosen && <button className={`btn${sure ? ' danger' : ''}`} onClick={() => void remove()}>{sure ? `Delete "${chosen.name}" for good` : 'Delete template'}</button>}
        <button className="btn" onClick={props.onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => void add()}>Add</button>
      </>}
    >
      <div className="form">
        <label>Name
          <input autoFocus value={name} maxLength={200} placeholder={chosen?.name ?? 'Named for you if left empty'} onChange={e => setName(e.target.value)} onKeyDown={e => e.key === 'Enter' && void add()} />
        </label>
        <div className="de-templates">
          {card(null, 'Blank', `${props.board.width} x ${props.board.height}`)}
          {templates?.map(t => card(t.id, t.name, `${t.width} x ${t.height}`, t.thumbnail))}
        </div>
        {templates && !templates.length && <p className="de-layout-hint">To make a template, choose Insert &gt; Save artboard as a template.</p>}
        {error && <p className="de-layout-hint" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

/** Insert > Save artboard as a template: all of it, or only the selected layers on its background. */
export function SaveTemplateDialog(props: { board: Artboard; selected: number; onSave(name: string, onlySelected: boolean): Promise<void>; onClose(): void }) {
  const { templates, error, setError } = useTemplates()
  const [name, setName] = useState(props.board.name)
  const [only, setOnly] = useState(props.selected > 0)
  const [busy, setBusy] = useState(false)
  const replaces = !!templates?.some(t => t.name.trim().toLowerCase() === name.trim().toLowerCase())
  const save = async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    try {
      await props.onSave(name.trim(), only)
      props.onClose()
    } catch (e) {
      setError(messageOf(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Save artboard as a template"
      onClose={props.onClose}
      footer={<>
        <button className="btn" onClick={props.onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !name.trim()} onClick={() => void save()}>{replaces ? 'Replace template' : 'Save template'}</button>
      </>}
    >
      <div className="form">
        <label>Template name
          <input autoFocus value={name} maxLength={200} onChange={e => setName(e.target.value)} onFocus={e => e.target.select()} onKeyDown={e => e.key === 'Enter' && void save()} />
        </label>
        {props.selected > 0 && (
          <label className="row">
            <input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> Only the {props.selected === 1 ? 'selected layer' : `${props.selected} selected layers`}
          </label>
        )}
        <p className="de-layout-hint">
          Keeps the size, background, guides and {only ? 'selected layers' : 'layers'}. {props.selected ? '' : 'To keep only some layers, select them first. '}
          {replaces ? 'A template of this name is already saved, and this replaces it.' : 'New artboards made from it are copies, so changing them never changes the template.'}
        </p>
        {error && <p className="de-layout-hint" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
