import fs from 'node:fs'
import path from 'node:path'
import { MAX_BRUSH_FILE, brushNeedsApp, brushProblem, isBrushId, parseBrushFile } from '../shared/design/brushes'
import type { BrushDef } from '../shared/design/types'
import { APP_VERSION } from './appVersion'
import { brushPreviewSvg } from './brushPreview'
import { installPackBrushes, installedPacks, removePackBrushes, type PackInstall } from './design/brushLibrary'
import { SAFE_FILE, SAFE_ID, compareVersions, fetchVerified, isUrl, join, marketLocation, readMarketplace, type MarketFile } from './plugins'

/**
 * Brush packs are listed in the `brushPacks` array of the plugin marketplace (plugins/marketplace.json), built from
 * plugins/brush-packs/<id>/pack.json. Older apps read only `plugins`, so they never see packs. Unlike plugins, a pack
 * entry must carry a SHA-256 for every file, and installing refuses the pack if any file is missing or differs.
 */
export type PackJson = {
  id: string
  name: string
  version: string
  description: string
  author: string
  tags: string[]
  icon: string
  minApp?: string
  brushes: string // the .gbrush file
  preview: string // the preview image
}

export type BrushPackEntry = PackJson & {
  path: string // folder of the pack, relative to the marketplace file
  size: number
  files: MarketFile[]
  installed?: string
  update?: boolean
  compatible: boolean
  /** A pack with this id is installed from a folder, so the marketplace one is not offered. */
  fromFolder?: boolean
}

export const MAX_PREVIEW_FILE = 512 * 1024

export const compatible = (minApp?: string, app: string = APP_VERSION) => !minApp || compareVersions(minApp, app) <= 0
const needsNewer = (name: string) => `${name} needs a newer gauzzaDocs.`
const unreadable = (name: string) => `${name} has a brush file this app can't read.`
const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

async function readPacks(fallbackDir?: string) {
  const { source, reg, offline } = await readMarketplace(fallbackDir)
  const have = new Map((await installedPacks()).map(p => [p.id, p]))
  const packs = (Array.isArray(reg.brushPacks) ? (reg.brushPacks as BrushPackEntry[]) : [])
    // One bad entry must not hide the others.
    .filter(p => p && typeof p.id === 'string' && SAFE_ID.test(p.id) && isText(p.path) && SAFE_FILE(p.path) && isText(p.name) && isText(p.version) && isText(p.brushes) && isText(p.preview) && Array.isArray(p.files) && (p.minApp === undefined || isText(p.minApp)))
    .map(p => {
      const label = have.get(p.id)
      // Only a pack that came from the marketplace counts as this entry being installed.
      const installed = label?.source === 'marketplace' ? label.version : undefined
      return {
        ...p, installed, update: !!installed && compareVersions(installed, p.version) < 0, compatible: compatible(p.minApp),
        ...(label?.source === 'local' ? { fromFolder: true } : {})
      }
    })
  return { source, packs, offline: offline !== undefined }
}

/** Brush packs on offer, with what is installed. Falls back to `fallbackDir` exactly as the plugin list does. */
export async function brushPackLibrary(fallbackDir?: string): Promise<{ packs: BrushPackEntry[]; offline: boolean }> {
  const { packs, offline } = await readPacks(fallbackDir)
  return { packs, offline }
}

/** Downloads one listed file, checks its size and SHA-256, and returns it. */
async function download(base: string, entry: BrushPackEntry, file: string, max: number): Promise<Buffer> {
  const want = Array.isArray(entry.files) ? entry.files.find(f => f.path === file) : undefined
  if (!want) throw new Error(`The marketplace entry for ${entry.id} has no checksum for ${file}; not installed.`)
  return fetchVerified(base, file, want, max, entry.id)
}

/**
 * The previews of listed packs as data: URLs, from the same checked download an install uses, so the window never asks
 * for a remote picture. The marketplace is read once for all of them. A pack whose preview can't be fetched (offline)
 * or fails its checksum is left out: it shows without one.
 */
