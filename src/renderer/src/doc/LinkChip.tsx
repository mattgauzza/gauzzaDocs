import { useEffect, useState } from 'react'
import { getMarkRange, type Editor } from '@tiptap/core'

// The small card under a link when the cursor is in it, as in Google Docs: the address (click to open),
// copy, edit and remove.

export type LinkAt = { left: number; top: number; href: string; key: string }

/** Where the link around the cursor starts on screen, or null when the cursor is not in a link. */
export function linkAt(editor: Editor): LinkAt | null {
  if (editor.isDestroyed || !editor.isActive('link')) return null
  const { state, view } = editor
  const type = state.schema.marks.link
  const { from } = state.selection
  const range = getMarkRange(state.selection.$from, type) ?? getMarkRange(state.doc.resolve(Math.min(from + 1, state.doc.content.size)), type)
  if (!range) return null
  const href = String(editor.getAttributes('link').href || '')
  try {
    const c = view.coordsAtPos(range.from)
    return { left: Math.max(8, Math.min(c.left, window.innerWidth - 400)), top: c.bottom + 6, href, key: `${range.from}:${href}` }
  } catch {
    return null
  }
}

/** Web and mail links open in the browser (the main process routes window.open there). */
export const openable = (href: string) => /^https?:|^mailto:/i.test(href)

const svg = (body: React.ReactNode) => (
  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{body}</svg>
)
const GLOBE = svg(<><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" /><path d="M2 12h20" /></>)
const COPY = svg(<><rect width="14" height="14" x="8" y="8" rx="2" ry="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></>)
const PENCIL = svg(<><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" /><path d="m15 5 4 4" /></>)
const UNLINK = svg(<><path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71" /><path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71" /><path d="M8 2v3M2 8h3M16 19v3M19 16h3" /></>)

export function LinkChip({ editor, hidden, onEdit }: { editor: Editor; hidden: boolean; onEdit: () => void }) {
  const [at, setAt] = useState<LinkAt | null>(null)
  const [dismissed, setDismissed] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    // The editor's view may not be mounted yet when this runs, so nothing here touches it up front.
    const update = () => {
      let a: LinkAt | null = null
      try {
        a = linkAt(editor)
        setAt(editor.isFocused ? a : null)
      } catch {
        setAt(null)
      }
      // Esc hides the card until the cursor leaves the link.
      if (!a) setDismissed('')
    }
    const blur = () => setAt(null)
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      try {
        if (!editor.isFocused) return
      } catch {
        return
      }
      const a = linkAt(editor)
      if (a) setDismissed(a.key)
    }
    editor.on('selectionUpdate', update)
    editor.on('transaction', update)
    editor.on('focus', update)
    editor.on('blur', blur)
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    document.addEventListener('keydown', key, true)
    return () => {
      editor.off('selectionUpdate', update)
      editor.off('transaction', update)
      editor.off('focus', update)
      editor.off('blur', blur)
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
      document.removeEventListener('keydown', key, true)
    }
  }, [editor])
  useEffect(() => setCopied(false), [at?.key])

  if (hidden || !at || at.key === dismissed) return null
  const { href } = at
  const copy = () => {
    void navigator.clipboard.writeText(href).then(() => setCopied(true))
  }
  return (
    // Buttons keep the editor focused, so the card stays put while you use it.
    <div className="link-chip" style={{ left: at.left, top: at.top }} onMouseDown={e => e.preventDefault()}>
      <span className="link-chip-globe">{GLOBE}</span>
      <a
        className="link-chip-url"
        href={href}
        title={openable(href) ? `Open ${href}` : href}
        onClick={e => {
          e.preventDefault()
          if (openable(href)) window.open(href)
        }}
      >
        {href.replace(/^mailto:/i, '')}
      </a>
      <button className="tb" title={copied ? 'Copied' : 'Copy link'} onClick={copy}>{COPY}</button>
      <button className="tb" title="Edit link (Ctrl+K)" onClick={onEdit}>{PENCIL}</button>
      <button className="tb" title="Remove link" onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}>{UNLINK}</button>
    </div>
  )
}
