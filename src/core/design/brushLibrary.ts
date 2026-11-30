import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BRUSH_FILE_TOO_LARGE, BUILTIN_BRUSHES, MAX_BRUSH_FILE, brushWithFreeId, checkBrush, isBrushId, parseBrushFile, type BrushImportOptions } from '../../shared/design/brushes'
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
function mutate(change: () => Promise<void>): Promise<void> {
  const next = pendingMutation.then(change)
  pendingMutation = next.catch(() => {})
  return next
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

async function libraryBrushIn(entry: fs.Dirent): Promise<BrushDef | undefined> {
  if (!entry.isFile()) return
  try {
    const { name } = entry
    const { brushes, notes } = await parseBrushFile(name, await readBrushFile(path.join(dir, name)), {})
    // Library files each own one brush by name. Import files can hold multiple and recover valid entries.
    if (notes.length || brushes.length !== 1) return
    const [def] = brushes
    const folded = name.toLowerCase()
    if (folded === encodedBrushName(def.id) || folded === rawBrushName(def.id).toLowerCase()) return def
  } catch {
    // An unreadable slot never qualifies for overwrite or deletion.
  }
}

export async function listLibraryBrushes(): Promise<BrushDef[]> {
  const brushes = new Map<string, { def: BrushDef; priority: number }>()
  const files = (await libraryEntries()).filter(e => path.extname(e.name).toLowerCase() === '.gbrush')
  for (const entry of files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const def = await libraryBrushIn(entry)
    if (!def) continue
    const priority = entry.name.toLowerCase() === encodedBrushName(def.id) ? 2 : entry.name === rawBrushName(def.id) ? 1 : 0
    if (priority > (brushes.get(def.id)?.priority ?? -1)) brushes.set(def.id, { def, priority })
  }
  return [...brushes.values()].map(entry => entry.def)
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

async function writeLibraryBrush(brush: BrushDef): Promise<void> {
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, await nameForSave(brush.id))
  const temp = file + '.' + randomUUID() + '.tmp'
  const fd = await fs.promises.open(temp, 'wx')
  try {
    try {
      await fd.writeFile(JSON.stringify({ format: 1, brushes: [brush] }))
    } finally {
      await fd.close()
    }
    await retryBrushFileChange(() => fs.promises.rename(temp, file))
  } catch (error) {
    await fs.promises.unlink(temp).catch(() => {})
    throw error
  }
}

export async function saveLibraryBrush(def: BrushDef): Promise<void> {
  const brush = checkBrush(def)
  if (typeof brush === 'string') throw new Error(brush)
  return mutate(() => writeLibraryBrush(brush))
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
    for (const name of [rawBrushName(id).toLowerCase(), encodedBrushName(id)]) {
      for (const entry of entries.filter(e => e.name.toLowerCase() === name)) {
        if ((await libraryBrushIn(entry))?.id === id) await unlinkBrushFile(entry.name)
      }
    }
  })
}

export async function importBrushFile(file: string, opts: BrushImportOptions = {}): Promise<{ brushes: BrushDef[]; notes: string[] }> {
  if (typeof file !== 'string' || !file) throw new Error('Choose a brush file.')
  const result = await parseBrushFile(file, await readBrushFile(file), opts)
  const brushes: BrushDef[] = []
  if (!result.brushes.length) return result
  await mutate(async () => {
    const stored = opts.replace ? [] : await listLibraryBrushes()
    // Reserve stock IDs when available, but a legacy app copy owns the file and must be preserved.
    const occupied = new Map([...BUILTIN_BRUSHES, ...stored].map(brush => [brush.id, brush]))
    const isSvg = path.extname(file).toLowerCase() === '.svg'
    for (const brush of result.brushes) {
      const candidate = opts.replace ? brush : brushWithFreeId(brush, id => occupied.get(id), isSvg)
      try {
        await writeLibraryBrush(candidate)
        occupied.set(candidate.id, candidate)
        brushes.push(candidate)
      } catch (error) {
        result.notes.push(`Could not save brush "${candidate.id}". ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  })
  if (brushes.length !== result.brushes.length) {
    result.notes.push(`Saved ${brushes.length} of ${result.brushes.length} valid brushes.`)
  }
  return { brushes, notes: result.notes }
}
