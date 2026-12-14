import { Suspense, useEffect, useRef, useState } from 'react'
import { fontsFor, type FontSource } from '../../../shared/design/fonts'
import { designToSvg } from '../../../shared/design/render'
import type { Artboard, DesignFile } from '../../../shared/design/types'
import type { Kind } from '../../../shared/kinds'
import { planLook } from '../../../shared/look'
import type { FilePayload, Settings } from '../../../shared/types'
import { slideHtml } from '../../../shared/slides/html'
import { animationNotes, designNotes, lookTimes } from '../design/notes'
import { rasterize } from '../design/raster'
import type { VideoOptions } from '../../../core/design/export'
import type { CompactRequest } from './compactRun'
import { EDITORS } from '../editors'
import { api } from '../lib'
import { CONTENT_H } from '../doc/pagination'

/**
 * The hidden window that lets agents see a file (`gdocs look`). Main sends the content (the open tab's, unsaved
 * changes included, or the file from disk), this mounts the same editor the app uses (a design's artboards are drawn
 * as the design editor draws them), and main captures it one page, slide, artboard or screen at a time. Nothing here
 * saves or changes anything. PNG export draws here too ('design-raster'), and Compact finds hidden layers here
 * ('design-compact').
 */
/** A design's artboard as shown: its drawing at the size shown, and whether it's see-through. */
interface Board { width: number; height: number; clear: boolean; svg: string }
interface Job { n: number; path: string; kind: Kind; payload: FilePayload; settings: Settings; board?: Board }
interface DesignLook { draw: (index: number, seconds?: number) => Board; job: Job }
interface Rect { x: number; y: number; width: number; height: number }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const frames = () => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r())))
/** The part of each editor that holds the content (no toolbars, no side panels). */
const SCROLLERS = '.doc-canvas, .md-reader-scroll, .pdf-scroll, .sg-scroll, .cm-scroller'
/** Screens overlap a little so a line cut at the bottom of one is whole at the top of the next. */
const OVERLAP = 48

function scroller(): HTMLElement | null {
  let best: HTMLElement | null = null
  let area = 0
  for (const el of document.querySelectorAll<HTMLElement>(`.look-host :is(${SCROLLERS})`)) {
    const a = el.clientWidth * el.clientHeight
    if (a > area) (best = el), (area = a)
  }
  return best
}

function screens(el: HTMLElement) {
  const step = Math.max(200, el.clientHeight - OVERLAP)
  return Math.max(1, Math.ceil(Math.max(0, el.scrollHeight - el.clientHeight) / step) + 1)
}

// ---------- layout notes: problems an agent should fix, in words, next to the pictures ----------
const clip = (el: Element | null) => {
  const t = ((el as HTMLElement | null)?.innerText || '').trim().replace(/\s+/g, ' ')
  return t.length > 48 ? `${t.slice(0, 45)}...` : t
}
const whatIs = (el: Element) => (el.querySelector('table') || el.tagName === 'TABLE' ? 'table' : el.tagName === 'PRE' ? 'code block' : el.querySelector('img') ? 'picture' : 'block')

/** Pages of a document: headings left at the bottom of a page, mostly empty pages, blocks too tall for a page. */
function docNotes(): string[] {
  const pm = document.querySelector<HTMLElement>('.look-host .ProseMirror')
  if (!pm) return []
  const scale = pm.getBoundingClientRect().height / (pm.offsetHeight || 1) || 1
  const notes: string[] = []
  let page = 1
  let last: HTMLElement | null = null
  // how much text the page being walked holds: the document's own page, then each page's as its gap says
  let textH = Number(pm.dataset.pageText) || CONTENT_H
  for (const el of pm.children as HTMLCollectionOf<HTMLElement>) {
    if (el.classList.contains('gd-page-gap')) {
      const empty = Number(el.dataset.empty) || 0
      textH = Number(el.dataset.nextText) || textH
      const next = el.nextElementSibling
      if (last && /^H[1-6]$/.test(last.tagName)) notes.push(`Page ${page} ends with the heading "${clip(last)}" and its section starts on page ${page + 1}.`)
      else if (empty > 0.5 && !last?.classList.contains('page-break') && next)
        notes.push(`Page ${page} is ${Math.round(empty * 100)}% empty because the ${whatIs(next)} "${clip(next)}" didn't fit, so it starts page ${page + 1}.`)
      page++
      last = null
      continue
    }
    if (el.getBoundingClientRect().height / scale > textH + 1) notes.push(`The ${whatIs(el)} "${clip(el)}" is taller than a page and runs past the bottom of page ${page}. Split it into smaller parts.`)
    last = el
  }
  return notes
}

