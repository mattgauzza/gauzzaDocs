/// <reference types="vite/client" />
interface GdBridge {
  platform: string
  call<T = any>(method: string, ...args: unknown[]): Promise<T>
  serve(channel: 'agent' | 'link' | 'open' | 'close' | 'snapshot' | 'look-prepare' | 'look-shot' | 'design-raster' | 'design-compact' | 'design-video' | 'design-frames' | 'slides-video' | 'history-restore' | 'print' | 'payload', handler: (req: any) => Promise<unknown>): () => void
  on(channel: 'confirm-quit' | 'large-progress' | 'comments-changed' | 'listeners' | 'agents-state' | 'update' | 'context-command' | 'folder-changed' | 'history-paused' | 'history-changed' | 'kit-changed' | 'linked-changed' | 'activity', cb: (...a: any[]) => void): () => void
  tabs(list: unknown[]): void
  changed(file: string, info?: Record<string, unknown>): void
  contextTarget(kind: 'doc' | 'text' | 'other'): void
  pathFor(file: File): string
}
interface Window {
  gd: GdBridge
}
