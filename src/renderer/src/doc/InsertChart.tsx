import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { baseName, kindOf, stem } from '../../../shared/kinds'
import { usedRange } from '../../../shared/ops/sheet'
import { rangeStr } from '../../../shared/sheet/address'
import { type ChartLink, type LinkedDrawing, drawLinked, linkSheetPath } from '../../../shared/sheet/docChart'
import { CHART_TYPES, type ChartType } from '../../../shared/sheet/extras'
import type { RecentFile, Workbook } from '../../../shared/types'
import { api, dirOf } from '../lib'
import { Modal } from '../shell/Dialogs'
import { errorText } from '../shell/historyView'
import { KindIcon } from '../shell/icons'

/** What goes into the document: the link and the chart drawn from it now. */
export interface ChartPick { link: ChartLink; drawing: LinkedDrawing }

/** A drawing shown on a card, in the page's own colors (our own SVG, text escaped where it's drawn). */
function Art({ svg }: { svg: string }) {
  return <div className="ins-chart-art" dangerouslySetInnerHTML={{ __html: svg }} />
}

/**
 * Insert > Chart from sheet: pick a spreadsheet from the recent ones or with Browse, then one of its charts or a new
 * one over a range, and it goes into the document linked to the sheet (shared/sheet/docChart.ts): the document draws
 * it again whenever the sheet changes, and an export keeps it as a picture.
 */
