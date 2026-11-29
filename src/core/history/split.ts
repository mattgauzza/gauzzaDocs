// Splitting a .gdesign zip so version history keeps its big assets (packed fonts, photos) once across versions.
import { walkZipDirectory } from '../formats/design'

/** Assets smaller than this stay in the zip: cutting them out saves little. */
export const MIN_CUT = 64 * 1024
const LOCAL = 0x04034b50

export interface Cut {
  /** Where the asset's data starts in the whole file. */
  at: number
  size: number
  bytes: Uint8Array
  /** The asset's file extension (how storeObject decides to compress it). */
  ext: string
}

/**
 * Cuts the data of every entry under `assets/` stored as it is (method 0) and at least 64 KB out of a zip, found from
 * its central directory (walkZipDirectory, the walk that guards opening a design). `thin` is the zip without those
 * bytes; the cuts are in ascending order of where they sit in the whole file and never overlap. An entry whose local
 * header can't be found where the directory says, or whose data runs past the file, is left in. Null when nothing
 * qualifies or the zip can't be read.
 */
export function splitZip(bytes: Uint8Array): { thin: Uint8Array; cuts: Cut[] } | null {
  const found: { at: number; size: number; ext: string }[] = []
  try {
    const ok = walkZipDirectory(bytes, (pos, v, shift) => {
      const method = v.getUint16(pos + 10, true)
      const compressed = v.getUint32(pos + 20, true)
      const plain = v.getUint32(pos + 24, true)
      const nameLen = v.getUint16(pos + 28, true)
      const offset = v.getUint32(pos + 42, true)
      if (method !== 0 || compressed !== plain || compressed < MIN_CUT || compressed === 0xffffffff || offset === 0xffffffff) return // zip64 sizes: left in
      const local = offset + shift
      const name = Buffer.from(bytes.buffer, bytes.byteOffset + pos + 46, nameLen).toString('latin1')
      if (!name.startsWith('assets/') || name.endsWith('/')) return
      if (local < 0 || local + 30 > bytes.byteLength || v.getUint32(local, true) !== LOCAL || v.getUint16(local + 8, true) !== 0) return
      const at = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
      if (at + compressed > bytes.byteLength) return
      const dot = name.lastIndexOf('.')
      const ext = dot > name.lastIndexOf('/') ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : ''
      found.push({ at, size: compressed, ext: ext || 'bin' })
    })
    if (!ok) return null
  } catch {
    return null // not a zip we can read: kept whole
  }
  found.sort((a, b) => a.at - b.at)
  const cuts: Cut[] = []
  let end = 0
  for (const c of found) {
    if (c.at < end) continue // overlaps the one before: a strange zip, leave this one in
    cuts.push({ ...c, bytes: bytes.subarray(c.at, c.at + c.size) })
    end = c.at + c.size
  }
  if (!cuts.length) return null
  const thin = new Uint8Array(bytes.byteLength - cuts.reduce((a, c) => a + c.size, 0))
  let from = 0
  let to = 0
  for (const c of cuts) {
    thin.set(bytes.subarray(from, c.at), to)
    to += c.at - from
    from = c.at + c.size
  }
  thin.set(bytes.subarray(from), to)
  return { thin, cuts }
}

/**
 * The whole file again: `thin` with each cut's bytes put back at `at` (offsets in the whole file, ascending). Throws
 * when the cuts don't fit (out of order, or past the end): the caller then has no file to give.
 */
export function joinZip(thin: Uint8Array, cuts: { at: number; bytes: Uint8Array }[]): Uint8Array {
  const out = new Uint8Array(thin.byteLength + cuts.reduce((a, c) => a + c.bytes.byteLength, 0))
  let from = 0 // in thin
  let to = 0 // in out
  for (const c of cuts) {
    const gap = c.at - to
    if (gap < 0 || from + gap > thin.byteLength) throw new Error('These parts do not make a whole file.')
    out.set(thin.subarray(from, from + gap), to)
    from += gap
    to += gap
    out.set(c.bytes, to)
    to += c.bytes.byteLength
  }
  out.set(thin.subarray(from), to)
  return out
}
