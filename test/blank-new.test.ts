import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-blank-home-'))
process.env.GAUZZADOCS_HOME = home

test('blank new files: one made with New and left alone is untouched; asking twice says no the second time', async () => {
  const { BlankNewFiles } = await import('../src/core/blankNew')
  const { createFile } = await import('../src/core/files')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-blank-'))
  const b = new BlankNewFiles()
  for (const name of ['Untitled document.docx', 'Untitled document.html', 'Untitled document.md', 'Untitled spreadsheet.xlsx', 'Untitled.txt']) {
    const file = path.join(dir, name)
    await createFile(file)
    b.remember(file)
    assert.equal(b.takeUntouched(file), true, name)
    assert.equal(b.takeUntouched(file), false, `${name}: asking forgets it`)
  }
})

test('blank new files: kept when changed, renamed, gone, or never made with New', async () => {
  const { BlankNewFiles } = await import('../src/core/blankNew')
  const { createFile, saveFile } = await import('../src/core/files')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-blank-'))
  const b = new BlankNewFiles()

  const typed = path.join(dir, 'typed.html')
  await createFile(typed)
  b.remember(typed)
  await saveFile(typed, { kind: 'doc', html: '<p>hello</p>' })
  assert.equal(b.takeUntouched(typed), false, 'someone wrote in it')

  const renamed = path.join(dir, 'Untitled document.md')
  await createFile(renamed)
  b.remember(renamed)
  const to = path.join(dir, 'Notes.md')
  fs.renameSync(renamed, to)
  assert.equal(b.takeUntouched(to), false, 'a renamed file is kept')
  assert.equal(b.takeUntouched(renamed), false, 'and the old path is gone')

  const opened = path.join(dir, 'already here.txt')
  fs.writeFileSync(opened, '')
  assert.equal(b.takeUntouched(opened), false, 'a file opened, not made with New')

  const caseDiff = path.join(dir, 'Case.txt')
  await createFile(caseDiff)
  b.remember(caseDiff)
  if (process.platform === 'win32') assert.equal(b.takeUntouched(caseDiff.toUpperCase()), true, 'Windows paths ignore case')
})
