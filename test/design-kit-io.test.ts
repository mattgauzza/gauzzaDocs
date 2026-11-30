import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'
import { designIdOf } from '../src/core/design/kitStore'

test('finding a design id does not read the packed asset payload', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-kit-io-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'Kit.gdesign')
  const zip = new JSZip()
  zip.file('assets/unused.png', Buffer.alloc(1024 * 1024), { compression: 'STORE' })
  zip.file('design.json', JSON.stringify({ id: 'kit-id' }), { compression: 'DEFLATE' })
  await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))

  const readFile = fs.readFile
  t.mock.method(fs, 'readFile', (...args: Parameters<typeof readFile>) => {
    assert.notEqual(args[0], file, 'discovery must not buffer the whole archive')
    return readFile(...args)
  })
  const open = fs.open
  let bytes = 0
  t.mock.method(fs, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args)
    const read = handle.read.bind(handle)
    const countedRead = async (buffer: Buffer, offset: number, length: number, position: number) => {
      const result = await read(buffer, offset, length, position)
      bytes += result.bytesRead
      return result
    }
    handle.read = countedRead as typeof handle.read
    return handle
  })
  assert.equal(await designIdOf(file), 'kit-id')
  assert.ok(bytes > 0 && bytes < 1024, `expected metadata and manifest reads, got ${bytes} bytes`)
})

test('discovery reads a stored manifest from a ZIP with a prefix and archive comment', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-kit-io-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'Kit.gdesign')
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify({ id: 'stored-id' }))
  const archive = await zip.generateAsync({ type: 'nodebuffer', comment: 'archive comment' })
  await fs.writeFile(file, Buffer.concat([Buffer.from('prefix'), archive]))
  assert.equal(await designIdOf(file), 'stored-id')
})

test('discovery rejects a manifest whose packed or unpacked size exceeds the read budget', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-kit-io-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'Kit.gdesign')
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify({ id: 'kit-id' }))
  const archive = await zip.generateAsync({ type: 'nodebuffer' })
  const directory = archive.readUInt32LE(archive.length - 22 + 16)
  for (const field of [20, 24]) {
    const malformed = Buffer.from(archive)
    malformed.writeUInt32LE(100 * 1024 * 1024, directory + field)
    await fs.writeFile(file, malformed)
    assert.equal(await designIdOf(file), null)
  }
})

test('discovery reads ZIP64 directory and manifest sizes', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gd-kit-io-'))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'Kit.gdesign')
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify({ id: 'zip64-id' }))
  const archive = await zip.generateAsync({ type: 'nodebuffer' })
  const end = Buffer.from(archive.subarray(-22))
  const directoryAt = end.readUInt32LE(16)
  const directory = Buffer.from(archive.subarray(directoryAt, -22))
  const extra = Buffer.alloc(28)
  extra.writeUInt16LE(1, 0)
  extra.writeUInt16LE(24, 2)
  for (const [index, field] of [24, 20, 42].entries()) {
    extra.writeBigUInt64LE(BigInt(directory.readUInt32LE(field)), 4 + index * 8)
    directory.writeUInt32LE(0xffffffff, field)
  }
  directory.writeUInt16LE(extra.length, 30)
  const record = Buffer.alloc(56)
  record.writeUInt32LE(0x06064b50, 0)
  record.writeBigUInt64LE(44n, 4)
  record.writeUInt16LE(45, 12)
  record.writeUInt16LE(45, 14)
  record.writeBigUInt64LE(1n, 24)
  record.writeBigUInt64LE(1n, 32)
  record.writeBigUInt64LE(BigInt(directory.length + extra.length), 40)
  record.writeBigUInt64LE(BigInt(directoryAt), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeBigUInt64LE(BigInt(directoryAt + directory.length + extra.length), 8)
  locator.writeUInt32LE(1, 16)
  end.writeUInt32LE(0xffffffff, 8)
  end.writeUInt32LE(0xffffffff, 12)
  end.writeUInt32LE(0xffffffff, 16)
  await fs.writeFile(file, Buffer.concat([archive.subarray(0, directoryAt), directory, extra, record, locator, end]))
  assert.equal(await designIdOf(file), 'zip64-id')
})
