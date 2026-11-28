import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'

// Always a fresh home, never inherited; set before the modules load.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-split-home-'))
process.env.GAUZZADOCS_HOME = home
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-split-work-'))

const h = await import('../src/core/history/index')
const { splitZip, joinZip } = await import('../src/core/history/split')
const {
  HISTORY_DIR, cleanupHistory, forgetHistory, historyKey, indexPath, listVersions, objectPath, objectsOf, putObject, readIndex, recordVersion,
  restoreVersion, showVersion, withLock, writeIndex,
} = h

const DAY = 24 * 60 * 60 * 1000
const sha = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex')
const KB = 1024
const FONT = crypto.randomBytes(1024 * KB)
const PNG = crypto.randomBytes(200 * KB)
const SMALL = crypto.randomBytes(10 * KB)
const asset = (b: Uint8Array, ext: string) => `assets/${sha(b)}.${ext}`

/** A .gdesign as the app writes it: design.json deflated, assets stored as they are, a deflated thumbnail. */
async function design(x: number, assets: [Uint8Array, string][] = [[FONT, 'ttf']]): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('design.json', JSON.stringify({ version: 1, pages: [{ layers: [{ id: 'a', x }] }] }), { compression: 'DEFLATE' })
  for (const [b, ext] of assets) zip.file(asset(b, ext), b, { compression: 'STORE' })
  zip.file('thumbnail.png', Buffer.alloc(500, 7), { compression: 'DEFLATE' })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

let seq = 0
const fresh = (name = 'poster.gdesign') => {
  const p = path.join(work, `${++seq}`, name)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  return p
}
const ctx = { authors: [{ name: 'Claude', by: 'agent' as const }] }
const matt = { authors: [{ name: 'Matt', by: 'person' as const }] }
/** Records `bytes` as a new version (never folded), as written at `at`. */
const record = (f: string, bytes: Uint8Array, at = Date.now()) => {
  fs.writeFileSync(f, bytes)
  return withLock(historyKey(f), () => recordVersion(f, bytes, { size: bytes.length, mtime: fs.statSync(f).mtimeMs }, ctx, { noFold: true, at }))
}
const dirSize = (dir: string): number => {
  let n = 0
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const p = path.join(dir, e.name)
    n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size
  }
  return n
}
const OBJECTS = path.join(HISTORY_DIR, 'objects')
const backdateAll = (dir = OBJECTS) => {
  const t = new Date(Date.now() - 2 * DAY)
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) backdateAll(p)
    else fs.utimesSync(p, t, t)
  }
}

test('splitZip cuts big stored assets and joinZip puts the exact bytes back', async () => {
  const bytes = await design(1, [[FONT, 'ttf'], [PNG, 'png'], [SMALL, 'png']])
  const s = splitZip(bytes)
  assert.ok(s)
  assert.equal(s.cuts.length, 2, 'the 10 KB asset is not cut')
  assert.deepEqual(s.cuts.map(c => c.ext).sort(), ['png', 'ttf'])
  assert.deepEqual(s.cuts.map(c => c.size).sort((a, b) => a - b), [PNG.length, FONT.length])
  for (const c of s.cuts) assert.deepEqual(Buffer.from(c.bytes), Buffer.from(bytes.subarray(c.at, c.at + c.size)))
  assert.ok(s.cuts[0].at < s.cuts[1].at, 'cuts are in ascending order')
  assert.equal(s.thin.length, bytes.length - FONT.length - PNG.length)
  assert.deepEqual(Buffer.from(joinZip(s.thin, s.cuts)), bytes)
})

test('splitZip gives null for a non-zip and for a zip with nothing to cut', async () => {
  assert.equal(splitZip(Buffer.from('not a zip at all, just some text')), null)
  assert.equal(splitZip(new Uint8Array(0)), null)
  assert.equal(splitZip(await design(1, [[SMALL, 'png']])), null)
  // a big asset stored deflated is not cut
  const zip = new JSZip()
  zip.file('design.json', '{}')
  zip.file(asset(FONT, 'ttf'), FONT, { compression: 'DEFLATE' })
  assert.equal(splitZip(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), null)
})

test('five versions sharing a 1 MB font keep it once, and each shows exactly', async () => {
  const f = fresh()
  const before = dirSize(OBJECTS)
  const all: Buffer[] = []
  for (let i = 1; i <= 5; i++) {
    const b = await design(i * 10)
    all.push(b)
    assert.ok(await record(f, b))
  }
  const grew = dirSize(OBJECTS) - before
  assert.ok(grew < 1.3 * 1024 * 1024, `objects grew by ${grew} bytes`)
  const vs = listVersions(f)
  assert.equal(vs.length, 5)
  for (const [i, v] of vs.entries()) {
    assert.equal(v.hash, sha(all[i]), 'hash stays the whole file')
    assert.ok(v.split, 'a .gdesign with a big asset is split')
    assert.equal(fs.existsSync(objectPath(v.hash)), false, 'no object named after the whole file')
    assert.deepEqual(Buffer.from(await showVersion(f, v.n)), all[i])
  }
  const fontHash = vs[0].split!.cuts[0].hash
  assert.ok(vs.every(v => v.split!.cuts[0].hash === fontHash))
})

test('restoring version 1 writes its exact bytes', async () => {
  const f = fresh()
  const v1 = await design(1, [[FONT, 'ttf'], [PNG, 'png']])
  const v2 = await design(2, [[FONT, 'ttf'], [PNG, 'png']])
  await record(f, v1)
  await record(f, v2)
  await restoreVersion(f, 1, matt)
  assert.deepEqual(fs.readFileSync(f), v1)
})

