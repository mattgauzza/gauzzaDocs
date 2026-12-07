import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { loadFile } from '../src/core/files'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-binary-'))
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])

test('a picture gauzzaDocs does not edit is refused with a reason instead of opening as text', async () => {
  const file = path.join(dir, 'Screenshot.gif')
  fs.writeFileSync(file, PNG)
  await assert.rejects(loadFile(file), /Screenshot\.gif is a picture gauzzaDocs can't edit: it edits PNG and JPG.*drop it into a document, slide or design/)
  assert.deepEqual(fs.readFileSync(file), PNG, 'the file is left as it was')
})

test('another binary file is refused, whatever its extension', async () => {
  const file = path.join(dir, 'data.bin')
  fs.writeFileSync(file, Buffer.from([1, 2, 0, 3, 4]))
  await assert.rejects(loadFile(file), /data\.bin isn't a document.*can't open it/)
})

test('text files still open, UTF-16 ones too', async () => {
  const code = path.join(dir, 'notes.weird')
  fs.writeFileSync(code, 'plain text\n')
  assert.equal((await loadFile(code)).kind, 'text')
  const wide = path.join(dir, 'wide.txt')
  fs.writeFileSync(wide, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi\n', 'utf16le')]))
  assert.equal((await loadFile(wide)).kind, 'text')
})