export async function brushPackPreviews(ids: string[], fallbackDir?: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {}
  let listing: Awaited<ReturnType<typeof readPacks>>
  try { listing = await readPacks(fallbackDir) } catch { return found }
  for (const id of ids) {
    try {
      const entry = listing.packs.find(p => p.id === id)
      if (!entry || !SAFE_FILE(entry.preview) || path.extname(entry.preview).toLowerCase() !== '.svg') continue
      const base = isUrl(entry.path) ? entry.path : join(marketLocation(listing.source).base, entry.path)
      found[id] = 'data:image/svg+xml;base64,' + (await download(base, entry, entry.preview, MAX_PREVIEW_FILE)).toString('base64')
    } catch { /* shown without a preview */ }
  }
  return found
}

/** One pack's preview, or null. */
export async function brushPackPreview(id: string, fallbackDir?: string): Promise<string | null> {
  return (await brushPackPreviews([id], fallbackDir))[id] ?? null
}

/**
 * Installs (or updates) a pack from the marketplace. Everything is downloaded and checked in memory first, so a bad
 * download changes nothing.
 */
export async function installBrushPack(id: string, fallbackDir?: string): Promise<PackInstall> {
  const { source, packs } = await readPacks(fallbackDir)
  const entry = packs.find(p => p.id === id)
  if (!entry) throw new Error(`No brush pack "${id}" in the marketplace (${source})`)
  if (!entry.compatible) throw new Error(needsNewer(entry.name))
  const names = [entry.brushes, entry.preview]
  if (!names.every(n => typeof n === 'string' && SAFE_FILE(n))) throw new Error(`${entry.name} lists a file outside its folder.`)
  const base = isUrl(entry.path) ? entry.path : join(marketLocation(source).base, entry.path)

  await download(base, entry, 'pack.json', MAX_PREVIEW_FILE)
  const brushes = await download(base, entry, entry.brushes, MAX_BRUSH_FILE)
  await download(base, entry, entry.preview, MAX_PREVIEW_FILE)

  const parsed = await parseBrushFile(entry.brushes, brushes.toString('utf8'), {})
  // A skipped brush means a kind or field this app does not know; anything else means the file itself is broken.
  // This regex matches the skipped-brush note written by parseBrushFile (src/shared/design/brushes.ts); a test pins the wording.
  if (parsed.notes.some(n => /^Brush .* was skipped[.]/.test(n))) throw new Error(needsNewer(entry.name))
  if (parsed.notes.length) throw new Error(unreadable(entry.name))
  return installPackBrushes({ id: entry.id, name: entry.name, version: entry.version, source: 'marketplace' }, parsed.brushes)
}

/** Removes every brush that came from the pack. Returns the ids removed. */
export function removeBrushPack(id: string): Promise<string[]> {
  return removePackBrushes(id)
}

const VERSION = /^\d+\.\d+\.\d+$/
const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** Reads a file in the pack folder, or says why it can't. */
function packFile(dir: string, name: unknown, key: string, ext: string, max: number, errors: string[]): Buffer | null {
  if (!text(name)) return null // the missing field is already named
  if (!SAFE_FILE(name)) {
    errors.push(`"${key}" must be a file inside the pack folder.`)
    return null
  }
  if (path.extname(name).toLowerCase() !== ext) {
    errors.push(`"${key}" must be a ${ext} file.`)
    return null
  }
  const file = path.join(dir, name)
  let size = -1
  try {
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink()) {
      errors.push(`${name} must be a file, not a link to one.`)
      return null
    }
    if (stat.isFile()) size = stat.size
  } catch { /* reported below */ }
  if (size < 0) {
    errors.push(`${name} is missing.`)
    return null
  }
  if (size > max) {
    errors.push(`${name} is over ${max >= 1024 * 1024 ? '1 MB' : '512 KB'}.`)
    return null
  }
  return fs.readFileSync(file)
}

