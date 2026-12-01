import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { samePath } from '../core/paths'
import { kindOf } from '../shared/kinds'
import { isReadOp } from '../shared/ops/readOps'
import type { AgentOp } from '../shared/types'
import type { Rpc } from './server'

const RETENTION_MS = 15 * 60_000
const MAX_SESSIONS = 128
const MAX_ACK_BYTES = 64 * 1024
type Params = Record<string, unknown>
type Ack = { type: 'ack'; session: string; seq: number; result: unknown; resultOmitted?: boolean }
interface Session {
  file: string
  agent: string
  touched: number
  busy: boolean
  failed: boolean
  expiry?: NodeJS.Timeout
  last?: { seq: number; digest: string; ack: Promise<Buffer> }
}

function checkEdit(value: unknown, sub = false): asserts value is AgentOp {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof (value as AgentOp).op !== 'string')
    throw new Error('Each batch needs a design op.')
  const op = value as AgentOp
  if (isReadOp(op)) throw new Error('Design streams accept edits. Run read-only ops separately.')
  if (sub && op.op === 'save') throw new Error('Send save on its own line.')
  if (op.op === 'apply') {
    if (sub || !Array.isArray(op.ops)) throw new Error('An apply batch needs a list of individual edits.')
    for (const edit of op.ops) checkEdit(edit, true)
  }
}

/** Keep at most 8 MiB of serialized acknowledgements across all 128 sessions, even for very large editor results. */
function encodeAck(ack: Ack): Buffer {
  // Stop before stringify can materialize an enormous array of results (e.g. many style edits).
  // Each JSON value contributes at least one byte; property names and string contents add more.
  const over = Symbol('large result')
  let left = MAX_ACK_BYTES
  try {
    const full = JSON.stringify(ack, function (key, value) {
      left -= 1 + (Array.isArray(this) ? 0 : key.length) + (typeof value === 'string' ? value.length : 0)
      if (left < 0) throw over
      return value
    })
    if (Buffer.byteLength(full) <= MAX_ACK_BYTES) return Buffer.from(full)
  } catch (error) {
    if (error !== over) throw error
  }
  return Buffer.from(JSON.stringify({ ...ack, result: null, resultOmitted: true }))
}
const decodeAck = (bytes: Buffer): Ack => JSON.parse(bytes.toString('utf8'))

/** A session belongs to this bridge instance. An unknown ID can never create a session. */
export function createDesignStreams(rpc: Rpc) {
  const sessions = new Map<string, Session>()
  const who = (p: Params) => String((p.agent as { name?: string })?.name || 'Agent')
  function touch(id: string, s: Session) {
    s.touched = Date.now()
    if (!s.busy) {
      if (s.expiry) s.expiry.refresh()
      else s.expiry = setTimeout(() => sessions.delete(id), RETENTION_MS).unref()
    }
  }
  function find(p: Params) {
    const id = String(p.session)
    const s = sessions.get(id)
    if (!s || (!s.busy && Date.now() - s.touched >= RETENTION_MS)) {
      clearTimeout(s?.expiry)
      sessions.delete(id)
      throw new Error('Unknown or expired design stream. Inspect the design before starting a new stream.')
    }
    if (typeof p.path !== 'string' || !samePath(p.path, s.file) || who(p) !== s.agent)
      throw new Error('That design stream belongs to another file or agent.')
    touch(id, s)
    return s
  }
  return {
    async open(p: Params) {
      if (p.session !== undefined) {
        find(p)
        return { type: 'ready', session: String(p.session) }
      }
      if (typeof p.path !== 'string' || kindOf(p.path) !== 'design') throw new Error('A design stream needs a .gdesign file.')
      if (sessions.size >= MAX_SESSIONS) {
        const oldest = [...sessions].filter(([, s]) => !s.busy).sort((a, b) => a[1].touched - b[1].touched)[0]
        if (!oldest) throw new Error('All design streams are busy. Try again after a batch finishes.')
        clearTimeout(oldest[1].expiry)
        sessions.delete(oldest[0])
      }
      const session = randomUUID()
      const s: Session = { file: path.resolve(p.path), agent: who(p), touched: Date.now(), busy: true, failed: false }
      sessions.set(session, s)
      try {
        await rpc('open', { path: s.file, focus: p.focus !== false })
      } catch (error) {
        sessions.delete(session)
        throw error
      }
      s.busy = false
      touch(session, s)
      return { type: 'ready', session }
    },
    async batch(p: Params): Promise<Ack> {
      const s = find(p)
      const { seq, op } = p
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) throw new Error('Batch IDs start at 1.')
      checkEdit(op)
      const digest = createHash('sha256').update(JSON.stringify(op)).digest('hex')
      if (s.last?.seq === seq) {
        if (digest !== s.last.digest) throw new Error('This batch ID already carries a different op.')
        return decodeAck(await s.last.ack)
      }
      if (s.busy) throw new Error('The previous batch is still in flight.')
      if (s.failed) throw new Error('The previous batch failed. Inspect the design before starting a new stream.')
      const expected = (s.last?.seq ?? 0) + 1
      if (seq !== expected) throw new Error(`Expected ${expected} as the next batch ID; only the latest batch can be retried.`)

      // A retry can arrive before the renderer replies. Reserve the ID first and share that pending outcome.
      s.busy = true
      clearTimeout(s.expiry)
      s.expiry = undefined
      const session = String(p.session)
      const ack = Promise.resolve().then(async () => {
        try {
          const r = await rpc('op', { path: s.file, op, agent: { name: s.agent }, liveOnly: true }) as { result: unknown; live: boolean }
          if (!r?.live) throw new Error('The editor did not confirm a live edit.')
          return encodeAck({ type: 'ack', session, seq, result: r.result })
        } catch (error) {
          // Even a timeout can follow a commit. Keep the rejected outcome and forbid later batches.
          s.failed = true
          const message = String((error as Error)?.message || error)
          throw new Error(Buffer.from(message.slice(0, 4096)).toString('utf8'))
        } finally { s.busy = false; touch(session, s) }
      })
      s.last = { seq, digest, ack }
      return decodeAck(await ack)
    }
  }
}
