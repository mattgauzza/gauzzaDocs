import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BUILTIN_BRUSHES } from '../src/shared/design/brushes'
import { newDesign } from '../src/shared/design/model'
import { applyDesignOp } from '../src/shared/ops/design'
import type { Layer } from '../src/shared/design/types'
import { ARRANGE_KEYS, brushChoices, brushForDesign, brushLibraryRows, canDropBelow, drawTarget, duplicateOps, groupTargets, layerDropOps, layerMenu, layerRows, moveRowOps, opacityEdit, rowDropZone, rowFlags, scopeAfterDuplicate, sharedValue } from '../src/renderer/src/design/layerRows'
import { hitTest } from '../src/renderer/src/design/selection'

test('brush choices put design definitions last and prefer them over stock and library copies', () => {
  const stock = BUILTIN_BRUSHES.find(brush => brush.id === 'taper')!
  const taper = { ...stock, name: 'My taper' }
  const leaf = { ...stock, id: 'leaf', name: 'Leaf' }
  const design = { ...newDesign('logo'), brushes: [taper] }

  assert.deepEqual(brushChoices(design, [stock, leaf, leaf]), [
    ...BUILTIN_BRUSHES.filter(brush => brush.id !== taper.id).map(def => ({ def, source: 'built-in' })),
    { def: leaf, source: 'library' },
    { def: taper, source: 'design' }
  ])
})

test('brush library rows give each shadowed app definition its own preview and delete target', () => {
  const taper = BUILTIN_BRUSHES.find(brush => brush.id === 'taper')!
  const appTaper = { ...taper, name: 'App taper' }
  const leaf = { ...taper, id: 'leaf', name: 'Design leaf' }
  const appLeaf = { ...leaf, name: 'App leaf' }
  const workshop = { ...taper, id: 'workshop', name: 'Workshop' }
  const design = { ...newDesign('logo'), brushes: [leaf, workshop] }
  const rows = brushLibraryRows(brushChoices(design, [appTaper, appLeaf, workshop]), [appTaper, appLeaf, workshop])
  assert.deepEqual(rows.filter(row => ['taper', 'leaf', 'workshop'].includes(row.def.id)), [
    { def: taper, removable: false, shadowed: false },
    { def: leaf, removable: false, shadowed: false },
    { def: workshop, removable: true, shadowed: false },
    { def: appTaper, removable: true, shadowed: true },
    { def: appLeaf, removable: true, shadowed: true }
  ])
  const usable = brushForDesign(design, appLeaf)
  assert.notEqual(usable.id, appLeaf.id)
  assert.deepEqual({ ...usable, id: appLeaf.id }, appLeaf)
  assert.deepEqual(brushForDesign({ ...design, brushes: [...design.brushes, usable] }, appLeaf), usable)
})

const layer: Layer = {
  id: 'rect', name: 'Rectangle', type: 'rect', visible: true, locked: false, opacity: 0.5,
  blend: 'normal', x: 0, y: 0, width: 10, height: 10, rotation: 0, scaleX: 1, scaleY: 1
}
const opacityOf = (l: Layer) => l.opacity

const maskedBoard = () => {
  const board = newDesign('logo').artboards[0]
  board.layers = [
    { ...layer, type: 'group', id: 'G', clip: true, children: ['M', 'A', 'B'].map(id => ({ ...layer, id })) },
    { ...layer, id: 'R' }
  ]
  return board
}

test('an expanded masked group puts the mask first and indents the clipped rows', () => {
  const board = maskedBoard()
  const rows = (open: string[]) => layerRows(board, new Set(open)).map(row => [row.layer.id, row.role, row.depth, row.parent])
  assert.deepEqual(rows(['G']), [
    ['R', 'layer', 0, null], ['G', 'masked', 0, null], ['M', 'mask', 1, 'G'],
    ['B', 'clipped', 2, 'G'], ['A', 'clipped', 2, 'G']
  ])
  assert.deepEqual(rows([]), [['R', 'layer', 0, null], ['G', 'masked', 0, null]])
  const group = board.layers[0]
  assert.equal(group.type, 'group')
  assert.deepEqual(group.children.map(child => child.id), ['M', 'A', 'B'])
})

