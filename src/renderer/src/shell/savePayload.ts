import type { FilePayload } from '../../../shared/types'
import type { EditorHandle } from '../editor'

/**
 * Saves what an editor holds through `write` and returns the payload that reached the disk, with the file's new
 * modification time (the editor's `saved` is told about that payload).
 *
 * A design's save sends only the assets its file doesn't hold yet (`partial`), and the worker copies the rest from the
 * file on disk. When that fails, the file on disk is the likely cause: another program (a sync tool, git) replaced it
 * with one that lacks those assets ("Asset ... is missing.") or that can't be read. So it's saved once more with
 * everything (peekPayload), which never reads the file. A failure that has nothing to do with the file fails again the
 * same way, and that error is the one reported. Plain code with no window, so tests drive it against real saves.
 */
export async function savePayload(
  h: Pick<EditorHandle, 'getPayload' | 'peekPayload'>,
  write: (payload: FilePayload) => Promise<number>
): Promise<{ payload: FilePayload; mtime: number }> {
  const payload = await h.getPayload()
  try {
    return { payload, mtime: await write(payload) }
  } catch (e) {
    if (payload.kind !== 'design' || !payload.partial || !h.peekPayload) throw e
    const full = await h.peekPayload()
    return { payload: full, mtime: await write(full) }
  }
}

/**
 * Has an editor finish what the person has under way (a design's text editing session) and waits for it to be in. A
 * failure there doesn't stop what comes next: the editor already showed it.
 */
export async function finish(h: Pick<EditorHandle, 'flush'> | null | undefined): Promise<void> {
  try {
    await h?.flush?.()
  } catch {
    // shown by the editor
  }
}

/**
 * Runs `job` once the editor has finished what's under way, for anything that reads the content (export, a design's
 * download): it then reads the content with the session's text in it.
 */
export async function afterFinish<T>(h: Pick<EditorHandle, 'flush'> | null | undefined, job: () => T | Promise<T>): Promise<T> {
  await finish(h)
  return job()
}

/**
 * Everything an editor holds, for a copy somewhere else (Save as): what's under way finished first, then the whole
 * content, a design's assets included (a new file has none of them yet).
 */
export async function fullPayload(h: Pick<EditorHandle, 'flush' | 'getPayload' | 'peekPayload'>): Promise<FilePayload> {
  await finish(h)
  const payload = await h.getPayload()
  return payload.kind === 'design' && payload.partial && h.peekPayload ? h.peekPayload() : payload
}
