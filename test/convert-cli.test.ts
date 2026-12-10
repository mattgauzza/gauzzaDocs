import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { before, test } from 'node:test'

// The CLI runs as a real process against a throwaway app data folder (no app running there), never the real one.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-convert-cli-home-'))
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-convert-cli-files-'))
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
const file = (name: string, text: string) => {
  const f = path.join(work, name)
  fs.writeFileSync(f, text)
  return f
}

test('gdocs convert --to md --json: the new file beside the original, what was lost, exit 0', async () => {
  const src = file('styled.html', '<h1>Hi</h1><p><u>under</u></p>')
  const r = await gdocs('convert', src, '--to', 'md', '--json')
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(out).sort(), ['from', 'live', 'lost', 'notes', 'path', 'to'])
  assert.equal(out.path, path.join(work, 'styled.md'))
  assert.deepEqual([out.from, out.to, out.live, out.lost], ['html', 'md', false, ['underline']])
  assert.match(fs.readFileSync(out.path, 'utf8'), /^# Hi/)
  // again: a free name, never over the first one
  const again = JSON.parse((await gdocs('convert', src, '--to', 'md', '--json')).stdout)
  assert.equal(again.path, path.join(work, 'styled (2).md'))
  const text = await gdocs('convert', src, '--to', 'docx')
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /Converted styled\.html → .*styled\.docx/)
})

test('gdocs convert errors exit 1 with { error, code } on stderr', async () => {
  const src = file('plain.md', '# A\n')
  const wrong = await gdocs('convert', src, '--to', 'xlsx', '--json')
  assert.equal(wrong.code, 1)
  assert.deepEqual(JSON.parse(wrong.stderr), { error: "Can't convert plain.md to .xlsx: a document converts to html, md or docx", code: 'wrong_kind' })
  const missing = await gdocs('convert', path.join(work, 'nope.md'), '--to', 'html', '--json')
  assert.equal(missing.code, 1)
  assert.equal(JSON.parse(missing.stderr).code, 'not_found')
  const self = await gdocs('convert', src, '--out', src, '--force', '--json')
  assert.equal(JSON.parse(self.stderr).code, 'same_file')
  assert.equal(fs.readFileSync(src, 'utf8'), '# A\n')
  const plain = await gdocs('convert', src, '--to', 'pdf')
  assert.equal(plain.code, 1)
  assert.match(plain.stderr, /^error: Can't convert plain\.md to \.pdf/)
})

test('the two-argument form still works, and refuses to overwrite without --force', async () => {
  const src = file('legacy.md', '# Legacy\n')
  const to = path.join(work, 'legacy-out.html')
  const r = await gdocs('convert', src, to, '--json')
  assert.equal(r.code, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).path, to)
  const again = await gdocs('convert', src, to, '--json')
  assert.equal(JSON.parse(again.stderr).code, 'exists')
  assert.equal((await gdocs('convert', src, to, '--force')).code, 0)
})

test('read/write with a file format in --format point to gdocs convert', async () => {
  const src = file('hint.md', '# Hint\n')
  const w = await gdocs('write', src, 'x', '--format', 'docx', '--offline')
  assert.equal(w.code, 1)
  assert.match(w.stderr, /gdocs convert ".*hint\.md" --to docx/)
  assert.equal(fs.readFileSync(src, 'utf8'), '# Hint\n')
  const r = await gdocs('read', src, '--format', 'docx')
  assert.match(r.stderr, /gdocs convert/)
  const sheet = file('hint.csv', 'a,b\n')
  const s = await gdocs('read', sheet, '--format', 'xlsx')
  assert.match(s.stderr, /gdocs convert ".*hint\.csv" --to xlsx/)
  const s2 = await gdocs('read', sheet, '--format', 'md')
  assert.match(s2.stderr, /a spreadsheet converts to xlsx, csv or tsv/)
  // content formats still work
  const ok = await gdocs('read', src, '--format', 'html')
  assert.equal(ok.code, 0, ok.stderr)
})

test('gdocs --help and gdocs convert --help mention the command with examples', async () => {
  assert.match((await gdocs('--help')).stdout, /gdocs convert <file> --to/)
  const h = (await gdocs('convert', '--help')).stdout
  assert.match(h, /gdocs convert report\.html --to md/)
  assert.match(h, /gdocs convert budget\.xlsx --to csv/)
})