test('drop zones reject dropping below a mask or before the row above it', () => {
  const open = new Set(['G'])
  const [, group, mask, front, back] = layerRows(maskedBoard(), open)
  assert.equal(canDropBelow(mask), false)
  assert.equal(canDropBelow(back), true)
  assert.equal(rowDropZone(mask, front, open, 0.75), null)
  assert.equal(rowDropZone(group, mask, open, 0.1), null)
  assert.equal(rowDropZone(group, mask, open, 0.5), 'into')
  assert.equal(rowDropZone(back, undefined, open, 0.75), 'after')
})


test('a queued row drop leaves a layer that became the active mask in place', async () => {
  const board = maskedBoard()
  const design = { ...newDesign('logo'), artboards: [board] }
  const file = { design, assets: {} }
  const open = new Set(['G'])
  const target = { id: 'R', zone: 'before' as const }
  assert.equal(layerDropOps(board, 'A', target, open).length, 1)

  // A previously queued move completes before the drop is resolved.
  const prior = await applyDesignOp(file, { op: 'move', layer: 'A', to: 'back' }, {})
  const current = prior.file!.design.artboards[0]
  const group = current.layers[0]
  assert.equal(group.type, 'group')
  assert.equal(group.children[0].id, 'A')
  assert.deepEqual(layerDropOps(current, 'A', target, open), [])
})

test('a queued row drop resolves its target index on the current board', async () => {
  const board = maskedBoard()
  const design = { ...newDesign('logo'), artboards: [board] }
  const file = { design, assets: {} }
  const open = new Set(['G'])
  const target = { id: 'B', zone: 'after' as const }
  const prior = await applyDesignOp(file, { op: 'move', layer: 'B', to: 'backward' }, {})
  const current = prior.file!.design.artboards[0]
  const ops = layerDropOps(current, 'R', target, open)
  const drop = await applyDesignOp(prior.file!, ops[0], {})
  const group = drop.file!.design.artboards[0].layers[0]
  assert.equal(group.type, 'group')
  assert.deepEqual(group.children.map(child => child.id), ['M', 'R', 'B', 'A'])
})

test('editor arrangement keeps the mask out of the movable sibling range', async () => {
  const board = maskedBoard()
  const design = { ...newDesign('logo'), artboards: [board] }
  const file = { design, assets: {} }
  assert.deepEqual(moveRowOps(board, ['M'], 'forward'), [])
  assert.deepEqual(moveRowOps(board, ['A'], 'backward'), [])
  assert.deepEqual(moveRowOps(board, ['M', 'A'], 'back'), [])
  const move = { op: 'move', layerIds: ['B'], to: 'back' }
  const editedOrder = async (op: { op: string; [key: string]: unknown }, preserveMaskOrder: boolean) => {
    const applied = await applyDesignOp(file, op, { preserveMaskOrder })
    const group = applied.file!.design.artboards[0].layers[0]
    assert.equal(group.type, 'group')
    return group.children.map(child => child.id)
  }
  assert.deepEqual(await editedOrder(move, true), ['M', 'B', 'A'])
  assert.deepEqual(await editedOrder(move, false), ['B', 'M', 'A'])
  assert.deepEqual(await editedOrder({ op: 'apply', ops: moveRowOps(board, ['B'], 'back') }, false), ['M', 'B', 'A'])
})

