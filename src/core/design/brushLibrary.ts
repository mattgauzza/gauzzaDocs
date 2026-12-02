import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BRUSH_FILE_TOO_LARGE, BUILTIN_BRUSHES, MAX_BRUSH_FILE, MAX_BRUSH_ID, brushLabel, brushProblem, brushWithFreeId, checkBrush, isBrushId, parseBrushFile, type BrushImportOptions } from '../../shared/design/brushes'
import type { BrushDef } from '../../shared/design/types'
import { HOME } from '../paths'

const dir = path.join(HOME, 'brushes')
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const rawBrushName = (id: string) => id + '.gbrush'
// The prefix is outside the ID alphabet, and exact ID bytes survive case-insensitive filename comparison.
const encodedBrushName = (id: string) => '~' + Buffer.from(id, 'ascii').toString('hex') + '.gbrush'
const canUseRawName = (id: string) => id === id.toLowerCase() && !/^(con|prn|aux|nul|(com|lpt)[0-9])$/.test(id)

// Worker jobs overlap. Keep a legacy filename check and its save or removal in the same mutation.
let pendingMutation = Promise.resolve()
function mutate<T>(change: () => Promise<T>): Promise<T> {
  const next = pendingMutation.then(change)
  pendingMutation = next.then(() => {}, () => {})
  return next
}

/** Says which pack a library brush came from. The label sits in the brush's file beside `format` and `brushes`. */
export type PackLabel = { id: string; name: string; version: string; source: 'marketplace' | 'local' }
export type LibraryEntry = { def: BrushDef; pack?: PackLabel }
type StoredEntry = LibraryEntry & { file: string }

const packLabelOf = (value: unknown): PackLabel | undefined => {
  const v = value as Partial<PackLabel> | null
  if (!v || typeof v !== 'object') return
  const { id, name, version, source } = v
  if (typeof id !== 'string' || typeof name !== 'string' || typeof version !== 'string') return
  if (!id || (source !== 'marketplace' && source !== 'local')) return
  return { id, name, version, source }
}

/** Size and contents come from the same open file. A file that grows while open also has a bounded read. */
async function readBrushFile(file: string): Promise<string> {
  const fd = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
  try {
    const stat = await fd.stat()
    if (!stat.isFile()) throw new Error('Choose a brush file.')
    if (stat.size > MAX_BRUSH_FILE) throw new Error(BRUSH_FILE_TOO_LARGE)
    const buffer = Buffer.alloc(MAX_BRUSH_FILE + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await fd.read(buffer, length, buffer.length - length, null)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > MAX_BRUSH_FILE) throw new Error(BRUSH_FILE_TOO_LARGE)
    return buffer.toString('utf8', 0, length)
  } finally {
    await fd.close()
  }
}

