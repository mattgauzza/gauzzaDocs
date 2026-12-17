// Checks a packaged app (release/<platform>-unpacked) the way people use it: its own gdocs CLI, under its own Electron,
// on one file of each kind. Libraries are bundled (scripts/build-cli.mjs), so one that's missing or bundled wrong only
// shows up here, never in the tests. Usage: node scripts/check-package.mjs [path to the app's executable]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const guesses = {
  win32: ['release/win-unpacked/gauzzaDocs.exe'],
  darwin: ['release/mac-arm64/gauzzaDocs.app/Contents/MacOS/gauzzaDocs', 'release/mac/gauzzaDocs.app/Contents/MacOS/gauzzaDocs'],
  linux: ['release/linux-unpacked/gauzzadocs', 'release/linux-unpacked/gauzzaDocs']
}
const exe = path.resolve(process.argv[2] ?? (guesses[process.platform] ?? []).find(f => fs.existsSync(f)) ?? 'no packaged app found')
const app = process.platform === 'darwin' ? path.join(exe, '../../Resources/app') : path.join(path.dirname(exe), 'resources/app')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-package-'))
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', GAUZZADOCS_HOME: path.join(dir, 'home') }
/** What a gdocs command prints. One that works prints nothing on stderr: a warning there is a failure too. */
function gdocs(...args) {
  const r = spawnSync(exe, [path.join(app, 'dist/cli.mjs'), ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
  if (r.error) throw r.error
  if (r.status !== 0 || r.stderr.trim()) throw new Error(`gdocs ${args[0]} (exit ${r.status}): ${r.stderr}`)
  return r.stdout
}
const write = (name, text) => fs.writeFileSync(path.join(dir, name), text)

let failed = 0
function check(name, want, run) {
  const start = Date.now()
  try {
    const got = run()
    if (!got.includes(want)) throw new Error(`expected "${want}" in:\n${got.slice(0, 500)}`)
    console.log(`ok    ${name} (${Date.now() - start} ms)`)
  } catch (e) {
    failed++
    console.error(`FAIL  ${name}\n${e.message}`)
  }
}

write('a.md', '# Hello\n\nA **bold** word.\n')
// a picture, and the smallest PDF with a line of text
const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
write('picture.html', `<p>Before</p><p><img src="data:image/png;base64,${dot}" width="20" height="20"></p>`)
write('a.pdf', `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 41>>stream
BT /F1 18 Tf 50 200 Td (Hello PDF) Tj ET 
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
`)
write('a.csv', 'Item,Cost\nPaint,12\n')
write('deck.md', '# First slide\n\nSome text\n')
write('a.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><path d="M0 0h20v20H0z" fill="#f00"/></svg>')
check('Word: write and read', '**bold**', () => (gdocs('convert', 'a.md', 'a.docx'), gdocs('read', 'a.docx')))
check('Word: a picture', 'data:image/png', () => (gdocs('convert', 'picture.html', 'picture.docx'), gdocs('read', 'picture.docx', '--format', 'html')))
check('Excel: write and read', 'Paint,12', () => (gdocs('convert', 'a.csv', 'a.xlsx'), gdocs('read', 'a.xlsx')))
check('PowerPoint: write and read', 'First slide', () => (gdocs('new', 'slides', 'deck', '--dir', dir, '--no-open'), gdocs('slides', 'from-md', 'deck.pptx', '--md', '@deck.md'), gdocs('read', 'deck.pptx')))
check('Design: diagram layout', 'Beta', () => {
  gdocs('new', 'design', 'art', '--dir', dir, '--no-open')
  gdocs('design', 'diagram', 'art.gdesign', 'node a: Alpha\nnode b: Beta\na -> b', '--name', 'flow')
  return gdocs('read', 'art.gdesign')
})
check('Design: SVG import', 'Shape', () => (gdocs('design', 'svg', 'art.gdesign', '@a.svg', '--name', 'Shape'), gdocs('read', 'art.gdesign')))
check('PDF: edit and read', 'Stamp', () => (gdocs('pdf', 'add-text', 'a.pdf', '--text', 'Stamp', '--page', '1', '--x', '50', '--y', '50'), gdocs('read', 'a.pdf')))
check('Reference of ops', 'op', () => gdocs('ops'))
check('Plugins', '[', () => gdocs('plugins', 'list', '--json'))

const files = fs.readdirSync(path.dirname(app), { recursive: true, withFileTypes: true }).filter(f => f.isFile()).length
console.log(`${files} files in resources`)
if (files > 600) failed++, console.error('FAIL  Over 600 files: node_modules is being packaged again (see "files" in package.json)')
fs.rmSync(dir, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
