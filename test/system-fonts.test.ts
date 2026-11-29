import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fontNameSource, installedFamilies } from '../src/core/systemFonts'
import { fontKey } from '../src/shared/pdf/fontNames'

test('installedFamilies: an empty answer (a failed reg query) is asked again, a real one is kept', async () => {
  const real = fontNameSource.read
  try {
    let asked = 0
    fontNameSource.read = async () => (asked++, [])
    assert.equal((await installedFamilies()).size, 0)
    // the next read asks again rather than reporting every font missing until the app restarts
    fontNameSource.read = async () => (asked++, ['Arial Bold (TrueType)'])
    const set = await installedFamilies()
    assert.equal(asked, 2)
    assert.ok(set.has(fontKey('Arial')) && set.has(fontKey('Arial Bold')))
    // once something is found, it's kept
    fontNameSource.read = async () => (asked++, [])
    assert.ok((await installedFamilies()).has(fontKey('Arial')))
    assert.equal(asked, 2)
  } finally {
    fontNameSource.read = real
  }
})
