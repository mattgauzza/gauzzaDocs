import { useId, type ReactNode } from 'react'
import { brushTextureFilter, type BrushTexture } from '../../../shared/design/brushTexture'
import type { Box } from '../../../shared/design/geometry'

export function BrushTexturePreview({ kind, size, ink, children }: { kind: BrushTexture; size: number; ink: Box; children: ReactNode }) {
  const id = `brush-preview-${useId().replace(/[^\w-]/g, '')}`
  return <>
    <defs dangerouslySetInnerHTML={{ __html: brushTextureFilter(kind, size, ink, 'preview', id) }} />
    <g filter={`url(#${id})`}>{children}</g>
  </>
}
