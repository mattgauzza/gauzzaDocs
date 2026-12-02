// Builds the plugin marketplace from plugins/<id>/plugin.json, plugins/external.json and plugins/brush-packs/<id>/pack.json:
//   plugins/marketplace.json  what the app reads, with a SHA-256 for every file (downloads that differ are refused)
//   plugins/MARKETPLACE.md    the same catalog as a page people can read on GitHub
// Run after changing a plugin:  npm run marketplace      CI:  npm run marketplace:check (fails when out of date)
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { checkPlugin } from './plugin-check.mjs'
import { fetchExternal } from './external-plugins.mjs'

const ROOT = path.resolve('plugins')
const OUT = path.join(ROOT, 'marketplace.json')
const OUT_MD = path.join(ROOT, 'MARKETPLACE.md')
const REPO = 'https://github.com/mattgauzza/gauzzaDocs'
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex')

const entry = (m, pathOrUrl, files, external) => ({
  id: m.id,
  name: m.name,
  version: m.version,
  description: m.description,
  author: m.author || '',
  category: m.category,
  tags: m.tags || [],
  icon: m.icon || '',
  languages: m.languages || [],
  minApi: m.minApi || 1,
  path: pathOrUrl,
  ...(external ? { external: true, homepage: m.homepage || pathOrUrl.replace(/^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/.*/, 'https://github.com/$1/$2') } : {}),
  size: files.reduce((n, e) => n + e.size, 0),
  files
})

const plugins = []
for (const dir of fs.readdirSync(ROOT, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()) {
  if (dir === 'brush-packs') continue
  if (!fs.existsSync(path.join(ROOT, dir, 'plugin.json'))) continue
  const r = await checkPlugin(path.join(ROOT, dir))
  if (r.problems.length) {
    console.error(`plugins/${dir}:\n  - ${r.problems.join('\n  - ')}`)
    process.exit(1)
  }
  const m = r.manifest
  const files = [...new Set(['plugin.json', m.main, ...(m.files || [])])].map(f => {
    const buf = fs.readFileSync(path.join(ROOT, dir, f))
    return { path: f, sha256: sha(buf), size: buf.length }
  })
  plugins.push(entry(m, dir, files, false))
}
for (const ext of await fetchExternal(ROOT, os.tmpdir())) {
  if (ext.error) {
    console.error(`external ${ext.source}: ${ext.error}`)
    process.exit(1)
  }
  if (plugins.some(p => p.id === ext.manifest.id)) {
    console.error(`external plugin id "${ext.manifest.id}" is already taken`)
    process.exit(1)
  }
  plugins.push(entry(ext.manifest, ext.source, ext.files, true))
}
plugins.sort((a, b) => a.id.localeCompare(b.id))

// Brush packs: plugins/brush-packs/<id>/pack.json beside a .gbrush file and a preview. Every file is hashed.
const MAX_GBRUSH = 1024 * 1024 // mirrors MAX_BRUSH_FILE in src/shared/design/brushes.ts
const MAX_PREVIEW = 512 * 1024 // mirrors MAX_PREVIEW_FILE in src/core/brushPacks.ts
const PACKS = path.join(ROOT, 'brush-packs')
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/i // the pattern the app checks ids against (src/core/plugins.ts)
const packProblems = (dir, p, bytes) => {
  const out = []
  for (const k of ['id', 'name', 'version', 'description', 'author', 'icon', 'brushes', 'preview']) if (typeof p[k] !== 'string' || !p[k]) out.push(`pack.json needs "${k}"`)
  if (typeof p.id === 'string' && !SAFE_ID.test(p.id)) out.push('id must be letters, digits, . _ - (max 64)')
  if (p.id !== dir) out.push(`pack.json id "${p.id}" must match the folder name "${dir}"`)
  if (typeof p.version === 'string' && !/^\d+\.\d+\.\d+$/.test(p.version)) out.push('version must look like 1.2.3')
  if (p.minApp !== undefined && !/^\d+\.\d+\.\d+$/.test(String(p.minApp))) out.push('minApp must look like 1.2.3')
  if (!Array.isArray(p.tags)) out.push('pack.json needs "tags" (a list)')
  for (const k of ['brushes', 'preview']) {
    const f = p[k]
    if (typeof f !== 'string') continue
    if (path.isAbsolute(f) || f.split(/[\\/]/).includes('..')) out.push(`${k} must be a file inside the pack folder`)
    else if (!bytes[k]) out.push(`${f} is missing`)
  }
  if (bytes.brushes) {
    if (bytes.brushes.length > MAX_GBRUSH) out.push(`${p.brushes} is over 1 MB`)
    try {
      const v = JSON.parse(bytes.brushes.toString('utf8').replace(/^﻿/, ''))
      if (v.format !== 1 || !Array.isArray(v.brushes) || !v.brushes.length) out.push(`${p.brushes} needs format 1 and at least one brush`)
    } catch {
      out.push(`${p.brushes} is not valid JSON`)
    }
  }
  if (bytes.preview && bytes.preview.length > MAX_PREVIEW) out.push(`${p.preview} is over 512 KB`)
  return out
}
const brushPacks = []
if (fs.existsSync(PACKS)) {
  for (const dir of fs.readdirSync(PACKS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()) {
    const root = path.join(PACKS, dir)
    let p
    try {
      p = JSON.parse(fs.readFileSync(path.join(root, 'pack.json'), 'utf8'))
    } catch {
      console.error(`plugins/brush-packs/${dir}: pack.json is missing or not valid JSON`)
      process.exit(1)
    }
    const read = f => (typeof f === 'string' && !path.isAbsolute(f) && fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f)) : null)
    const problems = packProblems(dir, p, { brushes: read(p.brushes), preview: read(p.preview) })
    if (problems.length) {
      console.error(`plugins/brush-packs/${dir}:\n  - ${problems.join('\n  - ')}`)
      process.exit(1)
    }
    const files = ['pack.json', p.brushes, p.preview].map(f => {
      const buf = fs.readFileSync(path.join(root, f))
      return { path: f, sha256: sha(buf), size: buf.length }
    })
    brushPacks.push({
      id: p.id, name: p.name, version: p.version, description: p.description, author: p.author, tags: p.tags, icon: p.icon,
      ...(p.minApp ? { minApp: p.minApp } : {}), brushes: p.brushes, preview: p.preview,
      path: `brush-packs/${dir}`, size: files.reduce((n, e) => n + e.size, 0), files
    })
  }
}

