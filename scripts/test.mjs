// Bundles each test/*.test.ts with esbuild (sources use extensionless imports) and runs them with node --test.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

const only = process.argv.slice(2)
const files = fs.readdirSync('test').filter(f => f.endsWith('.test.ts') && (!only.length || only.some(o => f.includes(o))))
// Inside the project so the bundles' bare imports resolve from our node_modules (ESM ignores NODE_PATH).
const out = path.resolve('test/.build')
fs.rmSync(out, { recursive: true, force: true })
await build({
  entryPoints: files.map(f => path.join('test', f)),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  // Parallel test files must not overwrite each other's projects.json or other app data.
  // Set the worker home before bundled modules capture it during initialization.
  banner: { js: `import { mkdtempSync as makeTestHome } from 'node:fs'
if (process.env.GD_TEST_ROOT && process.env.GAUZZADOCS_HOME === process.env.GD_TEST_ROOT) {
  // Child processes launched by a test inherit that test's home, including for cross-process locking.
  process.env.GAUZZADOCS_HOME = makeTestHome(process.env.GD_TEST_ROOT + '/worker-')
}` },
  outdir: out,
  outExtension: { '.js': '.mjs' },
  logLevel: 'warning',
  // Vite's `?inline` (a file as a data URL, e.g. the window's built-in fallback font), the same way here
  plugins: [{
    name: 'inline',
    setup(b) {
      b.onResolve({ filter: /\?inline$/ }, a => ({ path: path.resolve(a.resolveDir, a.path.slice(0, -'?inline'.length)), namespace: 'inline' }))
      b.onLoad({ filter: /.*/, namespace: 'inline' }, a => ({ contents: `data:application/octet-stream;base64,${fs.readFileSync(a.path).toString('base64')}`, loader: 'text' }))
    }
  }]
})
// Tests must never touch the developer's real app data (~/.gauzzadocs): they get a throwaway home.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gd-test-home-'))
const r = spawnSync(process.execPath, ['--test', ...fs.readdirSync(out).map(f => path.join(out, f))], {
  stdio: 'inherit',
  env: { ...process.env, GAUZZADOCS_HOME: home, GD_TEST_ROOT: home }
})
fs.rmSync(out, { recursive: true, force: true })
fs.rmSync(home, { recursive: true, force: true })
process.exit(r.status ?? 1)
