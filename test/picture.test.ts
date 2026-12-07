import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { after, test } from 'node:test'
import { PICTURE_NEEDS_APP, loadFile, saveFile } from '../src/core/files'
import { pictureDrawing, runOffline } from '../src/core/ops'
import { isPicture, kindOf, lossy } from '../src/shared/kinds'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-picture-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))

/** A real width x height RGBA PNG, every pixel red. */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc = (b: Buffer) => {
    let c = 0xffffffff
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const sum = Buffer.alloc(4)
    sum.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, sum])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.set([8, 6, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [255, 0, 0, 255]).flat())])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ])
}

test('PNG and JPG files open in the design editor and save only by Ctrl+S', () => {
  for (const name of ['a.png', 'b.JPG', 'c.jpeg']) {
    assert.equal(kindOf(name), 'design')
    assert.ok(isPicture(name))
    assert.ok(lossy(name), `${name} is not autosaved: its save flattens the layers`)
  }
  assert.equal(kindOf('d.gif'), 'text')
  assert.ok(!isPicture('e.gdesign'))
})

test('a picture opens as one image layer on an artboard its size', async () => {
  const file = path.join(dir, 'Logo.png')
  const bytes = png(3, 2)
  fs.writeFileSync(file, bytes)
  const opened = await loadFile(file)
  assert.equal(opened.kind, 'design')
  assert.equal(opened.payload.kind, 'design')
  if (opened.payload.kind !== 'design') return
  const { design, assets } = opened.payload.file
  assert.equal(design.artboards.length, 1)
  const board = design.artboards[0]
  assert.deepEqual([board.name, board.width, board.height, board.background], ['Logo', 3, 2, null])
  assert.equal(board.layers.length, 1)
  const layer = board.layers[0]
  assert.equal(layer.type, 'image')
  if (layer.type !== 'image') return
  assert.deepEqual([layer.x, layer.y, layer.width, layer.height, layer.name], [0, 0, 3, 2, 'Logo'])
  assert.deepEqual(Buffer.from(assets[layer.asset]), bytes)
})

test('saving a picture writes the drawing it carries, and refuses without one', async () => {
  const file = path.join(dir, 'Photo.png')
  const before = png(2, 2)
  fs.writeFileSync(file, before)
  const opened = await loadFile(file)
  if (opened.payload.kind !== 'design') throw new Error('not a design')
  await assert.rejects(saveFile(file, opened.payload), new RegExp(PICTURE_NEEDS_APP.slice(0, 30)))
  assert.deepEqual(fs.readFileSync(file), before, 'a refused save leaves the picture as it was')
  // the drawing the app made is what lands, not a .gdesign zip
  await saveFile(file, { ...opened.payload, picture: new Uint8Array(png(4, 4)) })
  assert.deepEqual(fs.readFileSync(file), png(4, 4))
  assert.equal(fs.readFileSync(file).subarray(1, 4).toString('ascii'), 'PNG')
})

test("a picture's drawing is its first artboard at its pixel size, over white for a JPG", async () => {
  const file = path.join(dir, 'Pic.png')
  fs.writeFileSync(file, png(5, 4))
  const opened = await loadFile(file)
  if (opened.payload.kind !== 'design') throw new Error('not a design')
  const clear = await pictureDrawing(opened.payload.file, false)
  assert.deepEqual([clear.width, clear.height], [5, 4])
  assert.match(clear.svg, /<svg/)
  assert.doesNotMatch(clear.svg, /#ffffff/i)
  const opaque = await pictureDrawing(opened.payload.file, true)
  assert.match(opaque.svg, /#ffffff/i)
  assert.equal(opened.payload.file.design.artboards[0].background, null, 'the design itself is left alone')
})

test('a damaged picture is refused with a reason', async () => {
  const file = path.join(dir, 'Broken.jpg')
  fs.writeFileSync(file, Buffer.from('not a jpeg at all'))
  await assert.rejects(loadFile(file), /Broken\.jpg isn't a picture gauzzaDocs can read/)
})

test('a picture closed in the app can be read on disk, and an edit there is refused untouched', async () => {
  const file = path.join(dir, 'Closed.png')
  const before = png(6, 3)
  fs.writeFileSync(file, before)
  const read = (await runOffline(file, { op: 'read' })) as { artboards: { width: number; height: number }[] }
  assert.deepEqual([read.artboards[0].width, read.artboards[0].height], [6, 3])
  await assert.rejects(runOffline(file, { op: 'add', type: 'rect', w: 2, h: 2 }), new RegExp(PICTURE_NEEDS_APP.slice(0, 30)))
  assert.deepEqual(fs.readFileSync(file), before)
  assert.ok(!fs.existsSync(file + '.lock'), 'the lock is gone')
})

test('a picture over the size limits says how big it is and what the limit is', async () => {
  const file = path.join(dir, 'Huge.png')
  const head = png(1, 1)
  head.writeUInt32BE(10000, 16)
  head.writeUInt32BE(7000, 20)
  fs.writeFileSync(file, head)
  await assert.rejects(loadFile(file), /Huge\.png is 70 megapixels\. Pictures can be up to 50\.$/)
})
