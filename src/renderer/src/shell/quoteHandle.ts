/**
 * A grip at one end of a picked comment's text. Dragging it makes the comment cover more or less; Escape puts it back.
 * The editor says where a point is in its text, shows the range while it moves, and saves it at the end.
 */
export interface QuoteDrag {
  posAt(x: number, y: number): number | null
  scroller: HTMLElement | null
  move(pos: number): void
  end(commit: boolean): void
}

export function quoteHandle(side: 'start' | 'end', drag: () => QuoteDrag, color?: string): HTMLElement {
  const el = document.createElement('span')
  el.className = `quote-handle ${side}`
  el.contentEditable = 'false'
  el.title = 'Drag to change what this comment covers'
  if (color) el.style.setProperty('--cmc', color)
  el.addEventListener('mousedown', e => e.preventDefault())
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const d = drag()
    // The grip hangs off its line: aim at the line itself, not the pointer.
    const box = el.getBoundingClientRect()
    const dy = e.clientY - (box.top + box.height / 2)
    const onMove = (m: PointerEvent) => {
      const s = d.scroller?.getBoundingClientRect()
      if (s && m.clientY < s.top + 30) d.scroller!.scrollTop -= 24
      else if (s && m.clientY > s.bottom - 30) d.scroller!.scrollTop += 24
      const pos = d.posAt(m.clientX, m.clientY - dy)
      if (pos !== null) d.move(pos)
    }
    const finish = (commit: boolean) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('keydown', onKey, true)
      document.body.classList.remove('quote-dragging')
      d.end(commit)
    }
    const onUp = () => finish(true)
    const onCancel = () => finish(false)
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== 'Escape') return
      k.preventDefault()
      k.stopPropagation()
      finish(false)
    }
    document.body.classList.add('quote-dragging')
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
  })
  return el
}