/** Slides: text cut off by its box, and things that go past the edge of the slide. */
function slideNotes(): string[] {
  const notes: string[] = []
  document.querySelectorAll<HTMLElement>('.look-unit .gd-slide').forEach((slide, i) => {
    const s = slide.getBoundingClientRect()
    for (const box of slide.children as HTMLCollectionOf<HTMLElement>) {
      const text = box.querySelector<HTMLElement>('.gd-text')
      const what = text ? `"${clip(text)}"` : box.querySelector('img') ? 'a picture' : 'a shape'
      if (text && text.scrollHeight > text.clientHeight + 2) notes.push(`Slide ${i + 1}: the text ${what} doesn't fit its box and is cut off.`)
      const r = box.getBoundingClientRect()
      if (r.right > s.right + 2 || r.bottom > s.bottom + 2 || r.left < s.left - 2 || r.top < s.top - 2) notes.push(`Slide ${i + 1}: ${what} goes past the edge of the slide.`)
    }
  })
  return notes
}

/**
 * Draw one artboard with the editor's renderer at its own size up to `side` px on its long side.
 */
function drawDesign(f: DesignFile, a: Artboard, fonts: FontSource, side: number, seconds?: number): Board {
  const k = Math.min(1, side / Math.max(a.width, a.height, 1))
  const size = { width: Math.max(1, Math.round(a.width * k)), height: Math.max(1, Math.round(a.height * k)) }
  return { ...size, clear: !a.background, svg: designToSvg(f.design, a.id, { fonts, assets: f.assets, mode: 'raster', size, seconds }) }
}

