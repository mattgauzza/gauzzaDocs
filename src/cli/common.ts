import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { Command } from 'commander'
import { runOffline } from '../core/ops'
import { readServer, samePath } from '../core/paths'
import { describeOps } from '../shared/history/describe'
import { isPicture, kindOf } from '../shared/kinds'
import { isReadOp } from '../shared/ops/readOps'
import { VIDEO_RPC_TIMEOUT_MS, videoTimeoutError } from '../shared/design/videoExport'
import type { AgentOp } from '../shared/types'

export const lostConnection = (cause?: unknown) => new Error('Lost connection to gauzzaDocs.', { cause })

/** A refused connection never delivered the HTTP request to the app. */
export const connectionRefused = (error: unknown) =>
  (error as { cause?: NodeJS.ErrnoException })?.cause?.code === 'ECONNREFUSED'

/** Talks to the running app over the live-edit bridge. Returns null when the app is not running. */
export async function call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const s = readServer()
  if (!s) return null
  let res: Response
  try {
    res = await fetch(`http://127.0.0.1:${s.port}/rpc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params })
    })
  } catch (error) {
    if (connectionRefused(error)) return null
    // An interrupted request may already have run in the app. Its caller must not replay it on disk.
    throw lostConnection(error)
  }
  if (res.status === 401) throw new Error('The app refused the request (token mismatch). Restart gauzzaDocs.')
  const text = await res.text().catch(error => { throw lostConnection(error) })
  const body = JSON.parse(text) as { result?: unknown; error?: string }
  if (body.error) throw new Error(body.error)
  return body.result
}

/** Video keeps the connection open until the app has finished, including exports over fetch's header deadline. */
export async function callVideoExport(
  params: Record<string, unknown>, signal = AbortSignal.timeout(VIDEO_RPC_TIMEOUT_MS)
): Promise<unknown> {
  try {
    return await callLong('designExport', params, signal)
  } catch (error) {
    if (signal.aborted) throw videoTimeoutError()
    throw error
  }
}

/**
 * call() for a request that may take longer than fetch waits for an answer (five minutes): a video export, or the
 * print dialog the person is still looking at. Returns null when the app is not running.
 */
export async function callLong(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const server = readServer()
  if (!server) return null
  const body = JSON.stringify({ method, params })
  try {
    return await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: server.port, method: 'POST', path: '/rpc', signal,
        headers: {
          authorization: `Bearer ${server.token}`, 'content-type': 'application/json',
          'content-length': Buffer.byteLength(body)
        }
      }, res => {
        res.setEncoding('utf8')
        let data = ''
        res.on('data', chunk => { data += chunk })
        res.once('error', reject)
        res.once('end', () => {
          try {
            if (res.statusCode === 401) throw new Error('The app refused the request (token mismatch). Restart gauzzaDocs.')
            const reply = JSON.parse(data) as { result?: unknown; error?: string }
            if (reply.error) throw new Error(reply.error)
            resolve(reply.result)
          } catch (error) {
            reject(error)
          }
        })
      })
      req.once('error', reject)
      req.end(body)
    })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') return null
    throw error
  }
}

export const appRunning = async () => (await call('ping')) !== null

/**
 * How to start the app: $GDOCS_APP (its program file, or a source checkout whose built app runs under its own
 * Electron), else the program running this CLI (the installed gdocs runs as gauzzaDocs.exe with
 * ELECTRON_RUN_AS_NODE), else the usual install folder. null when none is there.
 */
export function appLauncher(): { exe: string; args: string[] } | null {
  const given = process.env.GDOCS_APP
  if (given && fs.existsSync(given) && fs.statSync(given).isDirectory()) {
    const electron = path.join(given, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
    return fs.existsSync(electron) ? { exe: electron, args: [path.resolve(given)] } : null
  }
  const local = process.env.LOCALAPPDATA
  const candidates = [
    given,
    process.env.ELECTRON_RUN_AS_NODE && /gauzzadocs/i.test(path.basename(process.execPath)) ? process.execPath : undefined,
    process.platform === 'win32' && local ? path.join(local, 'Programs', 'gauzzadocs', 'gauzzaDocs.exe') : undefined,
    process.platform === 'darwin' ? '/Applications/gauzzaDocs.app/Contents/MacOS/gauzzaDocs' : undefined
  ]
  const exe = candidates.find((c): c is string => !!c && fs.existsSync(c))
  return exe ? { exe, args: [] } : null
}

/**
 * Starts the app if it isn't running and waits until it answers (up to `timeoutMs`). Commands that need the app,
 * such as open, print and --live, call this, so an agent never has to ask the person to start it.
 */
export async function ensureApp(timeoutMs = 30_000): Promise<void> {
  // only a plainly absent app is started: a bridge that answered badly is left for the real request to report
  if ((await call('ping').catch(() => 'unsure')) !== null) return
  const launcher = appLauncher()
  if (!launcher) throw new Error('gauzzaDocs is not running and could not be found to start. Set GDOCS_APP to its program file.')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE // or the app would start as plain Node
  const child = spawn(launcher.exe, launcher.args, { detached: true, stdio: 'ignore', env, windowsHide: false })
  child.unref()
  if (process.stderr.isTTY) process.stderr.write('(starting gauzzaDocs)\n')
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    await new Promise(r => setTimeout(r, 300))
    if (await appRunning().catch(() => false)) return
  }
  throw new Error(`Started gauzzaDocs (${launcher.exe}) but it did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)
}

