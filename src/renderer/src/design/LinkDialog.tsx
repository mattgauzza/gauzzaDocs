import { useEffect, useRef, useState } from 'react'
import { baseName, extOf, stem } from '../../../shared/kinds'
import type { Component } from '../../../shared/design/types'
import type { RecentFile } from '../../../shared/types'
import { type DesignArtboard, api, dirOf } from '../lib'
import { Modal } from '../shell/Dialogs'
import { errorText } from '../shell/historyView'

export interface LinkPick { path: string; artboard: string; /** a component's id, 'new', or null for none */ feeds?: string | null }

const samePath = (a: string, b: string) => a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase()

/** An artboard's picture, as an export draws it. */
function BoardPicture({ path, board }: { path: string; board: DesignArtboard }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let url = ''
    let gone = false
    api.designImage(path, board.id, 'svg').then(img => {
      if (gone) return
      url = URL.createObjectURL(new Blob([img.data as BlobPart], { type: 'image/svg+xml' }))
      setSrc(url)
    }, () => {})
    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [path, board.id])
  return src ? <img src={src} alt="" draggable={false} /> : null
}

function DesignPicture({ path }: { path: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let gone = false
    api.designThumbnail(path).then(url => !gone && setSrc(url), () => {})
    return () => void (gone = true)
  }, [path])
  return src ? <img src={src} alt="" draggable={false} onError={() => setSrc(null)} /> : null
}

/**
 * Insert > Linked artboard: the design, its artboard, and the component here that should show it. With `current`, picks
 * another artboard for a link there is.
 */
export function LinkDialog(props: {
  designPath: string
  components: Component[]
  current?: { path: string; artboard: string }
  onLink(pick: LinkPick): Promise<boolean>
  onClose(): void
}) {
  const [recent, setRecent] = useState<RecentFile[] | null>(null)
  const [design, setDesign] = useState<{ path: string; artboards: DesignArtboard[] } | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [feeds, setFeeds] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const gone = useRef(false)
  const open = async (path: string) => {
    if (samePath(path, props.designPath)) return setError('Pick another design. To reuse an artboard inside this one, make it a component.')
    setError('')
    setBusy(true)
    try {
      const artboards = await api.designArtboards(path)
      if (gone.current) return
      setDesign({ path, artboards })
      setPicked(props.current && samePath(path, props.current.path) ? props.current.artboard : artboards[0]?.id ?? null)
    } catch (e) {
      if (!gone.current) setError(errorText(e))
    } finally {
      if (!gone.current) setBusy(false)
    }
  }
  useEffect(() => {
    gone.current = false
    api.recent().then(
      list => !gone.current && setRecent(list.filter(r => r.kind === 'design' && !samePath(r.path, props.designPath))),
      () => !gone.current && setRecent([])
    )
    if (props.current) void open(props.current.path)
    return () => void (gone.current = true)
  }, [])
  const link = async (artboard = picked) => {
    if (busy || !design || !artboard) return
    setBusy(true)
    const ok = await props.onLink({ path: design.path, artboard, ...(props.current ? {} : { feeds: feeds || null }) }).catch(e => (setError(errorText(e)), false))
    if (ok) props.onClose()
    else setBusy(false)
  }
  const browsed = (f: File | undefined) => {
    const path = f && window.gd.pathFor(f)
    if (!path) return
    if (extOf(path) !== 'gdesign') return setError('Pick a design (a .gdesign file).')
    void open(path)
  }
  const replaced = props.components.find(c => c.id === feeds)
  return (
    <Modal
      title={props.current ? 'Change linked artboard' : 'Linked artboard'}
      onClose={props.onClose}
      wide
      footer={<>
        {design
          ? <button className="btn" disabled={busy} onClick={() => (setDesign(null), setError(''))}>Other design</button>
          : <button className="btn" disabled={busy} onClick={() => input.current?.click()}>Browse...</button>}
        <button className="btn" onClick={props.onClose}>Cancel</button>
        {design && <button className="btn primary" disabled={busy || !picked} onClick={() => void link()}>{props.current ? 'Use this one' : 'Link'}</button>}
      </>}
    >
      <div className="form">
        {design ? <>
          <p className="de-layout-hint">Pick an artboard in {stem(design.path)}. Changes to it show up here, and changes made here are saved back to it.</p>
          <div className="de-templates">
            {design.artboards.map(a => (
              <button key={a.id} type="button" className={`de-template${picked === a.id ? ' on' : ''}`} aria-pressed={picked === a.id} onClick={() => setPicked(a.id)} onDoubleClick={() => void link(a.id)}>
                <span className="de-template-art"><BoardPicture path={design.path} board={a} /></span>
                <span className="de-template-name" title={a.name}>{a.name}</span>
                <span className="muted">{Math.round(a.width)} x {Math.round(a.height)}</span>
              </button>
            ))}
          </div>
          {!props.current && (
            <label>Show it in
              <select value={feeds} onChange={e => setFeeds(e.target.value)}>
                <option value="">Only its own artboard</option>
                {props.components.map(c => <option key={c.id} value={c.id}>Component: {c.name}</option>)}
                <option value="new">A new component</option>
              </select>
            </label>
          )}
          {replaced && <p className="de-layout-hint">Everything that uses "{replaced.name}" shows the linked artboard from now on, in place of what it holds.</p>}
        </> : <>
          <p className="de-layout-hint">Pick the design that has the artboard.</p>
          <div className="de-templates">
            {(recent ?? []).map(r => (
              <button key={r.path} type="button" className="de-template" disabled={busy} title={r.path} onClick={() => void open(r.path)}>
                <span className="de-template-art"><DesignPicture path={r.path} /></span>
                <span className="de-template-name">{stem(r.path)}</span>
                <span className="muted de-template-name">In {baseName(dirOf(r.path)) || dirOf(r.path)}</span>
              </button>
            ))}
          </div>
          {recent && !recent.length && <p className="de-layout-hint">Designs you open show up here. Use Browse to pick one.</p>}
        </>}
        {error && <p className="de-layout-hint" role="alert">{error}</p>}
        <input ref={input} type="file" accept=".gdesign" hidden onChange={e => (browsed(e.target.files?.[0]), (e.target.value = ''))} />
      </div>
    </Modal>
  )
}
