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
assert(['plain', 'bristle', 'bristle-curve', 'soft-edge', 'art', 'loaded'].includes(brush))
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
let streamTracing = false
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
run: {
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
    const html = document.querySelector('.de-board > svg:not(.de-drag)').outerHTML
    const prefix = /id="(e[0-9]+-)l-/.exec(html)?.[1]
    // only where an id starts or is referenced: a layer key can itself hold the prefix's letters (…k1e1-1)
    const out = prefix ? html.replace(new RegExp('(id="|#)' + prefix, 'g'), '$1P-') : html
    return { html: out, offscreen: document.querySelectorAll('.de-board [data-offscreen]').length }
  })()`)
  const rebuilds = () => evaluate('window.__gdBoardRebuilds ?? null')
  /** In-page: the bitmap boards on screen (Task 5d; none below 500 layers). */
  const BITS = 'const boards = () => [...(window.__gdBitmapBoards ?? [])];'
  /** Waits (a frame at a time) until no bitmap board has a drawing waiting or under way; the ms it took. */
  const bitmapIdle = (cap = 120000) => evaluate(`(async () => {
    ${BITS}
    const start = performance.now()
    await new Promise(r => requestAnimationFrame(r))
    while (boards().some(b => b.pending()) && performance.now() - start < ${cap}) await new Promise(r => requestAnimationFrame(r))
    await new Promise(r => requestAnimationFrame(r))
    return Math.round(performance.now() - start)
  })()`, cap + 30000)
  const bitmapCount = () => evaluate('(window.__gdBitmapBoards?.size ?? 0)')
  // GPU raster idle (CDP tracing): the browser's raster work in a window of time, by event name
  const traceEvents = []
  let traceDone = null
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    if (msg.method === 'Tracing.dataCollected') traceEvents.push(...msg.params.value)
    else if (msg.method === 'Tracing.tracingComplete') traceDone?.()
  })
  const RASTER = /Raster|DrawLayers|PaintOp|SkiaOutputSurface|GpuImageDecode|ImageDecodeTask/
  async function rasterIn(ms) {
    traceEvents.length = 0
    await cdp('Tracing.start', { categories: 'cc,gpu,viz,disabled-by-default-devtools.timeline', transferMode: 'ReportEvents' })
    await delay(ms)
    const done = new Promise(r => { traceDone = r })
    await cdp('Tracing.end')
    await done
    const byName = new Map()
    let total = 0
    for (const e of traceEvents) {
      if (e.ph !== 'X' || !RASTER.test(e.name)) continue
      const d = (e.dur ?? 0) / 1000
      total += d
      byName.set(e.name, (byName.get(e.name) ?? 0) + d)
    }
    return { total, top: [...byName].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, d]) => `${n} ${d.toFixed(0)} ms`) }
  }
  /**
   * Waits for the board to settle: the bitmap tiles drawn, then the browser's raster idle (under 15 ms of raster work in
   * a 500 ms window, from a trace) and frames steady. The ms it took, and the last window's raster work.
   */
  async function settle(cap = 120000) {
    const start = performance.now()
    await bitmapIdle(cap)
    let last = null
    while (performance.now() - start < cap) {
      last = await rasterIn(500)
      const steady = await evaluate(`(async () => {
        let prev = performance.now(), worst = 0
        for (let i = 0; i < 10; i++) { const now = await new Promise(r => requestAnimationFrame(r)); worst = Math.max(worst, now - prev); prev = now }
        return worst
      })()`)
      if (last.total < 15 && steady < 25) break
    }
    return { ms: Math.round(performance.now() - start), raster: last }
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
  let brushId = brush
  if (brush === 'art' || brush === 'loaded') {
    // loaded: the same art brush with ridges and grooves
    const def = { id: 'bench-filbert', name: 'Bench filbert', kind: 'art', art: filbert(), ...(brush === 'loaded' ? { load: { ridges: 0.4, grooves: 0.3 } } : {}) }
    brushId = (await send({ op: 'brush', action: 'add', def }))?.id ?? def.id
  }
  await send({ op: 'add', type: 'group', props: { name: 'Strokes' } })
  // a group with a shadow across the bitmap tiles' first seam (512 device px is 411.6 units at DPR 1.25 fit to screen):
  // each rect's shadow reaches the tile the other lies in, so a tile that drew only its own rect would miss a shadow
  await send({ op: 'add', type: 'group', props: { name: 'Shadowed', shadow: { x: 0, y: 0, blur: 12, color: '#000000' } } })
  await send([
    { op: 'add', type: 'rect', parent: 'Shadowed', props: { name: 'Shadow left', x: 396, y: 100, w: 12, h: 30, fill: '#3366aa' } },
    { op: 'add', type: 'rect', parent: 'Shadowed', props: { name: 'Shadow right', x: 416, y: 100, w: 12, h: 30, fill: '#3366aa' } }
  ])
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
    // BENCH_TRACE=<file>: a trace of the last 25 batches too (<file>-stream.json), every process's threads
    if (process.env.BENCH_TRACE && count - offset <= 25 * batchSize && !streamTracing) {
      streamTracing = true
      traceEvents.length = 0
      await cdp('Tracing.start', { categories: 'cc,gpu,viz,toplevel,disabled-by-default-devtools.timeline,devtools.timeline,blink,v8,ipc,mojom', transferMode: 'ReportEvents' })
    }
    const start = performance.now()
    await send(ops)
    times.push(performance.now() - start)
    if (times.length % 50 === 0) console.log(`${end} paths: batch ${Math.round(times.at(-1))} ms, ${Math.round(performance.now() - first)} ms from stream launch` +
      (process.env.BENCH_STREAM_ONLY ? '; ' + await evaluate(`(() => { const b = document.querySelector('.de-board'); const s = b?.querySelector(':scope > svg:not(.de-drag)')
        return 'bitmap class ' + b?.classList.contains('de-bitmap') + ', svg display ' + (s && getComputedStyle(s).display) + ', tiles ' + (window.__gdBitmapBoards?.size ?? 0) +
          ', canvases ' + b?.querySelectorAll('canvas').length + ', elements ' + document.getElementsByTagName('*').length + ' ' + (() => { const t = [...(window.__gdBitmapBoards ?? [])][0]; return t ? JSON.stringify({ cov: t.coverage(), view: t.view, pending: t.pending(), busy: t.busy, stats: t.stats, base: t.base && [...t.base.tiles.values()].map(x => x.key + ':' + x.drawn + ':' + x.dirty.length) }) : '' })() })()`) : ''))
    if (!offset || end === count) {
      await visibleAfterPaint(end - 1)
      console.log(`${end} paths visible; ${Math.round(performance.now() - first)} ms from stream launch`)
    }
  }
  if (streamTracing) {
    const done = new Promise(r => { traceDone = r })
    await cdp('Tracing.end')
    await done
    fs.writeFileSync(process.env.BENCH_TRACE + '-stream.json', JSON.stringify(traceEvents))
  }
  if (profiling) {
    const { profile } = await cdp('Profiler.stop', {}, 120000)
    fs.writeFileSync(process.env.BENCH_PROFILE, JSON.stringify(profile))
    summarize(profile)
  }
  // BENCH_STREAM_ONLY=1: only the stream's batch times (a quick look while profiling)
  if (process.env.BENCH_STREAM_ONLY) {
    const med = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
    const part = k => times.slice(Math.floor(k * times.length / 10), Math.max(Math.floor((k + 1) * times.length / 10), 1))
    console.log(`first batch ${times[0].toFixed(1)} ms, last batch ${times.at(-1).toFixed(1)} ms; medians of the first and last 5: ` +
      `${med(times.slice(0, 5)).toFixed(1)}, ${med(times.slice(-5)).toFixed(1)} ms`)
    console.log('median batch ms by tenth of the run: ' + Array.from({ length: 10 }, (_, k) => Math.round(med(part(k)))).join(' '))
    break run
  }
  const streamSettle = await settle()
  console.log(`after the stream the board settled in ${streamSettle.ms} ms (raster in the last 500 ms: ${streamSettle.raster?.total.toFixed(0)} ms)`)
  const editStart = performance.now()
  await send({ op: 'set', layer: 'Strokes/Stroke 0', props: { stroke: '#123456' } })
  const editMs = Math.round(performance.now() - editStart)
  // visible: the bitmap tiles drew it (their pixels are put on the next frame); a live board shows it with the ack
  await bitmapIdle()
  const editVisibleMs = Math.round(performance.now() - editStart)
  const editRaster = await rasterIn(500)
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
  // first paint of a bitmap board: its tiles over the view drawn
  await bitmapIdle()
  const firstPaintMs = Math.round(performance.now() - reopenStart)
  const { result } = await rpc('op', { path: target, op: { op: 'info' } })
  assert.equal(result.layers, count + 4)
  const stroke = await evaluate(`document.querySelector('.de-board [data-name="Stroke 0"]').outerHTML`)
  assert.ok(stroke.includes('#123456'), 'the edited stroke color survived reopening')
  const fresh = await boardMarkup()
  const inOrder = [...times]
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({
    paths: count, brush, batchSize, batches: times.length,
    ackMedianMs: Math.round(times[Math.floor(times.length / 2)]),
    ackP95Ms: Math.round(times[Math.ceil(0.95 * times.length) - 1]),
    editMs, editVisibleMs, saveMs, reopenMs, firstPaintMs, fileBytes: fs.statSync(target).size
  }))
  const bitmapBoards = await bitmapCount()
  console.log(`bitmap board: ${bitmapBoards ? 'yes' : 'no'}; edit acknowledged in ${editMs} ms, visible in ${editVisibleMs} ms ` +
    `(raster in the 500 ms after: ${editRaster.total.toFixed(0)} ms)` + (bitmapBoards && brush === 'bristle' ? ': ' + verdict(editVisibleMs < 300) : ''))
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
  // The bitmap tiles (fit to screen) against the whole artboard drawn at once at the same scale in the same painter.
  // MATCH: at most 1 pixel in 10,000 more than TOLERANCE (2 of 255) off on any channel. Rounding (straight-alpha bytes
  // through putImageData and back) stays within 2. Skia's software raster also antialiases a few isolated pixels of
  // thin strokes differently by the size of the picture it draws into (the same layers drawn into a tile-sized picture
  // and an artboard-sized one differ there, with no tiles involved): a few dozen single pixels at 10,000 strokes. A seam
  // is a line of hundreds of pixels along a tile's edge, and a missed edit a patch: both fail.
  // SEAMS_OK: of those pixels, at most 8 within 3 px of a tile's edge. The 3 px bands along the seams of a fit-to-screen
  // artboard hold about 9,000 pixels; at the isolated-pixel rate seen (up to 39 in 558,009) fewer than one lands there
  // by chance (2 at most in any run), while a seam puts hundreds there (220 of 384 before the overdraw fix).
  const TOLERANCE = 2
  const SEAMS_OK = 8
  async function matchFull(when) {
    if (!(await bitmapCount())) return
    await bitmapIdle()
    const cmp = await evaluate(`(async () => { ${BITS} return boards()[0].compareWithFull(${TOLERANCE}) })()`, 300000)
    const ok = !!cmp && cmp.differing <= cmp.pixels / 10000 && cmp.seams <= SEAMS_OK
    console.log(`bitmap tiles vs a full redraw at the same scale, ${when}: ` + (cmp
      ? `${cmp.differing} of ${cmp.pixels} pixels past ${TOLERANCE}, ${cmp.seams} near a tile's edge, worst ${cmp.worst}, ` +
        `scale ${cmp.scale.toFixed(3)}: ` + (ok ? 'MATCH' : 'MISMATCH') + (cmp.differing ? ' ' + JSON.stringify({ first: cmp.where }) : '')
      : 'not comparable (tiles not all drawn): MISMATCH'))
    if (!ok) failed = true
  }
  await matchFull('after the stream and reopening')


  // One-layer drag previews on the finished artboard, frames counted over requestAnimationFrame for 2 seconds: the
  // Handle on top of the stack, and Low at the very bottom (every stroke above it), pressed where nothing covers it
  await rpc('op', { path: target, op: { op: 'add', type: 'rect', props: { name: 'Handle', x: 270, y: 270, w: 60, h: 60, fill: '#22aa66' } } })
  await rpc('op', { path: target, op: { op: 'add', type: 'rect', props: { name: 'Low', x: 270, y: 560, w: 60, h: 40, fill: '#6633cc' } } })
  await rpc('op', { path: target, op: { op: 'move', layer: 'Low', to: 'back' } })
  // saved now, so the autosave (and its thumbnail) doesn't land inside the measured drag
  await rpc('op', { path: target, op: { op: 'save' } })
  const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, ...extra })
  const dragResults = {}
  // where each is pressed, in artboard units (a bitmap board's live SVG is hidden: its elements have no place on screen)
  // Low twice: a small wobble around where it was pressed, then far (hundreds of px each way, under the strokes)
  const near = k => [40 * Math.sin(k / 6), -30 + 30 * Math.cos(k / 9)]
  const far = k => [280 * Math.sin(k / 25), -120 + 120 * Math.cos(k / 19)]
  for (const [label, name, ax, ay, path] of [['Handle', 'Handle', 300, 300, near], ['Low', 'Low', 300, 592, near], ['Low far', 'Low', 300, 592, far]]) {
    const sel = JSON.stringify(`.de-board > svg:not(.de-drag) [data-name="${name}"]`)
    const at = await until(() => evaluate(`(async () => {
      ${FRAMES}
      if (!document.querySelector(${sel})) return null
      await frames(2)
      const zoom = parseFloat(document.querySelector('.de-zoom').textContent) / 100
      const a = document.querySelector('.de-board').getBoundingClientRect()
      return { x: a.left + ${ax} * zoom, y: a.top + ${ay} * zoom }
    })()`))
    // the board paints what was added first (bitmap tiles, then the browser's raster): the drag starts once it's done
    const settled = await settle()
    if (process.env.BENCH_TRACE) traceEvents.length = 0
    if (process.env.BENCH_TRACE) await cdp('Tracing.start', { categories: 'cc,gpu,viz,benchmark,toplevel,disabled-by-default-devtools.timeline,blink', transferMode: 'ReportEvents' })
    console.log(`before dragging ${name} the board settled in ${settled.ms} ms (raster in the last 500 ms: ${settled.raster?.total.toFixed(0)} ms` +
      (settled.raster?.top.length ? '; ' + settled.raster.top.join(', ') : '') + ')')
    await mouse('mouseMoved', at.x, at.y, { button: 'none', buttons: 0 })
    if (process.env.BENCH_PROFILE) {
      await cdp('Profiler.enable')
      await cdp('Profiler.start')
    }
    await mouse('mousePressed', at.x, at.y, { clickCount: 1 })
    let dragging = true
    // the moving layer as drawn (the drag's sheet comes before the board, so it's found first)
    const counting = evaluate(`(async () => {
      const el = () => document.querySelector('.de-board [data-name="${name}"]')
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
    for (let k = 1; dragging; k++) {
      const [dx, dy] = path(k)
      await mouse('mouseMoved', at.x + dx, at.y + dy)
    }
    const drag = await counting
    if (process.env.BENCH_TRACE) {
      const done = new Promise(r => { traceDone = r })
      await cdp('Tracing.end')
      await done
      fs.writeFileSync(process.env.BENCH_TRACE + `-${label}.json`, JSON.stringify(traceEvents))
      const long = traceEvents.filter(e => e.ph === 'X' && e.dur > 40000).sort((a, b) => b.dur - a.dur).slice(0, 25)
      console.log(`long trace events in the drag of ${label}:\n` + long.map(e => `  ${(e.dur / 1000).toFixed(0)} ms ${e.name} pid ${e.pid} tid ${e.tid}`).join('\n'))
    }
    // back where it was pressed before letting go, so the layer ends where it started; the far drag lets go far away
    // (out under the strokes), so the tiles have both places to draw again before its pictures can go
    const [ex, ey] = label === 'Low far' ? [at.x + 200, at.y - 200] : [at.x, at.y]
    await mouse('mouseMoved', ex, ey)
    await mouse('mouseReleased', ex, ey, { buttons: 0, clickCount: 1 })
    if (process.env.BENCH_PROFILE) {
      const { profile } = await cdp('Profiler.stop', {}, 120000)
      fs.writeFileSync(process.env.BENCH_PROFILE.replace(/(\.cpuprofile)?$/, `-drag-${label}.cpuprofile`), JSON.stringify(profile))
      console.log(`drag of ${label}:`)
      summarize(profile)
    }
    const fps = drag.frames / drag.seconds
    const previewFps = drag.moved / drag.seconds
    dragResults[label] = { fps, previewFps }
    console.log(`drag preview of ${label}: ${fps.toFixed(1)} fps, the layer moved on ${previewFps.toFixed(1)} frames a second, worst frame ` +
      `${Math.round(drag.worst)} ms: ` + verdict(fps >= TARGET_FPS && previewFps >= TARGET_FPS))
    const after = await bitmapIdle()
    console.log(`after the drag of ${label} the tiles were drawn again in ${after} ms`)
    // the layers above the moving one shown over it: first right under it, then over the whole view; the longest it was
    // drawn over them anywhere (the cells under it not shown yet, timed by the tiles at each move and each cell); and
    // from letting go until the drag's pictures went (the tiles drawn again where it was and where it ended)
    const stack = await evaluate(`(async () => { ${BITS} const d = boards()[0]?.dragStats; const ms = t => t === null ? null : Math.round(t); return d && {
      near: ms(d.stacked === null ? null : d.stacked - d.started), full: ms(d.full === null ? null : d.full - d.started),
      worst: ms(d.worstWrong), gone: ms(d.gone === null || d.released === null ? null : d.gone - d.released) } })()`)
    if (stack) {
      console.log(`drag of ${label}: stacking right under the layer after ${stack.near ?? 'never'} ms, over the whole view after ` +
        `${stack.full ?? 'never'} ms; the longest the layer was drawn over a layer above it: ${stack.worst} ms` +
        (name === 'Low' ? ': ' + verdict(stack.worst <= 100) : ''))
      console.log(`drag of ${label}: its pictures went ${stack.gone ?? 'never'} ms after letting go` + ': ' + verdict(stack.gone !== null && stack.gone <= 500))
    }
  }

  // after both drags (and their ends), the tiles still match a full redraw: a drag leaves no trace
  await matchFull('after the drags')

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
    const board = [...(window.__gdBitmapBoards ?? [])][0]
    const exactMs = []
    let blank = 0
    // the zoom's own tiles drawn for the first view (the zoom changed above)
    if (board) { const t = performance.now(); while (!board.coverage().exact && performance.now() - t < 30000) await frames(1); exactMs.push(performance.now() - t) }
    for (const [x, y] of stops) {
      sc.scrollLeft = x
      sc.scrollTop = y
      if (board) {
        // a frame after the scroll the view shows from tiles (the base's at least), then the zoom's own come
        const t = performance.now()
        await frames(2)
        if (!board.coverage().shown) blank++
        while (!board.coverage().exact && performance.now() - t < 30000) await frames(1)
        exactMs.push(performance.now() - t)
      }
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
    exactMs.sort((a, b) => a - b)
    return { zoom, stops: stops.length, checked, missing, firstGap, drawnMax, placeholdersMin, bitmap: !!board, blank,
      exactMedian: Math.round(exactMs[Math.floor(exactMs.length / 2)] ?? 0), exactMax: Math.round(exactMs.at(-1) ?? 0), zoomExact: Math.round(exactMs[0] ?? 0) }
  })()`, 600000)
  console.log(`zoom ${Math.round(sweep.zoom * 100)}%, ${sweep.stops} scroll stops, ${sweep.checked} in-view stroke checks, ` +
    `${sweep.missing} missing (at most ${sweep.drawnMax} layers drawn, at least ${sweep.placeholdersMin} placeholders): ` +
    verdict(sweep.zoom === 4 && sweep.missing === 0 && sweep.checked > 0) + (sweep.firstGap ? ', first gap ' + JSON.stringify(sweep.firstGap) : ''))
  if (sweep.bitmap) {
    console.log(`bitmap at 400%: ${sweep.blank} of ${sweep.stops} stops not shown from tiles a frame after scrolling; the zoom's own tiles ` +
      `took ${sweep.zoomExact} ms after zooming, then ${sweep.exactMedian} ms median, ${sweep.exactMax} ms worst after a scroll: ` + verdict(sweep.blank === 0))
  }
  // Scroll while dragging (at 400%): the board is split for the drag, and layers scrolled into view must still show
  const handleAt = await evaluate(`(async () => {
    ${FRAMES}
    const sc = document.querySelector('.de-canvas')
    // the artboard's middle (the Handle's) to the view's middle first: a layer outside the view is a placeholder
    const zoom = parseFloat(document.querySelector('.de-zoom').textContent) / 100
    const a = document.querySelector('.de-board').getBoundingClientRect(), s = sc.getBoundingClientRect()
    sc.scrollLeft += a.left + 300 * zoom - (s.left + sc.clientWidth / 2)
    sc.scrollTop += a.top + 300 * zoom - (s.top + sc.clientHeight / 2)
    await frames(5)
    const q = document.querySelector('.de-board').getBoundingClientRect()
    return { x: q.left + 300 * zoom, y: q.top + 300 * zoom }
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
}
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
