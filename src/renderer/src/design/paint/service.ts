/**
 * The editor's paint service (OpServices.paint): paints a paint op's strokes with the GPU paint model and gives the
 * layer's new picture.
 *
 * The wet paint (colour and volume per pixel) is what later strokes push, pick up and mix with, so it's kept between
 * ops, by the picture it made: painting on a picture continues from its wet paint, and undo (which brings an older
 * picture back) continues from that picture's. Wet paint is big (16 bytes per worked pixel, about 60 MB for a 1200 x 800
 * layer), so only the newest few are kept; for an older one the layer's strokes are painted again, which gives the same
 * paint. A picture with no strokes to repaint is painted over as a dry painting: new paint lies on it and doesn't mix.
 * A design's wet paint goes when it closes, and the engine (its canvases on the graphics card) with the last design or
 * after a while without painting.
 */
import { paintSeed, type PaintJob } from '../../../../shared/design/paint'
import { sharedAssetName } from '../../../../shared/design/sha256'
import { type BrushPaint, PaintEngine, srgbLin } from './engine'

// the wet paint, and the paint left in the painter's brushes (the next stroke with one starts with it)
interface Wet { owner: string; layer: string; width: number; height: number; state: Float32Array; brushes: Map<string, BrushPaint>; ground: string; picture: Float32Array | null }
/** wet paint by the picture it made, most recently used last */
const kept = new Map<string, Wet>()
/** the most memory wet paint is kept in; the newest is kept whatever its size */
const KEEP_BYTES = 128 * 1024 * 1024
/** this long without painting lets go of the engine and all but the newest wet paint */
const IDLE_MS = 120_000
/** the open editors that have painted */
const owners = new Set<string>()
let idle: ReturnType<typeof setTimeout> | undefined
let engine: PaintEngine | null = null
/** the picture whose wet paint the engine holds now, and what it was painted on */
let live: { key: string; wet: Omit<Wet, 'state' | 'brushes'> } | null = null
let queue: Promise<unknown> = Promise.resolve()

/** Paints a job (one at a time: there is one engine) for an editor, which says when it closes (closePaint). */
export function paintJob(job: PaintJob, owner: string): Promise<Uint8Array> {
  owners.add(owner)
  clearTimeout(idle)
  const run = queue.then(() => paint(job, owner))
  queue = run.catch(() => undefined).then(() => {
    clearTimeout(idle)
    if (engine) idle = setTimeout(() => void (queue = queue.then(rest)), IDLE_MS)
  })
  return run
}

/** An editor closed: its wet paint goes once what it's painting is done, and the engine if no other editor paints. */
export function closePaint(owner: string): Promise<unknown> {
  return (queue = queue.then(() => {
    owners.delete(owner)
    for (const [key, wet] of kept) if (wet.owner === owner) kept.delete(key)
    if (live?.wet.owner === owner) live = null
    if (!owners.size) dropEngine()
  }))
}

/** Wet paint kept now, for tests and measuring. */
export const paintMemory = (): { copies: number; bytes: number; engine: boolean } => ({ copies: kept.size, bytes: keptBytes(), engine: !!engine })

const keptBytes = (): number => [...kept.values()].reduce((n, w) => n + w.state.byteLength + (w.picture?.byteLength ?? 0), 0)
function trim(limit: number): void {
  while (kept.size > 1 && keptBytes() > limit) kept.delete(kept.keys().next().value as string)
}
function rest(): void {
  trim(0)
  dropEngine()
}
function dropEngine(): void {
  clearTimeout(idle)
  engine?.dispose()
  engine = null
  live = null
}

async function paint(job: PaintJob, owner: string): Promise<Uint8Array> {
  const e = (engine ??= new PaintEngine())
  const { width, height } = job
  let wet: Omit<Wet, 'state' | 'brushes'>
  if (!job.fresh && live && job.asset !== null && live.key === job.asset && live.wet.layer === job.layer) {
    wet = live.wet // the engine holds this picture's paint already
  } else {
    const was = !job.fresh && job.asset !== null ? kept.get(job.asset) : undefined
    e.setup(width, height, paintSeed(job.layer))
    if (was && was.layer === job.layer && was.width === width && was.height === height) {
      e.writeState(was.state)
      e.setBrushState(was.brushes)
      wet = was
    } else if (job.fresh || job.history?.length) {
      // a bare canvas: painted from the strokes (all of them, or the ones before these, to bring the wet paint back)
      wet = { owner, layer: job.layer, width, height, ground: job.ground, picture: null }
      if (!job.fresh) for (const s of job.history!) e.stroke(s)
    } else if (job.asset !== null && job.bytes) {
      // no wet paint for it: the picture becomes a dry painting under the new paint
      wet = { owner, layer: job.layer, width, height, ground: '#000000', picture: await linearPixels(job.bytes, width, height) }
    } else {
      wet = { owner, layer: job.layer, width, height, ground: job.ground, picture: null }
    }
    e.setGroundPicture(wet.picture)
  }
  for (const s of job.strokes) e.stroke(s)
  const png = await pngOf(e.render(wet.ground), width, height)
  const key = sharedAssetName(png, 'png')
  kept.delete(key)
  wet = { ...wet, owner }
  kept.set(key, { ...wet, state: e.readState(), brushes: e.brushState() })
  trim(KEEP_BYTES)
  live = { key, wet }
  return png
}

async function pngOf(px: Uint8ClampedArray, w: number, h: number): Promise<Uint8Array> {
  const c = new OffscreenCanvas(w, h)
  const ctx = c.getContext('2d')!
  ctx.putImageData(new ImageData(px as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0)
  const blob = await c.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await blob.arrayBuffer())
}

/** A picture's pixels as linear RGB, at w by h. */
async function linearPixels(bytes: Uint8Array, w: number, h: number): Promise<Float32Array> {
  const bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]))
  const c = new OffscreenCanvas(w, h)
  const ctx = c.getContext('2d')!
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const d = ctx.getImageData(0, 0, w, h).data
  const lut = Float32Array.from({ length: 256 }, (_, i) => srgbLin(i / 255))
  const out = new Float32Array(w * h * 3)
  for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {
    out[j] = lut[d[i]]
    out[j + 1] = lut[d[i + 1]]
    out[j + 2] = lut[d[i + 2]]
  }
  return out
}
