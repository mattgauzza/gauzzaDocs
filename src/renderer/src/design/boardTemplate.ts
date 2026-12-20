import { newDesign } from '../../../shared/design/model'
import type { Artboard, DesignFile, Layer } from '../../../shared/design/types'
import { applyDesignOp } from '../../../shared/ops/design'

/**
 * An artboard as a template: a design of its own holding only it, under `name`, with what it draws with. `layers`
 * replaces its layers (the selected ones alone). Its reference image stays behind: that belongs to one drawing.
 */
export async function templateOf(file: DesignFile, board: Artboard, name: string, layers: Layer[] = board.layers): Promise<DesignFile> {
  const source: DesignFile = { design: { ...file.design, artboards: [{ ...board, layers }] }, assets: file.assets }
  const blank: DesignFile = { design: newDesign('instagram'), assets: {} }
  const spare = blank.design.artboards[0]
  // the one artboard the blank design starts with goes, and its name must not be in the way
  blank.design.artboards[0] = { ...spare, name: name === 'x' ? 'y' : 'x' }
  const added = await applyDesignOp(blank, { op: 'artboard', action: 'add', name, source })
  return (await applyDesignOp(added.file!, { op: 'artboard', action: 'delete', artboard: spare.id })).file!
}
