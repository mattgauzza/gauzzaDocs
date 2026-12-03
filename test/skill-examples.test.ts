import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

// Every new example in the skill, `gdocs ops` and the CLI help runs through the real op or library path, as written.
const board = async () => {
  const { newDesign } = await import('../src/shared/design/model')
  return { design: newDesign('instagram'), assets: {} } as any
}
const oil = () => {
  const gb = JSON.parse(fs.readFileSync('plugins/brush-packs/oil/oil.gbrush', 'utf8'))
  return { libraryBrush: (id: string) => (gb.brushes as any[]).find(b => b.id === id) }
}
const skill = async () => (await import('../src/core/agentSkills')).skillText('0.5.0')
const opsMd = () => fs.readFileSync('src/shared/ops.md', 'utf8')
const helpSrc = () => fs.readFileSync('src/cli/design.ts', 'utf8')

/** The balanced {...} JSON object that starts at the first `{` at or after `from`. */
function object(text: string, from: number): string {
  const start = text.indexOf('{', from)
  let depth = 0
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1)
  }
  throw new Error('no object')
}

test('skill: the live painting lines run with Oil 2.0 brushes', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  const lines = (await skill()).split('\n').filter(l => l.startsWith('{"op":"add"') && /oil-(flat|filbert-loaded)/.test(l))
  assert.equal(lines.length, 2)
  let file = await board()
  for (const line of lines) file = (await applyDesignOp(file, JSON.parse(line), oil())).file ?? file
  const paths = file.design.artboards[0].layers.filter((l: any) => l.type === 'path')
  assert.deepEqual(paths.map((l: any) => file.design.brushes!.find((b: any) => b.id === l.brush).kind), ['bristle-curve', 'art'])
})

test('skill, ops and help: the inline bristle-curve brush runs as written', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  const texts = [await skill(), opsMd(), helpSrc()]
  for (const text of texts) {
    const at = text.indexOf('"brush":{"id":"my-bristle"')
    assert.ok(at >= 0, 'example has an id and a name')
    const props = JSON.parse(object(text, at))
    assert.equal(props.kind, 'bristle-curve')
    const file: any = (await applyDesignOp(await board(), { op: 'add', type: 'path', props: { d: 'M0 0L50 50', stroke: '#000000', strokeWidth: 8, brush: props } } as any, {})).file!
    const def = file.design.brushes!.find((b: any) => b.id === 'my-bristle')
    assert.equal(def.kind, 'bristle-curve')
    assert.ok(def.bristle.density > 0)
  }
  // the CLI help example is a whole props object
  const help = helpSrc()
  const whole = JSON.parse(object(help, help.indexOf('e.g. {"brush"') + 5))
  const file: any = (await applyDesignOp(await board(), { op: 'add', type: 'path', props: { d: 'M0 0L50 50', stroke: '#000000', strokeWidth: 8, ...whole } } as any, {})).file!
  assert.deepEqual(file.design.brushes[0].load, { ridges: 0.4, grooves: 0.3 })
})

test('skill and ops: the loaded brush runs through brushes add -', async () => {
  const { importBrushText } = await import('../src/core/design/brushLibrary')
  for (const text of [await skill(), opsMd()]) {
    const at = text.indexOf(`echo '{"id":"my-loaded"`)
    const json = object(text, at)
    const r = await importBrushText('standard-input.gbrush', JSON.stringify({ format: 1, brushes: [JSON.parse(json)] }), { strict: true })
    assert.equal(r.brushes.length, 1)
    assert.deepEqual(r.brushes[0].load, { ridges: 0.25, grooves: 0.2 })
  }
})

test('skill: the along stroke example runs on a path, line, rect and ellipse, and is refused on a fill', async () => {
  const { applyDesignOp } = await import('../src/shared/ops/design')
  const text = await skill()
  const stroke = JSON.parse(object(text, text.indexOf('--stroke \'{"type":"along"') + 9))
  let file = await board()
  for (const type of ['path', 'line', 'rect', 'ellipse']) {
    const props = type === 'path' ? { d: 'M0 0L50 50' } : { x: 10, y: 10, width: 80, height: 40 }
    file = (await applyDesignOp(file, { op: 'add', type, props: { ...props, fill: 'none', stroke, strokeWidth: 6 } } as any, {})).file ?? file
  }
  const layers = file.design.artboards[0].layers
  assert.equal(layers.length, 4)
  assert.ok(layers.every((l: any) => l.stroke.type === 'along'))
  await assert.rejects(applyDesignOp(file, { op: 'add', type: 'rect', props: { x: 0, y: 0, width: 10, height: 10, fill: stroke } } as any, {}), /Along-stroke/)
})

test('skill: names the same-id settings edit and one stroke per mark for loaded brushes', async () => {
  const text = await skill()
  assert.match(text, /same\s+definition with the same[\s\S]{0,20}id/)
  assert.match(text, /one stroke per mark is\s+enough/)
})
