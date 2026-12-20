import { useEffect, useRef, useState } from 'react'
import { stem } from '../../../shared/kinds'
import type { Artboard, BoardLink, DesignFile } from '../../../shared/design/types'
import { LINK_MOVED, boardAlone, boardHash, linkMove } from '../../../shared/ops/designLink'
import { sheetPathOf } from '../../../shared/sheet/docChart'
import type { AgentOp } from '../../../shared/types'
import { onFileChanged } from '../doc/sheetCharts'
import { api } from '../lib'

/** A link that needs the person: both sides changed, or the original can't be reached or written. */
export interface LinkTrouble { board: string; name: string; original: string; kind: 'ask' | 'lost' | 'failed'; message: string }

/** Where the design a link names is. */
export const linkedPath = (designPath: string, link: BoardLink): string => sheetPathOf(designPath, link.path)

interface Editor {
  path: string
  /** the design as it is now */
  now(): DesignFile
  /** finishes the text being typed */
  flush(): Promise<void>
  /** brings a change in, outside undo */
  pull(op: AgentOp): Promise<void>
  /** notes on the artboard's link what both sides show, outside undo */
  settle(board: string, link: BoardLink): Promise<void>
  say(message: string): void
}

/**
 * Keeps the design's linked artboards and their originals the same: changes in the original are brought in (when this
 * design opens or is switched to, and when the original is saved), and changes here are sent to it once editing pauses.
 * Reading and writing the original happens outside the editor's queue, so two designs linked to each other can't wait
 * on one another; every step checks that the side it changes is still as it was read.
 */
export function useBoardLinks(file: DesignFile, active: boolean, editor: Editor) {
  const [trouble, setTrouble] = useState<LinkTrouble[]>([])
  const live = useRef(editor)
  live.current = editor
  const ready = useRef(false)
  const gone = useRef(false)
  const running = useRef(new Map<string, boolean>())
  useEffect(() => {
    gone.current = false
    return () => void (gone.current = true)
  }, [])

  const report = (board: string, t: Omit<LinkTrouble, 'board'> | null) =>
    setTrouble(list => (t || list.some(x => x.board === board) ? [...list.filter(x => x.board !== board), ...(t ? [{ board, ...t }] : [])] : list))
  const find = (id: string): (Artboard & { link: BoardLink }) | null => {
    const b = live.current.now().design.artboards.find(a => a.id === id)
    return b?.link ? (b as Artboard & { link: BoardLink }) : null
  }

  const once = async (id: string, keep?: 'here' | 'there'): Promise<void> => {
    const e = live.current
    const link = find(id)?.link
    if (!link) return report(id, null)
    const original = linkedPath(e.path, link)
    const name = { name: link.name, original: stem(original) }
    let other: DesignFile | null
    try {
      other = (await api.linkedBoard(original, link.artboard)).file
    } catch {
      return report(id, { ...name, kind: 'lost', message: `${stem(original)} can't be opened.` })
    }
    if (!other) return report(id, { ...name, kind: 'lost', message: `${stem(original)} doesn't have ${link.name} any more.` })
    await e.flush()
    const board = find(id)
    if (gone.current || !board || board.link.path !== link.path || board.link.artboard !== link.artboard) return
    const there = boardHash(other.design, other.design.artboards[0])
    const here = boardHash(e.now().design, board)
    const move = keep && here !== there ? (keep === 'here' ? 'push' : 'pull') : linkMove(board.link, here, there)
    const named = { ...board.link, name: other.design.artboards[0].name }
    if (move === 'ask') return report(id, { ...name, kind: 'ask', message: `${link.name} was changed both here and in ${stem(original)}.` })
    if (move === 'none') {
      if (here === there) await e.settle(id, { ...named, here, there })
    } else if (move === 'push') {
      const { hash } = await api.linkedReceive(original, {
        op: 'link', action: 'receive', artboard: link.artboard, source: boardAlone(e.now(), board), expect: there, from: stem(e.path)
      })
      if (!gone.current) await e.settle(id, { ...named, here, there: hash })
    } else {
      await e.pull({ op: 'link', action: 'receive', artboard: id, source: other, expect: here, settle: true, from: stem(original) })
      e.say(`Updated ${board.name} from ${stem(original)}.`)
    }
    report(id, null)
  }

  const sync = async (id: string, keep?: 'here' | 'there'): Promise<void> => {
    if (!ready.current || gone.current) return
    // asked for while it runs: it looks once more when done
    if (running.current.has(id)) return void running.current.set(id, true)
    running.current.set(id, false)
    try {
      for (let tries = 0; ; tries++) {
        try {
          await once(id, keep)
          break
        } catch (error) {
          const message = (error as Error)?.message || String(error)
          if (message.includes(LINK_MOVED) && tries < 3) continue
          const link = find(id)?.link
          if (link && !gone.current) {
            const original = stem(linkedPath(live.current.path, link))
            report(id, { name: link.name, original, kind: 'failed', message: `${link.name} and the one in ${original} don't match: ${message}` })
          }
          break
        }
      }
    } finally {
      const again = running.current.get(id)
      running.current.delete(id)
      if (again) void sync(id)
    }
  }
  const syncAll = (path?: string) => {
    for (const b of live.current.now().design.artboards) if (b.link && (!path || linkedPath(live.current.path, b.link) === path)) void sync(b.id)
  }

  // the originals: any of them saved
  const paths = [...new Set(file.design.artboards.flatMap(b => (b.link ? [linkedPath(editor.path, b.link)] : [])))].sort()
  useEffect(() => {
    const stops = paths.map(p => onFileChanged(p, () => syncAll(p)))
    return () => stops.forEach(stop => stop())
  }, [paths.join('\n')])
  useEffect(() => {
    if (active) syncAll()
  }, [active, editor.path])
  // a change here: sent once editing pauses
  useEffect(() => {
    const linked = (id: string) => file.design.artboards.some(b => b.id === id && b.link)
    setTrouble(list => (list.every(t => linked(t.board)) ? list : list.filter(t => linked(t.board))))
    if (!file.design.artboards.some(b => b.link)) return
    const timer = window.setTimeout(() => {
      for (const b of file.design.artboards) if (b.link && boardHash(file.design, b) !== b.link.here) void sync(b.id)
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [file.design])

  return {
    trouble,
    sync,
    dismiss: (board: string) => report(board, null),
    /** The editor can take ops: the first look at every original. */
    start: () => {
      ready.current = true
      syncAll()
    }
  }
}
