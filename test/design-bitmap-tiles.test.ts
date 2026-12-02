import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoardParts, LayerPart } from '../src/shared/design/render'
import { splitForDrag } from '../src/renderer/src/design/dragLayers'

// Task 5d fix round 1: BitmapTiles' drawing jobs, with a painter we control and a few DOM stand-ins (no browser).

class El {
  className = ''
  hidden = false
  style: Record<string, string> = {}
  children: El[] = []
  parent: El | null = null
  width = 0
  height = 0
  puts: unknown[][] = []
  constructor(readonly tag: string) {}
  setAttribute(): void {}
  append(...els: El[]): void { for (const e of els) { e.remove(); e.parent = this; this.children.push(e) } }
  replaceChildren(...els: El[]): void { for (const c of [...this.children]) c.remove(); this.append(...els) }
  remove(): void { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null }
  getContext() { return { putImageData: (...a: unknown[]) => this.puts.push(a) } }
}
const g = globalThis as Record<string, unknown>
g.window ??= globalThis
g.document ??= { createElement: (tag: string) => new El(tag) }
g.ImageData ??= class { constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {} }

const { BitmapTiles, forgetInlined, inlineBlobs, inlinedCount } = await import('../src/renderer/src/design/bitmapTiles')

const leaf = (key: string, x: number, y = 10, w = 10, h = 10, color = '#000'): LayerPart =>
  ({ key, html: `<rect id="l-${key}" x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`, box: { x, y, w, h } })
const board = (layers: LayerPart[], n = 100): BoardParts => ({
  open: `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">`,
  background: `<rect width="${n}" height="${n}" fill="#fff"/>`, layers, close: '</svg>'
})

interface Call { svg: string; w: number; h: number; done: (fail?: boolean) => void }
/** A painter that answers when told (or at once with `auto`), failing when asked to. */
function painter(auto = true) {
  const calls: Call[] = []
  let failing = 0
  const ctl = {
    auto,
    paint: (svg: string, w: number, h: number) => new Promise<Uint8Array>((ok, no) => {
      const done = (fail = false) => fail ? no(new Error('painter gone')) : ok(new Uint8Array(w * h * 4))
      calls.push({ svg, w, h, done })
      if (failing > 0) { failing--; queueMicrotask(() => done(true)) } else if (ctl.auto) queueMicrotask(() => done())
    }),
    calls,
    failNext: (n: number) => { failing = n }
  }
  return ctl
}
/** The middle of what a drawing covers (its viewBox, in artboard units). */
const middle = (c: Call): [number, number] => {
  const [x, y, w, h] = c.svg.match(/viewBox="([^"]+)"/)![1].split(' ').map(Number)
  return [x + w / 2, y + h / 2]
}
const settle = async (ms = 0) => { for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, ms)) }

test('a tile drawn while a drag holds the tiles still draws the drawing from before the drag, never a preview', async () => {
  const a = leaf('a', 0)
  const m = leaf('m', 40)
  const top = leaf('t', 80)
  const before = board([a, m, top])
  const p = painter()
  const tiles = new BitmapTiles({ width: 100, height: 100 }, before, p.paint, { retryMs: 1 })
  tiles.setView(null, 1, 1)
  // the drag starts before the first tile is drawn, and its preview moves m
  tiles.startDrag(splitForDrag(before.layers, new Set(['m'])), m.box)
  const moved = leaf('m', 60)
  tiles.setParts(board([a, moved, top]))
  await settle()
  const tileCalls = p.calls.filter(c => c.w === 100 && c.h === 100 && c.svg.includes('fill="#fff"') && c.svg.includes('l-a'))
  assert.ok(tileCalls.length >= 1)
  for (const c of tileCalls) assert.ok(!c.svg.includes('x="60"'), 'no tile is drawn with the preview')
  // the drag ends where it moved: the tiles take the drawing then, old and new places drawn again
  const end = tiles.endDrag()
  await settle()
  await end
  assert.ok(p.calls.at(-1)!.svg.includes('x="60"'))
  assert.equal(tiles.pending(), 0)
  tiles.dispose()
})

test('a drawing that lands after a newer edit (or an undo) is drawn again from the newest drawing', async () => {
  const a = leaf('a', 0, 10, 10, 10, '#111')
  const p0 = board([a])
  const p = painter(false)
  const tiles = new BitmapTiles({ width: 100, height: 100 }, p0, p.paint, { retryMs: 1 })
  tiles.setView(null, 1, 1)
  await settle()
  p.calls[0].done()
  await settle()
  assert.equal(tiles.pending(), 0)
  // an edit, and its undo while the edit's drawing is under way
  tiles.setParts(board([leaf('a', 0, 10, 10, 10, '#222')]))
  await settle()
  assert.equal(p.calls.length, 2)
  assert.ok(p.calls[1].svg.includes('#222'))
  tiles.setParts(p0)
  p.calls[1].done()
  await settle()
  assert.equal(p.calls.length, 3)
  assert.ok(p.calls[2].svg.includes('#111'), 'drawn again as the undo left it')
  p.calls[2].done()
  await settle()
  assert.equal(tiles.pending(), 0)
  tiles.dispose()
})