export function InsertChart(props: { docPath: string; onInsert(pick: ChartPick): Promise<void>; onClose(): void }) {
  const [recent, setRecent] = useState<RecentFile[] | null>(null)
  const [book, setBook] = useState<{ path: string; wb: Workbook } | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const gone = useRef(false)
  useEffect(() => () => void (gone.current = true), [])
  useEffect(() => {
    api.recent().then(
      list => !gone.current && setRecent(list.filter(r => r.kind === 'sheet')),
      () => !gone.current && setRecent([])
    )
  }, [])

  // a new chart over a range
  const [tab, setTab] = useState('')
  const [range, setRange] = useState('')
  const [type, setType] = useState<ChartType>('column')
  const [title, setTitle] = useState('')

  const run = async (what: string, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(what)
    setError('')
    try {
      await fn()
    } catch (e) {
      if (!gone.current) setError(errorText(e))
    } finally {
      if (!gone.current) setBusy('')
    }
  }

  const pick = (path: string) =>
    run(`Opening ${stem(path)}...`, async () => {
      const f = await api.load(path)
      if (f.payload.kind !== 'sheet') throw new Error(`${baseName(path)} is too large to chart here.`)
      if (gone.current) return
      const wb = f.payload.workbook
      const first = wb.sheets[0]
      setTab(first?.name ?? '')
      const used = first && usedRange(first)
      setRange(used ? rangeStr(used) : 'A1:B10')
      setBook({ path, wb })
    })

  const browsed = (f: File | undefined) => {
    if (!f) return
    const path = window.gd.pathFor(f)
    if (!path || kindOf(path) !== 'sheet') return setError('Pick a spreadsheet (.xlsx, .csv or .tsv).')
    pick(path)
  }

  /** The sheet's own charts, every tab, each drawn as the document would show it. */
  const charts = useMemo(() => {
    if (!book) return []
    return book.wb.sheets.flatMap(s => (s.charts ?? []).map(c => {
      // the tab is kept too: chart ids are per tab, and the first tab may not stay first
      const link: ChartLink = { sheet: linkSheetPath(props.docPath, book.path), tab: s.name, chart: c.id }
      return { link, tab: s.name, d: drawLinked(book.wb, link) }
    }))
  }, [book, props.docPath])

  const ownLink = (): ChartLink | null => book && {
    sheet: linkSheetPath(props.docPath, book.path),
    ...(tab ? { tab } : {}),
    range: range.trim(),
    type,
    ...(title.trim() ? { title: title.trim() } : {})
  }
  const own = useMemo(() => {
    const l = ownLink()
    return l && range.trim() ? drawLinked(book!.wb, l) : null
  }, [book, tab, range, type, title])

  const insert = (link: ChartLink, d: LinkedDrawing | { error: string }) =>
    run('Inserting the chart...', async () => {
      if ('error' in d) throw new Error(d.error)
      await props.onInsert({ link, drawing: d })
      if (!gone.current) props.onClose()
    })

  const footer = (
    <>
      {book ? (
        <button className="btn" disabled={!!busy} onClick={() => (setBook(null), setError(''))}>Back</button>
      ) : (
        <button className="btn" disabled={!!busy} onClick={() => fileInput.current?.click()}>Browse...</button>
      )}
      <button className="btn" onClick={props.onClose}>Cancel</button>
      {book && own && (
        <button className="btn primary" disabled={!!busy || 'error' in own} onClick={() => insert(ownLink()!, own)}>Insert new chart</button>
      )}
    </>
  )

  return createPortal(
    <div className="ins-design-host" onKeyDown={e => e.key !== 'Escape' && e.stopPropagation()}>
      <Modal title="Insert a chart from a sheet" onClose={props.onClose} wide footer={footer}>
        <div className="ins-design ins-chart">
          {book ? (
            <>
              <p className="small muted">The chart stays linked to {baseName(book.path)}: when the sheet changes, the chart in this document changes too. Exporting or printing keeps it as a picture.</p>
              {charts.length > 0 && (
                <>
                  <h3>Charts in {stem(book.path)}</h3>
                  <div className="file-grid">
                    {charts.map(c => (
                      <button key={`${c.tab}/${c.link.chart}`} className="file-card" disabled={!!busy || 'error' in c.d} onClick={() => insert(c.link, c.d)}>
                        <div className="file-card-art">{'error' in c.d ? <span className="small muted">{c.d.error}</span> : <Art svg={c.d.svg} />}</div>
                        <div className="file-card-meta"><span className="grow ellipsis">{'error' in c.d ? c.link.chart : c.d.chart.title || `${c.d.chart.type} chart`}</span></div>
                        <small className="muted ellipsis">{c.tab}, {'error' in c.d ? '' : c.d.chart.range}</small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              <h3>{charts.length ? 'Or a new chart' : 'A new chart'}</h3>
              <div className="ins-chart-new">
                <div className="ins-chart-form">
                  {book.wb.sheets.length > 1 && (
                    <label>
                      <span className="muted small">Sheet</span>
                      <select value={tab} onChange={e => {
                        setTab(e.target.value)
                        const s = book.wb.sheets.find(x => x.name === e.target.value)
                        const used = s && usedRange(s)
                        if (used) setRange(rangeStr(used))
                      }}>
                        {book.wb.sheets.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                      </select>
                    </label>
                  )}
                  <label>
                    <span className="muted small">Data</span>
                    <input value={range} onChange={e => setRange(e.target.value)} placeholder="A1:C10" spellCheck={false} />
                  </label>
                  <label>
                    <span className="muted small">Title</span>
                    <input value={title} onChange={e => setTitle(e.target.value)} placeholder="Optional" />
                  </label>
                  <div className="chips" role="radiogroup" aria-label="Chart type">
                    {CHART_TYPES.map(t => (
                      <button key={t.type} className={`chip${type === t.type ? ' on' : ''}`} role="radio" aria-checked={type === t.type} onClick={() => setType(t.type)}>
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <span className="small muted">First column labels, first row names, as the sheet's own charts read them.</span>
                </div>
                <div className="ins-chart-preview">
                  {own && ('error' in own ? <span className="small error">{own.error}</span> : <Art svg={own.svg} />)}
                </div>
              </div>
            </>
          ) : (
            <>
              <h3>Recent spreadsheets</h3>
              {recent && !recent.length && <p className="muted">Spreadsheets you open show up here. Use Browse to pick one.</p>}
              <div className="file-grid">
                {(recent ?? []).map(r => (
                  <button key={r.path} className="file-card" disabled={!!busy} onClick={() => pick(r.path)} title={r.path}>
                    <div className="file-card-art"><KindIcon kind="sheet" size={40} /></div>
                    <div className="file-card-meta">
                      <KindIcon kind="sheet" size={18} />
                      <span className="grow ellipsis">{stem(r.path)}</span>
                    </div>
                    <small className="muted ellipsis">In {baseName(dirOf(r.path)) || dirOf(r.path)}</small>
                  </button>
                ))}
              </div>
            </>
          )}
          {busy && <p className="small muted ins-status">{busy}</p>}
          {error && <p className="small error ins-status">{error}</p>}
          <input ref={fileInput} type="file" accept=".xlsx,.csv,.tsv" hidden onChange={e => (browsed(e.target.files?.[0]), (e.target.value = ''))} />
        </div>
      </Modal>
    </div>,
    document.body
  )
}
