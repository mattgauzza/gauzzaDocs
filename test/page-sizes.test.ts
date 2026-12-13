import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'
import { docBytes, loadDoc } from '../src/core/formats/doc'
import { newDocHtml } from '../src/core/files'
import { htmlToMarkdown, markdownToHtml } from '../src/shared/convert'
import { PRESETS, designSize, newDesign } from '../src/shared/design/model'
import { applyDocOp } from '../src/shared/ops/doc'
import { applyDesignOp } from '../src/shared/ops/design'
import { DEFAULT_PAGE, describePage, mergeSetup, pageBox, pageInches, splitPageSetup, withPageSetup } from '../src/shared/pageSetup'
import { SIZE_PRESETS, findPreset, matchPreset, parseSize, presetsFor } from '../src/shared/pageSizes'

test('catalog: ids are unique, every preset is for something, and docs and designs share the paper', () => {
  const ids = SIZE_PRESETS.flatMap(p => [p.id, ...(p.aliases ?? [])])
  assert.equal(new Set(ids).size, ids.length)
  assert.ok(SIZE_PRESETS.every(p => p.uses.length && p.w > 0 && p.h > 0))
  for (const p of presetsFor('doc')) assert.ok(p.uses.includes('design'), `${p.id} is paper a design can use too`)
  // the ids designs were made with before the catalog still work
  for (const id of ['instagram', 'portrait', 'story', 'linkedin', 'x', 'youtube', 'logo', 'letter']) assert.ok(PRESETS[id], id)
  assert.deepEqual([PRESETS.letter.width, PRESETS.letter.height], [816, 1056])
  assert.deepEqual([PRESETS.a4.width, PRESETS.a4.height], [794, 1123])
  assert.equal(findPreset('TWITTER')?.id, 'x')
})