async function libraryEntries(): Promise<fs.Dirent[]> {
  try {
    return await fs.promises.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

async function libraryEntryIn(entry: fs.Dirent): Promise<StoredEntry | undefined> {
  if (!entry.isFile()) return
  try {
    const { name } = entry
    const text = await readBrushFile(path.join(dir, name))
    const { brushes, notes } = await parseBrushFile(name, text, {})
    // Library files each own one brush by name. Import files can hold multiple and recover valid entries.
    if (notes.length || brushes.length !== 1) return
    const [def] = brushes
    const folded = name.toLowerCase()
    if (folded !== encodedBrushName(def.id) && folded !== rawBrushName(def.id).toLowerCase()) return
    const pack = packLabelOf((JSON.parse(text.replace(/^﻿/, '')) as { pack?: unknown }).pack)
    return pack ? { def, pack, file: name } : { def, file: name }
  } catch {
    // An unreadable slot never qualifies for overwrite or deletion.
  }
}

async function libraryBrushIn(entry: fs.Dirent): Promise<BrushDef | undefined> {
  return (await libraryEntryIn(entry))?.def
}

async function storedEntries(): Promise<StoredEntry[]> {
  const brushes = new Map<string, { entry: StoredEntry; priority: number }>()
  const files = (await libraryEntries()).filter(e => path.extname(e.name).toLowerCase() === '.gbrush')
  for (const file of files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const entry = await libraryEntryIn(file)
    if (!entry) continue
    const { def } = entry
    const priority = file.name.toLowerCase() === encodedBrushName(def.id) ? 2 : file.name === rawBrushName(def.id) ? 1 : 0
    if (priority > (brushes.get(def.id)?.priority ?? -1)) brushes.set(def.id, { entry, priority })
  }
  return [...brushes.values()].map(item => item.entry)
}

export async function listLibraryEntries(): Promise<LibraryEntry[]> {
  return (await storedEntries()).map(({ def, pack }) => pack ? { def, pack } : { def })
}

export async function listLibraryBrushes(): Promise<BrushDef[]> {
  return (await storedEntries()).map(entry => entry.def)
}

// Windows can report a sharing violation when another save or reader has the same file open.
async function retryBrushFileChange(change: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + 1000
  for (;;) {
    try {
      await change()
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if ((code !== 'EPERM' && code !== 'EBUSY') || Date.now() >= deadline) throw error
      await delay(25)
    }
  }
}

async function nameForSave(id: string): Promise<string> {
  const encoded = encodedBrushName(id)
  const entries = await libraryEntries()
  const stored = entries.find(e => e.name.toLowerCase() === encoded)
  if (stored) {
    if ((await libraryBrushIn(stored))?.id === id) return stored.name
    throw new Error('The brush library file is unreadable or has invalid contents.')
  }
  if (!canUseRawName(id)) return encoded

  const raw = rawBrushName(id)
  const claims = entries.filter(e => e.name.toLowerCase() === raw)
  if (!claims.length) return raw
  // A release that used raw filenames may have kept a different ID in this slot.
  if (claims.length === 1 && claims[0].name === raw && (await libraryBrushIn(claims[0]))?.id === id) return raw
  return encoded
}

type PreparedWrite = { temp: string; file: string }

/** Writes the brush to a temporary file. `commitWrite` moves it into place. */
async function prepareWrite(brush: BrushDef, pack?: PackLabel): Promise<PreparedWrite> {
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, await nameForSave(brush.id))
  const temp = file + '.' + randomUUID() + '.tmp'
  const fd = await fs.promises.open(temp, 'wx')
  try {
    try {
      await fd.writeFile(JSON.stringify(pack ? { format: 1, brushes: [brush], pack } : { format: 1, brushes: [brush] }))
    } finally {
      await fd.close()
    }
  } catch (error) {
    await fs.promises.unlink(temp).catch(() => {})
    throw error
  }
  return { temp, file }
}

async function commitWrite({ temp, file }: PreparedWrite): Promise<void> {
  try {
    await retryBrushFileChange(() => fs.promises.rename(temp, file))
  } catch (error) {
    await fs.promises.unlink(temp).catch(() => {})
    throw error
  }
}

async function writeLibraryBrush(brush: BrushDef): Promise<void> {
  await commitWrite(await prepareWrite(brush))
}

/**
 * Saves one of the person's own brushes and returns what was saved. A brush that came with a pack is never written
 * over (that would relabel it as the person's): a brush with a pack brush's id is saved under a free id instead.
 */
export async function saveLibraryBrush(def: BrushDef): Promise<BrushDef> {
  const checked = checkBrush(def)
  if (typeof checked === 'string') throw new Error(checked)
  return mutate(async () => {
    const entries = await storedEntries()
    let brush = checked
    if (entries.some(entry => entry.pack && entry.def.id === brush.id)) {
      brush = { ...brush, id: freePackId(brush.id, id => entries.some(entry => entry.def.id === id) || BUILTIN_BRUSHES.some(b => b.id === id)) }
    }
    await writeLibraryBrush(brush)
    return brush
  })
}

/** Writes library brushes (the person's own or a pack's) to a .gbrush file. Refuses an existing file unless `overwrite`. */
export async function exportLibraryBrushes(ids: string[], file: string, opts: { overwrite?: boolean } = {}): Promise<string[]> {
  const have = new Map((await listLibraryEntries()).map(e => [e.def.id, e.def]))
  const brushes = ids.map(id => {
    const def = have.get(id)
    if (!def) throw new Error(`No brush "${id}" in your library. See gdocs brushes list.`)
    return def
  })
  try {
    await fs.promises.writeFile(file, JSON.stringify({ format: 1, brushes }), { flag: opts.overwrite ? 'w' : 'wx' })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${file} already exists.`)
    throw e
  }
  return brushes.map(b => b.id)
}

async function unlinkBrushFile(name: string): Promise<void> {
  try {
    await retryBrushFileChange(() => fs.promises.unlink(path.join(dir, name)))
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

export async function removeLibraryBrush(id: string): Promise<void> {
  if (!isBrushId(id)) throw new Error('A brush needs an id of up to 64 letters, digits, underscores or hyphens.')
  return mutate(async () => {
    const entries = await libraryEntries()
    // Delete verified legacy files first so a stale copy can't reappear if deletion fails.
    const owned: StoredEntry[] = []
    for (const name of [rawBrushName(id).toLowerCase(), encodedBrushName(id)]) {
      for (const entry of entries.filter(e => e.name.toLowerCase() === name)) {
        const stored = await libraryEntryIn(entry)
        if (stored?.def.id === id) owned.push(stored)
      }
    }
    const packed = owned.find(entry => entry.pack)
    if (packed?.pack) throw new Error(`${packed.def.name} came with the ${packed.pack.name} pack. Remove the pack instead: gdocs brushes remove ${packed.pack.id}`)
    for (const entry of owned) await unlinkBrushFile(entry.file)
  })
}

/** Compares dotted version numbers part by part, so 1.10.0 is newer than 1.9.0. */
function newerVersion(a: string, b: string): boolean {
  return a.localeCompare(b, 'en', { numeric: true }) > 0
}

export async function installedPacks(): Promise<PackLabel[]> {
  const packs = new Map<string, PackLabel>()
  for (const { pack } of await storedEntries()) {
    const seen = packs.get(pack?.id ?? '')
    if (pack && (!seen || newerVersion(pack.version, seen.version))) packs.set(pack.id, pack)
  }
  return [...packs.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export async function removePackBrushes(packId: string): Promise<string[]> {
  return mutate(async () => {
    const mine = (await storedEntries()).filter(entry => entry.pack?.id === packId)
    for (const entry of mine) await unlinkBrushFile(entry.file)
    return mine.map(entry => entry.def.id).sort()
  })
}

/** An id that none of the taken ones use. */
function freePackId(id: string, taken: (id: string) => boolean): string {
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const candidate = id.slice(0, MAX_BRUSH_ID - suffix.length) + suffix
    if (!taken(candidate)) return candidate
  }
}

export type PackInstall = { added: string[]; updated: string[]; removed: string[]; renamed: { from: string; to: string }[] }

/**
 * Puts a pack's brushes in the library, labeled with the pack. Every brush is checked and written to a temporary file
 * before any brush file changes, so a bad brush leaves the library as it was.
 */
export async function installPackBrushes(pack: PackLabel, defs: BrushDef[]): Promise<PackInstall> {
  const label = packLabelOf(pack)
  if (!label) throw new Error('A pack needs an id, a name, a version and where it came from.')
  if (!defs.length) throw new Error(`${label.name} has no brushes.`)
  const checked: BrushDef[] = []
  for (const def of defs) {
    const brush = checkBrush(def)
    if (typeof brush === 'string') throw new Error(brush)
    checked.push(brush)
  }
  return mutate(async () => {
    const entries = await storedEntries()
    const clash = entries.find(entry => entry.pack?.id === label.id && entry.pack.source !== label.source)
    if (clash?.pack) {
      const from = clash.pack.source === 'marketplace' ? 'the marketplace' : 'a folder'
      throw new Error(`A pack called ${label.id} is already installed from ${from}. Remove it first or give your pack another id.`)
    }
    const mine = new Map(entries.filter(entry => entry.pack?.id === label.id).map(entry => [entry.def.id, entry]))
    // The person's own brushes, other packs' brushes and stock brushes keep their ids.
    const taken = new Set([...BUILTIN_BRUSHES.map(b => b.id), ...entries.filter(entry => !mine.has(entry.def.id)).map(entry => entry.def.id)])
    const result: PackInstall = { added: [], updated: [], removed: [], renamed: [] }
    const planned: BrushDef[] = []
    const incoming = new Set(checked.map(def => def.id))
    for (const def of checked) {
      let brush = def
      if (taken.has(def.id)) {
        // A brush renamed by an earlier install keeps that id, so agents and designs keep finding it.
        const earlier = [...mine.keys()].filter(id => id.startsWith(def.id + '-') && /^\d+$/.test(id.slice(def.id.length + 1)) &&
          !incoming.has(id) && !taken.has(id)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0]
        brush = { ...def, id: earlier ?? freePackId(def.id, id => taken.has(id)) }
      }
      if (brush.id !== def.id) result.renamed.push({ from: def.id, to: brush.id })
      taken.add(brush.id)
      ;(mine.has(brush.id) ? result.updated : result.added).push(brush.id)
      planned.push(brush)
    }
    const kept = new Set(planned.map(brush => brush.id))
    result.removed = [...mine.keys()].filter(id => !kept.has(id))

    const prepared: PreparedWrite[] = []
    try {
      for (const brush of planned) prepared.push(await prepareWrite(brush, label))
    } catch (error) {
      await Promise.all(prepared.map(item => fs.promises.unlink(item.temp).catch(() => {})))
      throw error
    }
    for (const [i, item] of prepared.entries()) {
      try {
        await commitWrite(item)
      } catch (error) {
        await Promise.all(prepared.slice(i + 1).map(rest => fs.promises.unlink(rest.temp).catch(() => {})))
        throw error
      }
    }
    for (const id of result.removed) await unlinkBrushFile(mine.get(id)!.file)
    return result
  })
}

export type BrushAdd = { brushes: BrushDef[]; notes: string[]; renamed: { from: string; to: string }[] }
/** `id` and `name` replace the brush's own when exactly one brush is added. */
export type BrushRename = { id?: string; name?: string }

/** Writes brushes to the library, giving a clashing id a free one (or reusing an identical copy). */
async function saveBrushes(result: { brushes: BrushDef[]; notes: string[] }, opts: BrushImportOptions & { strict?: boolean }, nameVariant: boolean): Promise<BrushAdd> {
  const saved: BrushAdd = { brushes: [], notes: result.notes, renamed: [] }
  if (!result.brushes.length) return saved
  await mutate(async () => {
    const entries = await storedEntries()
    const stored = opts.replace ? [] : entries.map(entry => entry.def)
    // A pack's brush is never written over, even by an identical copy: that would drop its pack label.
    const packIds = new Set(entries.filter(entry => entry.pack).map(entry => entry.def.id))
    // Reserve stock IDs when available, but a legacy app copy owns the file and must be preserved.
    const occupied = new Map([...BUILTIN_BRUSHES, ...stored].map(brush => [brush.id, brush]))
    for (const original of result.brushes) {
      let brush = original
      if (packIds.has(brush.id)) {
        brush = { ...brush, id: freePackId(brush.id, id => occupied.has(id) || packIds.has(id) || entries.some(entry => entry.def.id === id)) }
      }
      const candidate = opts.replace ? brush : brushWithFreeId(brush, id => occupied.get(id), nameVariant)
      try {
        await writeLibraryBrush(candidate)
        occupied.set(candidate.id, candidate)
        saved.brushes.push(candidate)
        if (candidate.id !== original.id) saved.renamed.push({ from: original.id, to: candidate.id })
      } catch (error) {
        saved.notes.push(`Could not save brush "${candidate.id}". ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  })
  if (saved.brushes.length !== result.brushes.length) {
    saved.notes.push(`Saved ${saved.brushes.length} of ${result.brushes.length} valid brushes.`)
    // Strict callers (the CLI) need to know that something was not saved, and which brushes were.
    if (opts.strict) throw new Error(saved.notes.filter(note => note.startsWith('Could not save') || note.startsWith('Saved ')).join('\n'))
  }
  return saved
}

