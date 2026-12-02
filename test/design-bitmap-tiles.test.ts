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

const { BitmapTiles } = await import('../src/renderer/src/design/bitmapTiles')

const leaf = (key: string, x: number, y = 10, w = 10, h = 10, color = '#000'): LayerPart =>
  ({ key, html: `<rect id="l-${key}" x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`, box: { x, y, w, h } })
const board = (layers: LayerPart[]): BoardParts =>
  ({ open: '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">', background: '<rect width="100" height="100" fill="#fff"/>', layers, close: '</svg>' })

interface Call { svg: string; w: number; h: number; done: (fail?: boolean) => void }
/** A painter that answers when told (or at once with `auto`), failing when asked to. */
function painter(auto = true) {
  const calls: Call[] = []
  let failing = 0
  const paint = (svg: string, w: number, h: number) => new Promise<Uint8Array>((ok, no) => {
    const done = (fail = false) => fail ? no(new Error('painter gone')) : ok(new Uint8Array(w * h * 4))
    calls.push({ svg, w, h, done })
    if (failing > 0) { failing--; queueMicrotask(() => done(true)) } else if (auto) queueMicrotask(() => done())
  })
  return { paint, calls, failNext: (n: number) => { failing = n } }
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

test("a drag over layers lying above the moving one shows them over it around it first, then over the whole view", async () => {
  const low = leaf('low', 40, 40, 10, 10)
  const above = Array.from({ length: 20 }, (_, i) => leaf(`s${i}`, (i * 17) % 90, (i * 29) % 90, 8, 8))
  const parts = board([low, ...above])
  const p = painter()
  const tiles = new BitmapTiles({ width: 100, height: 100 }, parts, p.paint, { retryMs: 1 })
  tiles.setView(null, 1, 1)
  await settle()
  const n = p.calls.length
  const bits = tiles.startDrag(splitForDrag(parts.layers, new Set(['low'])), low.box) as unknown as { below: El; above: El }
  await settle()
  const drag = p.calls.slice(n)
  // a pair (below, then above see-through) near the layer first, smaller than the view
  assert.ok(drag[0].svg.includes('fill="#fff"') && !drag[1].svg.includes('fill="#fff"'))
  // near it only the layers around it are drawn; over the view, all of them
  const rects = (c: Call) => c.svg.split('<rect').length - 1
  assert.ok(rects(drag[1]) < rects(drag.at(-1)!), `${rects(drag[1])} near, ${rects(drag.at(-1)!)} over the view`)
  assert.equal(rects(drag.at(-1)!), above.length)
  assert.ok(tiles.dragStats?.stacked !== null)
  // in the end the whole view, one picture each side of the moving layer
  assert.equal(bits.below.children.length, 1)
  assert.equal(bits.above.children.length, 1)
  assert.equal(bits.above.children[0].width, 100)
  tiles.endDragNow()
  tiles.dispose()
})
