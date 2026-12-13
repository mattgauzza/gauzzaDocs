import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'
import JSZip from 'jszip'
import { getSchema } from '@tiptap/core'
import { generateHTML, generateJSON } from '@tiptap/html'
import { EditorState, type Transaction } from '@tiptap/pm/state'
import type { Editor } from '@tiptap/core'
import { docBytes, loadDoc } from '../src/core/formats/doc'
import { applyPageSetup, pageSetupReport } from '../src/renderer/src/doc/pageSetup'
import { schemaExtensions } from '../src/renderer/src/doc/schema'
import { htmlToMarkdown, markdownToHtml } from '../src/shared/convert'
import { applyDocOp, printLayout } from '../src/shared/ops/doc'
import { isReadOp } from '../src/shared/ops/readOps'
import { DEFAULT_PAGE, type PageSetup, breakHtml, mergeSetup, pageBox, splitPageSetup, tidyBreaks, withPageSetup } from '../src/shared/pageSetup'

const LAND: PageSetup = { ...DEFAULT_PAGE, orientation: 'landscape' }
const A4: PageSetup = mergeSetup(DEFAULT_PAGE, { size: 'a4', margins: { top: 0.75, right: 0.75, bottom: 0.75, left: 0.75 } })

test('page setup: sizes, orientation and margins as the page on screen', () => {
  assert.deepEqual(pageBox(DEFAULT_PAGE), { width: 816, height: 1056, top: 96, right: 96, bottom: 96, left: 96, textW: 624, textH: 864 })
  assert.deepEqual([pageBox(LAND).width, pageBox(LAND).height, pageBox(LAND).textW], [1056, 816, 864])
  assert.deepEqual([pageBox(A4).width, pageBox(A4).height], [794, 1123])
  assert.throws(() => mergeSetup(DEFAULT_PAGE, { size: 'postcard' }), /Unknown paper size/)
  assert.throws(() => mergeSetup(DEFAULT_PAGE, { orientation: 'sideways' as 'portrait' }), /portrait or landscape/)
  assert.throws(() => mergeSetup(DEFAULT_PAGE, { margins: { left: 4, right: 4 } }), /less than 1in for text/)
  // margins that fit a portrait page may not fit when it is turned
  assert.throws(() => mergeSetup(mergeSetup(DEFAULT_PAGE, { margins: { top: 4, bottom: 4 } }), { orientation: 'landscape' }), /top and bottom margins/)
})

test('page setup: the marker rides last in the HTML and the default writes none', () => {
  assert.equal(withPageSetup('<p>a</p>', null, null), '<p>a</p>')
  assert.equal(withPageSetup('<p>a</p>', DEFAULT_PAGE, '#ffffff'), '<p>a</p>')
  const html = withPageSetup('<p>a</p>', LAND, '#fff8e1')
  assert.equal(html, '<p>a</p><div data-page-setup="" data-size="letter" data-orientation="landscape" data-margins="1,1,1,1" data-color="#fff8e1"></div>')
  assert.deepEqual(splitPageSetup(html), { setup: LAND, color: '#fff8e1', html: '<p>a</p>' })
  // set again, it replaces the old one
  assert.deepEqual(splitPageSetup(withPageSetup(html, A4, null)), { setup: A4, color: null, html: '<p>a</p>' })
})

test('page setup: a setup that repeats what is in force goes, and a break the app put in goes with it', () => {
  const plan = tidyBreaks(DEFAULT_PAGE, [{ setup: LAND, auto: true }, { setup: LAND, auto: true }, { setup: LAND, auto: false }, { setup: null, auto: false }, { setup: DEFAULT_PAGE, auto: true }])
  assert.deepEqual(plan, [{ setup: LAND, remove: false }, { setup: null, remove: true }, { setup: null, remove: false }, { setup: null, remove: false }, { setup: DEFAULT_PAGE, remove: false }])
})

