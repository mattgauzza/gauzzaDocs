import inline from '../../../../resources/fonts/LiberationSans-Regular.ttf?inline'

// The fallback font (Liberation Sans Regular) is built into the window, so a design never waits on the file worker for
// it. On a cold start that worker is still loading its libraries and is busy with the file being opened, history and
// the Home screen's thumbnails, which left a photo or a design without text on "Loading fonts" for many seconds.
// The bytes are the same file the worker and the CLI read (resources/fonts), so measuring stays the same everywhere.

let bytes: Promise<Uint8Array> | null = null

/** The fallback font's bytes, decoded once. */
export function bundledFallbackFont(): Promise<Uint8Array> {
  bytes ??= Promise.resolve().then(() => {
    const text = atob(inline.slice(inline.indexOf(',') + 1))
    const out = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
    return out
  })
  return bytes
}