const market = {
  name: 'gauzzaDocs plugin marketplace',
  schema: 1,
  repository: REPO,
  categories: [...new Set(plugins.map(p => p.category))].sort(),
  plugins,
  brushPacks
}
const json = JSON.stringify(market, null, 2) + '\n'

const cell = s => String(s || '').replace(/\|/g, '\\|')
const md = [
  '# gauzzaDocs plugin marketplace',
  '',
  '<!-- Generated by `npm run marketplace` from plugins/*/plugin.json, plugins/external.json and plugins/brush-packs/*/pack.json. Do not edit by hand. -->',
  '',
  'Install these in the app under Plugins > Marketplace, or from a terminal with `gdocs plugins install <id>`. Every',
  'file is checked against the SHA-256 in [marketplace.json](marketplace.json) before it\'s installed.',
  '',
  `To add your own, see [submitting a plugin](README.md#submitting-a-plugin) or [fill in the submission form](${REPO}/issues/new?template=plugin-submission.yml).`,
  '',
  ...market.categories.flatMap(cat => [
    `## ${cat}`,
    '',
    '| | Plugin | Version | What it does | Works with |',
    '| --- | --- | --- | --- | --- |',
    ...plugins
      .filter(p => p.category === cat)
      .map(p => {
        const link = p.external ? p.homepage : `${p.path}/`
        const langs = !p.languages.length || p.languages.includes('*') ? 'any file' : p.languages.join(', ')
        return `| ${p.icon} | [**${cell(p.name)}**](${link}) \`${p.id}\`${p.external ? ' (community)' : ''} | ${p.version} | ${cell(p.description)} | ${cell(langs)} |`
      }),
    ''
  ]),
  ...(brushPacks.length
    ? [
        '## Brush packs',
        '',
        'Install these from the brush library in the design editor, or with `gdocs brushes get <id>`. List them with `gdocs brushes packs`.',
        '',
        '| | Pack | Version | What it has |',
        '| --- | --- | --- | --- |',
        ...brushPacks.map(p => `| ${p.icon} | [**${cell(p.name)}**](${p.path}/) \`${p.id}\` | ${p.version} | ${cell(p.description)} |`),
        ''
      ]
    : [])
].join('\n')

if (process.argv.includes('--check')) {
  const same = (f, text) => fs.existsSync(f) && fs.readFileSync(f, 'utf8') === text
  if (!same(OUT, json) || !same(OUT_MD, md)) {
    console.error('plugins/marketplace.json or MARKETPLACE.md is out of date: run npm run marketplace and commit the result')
    process.exit(1)
  }
  console.log(`marketplace is current (${plugins.length} plugins, ${brushPacks.length} brush packs)`)
} else {
  fs.writeFileSync(OUT, json)
  fs.writeFileSync(OUT_MD, md)
  console.log(`wrote plugins/marketplace.json and MARKETPLACE.md: ${plugins.length} plugins in ${market.categories.length} categories, ${brushPacks.length} brush packs`)
}
