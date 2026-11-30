/** Allow the app to report its deadline before the CLI's transport deadline expires. */
export const VIDEO_EXPORT_TIMEOUT_MS = 600_000
export const VIDEO_RPC_TIMEOUT_MS = VIDEO_EXPORT_TIMEOUT_MS + 30_000

export function videoTimeoutError(): Error {
  return new Error('Video export took too long. Try a smaller size or a shorter animation.')
}

export const NO_MP4 = "This PC can't make MP4 video. Export a GIF instead, or add ffmpeg to make MP4 here."
export const FFMPEG_HELP_URL = 'https://github.com/mattgauzza/gauzzaDocs#optional-ffmpeg-for-mp4'

/** A thrown Error loses custom properties on its way from the renderer through contextBridge. */
export type NoH264 = { noH264: true }