test('pageSetup op on a closed document: reports, changes the whole document, and refuses a single page', () => {
  const html = `<h1>Plan</h1><p>one</p>${breakHtml(LAND, true)}<p>wide table</p>${breakHtml(DEFAULT_PAGE, true)}<p>after</p>`
  const read = applyDocOp(html, { op: 'pageSetup' })
  assert.equal(read.html, undefined)
  assert.deepEqual(read.result, {
    document: { size: 'letter', name: 'Letter', orientation: 'portrait', margins: DEFAULT_PAGE.margins, width: 8.5, height: 11, color: '#ffffff' },
    sections: [
      { block: 4, size: 'letter', name: 'Letter', orientation: 'landscape', margins: DEFAULT_PAGE.margins, width: 11, height: 8.5 },
      { block: 6, size: 'letter', name: 'Letter', orientation: 'portrait', margins: DEFAULT_PAGE.margins, width: 8.5, height: 11 }
    ]
  })
  assert.equal(isReadOp({ op: 'pageSetup' }), true)
  assert.equal(isReadOp({ op: 'pageSetup', orientation: 'landscape' }), false)

  // margins over the whole document: every section takes them and keeps its own orientation
  const m = applyDocOp(html, { op: 'pageSetup', margins: 0.5, color: 'FFF8E1' })
  const after = applyDocOp(m.html!, { op: 'pageSetup' }).result as { document: { margins: { top: number }; color: string }; sections: { orientation: string; margins: { left: number } }[] }
  assert.equal(after.document.margins.top, 0.5)
  assert.equal(after.document.color, '#fff8e1')
  assert.deepEqual(after.sections.map(s => [s.orientation, s.margins.left]), [['landscape', 0.5], ['portrait', 0.5]])

  // one orientation for all: the sections say nothing new, and the breaks the app put in for them go
  const all = applyDocOp(html, { op: 'pageSetup', orientation: 'landscape' })
  assert.equal(all.html, '<h1>Plan</h1>\n<p>one</p>\n<p>wide table</p>\n<p>after</p><div data-page-setup="" data-size="letter" data-orientation="landscape" data-margins="1,1,1,1"></div>')

  assert.throws(() => applyDocOp(html, { op: 'pageSetup', orientation: 'landscape', page: 2 }), /needs the document open/)
  assert.throws(() => applyDocOp(html, { op: 'pageSetup', size: 'huge' }), /Unknown paper size/)
})

test('other ops leave the page setup alone: the marker stays last and out of the text', () => {
  const html = withPageSetup('<h1>Plan</h1><p>one</p>', LAND, null)
  assert.equal((applyDocOp(html, { op: 'read' }).result as { content: string }).content, '# Plan\n\none\n')
  assert.equal((applyDocOp(html, { op: 'read', format: 'html' }).result as { content: string }).content, html)
  assert.equal((applyDocOp(html, { op: 'info' }).result as { blocks: number }).blocks, 2)
  for (const op of [{ op: 'append', content: 'two' }, { op: 'prepend', content: 'zero' }, { op: 'write', content: '# New' }]) {
    const out = applyDocOp(html, op).html!
    assert.deepEqual(splitPageSetup(out).setup, LAND, op.op)
    assert.match(out, /<div data-page-setup=""[^>]*><\/div>$/, op.op)
  }
  // content that brings its own setup replaces it
  const own = applyDocOp(html, { op: 'write', format: 'html', content: withPageSetup('<p>x</p>', A4, null) }).html!
  assert.deepEqual(splitPageSetup(own).setup, A4)
})

test('markdown keeps the document setup and section breaks, and the editor reads them back', () => {
  const html = withPageSetup(`<h1>A</h1><p>one</p>${breakHtml(LAND, true)}<p>two</p>`, A4, '#fff8e1')
  const md = htmlToMarkdown(html)
  assert.equal(md, '# A\n\none\n\n<div data-size="letter" data-orientation="landscape" data-margins="1,1,1,1" data-auto="" style="page-break-after: always"></div>\n\ntwo\n\n<div data-page-setup="" data-size="a4" data-orientation="portrait" data-margins="0.75,0.75,0.75,0.75" data-color="#fff8e1"></div>\n')
  const back = markdownToHtml(md)
  assert.deepEqual([splitPageSetup(back).setup, splitPageSetup(back).color], [A4, '#fff8e1'])
  const json = generateJSON(splitPageSetup(back).html, schemaExtensions())
  const brk = json.content.find((n: { type: string }) => n.type === 'pageBreak')
  assert.deepEqual({ ...brk.attrs }, { setup: LAND, auto: true })
  // and written by the editor, a plain page break is as it always was
  assert.match(generateHTML(generateJSON('<p>a</p><div class="page-break"></div>', schemaExtensions()), schemaExtensions()), /<div class="page-break" style="page-break-after: always;?"><\/div>/)
  assert.match(generateHTML(json, schemaExtensions()), /<div class="page-break" data-size="letter" data-orientation="landscape" data-margins="1,1,1,1" data-auto="" style="page-break-after: always;?"><\/div>/)
})

