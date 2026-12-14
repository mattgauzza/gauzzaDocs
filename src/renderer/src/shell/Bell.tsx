import { useEffect, useRef, useState } from 'react'
import type { Activity } from '../../../shared/activity'
import { baseName } from '../../../shared/kinds'
import { api } from '../lib'
import { Icon } from './icons'

/** "just now", "5 min ago", "3 h ago", "yesterday", "Dec 2". */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, (now - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 172800) return 'yesterday'
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

const VERB: Record<Activity['kind'], string> = {
  ask: 'asked you',
  comment: 'commented',
  reply: 'replied',
  printed: 'You printed',
  exported: 'You exported'
}
const ICON: Record<Activity['kind'], string> = { ask: 'comment', comment: 'comment', reply: 'comment', printed: 'print', exported: 'download' }

/** The global activity list, kept current from main ('activity'). */
export function useActivity(): Activity[] {
  const [list, setList] = useState<Activity[]>([])
  useEffect(() => {
    const load = () => void api.activity().then(setList, () => {})
    load()
    return window.gd.on('activity', load)
  }, [])
  return list
}

/**
 * The bell at the top right: comments and questions from agents in any file (unread ones counted on it and on the
 * taskbar), and what the person printed and exported. Clicking an entry opens its file, and its comment.
 */
export function Bell(props: { list: Activity[]; onOpen(a: Activity): void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const unread = props.list.filter(a => a.unread).length
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc)
    // The title bar drags the window, and Windows keeps those clicks from the page: while the panel is open the
    // bar stops dragging, so a click on it reaches `away` and closes the panel.
    document.documentElement.classList.add('popover-open')
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc)
      document.documentElement.classList.remove('popover-open')
    }
  }, [open])
  return (
    <div className="bell" ref={box}>
      <button className={`strip-btn${open ? ' on' : ''}`} title={unread ? `Notifications: ${unread} new` : 'Notifications'} onClick={() => setOpen(o => !o)}>
        <Icon name="bell" size={18} />
        {unread > 0 && <span className="bell-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Notifications">
          <header>
            <span>Notifications</span>
            {unread > 0 && <button className="btn sm" onClick={() => void api.activityRead()}>Mark all read</button>}
            {props.list.length > 0 && !unread && <button className="btn sm" onClick={() => void api.activityClear()}>Clear</button>}
          </header>
          {!props.list.length && <p className="bell-empty">Nothing yet. Comments and questions from agents show up here, with what you print and export.</p>}
          <div className="bell-list">
            {props.list.map(a => (
              <button key={a.id} className={`bell-item${a.unread ? ' unread' : ''}${a.kind === 'ask' ? ' ask' : ''}`} onClick={() => {
                setOpen(false)
                if (a.unread) void api.activityRead([a.id])
                props.onOpen(a)
              }}>
                <span className="bell-icon"><Icon name={ICON[a.kind]} size={16} /></span>
                <span className="bell-body">
                  <span className="bell-line">
                    {a.by ? <><b>{a.by}</b> {VERB[a.kind]}</> : <b>{VERB[a.kind]}</b>}
                    {a.text && <span className="bell-text">: {a.text}</span>}
                  </span>
                  <span className="bell-meta">{baseName(a.file)} · {ago(a.at)}</span>
                </span>
                {a.unread && <span className="bell-dot" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