test('a painter that fails is tried again; one that keeps failing gives up the bitmap, and waiting for clean tiles never hangs', async () => {
  const p = painter()
  p.failNext(1)
  let failed = 0
  const tiles = new BitmapTiles({ width: 100, height: 100 }, board([leaf('a', 0)]), p.paint, { retryMs: 1, failed: () => failed++ })
  tiles.setView(null, 1, 1)
  await settle(2)
  assert.equal(tiles.pending(), 0, 'drawn on the second try')
  assert.equal(failed, 0)
  // now it keeps failing: an edit's drawing never lands
  p.failNext(1000)
  tiles.setParts(board([leaf('a', 5)]))
  const clean = tiles.whenClean()
  await settle(2)
  await clean
  assert.equal(failed, 1, 'told once, after a few failures in a row')
  tiles.dispose()
})

/** A 1000-unit board: `low` at the bottom of the stack, and a grid of small layers above it everywhere. */
function stacked() {
  const low = leaf('low', 20, 20, 10, 10)
  const above: LayerPart[] = []
  for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) above.push(leaf(`s${i}-${j}`, i * 100 + 20, j * 100 + 20, 8, 8))
  return { low, above, parts: board([low, ...above], 1000) }
}

test('a drag over layers above the moving one draws its cells where the layer is now, before anything else', async () => {
  const { low, above, parts } = stacked()
  const p = painter()
  const tiles = new BitmapTiles({ width: 1000, height: 1000 }, parts, p.paint, { retryMs: 1 })
  tiles.setView(null, 1, 1)
  await settle()
  assert.equal(tiles.pending(), 0)
  p.auto = false
  const n = p.calls.length
  const bits = tiles.startDrag(splitForDrag(parts.layers, new Set(['low'])), low.box) as unknown as { below: El; above: El }
  await settle()
  // the cell under the layer: what lies below it (with the background), then what lies above it (see-through)
  assert.equal(p.calls.length, n + 1)
  const first = p.calls[n]
  assert.ok(first.svg.includes('fill="#fff"') && !first.svg.includes('l-low') && !first.svg.includes('l-s'))
  first.done()
  await settle()
  const second = p.calls[n + 1]
  assert.ok(!second.svg.includes('fill="#fff"') && second.svg.includes('l-s0-0') && !second.svg.includes('l-s5-5'), 'only the layers above there')
  // the layer moves far away while the next cell is under way
  second.done()
  await settle()
  assert.equal(bits.below.children.length, 1)
  assert.equal(bits.above.children.length, 1)
  assert.ok(tiles.dragStats!.stacked !== null && tiles.dragStats!.wrongSince === null, 'right under the layer')
  const away = { x: 700, y: 700, w: 10, h: 10 }
  tiles.dragAt(away)
  assert.ok(tiles.dragStats!.wrongSince !== null, 'drawn over the layers above it there, for now')
  // whatever was under way finishes; the next drawing is under the layer where it is now
  for (let k = 0; k < 2; k++) {
    p.calls.at(-1)!.done()
    await settle()
  }
  const next = p.calls.filter(c => { const [x, y] = middle(c); return x > 512 && x < 768 && y > 512 && y < 768 })
  assert.ok(next.length >= 1, 'the cell under the layer where it went')
  while (tiles.dragStats!.wrongSince !== null) {
    p.calls.at(-1)!.done()
    await settle()
  }
  assert.ok(tiles.dragStats!.worstWrong >= 0)
  // back where it started: shown already, nothing to draw
  const before = p.calls.length
  tiles.dragAt(low.box)
  assert.equal(tiles.dragStats!.wrongSince, null)
  await settle()
  assert.ok(p.calls.length <= before + 1)
  tiles.endDragNow()
  tiles.dispose()
  void above
})

