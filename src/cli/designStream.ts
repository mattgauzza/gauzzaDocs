import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Command } from 'commander'
import { readServer, type ServerInfo } from '../core/paths'
import { kindOf } from '../shared/kinds'
import type { Ctx } from './common'

const MAX_LINE = 4 * 1024 * 1024
type Source = AsyncIterable<string | Buffer>
type Event = { type: string; session: string; seq?: number; result?: unknown }
interface Options { agent: string; session?: string; start?: number; focus?: boolean }

/** Reading stops at yield until the editor and stdout have acknowledged that input line. */
async function* lines(source: Source) {
  let pending: Buffer[] = []
  let bytes = 0
  for await (const chunk of source) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    for (let start = 0; start < buf.length;) {
      const lf = buf.indexOf(10, start)
      const part = buf.subarray(start, lf < 0 ? buf.length : lf)
      bytes += part.length
      if (bytes > MAX_LINE) throw new Error('A design stream line can hold at most 4 MiB.')
      pending.push(part)
      if (lf < 0) break
      yield Buffer.concat(pending, bytes).toString('utf8').trim()
      pending = []
      bytes = 0
      start = lf + 1
    }
  }
  if (bytes) yield Buffer.concat(pending, bytes).toString('utf8').trim()
}

class ConnectionError extends Error {}

/** A single keep-alive socket while busy. If it breaks, the same session and batch number are reused. */
function send(server: ServerInfo, pool: http.Agent, method: string, params: object): Promise<Event> {
  const body = Buffer.from(JSON.stringify({ method, params }))
  return new Promise((resolve, reject) => {
    const broken = (error: Error) => reject(new ConnectionError(error.message, { cause: error }))
    const req = http.request({
      host: '127.0.0.1', port: server.port, path: '/rpc', method: 'POST', agent: pool,
      headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json', 'content-length': body.length }
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', chunk => chunks.push(chunk))
      res.once('error', broken)
      res.once('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error(`The design stream bridge returned HTTP ${res.statusCode}.`)
          const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (reply.error) throw new Error(reply.error)
          resolve(reply.result)
        } catch (error) { reject(error) }
      })
    })
    req.once('error', broken)
    req.setTimeout(75_000, () => req.destroy(new Error('Timed out waiting for the design stream bridge.')))
    req.end(body)
  })
}

export async function streamDesign(file: string, source: Source, opts: Options, onEvent: (event: Event) => Promise<void>) {
  if (kindOf(file) !== 'design') throw new Error('A design stream needs a .gdesign file.')
  let seq = opts.start ?? 1
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error('--start must be a positive batch number.')
  if (opts.session && opts.start === undefined) throw new Error('Give --start with --session. Begin input at that batch.')
  if (!opts.session && seq !== 1) throw new Error('Give --session to resume an existing stream after batch 1.')
  const server = readServer()
  if (!server) throw new Error('Start gauzzaDocs to stream edits to its editor.')
  const target = { path: path.resolve(file), agent: { name: opts.agent } }
  const pool = new http.Agent({ keepAlive: true, maxSockets: 1 })
  try {
    const ready = await send(server, pool, 'designStreamOpen', { ...target, session: opts.session, focus: opts.focus })
    if (ready?.type !== 'ready' || !ready.session || (opts.session && ready.session !== opts.session))
      throw new Error('The bridge did not acknowledge the design stream session.')
    const { session } = ready
    await onEvent(ready)
    let lineNumber = 0
    try {
      for await (const line of lines(source)) {
        lineNumber++
        if (!line) continue
        let value: unknown
        try { value = JSON.parse(line) } catch { throw new Error(`Invalid JSON on input line ${lineNumber}.`) }
        if (Array.isArray(value) && !value.length) throw new Error(`Empty batch on input line ${lineNumber}.`)
        const op = Array.isArray(value) ? { op: 'apply', ops: value } : value
        if (!op || typeof op !== 'object' || typeof (op as { op?: unknown }).op !== 'string')
          throw new Error(`Input line ${lineNumber} needs a design op or an array of ops.`)
        const params = { ...target, session, seq, op }
        for (let attempt = 0; ; attempt++) {
          let ack: Event
          try {
            ack = await send(server, pool, 'designStreamBatch', params)
          } catch (error) {
            if (!(error instanceof ConnectionError) || attempt >= 2) throw error
            await delay(100 * (attempt + 1))
            continue
          }
          if (ack?.type !== 'ack' || ack.session !== session || ack.seq !== seq)
            throw new Error('The bridge returned a mismatched batch acknowledgement.')
          // Output errors never retry a mutation or silently consume the next line.
          await onEvent(ack)
          seq++
          break
        }
      }
    } catch (error) {
      throw new Error(`Stream ${session} stopped at batch ${seq}: ${(error as Error).message}`, { cause: error })
    }
  } finally { pool.destroy() }
}

export function registerDesignStream(d: Command, ctx: Ctx) {
  d.command('stream <file> [source]')
    .description('stream newline-delimited design ops into the running editor. Each JSON line is one op or an atomic array. Stdout emits a ready record then one JSON ack per batch')
    .option('--session <id>', 'resume a server-issued stream ID for this file and agent')
    .option('--start <n>', 'batch ID of the first supplied nonblank line (required when resuming)')
    .option('--no-focus', 'open the design without raising the app window')
    .addHelpText('after', [
      '', 'Pipe NDJSON on stdin (default or "-"), or pass a source file. Limit 4 MiB per line.',
      'One batch runs at a time. Each changing line is one undo step. Acknowledgements confirm editor application.',
      'Use ordinary design commands for reads. Results above 64 KiB return an ack with resultOmitted set to true.',
      'Send {"op":"save"} on its own line to confirm a disk save.',
      'After a broken connection, retry the identical last unacknowledged line with --session and --start, followed by the remaining input.',
      'The app retains the latest outcome per stream for 15 idle minutes, up to 128 sessions.',
      'After app restart or expiration, inspect the document before starting again.'
    ].join('\n'))
    .action(async (file: string, source: string | undefined, o) => {
      const fromStdin = !source || source === '-'
      if (fromStdin && process.stdin.isTTY) throw new Error('Pipe NDJSON on stdin or supply a source file.')
      // Create a file reader only after the handshake so an early open error cannot surface as an unhandled event.
      async function* input() {
        const stream = fromStdin ? process.stdin : fs.createReadStream(source!.replace(/^@/, ''))
        yield* stream
      }
      await streamDesign(file, input(), {
        agent: ctx.agent(), focus: o.focus !== false, session: o.session, start: o.start === undefined ? undefined : Number(o.start)
      }, event => new Promise<void>((resolve, reject) => {
        process.stdout.write(JSON.stringify(event) + '\n', error => error ? reject(error) : resolve())
      }))
    })
}
