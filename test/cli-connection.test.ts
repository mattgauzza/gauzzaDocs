import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { build } from 'esbuild'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-connection-home-'))
const cliDir = fs.mkdtempSync(path.resolve('test', '.cli-connection-'))
const cli = path.join(cliDir, 'gdocs.mjs')
const file = path.join(home, 'Open.md')

before(async () => {
  await build({ entryPoints: ['src/cli/index.ts'], bundle: true, platform: 'node', format: 'esm', target: 'node22', packages: 'external', outfile: cli })
  fs.writeFileSync(file, '# Original\n')
})
after(() => {
  for (const dir of [home, cliDir]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function command(...args: string[]) {
  return new Promise<{ code: number | string; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [cli, ...args, '--json'], { env: { ...process.env, GAUZZADOCS_HOME: home }, timeout: 10_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code ?? 'killed' : 0, stdout, stderr })
    })
  })
}

async function startServer(serve: http.RequestListener) {
  const server = http.createServer(serve)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  fs.writeFileSync(path.join(home, 'server.json'), JSON.stringify({ port: (server.address() as { port: number }).port, token: 'fixture', pid: process.pid }))
  return async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
}

test('a live request whose response is lost never edits the disk or retries', async () => {
  let ops = 0
  const close = await startServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { method } = JSON.parse(body) as { method: string }
    if (method === 'op') ops++
    if (ops < 2) req.socket.destroy()
    else {
      // A reply can also be lost after the client receives its headers.
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"result":')
      setTimeout(() => res.destroy(), 50)
    }
  })
  try {
    const dropped = await command('append', file, 'default edit')
    assert.equal(dropped.code, 1)
    assert.match(dropped.stderr, /Lost connection to gauzzaDocs/)
    const truncated = await command('append', file, 'live edit', '--live')
    assert.equal(truncated.code, 1)
    assert.match(truncated.stderr, /Lost connection to gauzzaDocs/)
    assert.equal(ops, 2)
    assert.equal(fs.readFileSync(file, 'utf8'), '# Original\n')

    const offline = await command('append', file, 'explicit disk edit', '--offline')
    assert.equal(offline.code, 0, offline.stderr)
    assert.match(fs.readFileSync(file, 'utf8'), /explicit disk edit/)
    assert.equal(ops, 2)
  } finally {
    await close()
  }
  const absent = await command('append', file, 'app-absent disk edit')
  assert.equal(absent.code, 0, absent.stderr)
  assert.match(fs.readFileSync(file, 'utf8'), /app-absent disk edit/)
})

test('status distinguishes an unavailable bridge from a lost response and recovers on the next check', async () => {
  let drop = true
  const close = await startServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    if (JSON.parse(body).method === 'ping') res.end(JSON.stringify({ result: { ok: true } }))
    else if (drop) req.socket.destroy()
    else res.end(JSON.stringify({ result: [{ path: file, kind: 'doc' }] }))
  })
  try {
    const failed = await command('status')
    assert.equal(failed.code, 1)
    assert.match(failed.stderr, /Lost connection to gauzzaDocs/)
    drop = false
    const recovered = await command('status')
    assert.equal(recovered.code, 0, recovered.stderr)
    assert.deepEqual(JSON.parse(recovered.stdout), { running: true, ok: true, open: [{ path: file, kind: 'doc' }] })
  } finally {
    await close()
  }
  const absent = await command('status')
  assert.equal(absent.code, 0, absent.stderr)
  assert.deepEqual(JSON.parse(absent.stdout), { running: false, open: [] })
})

test('listen reports an unexpected stream end and preserves once and manual-disconnect exits', async () => {
  let event: Record<string, string> | undefined
  let reset = false
  let requests = 0
  const close = await startServer((req, res) => {
    if (req.url?.startsWith('/events')) {
      requests++
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': connected\n\n')
      if (reset) setTimeout(() => res.destroy(), 50)
      else res.end(event ? 'data: ' + JSON.stringify(event) + '\n\n' : undefined)
    } else res.end(JSON.stringify({ result: { ok: true } }))
  })
  try {
    const ended = await command('listen', file, '--no-catch-up')
    assert.equal(ended.code, 1)
    assert.match(ended.stderr, /Lost connection to gauzzaDocs/)
    reset = true
    const dropped = await command('listen', file, '--no-catch-up')
    assert.equal(dropped.code, 1)
    assert.match(dropped.stderr, /Lost connection to gauzzaDocs/)
    reset = false
    event = { type: 'edit', by: 'user', author: 'Writer' }
    const once = await command('listen', file, '--once', '--no-catch-up')
    assert.equal(once.code, 0, once.stderr)
    assert.deepEqual(JSON.parse(once.stdout), event)
    const settled = await command('listen', file, '--once', '--settle', '1', '--no-catch-up')
    assert.equal(settled.code, 0, settled.stderr)
    assert.deepEqual(JSON.parse(settled.stdout), event)
    event = { type: 'disconnected', reason: 'The person disconnected you.' }
    const cut = await command('listen', file, '--no-catch-up')
    assert.equal(cut.code, 3)
    assert.deepEqual(JSON.parse(cut.stdout), event)
    assert.equal(requests, 5)
  } finally {
    await close()
  }
})
