import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { insertFormat } from '../../../shared/design/insert'
import { baseName } from '../../../shared/kinds'
import { type ChartLink, type LinkedDrawing, drawLinked, linkText, parseLink, sheetPathOf, svgDataUrl } from '../../../shared/sheet/docChart'
import type { Workbook } from '../../../shared/types'
import { api } from '../lib'
import { SheetChart } from './schema'

/**
 * Charts linked to sheets, live in the open document (shared/sheet/docChart.ts has the stored form).
 *
 * Every chart from one sheet shares one read of it. Main watches the sheets the open documents link to and says when
 * one changes on disk (a save here, an agent's `gdocs` edit, another program): each is read again and its charts
 * drawn again. When a drawing differs from the picture the document stores, the picture is replaced, outside undo
 * (the person didn't do it), so the file on disk shows the chart as it is now once the document is saved.
 */

type Book = { wb?: Workbook; error?: string }
type Entry = Book & { file: string; seq: number; subs: Set<() => void> }

const books = new Map<string, Entry>()
/** Other linked files (designs, designLinks.ts): only told when the file changed, each reads it its own way. */
const others = new Map<string, { file: string; subs: Set<() => void> }>()
const key = (file: string) => file.replace(/\//g, '\\').toLowerCase()

let watchTimer = 0
/** Tells main which files to watch: the ones a chart or design on screen follows. */
function syncWatch() {
  window.clearTimeout(watchTimer)
  watchTimer = window.setTimeout(() => {
    const files = new Map<string, string>()
    for (const [k, e] of [...books, ...others]) if (e.subs.size) files.set(k, e.file)
    api.watchLinked([...files.values()]).catch(() => {})
  }, 50)
}

async function read(e: Entry) {
  const seq = ++e.seq
  let next: Book
  try {
    const st = await api.stat(e.file)
    if (!st) next = { error: `${baseName(e.file)} can't be found.` }
    else {
      const f = await api.load(e.file)
      next = f.payload.kind === 'sheet' ? { wb: f.payload.workbook } : { error: `${baseName(e.file)} is too large to chart here.` }
    }
  } catch (err) {
    next = { error: `${baseName(e.file)} can't be read: ${(err as Error).message || err}` }
  }
  if (seq !== e.seq) return // a newer read is under way
  e.wb = next.wb
  e.error = next.error
  for (const cb of [...e.subs]) cb()
}

let listening = false
function listen() {
  if (listening) return
  listening = true
  api.onLinkedChanged(file => {
    const e = books.get(key(file))
    if (e?.subs.size) void read(e)
    for (const cb of [...(others.get(key(file))?.subs ?? [])]) cb()
  })
}

/** Runs `cb` whenever main says the file changed on disk (after a quiet spell, see main/linkedFiles.ts). */
export function onFileChanged(file: string, cb: () => void): () => void {
  listen()
  const k = key(file)
  let e = others.get(k)
  if (!e) others.set(k, (e = { file, subs: new Set() }))
  const entry = e
  entry.subs.add(cb)
  syncWatch()
  return () => {
    entry.subs.delete(cb)
    if (!entry.subs.size) others.delete(k)
    syncWatch()
  }
}

/** Follows a sheet: `cb` runs whenever it was read again. Returns the way to stop, and what is known of it now. */
export function followSheet(file: string, cb: () => void): { stop(): void; now(): Book | null } {
  listen()
  const k = key(file)
  let e = books.get(k)
  const fresh = !e
  if (!e) books.set(k, (e = { file, seq: 0, subs: new Set() }))
  const entry = e
  entry.subs.add(cb)
  if (fresh) void read(entry)
  syncWatch()
  return {
    stop: () => {
      entry.subs.delete(cb)
      if (!entry.subs.size) books.delete(k) // read again when something follows it next: it may have changed meanwhile
      syncWatch()
    },
    now: () => (entry.wb || entry.error ? { wb: entry.wb, error: entry.error } : null)
  }
}

/** A drawing as a PNG data URL at twice its size (Word documents, which can't hold SVG), drawn as Insert > Image reads one. */
async function pngOf(svg: string, w: number, h: number): Promise<string> {
  const img = new Image()
  img.src = svgDataUrl(svg)
  await img.decode()
  const c = document.createElement('canvas')
  c.width = w * 2
  c.height = h * 2
  const g = c.getContext('2d')!
  g.scale(2, 2)
  g.drawImage(img, 0, 0, w, h)
  return c.toDataURL('image/png')
}

/** The picture a drawing is stored as in this document: PNG in Word, SVG elsewhere (as Insert > Design picks). */
export function storedSrc(docPath: string, d: LinkedDrawing): Promise<string> {
  return insertFormat(docPath) === 'png' ? pngOf(d.still, d.chart.w, d.chart.h) : Promise.resolve(svgDataUrl(d.still))
}

/** The node's attributes for a drawing: what Insert puts in, and what a refresh changes. */
export async function chartAttrs(docPath: string, link: ChartLink, d: LinkedDrawing) {
  return { src: await storedSrc(docPath, d), alt: d.alt, width: d.chart.w, link: linkText({ ...link, hash: d.hash }) }
}

const openSheet = (file: string) => window.dispatchEvent(new CustomEvent('gd-open-file', { detail: { path: file }, cancelable: true }))

/**
 * The live chart: drawn from the sheet in the page's own colors, with a note under it saying where it comes from (or,
 * when the sheet or chart is gone, that it shows the chart as it last was). `docPath` is the document's file now (a tab
 * can be renamed while it is open).
 */
export const SheetChartView = SheetChart.extend<{ docPath: () => string }>({
  addOptions() {
    return { docPath: () => '' }
  },
  addNodeView() {
    const docPath = this.options.docPath
    return ({ node: first, getPos, editor }) => {
      let node: PMNode = first
      const dom = document.createElement('figure')
      dom.className = 'sheet-chart'
      dom.contentEditable = 'false'
      const art = document.createElement('div')
      art.className = 'sheet-chart-art'
      const note = document.createElement('figcaption')
      note.className = 'sheet-chart-note'
      dom.append(art, note)

      let follow: ReturnType<typeof followSheet> | null = null
      let followed = ''
      let shown = ''
      let storing = ''

      const link = () => parseLink(node.attrs.link as string)
      const file = (l: ChartLink) => sheetPathOf(docPath(), l.sheet)

      const showStored = () => {
        const src = String(node.attrs.src || '')
        if (shown === `stored:${src}`) return
        shown = `stored:${src}`
        art.replaceChildren()
        if (src) {
          const img = document.createElement('img')
          img.src = src
          img.alt = String(node.attrs.alt || '')
          img.draggable = false
          art.append(img)
        }
      }
      const setNote = (text: string, warn: boolean, sheet?: string) => {
        note.replaceChildren()
        note.classList.toggle('warn', warn)
        const span = document.createElement('span')
        span.textContent = text
        note.append(span)
        if (sheet) {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'sheet-chart-open'
          b.textContent = 'Open sheet'
          b.addEventListener('mousedown', e => e.preventDefault())
          b.addEventListener('click', () => openSheet(sheet))
          note.append(b)
        }
      }

      /** Puts a drawing that differs from the stored picture into the document (outside undo). */
      const store = async (l: ChartLink, d: LinkedDrawing) => {
        if (d.hash === l.hash || storing === d.hash || !editor.isEditable) return
        storing = d.hash
        try {
          const attrs = await chartAttrs(docPath(), l, d)
          const pos = typeof getPos === 'function' ? getPos() : undefined
          if (editor.isDestroyed || pos === undefined) return
          const cur = editor.state.doc.nodeAt(pos)
          // the chart moved, went or was relinked meanwhile: the next draw catches up
          if (!cur || cur.type.name !== 'sheetChart' || cur.attrs.link !== node.attrs.link) return
          editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, ...attrs }).setMeta('addToHistory', false))
        } catch { /* couldn't draw the picture: the stored one stays, and the live drawing still shows */ } finally {
          storing = ''
        }
      }

      const draw = () => {
        const l = link()
        if (!l) {
          showStored()
          return setNote('A chart from a sheet whose link can\'t be read. Showing it as it last was.', true)
        }
        const f = file(l)
        const now = follow?.now()
        if (!now) {
          showStored()
          return setNote(`Linked to ${baseName(f)}...`, false, f)
        }
        if (!now.wb) {
          showStored()
          return setNote(`${now.error} Showing the chart as it last was.`, true)
        }
        const d = drawLinked(now.wb, l)
        if ('error' in d) {
          showStored()
          return setNote(`${d.error} Showing the chart as it last was.`, true, f)
        }
        if (shown !== `live:${d.hash}`) {
          shown = `live:${d.hash}`
          // our own drawing (shared/sheet/extras.ts chartSvg), its text escaped there
          art.innerHTML = d.svg
        }
        setNote(`Linked to ${baseName(f)}${l.tab ? `, ${l.tab}` : ''}. Updates when the sheet changes.`, false, f)
        void store(l, d)
      }

      const refollow = () => {
        const l = link()
        const f = l ? file(l) : ''
        if (f === followed) return
        follow?.stop()
        follow = null
        followed = f
        if (f) follow = followSheet(f, draw)
      }

      const size = () => {
        const w = Number(node.attrs.width) || 0
        dom.style.width = w ? `${w}px` : ''
      }

      size()
      refollow()
      draw()
      return {
        dom,
        update: (next: PMNode) => {
          if (next.type !== node.type) return false
          node = next
          size()
          refollow()
          draw()
          return true
        },
        selectNode: () => dom.classList.add('selected'),
        deselectNode: () => dom.classList.remove('selected'),
        stopEvent: (e: Event) => !!(e.target as HTMLElement | null)?.closest?.('.sheet-chart-open'),
        ignoreMutation: () => true,
        destroy: () => {
          follow?.stop()
          follow = null
        }
      }
    }
  }
})

/** Every linked chart in the document, with where it is: for the agent op that lists them. */
export function chartsIn(editor: Editor): { pos: number; link: ChartLink | null; alt: string }[] {
  const out: { pos: number; link: ChartLink | null; alt: string }[] = []
  editor.state.doc.descendants((n, pos) => {
    if (n.type.name === 'sheetChart') out.push({ pos, link: parseLink(n.attrs.link), alt: String(n.attrs.alt || '') })
    return !n.isAtom
  })
  return out
}
