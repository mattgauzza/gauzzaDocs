/** Where the app's own update is, for the tab strip and the Help menu. */
export interface UpdateState {
  phase: 'idle' | 'downloading' | 'ready' | 'failed'
  version: string
  /** 0 to 100, while downloading */
  percent: number
}
export type UpdateEvent =
  | { type: 'available'; version: string }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded'; version: string }
  | { type: 'error' }

export const NO_UPDATE: UpdateState = { phase: 'idle', version: '', percent: 0 }

/** The state after an updater event. The same object comes back when nothing the person sees has changed. */
export function nextUpdate(s: UpdateState, e: UpdateEvent): UpdateState {
  switch (e.type) {
    case 'available':
      // the half-hourly check finds an update again while it waits for the restart: it's still ready
      return s.phase === 'ready' && s.version === e.version ? s : { phase: 'downloading', version: e.version, percent: 0 }
    case 'progress': {
      const percent = Math.min(100, Math.max(0, Math.floor(e.percent) || 0))
      return s.phase !== 'downloading' || s.percent === percent ? s : { ...s, percent }
    }
    case 'downloaded':
      return { phase: 'ready', version: e.version, percent: 100 }
    case 'error':
      // a check that fails (offline, GitHub unreachable) is tried again later and isn't worth a word; a download is
      return s.phase === 'downloading' ? { ...s, phase: 'failed' } : s
  }
}
