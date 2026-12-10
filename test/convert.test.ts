import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'

// Version history goes to a throwaway app data folder, never the real one.
process.env.GAUZZADOCS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-convert-home-'))

const { ConvertError, convertFile, convertPayload, readSource } = await import('../src/core/convert')
const { convertTargets, kindFormatsText, lossHint, normalizeFormat } = await import('../src/shared/convertFormats')
const { docBytes, loadDoc } = await import('../src/core/formats/doc')
const { loadSheet, sheetBytes } = await import('../src/core/formats/sheet')

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG = `data:image/png;base64,${PNG_B64}`

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gd-convert-'))
const write = (dir: string, name: string, content: string | Uint8Array) => {
  const f = path.join(dir, name)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, content)
  return f
}
const read = (f: string) => fs.readFileSync(f, 'utf8')
/** Runs fn and checks it fails with this ConvertError code (and a message matching re, when given). */
async function fails(fn: () => Promise<unknown>, code: string, re?: RegExp) {
  await assert.rejects(fn, (e: unknown) => {
    assert.ok(e instanceof ConvertError, `expected a ConvertError, got ${e}`)
    assert.equal(e.code, code, e.message)
    if (re) assert.match(e.message, re)
    return true
  })
}
/** Converts and checks the source was not changed in any way. */
async function convertKeepingSource(source: string, o: Parameters<typeof convertFile>[1]) {
  const before = { bytes: fs.readFileSync(source), mtime: fs.statSync(source).mtimeMs }
  const r = await convertFile(source, o)
  assert.deepEqual(fs.readFileSync(source), before.bytes)
  assert.equal(fs.statSync(source).mtimeMs, before.mtime)
  return r
}

test('format facts: targets per kind, names and hints', () => {
  assert.deepEqual(convertTargets('a.md'), ['html', 'docx'])
  assert.deepEqual(convertTargets('a.HTM'), ['md', 'docx'])
  assert.deepEqual(convertTargets('a.xlsx'), ['csv', 'tsv'])
  assert.deepEqual(convertTargets('a.pdf'), [])
  assert.equal(normalizeFormat('.HTM'), 'html')
  assert.equal(normalizeFormat('markdown'), 'md')
  assert.equal(kindFormatsText('a.md'), 'a document converts to html, md or docx')
  assert.match(lossHint('xlsx', 'csv'), /first sheet/)
})

test('html → md → html keeps the text, and a free name is picked when one is taken', async () => {
  const dir = tmp()
  const src = write(dir, 'notes.html', '<!doctype html><html><head><title>t</title></head><body><h1>Plan</h1><ul><li>One</li><li>Two</li></ul><p>A <a href="https://example.com">link</a>.</p></body></html>')
  write(dir, 'notes.md', 'already here\n')
  const r = await convertKeepingSource(src, { to: 'md' })
  assert.equal(r.path, path.join(dir, 'notes (2).md'))
  assert.deepEqual([r.from, r.to, r.live], ['html', 'md', false])
  assert.match(read(r.path), /^# Plan/m)
  assert.match(read(r.path), /\[link\]\(https:\/\/example\.com\)/)
  assert.equal(read(path.join(dir, 'notes.md')), 'already here\n')
  const back = await convertKeepingSource(r.path, { to: 'html' })
  assert.match(read(back.path), /<h1>Plan<\/h1>/)
  assert.deepEqual(back.lost, [])
})

test('md → docx → md: text, a table and a relative picture (embedded, then written beside the Markdown)', async () => {
  const dir = tmp()
  write(dir, 'pics/dot one.png', Buffer.from(PNG_B64, 'base64'))
  const src = write(dir, 'report.md', '# Report\n\nSome text.\n\n![dot](<pics/dot one.png>)\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n')
  const docx = await convertKeepingSource(src, { to: 'docx' })
  assert.deepEqual(docx.lost, [])
  assert.deepEqual(docx.notes, [])
  const zip = await JSZip.loadAsync(fs.readFileSync(docx.path))
  assert.equal(Object.values(zip.files).filter(f => !f.dir && f.name.startsWith('word/media/')).length, 1)

  const out = path.join(dir, 'out')
  const md = await convertKeepingSource(docx.path, { to: 'md', out: out + path.sep })
  assert.equal(md.path, path.join(out, 'report.md'))
  const text = read(md.path)
  assert.match(text, /^# Report/m)
  assert.match(text, /\| 1 \| 2 \|/)
  const link = text.match(/!\[[^\]]*\]\(<?([^)>]+)>?\)/)?.[1]
  assert.ok(link, text)
  assert.deepEqual(fs.readFileSync(path.join(out, link)), Buffer.from(PNG_B64, 'base64'))
  assert.equal(link, 'report images/image1.png')
  assert.match(md.notes.join('\n'), /1 picture saved in report images/)
  // no staging folder left behind
  assert.deepEqual(fs.readdirSync(out).sort(), ['report images', 'report.md'])
})

