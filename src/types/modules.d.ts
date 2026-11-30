declare module 'turndown-plugin-gfm' {
  import type TurndownService from 'turndown'
  export const gfm: TurndownService.Plugin
  export const tables: TurndownService.Plugin
  export const strikethrough: TurndownService.Plugin
  export const taskListItems: TurndownService.Plugin
}
declare module '@turbodocx/html-to-docx' {
  const htmlToDocx: (html: string, header?: string | null, options?: Record<string, unknown>, footer?: string | null) => Promise<Buffer | ArrayBuffer | Blob>
  export default htmlToDocx
}

declare module 'gifenc' {
  type FrameOptions = {
    palette?: number[][]
    transparent?: boolean
    transparentIndex?: number
    delay?: number
    repeat?: number
  }
  export function GIFEncoder(): {
    writeFrame(indexes: Uint8Array, width: number, height: number, options: FrameOptions): void
    finish(): void
    bytes(): Uint8Array
  }
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number): number[][]

  // The browser entry has named exports. Node exposes the CommonJS exports under default.
  const entry: typeof GIFEncoder | { GIFEncoder: typeof GIFEncoder; quantize: typeof quantize }
  export default entry
}