test('drawing goes into the scope or the one selected plain group', () => {
  const board = newDesign('logo').artboards[0]
  board.layers = [
    { ...layer, type: 'group', id: 'g', children: [] },
    { ...layer, type: 'group', id: 'mask', children: [layer], clip: true },
    { ...layer, type: 'instance', id: 'instance', component: 'component', overrides: {} }
  ]
  assert.equal(drawTarget(board, { ids: ['mask'], scope: 'g' }), 'g')
  assert.equal(drawTarget(board, { ids: ['g'], scope: null }), 'g')
  assert.equal(drawTarget(board, { ids: ['mask'], scope: null }), null)
  assert.equal(drawTarget(board, { ids: ['instance'], scope: null }), null)
  assert.equal(drawTarget(board, { ids: ['g', 'mask'], scope: null }), null)
  assert.equal(drawTarget(board, { ids: ['g'], scope: 'removed' }), 'g')
})

test('duplicate ops put copies in place or offset each layer', () => {
  assert.deepEqual(duplicateOps(['a', 'b'], true, 10), [
    { op: 'duplicate', layer: 'a' }, { op: 'duplicate', layer: 'b' }
  ])
  assert.deepEqual(duplicateOps(['a', 'b'], false, 10), [
    { op: 'duplicate', layer: 'a', dx: 10, dy: 10 }, { op: 'duplicate', layer: 'b', dx: 10, dy: 10 }
  ])
})

test('grouping uses effective siblings when a selected parent covers a selected child', () => {
  const board = newDesign('logo').artboards[0]
  board.layers = [
    { ...layer, type: 'group', id: 'g', children: [layer] },
    { ...layer, id: 'other' }
  ]
  assert.deepEqual(groupTargets(board, ['g', layer.id, 'other']), ['g', 'other'])
  assert.deepEqual(groupTargets(board, ['g', layer.id]), [])
  assert.deepEqual(groupTargets(board, [layer.id, 'other']), [])
})

test('duplicating an entered group makes its copy the drawing target', () => {
  const board = newDesign('logo').artboards[0]
  board.layers = ['entered', 'copy'].map(id => ({ ...layer, type: 'group', id, children: [] }))
  const ids = ['copy']
  const scope = scopeAfterDuplicate('entered', ['entered'], ids)
  assert.equal(drawTarget(board, { ids, scope }), 'copy')
  assert.equal(scopeAfterDuplicate('entered', [layer.id], ['child-copy']), 'entered')
  assert.equal(scopeAfterDuplicate('entered', ['entered', 'other'], ['group-copy', 'other-copy']), null)
})

test('move up and down keep the order of selected siblings and stop at the ends', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  board.layers = ['a', 'b', 'c', 'd'].map(id => ({ ...layer, id }))
  const ids = ['b', 'c']
  const up = await applyDesignOp({ design, assets: {} }, { op: 'apply', ops: moveRowOps(board, ids, 'forward') }, {})
  const atTop = up.file!.design.artboards[0]
  assert.deepEqual(atTop.layers.map(l => l.id), ['a', 'd', 'b', 'c'])
  assert.deepEqual(moveRowOps(atTop, ids, 'forward'), [])
  const down = await applyDesignOp(up.file!, { op: 'apply', ops: moveRowOps(atTop, ids, 'backward') }, {})
  assert.deepEqual(down.file!.design.artboards[0].layers.map(l => l.id), ['a', 'b', 'c', 'd'])
})

test('arrange uses the physical bracket keys and Shift', () => {
  assert.deepEqual(ARRANGE_KEYS, [
    { code: 'BracketRight', shift: false, to: 'forward' },
    { code: 'BracketRight', shift: true, to: 'front' },
    { code: 'BracketLeft', shift: false, to: 'backward' },
    { code: 'BracketLeft', shift: true, to: 'back' }
  ])
})

