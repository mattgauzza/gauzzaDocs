// What the notification bell shows: comments and questions from agents and other people (unread until the person
// opens the bell), and a short history of what the person did (printed, exported), newest first. Kept in the app's
// data folder so it lasts between runs; only the last MAX entries are kept.
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from './paths'
import type { Activity } from '../shared/activity'

export type { Activity, ActivityKind } from '../shared/activity'

export const MAX = 200
const FILE = () => path.join(HOME, 'activity.json')

let cache: Activity[] | null = null

function load(): Activity[] {
  if (cache) return cache
  try {
    const v = JSON.parse(fs.readFileSync(FILE(), 'utf8'))
    cache = Array.isArray(v) ? v.filter(a => a && typeof a.id === 'string' && typeof a.file === 'string') : []
  } catch {
    cache = []
  }
  return cache
}

function store() {
  try {
    fs.mkdirSync(HOME, { recursive: true })
    const tmp = FILE() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(load()))
    fs.renameSync(tmp, FILE())
  } catch {
    /* the bell is a convenience: a failed write never stops the work it records */
  }
}

/** Every entry, newest first. */
export const listActivity = (): Activity[] => [...load()]

/** Adds an entry (newest first, oldest dropped past MAX). Their own actions come in read. */
export function addActivity(a: Omit<Activity, 'id' | 'at' | 'unread'> & { at?: number; unread?: boolean }): Activity {
  const entry: Activity = {
    id: Math.random().toString(36).slice(2, 10),
    at: a.at ?? Date.now(),
    kind: a.kind,
    file: path.resolve(a.file),
    ...(a.thread && { thread: a.thread }),
    by: a.by,
    text: a.text.replace(/\s+/g, ' ').trim().slice(0, 240),
    unread: a.unread ?? !['printed', 'exported'].includes(a.kind)
  }
  const list = load()
  list.unshift(entry)
  if (list.length > MAX) list.length = MAX
  store()
  return entry
}

/** Marks these entries read (all of them with no ids). Returns whether anything changed. */
export function markActivityRead(ids?: string[]): boolean {
  const want = ids && new Set(ids)
  let changed = false
  for (const a of load()) if (a.unread && (!want || want.has(a.id))) (a.unread = false, changed = true)
  if (changed) store()
  return changed
}

/** A thread was answered or resolved: its entries no longer wait on the person. */
export function markThreadRead(file: string, thread: string): boolean {
  const f = path.resolve(file).toLowerCase()
  let changed = false
  for (const a of load()) if (a.unread && a.thread === thread && a.file.toLowerCase() === f) (a.unread = false, changed = true)
  if (changed) store()
  return changed
}

/** Forgets every entry (the bell's Clear). */
export function clearActivity() {
  cache = []
  store()
}

/** For tests: read the file again. */
export const reloadActivity = () => void (cache = null)
