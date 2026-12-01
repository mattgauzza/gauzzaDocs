// Run after npm run build. Uses a fresh app profile and a throwaway design.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import electron from 'electron'

const count = Number(process.argv[2] ?? 5000)
const batchSize = Number(process.argv[3] ?? 20)
assert(Number.isSafeInteger(count) && count > 0 && count <= 10000)
assert(Number.isSafeInteger(batchSize) && batchSize > 0 && batchSize <= 250)
const brush = process.argv[4] ?? 'plain'
assert(['plain', 'bristle', 'soft-edge'].includes(brush))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-stroke-bench-'))
const env = { ...process.env, GAUZZADOCS_HOME: dir }
const profile = path.join(dir, 'profile')
const target = path.join(dir, 'Study.gdesign')
const cli = path.resolve('dist/cli.mjs')
fs.writeFileSync(path.join(dir, 'welcomed'), 'bench')
fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ docsDir: dir, autosave: true }))
const launch = (...args) => execFileSync(process.execPath, [cli, ...args], { env, windowsHide: true, encoding: 'utf8' })
launch('new', 'design', 'Study', '--size', '600x600', '--dir', dir, '--no-open')
const app = spawn(electron, ['.', '--user-data-dir=' + profile, '--remote-debugging-port=0',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  { env, windowsHide: true, stdio: 'ignore' })
let socket, stream
async function until(fn) {
  const end = Date.now() + 30000
  while (Date.now() < end) {
    if (app.exitCode !== null) throw new Error('Benchmark editor exited early')
    const value = await fn()
    if (value) return value
    await delay(75)
  }
  throw new Error('Benchmark editor did not become ready')
}
try {
  const server = await until(() => {
    try { const s = JSON.parse(fs.readFileSync(path.join(dir, 'server.json'), 'utf8')); return s.pid === app.pid && s }
    catch { return null }
  })
  const rpc = async (method, params) => {
    const res = await fetch('http://127.0.0.1:' + server.port + '/rpc', { method: 'POST',
      headers: { authorization: 'Bearer ' + server.token, 'content-type': 'application/json' }, body: JSON.stringify({ method, params }) })
    const reply = await res.json()
    if (reply.error) throw new Error(reply.error)
    return reply.result
  }
  const devPort = await until(() => {
    try {return Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0])} catch {return null}
  })
  const targetPage = await until(async () => (await (await fetch('http://127.0.0.1:' + devPort + '/json/list')).json())
    .find(p => p.type === 'page' && p.url.includes('index.html') && !p.url.includes('#look')))
  socket = new WebSocket(targetPage.webSocketDebuggerUrl)
  await once(socket, 'open')
  let n = 0
  async function evaluate(expression) {
    const id = ++n
    const result = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { socket.removeEventListener('message', receive); reject(new Error('Timed out inspecting editor')) }, 30000)
      function receive(event) {
        const msg = JSON.parse(event.data)
        if (msg.id !== id) return
        socket.removeEventListener('message', receive)
        clearTimeout(timeout)
        if (msg.error || msg.result.exceptionDetails) reject(new Error('Could not inspect the artboard'))
        else resolve(msg.result.result.value)
      }
      socket.addEventListener('message', receive)
    })
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
    return result
  }
  async function visibleAfterPaint(index) {
    const selector = JSON.stringify(`.de-board [data-name="Stroke ${index}"]`)
    await until(() => evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() =>
      resolve(!!document.querySelector(${selector})))) )`))
  }
  const first = performance.now()
  stream = spawn(process.execPath, [cli, 'design', 'stream', target, '--agent', 'Bench'], {
    env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']
  })
  const lines = createInterface({ input: stream.stdout })[Symbol.asyncIterator]()
  async function receive() {
    const { value, done } = await lines.next()
    if (done) throw new Error('Stream ended before acknowledging the batch')
    return JSON.parse(value)
  }
  assert.equal((await receive()).type, 'ready')
  let seq = 0
  async function send(op) {
    stream.stdin.write(JSON.stringify(op) + '\n')
    const ack = await receive()
    assert.equal(ack.seq, ++seq)
    return ack.result
  }
  await send({ op: 'add', type: 'group', props: { name: 'Strokes' } })
  const times = []
  const palette = ['#d17852', '#ab543b', '#355b63']
  for (let offset = 0; offset < count; offset += batchSize) {
    const end = Math.min(count, offset + batchSize)
    const ops = []
    for (let i = offset; i < end; i++) {
      const props = {
        name: 'Stroke ' + i, x: (i * 37) % 575, y: (i * 61) % 575, w: 18, h: 10,
        d: 'M0 9 Q8 0 18 7', fill: 'none', stroke: palette[i % 3], strokeWidth: 3, cap: 'round'
      }
      if (brush !== 'plain') props.brush = brush
      ops.push({ op: 'add', type: 'path', parent: 'Strokes', props })
    }
    const start = performance.now()
    await send(ops)
    times.push(performance.now() - start)
    if (!offset || end === count) {
      await visibleAfterPaint(end - 1)
      console.log(`${end} paths visible; ${Math.round(performance.now() - first)} ms from stream launch`)
    }
  }
  const editStart = performance.now()
  await send({ op: 'set', layer: 'Strokes/Stroke 0', props: { stroke: '#123456' } })
  const editMs = Math.round(performance.now() - editStart)
  const saveStart = performance.now()
  await send({ op: 'save' })
  const saveMs = Math.round(performance.now() - saveStart)
  const exited = once(stream, 'exit')
  stream.stdin.end()
  assert.equal((await exited)[0], 0)
  await rpc('close', { path: target })
  const reopenStart = performance.now()
  await rpc('open', { path: target })
  await visibleAfterPaint(count - 1)
  const reopenMs = Math.round(performance.now() - reopenStart)
  const { result } = await rpc('op', { path: target, op: { op: 'info' } })
  assert.equal(result.layers, count + 1)
  const stroke = await evaluate(`document.querySelector('.de-board [data-name="Stroke 0"]').outerHTML`)
  assert.ok(stroke.includes('#123456'), 'the edited stroke color survived reopening')
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({
    paths: count, brush, batchSize, batches: times.length,
    ackMedianMs: Math.round(times[Math.floor(times.length / 2)]),
    ackP95Ms: Math.round(times[Math.ceil(0.95 * times.length) - 1]),
    editMs, saveMs, reopenMs, fileBytes: fs.statSync(target).size
  }))
  // Compare a crop including antialiased ink to the same native pixels in the exported PNG.
  const area = { x: 0, y: 0, width: 20, height: 12 }
  const crop = await rpc('designSample', { path: target, ...area })
  const png = path.join(dir, 'benchmark.png')
  launch('design', 'export', target, '--format', 'png', '--out', png)
  const url = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64')
  const expected = await evaluate(`(async () => {
    const img = new Image()
    img.src = ${JSON.stringify(url)}
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    return [...ctx.getImageData(0, 0, ${area.width}, ${area.height}).data]
  })()`)
  assert.deepEqual(Buffer.from(crop.data, 'base64'), Buffer.from(expected), 'sample matches exported ink')
} finally {
  socket?.close()
  if (stream && stream.exitCode === null) stream.kill()
  if (app.exitCode === null) {
    const stopped = once(app, 'exit')
    app.kill()
    await stopped
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
