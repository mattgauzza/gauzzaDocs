import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { PassThrough } from 'node:stream'
import { promisify } from 'node:util'
import type { AgentOp } from '../src/shared/types'
import type { DesignFile } from '../src/shared/design/types'

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-design-stream-'))
process.env.GAUZZADOCS_HOME = project
const { createDesignStreams } = await import('../src/main/designStream')
const { streamDesign } = await import('../src/cli/designStream')
const { startBridge } = await import('../src/main/server')
after(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
const file = path.join(project, 'Stream.gdesign')
const agent = { name: 'Painter' }
const pathAndAgent = { path: file, agent }
const op = { op: 'add', type: 'ellipse' }

test('duplicate batch waits for the same commit; conflicting, skipped, stale and unknown IDs cannot write', async () => {
  let writes = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const streams = createDesignStreams(async method => {
    if (method === 'open') return null
    writes++
    await gate
    return { result: { id: 'layer' }, live: true }
  })
  const { session } = await streams.open(pathAndAgent)
  const batch = { ...pathAndAgent, session, seq: 1, op }
  const first = streams.batch(batch)
  const retry = streams.batch(batch)
  await assert.rejects(streams.batch({ ...batch, seq: 2 }), /in flight/)
  await assert.rejects(streams.batch({ ...batch, op: { op: 'delete' } }), /different/)
  await assert.rejects(streams.batch({ ...batch, path: file + '2' }), /belongs/)
  release()
  assert.deepEqual(await first, await retry)
  assert.deepEqual(await first, await streams.batch(batch))
  assert.equal(writes, 1)
  await assert.rejects(streams.batch({ ...batch, seq: 3 }), /expected 2/i)
  await streams.batch({ ...batch, seq: 2 })
  await assert.rejects(streams.batch(batch), /expected 3/i)
  const restarted = createDesignStreams(async () => { throw Error('unexpected write') })
  await assert.rejects(restarted.open({ ...pathAndAgent, session }), /unknown|expired/i)
  assert.equal(writes, 2)
})

test('reads inside or outside an edit batch are refused before any op runs', async () => {
  let writes = 0
  const streams = createDesignStreams(async method => {
    if (method === 'op') writes++
    return { result: { ok: true }, live: true }
  })
  const { session } = await streams.open(pathAndAgent)
  const batch = { ...pathAndAgent, session, seq: 1 }
  for (const read of [{ op: 'sampleDrawing' }, { op: 'export' }, { op: 'svg', get: true }, { op: 'brush', action: 'list' }]) {
    await assert.rejects(streams.batch({ ...batch, op: read }), /read-only/)
    await assert.rejects(streams.batch({ ...batch, op: { op: 'apply', ops: [op, read] } }), /read-only/)
  }
  await assert.rejects(streams.batch({ ...batch, op: { op: 'apply', ops: [{ op: 'save' }] } }), /own line/)
  assert.equal(writes, 0)
  await streams.batch({ ...batch, op: { op: 'save' } })
  assert.equal(writes, 1)
})

test('a large edit result returns a compact, repeatable success receipt and leaves the session usable', async () => {
  let writes = 0
  const streams = createDesignStreams(async method => {
    if (method === 'open') return null
    writes++
    return { result: writes === 1 ? { colors: ['目'.repeat(40_000)] } : { ok: true }, live: true }
  })
  const { session } = await streams.open(pathAndAgent)
  const batch = { ...pathAndAgent, session, seq: 1, op }
  const first = await streams.batch(batch)
  assert.deepEqual(first, { type: 'ack', session, seq: 1, result: null, resultOmitted: true })
  assert.deepEqual(await streams.batch(batch), first)
  assert.deepEqual((await streams.batch({ ...batch, seq: 2 })).result, { ok: true })
  assert.equal(writes, 2)
})

test('idle receipts expire, while an editor batch in flight keeps its ID through the entire commit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const streams = createDesignStreams(async method => {
    if (method === 'op') await gate
    return { result: { ok: true }, live: true }
  })
  const idle = await streams.open(pathAndAgent)
  const active = await streams.open(pathAndAgent)
  const batch = { ...pathAndAgent, session: active.session, seq: 1, op }
  const first = streams.batch(batch)
  t.mock.timers.tick(16 * 60_000)
  await assert.rejects(streams.open({ ...pathAndAgent, session: idle.session }), /expired/i)
  const concurrent = streams.batch(batch)
  release()
  assert.deepEqual(await concurrent, await first)
  t.mock.timers.tick(16 * 60_000)
  await assert.rejects(streams.batch(batch), /expired/i)
})

test('a renderer failure is retained and stops subsequent batches even when its effect is uncertain', async () => {
  let writes = 0
  const streams = createDesignStreams(async method => {
    if (method === 'open') return null
    writes++
    throw Error('window closed before answering')
  })
  const { session } = await streams.open(pathAndAgent)
  const batch = { ...pathAndAgent, session, seq: 1, op }
  await assert.rejects(streams.batch(batch), /window closed/)
  await assert.rejects(streams.batch(batch), /window closed/)
  await assert.rejects(streams.batch({ ...batch, seq: 2 }), /failed/)
  assert.equal(writes, 1)
})

