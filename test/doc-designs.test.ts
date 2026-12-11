import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { generateHTML, generateJSON } from '@tiptap/html'

// Version history goes to a throwaway app data folder, never the real one.
process.env.GAUZZADOCS_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-designs-home-'))

const {
  DESIGN_ATTR, bakeLinks, designHash, designImgHtml, designLinkText, linkSheetPath, listDesigns, parseDesignLink, refreshDesigns
} = await import('../src/shared/sheet/docChart')
const { htmlToMarkdown, markdownToHtml } = await import('../src/shared/convert')
const { schemaExtensions } = await import('../src/renderer/src/doc/schema')
const { docBytes, loadDoc } = await import('../src/core/formats/doc')
const { createFile } = await import('../src/core/files')
const { runOffline } = await import('../src/core/ops')
const { diskDesigns, refreshFromDisk } = await import('../src/core/docCharts')
const { designImage } = await import('../src/core/design/export')
const { convertFile } = await import('../src/core/convert')
const { isReadOp } = await import('../src/shared/ops/readOps')
type DesignLink = import('../src/shared/sheet/docChart').DesignLink

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gd-designs-'))
const svgOf = async (file: string) => String((await designImage({ format: 'svg' }, { run: op => runOffline(file, op) })).data)

test('a design link reads back as written, and anything else is no link', () => {
  const link: DesignLink = { design: 'art/logo.gdesign', artboard: 'ab1', format: 'png', hash: 'abc' }
  assert.deepEqual(parseDesignLink(designLinkText(link)), link)
  assert.equal(parseDesignLink('{"artboard":"ab1"}'), null)
  assert.equal(parseDesignLink('nope'), null)
})

test('a design\'s hash ignores the fresh ids every drawing gets', () => {
  const a = '<svg><defs><linearGradient id="i1a2b3c-g1"/></defs><rect fill="url(#i1a2b3c-g1)"/></svg>'
  const b = a.split('i1a2b3c-').join('if0e9d8-')
  assert.equal(designHash(a), designHash(b))
  assert.notEqual(designHash(a), designHash(a.replace('<rect', '<circle')))
})

test('the editor reads a linked design as its own node; Markdown and Word keep the link; export bakes it', async () => {
  const link: DesignLink = { design: 'logo.gdesign', artboard: 'ab1', format: 'png' }
  const tag = designImgHtml(link, { src: PNG, alt: 'Logo', width: 200, hash: 'h1' })
  const html = `<p>Brand</p>${tag}<p><img src="${PNG}" alt="plain"></p>`
  const exts = schemaExtensions()
  const json = generateJSON(html, exts) as { content: { type: string }[] }
  assert.deepEqual(json.content.map(n => n.type).filter(t => t !== 'paragraph'), ['linkedDesign', 'image'])
  assert.deepEqual(listDesigns(generateHTML(json as never, exts)).map(d => d.artboard), ['ab1'])

  const md = htmlToMarkdown(html)
  assert.ok(md.includes(DESIGN_ATTR), 'Markdown keeps the raw tag')
  assert.deepEqual(listDesigns(markdownToHtml(md)), listDesigns(html))

  const dir = tmp()
  const file = path.join(dir, 'brand.docx')
  fs.writeFileSync(file, await docBytes(file, html))
  const back = (await loadDoc(file)).html
  assert.deepEqual(listDesigns(back).map(d => [d.design, d.artboard, d.format]), [['logo.gdesign', 'ab1', 'png']])
  assert.equal(parseDesignLink(back.match(new RegExp(`${DESIGN_ATTR}="([^"]*)"`))![1].replace(/&quot;/g, '"'))!.hash, 'h1')

  const baked = bakeLinks(html)
  assert.ok(!baked.includes(DESIGN_ATTR))
  assert.ok(baked.includes(PNG))
})

test('on disk: a saved design redraws its pictures; a PNG or a missing design keeps the last one; convert bakes it', async () => {
  const dir = tmp()
  const design = path.join(dir, 'logo.gdesign')
  await createFile(design)
  await runOffline(design, { op: 'add', type: 'rect', props: { x: 10, y: 10, width: 100, height: 60, fill: '#ff0000' } })
  const doc = path.join(dir, 'brand.html')
  const svg1 = await svgOf(design)
  assert.equal(designHash(svg1), designHash(await svgOf(design)), 'drawn twice, the same hash')
  const link: DesignLink = { design: linkSheetPath(doc, design), format: 'svg' }
  assert.equal(link.design, 'logo.gdesign')
  const body = `<h1>Brand</h1>${designImgHtml(link, { src: 'data:image/svg+xml;base64,AA==', alt: 'Logo', hash: designHash(svg1) })}`
  fs.writeFileSync(doc, `<!doctype html><html><body>${body}</body></html>`)

  assert.equal((await refreshFromDisk(body, doc)).changed, 0, 'nothing changed: nothing redrawn')
  await runOffline(design, { op: 'add', type: 'ellipse', props: { x: 120, y: 10, width: 40, height: 40, fill: '#0000ff' } })
  const fresh = await refreshFromDisk(body, doc)
  assert.equal(fresh.changed, 1)
  assert.equal(listDesigns(fresh.html).length, 1)
  assert.match(fresh.html, /src="data:image\/svg\+xml;base64,(?!AA==)/)

  // a PNG picture can't be drawn here: it stays, counted as missing
  const pngBody = designImgHtml({ ...link, format: 'png' }, { src: PNG, alt: 'Logo', hash: designHash(svg1) })
  const png = await refreshDesigns(pngBody, diskDesigns(doc))
  assert.deepEqual([png.changed, png.missing, png.html], [0, 1, pngBody])

  // the ops: list, then redraw on the closed document
  const listed = (await runOffline(doc, { op: 'links' })) as { charts: unknown[]; designs: { design: string }[] }
  assert.deepEqual(listed.designs.map(d => d.design), ['logo.gdesign'])
  assert.ok(isReadOp({ op: 'links' }))
  assert.deepEqual(await runOffline(doc, { op: 'refreshLinks' }), { charts: 0, designs: 1, changed: 1, missing: 0 })
  assert.equal(((await runOffline(doc, { op: 'refreshLinks' })) as { changed: number }).changed, 0, 'once is enough')

  // Convert to: a plain picture
  const conv = await convertFile(doc, { to: 'docx' })
  assert.deepEqual(listDesigns((await loadDoc(conv.path)).html), [])

  fs.rmSync(design)
  const gone = await refreshFromDisk(fs.readFileSync(doc, 'utf8'), doc)
  assert.deepEqual([gone.changed, gone.missing], [0, 1])
})
