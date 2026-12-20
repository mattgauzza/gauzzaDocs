import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newDesign } from '../src/shared/design/model'
import { designToSvg } from '../src/shared/design/render'
import type { Artboard, DesignFile, Layer } from '../src/shared/design/types'
import { validateDesign } from '../src/shared/design/validate'
import { applyDesignOp } from '../src/shared/ops/design'
import { boardAlone, boardHash, carryLinks, linkGrafter, linkMove } from '../src/shared/ops/designLink'
import type { AgentOp } from '../src/shared/types'

const base = { visible: true, locked: false, opacity: 1, blend: 'normal' as const, rotation: 0, scaleX: 1, scaleY: 1, x: 100, y: 200, width: 300, height: 400 }
type GroupLayer = Layer & { type: 'group' }
const PIC = 'assets/' + 'a'.repeat(64) + '.png'
const run = async (f: DesignFile, op: AgentOp) => applyDesignOp(f, op)
const edit = async (f: DesignFile, op: AgentOp) => (await run(f, op)).file!
const hash = (f: DesignFile, i = 0) => boardHash(f.design, f.design.artboards[i])
const drawn = (f: DesignFile, i: number) => designToSvg(f.design, f.design.artboards[i].id, { mode: 'export', assets: {}, fonts: { get: () => null } } as never)
const alone = (f: DesignFile, i = 0) => boardAlone(f, f.design.artboards[i])

const original = (): DesignFile => {
  const design = newDesign('1024x1024')
  design.styles.colors = [{ name: 'Sky', color: '#aaccff' }]
  Object.assign(design.artboards[0], {
    id: 'board-i', name: 'I Codex dap', background: { type: 'color', color: '#ffffff' },
    layers: [
      { ...base, id: 'hands', name: 'Hands', type: 'group', children: [
        { ...base, id: 'coral', name: 'Coral', type: 'rect', fill: { type: 'style', ref: 'Sky' } },
        { ...base, id: 'mint', name: 'Mint', type: 'ellipse', fill: { type: 'color', color: '#88ddbb' } }
      ] },
      { ...base, id: 'photo', name: 'Photo', type: 'image', asset: PIC }
    ] as Layer[]
  })
  return { design, assets: { [PIC]: new Uint8Array([1, 2]) } }
}
/** A template as the real one is: every size an instance of a component whose box isn't an artboard's. */
const template = (): DesignFile => {
  const design = newDesign('1024x1024')
  const art = { ...base, id: 'old', name: 'Old', type: 'rect', x: -49, y: 0, width: 1128, height: 1130, fill: { type: 'color', color: '#111111' } }
  design.components = [{ id: 'icon', name: 'Icon', root: { ...art, id: 'root', name: 'Icon', type: 'group', fill: undefined, children: [art] } as unknown as GroupLayer }]
  const inst = (id: string, k: number): Layer => ({ ...base, id, name: 'Icon', type: 'instance', component: 'icon', overrides: {}, x: -49 * k, y: 0, width: 1128 * k, height: 1130 * k })
  Object.assign(design.artboards[0], { id: 'master', name: 'Master', layers: [inst('i1', 1)] })
  design.artboards.push({ ...design.artboards[0], id: 'small', name: 'iOS', width: 512, height: 512, layers: [inst('i2', 0.5)] })
  return { design, assets: {} }
}
const link = { path: 'WeClimb icon.gdesign', artboard: 'board-i', name: 'I Codex dap' }

test('linking adds a copy of the artboard that matches the original, and makes the component its layers', async () => {
  const o = original()
  const r = await run(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'icon' })
  const { design, assets } = r.file!
  const board = design.artboards.at(-1)!
  assert.equal(board.name, 'I Codex dap')
  assert.equal(boardHash(design, board), hash(o))
  assert.deepEqual(board.link, { ...link, here: hash(o), there: hash(o) })
  assert.equal(board.feeds, 'icon')
  assert.ok(assets[PIC])
  // every size shows the artboard, at the place the old contents had on it
  const at = (b: Artboard) => { const l = b.layers[0]; return [l.x, l.y, l.width, l.height] }
  assert.deepEqual(at(design.artboards[0]), [0, 0, 1024, 1024])
  assert.deepEqual(at(design.artboards[1]), [0, 0, 512, 512])
  const root = design.components[0].root
  assert.deepEqual([root.x, root.y, root.width, root.height, root.clip], [0, 0, 1024, 1024, true])
  assert.deepEqual(root.children.map(l => l.name), ['Artboard', 'Hands', 'Photo'])
  assert.match(drawn(r.file!, 1), /#88ddbb/i)
  // it opens as it was saved
  const notes: string[] = []
  assert.deepEqual(JSON.parse(JSON.stringify(validateDesign(JSON.parse(JSON.stringify(design)), notes))), JSON.parse(JSON.stringify(design)))
  assert.deepEqual(notes, [])
})

