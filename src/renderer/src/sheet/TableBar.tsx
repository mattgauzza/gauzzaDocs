import type { MouseEvent } from 'react'

export function Chevron() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m3.5 6 4.5 4.5L12.5 6" />
  </svg>
}

export function TableIcon() {
  return <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <rect x="2" y="2.5" width="14" height="13" rx="1.6" />
    <path d="M2 6.5h14M2 11h14M7 6.5v9" />
  </svg>
}

interface Props {
  name: string
  range: string
  left: number
  top: number
  width: number
  menu: (e: MouseEvent) => void
  views: (e: MouseEvent) => void
}

export function TableBar({ name, range, left, top, width, menu, views }: Props) {
  return (
    <div className="sg-table-bar" style={{ top, left, maxWidth: width }} onMouseDown={e => e.stopPropagation()}>
      <button className="sg-table-name" title={name + ' · ' + range} aria-label={'Table menu for ' + name} aria-haspopup="menu" onClick={menu}>
        <span>{name}</span><Chevron />
      </button>
      {width > 90 && <button className="sg-table-views" title={'Views for ' + name} aria-haspopup="menu" onClick={views}><TableIcon /></button>}
    </div>
  )
}
