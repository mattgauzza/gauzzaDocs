/** Allow the app to report its deadline before the CLI's transport deadline expires. */
export const VIDEO_EXPORT_TIMEOUT_MS = 600_000
export const VIDEO_RPC_TIMEOUT_MS = VIDEO_EXPORT_TIMEOUT_MS + 30_000

export function videoTimeoutError(): Error {
  return new Error('Video export took too long. Try a smaller size or a shorter animation.')
}