test('a damaged cut makes the version unreadable rather than wrong', async () => {
  const f = fresh()
  const b = await design(3, [[PNG, 'png']])
  await record(f, b)
  const v = listVersions(f)[0]
  const cut = v.split!.cuts[0].hash
  const raw = fs.readFileSync(objectPath(cut))
  fs.writeFileSync(objectPath(cut), Buffer.concat([raw.subarray(0, raw.length - 1), Buffer.from([raw[raw.length - 1] ^ 1])]))
  await assert.rejects(showVersion(f, v.n), /missing or damaged/)
  fs.writeFileSync(objectPath(cut), raw)
  assert.deepEqual(Buffer.from(await showVersion(f, v.n)), b)
})

test('folding replaces the thin part but never the shared font', async () => {
  const f = fresh()
  const a = await design(1)
  const b = await design(2)
  fs.writeFileSync(f, a)
  await withLock(historyKey(f), () => recordVersion(f, a, { size: a.length, mtime: 1 }, ctx))
  const first = listVersions(f)[0]
  fs.writeFileSync(f, b)
  await withLock(historyKey(f), () => recordVersion(f, b, { size: b.length, mtime: 2 }, ctx))
  const vs = listVersions(f)
  assert.equal(vs.length, 1, 'folded')
  assert.equal(vs[0].hash, sha(b))
  assert.ok(fs.existsSync(objectPath(first.split!.cuts[0].hash)), 'the font stays')
  assert.deepEqual(Buffer.from(await showVersion(f, 1)), b)
})

test('a fold from a split version to one without split drops the split', async () => {
  const f = fresh()
  const a = await design(1)
  const b = await design(2, [[SMALL, 'png']])
  fs.writeFileSync(f, a)
  await withLock(historyKey(f), () => recordVersion(f, a, { size: a.length, mtime: 1 }, ctx))
  fs.writeFileSync(f, b)
  await withLock(historyKey(f), () => recordVersion(f, b, { size: b.length, mtime: 2 }, ctx))
  const vs = listVersions(f)
  assert.equal(vs.length, 1)
  assert.equal(vs[0].split, undefined)
  assert.deepEqual(objectsOf(vs[0]), [sha(b)])
  assert.deepEqual(Buffer.from(await showVersion(f, 1)), b)
})

test('cleanup keeps a font the latest version uses; forget removes it unless another history uses it', async () => {
  fs.rmSync(HISTORY_DIR, { recursive: true, force: true })
  const f = fresh()
  const other = fresh('other.gdesign')
  const old = Date.now() - 10 * DAY
  const all: Buffer[] = []
  for (let i = 1; i <= 5; i++) {
    const b = await design(i)
    all.push(b)
    await record(f, b, i < 5 ? old + i * 1000 : Date.now())
  }
  const vs = listVersions(f)
  const font = vs[0].split!.cuts[0].hash
  const thins = vs.slice(0, 4).map(v => v.split!.thin)
  backdateAll()
  await cleanupHistory(Date.now(), 1) // a cap nothing meets: every unprotected version goes
  assert.deepEqual(listVersions(f).map(v => v.n), [5])
  for (const t of thins) assert.equal(fs.existsSync(objectPath(t)), false, 'old thin parts go')
  assert.ok(fs.existsSync(objectPath(font)), 'version 5 still uses the font')
  assert.deepEqual(Buffer.from(await showVersion(f, 5)), all[4])

  // another design's history uses the font too: forgetting this one keeps it
  await record(other, await design(99))
  backdateAll()
  assert.deepEqual(await forgetHistory(f), [])
  assert.equal(fs.existsSync(objectPath(vs[4].split!.thin)), false, 'its own thin part goes')
  assert.ok(fs.existsSync(objectPath(font)), 'the other history still uses the font')
  // and once nothing uses it, forgetting removes it
  const otherThin = listVersions(other)[0].split!.thin
  assert.deepEqual(await forgetHistory(other), [])
  assert.equal(fs.existsSync(objectPath(font)), false)
  assert.equal(fs.existsSync(objectPath(otherThin)), false)
})

test('an index written before splitting still shows and restores', async () => {
  const f = fresh()
  const v1 = await design(5)
  const v2 = await design(6)
  const h1 = await putObject(v1, 'gdesign')
  const h2 = await putObject(v2, 'gdesign')
  fs.writeFileSync(f, v2)
  const st = fs.statSync(f)
  const mk = (n: number, hash: string, size: number, mtime: number) => ({ n, firstAt: n, at: n, hash, size, mtime, authors: ctx.authors, summary: 'Edited' })
  writeIndex(historyKey(f), { path: f, versions: [mk(1, h1, v1.length, 1), mk(2, h2, v2.length, st.mtimeMs)] })
  assert.ok(fs.existsSync(indexPath(historyKey(f))))
  assert.equal(readIndex(historyKey(f))!.versions[0].split, undefined)
  assert.deepEqual(objectsOf(listVersions(f)[0]), [h1])
  assert.deepEqual(Buffer.from(await showVersion(f, 1)), v1)
  await restoreVersion(f, 1, matt)
  assert.deepEqual(fs.readFileSync(f), v1)
})

test('other kinds are never split', async () => {
  const f = fresh('bundle.zip')
  const b = await design(7)
  await record(f, b)
  const v = listVersions(f)[0]
  assert.equal(v.split, undefined)
  assert.ok(fs.existsSync(objectPath(v.hash)))
})
