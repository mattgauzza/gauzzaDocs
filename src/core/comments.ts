import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { CommentAnchor } from '../shared/types'
import { type CommentImage, type CommentImageInput, MAX_COMMENT_IMAGES, MAX_COMMENT_IMAGE_SIZE, MAX_COMMENT_IMAGES_SIZE } from '../shared/commentImages'
import { HOME, norm, samePath } from './paths'

/**
 * Comment threads on files, shared by the person (in the window) and agents (through gdocs).
 * Kept in ~/.gauzzadocs/comments.json, keyed by file path; threads follow renames made in the app.
 * While the app runs, main is the only writer (the CLI goes through the bridge), so writes never race.
 */
export interface Reply {
  id: string
  author: string
  by: 'user' | 'agent'
  text: string
  created: number
  images?: CommentImage[]
}
export interface Thread extends Reply {
  quote?: string // the text the comment is about, when something was selected
  before?: string // the words just before the quote, telling it from the same words elsewhere in the file
  anchor?: CommentAnchor // where, when the editor knows (a design's artboard and layer, say)
  resolved?: boolean
  replies: Reply[]
}

const FILE = path.join(HOME, 'comments.json')
const IMAGES = path.join(HOME, 'comment-images')
type Store = Record<string, Thread[]>

const read = (): Store => {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch {
    return {}
  }
}
const write = (s: Store) => {
  fs.mkdirSync(HOME, { recursive: true })
  const tmp = `${FILE}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2))
  fs.renameSync(tmp, FILE)
}
const keyOf = (s: Store, file: string) => Object.keys(s).find(k => samePath(k, file)) || norm(file)
const newId = () => crypto.randomBytes(4).toString('hex')
const imagePath = (id: string) => path.join(IMAGES, id)

function discardImages(images: CommentImage[]): void {
  for (const image of images) {
    if (!/^[a-f0-9]{32}$/.test(image.id)) continue
    try { fs.unlinkSync(imagePath(image.id)) } catch { /* already missing or temporarily unavailable */ }
  }
}

function saveImages(inputs: CommentImageInput[] = []): CommentImage[] {
  if (!Array.isArray(inputs) || inputs.length > MAX_COMMENT_IMAGES) throw new Error('Attach up to 8 screenshots')
  let total = 0
  const checked = inputs.map(input => {
    if (!(input?.bytes instanceof Uint8Array) || input.bytes.length > MAX_COMMENT_IMAGE_SIZE) {
      throw new Error('Each screenshot can be up to 8 MB')
    }
    const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength)
    total += bytes.length
    const kind =
      bytes.length >= 24 && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' :
      bytes.length >= 4 && bytes.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' :
      bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null
    if (kind === null || kind !== input.type) throw new Error('Use a PNG, JPEG or WebP screenshot')
    return { bytes, type: input.type }
  })
  if (total > MAX_COMMENT_IMAGES_SIZE) throw new Error('Screenshots can be up to 24 MB in total')
  if (checked.length) fs.mkdirSync(IMAGES, { recursive: true })
  const stored: CommentImage[] = []
  try {
    for (const { bytes, type } of checked) {
      const id = crypto.randomBytes(16).toString('hex')
      const fd = fs.openSync(imagePath(id), 'wx')
      stored.push({ id, type, size: bytes.length })
      try { fs.writeFileSync(fd, bytes) } finally { fs.closeSync(fd) }
    }
    return stored
  } catch (error) {
    discardImages(stored)
    throw error
  }
}

function writeMessage(s: Store, message: Reply, inputs?: CommentImageInput[]): void {
  const images = saveImages(inputs)
  if (images.length) message.images = images
  try { write(s) } catch (error) {
    discardImages(images)
    throw error
  }
}

export function readImage(file: string, id: string): CommentImageInput {
  if (/^[a-f0-9]{32}$/.test(id)) {
    for (const thread of list(file, { all: true })) {
      for (const message of [thread, ...thread.replies]) {
        const image = message.images?.find(item => item.id === id)
        if (image) return { type: image.type, bytes: fs.readFileSync(imagePath(id)) }
      }
    }
  }
  throw new Error('No such screenshot on this file')
}

export function list(file: string, opts: { all?: boolean } = {}): Thread[] {
  const s = read()
  return (s[keyOf(s, file)] || []).filter(t => opts.all || !t.resolved)
}

export function add(file: string, c: { text: string; author: string; by: 'user' | 'agent'; quote?: string; before?: string; anchor?: Thread['anchor']; images?: CommentImageInput[] }): Thread {
  if (!c.text?.trim() && !c.images?.length) throw new Error('A comment needs text or a screenshot')
  const s = read()
  const k = keyOf(s, file)
  const t: Thread = { id: newId(), author: c.author, by: c.by, text: c.text.trim(), created: Date.now(), replies: [] }
  if (c.quote?.trim()) t.quote = c.quote.trim().slice(0, 2000)
  if (t.quote && c.before) t.before = String(c.before).slice(-60)
  if (c.anchor) t.anchor = c.anchor
  s[k] = [...(s[k] || []), t]
  writeMessage(s, t, c.images)
  return t
}

function find(s: Store, file: string, id: string) {
  const t = (s[keyOf(s, file)] || []).find(x => x.id === id || x.replies.some(r => r.id === id))
  if (!t) throw new Error(`No comment ${id} on ${path.basename(file)}`)
  return t
}

export function reply(file: string, id: string, r: { text: string; author: string; by: 'user' | 'agent'; images?: CommentImageInput[] }): { thread: Thread; reply: Reply } {
  if (!r.text?.trim() && !r.images?.length) throw new Error('A reply needs text or a screenshot')
  const s = read()
  const t = find(s, file, id)
  const rep: Reply = { id: newId(), author: r.author, by: r.by, text: r.text.trim(), created: Date.now() }
  t.replies.push(rep)
  t.resolved = false // a reply reopens a resolved thread, like Docs
  writeMessage(s, rep, r.images)
  return { thread: t, reply: rep }
}

/** Changes which text a thread is about (the person dragged its ends). Its replies and state stay. */
export function requote(file: string, id: string, q: { quote: string; before?: string }): Thread {
  const quote = String(q.quote || '').trim()
  if (!quote) throw new Error('A comment has to cover some text')
  if (quote.length > 10_000) throw new Error('A comment can cover up to 10,000 characters')
  const s = read()
  const t = find(s, file, id)
  t.quote = quote
  t.before = String(q.before || '').slice(-60) || undefined
  write(s)
  return t
}

export function resolve(file: string, id: string, resolved = true): Thread {
  const s = read()
  const t = find(s, file, id)
  t.resolved = resolved
  write(s)
  return t
}

export function remove(file: string, id: string) {
  const s = read()
  const k = keyOf(s, file)
  const thread = s[k]?.find(t => t.id === id)
  s[k] = (s[k] || []).filter(t => t.id !== id)
  write(s)
  if (thread) discardImages([thread, ...thread.replies].flatMap(message => message.images ?? []))
}

export function renameComments(from: string, to: string) {
  const s = read()
  const k = Object.keys(s).find(x => samePath(x, from))
  if (!k) return
  s[norm(to)] = s[k]
  delete s[k]
  write(s)
}
