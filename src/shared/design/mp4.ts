// Load this module with import() from the look window when exporting an MP4.
import { ArrayBufferTarget, Muxer } from 'mp4-muxer'

type Size = { width: number; height: number }
type ProbeConfig = Size & { codec: string; bitrate: number; framerate: number }

export const CODECS = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033'] as const
export const NO_MP4 = "This PC can't make MP4 video. Export a GIF instead, or add ffmpeg to make MP4 here."
export const FFMPEG_HELP_URL = 'https://github.com/mattgauzza/gauzzaDocs#optional-ffmpeg-for-mp4'

export function videoSize(width: number, height: number): Size & { scaled: boolean } {
  const longSide = Math.max(width, height)
  const scaled = longSide > 3840
  const even = (side: number) => Math.max(2, 2 * Math.floor((scaled ? side * 3840 / longSide : side) / 2))
  return { width: even(width), height: even(height), scaled }
}

export function bitrate(width: number, height: number, fps: number): number {
  return Math.max(1_000_000, Math.min(50_000_000, Math.round(width * height * fps / 10)))
}

function probeConfig(codec: string, { width, height }: Size, fps: number): ProbeConfig {
  return { width, height, codec, bitrate: bitrate(width, height, fps), framerate: fps }
}

export async function pickCodec(
  isSupported: (config: ProbeConfig) => Promise<boolean>, size: Size, fps: number
): Promise<string | null> {
  for (const codec of CODECS) {
    if (await isSupported(probeConfig(codec, size, fps))) return codec
  }
  return null
}

export class Mp4Writer {
  private readonly target = new ArrayBufferTarget()
  private readonly muxer: Muxer<ArrayBufferTarget>

  constructor(width: number, height: number, fps: number) {
    this.muxer = new Muxer({
      target: this.target,
      // Fractional rates use the muxer's default timebase and supplied sample timestamps.
      video: { codec: 'avc', width, height, frameRate: Number.isInteger(fps) ? fps : undefined },
      fastStart: 'in-memory'
    })
  }

  chunk(c: { data: Uint8Array; timestamp: number; duration: number; key: boolean }, meta?: unknown): void {
    this.muxer.addVideoChunkRaw(
      c.data, c.key ? 'key' : 'delta', c.timestamp, c.duration, meta as EncodedVideoChunkMetadata | undefined
    )
  }

  finish(): Uint8Array {
    this.muxer.finalize()
    return new Uint8Array(this.target.buffer)
  }
}

/**
 * Render into the selected output size and flatten onto an opaque background before returning
 * each frame source. The source may be reused by the next call. A null result means H.264
 * is unavailable, so the caller can choose its fallback before rendering any frames.
 */
export async function encodeMp4(
  size: Size, fps: number, frameCount: number,
  renderFrame: (index: number) => CanvasImageSource | Promise<CanvasImageSource>
): Promise<Uint8Array | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null
  // The muxer expects chronological chunks. Realtime turns off H.264 frame reordering.
  const config = (base: ProbeConfig): VideoEncoderConfig => ({
    ...base, avc: { format: 'avc' }, latencyMode: 'realtime'
  })
  const codec = await pickCodec(async base => {
    const result = await VideoEncoder.isConfigSupported(config(base))
    return result.supported === true
  }, size, fps)
  if (!codec) return null

  const writer = new Mp4Writer(size.width, size.height, fps)
  const timestampAt = (index: number) => Math.round(index * 1_000_000 / fps)
  let keyframeCount = 0
  let nextKeyframe = 0
  let written = 0
  let failure: { error: unknown } | undefined
  let ready: (() => void) | undefined
  const wake = () => {
    const resolve = ready
    ready = undefined
    resolve?.()
  }
  const fail = (error: unknown) => {
    failure ??= { error }
    wake()
  }
  const checkError = () => {
    if (failure) throw failure.error
  }
  const encoder = new VideoEncoder({
    output(chunk, metadata) {
      if (failure) return
      try {
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        const index = Math.round(chunk.timestamp * fps / 1_000_000)
        writer.chunk({
          data, timestamp: chunk.timestamp, duration: chunk.duration ?? timestampAt(index + 1) - chunk.timestamp,
          key: chunk.type === 'key'
        }, metadata)
        written++
      } catch (error) {
        fail(error)
      }
    },
    error: fail
  })

  try {
    encoder.addEventListener('dequeue', wake)
    encoder.configure(config(probeConfig(codec, size, fps)))
    for (let index = 0; index < frameCount; index++) {
      while (encoder.encodeQueueSize >= 4) {
        checkError()
        await new Promise<void>(resolve => { ready = resolve })
      }
      checkError()
      const source = await renderFrame(index)
      checkError()
      const timestamp = timestampAt(index)
      const frame = new VideoFrame(source, { timestamp, duration: timestampAt(index + 1) - timestamp })
      try {
        const keyFrame = index === nextKeyframe
        encoder.encode(frame, { keyFrame })
        if (keyFrame) nextKeyframe = Math.round(++keyframeCount * 2 * fps)
      } finally {
        frame.close()
      }
    }
    await encoder.flush()
    checkError()
    if (written !== frameCount) throw new Error("The video encoder didn't encode every frame.")
    return writer.finish()
  } finally {
    encoder.removeEventListener('dequeue', wake)
    if (encoder.state !== 'closed') encoder.close()
  }
}
