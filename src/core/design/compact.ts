import fs from 'node:fs'
import type { DesignFile } from '../../shared/design/types'
import { applyDesignOp } from '../../shared/ops/design'
import type { AgentOp } from '../../shared/types'
import { designZipBytes } from '../formats/design'

/**
 * What Compact saves on disk: the .gdesign's bytes as saved, before and after the `compact` op (run on a copy, so a dry
 * run measures the same). Assets the design names but the snapshot doesn't hold are read from the file at `path`.
 */
export async function compactFileBytes(path: string, file: DesignFile, op: AgentOp | null): Promise<{ before: number; after: number }> {
  const base = fs.existsSync(path) ? new Uint8Array(fs.readFileSync(path)) : undefined
  const before = (await designZipBytes(file, base)).length
  if (!op) return { before, after: before }
  const r = await applyDesignOp(file, op)
  const after = r.file ? (await designZipBytes(r.file, base)).length : before
  return { before, after }
}