/**
 * All of standard input, as text. A pipe can be non-blocking (Linux CI, some shells): a read before the writer has
 * caught up then fails with EAGAIN instead of waiting, which fs.readFileSync(0) passes on as an error. This waits a
 * moment and reads again, until the end. Windows reports a closed pipe as EOF.
 */
export function readStdin(): string {
  const chunks: Buffer[] = []
  const buf = Buffer.alloc(64 * 1024)
  const nap = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    let n: number
    try {
      n = fs.readSync(0, buf, 0, buf.length, null)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (code === 'EAGAIN') {
        Atomics.wait(nap, 0, 0, 5)
        continue
      }
      if (code === 'EOF') break
      throw e
    }
    if (n === 0) break
    chunks.push(Buffer.from(buf.subarray(0, n)))
  }
  return Buffer.concat(chunks).toString('utf8')
}

export interface RunOpts { live?: boolean; offline?: boolean; agent?: string; focus?: boolean }

export const OPEN_IN_APP = 'This design is open in gauzzaDocs. Edit it there, or close it first.'

// RENDER_NEEDS_APP: what drawing a design to pixels (PNG export, gdocs look, thumbnails) says when the app isn't running
export { RENDER_NEEDS_APP } from '../core/design/export'

/**
 * A design open in the app takes every op in its editor: one made on disk would land under the editor's undo history,
 * and the app would never reload it. With the app not running, editing on disk is fine.
 */
export async function refuseOpenDesign(p: string): Promise<void> {
  if (kindOf(p) !== 'design') return
  let open: boolean
  try {
    open = !!((await call('isOpen', { path: p })) as { open?: boolean } | null)?.open
  } catch (e) {
    // an app from before isOpen: its tab list says the same
    if (!/^Unknown method/.test((e as Error).message)) throw e
    const tabs = (await call('list')) as { path: string }[] | null
    open = !!tabs?.some(t => samePath(t.path, p))
  }
  if (open) throw new Error(OPEN_IN_APP)
}

/**
 * Runs an op on a file: in the app when it is running and the file is open there (or --live asks to open it),
 * otherwise directly on disk. Returns the op's result and whether it ran live.
 */
export async function runOp(file: string, op: AgentOp, opts: RunOpts = {}): Promise<{ result: unknown; live: boolean }> {
  const p = path.resolve(file)
  if (!fs.existsSync(p)) throw new Error(`No such file: ${p}`)
  if (opts.offline) await refuseOpenDesign(p)
  else {
    // a picture's edit is saved by drawing it, which only the app can do: start it rather than fail on disk
    if (opts.live || (isPicture(p) && !isReadOp(op) && !op.dryRun)) await ensureApp()
    const r = (await call('op', {
      path: p,
      op,
      live: !!opts.live,
      focus: opts.focus !== false,
      agent: { name: opts.agent || process.env.GDOCS_AGENT || 'Agent' }
    })) as { result: unknown; live: boolean } | null
    if (r) return r
    if (opts.live) throw new Error('gauzzaDocs stopped answering. Run it again, or drop --live to edit the file on disk.')
  }
  // The version this edit keeps is credited to the agent, with the same wording the app uses.
  const by = opts.agent || process.env.GDOCS_AGENT || 'Agent'
  return { result: await runOffline(p, op, { authors: [{ name: by, by: 'agent' }], summary: describeOps([op], kindOf(p)) }), live: false }
}

export interface Ctx {
  json: () => boolean
  out: (data: unknown, human: () => string) => void
  run: (file: string, op: AgentOp, cmdOpts?: Record<string, unknown>) => Promise<unknown>
  /** Reads a value that may be "-" (standard input) or "@file" (contents of a file). */
  input: (v: string | undefined) => string
  /** Who is running the command, for the app: --agent, else GDOCS_AGENT, else "Agent". */
  agent: () => string
}

/** Options every editing command takes. */
export const liveOptions = (c: Command) =>
  c
    .option('--live', 'open the file in the app (if not already) and edit it there, so you can watch')
    .option('--offline', 'edit the file on disk even if it is open in the app')
    .option('--no-focus', 'with --live, do not bring the window to the front')