test('html → docx → html keeps formatting; a missing picture is named, not silently dropped', async () => {
  const dir = tmp()
  const src = write(dir, 'page.html', `<p><strong>bold</strong> and <span style="color: #c5221f">red</span></p><p><img src="${PNG}" alt="a"></p><p><img src="gone.png"></p>`)
  const docx = await convertKeepingSource(src, { to: 'docx' })
  assert.deepEqual(docx.notes, ['Picture not found, left out: gone.png'])
  const html = await convertKeepingSource(docx.path, { to: 'html' })
  const page = read(html.path)
  assert.match(page, /<strong>bold<\/strong>/)
  assert.match(page, /color: #c5221f/)
  assert.match(page, /<img\b[^>]*src="data:image\/png;base64,/)
})

test('md → html into another folder rewrites relative picture and link paths', async () => {
  const dir = tmp()
  write(dir, 'docs/img/x.png', Buffer.from(PNG_B64, 'base64'))
  const src = write(dir, 'docs/a.md', '![x](img/x.png) and [b](b.md) and [web](https://example.com/p)\n')
  const r = await convertKeepingSource(src, { to: 'html', out: path.join(dir, 'site', 'nested', 'a.html') })
  const page = read(r.path)
  assert.match(page, /src="\.\.\/\.\.\/docs\/img\/x\.png"/)
  assert.match(page, /href="\.\.\/\.\.\/docs\/b\.md"/)
  assert.match(page, /href="https:\/\/example\.com\/p"/)
})

test('what Markdown loses is named from the content', async () => {
  const dir = tmp()
  const src = write(dir, 'styled.html', '<p style="text-align: center">c <u>u</u> <span style="color: #f00">r</span> <mark>m</mark></p><table><tr><td colspan="2">x</td></tr></table>')
  const r = await convertKeepingSource(src, { to: 'md' })
  for (const l of ['text colors', 'highlights', 'underline', 'alignment', 'merged table cells']) assert.ok(r.lost.includes(l), `${l} missing from ${r.lost}`)
  const plain = await convertKeepingSource(write(dir, 'plain.html', '<p>plain</p>'), { to: 'md' })
  assert.deepEqual(plain.lost, [])
})

test('xlsx → csv/tsv → xlsx keeps values; other sheets and formulas are named as lost', async () => {
  const dir = tmp()
  const src = path.join(dir, 'budget.xlsx')
  fs.writeFileSync(src, await sheetBytes(src, { sheets: [
    { name: 'Costs', cells: { A1: { v: 'Item' }, B1: { v: 'Cost', s: { b: true } }, A2: { v: 'Desk' }, B2: { v: 300 }, A3: { v: 'Chair' }, B3: { v: 120 }, B4: { f: 'SUM(B2:B3)', v: 420 } } },
    { name: 'Notes', cells: { A1: { v: 'x' } } }
  ] }))
  const csv = await convertKeepingSource(src, { to: 'csv' })
  assert.match(read(csv.path), /^Item,Cost\r?\nDesk,300\r?\nChair,120\r?\n,420/)
  assert.ok(csv.lost.some(l => /other sheets \(Notes\)/.test(l)), String(csv.lost))
  assert.ok(csv.lost.includes('formulas (their last values are kept)'))
  assert.ok(csv.lost.includes('cell formatting'))
  const tsv = await convertKeepingSource(src, { to: 'tsv' })
  assert.match(read(tsv.path), /^Item\tCost/)
  const back = await convertKeepingSource(csv.path, { to: 'xlsx' })
  assert.deepEqual(back.lost, [])
  const wb = (await loadSheet(back.path)).workbook
  assert.equal(wb.sheets[0].cells.A2.v, 'Desk')
  assert.equal(Number(wb.sheets[0].cells.B2.v), 300)
  const viaTsv = await convertKeepingSource(tsv.path, { to: 'csv', out: path.join(dir, 'again.csv') })
  assert.equal(read(viaTsv.path), read(csv.path))
})

test('errors: missing, folder, empty or broken Word file, wrong kind, same format', async () => {
  const dir = tmp()
  await fails(() => convertFile(path.join(dir, 'nope.md'), { to: 'html' }), 'not_found')
  fs.mkdirSync(path.join(dir, 'folder.md'))
  await fails(() => convertFile(path.join(dir, 'folder.md'), { to: 'html' }), 'unreadable', /folder/)
  await fails(() => convertFile(write(dir, 'zero.docx', ''), { to: 'md' }), 'empty', /Word/)
  await fails(() => convertFile(write(dir, 'junk.docx', 'not a zip'), { to: 'md' }), 'unreadable', /valid Word/)
  const md = write(dir, 'a.md', '# A\n')
  await fails(() => convertFile(md, { to: 'xlsx' }), 'wrong_kind', /html, md or docx/)
  await fails(() => convertFile(md, { to: 'markdown' }), 'same_format')
  await fails(() => convertFile(write(dir, 'deck.pptx', 'x'), { to: 'pdf' }), 'wrong_kind', /File > Export/)
  await fails(() => convertFile(md, {}), 'usage')
  // nothing was written for any of them
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.md', 'deck.pptx', 'folder.md', 'junk.docx', 'zero.docx'])
})

test('the source is never the target, even with --force; an existing target needs --force', async () => {
  const dir = tmp()
  const md = write(dir, 'a.md', '# A\n')
  await fails(() => convertFile(md, { out: path.join(dir, 'A.MD'), force: true }), process.platform === 'win32' || fs.existsSync(path.join(dir, 'A.MD')) ? 'same_file' : 'same_format')
  await fails(() => convertFile(md, { to: 'html', out: path.join(dir, 'sub', '..', 'a.md'), force: true }), 'same_file')
  const existing = write(dir, 'a.html', '<p>old</p>')
  await fails(() => convertFile(md, { to: 'html', out: existing }), 'exists', /--force/)
  assert.equal(read(existing), '<p>old</p>')
  const r = await convertFile(md, { to: 'html', out: existing, force: true })
  assert.match(read(r.path), /<h1>A<\/h1>/)
  await fails(() => convertFile(md, { to: 'html', out: path.join(dir, 'b.txt') }), 'usage', /doesn't end in \.html/)
  // --out without an extension takes the format's
  const noExt = await convertFile(md, { to: 'docx', out: path.join(dir, 'new', 'deeper', 'b') })
  assert.equal(noExt.path, path.join(dir, 'new', 'deeper', 'b.docx'))
  assert.equal(read(md), '# A\n')
})

test('too large files are refused before they are read', async () => {
  const dir = tmp()
  const md = write(dir, 'big.md', 'x'.repeat(2048))
  process.env.GAUZZADOCS_CONVERT_MAX_MB = String(1 / 1024) // 1 KB
  try {
    await fails(() => convertFile(md, { to: 'html' }), 'too_large')
  } finally {
    delete process.env.GAUZZADOCS_CONVERT_MAX_MB
  }
})

test('encodings: Windows-1252 text is read as such (with a note); a BOM and CRLF line endings convert cleanly', async () => {
  const dir = tmp()
  const latin = write(dir, 'latin.html', Buffer.from([...Buffer.from('<p>caf'), 0xe9, ...Buffer.from(' cr'), 0xe8, ...Buffer.from('me</p>')]))
  const r = await convertKeepingSource(latin, { to: 'md' })
  assert.equal(read(r.path).trim(), 'café crème')
  assert.match(r.notes.join('\n'), /Windows-1252/)
  const bom = write(dir, 'bom.md', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('# Title\r\n\r\nLine one\r\nline two\r\n')]))
  const h = await convertKeepingSource(bom, { to: 'html' })
  const page = read(h.path)
  assert.ok(!page.includes('﻿') && !page.includes('\r'), JSON.stringify(page))
  assert.match(page, /<h1>Title<\/h1>/)
  assert.deepEqual(h.notes, [])
  const utf16 = write(dir, 'wide.csv', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\n1,é\n', 'utf16le')]))
  const x = await convertKeepingSource(utf16, { to: 'tsv' })
  assert.equal(read(x.path).replace(/\r/g, ''), 'a\tb\n1\té\n')
})

test('a failed write leaves no document and no pictures folder', async () => {
  const dir = tmp()
  const docx = path.join(dir, 'p.docx')
  fs.writeFileSync(docx, await docBytes(docx, `<p>x</p><p><img src="${PNG}"></p>`))
  const { payload } = await readSource(docx)
  const out = path.join(dir, 'out')
  fs.mkdirSync(path.join(out, 'p.md'), { recursive: true }) // a folder where the file should go
  await fails(() => convertPayload(docx, payload, path.join(out, 'p.md')), 'write_failed')
  assert.deepEqual(fs.readdirSync(out), ['p.md'])
  assert.deepEqual(fs.readdirSync(path.join(out, 'p.md')), [])
})

test('docx → md names what the Word file holds that the new file cannot', async () => {
  const dir = tmp()
  const src = path.join(dir, 'w.docx')
  fs.writeFileSync(src, await docBytes(src, '<p>body</p>'))
  // add a footer with text, which this editor (and Markdown) drops
  const zip = await JSZip.loadAsync(fs.readFileSync(src))
  zip.file('word/footer1.xml', '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Confidential</w:t></w:r></w:p></w:ftr>')
  fs.writeFileSync(src, await zip.generateAsync({ type: 'nodebuffer' }))
  assert.ok((await loadDoc(src)).lossyReasons?.includes('headers or footers'))
  const r = await convertKeepingSource(src, { to: 'md' })
  assert.ok(r.lost.includes('headers or footers'), String(r.lost))
})
