// Builds the gdocs CLI into dist/: cli.mjs plus a few chunks. Libraries are bundled in, so the installed app has a few
// hundred files and not ten thousand (slow to install and scan on Windows). Each library is in a chunk of its own, loaded
// only by the commands that use it. EXTERNAL packages find files of their own at run time, so they stay in node_modules:
// they are the only "dependencies" in package.json (everything else is bundled, so it's in devDependencies).
// With Rolldown, as the app itself (electron.vite.config.ts): esbuild loses a CommonJS library's named exports when it's
// loaded with import() from a chunk.
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'rolldown'

const EXTERNAL = Object.keys(JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies)
// What paper and html-to-docx use when it's there. We never install them, and both libraries carry on without.
const OPTIONAL = ['jsdom', 'canvas', 'sharp']

const { output } = await build({
  input: { cli: 'src/cli/index.ts' },
  platform: 'node',
  external: id => [...EXTERNAL, ...OPTIONAL].some(name => id === name || id.startsWith(name + '/')),
  transform: { target: 'node22' },
  output: {
    dir: 'dist',
    format: 'esm',
    entryFileNames: '[name].mjs',
    chunkFileNames: 'chunks/[name]-[hash].mjs',
    banner: chunk => (chunk.isEntry ? '#!/usr/bin/env node' : '')
  }
})

// Chunks from an older build go, only once the new ones are there: tests build and run the CLI side by side.
const built = new Set(output.map(o => path.basename(o.fileName)))
for (const f of fs.readdirSync('dist/chunks')) if (!built.has(f)) fs.rmSync(path.join('dist/chunks', f), { force: true })

// The bundled libraries' licenses, which ask to go along with their code: every package the CLI bundles, and the ones only
// the app does (it shares the rest with the CLI).
const APP_ONLY = ['electron-updater', 'builder-util-runtime']
const packages = new Map() // "name version" -> its notice
const notice = dir => {
  const { name, version, license } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const file = fs.readdirSync(dir).find(f => /^(licen[sc]e|copying)/i.test(f))
  packages.set(`${name} ${version}`, `${typeof license === 'string' ? `License: ${license}\n\n` : ''}${file ? fs.readFileSync(path.join(dir, file), 'utf8').trim() : ''}`)
}
for (const id of output.flatMap(o => (o.type === 'chunk' ? o.moduleIds : []))) {
  const dir = id.replace(/^\0/, '').replaceAll('\\', '/').match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
  if (dir && fs.existsSync(path.join(dir, 'package.json'))) notice(dir)
}
for (const name of APP_ONLY) notice(path.join('node_modules', name))
fs.writeFileSync('dist/THIRD-PARTY-LICENSES.txt', [...packages].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, text]) => `${'='.repeat(80)}\n${name}\n${text}\n`).join('\n'))

const bytes = output.reduce((n, o) => n + Buffer.byteLength(o.type === 'chunk' ? o.code : o.source), 0)
console.log(`dist/cli.mjs and ${output.length - 1} chunks, ${(bytes / 1048576).toFixed(1)} MB, ${packages.size} libraries`)
