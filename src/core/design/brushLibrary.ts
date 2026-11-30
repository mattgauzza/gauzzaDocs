import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BRUSH_FILE_TOO_LARGE, MAX_BRUSH_FILE, checkBrush, isBrushId, parseBrushFile } from '../../shared/design/brushes'
import type { BrushDef } from '../../shared/design/types'
import { HOME } from '../paths'

const dir = path.join(HOME, 'brushes')
const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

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

export async function listLibraryBrushes(): Promise<BrushDef[]> {
  let entries: fs.Dirent[]
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }

  const brushes: BrushDef[] = []
  const files = entries.filter(e => e.isFile() && path.extname(e.name).toLowerCase() === '.gbrush')
  for (const name of files.map(e => e.name).sort()) {
    try {
      const { brushes: defs } = await parseBrushFile(name, await readBrushFile(path.join(dir, name)), {})
      brushes.push(...defs)
    } catch {
      // A single unreadable file, including one removed during listing, doesn't hide the rest of the library.
    }
  }
  return brushes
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

export async function saveLibraryBrush(def: BrushDef): Promise<void> {
  const brush = checkBrush(def)
  if (typeof brush === 'string') throw new Error(brush)
  await fs.promises.mkdir(dir, { recursive: true })
  const file = path.join(dir, brush.id + '.gbrush')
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

export async function removeLibraryBrush(id: string): Promise<void> {
  if (!isBrushId(id)) throw new Error('A brush needs an id of up to 64 letters, digits, underscores or hyphens.')
  try {
    await retryBrushFileChange(() => fs.promises.unlink(path.join(dir, id + '.gbrush')))
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

export async function importBrushFile(file: string, opts: { pattern?: boolean } = {}): Promise<{ brushes: BrushDef[]; notes: string[] }> {
  if (typeof file !== 'string' || !file) throw new Error('Choose a brush file.')
  const result = await parseBrushFile(file, await readBrushFile(file), opts)
  for (const brush of result.brushes) await saveLibraryBrush(brush)
  return result
}
