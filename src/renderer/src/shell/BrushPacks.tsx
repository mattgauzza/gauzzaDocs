import { useEffect, useState } from 'react'
import { BRUSHES_CHANGED, type BrushPack, type BrushPackInstall, type BrushPackLabel, api } from '../lib'
import { Icon } from './icons'

/** What an install changed, in a sentence, for the brushes that had to take a new id. */
const renamedNote = (r: BrushPackInstall) =>
  r.renamed.length ? `${r.renamed.length === 1 ? 'One brush' : `${r.renamed.length} brushes`} got a new id because yours already used it.` : ''

/** The marketplace window's Brush packs view: packs on offer and installed, and installing one from a folder. */
export function BrushPacks() {
  const [packs, setPacks] = useState<BrushPack[] | null>(null)
  const [offline, setOffline] = useState(false)
  const [installed, setInstalled] = useState<BrushPackLabel[]>([])
  // The preview of each marketplace pack, downloaded and checked by the app; a pack without one shows without a picture.
  const [previews, setPreviews] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')

  const refresh = async () => {
    try {
      const [lib, have] = await Promise.all([api.brushPacksLibrary(), api.brushPacksInstalled()])
      setPacks(lib.packs)
      setOffline(lib.offline)
      setInstalled(have)
      for (const p of lib.packs) {
        void api.brushPacksPreview(p.id).then(url => url && setPreviews(prev => (prev[p.id] === url ? prev : { ...prev, [p.id]: url })), () => {})
      }
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  useEffect(() => { void refresh() }, [])

  /** Runs one change, shows what it did, then reads the lists again and tells open design editors to read the library. */
  const act = async (id: string, fn: () => Promise<BrushPackInstall | null | unknown>) => {
    setBusy(id)
    setErr('')
    setNote('')
    try {
      const result = await fn()
      const installedNow = result && typeof result === 'object' && 'renamed' in result ? (result as BrushPackInstall & { pack?: string }) : null
      if (installedNow) setNote(renamedNote(installedNow) || (installedNow.pack ? `Installed ${installedNow.pack}.` : ''))
      if (result !== null) {
        await refresh()
        window.dispatchEvent(new Event(BRUSHES_CHANGED))
      }
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const listed = new Set((packs ?? []).map(p => p.id))
  // Packs installed from a folder are not in the marketplace; they show here so they can be removed.
  const local = installed.filter(p => p.source === 'local' || !listed.has(p.id))

  return (
    <>
      <div className="mk-top">
        <p className="muted small grow" style={{ margin: 0 }}>Brush packs add brushes to the brush library of every design.</p>
        <button className="btn sm" disabled={!!busy} onClick={() => void act('*', () => api.brushPacksInstallFolder())}>Install from folder...</button>
      </div>
      {err && <p className="error small">{err}</p>}
      {note && <p className="muted small">{note}</p>}
      {offline && <p className="muted small">The online marketplace could not be reached; showing the copy bundled with the app.</p>}
      {!packs && !err && <p className="muted">Loading the marketplace…</p>}
      <div className="mk-grid">
        {(packs ?? []).map(p => (
          <div key={p.id} className={`mk-card${p.installed ? ' installed' : ''}`}>
            <div className="mk-head">
              <div className="mk-icon">{p.icon || <Icon name="puzzle" />}</div>
              <div className="grow">
                <b>{p.name}</b>
                <div className="muted small">{p.version}{p.author ? ` · ${p.author}` : ''}</div>
              </div>
            </div>
            {previews[p.id] && <img className="mk-preview" src={previews[p.id]} alt={`Sample strokes from ${p.name}`} />}
            <p className="mk-desc">{p.description}</p>
            <div className="mk-tags">{(p.tags || []).slice(0, 4).map(t => <span key={t}>{t}</span>)}</div>
            <div className="mk-actions">
              {!p.compatible ? (
                <span className="muted small">Needs a newer gauzzaDocs</span>
              ) : !p.installed ? (
                <button className="btn primary sm" disabled={!!busy} onClick={() => void act(p.id, () => api.brushPacksInstall(p.id))}>{busy === p.id ? 'Installing…' : 'Install'}</button>
              ) : p.update ? (
                <button className="btn primary sm" disabled={!!busy} onClick={() => void act(p.id, () => api.brushPacksInstall(p.id))}>{busy === p.id ? 'Updating…' : `Update to ${p.version}`}</button>
              ) : (
                <span className="muted small"><Icon name="check" size={14} /> Installed {p.installed}</span>
              )}
              {p.installed && <button className="btn sm" disabled={!!busy} onClick={() => void act(p.id, () => api.brushPacksRemove(p.id))}>Remove</button>}
            </div>
          </div>
        ))}
        {local.map(p => (
          <div key={`local:${p.id}`} className="mk-card installed">
            <div className="mk-head">
              <div className="mk-icon"><Icon name="puzzle" /></div>
              <div className="grow">
                <b>{p.name}</b>
                <div className="muted small">{p.version} · Installed from a folder</div>
              </div>
            </div>
            <div className="mk-actions">
              <button className="btn sm" disabled={!!busy} onClick={() => void act(p.id, () => api.brushPacksRemove(p.id))}>Remove</button>
            </div>
          </div>
        ))}
        {packs && !packs.length && !local.length && <p className="muted">No brush packs yet.</p>}
      </div>
      <p className="muted small mk-foot">From the marketplace. Every file is checked against the SHA-256 in the marketplace file. A pack from a folder is not checked that way, so install ones you trust.</p>
    </>
  )
}