test('parseSize: presets, units on either side, and what is refused', () => {
  assert.equal(parseSize('A4', 'doc', 'in').preset?.id, 'a4')
  const book = parseSize('6x9in', 'doc', 'in')
  assert.deepEqual([book.w, book.h, book.preset], [6, 9, undefined])
  const mm = parseSize('210 x 297 mm', 'doc', 'in')
  assert.ok(Math.abs(mm.w - 8.268) < 0.001 && Math.abs(mm.h - 11.693) < 0.001)
  assert.deepEqual(Object.values(parseSize('8.5in x 11in', 'design', 'px')).slice(0, 2), [816, 1056])
  assert.deepEqual(Object.values(parseSize('1080x1350', 'design', 'px')).slice(0, 2), [1080, 1350])
  assert.throws(() => parseSize('2in x 3mm', 'doc', 'in'), /one unit/)
  assert.throws(() => parseSize('instagram', 'doc', 'in'), /isn't a size for documents/)
  assert.throws(() => parseSize('huge', 'design', 'px'), /Unknown size "huge".*instagram/)
  assert.equal(matchPreset(1123, 794, 'design')?.id, 'a4')
})

test('documents: any page size, typed in any unit, kept in the file', () => {
  const book = mergeSetup(DEFAULT_PAGE, { size: '7x10in' })
  assert.deepEqual([book.size, book.width, book.height, book.orientation], ['custom', 7, 10, 'portrait'])
  assert.equal(describePage(book), 'Custom 7" x 10", portrait, 1in margins')
  assert.deepEqual([pageBox(book).width, pageBox(book).height], [672, 960])
  // wider than tall: landscape, unless the orientation says otherwise
  const wide = mergeSetup(DEFAULT_PAGE, { size: '10x7in' })
  assert.deepEqual([wide.orientation, pageInches(wide).w, pageInches(wide).h], ['landscape', 10, 7])
  assert.equal(mergeSetup(DEFAULT_PAGE, { size: '10x7in', orientation: 'portrait' }).orientation, 'portrait')
  // a hand size that is a preset's is that preset
  assert.equal(mergeSetup(DEFAULT_PAGE, { size: '210x297mm' }).size, 'a4')
  assert.equal(mergeSetup(DEFAULT_PAGE, { size: '21.59 x 27.94 cm' }).size, 'letter')
  assert.throws(() => mergeSetup(DEFAULT_PAGE, { size: '24x36in' }), /at most 22in.*make a design/)
  assert.throws(() => mergeSetup(DEFAULT_PAGE, { size: 'instagram' }), /isn't a size for documents|Unknown paper size/)
  // going back to a preset drops the custom size
  const back = mergeSetup(book, { size: 'legal' })
  assert.deepEqual([back.size, back.width], ['legal', undefined])
  // a stored custom page keeps its orientation when other things change
  const turned = mergeSetup(mergeSetup(DEFAULT_PAGE, { size: '7x10in', orientation: 'landscape' }), { margins: { top: 0.5 } })
  assert.deepEqual([turned.size, turned.orientation, pageInches(turned).w], ['custom', 'landscape', 10])

  // HTML and Markdown keep it
  const html = withPageSetup('<p>Hi</p>', book, null)
  assert.match(html, /data-size="custom" data-width="7" data-height="10"/)
  assert.deepEqual(splitPageSetup(html).setup, book)
  assert.deepEqual(splitPageSetup(markdownToHtml(htmlToMarkdown(html))).setup, book)
})

test('documents: the pageSetup op takes a custom size and reports its name', () => {
  const r = applyDocOp('<p>Hi</p>', { op: 'pageSetup', size: '5.5x8.5in', margins: 0.5 })
  const report = applyDocOp(r.html!, { op: 'pageSetup' }).result as { document: { size: string; name: string; width: number } }
  // 5.5 x 8.5 is Statement
  assert.deepEqual([report.document.size, report.document.name], ['statement', 'Statement'])
  const c = applyDocOp('<p>Hi</p>', { op: 'pageSetup', size: '150x150mm' })
  const cr = applyDocOp(c.html!, { op: 'pageSetup' }).result as { document: { size: string; name: string; width: number } }
  assert.deepEqual([cr.document.size, cr.document.name, cr.document.width], ['custom', 'Custom 5.91" x 5.91"', 5.91])
  assert.throws(() => applyDocOp('<p>Hi</p>', { op: 'pageSetup', size: 'banana' }), /Unknown paper size "banana"/)
})

test('documents: a custom page goes into Word and comes back without loss', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-sizes-'))
  const file = path.join(dir, 'book.docx')
  const setup = mergeSetup(DEFAULT_PAGE, { size: '7x10in', margins: { top: 0.75, right: 0.75, bottom: 0.75, left: 0.75 } })
  fs.writeFileSync(file, await docBytes(file, withPageSetup('<p>Chapter one.</p>', setup, null)))
  const a = await loadDoc(file)
  assert.equal(a.lossy, false, String(a.lossyReasons))
  assert.deepEqual(splitPageSetup(a.html).setup, setup)
})

test('new documents: at a preset or any size', () => {
  assert.equal(newDocHtml(), '<p></p>')
  assert.match(newDocHtml('6x9in'), /data-size="trade"/) // a hand size that is a preset's is that preset
  assert.match(newDocHtml('a4', { orientation: 'landscape', margins: 0.5 }), /data-size="a4" data-orientation="landscape" data-margins="0.5,0.5,0.5,0.5"/)
  assert.match(newDocHtml('7x10in'), /data-size="custom" data-width="7" data-height="10"/)
  assert.throws(() => newDocHtml('poster-24x36'), /isn't a size for documents|Unknown paper size/)
})

test('designs: start and resize at any preset or size, in any unit, either way round', async () => {
  assert.deepEqual(designSize('a4'), { width: 794, height: 1123, name: 'A4', transparent: false, preset: 'a4' })
  assert.deepEqual([designSize('7x10in', 'landscape').width, designSize('7x10in', 'landscape').height], [960, 672])
  assert.deepEqual([designSize('story', 'landscape').width, designSize('story', 'landscape').height], [1920, 1080])
  assert.throws(() => designSize('9000x10'), /at most 8192/)
  const d = newDesign('business-card')
  assert.deepEqual([d.artboards[0].width, d.artboards[0].height, d.artboards[0].name], [336, 192, 'Business card'])
  assert.equal(newDesign('logo').artboards[0].background, null)

  let f = { design: newDesign('instagram'), assets: {} }
  f = (await applyDesignOp(f, { op: 'artboard', action: 'resize', size: 'a4', orientation: 'landscape' })).file!
  assert.deepEqual([f.design.artboards[0].width, f.design.artboards[0].height], [1123, 794])
  f = (await applyDesignOp(f, { op: 'artboard', action: 'resize', orientation: 'portrait' })).file!
  assert.deepEqual([f.design.artboards[0].width, f.design.artboards[0].height], [794, 1123])
  f = (await applyDesignOp(f, { op: 'artboard', action: 'add', size: '100x50mm' })).file!
  assert.deepEqual([f.design.artboards[1].width, f.design.artboards[1].height], [378, 189])
  await assert.rejects(applyDesignOp(f, { op: 'artboard', action: 'resize', size: 'nope' }), /Unknown size "nope"/)
  await assert.rejects(applyDesignOp(f, { op: 'artboard', action: 'resize', orientation: 'sideways' }), /orientation/)
})

// ---------- the CLI ----------

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-sizes-cli-home-'))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-sizes-cli-files-'))
const root = path.resolve(process.cwd())
before(() => {
  const r = spawnSync(process.execPath, ['scripts/build-cli.mjs'], { cwd: root, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
})
function gdocs(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(process.execPath, ['dist/cli.mjs', ...args], { cwd: root, env: { ...process.env, GAUZZADOCS_HOME: home, GDOCS_AGENT: '' }, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr }))
  })
}