test('a change goes across either way, keeping ids, named colors and what did not change', async () => {
  let o = original()
  let t = await edit(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'icon' })
  const id = t.design.artboards.at(-1)!.id
  // the original changes
  o = await edit(o, { op: 'set', artboard: 'board-i', layer: 'mint', props: { fill: '#ff0000' } })
  t = await edit(t, { op: 'link', action: 'receive', artboard: id, source: alone(o), expect: hash(t, 2), settle: true })
  assert.equal(hash(t, 2), hash(o))
  assert.match(drawn(t, 0), /#ff0000/i)
  // the copy changes
  t = await edit(t, { op: 'set', artboard: id, layer: 'Photo', props: { x: 7 } })
  assert.notEqual(hash(t, 2), t.design.artboards[2].link!.here)
  const back = await run(o, { op: 'link', action: 'receive', artboard: 'board-i', source: alone(t, 2), expect: hash(o), from: 'App icon template' })
  o = back.file!
  assert.equal(hash(o), hash(t, 2))
  assert.equal((back.result as { hash: string }).hash, hash(o))
  assert.equal(o.design.artboards[0].layers[1].x, 7)
  assert.deepEqual(o.design.artboards[0].layers.map(l => l.id), ['hands', 'photo'])
  assert.deepEqual((o.design.artboards[0].layers[0] as GroupLayer).children[0].fill, { type: 'style', ref: 'Sky' })
  assert.equal(o.design.artboards[0].link, undefined)
})

test('a side that changed meanwhile refuses, and unlinking leaves the layers and the component', async () => {
  const o = original()
  let t = await edit(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'icon' })
  const id = t.design.artboards.at(-1)!.id
  await assert.rejects(run(t, { op: 'link', action: 'receive', artboard: id, source: alone(o), expect: 'x' }), /changed meanwhile/)
  // the component can't be drawn on the artboard it's made from
  await assert.rejects(run(t, { op: 'add', type: 'instance', artboard: id, props: { component: 'icon', x: 0, y: 0 } }), /made from it/)
  const components = t.design.components
  t = await edit(t, { op: 'link', action: 'unlink', artboard: id })
  assert.equal(t.design.artboards[2].link, undefined)
  assert.equal(t.design.artboards[2].feeds, undefined)
  assert.deepEqual(t.design.components, components)
  assert.equal(t.design.artboards[2].layers.length, 2)
})

