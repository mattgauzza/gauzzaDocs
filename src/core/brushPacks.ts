import { MAX_BRUSH_FILE, parseBrushFile } from '../shared/design/brushes'
import { APP_VERSION } from './appVersion'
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
}

export const MAX_PREVIEW_FILE = 512 * 1024

const compatible = (minApp?: string) => !minApp || compareVersions(minApp, APP_VERSION) <= 0
const needsNewer = (name: string) => `${name} needs a newer gauzzaDocs.`
const unreadable = (name: string) => `${name} has a brush file this app can't read.`
const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

async function readPacks(fallbackDir?: string) {
  const { source, reg, offline } = await readMarketplace(fallbackDir)
  const have = new Map((await installedPacks()).map(p => [p.id, p.version]))
  const packs = (Array.isArray(reg.brushPacks) ? (reg.brushPacks as BrushPackEntry[]) : [])
    // One bad entry must not hide the others.
    .filter(p => p && typeof p.id === 'string' && SAFE_ID.test(p.id) && isText(p.path) && SAFE_FILE(p.path) && isText(p.name) && isText(p.version) && isText(p.brushes) && isText(p.preview) && Array.isArray(p.files) && (p.minApp === undefined || isText(p.minApp)))
    .map(p => {
      const installed = have.get(p.id)
      return { ...p, installed, update: !!installed && compareVersions(installed, p.version) < 0, compatible: compatible(p.minApp) }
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
