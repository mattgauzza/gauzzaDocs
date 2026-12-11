import fs from 'node:fs'
import path from 'node:path'

/**
 * Files an open document links to (the sheets behind its charts, shared/sheet/docChart.ts): when one changes on disk
 * (a save in the app, an agent's `gdocs` edit, another program), `send` gets its path once things settle, and the
 * document draws its charts again. The window says which files it wants; each one's folder is watched rather than the
 * file, since saves replace the file (write then rename) and a watch on the file itself would stop at the first one.
 */
type Send = (file: string) => void

/**
 * A changed file is reported once it has been quiet this long, so a burst of saves (autosave after each pause in typing,
 * an agent's run of edits) redraws the document once, not once per save.
 */
export const QUIET_MS = 5000
/** ...but no later than this after the first change of a burst, so a long run of edits still shows as it goes. */
export const MAX_WAIT_MS = 20_000
const fold = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p)
const dirs = new Map<string, { w: fs.FSWatcher; files: Map<string, string>; timers: Map<string, NodeJS.Timeout>; since: Map<string, number> }>()

export function watchLinked(files: string[], send: Send, timing: { quietMs?: number; maxWaitMs?: number } = {}) {
  const quiet = timing.quietMs ?? QUIET_MS
  const maxWait = timing.maxWaitMs ?? MAX_WAIT_MS
  const want = new Map<string, Map<string, string>>() // folder -> folded name -> path
  for (const f of files) {
    if (typeof f !== 'string' || !f) continue
    const p = path.resolve(f)
    const d = fold(path.dirname(p))
    if (!want.has(d)) want.set(d, new Map())
    want.get(d)!.set(fold(path.basename(p)), p)
  }
  for (const [d, v] of dirs) {
    if (want.has(d)) continue
    v.w.close()
    for (const t of v.timers.values()) clearTimeout(t)
    dirs.delete(d)
  }
  for (const [d, names] of want) {
    const had = dirs.get(d)
    if (had) {
      had.files = names
      continue
    }
    const dir = path.dirname([...names.values()][0])
    try {
      const entry = { w: null as unknown as fs.FSWatcher, files: names, timers: new Map<string, NodeJS.Timeout>(), since: new Map<string, number>() }
      const fire = (file: string) => {
        clearTimeout(entry.timers.get(file))
        entry.timers.delete(file)
        entry.since.delete(file)
        send(file)
      }
      entry.w = fs.watch(dir, (_ev, name) => {
        const file = name ? entry.files.get(fold(String(name))) : undefined
        if (!file) return
        const now = Date.now()
        if (!entry.since.has(file)) entry.since.set(file, now)
        clearTimeout(entry.timers.get(file))
        const left = entry.since.get(file)! + maxWait - now
        entry.timers.set(file, setTimeout(() => fire(file), Math.max(0, Math.min(quiet, left))))
      })
      entry.w.on('error', () => {
        entry.w.close()
        dirs.delete(d)
      })
      dirs.set(d, entry)
    } catch { /* folder gone: the chart shows its stored picture, and the window asks again when it reopens */ }
  }
}

export const stopWatchingLinked = () => watchLinked([], () => {})
