import fs from 'node:fs/promises'
import path from 'node:path'
import type { DesignFile } from '../../shared/design/types'
import { readDesignZip, readDesignZipId } from '../formats/design'
import { IGNORED, projectFor, updateProjectKit, type Project } from '../projects'
import { norm, samePath } from '../paths'

type Kit = NonNullable<Project['kit']>

const MAX_FOLDERS = 20_000
const MAX_DESIGNS = 2_000

function inside(folder: string, file: string): boolean {
  const relative = path.relative(folder, file)
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

async function realPath(file: string): Promise<string | null> {
  return fs.realpath(file).catch(() => null)
}

/** Reads the design's persisted id without inflating assets. */
export async function designIdOf(file: string): Promise<string | null> {
  try {
    return await readDesignZipId(file)
  } catch {
    return null
  }
}

export async function setProjectKit(file: string, on: boolean, beforeMark?: () => Promise<void>): Promise<{ project: string; id: string } | null> {
  const project = projectFor(file)
  const root = project && await realPath(project.path)
  const real = await realPath(file)
  if (!project || !inside(project.path, file) || (root && real && !inside(root, real))) {
    throw new Error(path.basename(file) + " isn't in a project. Add its folder as a project first.")
  }
  const id = await designIdOf(file)
  if (!id) return null
  if (on && beforeMark) {
    await beforeMark()
    if (await designIdOf(file) !== id) throw new Error('The design changed while marking the brand kit. Reload it and try again.')
  }
  const updated = updateProjectKit(project.path, kit => on ? { id, path: norm(file) } : kit?.id === id ? undefined : kit)
  return on && updated ? { project: updated.name, id } : null
}

async function scanKit(folder: string, id: string): Promise<string | null> {
  const folders = [folder]
  let designs = 0
  for (let index = 0; index < folders.length; index++) {
    const dir = folders[index]
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const file = path.join(dir, entry.name)
      if (entry.isDirectory() && folders.length < MAX_FOLDERS && !IGNORED.has(entry.name)) folders.push(file)
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.gdesign') continue
      if (await designIdOf(file) === id) return file
      if (++designs === MAX_DESIGNS) return null
    }
  }
  return null
}

export async function findKit(file: string): Promise<{ path: string; id: string } | null> {
  const project = projectFor(file)
  const saved = project?.kit
  if (!project || !inside(project.path, file) || typeof saved?.id !== 'string' || typeof saved.path !== 'string') return null
  const root = await realPath(project.path)
  if (!root) return null
  const source = await realPath(file)
  if (source && !inside(root, source)) return null

  const real = inside(project.path, saved.path) && await realPath(saved.path)
  if (real && inside(root, real) && await designIdOf(real) === saved.id) return saved
  const found = await scanKit(project.path, saved.id)
  if (!found) return null
  const updated = updateProjectKit(project.path, current =>
    current?.id === saved.id && samePath(current.path, saved.path) ? { id: saved.id, path: found } : current)
  const current = updated?.kit
  return current?.id === saved.id && samePath(current.path, found) ? current : null
}

export async function kitOf(file: string): Promise<{ path: string; mtime: number; file: DesignFile } | null> {
  const kit = await findKit(file)
  if (!kit) return null
  try {
    const { mtimeMs: mtime } = await fs.stat(kit.path)
    const design = await readDesignZip(await fs.readFile(kit.path))
    return design.design.id === kit.id ? { path: kit.path, mtime, file: design } : null
  } catch {
    return null
  }
}
