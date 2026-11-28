// Diagram layout with ELK (the Eclipse Layout Kernel), in node only. ELK's bundle runs generated code that the
// window's content security policy (no unsafe-eval) refuses, so the window never loads it: the design ops get it
// through `services.layout`, and the window asks the worker for a layout.
//
// ELK lays a graph out in one long synchronous run, so it gets a thread of its own (a worker_threads Worker): the
// thread that asked (the file jobs worker, or a gdocs process) keeps answering meanwhile, and a layout that runs too
// long is stopped by ending that thread.
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import type { ElkGraph } from '../../shared/design/types'

/**
 * `load` run the first time it's needed and its result kept, except that a failed load is forgotten, so the next call
 * tries again rather than failing for the life of the process.
 */
export function onceRetrying<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | null = null
  return () => {
    if (kept) return kept
    const p = load()
    kept = p
    p.catch(() => {
      if (kept === p) kept = null
    })
    return p
  }
}

/**
 * How long one layout may run before its thread is ended (30 s), and how long the thread waits for the next layout
 * before it ends itself (60 s). Tests shorten them.
 */
export const layoutTiming = { limitMs: 30_000, idleMs: 60_000 }

export const LAYOUT_TOO_LONG = 'Laying out this diagram took over 30 seconds, so it was stopped.'

/**
 * What the layout thread runs: ELK from the path it's given (resolved here, where this module is, so it's found
 * whatever the working folder is: in the app's folder, the gdocs install or the repo), laying out each graph it's sent
 * and sending back the result or the error, by id.
 */
const THREAD = `
const { parentPort, workerData } = require('node:worker_threads')
const loaded = require(workerData.elk)
const ELK = loaded && loaded.default ? loaded.default : loaded
const elk = new ELK()
parentPort.on('message', ({ id, graph }) => {
  elk.layout(graph).then(
    graph => parentPort.postMessage({ id, graph }),
    e => parentPort.postMessage({ id, error: e && e.message ? String(e.message) : String(e) })
  )
})
`

/** Where elkjs's bundle is, from this module (the app's out/main, the CLI's dist, the tests' build or src). */
function elkPath(): string {
  return createRequire(import.meta.url).resolve('elkjs/lib/elk.bundled.js')
}

interface Job { graph: ElkGraph; resolve: (g: ElkGraph) => void; reject: (e: Error) => void }

let thread: Worker | null = null
let idle: ReturnType<typeof setTimeout> | null = null
/** Layouts waiting, the first one running: the thread lays out one graph at a time, so each is timed on its own. */
const queue: Job[] = []
let nextId = 0
let running: { id: number; timer: ReturnType<typeof setTimeout> } | null = null

/** Ends the thread (it's started again for the next layout). */
function stop(): void {
  if (idle) clearTimeout(idle)
  idle = null
  const t = thread
  thread = null
  if (t) void t.terminate()
}

/** The layout thread, started when it's first needed; an error or exit fails the layout running and drops it. */
function started(): Worker {
  if (thread) return thread
  const t = new Worker(THREAD, { eval: true, workerData: { elk: elkPath() } })
  const fail = (e: Error): void => {
    if (thread !== t) return
    thread = null
    finish(job => job.reject(e))
  }
  t.on('message', (m: { id: number; graph?: ElkGraph; error?: string }) => {
    if (thread !== t || !running || m.id !== running.id) return
    finish(job => (m.error !== undefined ? job.reject(new Error(m.error)) : job.resolve(m.graph!)))
  })
  t.on('error', fail)
  t.on('exit', code => fail(new Error(`ELK stopped (exit code ${code}).`)))
  thread = t
  return t
}

/** Settles the layout running and starts the next, or lets the thread go idle. */
function finish(settle: (job: Job) => void): void {
  if (running) {
    clearTimeout(running.timer)
    running = null
    const job = queue.shift()
    if (job) settle(job)
  }
  pump()
}

function pump(): void {
  if (running) return
  const job = queue[0]
  if (!job) {
    // nothing to do: the thread doesn't keep the process alive, and ends itself after a while
    if (thread) {
      thread.unref()
      if (idle) clearTimeout(idle)
      idle = setTimeout(stop, layoutTiming.idleMs)
      idle.unref?.()
    }
    return
  }
  if (idle) clearTimeout(idle)
  idle = null
  let t: Worker
  try {
    t = started()
  } catch (e) {
    queue.shift()
    job.reject(e instanceof Error ? e : new Error(String(e)))
    pump()
    return
  }
  t.ref()
  const id = ++nextId
  const timer = setTimeout(() => {
    if (!running || running.id !== id) return
    stop()
    finish(j => j.reject(new Error(LAYOUT_TOO_LONG)))
  }, layoutTiming.limitMs)
  running = { id, timer }
  t.postMessage({ id, graph: job.graph })
}

/**
 * What every diagram is laid out with, whatever the graph says: the layered algorithm across boxes and what they
 * hold (INCLUDE_CHILDREN, so a link between two boxes is routed with both), orthogonal routes, and every position
 * and route point on the root's terms, which applyLayout turns into artboard coordinates by adding one offset.
 */
const FIXED: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.shapeCoords': 'ROOT',
  'elk.json.edgeCoords': 'ROOT'
}

/**
 * Lays out a diagram's graph (diagramGraph makes it from a spec: sizes, direction and spacing are its own layout
 * options) and returns a laid-out copy: every node with x and y, every box sized, and every edge with its sections.
 * ELK runs on its own thread, started on first use (again after one that failed or was stopped) and ended after 60 s
 * with nothing to lay out. A layout over 30 s ends the thread and fails with LAYOUT_TOO_LONG. The graph given is
 * left as it was.
 */
export function layoutDiagram(graph: ElkGraph): Promise<ElkGraph> {
  const copy = structuredClone(graph)
  copy.layoutOptions = { ...copy.layoutOptions, ...FIXED }
  return new Promise<ElkGraph>((resolve, reject) => {
    queue.push({ graph: copy, resolve, reject })
    pump()
  })
}