test('moving layers to either end keeps their order within each sibling list', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  const children = ['p', 'q', 'r', 's'].map(id => ({ ...layer, id }))
  board.layers = [
    { ...layer, type: 'group', id: 'group', children },
    ...['a', 'b', 'c', 'd', 'e'].map(id => ({ ...layer, id }))
  ]
  const ids = ['r', 'b', 'e', 'q']
  for (const [to, layers, nested] of [
    ['front', ['group', 'a', 'c', 'd', 'b', 'e'], ['p', 's', 'q', 'r']],
    ['back', ['b', 'e', 'group', 'a', 'c', 'd'], ['q', 'r', 'p', 's']]
  ] as const) {
    const result = await applyDesignOp({ design, assets: {} }, { op: 'apply', ops: moveRowOps(board, ids, to) }, {})
    const arranged = result.file!.design.artboards[0]
    assert.deepEqual(arranged.layers.map(l => l.id), layers)
    const group = arranged.layers.find(l => l.id === 'group')
    assert.ok(group?.type === 'group')
    assert.deepEqual(group.children.map(l => l.id), nested)
    assert.deepEqual(moveRowOps(arranged, ids, to), [])
    const bulk = await applyDesignOp({ design, assets: {} }, { op: 'move', layerIds: ids, to }, {})
    assert.deepEqual(bulk.file!.design.artboards[0].layers, arranged.layers)
  }
})

test('one move arranges over a thousand layers and leaves an already arranged selection untouched', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  const ids = Array.from({ length: 1001 }, (_, i) => `rect-${i}`)
  board.layers = [...ids, 'front'].map(id => ({ ...layer, id }))
  const op = { op: 'move', layerIds: [...ids].reverse(), to: 'forward' }
  const applied = await applyDesignOp({ design, assets: {} }, { op: 'apply', ops: [op] }, {})
  assert.deepEqual(applied.file!.design.artboards[0].layers.map(l => l.id), ['front', ...ids])
  assert.equal((await applyDesignOp(applied.file!, op, {})).file, undefined)
})

test('moving by id refuses missing layers and incompatible options before changing stacking', async () => {
  const design = newDesign('logo')
  design.artboards[0].layers = [layer, { ...layer, id: 'other' }]
  const file = { design, assets: {} }
  const op = { op: 'move', layerIds: [layer.id], to: 'front' }
  await assert.rejects(applyDesignOp(file, { ...op, layerIds: [layer.id, layer.name] }, {}), /No layer with id "Rectangle"/)
  for (const option of [{ layer: layer.id }, { part: 'Part' }, { allArtboards: true }]) {
    await assert.rejects(applyDesignOp(file, { ...op, ...option }, {}), /can't also use/)
  }
  await assert.rejects(applyDesignOp(file, { ...op, to: { parent: '' } }, {}), /takes front, back, forward or backward/)
  assert.deepEqual(design.artboards[0].layers.map(l => l.id), [layer.id, 'other'])
})

test('a hidden layer always shows its eye', () => {
  assert.deepEqual(rowFlags({ ...layer, visible: false }), { eye: 'shown', lock: 'hover' })
})

test('a locked layer always shows its lock', () => {
  assert.deepEqual(rowFlags({ ...layer, locked: true }), { eye: 'hover', lock: 'shown' })
})

test('a visible unlocked layer shows both controls on hover', () => {
  assert.deepEqual(rowFlags(layer), { eye: 'hover', lock: 'hover' })
})

test('matching values are shared across the selection', () => {
  assert.equal(sharedValue([layer, { ...layer, id: 'other' }], opacityOf), 0.5)
})

test('different values are mixed across the selection', () => {
  assert.equal(sharedValue([layer, { ...layer, id: 'other', opacity: 1 }], opacityOf), 'mixed')
  assert.equal(sharedValue([layer, { ...layer, id: 'other', blend: 'multiply' }], l => l.blend), 'mixed')
})

test('no selected layers have no shared value', () => {
  assert.equal(sharedValue([], opacityOf), null)
})

test('entering 100 changes an opacity just short of 1', () => {
  assert.equal(opacityEdit('100', 0.99999), 1)
  assert.equal(opacityEdit('100', 1), null)
  assert.equal(opacityEdit(null, 0.99999), null)
})


test('one apply sets opacity and blend on more than a thousand layers by id', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  board.layers = Array.from({ length: 1002 }, (_, i) => ({ ...layer, id: `rect-${i}` }))
  const layerIds = board.layers.slice(0, 1001).map(l => l.id)
  const result = await applyDesignOp({ design, assets: {} }, {
    op: 'apply', artboard: board.id, ops: [{ op: 'set', layerIds, props: { opacity: 0.25, blend: 'screen' } }]
  }, {})
  assert.equal(result.summary, 'set opacity and blend on 1001 layers')
  const changed = result.file!.design.artboards[0].layers
  assert.ok(changed.slice(0, 1001).every(l => l.opacity === 0.25 && l.blend === 'screen'))
  assert.deepEqual(changed[1001], board.layers[1001])
})