test('what a size hides stays hidden, by the part\'s name, also after switching', async () => {
  const hidden = /data-name="Mint"[^>]*display="none"/
  const t0 = template()
  const root = t0.design.components[0].root as GroupLayer
  root.children.push({ ...root.children[0], id: 'old-photo', name: 'Mint', type: 'ellipse' } as Layer)
  ;(t0.design.artboards[1].layers[0] as Layer & { type: 'instance' }).overrides = { 'old-photo': { visible: false } }
  let t = await edit(t0, { op: 'link', action: 'set', to: 'new', link, source: alone(original()), feeds: 'icon' })
  assert.doesNotMatch(drawn(t, 0), hidden)
  assert.match(drawn(t, 1), hidden)
  const j = original()
  j.design.artboards[0].id = 'board-j'
  const group = j.design.artboards[0].layers[0] as GroupLayer
  // the same parts again in a hidden earlier try
  j.design.artboards[0].layers.push(JSON.parse(JSON.stringify(group).replace(/"id":"/g, '"id":"was-').replace('"visible":true', '"visible":false')))
  group.name = 'New hands'
  group.children[1].id = 'mint-j'
  t = await edit(t, { op: 'link', action: 'set', artboard: t.design.artboards[2].id, link: { ...link, artboard: 'board-j' }, source: alone(j) })
  assert.doesNotMatch(drawn(t, 0), hidden)
  assert.match(drawn(t, 1), hidden)
})

test('an instance already shaped like the artboard is filled by it', async () => {
  const t0 = template()
  Object.assign(t0.design.artboards[1].layers[0], { x: 0, y: 0, width: 512, height: 512 })
  const t = await edit(t0, { op: 'link', action: 'set', to: 'new', link, source: alone(original()), feeds: 'icon' })
  const l = t.design.artboards[1].layers[0]
  assert.deepEqual([l.x, l.y, l.width, l.height], [0, 0, 512, 512])
})

test('an artboard background can be a color or none', async () => {
  let t = template()
  t = await edit(t, { op: 'artboard', action: 'background', artboard: 'small', background: 'none' })
  assert.equal(t.design.artboards[1].background, null)
  t = await edit(t, { op: 'artboard', action: 'background', artboard: 'small', background: '#336699' })
  assert.deepEqual(t.design.artboards[1].background, { type: 'color', color: '#336699' })
  await assert.rejects(run(t, { op: 'artboard', action: 'background', artboard: 'small' }), /needs background/)
})

test('switching the artboard it follows keeps the component and the sizes', async () => {
  const o = original()
  let t = await edit(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'icon' })
  const sizes = JSON.stringify(t.design.artboards.slice(0, 2))
  const j = original()
  Object.assign(j.design.artboards[0], { id: 'board-j', name: 'J Codex Android', background: { type: 'color', color: '#003366' } })
  j.design.artboards[0].layers = j.design.artboards[0].layers.slice(1)
  t = await edit(t, { op: 'link', action: 'set', artboard: t.design.artboards[2].id, link: { ...link, artboard: 'board-j', name: 'J Codex Android' }, source: alone(j) })
  assert.equal(t.design.artboards[2].link!.artboard, 'board-j')
  assert.equal(t.design.artboards[2].name, 'J Codex Android')
  assert.equal(t.design.artboards[2].feeds, 'icon')
  assert.equal(JSON.stringify(t.design.artboards.slice(0, 2)), sizes)
  assert.deepEqual(t.design.components[0].root.children.map(l => l.name), ['Artboard', 'Background', 'Photo'])
})

test('ids taken elsewhere in the design are made new and come back as they were', async () => {
  const o = original()
  const t0 = template()
  t0.design.artboards[0].layers.push({ ...base, id: 'photo', name: 'Another', type: 'rect' } as Layer)
  const t = await edit(t0, { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'new' })
  const ids = t.design.artboards.flatMap(a => a.layers.map(l => l.id))
  assert.equal(new Set(ids).size, ids.length)
  assert.equal(t.design.components[1].name, 'I Codex dap')
  const back = await edit(o, { op: 'link', action: 'receive', artboard: 'board-i', source: alone(t, 2), expect: hash(o) })
  assert.deepEqual(back.design.artboards[0].layers.map(l => l.id), ['hands', 'photo'])
})

test('nested components come across once, and an undo keeps what the link last matched', async () => {
  let o = original()
  o = await edit(o, { op: 'component', action: 'create', artboard: 'board-i', layers: ['photo'], name: 'Badge' })
  let t = await edit(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'icon' })
  const before = t
  const n = t.design.components.length
  assert.equal(hash(t, 2), hash(o))
  o = await edit(o, { op: 'set', artboard: 'board-i', layer: 'mint', props: { x: 1 } })
  t = await edit(t, { op: 'link', action: 'receive', artboard: t.design.artboards[2].id, source: alone(o), expect: hash(t, 2), settle: true })
  assert.equal(t.design.components.length, n)
  assert.equal(hash(t, 2), hash(o))
  const undone = carryLinks(t.design, before.design)
  assert.equal(undone.artboards[2].link!.here, hash(o))
  assert.notEqual(boardHash(undone, undone.artboards[2]), undone.artboards[2].link!.here)
})

test('a copy of a linked artboard makes an ordinary one', async () => {
  const t = await edit(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(original()), feeds: 'icon' })
  const d = await edit(t, { op: 'artboard', action: 'add', source: { ...t, design: { ...t.design, artboards: [t.design.artboards[2]] } } })
  const copy = d.design.artboards.find(a => a.name === 'I Codex dap 2')!
  assert.equal(copy.link, undefined)
  assert.equal(copy.feeds, undefined)
})

test('which way a change goes', () => {
  const l = { ...link, here: 'a', there: 'b' }
  assert.equal(linkMove(l, 'a', 'b'), 'none')
  assert.equal(linkMove(l, 'x', 'x'), 'none')
  assert.equal(linkMove(l, 'x', 'b'), 'push')
  assert.equal(linkMove(l, 'a', 'y'), 'pull')
  assert.equal(linkMove(l, 'x', 'y'), 'ask')
})

test('a change brought in reaches the undo steps before it, and leaves the rest of them alone', async () => {
  let o = original()
  const linked = await edit(template(), { op: 'link', action: 'set', to: 'new', link, source: alone(o), feeds: 'icon' })
  const id = linked.design.artboards[2].id
  const later = await edit(linked, { op: 'artboard', action: 'rename', artboard: 'small', name: 'iPhone' })
  o = await edit(o, { op: 'set', artboard: 'board-i', layer: 'mint', props: { fill: '#ff0000' } })
  const now = await edit(later, { op: 'link', action: 'receive', artboard: id, source: alone(o), expect: hash(later, 2), settle: true })
  const step = linkGrafter(now, id)(linked)
  assert.equal(step.design.artboards[1].name, 'iOS')
  assert.equal(step.design.artboards[2], now.design.artboards[2])
  assert.equal(step.design.components[0], now.design.components[0])
  // a step from before there was a link is left as it was
  const t = template()
  assert.equal(linkGrafter(now, id)(t), t)
})
