import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { generateHTML, generateJSON } from '@tiptap/html'

// Version history goes to a throwaway app data folder, never the real one.
process.env.GAUZZADOCS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-charts-home-'))

const {
  CHART_ATTR, bakeCharts, chartHash, chartImgHtml, chartLinks, drawLinked, linkSheetPath, linkText, listCharts, parseLink,
  refreshCharts, sheetPathOf, svgDataUrl
} = await import('../src/shared/sheet/docChart')
const { applySheetOp } = await import('../src/shared/ops/sheet')
const { applyDocOp } = await import('../src/shared/ops/doc')
const { isReadOp } = await import('../src/shared/ops/readOps')
const { htmlToMarkdown, markdownToHtml } = await import('../src/shared/convert')
const { schemaExtensions } = await import('../src/renderer/src/doc/schema')
const { docBytes, loadDoc } = await import('../src/core/formats/doc')
const { saveSheet } = await import('../src/core/formats/sheet')
const { refreshFromDisk } = await import('../src/core/docCharts')
const { convertFile } = await import('../src/core/convert')
const { runOffline } = await import('../src/core/ops')
type Workbook = import('../src/shared/types').Workbook
type ChartLink = import('../src/shared/sheet/docChart').ChartLink

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** A sales sheet with a chart of its own, and the values of Mar given. */
const book = (mar = 50): Workbook => {
  let w = applySheetOp({ sheets: [{ name: 'Sales', cells: {} }] }, {
    op: 'setRange', start: 'A1', values: [['Month', 'Sales', 'Costs'], ['Jan', 100, 80], ['Feb', 150, 90], ['Mar', mar, 70]]
  }).workbook!
  w = applySheetOp(w, { op: 'addChart', range: 'A1:C4', type: 'column', title: 'Q1' }).workbook!
  return w
}
const draw = (wb: Workbook, link: ChartLink) => {
  const d = drawLinked(wb, link)
  assert.ok(!('error' in d), 'error' in d ? d.error : '')
  return d
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gd-charts-'))

test('a link reads back as written, and anything else is no link', () => {
  const link: ChartLink = { sheet: 'data/sales.xlsx', tab: 'Sales', chart: 'chart1', hash: 'abc' }
  assert.deepEqual(parseLink(linkText(link)), link)
  const own: ChartLink = { sheet: 'sales.csv', range: 'A1:C4', type: 'line', series: ['Costs'], title: 'Costs' }
  assert.deepEqual(parseLink(linkText(own)), own)
  assert.equal(parseLink(''), null)
  assert.equal(parseLink('not json'), null)
  assert.equal(parseLink('{"chart":"chart1"}'), null, 'no sheet')
  assert.equal(parseLink('{"sheet":"a.xlsx"}'), null, 'neither a chart nor a range')
})

test('the sheet path is kept relative to the document when it is in its folder, else in full', () => {
  assert.equal(linkSheetPath('C:\\Docs\\report.docx', 'C:\\Docs\\data\\sales.xlsx'), 'data/sales.xlsx')
  assert.equal(linkSheetPath('C:\\Docs\\report.docx', 'c:\\docs\\Sales.xlsx'), 'Sales.xlsx', 'Windows paths ignore case')
  assert.equal(linkSheetPath('C:\\Docs\\report.docx', 'D:\\Other\\sales.xlsx'), 'D:\\Other\\sales.xlsx')
  assert.equal(linkSheetPath('/home/m/docs/r.md', '/home/m/docs/q1/sales.xlsx'), 'q1/sales.xlsx')
  assert.equal(linkSheetPath('/home/m/docs/r.md', '/home/m/sales.xlsx'), '/home/m/sales.xlsx')
  assert.equal(sheetPathOf('C:\\Docs\\report.docx', 'data/sales.xlsx'), 'C:\\Docs\\data\\sales.xlsx')
  assert.equal(sheetPathOf('C:\\Docs\\sub\\report.docx', '../sales.xlsx'), 'C:\\Docs\\sales.xlsx')
  assert.equal(sheetPathOf('/home/m/docs/r.md', 'q1/sales.xlsx'), '/home/m/docs/q1/sales.xlsx')
  assert.equal(sheetPathOf('/home/m/docs/r.md', 'D:\\x.xlsx'), 'D:\\x.xlsx')
  assert.equal(sheetPathOf('\\\\server\\share\\r.docx', 's.xlsx'), '\\\\server\\share\\s.xlsx')
})

test('a linked chart is drawn from the sheet as it is now: by id, or over a range of its own', () => {
  const byId = draw(book(), { sheet: 's.xlsx', tab: 'Sales', chart: 'chart1' })
  assert.equal(byId.chart.title, 'Q1')
  assert.match(byId.svg, /currentColor/, 'the live drawing follows the page color')
  assert.match(byId.still, /#202124/, 'the stored picture has dark text')
  assert.match(byId.still, /fill="#ffffff"/, 'on white')
  assert.equal(byId.alt, 'Chart: Q1 (from s.xlsx)')
  const own = draw(book(), { sheet: 's.xlsx', range: 'A1:B4', type: 'pie' })
  assert.equal(own.chart.type, 'pie')
  assert.equal(own.alt, 'Chart: pie chart of A1:B4 (from s.xlsx)')
  // the sheet changes: a new drawing, told apart by its hash; the same values give the same hash
  const after = draw(book(75), { sheet: 's.xlsx', chart: 'chart1' })
  assert.notEqual(after.hash, byId.hash)
  assert.equal(draw(book(), { sheet: 's.xlsx', chart: 'chart1' }).hash, byId.hash)
  assert.equal(chartHash(byId.svg), byId.hash)
  // what the sheet no longer has is said plainly
  assert.match((drawLinked(book(), { sheet: 's.xlsx', tab: 'Gone', chart: 'chart1' }) as { error: string }).error, /no tab named "Gone"/)
  assert.match((drawLinked(book(), { sheet: 's.xlsx', chart: 'chart9' }) as { error: string }).error, /no longer has the chart "chart9"/)
})

test('the sheet op draws a chart for a document, and only reads', () => {
  const r = applySheetOp(book(), { op: 'drawChart', id: 'chart1' })
  assert.equal(r.workbook, undefined, 'nothing changes')
  const res = r.result as { sheet: string; hash: string; svg: string }
  assert.equal(res.sheet, 'Sales')
  assert.equal(res.hash, draw(book(), { sheet: '', chart: 'chart1' }).hash)
  assert.ok(isReadOp({ op: 'drawChart' }))
  assert.throws(() => applySheetOp(book(), { op: 'drawChart' }), /needs id/)
  assert.throws(() => applySheetOp(book(), { op: 'drawChart', id: 'nope' }), /no longer has the chart/)
  const ranged = applySheetOp(book(), { op: 'drawChart', range: 'A1:C4', type: 'line', series: 'Costs' }).result as { chart: { series: string[] } }
  assert.deepEqual(ranged.chart.series, ['Costs'])
})

test('refresh redraws only what changed, keeps what it cannot redraw, and export bakes the pictures in', async () => {
  const link: ChartLink = { sheet: 's.xlsx', tab: 'Sales', chart: 'chart1' }
  const html = `<p>Before</p>${chartImgHtml(link, draw(book(), link))}<p>After</p>`
  assert.deepEqual(chartLinks(html).map(l => l.chart), ['chart1'])
  // the sheet hasn't changed: nothing to do, so opening the document leaves it as it was
  const same = await refreshCharts(html, l => draw(book(), l))
  assert.equal(same.changed, 0)
  assert.equal(same.html, html)
  // it has: the picture and its hash follow
  const next = await refreshCharts(html, l => draw(book(75), l))
  assert.equal(next.changed, 1)
  assert.notEqual(next.html, html)
  assert.equal(chartLinks(next.html)[0].hash, draw(book(75), link).hash)
  assert.ok(next.html.includes(svgDataUrl(draw(book(75), link).still)))
  assert.ok(next.html.startsWith('<p>Before</p>') && next.html.endsWith('<p>After</p>'))
  // the sheet is gone: the picture stays as it was
  const gone = await refreshCharts(html, () => null)
  assert.equal(gone.missing, 1)
  assert.equal(gone.html, html)
  // a picture other than SVG (a Word document's PNG) comes from the caller
  const png = await refreshCharts(html, l => draw(book(75), l), () => PNG)
  assert.ok(png.html.includes(PNG))
  // bake: the picture stays, the link goes
  const baked = bakeCharts(next.html)
  assert.ok(!baked.includes(CHART_ATTR))
  assert.match(baked, /<img src="data:image\/svg\+xml;base64,[^"]+" alt="Chart: Q1 \(from s\.xlsx\)" width="480">/)
  assert.equal(bakeCharts('<p>no charts</p>'), '<p>no charts</p>')
})

test('the editor reads a linked chart as its own node and writes it back the same', () => {
  const link: ChartLink = { sheet: 's.xlsx', tab: 'Sales', chart: 'chart1' }
  const html = `<p>Intro</p>${chartImgHtml(link, draw(book(), link))}<p><img src="${PNG}" alt="plain"></p>`
  const exts = schemaExtensions()
  const json = generateJSON(html, exts) as { content: { type: string; attrs?: Record<string, unknown> }[] }
  const types = json.content.map(n => n.type)
  assert.ok(types.includes('sheetChart'), types.join())
  assert.ok(types.includes('image'), 'a plain picture stays a picture')
  const node = json.content.find(n => n.type === 'sheetChart')!
  assert.equal(parseLink(node.attrs!.link as string)!.chart, 'chart1')
  const out = generateHTML(json as never, exts)
  assert.deepEqual(chartLinks(out), chartLinks(html))
  assert.equal(listCharts(out).length, 1)
})

test('Markdown keeps the link as a raw tag; a baked chart is a plain picture', () => {
  const link: ChartLink = { sheet: 'sales.xlsx', range: 'A1:C4', type: 'line' }
  const html = `<p>Numbers:</p>${chartImgHtml(link, draw(book(), link))}`
  const md = htmlToMarkdown(html)
  assert.match(md, new RegExp(`<img src="data:image/svg\\+xml;base64,[^"]+" alt="[^"]*" width="480" ${CHART_ATTR}="`))
  const back = markdownToHtml(md)
  assert.deepEqual(chartLinks(back).map(l => ({ ...l, hash: undefined })), [{ ...link, hash: undefined }])
  assert.equal(chartLinks(back)[0].hash, draw(book(), link).hash)
  const plain = htmlToMarkdown(bakeCharts(html))
  assert.ok(!plain.includes(CHART_ATTR))
  assert.match(plain, /!\[Chart: line chart of A1:C4 \(from sales\.xlsx\)\]\(data:image\/svg\+xml;base64,/)
})

test('a Word document keeps the link in the picture\'s title, and reads it back', async () => {
  const dir = tmp()
  const file = path.join(dir, 'report.docx')
  const link: ChartLink = { sheet: 'sales.xlsx', tab: 'Sales', chart: 'chart1' }
  const d = draw(book(), link)
  const html = `<p>Numbers:</p>${chartImgHtml(link, d, PNG)}<p>Done.</p>`
  fs.writeFileSync(file, await docBytes(file, html))
  const back = (await loadDoc(file)).html
  assert.deepEqual(chartLinks(back), [{ ...link, hash: d.hash }])
  assert.match(back, /alt="Chart: Q1 \(from sales\.xlsx\)"/)
  // exported to Word: no link
  const out = path.join(dir, 'export.docx')
  fs.writeFileSync(out, await docBytes(out, bakeCharts(html)))
  assert.deepEqual(chartLinks((await loadDoc(out)).html), [])
})

test('on disk: refresh follows the saved sheet, a missing sheet keeps the last picture, Convert to bakes it in', async () => {
  const dir = tmp()
  const sheet = path.join(dir, 'data', 'sales.xlsx')
  fs.mkdirSync(path.dirname(sheet))
  await saveSheet(sheet, book())
  const doc = path.join(dir, 'report.html')
  const link: ChartLink = { sheet: linkSheetPath(doc, sheet), tab: 'Sales', chart: 'chart1' }
  assert.equal(link.sheet, 'data/sales.xlsx')
  const first = draw(book(), link)
  const body = `<h1>Report</h1>${chartImgHtml(link, first)}`
  fs.writeFileSync(doc, `<!doctype html><html><body>${body}</body></html>`)

  // an agent changes the sheet and saves it: the document, refreshed from disk, shows the new numbers
  assert.equal((await refreshFromDisk(body, doc)).changed, 0, 'xlsx keeps the chart as it was')
  await saveSheet(sheet, book(75))
  const fresh = await refreshFromDisk(body, doc)
  assert.equal(fresh.changed, 1)
  assert.equal(chartLinks(fresh.html)[0].hash, draw(book(75), link).hash)

  // the agent ops: list the charts, then redraw them on the closed document
  const listed = (await runOffline(doc, { op: 'charts' })) as { charts: { n: number; sheet: string; chart: string }[] }
  assert.deepEqual(listed.charts.map(c => [c.n, c.sheet, c.chart]), [[1, 'data/sales.xlsx', 'chart1']])
  const r = (await runOffline(doc, { op: 'refreshCharts' })) as { charts: number; changed: number; missing: number }
  assert.deepEqual(r, { charts: 1, changed: 1, missing: 0 })
  assert.equal(chartLinks(fs.readFileSync(doc, 'utf8'))[0].hash, draw(book(75), link).hash)
  assert.equal(((await runOffline(doc, { op: 'refreshCharts' })) as { changed: number }).changed, 0, 'once is enough')

  // Convert to: the chart as the sheet shows it now, as a picture only
  await saveSheet(sheet, book(20))
  const conv = await convertFile(doc, { to: 'md' })
  const md = fs.readFileSync(conv.path, 'utf8')
  assert.ok(!md.includes(CHART_ATTR), 'the new file is not linked')
  const pics = fs.readdirSync(path.join(dir, 'report images'))
  assert.equal(pics.length, 1, 'the chart became a picture file beside the Markdown')
  assert.equal(fs.readFileSync(path.join(dir, 'report images', pics[0]), 'utf8'), draw(book(20), link).still)

  // the sheet goes: the document keeps its last picture
  fs.rmSync(sheet)
  const missing = await refreshFromDisk(fs.readFileSync(doc, 'utf8'), doc)
  assert.equal(missing.missing, 1)
  assert.equal(missing.changed, 0)
})

test('an agent inserts a linked chart with the document ops', () => {
  const link: ChartLink = { sheet: 'sales.xlsx', tab: 'Sales', chart: 'chart1' }
  const img = chartImgHtml(link, draw(book(), link))
  const doc = '<h1>Report</h1><p>Sales went up.</p><p>The end.</p>'
  const r = applyDocOp(doc, { op: 'insert', after: 'Sales went up', content: img, format: 'html' })
  assert.deepEqual(chartLinks(r.html!).map(l => l.chart), ['chart1'])
  assert.ok(r.html!.indexOf(CHART_ATTR) < r.html!.indexOf('The end.'))
  assert.deepEqual((applyDocOp(r.html!, { op: 'charts' }).result as { charts: unknown[] }).charts.length, 1)
  assert.ok(isReadOp({ op: 'charts' }))
  assert.ok(!isReadOp({ op: 'refreshCharts' }))
})

test('main hears when a linked sheet is saved, including a save that replaces the file', async () => {
  const { watchLinked, stopWatchingLinked } = await import('../src/main/linkedFiles')
  const dir = tmp()
  const sheet = path.join(dir, 'sales.csv')
  const other = path.join(dir, 'other.csv')
  fs.writeFileSync(sheet, 'a,b\n1,2\n')
  fs.writeFileSync(other, 'x\n')
  const heard: string[] = []
  const wait = (n: number) => new Promise<void>((resolve, reject) => {
    const t0 = Date.now()
    const tick = () => (heard.length >= n ? resolve() : Date.now() - t0 > 5000 ? reject(new Error(`heard ${heard.length} of ${n}`)) : setTimeout(tick, 25))
    tick()
  })
  try {
    watchLinked([sheet], f => heard.push(f), { quietMs: 200, maxWaitMs: 5000 })
    await new Promise(r => setTimeout(r, 100))
    fs.writeFileSync(other, 'y\n') // not linked: not heard
    // a save as saveFile does it: a new file, renamed over the old one
    fs.writeFileSync(`${sheet}.tmp`, 'a,b\n1,3\n')
    fs.renameSync(`${sheet}.tmp`, sheet)
    await wait(1)
    await new Promise(r => setTimeout(r, 300))
    assert.deepEqual(heard, [path.resolve(sheet)], 'once, after it settled, and only the linked file')
    fs.writeFileSync(sheet, 'a,b\n1,4\n')
    await wait(2)
    stopWatchingLinked()
    fs.writeFileSync(sheet, 'a,b\n1,5\n')
    await new Promise(r => setTimeout(r, 400))
    assert.equal(heard.length, 2, 'nothing after it stopped')

    // a burst: saves every 100 ms for 1.2 s are heard once when quiet, or once the longest wait is up
    heard.length = 0
    watchLinked([sheet], f => heard.push(f), { quietMs: 300, maxWaitMs: 700 })
    await new Promise(r => setTimeout(r, 100))
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(sheet, `a,b\n1,${10 + i}\n`)
      await new Promise(r => setTimeout(r, 100))
    }
    const during = heard.length
    await new Promise(r => setTimeout(r, 600))
    assert.ok(during >= 1, 'the longest wait let a long burst show as it went')
    assert.ok(heard.length <= 3, `a burst of 12 saves was heard ${heard.length} times`)
  } finally {
    stopWatchingLinked()
  }
})

test('a chart drawn by the sheet op, without a file name, says only what it plots', () => {
  const r = applySheetOp(book(), { op: 'drawChart', id: 'chart1' }).result as { alt: string }
  assert.equal(r.alt, 'Chart: Q1')
})