test('setting by layer ids refuses a missing id even when it matches a layer name', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  board.layers = [layer]
  await assert.rejects(applyDesignOp({ design, assets: {} }, {
    op: 'apply', artboard: board.id, ops: [{ op: 'set', layerIds: [layer.id, layer.name], props: { opacity: 0.25 } }]
  }, {}), /No layer with id "Rectangle"/)
  assert.equal(board.layers[0].opacity, 0.5)
})

test('one apply changes visibility and locks on more than a thousand exact layer ids', async () => {
  const design = newDesign('logo')
  const board = design.artboards[0]
  board.layers = Array.from({ length: 1002 }, (_, i) => ({ ...layer, id: `rect-${i}` }))
  const layerIds = board.layers.slice(0, 1001).map(l => l.id)
  const changed = await applyDesignOp({ design, assets: {} }, {
    op: 'apply', artboard: board.id, ops: [{ op: 'set', layerIds, props: { visible: false, locked: true } }]
  }, {})
  const result = changed.file!.design.artboards[0].layers
  assert.ok(result.slice(0, 1001).every(l => !l.visible && l.locked))
  assert.deepEqual(result[1001], board.layers[1001])

  const restored = await applyDesignOp(changed.file!, {
    op: 'set', artboard: board.id, layerIds, props: { visible: true, locked: false }
  }, {})
  assert.deepEqual(restored.file!.design.artboards[0].layers, board.layers)
})

