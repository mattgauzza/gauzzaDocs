import { useEffect, useState } from 'react'
import { type PageRange, type PrinterInfo, inRanges, pagesIn, parsePages } from '../../../shared/printing'
import { api } from '../lib'
import { openPdf } from '../pdf/pdfjs'
import { Modal } from './Dialogs'

const LAST_PRINTER = 'gd.printer'
/** How wide each page is drawn in the preview (CSS pixels; drawn at twice that for sharp text). */
const PAGE_W = 440
const SCALES = [50, 75, 90, 100, 110, 125, 150]
/** Pages drawn in the preview; a longer document shows how many more there are. */
const PREVIEW_MAX = 60

export type PrintResult = { printed: boolean; printer?: string }

/**
 * File > Print: the pages as they'll print, the printer (with why it can't print now, before anything is sent), copies
 * and which pages. "More settings" opens the system's own dialog for what this one doesn't offer.
 */
export function PrintDialog(props: { name: string; title: string; html: string; onDone(r: PrintResult): void; onSystem(): void }) {
  const [pdf, setPdf] = useState<Uint8Array | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [printers, setPrinters] = useState<PrinterInfo[] | null>(null)
  const [printer, setPrinter] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [copies, setCopies] = useState(1)
  const [pagesText, setPagesText] = useState('')
  const [color, setColor] = useState(true)
  const [duplex, setDuplex] = useState(false)
  /** Percent. The preview is drawn again at it (after a pause in typing), so its page breaks are the printed ones. */
  const [scale, setScale] = useState(100)
  const [scaleText, setScaleText] = useState('100')
  /** The layout picked; null keeps the page's own (a slide's landscape page), which `shape` reports from the preview. */
  const [landscape, setLandscape] = useState<boolean | null>(null)
  const [shape, setShape] = useState<'portrait' | 'landscape'>('portrait')
  const [count, setCount] = useState(0)
  const [sending, setSending] = useState(false)
  /** The problem the person has seen and chosen to print anyway. */
  const [accepted, setAccepted] = useState<string | null>(null)

  useEffect(() => {
    let stale = false
    const t = setTimeout(() => {
      api.printPreview(props.html, props.title, scale, landscape ?? undefined).then(b => !stale && setPdf(b), e => !stale && setPreviewError(String(e?.message || e)))
    }, pdf ? 350 : 0)
    return () => (stale = true, clearTimeout(t))
  }, [scale, landscape])
  useEffect(() => {
    api.printers().then(
      list => {
        setPrinters(list)
        const saved = localStorage.getItem(LAST_PRINTER)
        const pick = list.find(p => p.name === saved) ?? list.find(p => p.isDefault) ?? list[0]
        if (pick) (setPrinter(pick.name), setProblem(pick.problem))
      },
      () => setPrinters([])
    )
  }, [])

  const choose = (name: string) => {
    setPrinter(name)
    setProblem(printers?.find(p => p.name === name)?.problem ?? null)
    setAccepted(null)
    setChecking(true)
    api.printerProblem(name).then(p => setProblem(p), () => {}).finally(() => setChecking(false))
  }

  let ranges: PageRange[] | null = null
  let rangeError = ''
  if (count) {
    try {
      ranges = parsePages(pagesText, count)
    } catch (e) {
      rangeError = (e as Error).message
    }
  }

  const print = async () => {
    if (!printer || !ranges || sending) return
    setSending(true)
    try {
      // checked again now: a printer can go to sleep while the dialog is open
      const now = await api.printerProblem(printer).catch(() => null)
      setProblem(now)
      if (now && now !== accepted) return
      localStorage.setItem(LAST_PRINTER, printer)
      const r = await api.printTo(props.html, props.title, { deviceName: printer, copies, pageRanges: ranges, color: color && info?.color !== false, duplex: duplex && info?.duplex !== false, scale, landscape: landscape ?? undefined })
      props.onDone({ printed: r.printed, printer })
    } catch (e) {
      setPreviewError(String((e as Error)?.message || e))
    } finally {
      setSending(false)
    }
  }

  const info = printers?.find(p => p.name === printer)
  const blocked = !!problem && problem !== accepted
  const short = printer.replace(/\s+(series\s+)?Printer$/i, '')
  return (
    <Modal
      title="Print"
      wide
      onClose={() => props.onDone({ printed: false })}
      footer={<>
        <button className="btn" style={{ marginRight: 'auto' }} onClick={props.onSystem} title="The system's print dialog: paper size, quality, the printer's own options">More settings...</button>
        <button className="btn" onClick={() => props.onDone({ printed: false })}>Cancel</button>
        {blocked ? (
          <button className="btn primary" disabled={sending || checking} onClick={() => setAccepted(problem)}>Print anyway</button>
        ) : (
          <button className="btn primary" disabled={!printer || !ranges || sending || checking} onClick={print} autoFocus>
            {sending ? 'Sending...' : 'Print'}
          </button>
        )}
      </>}
    >
      <div className="print-dialog">
        <Preview pdf={pdf} error={previewError} ranges={ranges} onCount={setCount} onShape={landscape == null ? setShape : undefined} />
        <div className="form print-side">
          <label>Printer
            <select value={printer} onChange={e => choose(e.target.value)} disabled={!printers?.length}>
              {!printers && <option>Finding printers...</option>}
              {printers?.length === 0 && <option>No printers found</option>}
              {printers?.map(p => <option key={p.name} value={p.name}>{p.name}{p.isDefault ? ' (default)' : ''}</option>)}
            </select>
          </label>
          {printer && (
            <div className={`print-status ${checking ? 'checking' : problem ? 'bad' : 'ok'}`} role="status">
              {checking ? 'Checking the printer...' : problem ? `${short} ${problem}.` : 'Ready'}
              {!checking && problem && <span className="small"> {problem === accepted ? 'It will print when the printer is back.' : 'Turn it on, or pick another printer.'}</span>}
            </div>
          )}
          <label>Copies
            <input type="number" min={1} max={99} value={copies} onChange={e => setCopies(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} />
          </label>
          <label>Pages
            <input value={pagesText} placeholder={count ? `All ${count}` : 'All'} onChange={e => setPagesText(e.target.value)} aria-invalid={!!rangeError} />
            {rangeError ? <span className="small print-error">{rangeError}</span> : ranges && pagesText.trim() ? <span className="small muted">{pagesIn(ranges)} of {count} pages</span> : <span className="small muted">For example 1-3, 5</span>}
          </label>
          <label>Layout
            <select value={landscape == null ? shape : landscape ? 'landscape' : 'portrait'} onChange={e => setLandscape(e.target.value === 'landscape')}>
              <option value="portrait">Portrait</option><option value="landscape">Landscape</option>
            </select>
          </label>
          {info?.color === false ? (
            <label>Color<span className="print-fixed">Black and white (this printer has no color)</span></label>
          ) : (
            <label>Color
              <select value={color ? 'color' : 'bw'} onChange={e => setColor(e.target.value === 'color')}>
                <option value="color">Color</option><option value="bw">Black and white</option>
              </select>
            </label>
          )}
          <label>Scale
            <span className="print-scale">
              <select value={SCALES.includes(scale) && String(scale) === scaleText ? String(scale) : 'custom'} onChange={e => {
                if (e.target.value === 'custom') return
                setScale(+e.target.value)
                setScaleText(e.target.value)
              }}>
                {SCALES.map(v => <option key={v} value={v}>{v === 100 ? '100% (actual size)' : `${v}%`}</option>)}
                <option value="custom">Custom</option>
              </select>
              <input type="number" min={10} max={200} step={5} value={scaleText} aria-label="Scale in percent" onChange={e => {
                setScaleText(e.target.value)
                const v = Number(e.target.value)
                if (v >= 10 && v <= 200) setScale(Math.round(v))
              }} />
              <span>%</span>
            </span>
          </label>
          {info?.duplex !== false && <label className="row"><input type="checkbox" checked={duplex} onChange={e => setDuplex(e.target.checked)} /> Print on both sides</label>}
        </div>
      </div>
    </Modal>
  )
}

/** The pages as they'll print, drawn small; pages left out are faded. */
function Preview(props: { pdf: Uint8Array | null; error: string; ranges: PageRange[] | null; onCount(n: number): void; onShape?(s: 'portrait' | 'landscape'): void }) {
  const [pages, setPages] = useState<{ url: string; w: number; h: number }[]>([])
  const [total, setTotal] = useState(0)
  useEffect(() => {
    if (!props.pdf) return
    let stop = false
    const task = openPdf(props.pdf)
    ;(async () => {
      const doc = await task.promise
      if (stop) return
      setTotal(doc.numPages)
      props.onCount(doc.numPages)
      const out: { url: string; w: number; h: number }[] = []
      for (let i = 1; i <= Math.min(doc.numPages, PREVIEW_MAX) && !stop; i++) {
        const page = await doc.getPage(i)
        const base = page.getViewport({ scale: 1 })
        if (i === 1) props.onShape?.(base.width > base.height ? 'landscape' : 'portrait')
        const w = PAGE_W
        const vp = page.getViewport({ scale: (w * 2) / base.width })
        const c = document.createElement('canvas')
        c.width = Math.round(vp.width)
        c.height = Math.round(vp.height)
        await page.render({ canvasContext: c.getContext('2d')!, viewport: vp, canvas: c } as Parameters<typeof page.render>[0]).promise
        out.push({ url: c.toDataURL('image/png'), w, h: Math.round((w * base.height) / base.width) })
        if (!stop) setPages([...out])
      }
    })().catch(() => {})
    return () => {
      stop = true
      void task.destroy()
    }
  }, [props.pdf])
  const shown = pages
  if (props.error) return <div className="print-preview"><p className="print-error">{props.error}</p></div>
  return (
    <div className="print-preview">
      {!shown.length && <p className="muted small">Drawing the pages...</p>}
      {shown.map((p, i) => {
        const on = !props.ranges || inRanges(props.ranges, i)
        return (
          <figure key={i} className={on ? '' : 'off'}>
            <img src={p.url} width={p.w} height={p.h} alt={`Page ${i + 1}`} />
            <figcaption className="small muted">{i + 1}</figcaption>
          </figure>
        )
      })}
      {total > PREVIEW_MAX && <p className="muted small">and {total - PREVIEW_MAX} more pages</p>}
    </div>
  )
}