test('cells over a view wider than the largest picture are drawn all the same, a cell at a time', async () => {
  const low = leaf('low', 40, 40, 10, 10)
  const above = Array.from({ length: 30 }, (_, i) => leaf(`s${i}`, i * 200 + 50, 50 + (i % 3) * 300, 8, 8))
  const parts = board([low, ...above], 6000)
  const p = painter()
  const tiles = new BitmapTiles({ width: 6000, height: 1000 }, parts, p.paint, { retryMs: 1 })
  tiles.setView({ x: 0, y: 0, w: 6000, h: 1000 }, 1, 1)
  await settle()
  const bits = tiles.startDrag(splitForDrag(parts.layers, new Set(['low'])), low.box) as unknown as { below: El; above: El }
  await settle()
  for (let k = 0; k < 50 && tiles.dragStats!.full === null; k++) await settle()
  assert.ok(tiles.dragStats!.full !== null, 'stacking right over the whole view')
  for (const c of bits.above.children) assert.ok(c.width <= 256 && c.height <= 256)
  // a cell with no layer above there (and not where it started) is drawn not at all
  assert.ok(bits.above.children.length < Math.ceil(6000 / 256) * Math.ceil(1000 / 256))
  tiles.endDragNow()
  tiles.dispose()
})

test('let go: a cell under way is not shown, no more are drawn, and the tiles are drawn again at once', async () => {
  const { low, parts } = stacked()
  const p = painter()
  const tiles = new BitmapTiles({ width: 1000, height: 1000 }, parts, p.paint, { retryMs: 1 })
  tiles.setView(null, 1, 1)
  await settle()
  p.auto = false
  const bits = tiles.startDrag(splitForDrag(parts.layers, new Set(['low'])), low.box) as unknown as { below: El; above: El }
  await settle()
  const moved = leaf('low', 300, 300, 10, 10)
  const after = board([moved, ...parts.layers.slice(1)], 1000)
  tiles.setParts(after)
  tiles.dragAt(moved.box)
  // let go while the first cell's drawing is under way
  const end = tiles.endDrag()
  let ended = false
  void end.then(() => { ended = true })
  p.calls.at(-1)!.done()
  await settle()
  assert.equal(bits.below.children.length, 0, 'not shown')
  // next: the tiles, drawn from the drawing the drag left
  const tile = p.calls.at(-1)!
  assert.ok(tile.svg.includes('x="300"') || !tile.svg.includes('l-low'), 'a tile from the drawing after the drag')
  assert.ok(!ended)
  while (!ended) {
    p.calls.at(-1)!.done()
    await settle()
  }
  assert.equal(tiles.pending(), 0)
  tiles.endDragNow()
  const s = tiles.dragStats!
  assert.ok(s.released !== null && s.gone !== null && s.gone >= s.released)
  tiles.dispose()
})

test('a drawing that fails once does not end the wait for clean tiles: they wait for it to land', async () => {
  const p = painter()
  const tiles = new BitmapTiles({ width: 100, height: 100 }, board([leaf('a', 0)]), p.paint, { retryMs: 5 })
  tiles.setView(null, 1, 1)
  await settle()
  p.auto = false
  p.failNext(1)
  tiles.setParts(board([leaf('a', 5)]))
  let clean = false
  void tiles.whenClean().then(() => { clean = true })
  await settle()
  assert.equal(clean, false, 'still waiting after the failure')
  await settle(3)
  assert.ok(p.calls.length >= 3)
  p.calls.at(-1)!.done()
  await settle()
  assert.equal(clean, true)
  tiles.dispose()
})

test('edits that keep dirtying one tile never hold up the tiles not drawn yet, nor the other dirty ones (Task 5c)', async () => {
  // a stream of edits all near the view's middle: before this, the tile nearest the middle was drawn again after
  // every edit and the others never once, so the board never showed as tiles (the live SVG stayed on screen)
  const layers = (k: number) => [leaf('a', 10 + (k % 5), 10), leaf('far', 900, 900)]
  const p = painter(false)
  const tiles = new BitmapTiles({ width: 1000, height: 1000 }, board(layers(0), 1000), p.paint, { retryMs: 1 })
  tiles.setView({ x: 0, y: 0, w: 1000, h: 1000 }, 1, 1)
  await settle()
  for (let k = 1; k <= 6; k++) {
    tiles.setParts(board(layers(k), 1000))
    p.calls.at(-1)!.done()
    await settle()
  }
  assert.ok(tiles.coverage().shown, 'every tile in view drawn once while the edits went on')
  // now both corners are dirtied by each edit: the far one is drawn too, not only the one nearest the middle
  const both = (k: number) => [leaf('a', 10 + (k % 5), 10), leaf('far', 900 + (k % 5), 900)]
  const n = p.calls.length
  for (let k = 1; k <= 6; k++) {
    tiles.setParts(board(both(k), 1000))
    p.calls.at(-1)!.done()
    await settle()
  }
  const drew = p.calls.slice(n).map(middle)
  assert.ok(drew.some(([x, y]) => x > 512 && y > 512), 'the far tile drawn again while the edits go on')
  assert.ok(drew.some(([x, y]) => x < 512 && y < 512))
  while (tiles.pending()) { p.calls.at(-1)!.done(); await settle() }
  tiles.dispose()
})

