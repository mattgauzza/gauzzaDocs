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
assert(['plain', 'bristle', 'soft-edge', 'art'].includes(brush))
// The target: the last batch acknowledged no slower than 1.5 times the first, and under 150 ms; a drag at 55 fps or more.
const TARGET_RATIO = 1.5
const TARGET_LAST_MS = 150
const TARGET_FPS = 55
/** An inline art brush (not a built-in) of 60 outline points, like the face study's filbert: a blade rounder at one end. */
function filbert() {
  const pts = []
  for (let k = 0; k < 60; k++) {
    const t = (2 * Math.PI * k) / 60
    const c = Math.cos(t)
    const x = 50 + 50 * Math.sign(c) * Math.abs(c) ** 0.6
    const y = 15 + 15 * Math.sin(t) * (0.55 + 0.45 * (x / 100)) * (1 + 0.04 * Math.sin(7 * t))
    pts.push(x.toFixed(2) + ' ' + y.toFixed(2))
  }
  return { d: 'M' + pts.join('L') + 'Z', width: 100, height: 30 }
}
let profiling = false
/** Prints a CPU profile's top functions by self time and by total time (each function counted once per sample). */
function summarize(profile) {
  const byId = new Map(profile.nodes.map(node => [node.id, node]))
  const parent = new Map()
  for (const node of profile.nodes) for (const c of node.children ?? []) parent.set(c, node.id)
  const label = node => {
    const f = node.callFrame
    return `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`
  }
  const self = new Map(), total = new Map()
  const deltas = profile.timeDeltas
  profile.samples.forEach((id, i) => {
    const ms = (deltas[i + 1] ?? 0) / 1000
    let node = byId.get(id)
    self.set(label(node), (self.get(label(node)) ?? 0) + ms)
    const seen = new Set()
    for (; node; node = byId.get(parent.get(node.id))) {
      const l = label(node)
      if (seen.has(l)) continue
      seen.add(l)
      total.set(l, (total.get(l) ?? 0) + ms)
    }
  })
  const top = (m, k) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([l, ms]) => `  ${ms.toFixed(0).padStart(7)} ms  ${l}`).join('\n')
  console.log(`profile of the last batches: ${((profile.endTime - profile.startTime) / 1000).toFixed(0)} ms\nby self time:\n${top(self, 25)}\nby total time:\n${top(total, 40)}`)
}
let failed = false
const verdict = ok => {
  if (!ok) failed = true
  return ok ? 'PASS' : 'FAIL'
}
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
  function cdp(method, params = {}, wait = 30000) {
    const id = ++n
    const result = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { socket.removeEventListener('message', receive); reject(new Error('Timed out inspecting editor')) }, wait)
      function receive(event) {
        const msg = JSON.parse(event.data)
        if (msg.id !== id) return
        socket.removeEventListener('message', receive)
        clearTimeout(timeout)
        if (msg.error) reject(new Error(method + ': ' + msg.error.message))
        else resolve(msg.result)
      }
      socket.addEventListener('message', receive)
    })
    socket.send(JSON.stringify({ id, method, params }))
    return result
  }
  async function evaluate(expression, wait) {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, wait)
    if (r.exceptionDetails) throw new Error('Could not inspect the artboard: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text))
    return r.result.value
  }
  /** In-page helper: resolves after k animation frames. */
  const FRAMES = 'const frames = k => new Promise(r => { const f = j => j ? requestAnimationFrame(() => f(j - 1)) : r(); f(k) });'
  /** The board's markup (fit to screen) with this editor's id prefix taken out, and how many layers are culled placeholders. */
  const boardMarkup = () => evaluate(`(async () => {
    ${FRAMES}
    document.querySelector('.de-zoom')?.click()
    await frames(4)
    const html = document.querySelector('.de-board').innerHTML
    const prefix = /id="(e[0-9]+-)l-/.exec(html)?.[1]
    // only where an id starts or is referenced: a layer key can itself hold the prefix's letters (…k1e1-1)
    const out = prefix ? html.replace(new RegExp('(id="|#)' + prefix, 'g'), '$1P-') : html
    return { html: out, offscreen: document.querySelectorAll('.de-board [data-offscreen]').length }
  })()`)
  const rebuilds = () => evaluate('window.__gdBoardRebuilds ?? null')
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
  let brushId = brush
  if (brush === 'art') {
    const def = { id: 'bench-filbert', name: 'Bench filbert', kind: 'art', art: filbert() }
    brushId = (await send({ op: 'brush', action: 'add', def }))?.id ?? def.id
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
      if (brush !== 'plain') props.brush = brushId
      ops.push({ op: 'add', type: 'path', parent: 'Strokes', props })
    }
    // BENCH_PROFILE=<file.cpuprofile>: the editor's CPU profile over the last 25 batches
    if (process.env.BENCH_PROFILE && count - offset <= 25 * batchSize && !profiling) {
      profiling = true
      await cdp('Profiler.enable')
      await cdp('Profiler.setSamplingInterval', { interval: 200 })
      await cdp('Profiler.start')
    }
    const start = performance.now()
    await send(ops)
    times.push(performance.now() - start)
    if (times.length % 50 === 0) console.log(`${end} paths: batch ${Math.round(times.at(-1))} ms, ${Math.round(performance.now() - first)} ms from stream launch`)
    if (!offset || end === count) {
      await visibleAfterPaint(end - 1)
      console.log(`${end} paths visible; ${Math.round(performance.now() - first)} ms from stream launch`)
    }
  }
  if (profiling) {
    const { profile } = await cdp('Profiler.stop', {}, 120000)
    fs.writeFileSync(process.env.BENCH_PROFILE, JSON.stringify(profile))
    summarize(profile)
  }
  const editStart = performance.now()
  await send({ op: 'set', layer: 'Strokes/Stroke 0', props: { stroke: '#123456' } })
  const editMs = Math.round(performance.now() - editStart)
  const saveStart = performance.now()
  await send({ op: 'save' })
  const saveMs = Math.round(performance.now() - saveStart)
  // the live board, patched batch by batch, to compare with a fresh full drawing of the same file after reopening
  const live = await boardMarkup()
  const rebuildsDuringRun = await rebuilds()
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
  const fresh = await boardMarkup()
  const inOrder = [...times]
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({
    paths: count, brush, batchSize, batches: times.length,
    ackMedianMs: Math.round(times[Math.floor(times.length / 2)]),
    ackP95Ms: Math.round(times[Math.ceil(0.95 * times.length) - 1]),
    editMs, saveMs, reopenMs, fileBytes: fs.statSync(target).size
  }))
  const firstMs = inOrder[0]
  const lastMs = inOrder.at(-1)
  const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  const firstMed = median(inOrder.slice(0, 5))
  const lastMed = median(inOrder.slice(-5))
  console.log(`first batch ${firstMs.toFixed(1)} ms, last batch ${lastMs.toFixed(1)} ms, ratio ${(lastMs / firstMs).toFixed(2)}: ` +
    verdict(lastMs <= TARGET_RATIO * firstMs && lastMs < TARGET_LAST_MS))
  console.log(`(medians of the first and last 5 batches: ${firstMed.toFixed(1)} ms, ${lastMed.toFixed(1)} ms, ratio ` +
    `${(lastMed / firstMed).toFixed(2)}; ${lastMed <= TARGET_RATIO * firstMed && lastMed < TARGET_LAST_MS ? 'within' : 'outside'} the target)`)
  const tenth = k => inOrder.slice(Math.floor(k * inOrder.length / 10), Math.max(Math.floor((k + 1) * inOrder.length / 10), 1))
  console.log('median batch ms by tenth of the run: ' + Array.from({ length: 10 }, (_, k) => Math.round(median(tenth(k)))).join(' '))

  // Fallback rebuilds: one whole drawing per artboard opening is expected; one per batch would mean patches fail.
  console.log(`board rebuilds during the run: ${rebuildsDuringRun ?? 'not counted (no counter in this build)'}` +
    (rebuildsDuringRun === null ? '' : ': ' + verdict(rebuildsDuringRun <= 5)))

  // Patched board equals a full redraw (both fit to screen, so no layer is a culled placeholder)
  const same = live.html === fresh.html
  let where = ''
  if (!same) {
    let i = 0
    while (i < live.html.length && live.html[i] === fresh.html[i]) i++
    where = `, first difference at ${i}: live …${live.html.slice(Math.max(0, i - 80), i + 120)}… full …${fresh.html.slice(Math.max(0, i - 80), i + 120)}…`
  }
  console.log(`patched board vs full redraw: ${same ? 'MATCH' : 'MISMATCH'} (${live.html.length} vs ${fresh.html.length} chars; ` +
    `placeholders ${live.offscreen} live, ${fresh.offscreen} full)${where}`)
  if (!same || live.offscreen || fresh.offscreen) failed = true

  // A one-layer drag preview on the finished artboard: frames counted over requestAnimationFrame for 2 seconds
  await rpc('op', { path: target, op: { op: 'add', type: 'rect', props: { name: 'Handle', x: 270, y: 270, w: 60, h: 60, fill: '#22aa66' } } })
  // saved now, so the autosave (and its thumbnail) doesn't land inside the measured drag
  await rpc('op', { path: target, op: { op: 'save' } })
  const at = await until(() => evaluate(`(async () => {
    ${FRAMES}
    const el = document.querySelector('.de-board [data-name="Handle"]')
    if (!el) return null
    await frames(2)
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })()`))
  // The board paints the new Handle first (the browser rasters the area again, filters and all): the drag is measured
  // once frames come steadily (30 in a row under 25 ms), and how long that took is printed, as the edit's paint
  const settleMs = await evaluate(`(async () => {
    const start = performance.now()
    let prev = start, steady = 0
    await new Promise(done => {
      const tick = now => {
        steady = now - prev < 25 ? steady + 1 : 0
        prev = now
        if (steady >= 30 || now - start > 60000) done()
        else requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    return Math.round(performance.now() - start)
  })()`, 90000)
  console.log(`the board painted the added Handle in ${settleMs} ms (until 30 steady frames)`)
  const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, ...extra })
  await mouse('mouseMoved', at.x, at.y, { button: 'none', buttons: 0 })
  if (process.env.BENCH_PROFILE) {
    await cdp('Profiler.enable')
    await cdp('Profiler.start')
  }
  await mouse('mousePressed', at.x, at.y, { clickCount: 1 })
  let dragging = true
  const counting = evaluate(`(async () => {
    const el = () => document.querySelector('.de-board [data-name="Handle"]')
    let frames = 0, moved = 0, worst = 0, last = '', prev = performance.now()
    const start = prev
    await new Promise(done => {
      const tick = now => {
        frames++
        worst = Math.max(worst, now - prev)
        prev = now
        const r = el()?.getBoundingClientRect()
        const key = r ? r.left + ',' + r.top : ''
        if (key !== last) { moved++; last = key }
        if (now - start < 2000) requestAnimationFrame(tick)
        else done()
      }
      requestAnimationFrame(tick)
    })
    return { seconds: (prev - start) / 1000, frames, moved, worst }
  })()`, 60000).finally(() => { dragging = false })
  // moves as fast as the page takes them (a timer would cap them at Windows' 15.6 ms tick, below the frame rate)
  for (let k = 1; dragging; k++) await mouse('mouseMoved', at.x + 40 * Math.sin(k / 6), at.y + 30 * Math.cos(k / 9))
  const drag = await counting
  await mouse('mouseReleased', at.x, at.y, { buttons: 0, clickCount: 1 })
  if (process.env.BENCH_PROFILE) {
    const { profile } = await cdp('Profiler.stop', {}, 120000)
    fs.writeFileSync(process.env.BENCH_PROFILE.replace(/(\.cpuprofile)?$/, '-drag.cpuprofile'), JSON.stringify(profile))
    console.log('drag:')
    summarize(profile)
  }
  const fps = drag.frames / drag.seconds
  const previewFps = drag.moved / drag.seconds
  console.log(`drag preview: ${fps.toFixed(1)} fps, the layer moved on ${previewFps.toFixed(1)} frames a second, worst frame ` +
    `${Math.round(drag.worst)} ms: ` + verdict(fps >= TARGET_FPS && previewFps >= TARGET_FPS))

  // Zoom to 400% on a corner and scroll across the artboard: no placeholder may be left inside the visible rectangle
  const sweep = await evaluate(`(async () => {
    ${FRAMES}
    const label = () => document.querySelector('.de-zoom').textContent
    const zoomIn = document.querySelector('button[title="Zoom in"]')
    for (let i = 0; i < 20 && !/^400%/.test(label()); i++) { zoomIn.click(); await frames(2) }
    const zoom = parseFloat(label()) / 100
    const sc = document.querySelector('.de-canvas')
    const host = () => document.querySelector('.de-board')
    await frames(3)
    const a0 = host().getBoundingClientRect(), s0 = sc.getBoundingClientRect()
    const o = { left: a0.left - s0.left + sc.scrollLeft, top: a0.top - s0.top + sc.scrollTop }
    const size = 600 * zoom
    const xs = [], ys = []
    for (let x = o.left; x < o.left + size - sc.clientWidth; x += sc.clientWidth * 0.6) xs.push(x)
    xs.push(o.left + size - sc.clientWidth)
    for (let y = o.top; y < o.top + size - sc.clientHeight; y += sc.clientHeight * 0.6) ys.push(y)
    ys.push(o.top + size - sc.clientHeight)
    // from the top left corner, row by row, then big jumps between opposite corners
    const stops = []
    ys.forEach((y, row) => (row % 2 ? [...xs].reverse() : xs).forEach(x => stops.push([x, y])))
    stops.push([xs.at(-1), ys.at(-1)], [xs[0], ys[0]], [xs.at(-1), ys[0]], [xs[0], ys.at(-1)])
    let checked = 0, missing = 0, firstGap = null, drawnMax = 0, placeholdersMin = Infinity
    for (const [x, y] of stops) {
      sc.scrollLeft = x
      sc.scrollTop = y
      await frames(3)
      const a = host().getBoundingClientRect(), s = sc.getBoundingClientRect()
      const v = { x: (s.left - a.left) / zoom, y: (s.top - a.top) / zoom, w: sc.clientWidth / zoom, h: sc.clientHeight / zoom }
      const drawn = new Set([...host().querySelectorAll('[data-name]')].map(e => e.dataset.name))
      drawnMax = Math.max(drawnMax, drawn.size)
      placeholdersMin = Math.min(placeholdersMin, host().querySelectorAll('[data-offscreen]').length)
      let here = 0
      for (let i = 0; i < ${count}; i++) {
        const bx = (i * 37) % 575, by = (i * 61) % 575
        if (bx > v.x + v.w || bx + 18 < v.x || by > v.y + v.h || by + 10 < v.y) continue
        checked++
        if (!drawn.has('Stroke ' + i)) { missing++; here++ }
      }
      if (here && !firstGap) firstGap = { view: v, missing: here }
    }
    return { zoom, stops: stops.length, checked, missing, firstGap, drawnMax, placeholdersMin }
  })()`, 300000)
  console.log(`zoom ${Math.round(sweep.zoom * 100)}%, ${sweep.stops} scroll stops, ${sweep.checked} in-view stroke checks, ` +
    `${sweep.missing} missing (at most ${sweep.drawnMax} layers drawn, at least ${sweep.placeholdersMin} placeholders): ` +
    verdict(sweep.zoom === 4 && sweep.missing === 0 && sweep.checked > 0) + (sweep.firstGap ? ', first gap ' + JSON.stringify(sweep.firstGap) : ''))
  // Scroll while dragging (at 400%): the board is split for the drag, and layers scrolled into view must still show
  const handleAt = await evaluate(`(async () => {
    ${FRAMES}
    const sc = document.querySelector('.de-canvas')
    const el = document.querySelector('.de-board [data-name="Handle"]')
    const r = el.getBoundingClientRect(), s = sc.getBoundingClientRect()
    sc.scrollLeft += r.left + r.width / 2 - (s.left + sc.clientWidth / 2)
    sc.scrollTop += r.top + r.height / 2 - (s.top + sc.clientHeight / 2)
    await frames(5)
    const q = el.getBoundingClientRect()
    return { x: q.left + q.width / 2, y: q.top + q.height / 2 }
  })()`)
  await mouse('mouseMoved', handleAt.x, handleAt.y, { button: 'none', buttons: 0 })
  await mouse('mousePressed', handleAt.x, handleAt.y, { clickCount: 1 })
  for (let k = 1; k <= 6; k++) await mouse('mouseMoved', handleAt.x + 3 * k, handleAt.y + 2 * k)
  const scrolled = await evaluate(`(async () => {
    ${FRAMES}
    const zoom = parseFloat(document.querySelector('.de-zoom').textContent) / 100
    const sc = document.querySelector('.de-canvas')
    const host = () => document.querySelector('.de-board')
    await frames(3)
    const split = !!host().querySelector(':scope > .de-drag')
    let checked = 0, missing = 0, stops = 0, splitAll = true
    // steps of 0.7 views each way, so every stop brings in layers the drag's first drawing left as placeholders
    for (const [dx, dy] of [[1, 0], [1, 0], [0, 1], [-1, 0], [0, -1], [-1, -1]]) {
      sc.scrollLeft += dx * sc.clientWidth * 0.7
      sc.scrollTop += dy * sc.clientHeight * 0.7
      await frames(3)
      stops++
      splitAll &&= !!host().querySelector(':scope > .de-drag')
      const a = host().getBoundingClientRect(), s = sc.getBoundingClientRect()
      const v = { x: (s.left - a.left) / zoom, y: (s.top - a.top) / zoom, w: sc.clientWidth / zoom, h: sc.clientHeight / zoom }
      const drawn = new Set([...host().querySelectorAll('[data-name]')].map(e => e.dataset.name))
      for (let i = 0; i < ${count}; i++) {
        const bx = (i * 37) % 575, by = (i * 61) % 575
        if (bx > v.x + v.w || bx + 18 < v.x || by > v.y + v.h || by + 10 < v.y) continue
        checked++
        if (!drawn.has('Stroke ' + i)) missing++
      }
    }
    return { split, splitAll, stops, checked, missing }
  })()`, 120000)
  await mouse('mouseReleased', handleAt.x, handleAt.y, { buttons: 0, clickCount: 1 })
  // let go where it was pressed, so the Handle ends where it started
  console.log(`scroll during a drag: ${scrolled.stops} stops, ${scrolled.checked} in-view stroke checks, ${scrolled.missing} missing ` +
    `(split for the drag: ${scrolled.split ? 'yes' : 'no'}, still split at every stop: ${scrolled.splitAll ? 'yes' : 'no'}): ` +
    verdict(scrolled.missing === 0 && scrolled.checked > 0 && (count < 500 || scrolled.splitAll)))
  console.log(`board rebuilds in all (run, reopen, drag, zoom and scroll): ${await rebuilds() ?? 'not counted'}`)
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
  console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS')
  if (failed) process.exitCode = 1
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
