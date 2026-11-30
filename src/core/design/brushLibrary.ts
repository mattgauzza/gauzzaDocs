import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BRUSH_FILE_TOO_LARGE, MAX_BRUSH_FILE, checkBrush, isBrushId, parseBrushFile } from '../../shared/design/brushes'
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

async function definitionsIn(name: string): Promise<BrushDef[]> {
  const { brushes } = await parseBrushFile(name, await readBrushFile(path.join(dir, name)), {})
  return brushes
}

async function holdsOnlyBrush(name: string, id: string): Promise<boolean> {
  try {
    const defs = await definitionsIn(name)
    return defs.length === 1 && defs[0].id === id
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

export async function listLibraryBrushes(): Promise<BrushDef[]> {
  const brushes = new Map<string, { def: BrushDef; priority: number }>()
  const files = (await libraryEntries()).filter(e => e.isFile() && path.extname(e.name).toLowerCase() === '.gbrush')
  for (const name of files.map(e => e.name).sort()) {
    try {
      for (const def of await definitionsIn(name)) {
        const priority = name === encodedBrushName(def.id) ? 2 : name === rawBrushName(def.id) ? 1 : 0
        if (priority > (brushes.get(def.id)?.priority ?? -1)) brushes.set(def.id, { def, priority })
      }
    } catch {
      // A single unreadable file, including one removed during listing, doesn't hide the rest of the library.
    }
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
  if (!canUseRawName(id)) return encoded

  const entries = await libraryEntries()
  if (entries.some(e => e.name === encoded)) return encoded
  const raw = rawBrushName(id)
  const claims = entries.filter(e => e.name.toLowerCase() === raw)
  if (!claims.length) return raw
  // A release that used raw filenames may have kept a different ID in this slot.
  if (claims.length === 1 && claims[0].name === raw && claims[0].isFile() && await holdsOnlyBrush(raw, id)) return raw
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
    const raw = rawBrushName(id).toLowerCase()
    // Read the actual directory spelling and check the stored ID before removing a legacy file.
    for (const entry of await libraryEntries()) {
      if (entry.isFile() && entry.name.toLowerCase() === raw && await holdsOnlyBrush(entry.name, id)) {
        await unlinkBrushFile(entry.name)
      }
    }
    await unlinkBrushFile(encodedBrushName(id))
  })
}

export async function importBrushFile(file: string, opts: { pattern?: boolean } = {}): Promise<{ brushes: BrushDef[]; notes: string[] }> {
  if (typeof file !== 'string' || !file) throw new Error('Choose a brush file.')
  const result = await parseBrushFile(file, await readBrushFile(file), opts)
  const brushes: BrushDef[] = []
  for (const brush of result.brushes) {
    try {
      await saveLibraryBrush(brush)
      brushes.push(brush)
    } catch (error) {
      result.notes.push(`Could not save brush "${brush.id}". ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (brushes.length !== result.brushes.length) {
    result.notes.push(`Saved ${brushes.length} of ${result.brushes.length} valid brushes.`)
  }
  return { brushes, notes: result.notes }
}