test('setting by layer ids rejects malformed targets, incompatible options and unrelated properties', async () => {
  const design = newDesign('logo')
  design.artboards[0].layers = [layer]
  const file = { design, assets: {} }
  for (const layerIds of [[], [layer.id, ''], [layer.id, 1], layer.id]) {
    await assert.rejects(applyDesignOp(file, { op: 'set', layerIds, props: { opacity: 0.25 } }, {}), /nonempty list of layer ids/)
  }
  for (const option of [{ layer: layer.id }, { part: 'Part' }, { allArtboards: true }]) {
    await assert.rejects(applyDesignOp(file, { op: 'set', layerIds: [layer.id], props: { opacity: 0.25 }, ...option }, {}), /can't also use/)
  }
  await assert.rejects(applyDesignOp(file, { op: 'set', layerIds: [layer.id], props: { x: 5 } }, {}), /takes opacity, blend, visible or locked/)
})

test('a hidden locked layer offers Show, Unlock and Rename in the layer menu', () => {
  const menu = layerMenu([{ ...layer, visible: false, locked: true }], true)
  assert.deepEqual(menu.map(item => item.label || item.id), [
    'Rename', 'Duplicate', 'Delete', '-', 'Group', 'Ungroup', '-', 'Show', 'Unlock', '-',
    'Bring forward', 'Send backward', '-', 'Create component', 'Use as mask', 'Release mask', '-', 'Compact'
  ])
  assert.deepEqual(menu.filter(item => item.enabled).map(item => item.label), [
    'Rename', 'Duplicate', 'Delete', 'Show', 'Unlock', 'Bring forward', 'Send backward', 'Create component'
  ])
})

test('grouping and masking require siblings, and rename requires one layer', () => {
  const selected: Layer[] = [layer, { ...layer, id: 'other', visible: false, locked: true }]
  for (const siblings of [false, true]) {
    const menu = layerMenu(selected, siblings)
    for (const [label, enabled] of [['Group', siblings], ['Use as mask', siblings], ['Rename', false], ['Hide', true], ['Lock', true]]) {
      assert.equal(menu.find(item => item.label === label)?.enabled, enabled)
    }
  }
})

test('a mask group can be released or ungrouped', () => {
  const group: Layer = { ...layer, id: 'masked', type: 'group', children: [layer], clip: true }
  const menu = layerMenu([group], false)
  assert.equal(menu.find(item => item.label === 'Release mask')?.enabled, true)
  assert.equal(menu.find(item => item.label === 'Ungroup')?.enabled, true)
  assert.equal(layerMenu([{ ...group, clip: false }], false).find(item => item.label === 'Release mask')?.enabled, false)
})

test('Compact is offered on one group', () => {
  const group: Layer = { ...layer, id: 'g', type: 'group', children: [layer] }
  const compactOf = (sel: Layer[]) => layerMenu(sel, false).find(item => item.id === 'compact')?.enabled
  assert.equal(compactOf([group]), true)
  assert.equal(compactOf([layer]), false)
  assert.equal(compactOf([group, { ...group, id: 'h' }]), false)
})

test('context hits can find locked objects and selected members outside the current group scope', () => {
  const board = newDesign('logo').artboards[0]
  const locked = { ...layer, id: 'locked', locked: true, x: 20 }
  board.layers = [{ ...layer, id: 'group', type: 'group', children: [layer] }, locked]
  assert.equal(hitTest(board, [25, 5]), null)
  assert.equal(hitTest(board, [25, 5], { includeLocked: true })?.id, 'locked')
  assert.equal(hitTest(board, [5, 5])?.id, 'group')
  assert.equal(hitTest(board, [5, 5], { preferred: [layer.id] })?.id, layer.id)
})

test('brush library rows name the pack of a pack brush and leave it without a Delete or Export', () => {
  const taper = BUILTIN_BRUSHES.find(brush => brush.id === 'taper')!
  const inked = { ...taper, id: 'ink-1', name: 'Ink' }
  const mine = { ...taper, id: 'mine', name: 'Mine' }
  const design = newDesign('logo')
  const rows = brushLibraryRows(brushChoices(design, [inked, mine]), [inked, mine], new Map([['ink-1', 'Studio']]))
  assert.deepEqual(rows.filter(row => ['ink-1', 'mine', 'taper'].includes(row.def.id)), [
    { def: taper, removable: false, shadowed: false },
    { def: inked, removable: false, shadowed: false, pack: 'Studio' },
    { def: mine, removable: true, shadowed: false }
  ])
})

test('a shadowed pack brush row keeps its pack label and is not removable', () => {
  const taper = BUILTIN_BRUSHES.find(brush => brush.id === 'taper')!
  const inked = { ...taper, id: 'ink-1', name: 'Ink' }
  const designInk = { ...inked, name: 'Ink (design)' }
  const design = { ...newDesign('logo'), brushes: [designInk] }
  const rows = brushLibraryRows(brushChoices(design, [inked]), [inked], new Map([['ink-1', 'Studio']]))
  assert.deepEqual(rows.filter(row => row.def.id === 'ink-1'), [
    { def: designInk, removable: false, shadowed: false },
    { def: inked, removable: false, shadowed: true, pack: 'Studio' }
  ])
})

test('brush pack cards: delisted marketplace packs keep a card, folder packs show only in the folder list', async () => {
  const { brushPackCards } = await import('../src/renderer/src/shell/brushPackCards')
  const listed = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B', fromFolder: true }] as never[]
  const label = (id: string, source: 'marketplace' | 'local') => ({ id, name: id, version: '1.0.0', source })
  const cards = brushPackCards(listed, [label('a', 'marketplace'), label('gone', 'marketplace'), label('b', 'local'), label('mine', 'local')])
  assert.deepEqual(cards.market.map(p => p.id), ['a', 'b'])
  assert.deepEqual(cards.delisted.map(p => p.id), ['gone'])
  assert.deepEqual(cards.folder.map(p => p.id), ['b', 'mine'])
})
