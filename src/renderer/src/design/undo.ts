import { DELTAS } from '../../../shared/design/draft'
import type { Design, DesignFile } from '../../../shared/design/types'

/** Whether the focused control owns its keyboard input. */
export function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''))
}

/** A closed select inside the editor can undo its committed change through design history. */
export function historyShortcut(
  e: Pick<KeyboardEvent, 'key' | 'target' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  editor: Pick<HTMLElement, 'contains'> | null
): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null
  const key = e.key.toLowerCase()
  if (key !== 'z' && key !== 'y') return null
  const target = e.target as HTMLElement | null
  if (typing(target)) {
    if (target?.tagName !== 'SELECT' || !editor?.contains(target) || target.matches(':open')) return null
  }
  return key === 'z' && !e.shiftKey ? 'undo' : 'redo'
}

/**
 * Bytes an object takes with all it holds, by object (designs are never changed in place: every change makes a new
 * one), kept for arrays and objects with an id (layers, artboards), so a new design is weighed by what changed.
 */
const weights = new WeakMap<object, number>()

/**
 * About how many bytes a design's objects take: 2 per string character, 8 per number (or boolean), 48 per object or
 * array. Assets aren't counted (undo steps share them). What an edit left alone is the same object, and its weight is
 * remembered; a layer list an edit made is weighed from the one it replaced (draft DELTAS).
 */
export function designWeight(d: Design): number {
  return weigh(d)
}

function weigh(v: unknown): number {
  if (typeof v === 'string') return 2 * v.length
  if (typeof v === 'number' || typeof v === 'boolean') return 8
  if (!v || typeof v !== 'object') return 0
  const known = weights.get(v)
  if (known !== undefined) return known
  let bytes = 48
  const delta = Array.isArray(v) ? DELTAS.get(v) : undefined
  const base = delta?.base.deref()
  if (delta && base && weights.has(base)) {
    bytes = weights.get(base)!
    for (const x of delta.removed) bytes -= weigh(x)
    for (const x of delta.added) bytes += weigh(x)
  } else if (Array.isArray(v)) for (const x of v) bytes += weigh(x)
  else for (const k of Object.keys(v)) bytes += weigh((v as Record<string, unknown>)[k])
  if (Array.isArray(v) || typeof (v as { id?: unknown }).id === 'string' || 'artboards' in v) weights.set(v, bytes)
  return bytes
}

/** Undo steps kept: at most `most` and about `budget` bytes of designs, the oldest dropped first, the newest always kept. */
export function trimUndo<T extends { file: DesignFile }>(steps: T[], most = 100, budget = 256 * 1024 * 1024): T[] {
  let keep = 0
  let total = 0
  for (let i = steps.length - 1; i >= 0 && keep < most; i--) {
    total += designWeight(steps[i].file.design)
    if (keep > 0 && total > budget) break
    keep++
  }
  return keep >= steps.length ? steps : steps.slice(steps.length - keep)
}

/** Changes of one kind (a run of arrow nudges, a color being picked) closer together than this are one undo step. */
export const MERGE_MS = 1000
/** The last change a following one of the same kind may join: its merge key and when it was made. */
export interface LastChange { key: string; at: number }

/**
 * Whether a change joins the undo step before it rather than making its own: only when it has a merge key, there's a
 * step before, and the last change (which an undo or redo clears) had the same key less than MERGE_MS ago.
 */
export function joinsStep(last: LastChange | null, merge: string | undefined, now: number, hasStep: boolean): boolean {
  return !!merge && hasStep && last?.key === merge && now - last.at < MERGE_MS
}

/**
 * The properties panel's preview on the canvas, held where the newest is always read, never as a value a past render
 * captured (a stop's last frame can be shown and released before the editor renders it). `show` sets it (null clears
 * it); `sending`, called as the set goes out, gives what clears it once the set is in, unless a newer preview was
 * shown meanwhile. `onChange` hears every change, to draw it.
 */
export function previewSlot<T>(onChange: (v: T | null) => void): { readonly current: T | null; show(v: T | null): void; sending(): () => void } {
  let current: T | null = null
  const set = (v: T | null) => {
    current = v
    onChange(v)
  }
  return {
    get current() {
      return current
    },
    show: set,
    sending() {
      const sent = current
      return () => {
        if (sent !== null && current === sent) set(null)
      }
    }
  }
}

/**
 * A queue that runs jobs one at a time, in the order given: each starts once the one before has settled. The design
 * editor's ops, undo and redo all go through one, so an undo always comes after the commits asked for before it.
 */
export function serial(): <T>(job: () => T | Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(job: () => T | Promise<T>): Promise<T> => {
    const run = tail.then(job)
    tail = run.then(() => {}, () => {})
    return run
  }
}
