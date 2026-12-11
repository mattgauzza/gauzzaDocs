import type { Node as PMNode } from '@tiptap/pm/model'
import { baseName, stem } from '../../../shared/kinds'
import { type DesignLink, designHash, designLinkText, parseDesignLink, sheetPathOf, svgDataUrl } from '../../../shared/sheet/docChart'
import { api } from '../lib'
import { LinkedDesign } from './schema'
import { onFileChanged } from './sheetCharts'

/**
 * Designs linked to their files, live in the open document (Insert > Design with "Keep it linked", `gdocs doc design`).
 *
 * The picture shows what the document stores. When the design is saved (main reports it once the file has been quiet,
 * see main/linkedFiles.ts), the artboard is drawn again as an export draws it, and the picture is replaced, outside
 * undo, only when the drawing changed. A design is never drawn while it is being edited: the save is the event.
 */

const asText = (data: string | Uint8Array) => (typeof data === 'string' ? data : new TextDecoder().decode(data))

function bytesUrl(data: string | Uint8Array, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error ?? new Error('The drawing could not be read.'))
    r.readAsDataURL(new Blob([data as BlobPart], { type }))
  })
}

/** The artboard as it is now: its hash (from the SVG drawing) and, only when asked, the picture in the link's format. */
export async function drawDesignLink(file: string, link: DesignLink) {
  const svg = await api.designImage(file, link.artboard, 'svg')
  const text = asText(svg.data)
  return {
    hash: designHash(text),
    name: svg.artboard.name,
    src: async () => (link.format === 'png' ? bytesUrl((await api.designImage(file, link.artboard, 'png')).data, 'image/png') : svgDataUrl(text))
  }
}

const openFile = (file: string) => window.dispatchEvent(new CustomEvent('gd-open-file', { detail: { path: file }, cancelable: true }))

export const LinkedDesignView = LinkedDesign.extend<{ docPath: () => string }>({
  addOptions() {
    return { docPath: () => '' }
  },
  addNodeView() {
    const docPath = this.options.docPath
    return ({ node: first, getPos, editor }) => {
      let node: PMNode = first
      const dom = document.createElement('figure')
      dom.className = 'sheet-chart linked-design'
      dom.contentEditable = 'false'
      const img = document.createElement('img')
      img.draggable = false
      const note = document.createElement('figcaption')
      note.className = 'sheet-chart-note'
      dom.append(img, note)

      let stop: (() => void) | null = null
      let followed = ''
      let seq = 0

      const link = () => parseDesignLink(node.attrs.link as string)
      const setNote = (text: string, warn: boolean, file?: string) => {
        note.replaceChildren()
        note.classList.toggle('warn', warn)
        const span = document.createElement('span')
        span.textContent = text
        note.append(span)
        if (file) {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'sheet-chart-open'
          b.textContent = 'Open design'
          b.addEventListener('mousedown', e => e.preventDefault())
          b.addEventListener('click', () => openFile(file))
          note.append(b)
        }
      }
      const show = () => {
        const src = String(node.attrs.src || '')
        if (img.getAttribute('src') !== src) img.src = src
        img.alt = String(node.attrs.alt || '')
        const w = Number(node.attrs.width) || 0
        dom.style.width = w ? `${w}px` : ''
      }

      /** Draws the artboard again and stores it when it changed; says so when the design or artboard is gone. */
      const check = async () => {
        const l = link()
        if (!l) return setNote('A design whose link can\'t be read. Showing it as it last was.', true)
        const file = sheetPathOf(docPath(), l.design)
        const n = ++seq
        try {
          if (!(await api.stat(file))) {
            if (n === seq) setNote(`${baseName(file)} can't be found. Showing the design as it last was.`, true)
            return
          }
          const d = await drawDesignLink(file, l)
          if (n !== seq || editor.isDestroyed) return
          setNote(`Linked to ${stem(file)}, ${d.name}. Updates when the design is saved.`, false, file)
          if (d.hash === l.hash || !editor.isEditable) return
          const src = await d.src()
          const pos = typeof getPos === 'function' ? getPos() : undefined
          if (n !== seq || editor.isDestroyed || pos === undefined) return
          const cur = editor.state.doc.nodeAt(pos)
          if (!cur || cur.type.name !== 'linkedDesign' || cur.attrs.link !== node.attrs.link) return
          editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...cur.attrs, src, link: designLinkText({ ...l, hash: d.hash }) }).setMeta('addToHistory', false))
        } catch (e) {
          if (n === seq) setNote(`${(e as Error).message || e} Showing the design as it last was.`, true, file)
        }
      }

      const refollow = () => {
        const l = link()
        const file = l ? sheetPathOf(docPath(), l.design) : ''
        if (file === followed) return
        stop?.()
        stop = null
        followed = file
        if (file) {
          stop = onFileChanged(file, () => void check())
          void check()
        }
      }

      show()
      refollow()
      return {
        dom,
        update: (next: PMNode) => {
          if (next.type !== node.type) return false
          node = next
          show()
          refollow()
          return true
        },
        selectNode: () => dom.classList.add('selected'),
        deselectNode: () => dom.classList.remove('selected'),
        stopEvent: (e: Event) => !!(e.target as HTMLElement | null)?.closest?.('.sheet-chart-open'),
        ignoreMutation: () => true,
        destroy: () => {
          seq++
          stop?.()
          stop = null
        }
      }
    }
  }
})