test('docx: page size, orientation, margins, page color and sections go into Word and come back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-page-'))
  const file = path.join(dir, 'report.docx')
  const html = withPageSetup(`<h1>Report</h1><p>Intro.</p>${breakHtml(LAND, true)}<p>The wide table.</p>${breakHtml(A4)}<p>Appendix.</p>`, mergeSetup(DEFAULT_PAGE, { size: 'legal', margins: { left: 1.5 } }), '#fff8e1')
  fs.writeFileSync(file, await docBytes(file, html))
  const zip = await JSZip.loadAsync(fs.readFileSync(file))
  const xml = await zip.file('word/document.xml')!.async('string')
  const sects = [...xml.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map(m => m[0])
  assert.equal(sects.length, 3)
  // each section's settings sit where it ends: legal portrait, then letter landscape, then A4 as the body's own
  assert.match(sects[0], /<w:pgSz w:w="12240" w:h="20160"\/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160"/)
  assert.match(sects[1], /<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/)
  assert.match(sects[2], /<w:pgSz w:w="11906" w:h="16838"\/>\s*<w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/)
  assert.match(xml, /<w:sectPr\b[\s\S]*<\/w:sectPr>\s*<\/w:body>/)
  assert.match(xml, /<w:background w:color="FFF8E1"\/><w:body>/)
  assert.match(await zip.file('word/settings.xml')!.async('string'), /<w:displayBackgroundShape\/>/)
  assert.doesNotMatch(xml, /gdsec-/)

  const a = await loadDoc(file)
  assert.equal(a.lossy, false, String(a.lossyReasons))
  const page = splitPageSetup(a.html)
  assert.equal(page.setup!.size, 'legal')
  assert.equal(page.setup!.margins.left, 1.5)
  assert.equal(page.color, '#fff8e1')
  const report = applyDocOp(a.html, { op: 'pageSetup' }).result as { sections: { size: string; orientation: string; margins: { top: number } }[] }
  assert.deepEqual(report.sections.map(s => [s.size, s.orientation, s.margins.top]), [['letter', 'landscape', 1], ['a4', 'portrait', 0.75]])
  assert.match(a.html, /Intro\.<\/p><div class="page-break"[^>]*data-orientation="landscape"[^>]*><\/div><p>The wide table\./)
  assert.doesNotMatch(a.html, /gdsec-/)
  // saved again from what was loaded, it is the same
  fs.writeFileSync(file, await docBytes(file, a.html))
  const b = await loadDoc(file)
  assert.deepEqual(applyDocOp(b.html, { op: 'pageSetup' }).result, applyDocOp(a.html, { op: 'pageSetup' }).result)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('print: each section on a named page of its own size and margins', () => {
  const one = printLayout(withPageSetup('<p>a</p>', LAND, null))
  assert.match(one.css, /@page \{ size: 11in 8\.5in; margin: 1in 1in 1in 1in \}/)
  assert.equal(one.body, '<p>a</p>')
  const two = printLayout(`<p>a</p>${breakHtml(LAND, true)}<p>b</p>`)
  assert.match(two.css, /@page \{ size: 8\.5in 11in;[^}]*\}\n@page gdsec1 \{ size: 11in 8\.5in;/)
  assert.match(two.body, /^<div class="gd-print-section"><p>a<\/p><\/div>\n<div class="gd-print-section" style="page: gdsec1"><p>b<\/p><\/div>$/)
})

// ---------- the open document: one page gets its own setup ----------

const schema = getSchema(schemaExtensions())
/** An editor as far as applyPageSetup uses one: a state, and a view that applies what is dispatched. */
function fakeEditor(blocks: unknown[]) {
  let state = EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content: blocks }) })
  const ed = { get state() { return state }, view: { dispatch: (tr: Transaction) => void (state = state.apply(tr)) } }
  return ed as unknown as Editor
}
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
const shape = (ed: Editor) => {
  const out: string[] = []
  ed.state.doc.forEach(n => out.push(n.type.name === 'pageBreak' ? `break:${n.attrs.setup ? n.attrs.setup.orientation : 'plain'}${n.attrs.auto ? ':auto' : ''}` : n.textContent))
  return out
}
/** Where pages start when each paragraph is a page of its own. */
const starts = (ed: Editor) => {
  const out: number[] = []
  ed.state.doc.forEach((n, pos) => n.type.name !== 'pageBreak' && out.push(pos))
  return out
}

