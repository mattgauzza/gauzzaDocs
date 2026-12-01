import type { Design } from '../../../shared/design/types'
import { designReadText } from '../../../shared/ops/design'
import { diffLines } from '../shell/diff'

export interface DesignAgent { name: string; op: string }
export type DesignChange = ReturnType<typeof designChange>

/** Capture exactly one commit. Formatting its layer lists is needed only when the tab has a listener. */
export function designChange(before: Design, after: Design, summary: string, agent?: DesignAgent) {
  return {
    agent,
    event() {
      const previous = designReadText(before)
      const current = designReadText(after)
      return {
        type: 'edit' as const,
        ...(agent ? { by: 'agent' as const, author: agent.name } : { by: 'user' as const }),
        ...(previous === current ? { summary } : diffLines(previous, current))
      }
    }
  }
}
