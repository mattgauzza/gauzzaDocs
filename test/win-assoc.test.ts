import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { TYPES, regFile } from '../src/main/winAssoc'

test('every file type is in Open with and has an Edit in gauzzaDocs entry', () => {
  const text = regFile('C:\\Apps\\gauzzaDocs.exe')
  for (const [ext] of TYPES) {
    assert.ok(text.includes(`[HKEY_CURRENT_USER\\Software\\Classes\\.${ext}\\OpenWithProgids]\r\n"gauzzaDocs.${ext}"=""`), ext)
    const verb = `[HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.${ext}\\shell\\gauzzaDocs`
    assert.ok(text.includes(`${verb}]\r\n@="Edit in gauzzaDocs"`), ext)
    assert.ok(text.includes(`${verb}\\command]\r\n@="\\"C:\\\\Apps\\\\gauzzaDocs.exe\\" \\"%1\\""`), ext)
  }
})

test('the uninstaller removes every registered type, and only on a real uninstall', () => {
  const nsh = fs.readFileSync('build/installer.nsh', 'utf8')
  const removed = [...nsh.matchAll(/insertmacro removeFileType "(\w+)"/g)].map(m => m[1])
  assert.deepEqual(removed.sort(), TYPES.map(([ext]) => ext).sort())
  assert.match(nsh, /!macro customUnInstall\s+\$\{ifNot\} \$\{isUpdated\}/)
})