/**
 * The one check for a brush pack folder, run wherever a pack is made, installed, or listed in a pull request. It
 * reports every problem it finds, not just the first. With errors, `pack` and `brushes` hold whatever could be read
 * and must not be installed.
 */
export async function checkPackFolder(dir: string, opts: { preview?: 'exact' | 'ignore' } = {}): Promise<{ pack: PackJson; brushes: BrushDef[]; errors: string[] }> {
  const errors: string[] = []
  const folder = path.resolve(dir)
  const done = (pack: Partial<PackJson>, brushes: BrushDef[] = []) => ({ pack: pack as PackJson, brushes, errors })
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
    errors.push(`No folder at ${folder}.`)
    return done({})
  }
  let pack: Partial<PackJson>
  try {
    const value = JSON.parse(fs.readFileSync(path.join(folder, 'pack.json'), 'utf8').replace(/^﻿/, ''))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    pack = value
  } catch (e) {
    errors.push((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'pack.json is missing.' : 'pack.json is not valid JSON.')
    return done({})
  }

  const name = path.basename(folder)
  if (!isBrushId(pack.id)) errors.push('The pack id must be 1 to 64 letters, digits, - or _.')
  else if (pack.id !== name) errors.push(`The pack id "${pack.id}" must be the name of its folder ("${name}").`)
  if (!text(pack.version) || !VERSION.test(pack.version)) errors.push(`The version${text(pack.version) ? ` "${pack.version}"` : ''} must look like 1.2.3.`)
  if (pack.minApp !== undefined && !(text(pack.minApp) && VERSION.test(pack.minApp))) errors.push('minApp must look like 1.2.3.')
  for (const [key, label] of [['name', 'a name'], ['description', 'a description'], ['author', 'an author'], ['icon', 'an icon']] as const) {
    if (!text(pack[key])) errors.push(`pack.json needs ${label}.`)
  }
  if (!Array.isArray(pack.tags) || !pack.tags.every(t => typeof t === 'string')) errors.push('pack.json needs "tags" as a list of words (it can be empty).')
  if (!text(pack.brushes)) errors.push('pack.json needs the name of its .gbrush file ("brushes").')
  if (!text(pack.preview)) errors.push('pack.json needs the name of its preview picture ("preview").')

  let brushes: BrushDef[] = []
  const file = packFile(folder, pack.brushes, 'brushes', '.gbrush', MAX_BRUSH_FILE, errors)
  if (file) {
    // Strict, like brushes add: any note (a skipped brush, a file cut short) is a problem.
    const parsed = await parseBrushFile(pack.brushes!, file.toString('utf8'), {})
    errors.push(...parsed.notes.map(brushProblem))
    brushes = parsed.brushes
    if (!parsed.notes.length && !brushes.length) errors.push(`${pack.brushes} has no brushes.`)
    const seen = new Set<string>()
    for (const b of brushes) {
      if (seen.has(b.id)) errors.push(`The brush id ${b.id} is used more than once.`)
      seen.add(b.id)
    }
  }
  if (pack.minApp === undefined || (text(pack.minApp) && VERSION.test(pack.minApp))) {
    for (const b of brushes) {
      const need = brushNeedsApp(b)
      if (need && (pack.minApp === undefined || compareVersions(pack.minApp, need) < 0)) errors.push(`${b.name} needs minApp ${need} or later.`)
    }
  }
  const preview = packFile(folder, pack.preview, 'preview', '.svg', MAX_PREVIEW_FILE, errors)
  // The preview is drawn by this app from the brushes, so a pack to publish must hold exactly that picture (nothing
  // else can carry a script or an outside link). A folder install never shows the preview, so it skips this.
  if (preview && (opts.preview ?? 'exact') === 'exact' && brushes.length && preview.toString('utf8') !== brushPreviewSvg(brushes)) {
    errors.push(`${pack.preview} is not the preview gauzzaDocs draws for these brushes. Run gdocs brushes pack again.`)
  }
  return done(pack, brushes)
}

