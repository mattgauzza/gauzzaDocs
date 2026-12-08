import { useEffect, useRef, useState } from 'react'
import { BRUSHES_CHANGED, type BrushPack, type BrushPackInstall, type BrushPackLabel, api } from '../lib'
import { brushPackCards } from './brushPackCards'
import { Icon } from './icons'
import { Musing } from './Musing'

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
  const previewsRef = useRef(previews)
  previewsRef.current = previews
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')

  const refresh = async () => {
    try {
      const [lib, have] = await Promise.all([api.brushPacksLibrary(), api.brushPacksInstalled()])
      setPacks(lib.packs)
      setOffline(lib.offline)
      setInstalled(have)
      // One call for the packs that have no preview yet; the worker reads the marketplace once for all of them.
      const missing = lib.packs.map(p => p.id).filter(id => !(id in previewsRef.current))
      if (missing.length) {
        const found = await api.brushPacksPreviews(missing).catch(() => ({}) as Record<string, string>)
        setPreviews(prev => ({ ...prev, ...found }))
      }
    } catch (e) {
      setErr((e as Error).message)
    }
  }
  useEffect(() => { void refresh() }, [])

  /** Runs one change and shows `note` of its result, then reads the lists again and tells open design editors to read the library. A null result (a cancelled dialog) changes nothing. */
  const act = async <T,>(id: string, fn: () => Promise<T | null>, note: (result: T) => string = () => '') => {
    setBusy(id)
    setErr('')
    setNote('')
    try {
      const result = await fn()
      if (result !== null) {
        setNote(note(result))
        await refresh()
        window.dispatchEvent(new Event(BRUSHES_CHANGED))
      }
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const { market, delisted, folder } = brushPackCards(packs ?? [], installed)
  // An update may bring a new preview, so the one kept is dropped and read again.
  const install = (p: BrushPack) => act(p.id, async () => {
    const done = await api.brushPacksInstall(p.id)
    const without = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== p.id))
    previewsRef.current = without(previewsRef.current)
    setPreviews(without)
    return done
  }, renamedNote)

  return (
    <>
      <div className="mk-top">
        <p className="muted small grow" style={{ margin: 0 }}>Brush packs add brushes to the brush library of every design.</p>
        <button className="btn sm" disabled={!!busy} onClick={() => void act('*', () => api.brushPacksInstallFolder(), r => [renamedNote(r), `Installed ${r.pack}.`].filter(Boolean).join(' '))}>Install from folder...</button>
      </div>
      {err && <p className="error small">{err}</p>}
      {note && <p className="muted small">{note}</p>}
      {offline && <p className="muted small">The online marketplace could not be reached; showing the copy bundled with the app.</p>}
      {!packs && !err && <p className="muted"><Musing kind="market" /></p>}
      <div className="mk-grid">
        {market.map(p => (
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
              {p.fromFolder ? (
                <span className="muted small">Installed from a folder</span>
              ) : !p.compatible ? (
                <span className="muted small">Needs a newer gauzzaDocs</span>
              ) : !p.installed ? (
                <button className="btn primary sm" disabled={!!busy} onClick={() => void install(p)}>{busy === p.id ? 'Installing…' : 'Install'}</button>
              ) : p.update ? (
                <button className="btn primary sm" disabled={!!busy} onClick={() => void install(p)}>{busy === p.id ? 'Updating…' : `Update to ${p.version}`}</button>
              ) : (
                <span className="muted small"><Icon name="check" size={14} /> Installed {p.installed}</span>
              )}
              {p.installed && <button className="btn sm" disabled={!!busy} onClick={() => void act(p.id, () => api.brushPacksRemove(p.id))}>Remove</button>}
            </div>
          </div>
        ))}
        {delisted.map(p => (
          <div key={`delisted:${p.id}`} className="mk-card installed">
            <div className="mk-head">
              <div className="mk-icon"><Icon name="puzzle" /></div>
              <div className="grow">
                <b>{p.name}</b>
                <div className="muted small">{p.version} · From the marketplace, no longer listed</div>
              </div>
            </div>
            <div className="mk-actions">
              <button className="btn sm" disabled={!!busy} onClick={() => void act(p.id, () => api.brushPacksRemove(p.id))}>Remove</button>
            </div>
          </div>
        ))}
        {folder.map(p => (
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
        {packs && !market.length && !delisted.length && !folder.length && <p className="muted">No brush packs yet.</p>}
      </div>
      <p className="muted small mk-foot">From the marketplace. Every file is checked against the SHA-256 in the marketplace file. A pack from a folder is not checked that way, so install ones you trust.</p>
    </>
  )
}