test('open stdin receives the first editor acknowledgement before EOF, and resumes the last batch without writing twice', async () => {
  const commits: unknown[] = []
  const bridge = await startBridge(async (method, params) => {
    if (method === 'open') return { path: file }
    assert.equal(method, 'op')
    assert.equal(params.liveOnly, true)
    commits.push(params.op)
    return { live: true, result: { n: commits.length } }
  }, () => {})
  try {
    const input = new PassThrough()
    const events: Record<string, unknown>[] = []
    let firstAck!: () => void
    const ack = new Promise<void>(resolve => { firstAck = resolve })
    const running = streamDesign(file, input, { agent: agent.name }, async event => {
      events.push(event)
      if (event.seq === 1) firstAck()
    })
    input.write(JSON.stringify(op) + '\n')
    await ack
    assert.equal(input.writableEnded, false)
    const ops = [op, { op: 'delete', layer: 'old' }]
    input.end(JSON.stringify(ops) + '\n')
    await running
    const session = String(events[0].session)
    const replay = new PassThrough()
    replay.end(JSON.stringify(ops))
    await streamDesign(file, replay, { agent: agent.name, session, start: 2 }, async event => { events.push(event) })
    assert.deepEqual(commits, [op, { op: 'apply', ops }])
    assert.deepEqual(events.at(-1), events[2])
  } finally { bridge.close() }
})

test('real CLI reconnects after a committed reply is lost, preserves an intervening edit, and saves once', async () => {
  const { build } = await import('esbuild')
  const { newDesign } = await import('../src/shared/design/model')
  const { applyDesignOp } = await import('../src/shared/ops/design')
  const { readServer } = await import('../src/core/paths')
  const { readDesignZip, designZipBytes } = await import('../src/core/formats/design')
  const cliDir = fs.mkdtempSync(path.resolve('test', '.cli-stream-'))
  const cli = path.join(cliDir, 'gdocs.mjs')
  let design: DesignFile = { design: newDesign('logo'), assets: {} }
  const edit = async (input: AgentOp) => {
    const r = await applyDesignOp(design, input)
    if (r.file) design = r.file
    return r.result
  }
  let saves = 0
  const bridge = await startBridge(async (method, p) => {
    if (method === 'open') return { path: file }
    const op = p.op as AgentOp
    if (op.op !== 'save') return { result: await edit(op), live: true }
    fs.writeFileSync(file, await designZipBytes(design))
    saves++
    return { result: { ok: true }, live: true }
  }, () => {})
  const server = readServer()!
  const requests: (number | undefined)[] = []
  const sockets = new Set<unknown>()
  const proxy = http.createServer(async (req, res) => {
    sockets.add(req.socket)
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const { params } = JSON.parse(body.toString())
    requests.push(params.seq)
    const reply = await fetch(`http://127.0.0.1:${server.port}/rpc`, {
      method: 'POST', headers: { authorization: String(req.headers.authorization) }, body
    })
    const data = await reply.text()
    if (requests.length === 2) {
      // An unrelated edit lands after the first commit and before its retry.
      await edit({ op: 'add', type: 'rect', props: { name: 'Human edit' } })
      req.socket.destroy()
    } else res.writeHead(reply.status).end(data)
  })
  try {
    await build({ entryPoints: ['src/cli/index.ts'], bundle: true, platform: 'node', format: 'esm',
      target: 'node22', packages: 'external', outfile: cli, logLevel: 'silent' })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    const cliHome = fs.mkdtempSync(path.join(project, 'cli-'))
    fs.writeFileSync(path.join(cliHome, 'server.json'), JSON.stringify({ ...server, port: (proxy.address() as { port: number }).port }))
    const source = path.join(project, 'ops.ndjson')
    fs.writeFileSync(source, [JSON.stringify({ ...op, props: { name: 'Brush é' } }), JSON.stringify({ op: 'save' })].join('\n'))
    const r = await promisify(execFile)(process.execPath, [cli, 'design', 'stream', file, source, '--no-focus'], {
      env: { ...process.env, GAUZZADOCS_HOME: cliHome }
    })
    assert.deepEqual(r.stdout.trim().split('\n').map(line => JSON.parse(line).type), ['ready', 'ack', 'ack'])
    assert.deepEqual(requests, [undefined, 1, 1, 2])
    assert.equal(sockets.size, 2, 'one keep-alive socket before the drop and one after it')
    assert.equal(saves, 1)
    assert.deepEqual((await readDesignZip(fs.readFileSync(file))).design.artboards[0].layers.map(l => l.name), ['Brush é', 'Human edit'])
  } finally {
    proxy.close()
    bridge.close()
    fs.rmSync(cliDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