/** Applies --id and --name to the only brush, and checks the result. */
function renamed(brushes: BrushDef[], rename: BrushRename): BrushDef[] {
  if (rename.id === undefined && rename.name === undefined) return brushes
  if (brushes.length !== 1) throw new Error(`--name and --id only work when you add one brush. This adds ${brushes.length}.`)
  const brush = checkBrush({ ...brushes[0], ...(rename.id === undefined ? {} : { id: rename.id }), ...(rename.name === undefined ? {} : { name: rename.name }) })
  if (typeof brush === 'string') throw new Error(`Brush ${brushLabel(brushes[0], 0)} has a problem. ${brush}`)
  return [brush]
}

/** `strict` refuses the whole input when any brush is skipped or a limit is hit, instead of saving the valid ones. */
export type BrushTextOptions = BrushImportOptions & BrushRename & { strict?: boolean }

/** Reads brushes from file text (the name gives the type) and saves them. */
export async function importBrushText(name: string, text: string, opts: BrushTextOptions = {}): Promise<BrushAdd> {
  const result = await parseBrushFile(name, text, opts)
  if (opts.strict) {
    if (result.notes.length) throw new Error(result.notes.map(brushProblem).join('\n'))
    if (!result.brushes.length) throw new Error('There are no brushes to add.')
  }
  const brushes = renamed(result.brushes, opts)
  return saveBrushes({ brushes, notes: result.notes }, opts, path.extname(name).toLowerCase() === '.svg')
}

export async function importBrushFile(file: string, opts: BrushTextOptions = {}): Promise<BrushAdd> {
  if (typeof file !== 'string' || !file) throw new Error('Choose a brush file.')
  return importBrushText(file, await readBrushFile(file), opts)
}