test('one page of the open document: breaks go in around it, and come out again when it is set back', () => {
  const ed = fakeEditor([p('one'), p('two'), p('three')])
  const at = starts(ed)
  assert.equal(applyPageSetup(ed, { patch: { orientation: 'landscape' }, page: 2 }, at), true)
  assert.deepEqual(shape(ed), ['one', 'break:landscape:auto', 'two', 'break:portrait:auto', 'three'])
  assert.equal(ed.state.doc.attrs.page, null)
  assert.deepEqual(pageSetupReport(ed.state.doc).sections.map(s => [s.block, s.orientation]), [[3, 'landscape'], [5, 'portrait']])
  // the same again changes nothing
  assert.equal(applyPageSetup(ed, { patch: { orientation: 'landscape' }, page: 2 }, starts(ed)), false)
  // the first page: the document's own setup changes, and the page after keeps what it had
  applyPageSetup(ed, { patch: { orientation: 'landscape' }, page: 1 }, starts(ed))
  assert.deepEqual(shape(ed), ['one', 'two', 'break:portrait:auto', 'three'])
  assert.equal((ed.state.doc.attrs.page as unknown as PageSetup).orientation, 'landscape')
  // the whole document portrait: nothing is left to say, so the breaks and the marker go
  applyPageSetup(ed, { patch: { orientation: 'portrait' } }, starts(ed))
  assert.deepEqual(shape(ed), ['one', 'two', 'three'])
  assert.equal(ed.state.doc.attrs.page, null)
  assert.throws(() => applyPageSetup(ed, { patch: { orientation: 'landscape' }, page: 9 }, starts(ed)), /only 3 pages/)
  assert.throws(() => applyPageSetup(ed, { patch: { orientation: 'landscape' }, page: 2 }, null), /without pages/)
})

test("one page that a page break already starts: the person's break carries the setup and stays when it is set back", () => {
  const ed = fakeEditor([p('one'), { type: 'pageBreak' }, p('two'), p('three')])
  applyPageSetup(ed, { patch: { size: 'a4' }, page: 2 }, starts(ed))
  assert.deepEqual(shape(ed), ['one', 'break:portrait', 'two', 'break:portrait:auto', 'three'])
  assert.equal(pageSetupReport(ed.state.doc).sections[0].size, 'a4')
  // the last page: nothing follows it, so only one break
  applyPageSetup(ed, { patch: { orientation: 'landscape' }, page: 3 }, starts(ed))
  assert.deepEqual(shape(ed), ['one', 'break:portrait', 'two', 'break:landscape:auto', 'three'])
  applyPageSetup(ed, { patch: { size: 'letter', orientation: 'portrait' }, color: '#fff8e1' }, starts(ed))
  assert.deepEqual(shape(ed), ['one', 'break:plain', 'two', 'three'])
  assert.equal(ed.state.doc.attrs.pageColor, '#fff8e1')
})

// ---------- the CLI ----------

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-page-cli-home-'))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-page-cli-files-'))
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

test('gdocs doc orientation and page-setup: show, change, and say why one page needs the app', async () => {
  const f = path.join(work, 'notes.md')
  fs.writeFileSync(f, '# Notes\n\nHello.\n')
  assert.match((await gdocs('doc', 'orientation', f)).stdout, /^Letter, portrait, 1in margins\n$/)
  const set = await gdocs('doc', 'orientation', f, 'landscape')
  assert.equal(set.code, 0, set.stderr)
  assert.match(set.stdout, /The document is now landscape\.\nLetter, landscape, 1in margins/)
  assert.match(fs.readFileSync(f, 'utf8'), /^# Notes\n\nHello\.\n\n<div data-page-setup="" data-size="letter" data-orientation="landscape" data-margins="1,1,1,1"><\/div>\n$/)

  const r = await gdocs('doc', 'page-setup', f, '--size', 'a4', '--margins', '0.75', '--left', '1.25', '--color', '#fff8e1', '--json')
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).document, { size: 'a4', name: 'A4', orientation: 'landscape', margins: { top: 0.75, right: 0.75, bottom: 0.75, left: 1.25 }, width: 11.69, height: 8.27, color: '#fff8e1' })
  assert.match((await gdocs('doc', 'page-setup', f)).stdout, /^A4, landscape, margins top 0\.75in, right 0\.75in, bottom 0\.75in, left 1\.25in, page color #fff8e1\n$/)
  // reading the document is still just its text
  assert.equal((await gdocs('read', f)).stdout.trim(), '# Notes\n\nHello.')

  const one = await gdocs('doc', 'orientation', f, 'portrait', '--page', '2')
  assert.notEqual(one.code, 0)
  assert.match(one.stderr + one.stdout, /needs the document open in gauzzaDocs/)
  const bad = await gdocs('doc', 'page-setup', f, '--margins', '5')
  assert.notEqual(bad.code, 0)
  assert.match(bad.stderr + bad.stdout, /less than 1in for text/)
})