export default function Look() {
  const [job, setJob] = useState<Job | null>(null)
  const ready = useRef<(() => void) | null>(null)
  const kind = useRef<Kind>('doc')
  const design = useRef<DesignLook | null>(null)

  useEffect(() => {
    const offPrepare = window.gd.serve('look-prepare', async (req: Omit<Job, 'n' | 'settings' | 'board'> & {
      theme?: string; side?: number; from?: number; count?: number; limit?: number; at?: string; frames?: number
    }) => {
      const settings = await api.settings()
      const theme = req.theme || settings.theme
      if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
      else delete document.documentElement.dataset.theme
      kind.current = req.kind
      design.current = null
      setJob(null)
      await frames()
      if (req.payload.kind === 'design') {
        const f = req.payload.file
        const artboards = f.design.artboards
        const start = (req.from ?? 1) - 1
        // Validate the options even when the selected artboards are static. Only animated artboards use the times.
        const requested = lookTimes(req.at, req.frames, Infinity)
        const count = Math.min(req.count ?? 3, artboards.length - start)
        const shots = planLook(start, count, req.limit ?? 30, (index, remaining) => {
          const animation = artboards[index].animation
          if (!animation || !requested) return null
          if (requested.length > remaining) return []
          return lookTimes(req.at, req.frames, animation.duration, animation.fps)
        })
        const end = (shots.at(-1)?.index ?? start - 1) + 1
        const fonts = await fontsFor(f.design, f.assets, ref => api.designFontBytes(ref).catch(() => null), await api.designFallbackFont())
        design.current = {
          job: { ...req, settings, n: Date.now() },
          draw: (index, seconds) => {
            const a = artboards[index]
            if (!a) throw new Error(`There is no artboard ${index + 1}`)
            return drawDesign(f, a, fonts, req.side ?? 1600, seconds)
          }
        }
        const animation = animationNotes(f.design, fonts, start, end)
        return { unit: 'artboard', total: artboards.length, notes: [...designNotes(f.design, fonts), ...animation], shots }
      }
      const settled = new Promise<void>(r => (ready.current = r))
      setJob({ ...req, settings, n: Date.now() })
      if (req.kind === 'slides') ready.current?.()
      await Promise.race([settled, sleep(20_000)])
      await document.fonts.ready
      await sleep(req.kind === 'pdf' ? 1200 : 700) // pagination, pdf.js first pages, sheet layout
      await frames()
      if (req.kind === 'slides') return { unit: 'slide', total: document.querySelectorAll('.look-unit').length, notes: slideNotes() }
      const el = scroller()
      return { unit: 'screen', total: el ? screens(el) : 1, notes: req.kind === 'doc' ? docNotes() : [] }
    })

    const offShot = window.gd.serve('look-shot', async (req: { index: number; seconds?: number }): Promise<Rect> => {
      if (design.current) {
        const { draw, job } = design.current
        setJob({ ...job, board: draw(req.index, req.seconds) })
        await frames()
        // Pictures inside the drawing decode on their own time.
        const images = [...document.querySelectorAll('.look-artboard image')] as unknown as { decode?: () => Promise<void> }[]
        await Promise.race([Promise.all(images.map(i => i.decode?.().catch(() => {}))), sleep(5000)])
      }
      if (kind.current === 'slides' || kind.current === 'design') {
        const unit = document.querySelectorAll<HTMLElement>('.look-unit')[kind.current === 'design' ? 0 : req.index]
        if (!unit) throw new Error(`There is no ${kind.current === 'design' ? 'artboard' : 'slide'} ${req.index + 1}`)
        unit.scrollIntoView({ block: 'start' })
        // a slide's pictures decode on their own time too
        const pictures = [...unit.querySelectorAll('img')]
        if (pictures.length) await Promise.race([Promise.all(pictures.map(i => i.decode().catch(() => {}))), sleep(5000)])
        await frames()
        const r = unit.getBoundingClientRect()
        return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }
      }
      const el = scroller()
      const host = document.querySelector<HTMLElement>('.look-host')!
      if (!el) {
        const r = host.getBoundingClientRect()
        return { x: 0, y: 0, width: Math.round(r.width), height: Math.round(r.height) }
      }
      el.scrollTop = req.index * Math.max(200, el.clientHeight - OVERLAP)
      el.dispatchEvent(new Event('scroll'))
      await frames()
      await sleep(kind.current === 'pdf' ? 700 : 150) // pdf.js draws pages as they scroll in; code and sheets virtualize
      await frames()
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.left), y: Math.round(r.top), width: el.clientWidth, height: el.clientHeight }
    })
    // PNG export: a design drawn in raster mode, to PNG bytes at its pixel size
    const offRaster = window.gd.serve('design-raster', (req: {
      svg: string; width: number; height: number; region?: import('../../../shared/design/sample').SampleRegion; software?: boolean
    }) => rasterize(req.svg, req.width, req.height, req.region, req.software === true))
    // Compact: the layers nothing shows of, checked to change nothing anyone can see (compactRun.ts); main removes them
    const offCompact = window.gd.serve('design-compact', async (req: { file: DesignFile } & CompactRequest) => {
      const { videoFonts } = await import('../design/video')
      const { runCompact } = await import('./compactRun')
      return runCompact(req.file, await videoFonts(req.file), { artboard: req.artboard, layer: req.layer, ids: req.ids })
    })
    let video: ((options: VideoOptions) => ReturnType<typeof import('../design/video').renderVideo>) | undefined
    let startFrames: ((options: VideoOptions) => ReturnType<typeof import('../design/video').renderFrames>) | undefined
    let pngs: AsyncGenerator<Uint8Array, void, unknown> | undefined
    const offVideo = window.gd.serve('design-video', async (req:
      { action: 'prepare'; file: DesignFile } | { action: 'render'; options: VideoOptions; noH264?: boolean } | { action: 'finish' }
    ) => {
      if (req.action === 'finish') {
        await pngs?.return()
        pngs = undefined
        startFrames = undefined
        video = undefined
        return
      }
      if (req.action === 'prepare') {
        const file = req.file
        const { renderVideo, renderFrames, videoFonts } = await import('../design/video')
        const fonts = await videoFonts(file)
        video = options => renderVideo({ ...options, file }, fonts)
        startFrames = options => renderFrames({ ...options, file }, fonts)
        return
      }
      if (!video) throw new Error('The video renderer is not ready.')
      if (req.noH264 && req.options.format === 'mp4') {
        return { noH264: true }
      }
      return video(req.options)
    })
    const offFrames = window.gd.serve('design-frames', async (req:
      { action: 'start'; options: VideoOptions } | { action: 'next' }
    ) => {
      if (req.action === 'start') {
        if (!startFrames) throw new Error('The video renderer is not ready.')
        const { frames, ...metadata } = await startFrames(req.options)
        pngs = frames
        return metadata
      }
      if (!pngs) throw new Error('The video frames are not ready.')
      const next = await pngs.next()
      if (next.done) {
        pngs = undefined
        return null
      }
      return next.value
    })
    // GIF and MP4 export of a deck: main captures each slide here (look-shot), then sends the pictures back to encode
    const offSlidesVideo = window.gd.serve('slides-video', async (req: {
      pngs: Uint8Array[]; plan: import('../../../shared/slides/video').SlideVideoPlan; noH264?: boolean
    }) => {
      const { encodeSlideVideo } = await import('../slides/video')
      return encodeSlideVideo(req.pngs, req.plan, req.noH264 === true)
    })
    return () => (offPrepare(), offShot(), offRaster(), offCompact(), offVideo(), offFrames(), offSlidesVideo())
  }, [])

  if (!job) return <div className="look-host" />
  if (job.board) {
    const b = job.board
    return (
      <div className="look-host look-design">
        <div
          className={`look-unit look-artboard${b.clear ? ' clear' : ''}`}
          style={{ width: b.width, height: b.height }}
          // our own renderer's output: every value in it is escaped, and svg layers are drawn as images
          dangerouslySetInnerHTML={{ __html: b.svg }}
        />
      </div>
    )
  }
  if (job.payload.kind === 'slides') {
    const deck = job.payload.deck
    return (
      <div className="look-host look-slides">
        {deck.slides.map((s, i) => <div key={i} className="look-unit" dangerouslySetInnerHTML={{ __html: slideHtml(s, deck) }} />)}
      </div>
    )
  }
  const E = EDITORS[job.kind]
  return (
    <div className="look-host">
      <Suspense fallback={null}>
        <E key={job.n} path={job.path} payload={job.payload} settings={job.settings} active onChange={() => {}} setHandle={h => h && ready.current?.()} />
      </Suspense>
    </div>
  )
}