/** Installs a pack from a folder on this computer: checked first, nothing downloaded or hashed, labeled as local. */
export async function installPackFolder(dir: string): Promise<PackInstall & { pack: string }> {
  const { pack, brushes, errors } = await checkPackFolder(dir, { preview: 'ignore' })
  if (errors.length) throw new Error(`${path.resolve(dir)} is not a brush pack I can install:\n- ${errors.join('\n- ')}`)
  if (!compatible(pack.minApp)) throw new Error(needsNewer(pack.name))
  return { pack: pack.id, ...(await installPackBrushes({ id: pack.id, name: pack.name, version: pack.version, source: 'local' }, brushes)) }
}

export type PackMeta = { id: string; name: string; version: string; description: string; author: string; tags: string[]; minApp?: string }

/**
 * Writes pack.json, <id>.gbrush and preview.svg into `dir`, then runs the pack check and returns what it found. The preview is exactly the one the check wants. It
 * never deletes anything, and refuses a folder that holds a different pack, or a file of someone else's that it
 * would write over. Writing again over the same pack id updates it.
 */
export async function writeBrushPack(dir: string, meta: PackMeta, brushes: BrushDef[]): Promise<{ folder: string; files: string[]; errors: string[] }> {
  const folder = path.resolve(dir)
  const files = ['pack.json', `${meta.id}.gbrush`, 'preview.svg']
  // Checked before anything is written: the id becomes a file name, so it must not reach outside the folder.
  if (!isBrushId(meta.id)) throw new Error('The pack id must be 1 to 64 letters, digits, - or _.')
  if (meta.id !== path.basename(folder)) throw new Error(`The pack id "${meta.id}" must be the name of the folder ("${path.basename(folder)}").`)
  if (!VERSION.test(meta.version)) throw new Error(`The version "${meta.version}" must look like 1.2.3.`)
  if (meta.minApp !== undefined && !VERSION.test(meta.minApp)) throw new Error(`minApp "${meta.minApp}" must look like 1.2.3.`)
  // The pack names the newest app any of its brushes needs, unless the caller already asked for a later one.
  const needed = brushes.map(brushNeedsApp).filter((v): v is string => !!v).reduce<string | undefined>((a, v) => (!a || compareVersions(a, v) < 0 ? v : a), undefined)
  const minApp = needed && (!meta.minApp || compareVersions(meta.minApp, needed) < 0) ? needed : meta.minApp
  const preview = brushPreviewSvg(brushes)
  if (Buffer.byteLength(preview) > MAX_PREVIEW_FILE) throw new Error('The preview picture for these brushes would be over 512 KB. Use fewer or simpler brushes.')
  if (fs.existsSync(path.join(folder, 'pack.json'))) {
    let have: unknown
    try { have = JSON.parse(fs.readFileSync(path.join(folder, 'pack.json'), 'utf8')).id } catch { /* not a pack file */ }
    if (have !== meta.id) throw new Error(`${folder} already has a different pack${typeof have === 'string' ? ` (${have})` : ''}. Use an empty folder.`)
  } else {
    const taken = files.filter(f => fs.existsSync(path.join(folder, f)))
    if (taken.length) throw new Error(`${folder} already has ${taken.join(' and ')}. Use an empty folder.`)
  }
  const pack: PackJson = {
    id: meta.id, name: meta.name, version: meta.version, description: meta.description, author: meta.author, tags: meta.tags, icon: '🖌',
    ...(minApp ? { minApp } : {}), brushes: files[1], preview: files[2]
  }
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, files[0]), JSON.stringify(pack, null, 2) + '\n')
  fs.writeFileSync(path.join(folder, files[1]), JSON.stringify({ format: 1, brushes }))
  fs.writeFileSync(path.join(folder, files[2]), preview)
  return { folder, files, errors: (await checkPackFolder(folder)).errors }
}