test('gdocs new doc and new design take a preset or any size; gdocs sizes lists the presets', async () => {
  const doc = await gdocs('new', 'doc', 'Book', '--size', '7x10in', '--margins', '0.75', '--ext', 'md', '--dir', work, '--no-open', '--json')
  assert.equal(doc.code, 0, doc.stderr)
  const docFile = JSON.parse(doc.stdout).path as string
  assert.match(fs.readFileSync(docFile, 'utf8'), /data-size="custom" data-width="7" data-height="10" data-orientation="portrait" data-margins="0.75,0.75,0.75,0.75"/)
  assert.match((await gdocs('doc', 'page-setup', docFile)).stdout, /^Custom 7" x 10", portrait, 0\.75in margins/)

  const des = await gdocs('new', 'design', 'Card', '--size', 'business-card', '--orientation', 'portrait', '--dir', work, '--no-open', '--json')
  assert.equal(des.code, 0, des.stderr)
  // turned to portrait: 2in x 3.5in
  assert.match((await gdocs('design', 'read', JSON.parse(des.stdout).path)).stdout, /Business card {2}192x336/)

  const bad = await gdocs('new', 'doc', 'Poster', '--size', 'poster-24x36', '--dir', work, '--no-open')
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr, /isn't a size for documents|Unknown paper size/)
  assert.equal(fs.readdirSync(work).some(f => f.startsWith('Poster')), false)
  assert.notEqual((await gdocs('new', 'sheet', 'S', '--size', 'a4', '--dir', work, '--no-open')).code, 0)

  const list = await gdocs('sizes', '--for', 'doc', '--json')
  assert.equal(list.code, 0, list.stderr)
  const ids = (JSON.parse(list.stdout).presets as { id: string }[]).map(p => p.id)
  assert.ok(ids.includes('a4') && ids.includes('trade') && !ids.includes('instagram'))
  assert.match((await gdocs('sizes')).stdout, /Social media:\n {2}instagram/)
})
