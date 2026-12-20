import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { DesignFile } from '../../shared/design/types'
import { designZipBytes, readDesignZip } from '../formats/design'
import { HOME } from '../paths'

// The person's artboard templates, for any design: each a .gdesign of one artboard, named as the template is, with the
// pictures, components and brushes it uses, in the home folder.

/** A template as the New artboard dialog lists it; `thumbnail` is a data: URL. */
export interface BoardTemplate { id: string; name: string; width: number; height: number; thumbnail?: string }

const DIR = path.join(HOME, 'artboard-templates')
const EXT = '.gdesign'
const ID = /^[0-9a-f]{16}$/
/** Names differing only in case are one template, so saving again replaces it. */
export const boardTemplateId = (name: string): string => createHash('sha256').update(name.trim().toLowerCase()).digest('hex').slice(0, 16)
const fileOf = (id: string): string => {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('That is not an artboard template.')
  return path.join(DIR, id + EXT)
}
const missing = (e: unknown): boolean => (e as NodeJS.ErrnoException).code === 'ENOENT'

/** Every template by name. One that can't be read is left out, so it never hides the others. */
export async function listBoardTemplates(): Promise<BoardTemplate[]> {
  const names = await fs.promises.readdir(DIR).catch(e => {
    if (missing(e)) return [] as string[]
    throw e
  })
  const found: BoardTemplate[] = []
  for (const name of names) {
    const id = name.slice(0, -EXT.length)
    if (!name.endsWith(EXT) || !ID.test(id)) continue
    try {
      const f = await readBoardTemplate(id)
      const a = f.design.artboards[0]
      found.push({
        id, name: a.name, width: a.width, height: a.height,
        ...(f.thumbnail ? { thumbnail: 'data:image/png;base64,' + Buffer.from(f.thumbnail).toString('base64') } : {})
      })
    } catch { /* left out */ }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name))
}

export async function readBoardTemplate(id: string): Promise<DesignFile> {
  const bytes = await fs.promises.readFile(fileOf(id)).catch(e => {
    throw missing(e) ? new Error('That artboard template is gone.') : e
  })
  const { design, assets, thumbnail } = await readDesignZip(new Uint8Array(bytes))
  if (!design.artboards.length) throw new Error('That artboard template is empty.')
  return { design, assets, thumbnail }
}

/** Saves a one-artboard design under its artboard's name, replacing the template of that name. */
export async function saveBoardTemplate(file: DesignFile): Promise<string> {
  const [board, ...more] = file.design.artboards
  if (!board?.name.trim() || more.length) throw new Error('A template is one named artboard.')
  const id = boardTemplateId(board.name)
  const bytes = await designZipBytes(file)
  await fs.promises.mkdir(DIR, { recursive: true })
  const temp = path.join(DIR, `${id}.${randomUUID()}.tmp`)
  try {
    await fs.promises.writeFile(temp, bytes)
    await fs.promises.rename(temp, fileOf(id))
  } finally {
    await fs.promises.rm(temp, { force: true })
  }
  return id
}

export async function removeBoardTemplate(id: string): Promise<void> {
  await fs.promises.rm(fileOf(id), { force: true })
}
