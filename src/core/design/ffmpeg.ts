import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FFMPEG_HELP_URL, NO_MP4 } from '../../shared/design/videoExport'
import type { DesignFile } from '../../shared/design/types'
import type { VideoOptions, VideoResult } from './export'

export const FFMPEG_FAILED = "ffmpeg couldn't make the video. Export a GIF instead."

export type Run = (file: string, args: string[]) => Promise<{ code: number; stderr: string }>

export function findFfmpeg(
  setting: string | undefined,
  deps: { exists(path: string): boolean; onPath(name: string): string | null }
): string | null {
  const chosen = setting?.trim()
  return chosen && deps.exists(chosen) ? chosen : deps.onPath('ffmpeg')
}

/** Resolve an executable directly. Windows scripts would require a shell. */
export function installedFfmpeg(setting: string | undefined): string | null {
  const executable = (file: string) => {
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return fs.statSync(file).isFile()
    } catch {
      return false
    }
  }
  const configured = typeof setting === 'string' ? setting.trim() : ''
  return findFfmpeg(configured ? path.resolve(configured) : undefined, {
    exists: executable,
    onPath: name => {
      const exe = process.platform === 'win32' ? name + '.exe' : name
      for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
        const clean = process.platform === 'win32' ? directory.replace(/^"|"$/g, '') : directory
        if (!clean) continue
        const file = path.resolve(clean, exe)
        if (executable(file)) return file
      }
      return null
    }
  })
}

export function runFfmpeg(signal: AbortSignal): Run {
  return (file, args) => new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const kill = () => child.kill('SIGKILL')
    const child = execFile(file, args, { windowsHide: true, timeout: 600_000, killSignal: 'SIGKILL' }, (error, _stdout, stderr) => {
      signal.removeEventListener('abort', kill)
      if (signal.aborted) reject(signal.reason)
      else resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stderr })
    })
    signal.addEventListener('abort', kill, { once: true })
  })
}

type Size = { width: number; height: number }
export interface FrameStream {
  size: Size
  fps: number
  frames: AsyncIterable<Uint8Array>
  notes: string[]
}

class EncodeError extends Error {
  constructor(cause?: unknown) {
    super(FFMPEG_FAILED, { cause })
  }
}

export async function encodeWithFfmpeg(
  ffmpeg: string, _size: Size, fps: number, frames: AsyncIterable<Uint8Array>,
  deps: { run: Run; tmp(): Promise<string>; signal?: AbortSignal }
): Promise<Uint8Array> {
  deps.signal?.throwIfAborted()
  const dir = await deps.tmp()
  try {
    let index = 0
    for await (const frame of frames) {
      deps.signal?.throwIfAborted()
      const name = `frame-${String(++index).padStart(6, '0')}.png`
      await fs.promises.writeFile(path.join(dir, name), frame)
    }
    const out = path.join(dir, 'out.mp4')
    try {
      deps.signal?.throwIfAborted()
      const { code, stderr } = await deps.run(ffmpeg, [
        '-y', '-framerate', String(fps), '-i', path.join(dir, 'frame-%06d.png'),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out
      ])
      deps.signal?.throwIfAborted()
      if (code !== 0) throw new Error(stderr)
      return await fs.promises.readFile(out)
    } catch (e) {
      deps.signal?.throwIfAborted()
      throw new EncodeError(e)
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

type Video = (file: DesignFile, options: VideoOptions) => Promise<VideoResult>

/** Keep the fallback decision here so both CLI and Download use the same behavior. */
export function withFfmpegFallback(video: Video, deps: {
  find(): string | null
  renderFrames(file: DesignFile, options: VideoOptions): Promise<FrameStream>
  run: Run
  signal?: AbortSignal
}): Video {
  const unavailable = (cause?: unknown) => Object.assign(
    new Error(`${NO_MP4} How to add ffmpeg: ${FFMPEG_HELP_URL}`, { cause }), { code: 'NO_MP4' }
  )
  return async (file, options) => {
    try {
      return await video(file, options)
    } catch (e) {
      if (options.format !== 'mp4' || (e as { code?: string } | null)?.code !== 'NO_H264') throw e
    }

    deps.signal?.throwIfAborted()
    const ffmpeg = deps.find()
    if (!ffmpeg) throw unavailable()
    const { size, fps, frames, notes } = await deps.renderFrames(file, options)
    try {
      const bytes = await encodeWithFfmpeg(ffmpeg, size, fps, frames, {
        run: deps.run, tmp: () => fs.promises.mkdtemp(path.join(os.tmpdir(), 'gauzzadocs-ffmpeg-')), signal: deps.signal
      })
      return { bytes, notes: [...notes, 'The MP4 was made with ffmpeg.'] }
    } catch (e) {
      if (e instanceof EncodeError) throw unavailable(e)
      throw e
    }
  }
}

/**
 * A deck's slides as an MP4 made by ffmpeg, for a PC without H.264 in the app: each picture held for the plan's
 * seconds (ffmpeg's concat list), without fades. Throws the same "can't make MP4" error the design export does.
 */
export async function slidesWithFfmpeg(
  ffmpeg: string | null, pngs: Uint8Array[], seconds: number, fps: number, deps: { run: Run; signal?: AbortSignal }
): Promise<Uint8Array> {
  const unavailable = (cause?: unknown) => Object.assign(
    new Error(`${NO_MP4} How to add ffmpeg: ${FFMPEG_HELP_URL}`, { cause }), { code: 'NO_MP4' }
  )
  if (!ffmpeg) throw unavailable()
  deps.signal?.throwIfAborted()
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'gauzzadocs-ffmpeg-'))
  try {
    const names = pngs.map((_, i) => `slide-${String(i + 1).padStart(4, '0')}.png`)
    for (const [i, png] of pngs.entries()) await fs.promises.writeFile(path.join(dir, names[i]), png)
    // concat reads the last picture's duration only when that picture is listed once more after it
    const list = [...names.flatMap(n => [`file '${n}'`, `duration ${seconds}`]), `file '${names.at(-1)}'`].join('\n')
    await fs.promises.writeFile(path.join(dir, 'slides.txt'), list + '\n')
    const out = path.join(dir, 'out.mp4')
    deps.signal?.throwIfAborted()
    const { code, stderr } = await deps.run(ffmpeg, [
      '-y', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'slides.txt'),
      // the repeated last picture would otherwise add a hold of its own: stop at the deck's length
      '-vf', `fps=${fps},format=yuv420p`, '-t', String(pngs.length * seconds), '-c:v', 'libx264', '-movflags', '+faststart', out
    ])
    deps.signal?.throwIfAborted()
    if (code !== 0) throw new Error(FFMPEG_FAILED, { cause: new Error(stderr) })
    return await fs.promises.readFile(out)
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
