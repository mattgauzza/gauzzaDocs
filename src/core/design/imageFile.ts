import fs from 'node:fs'
import { IMAGE_FILE_TOO_LARGE, IMAGE_TOO_MANY_PIXELS, MAX_IMAGE_FILE, MAX_IMAGE_PIXELS, imageInfo } from '../../shared/design/svgClean'
import type { AgentOp } from '../../shared/types'

/** Read a local picture through one descriptor. Reject oversized files or pixel dimensions before allocating the full buffer. */
export function readImageBytes(file: string): Buffer {
  const cantRead = new Error(`Can't read the image file ${file}.`)
  let fd: number
  try { fd = fs.openSync(file, 'r') } catch { throw cantRead }
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw cantRead
    if (stat.size > MAX_IMAGE_FILE) throw new Error(IMAGE_FILE_TOO_LARGE)
    const read = (dest: Buffer, offset: number) => {
      while (offset < dest.length) {
        const count = fs.readSync(fd, dest, offset, dest.length - offset, null)
        if (!count) throw cantRead
        offset += count
      }
    }
    const head = Buffer.allocUnsafe(Math.min(stat.size, 1024 * 1024))
    read(head, 0)
    const info = imageInfo(head)
    if (info && info.width * info.height > MAX_IMAGE_PIXELS) throw new Error(IMAGE_TOO_MANY_PIXELS)
    const bytes = head.length === stat.size ? head : Buffer.allocUnsafe(stat.size)
    if (bytes !== head) {
      head.copy(bytes)
      read(bytes, head.length)
    }
    if (fs.fstatSync(fd).size !== stat.size) throw cantRead
    return bytes
  } finally {
    fs.closeSync(fd)
  }
}

/** Materialize CLI references at the receiving process. Image bytes never travel through the JSON HTTP bridge. */
export function referenceFileOp(op: AgentOp): AgentOp {
  if (op.op !== 'reference' || op.imagePath === undefined) return op
  const { imagePath, ...reference } = op
  if (typeof imagePath !== 'string' || reference.data !== undefined || reference.remove !== undefined) {
    throw new Error('Use one reference image path without data or remove.')
  }
  return { ...reference, data: readImageBytes(imagePath) }
}
