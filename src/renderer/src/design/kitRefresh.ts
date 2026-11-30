import { refreshKit, type KitSource } from '../../../shared/design/kit'
import type { DesignFile } from '../../../shared/design/types'

export function kitRefresh(file: DesignFile, kit: KitSource | null) {
  return { ...refreshKit(file, kit), dirty: false as const }
}
