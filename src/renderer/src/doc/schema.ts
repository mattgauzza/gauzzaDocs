import { Node } from '@tiptap/core'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import Highlight from '@tiptap/extension-highlight'
import Image from '@tiptap/extension-image'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { TaskItem } from '@tiptap/extension-task-item'
import { TaskList } from '@tiptap/extension-task-list'
import TextAlign from '@tiptap/extension-text-align'
import { BackgroundColor, Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style'
import StarterKit from '@tiptap/starter-kit'
import { common, createLowlight } from 'lowlight'
import { BlockAttrs, PageBreak } from './extensions'
import { CHART_ATTR, DESIGN_ATTR } from '../../../shared/sheet/docChart'

/**
 * The document schema: every extension that decides what a document can hold. The editor adds its UI-only
 * extensions (pagination, find, agent flash, placeholder) on top; tests use this list on its own to check that
 * Markdown survives a trip through the editor.
 */
export const lowlight = createLowlight(common)

/**
 * The document node, with the whole document's page setup on it (shared/pageSetup.ts): `page` is its paper size,
 * orientation and margins (null: Letter, portrait, 1in) and `pageColor` its page color (null: white). They are set with
 * tr.setDocAttribute, so undo covers them, and travel in the file as a marker the editor adds on save (DocEditor).
 */
export const Doc = Node.create({
  name: 'doc',
  topNode: true,
  content: 'block+',
  addAttributes() {
    return { page: { default: null, rendered: false }, pageColor: { default: null, rendered: false } }
  }
})

/** YAML front matter, kept as an opaque block at the top and shown as a "Properties" table (see markdown.ts). */
export const FrontMatter = Node.create({
  name: 'frontMatter',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      yaml: {
        default: '',
        parseHTML: el => (el.querySelector('pre')?.textContent ?? el.textContent ?? '').replace(/\n$/, ''),
        rendered: false
      }
    }
  },
  parseHTML() {
    return [{ tag: 'div[data-front-matter]' }]
  },
  renderHTML({ node }) {
    return ['div', { 'data-front-matter': '' }, ['pre', {}, node.attrs.yaml as string]]
  }
})

/**
 * A chart linked to a sheet (shared/sheet/docChart.ts): stored as a picture of the chart with the link beside it, so
 * it reads back from every format. The editor draws it live from the sheet (SheetChartView); here it is only the shape.
 */
export const SheetChart = Node.create({
  name: 'sheetChart',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: '' },
      alt: { default: '' },
      width: { default: null },
      link: { default: '', parseHTML: el => el.getAttribute(CHART_ATTR) || '', rendered: false }
    }
  },
  parseHTML() {
    // before the image rule, which would take it as a plain picture
    return [{ tag: `img[${CHART_ATTR}]`, priority: 100 }]
  },
  renderHTML({ node }) {
    const a = node.attrs as { src: string; alt: string; width: number | string | null; link: string }
    return ['img', { src: a.src, alt: a.alt, ...(a.width ? { width: String(a.width) } : {}), [CHART_ATTR]: a.link }]
  }
})

/** A design's artboard linked to its file (shared/sheet/docChart.ts, "designs"); the editor's view is LinkedDesignView. */
export const LinkedDesign = Node.create({
  name: 'linkedDesign',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: '' },
      alt: { default: '' },
      width: { default: null },
      link: { default: '', parseHTML: el => el.getAttribute(DESIGN_ATTR) || '', rendered: false }
    }
  },
  parseHTML() {
    return [{ tag: `img[${DESIGN_ATTR}]`, priority: 100 }]
  },
  renderHTML({ node }) {
    const a = node.attrs as { src: string; alt: string; width: number | string | null; link: string }
    return ['img', { src: a.src, alt: a.alt, ...(a.width ? { width: String(a.width) } : {}), [DESIGN_ATTR]: a.link }]
  }
})

export function schemaExtensions() {
  return [
    Doc,
    StarterKit.configure({ document: false, codeBlock: false, link: { openOnClick: false, autolink: true, defaultProtocol: 'https' } }),
    CodeBlockLowlight.configure({ lowlight, defaultLanguage: null }),
    TextStyle,
    Color,
    BackgroundColor,
    FontFamily,
    FontSize,
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Highlight.configure({ multicolor: true }),
    Image.configure({ allowBase64: true, inline: false }),
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    BlockAttrs,
    PageBreak,
    FrontMatter,
    SheetChart,
    LinkedDesign
  ]
}