test("let go while edits keep coming (an agent streaming): the drag's pictures go once the tiles dirty then are drawn", async () => {
  const m = leaf('m', 500, 500)
  const layers = (k: number, mm = m) => [mm, leaf('a', 10 + (k % 5), 10)]
  const p = painter()
  const tiles = new BitmapTiles({ width: 1000, height: 1000 }, board(layers(0), 1000), p.paint, { retryMs: 1 })
  tiles.setView({ x: 0, y: 0, w: 1000, h: 1000 }, 1, 1)
  await settle()
  assert.equal(tiles.pending(), 0)
  p.auto = false
  tiles.startDrag(splitForDrag(layers(0), new Set(['m'])), m.box)
  const moved = leaf('m', 700, 700)
  tiles.setParts(board(layers(0, moved), 1000))
  tiles.dragAt(moved.box)
  await settle()
  let ended = false
  void tiles.endDrag().then(() => { ended = true })
  // each step an edit lands (dirtying the tile near `a` again) before the drawing under way does
  let steps = 0
  for (let k = 1; k <= 40 && !ended; k++, steps++) {
    tiles.setParts(board(layers(k, moved), 1000))
    p.calls.at(-1)?.done()
    await settle()
  }
  assert.ok(ended, 'the pictures went while the edits went on')
  assert.ok(steps < 20, `${steps} drawings`)
  assert.ok(tiles.pending() > 0, 'tiles still wait for the newest edits')
  while (tiles.pending()) { p.calls.at(-1)!.done(); await settle() }
  tiles.dispose()
})

test('drag pictures stay until the tiles dirty at release are drawn, however long that takes', async () => {
  const m = leaf('m', 50, 50)
  const p = painter()
  const tiles = new BitmapTiles({ width: 100, height: 100 }, board([m]), p.paint, { retryMs: 1 })
  tiles.setView(null, 1, 1)
  await settle()
  p.auto = false
  tiles.startDrag(splitForDrag([m], new Set(['m'])), m.box)
  tiles.setParts(board([leaf('m', 60, 60)]))
  let ended = false
  void tiles.endDrag().then(() => { ended = true })
  // a painter slow to answer: far past the old 1 s cap the pictures are still up
  await new Promise(r => setTimeout(r, 1300))
  assert.equal(ended, false, 'still up while the tile waits')
  assert.ok(tiles.pending() > 0)
  for (const c of p.calls) c.done()
  await settle()
  assert.equal(ended, true, 'gone after the answer')
  tiles.dispose()
})

test('a painter failure keeps the tile waiting for its redraw', async () => {
  const m = leaf('m', 50, 50)
  const p = painter()
  const tiles = new BitmapTiles({ width: 100, height: 100 }, board([m]), p.paint, { retryMs: 5 })
  tiles.setView(null, 1, 1)
  await settle()
  p.auto = false
  tiles.startDrag(splitForDrag([m], new Set(['m'])), m.box)
  tiles.setParts(board([leaf('m', 60, 60)]))
  p.failNext(1)
  let ended = false
  void tiles.endDrag().then(() => { ended = true })
  await settle(3)
  assert.ok(p.calls.length >= 2, 'the first paint failed and was tried again')
  assert.equal(ended, false, 'sheets stay up until the retry lands')
  p.calls.at(-1)!.done()
  await settle()
  assert.equal(ended, true)
  tiles.dispose()
})

test("a blob: URL's data: URL is let go when the URL is (forgetInlined), and fetched again if asked for after", async () => {
  const g2 = globalThis as Record<string, unknown>
  const saved = { fetch: g2.fetch, FileReader: g2.FileReader }
  let fetched = 0
  g2.fetch = async (u: string) => { fetched++; return { blob: async () => u } }
  g2.FileReader = class {
    result = ''
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    error = null
    readAsDataURL(b: string) { this.result = `data:image/png;base64,${Buffer.from(b).toString('base64')}`; queueMicrotask(() => this.onload?.()) }
  }
  try {
    const n = inlinedCount()
    const svg = '<image xlink:href="blob:app://x/1"/><image xlink:href="blob:app://x/2"/><image xlink:href="blob:app://x/1"/>'
    const out = await inlineBlobs(svg)
    assert.ok(!out.includes('blob:'))
    assert.equal(fetched, 2)
    assert.equal(inlinedCount(), n + 2)
    await inlineBlobs(svg)
    assert.equal(fetched, 2, 'kept while the URLs are')
    forgetInlined('blob:app://x/1')
    forgetInlined('blob:app://x/2')
    assert.equal(inlinedCount(), n)
  } finally {
    g2.fetch = saved.fetch
    g2.FileReader = saved.FileReader
  }
})
