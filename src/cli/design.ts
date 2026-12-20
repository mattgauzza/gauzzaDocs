import fs from 'node:fs'
import path from 'node:path'
import type { Command } from 'commander'
import { registerDesignStream } from './designStream'
import { type ExportOptions, type ExportResult, exportDesign } from '../core/design/export'
import { listLibraryEntries, type PackLabel } from '../core/design/brushLibrary'
import { setProjectKit } from '../core/design/kitStore'
import { isArrangeDirection } from '../shared/design/arrange'
import { BRUSH_FILE_TOO_LARGE, MAX_BRUSH_FILE, brushLoad, parseBrushFile } from '../shared/design/brushes'
import { bristleSettings, type BristleSettings } from '../shared/design/bristleMarks'
import { ICONS } from '../shared/design/icons'
import { kindOf } from '../shared/kinds'
import { readImageBytes } from '../core/design/imageFile'
import { TRACK_PROPS } from '../shared/ops/designAnimate'
import { DEFAULT_FONT, list, number, oneOf, upTo } from '../shared/ops/designLayers'
import type { AgentOp } from '../shared/types'
import { type Ctx, RENDER_NEEDS_APP, callLong, callVideoExport, call, liveOptions, refuseOpenDesign } from './common'
import { type CompactReport, compactLine } from '../shared/design/compact'

// gdocs design ...: commands for designs (.gdesign). Each runs one design op (src/shared/ops/design.ts) through
// ctx.run, so it lands in the open editor as one undo step when the app has the design open, and on disk otherwise.

type Opts = Record<string, unknown>
interface Ids { ids?: string[]; id?: string; note?: string }
interface DiagramResult { id: string; nodes: Record<string, string>; containers: Record<string, string>; links: string[]; note?: string }

/** The file, refused before anything runs when it isn't a design. */
function design(file: string): string {
  if (kindOf(file) !== 'design') throw new Error(`${path.basename(file)} isn't a design. Designs are .gdesign files (gdocs new design <name>).`)
  return file
}

/** The ids an op's reply names, as a list. */
const idsOf = (r: Ids): string => list(r.ids ?? (r.id ? [r.id] : []))
/** A reply as one line saying what was done to which ids, plus any note the op gave. */
const said = (r: Ids, done: string): string => (r.note ? `${done}\n${r.note}` : done)

const onArtboard = (c: Command) => c.option('--artboard <ref>', 'artboard by id or name (default: the first)')
const layerHelp = 'the layer: its id, its name (when unique) or a Group/Child path'
const layerOption = (c: Command) => c.requiredOption('--layer <ref>', layerHelp)

/** Flags that write one property, and the property each writes. */
const PROP_FLAGS: [flag: string, prop: string][] = [
  ['name', 'name'], ['x', 'x'], ['y', 'y'], ['w', 'width'], ['h', 'height'], ['fill', 'fill'], ['stroke', 'stroke'], ['text', 'text'],
  ['font', 'font'], ['size', 'size'], ['radius', 'radius'], ['brush', 'brush']
]
const propOptions = (c: Command) =>
  c
    .option('--name <name>', 'layer name')
    .option('--x <px>', 'left edge')
    .option('--y <px>', 'top edge')
    .option('--w <px>', 'width')
    .option('--h <px>', 'height')
    .option('--fill <paint>', 'fill: #rrggbb, style:<name>, none or a gradient as JSON ({"type":"linear","stops":[{"offset":0,"color":"#fff"},{"offset":1,"color":"#000"}],"angle":90})')
    .option('--stroke <paint>', 'outline: #rrggbb, style:<name>, none or a gradient as JSON, as for --fill; or a color along the path (path, line, rect, ellipse): {"type":"along","stops":[{"offset":0,"color":"#1b2a4a"},{"offset":1,"color":"#8fb3e0"}]}')
    .option('--text <text>', 'text (text layers)')
    .option('--font <family>', 'font family (text layers)')
    .option('--size <px>', 'font size (text layers)')
    .option('--radius <px>', 'corner radius (rectangles): one number, or four for top left, top right, bottom right and bottom left ("8 8 0 0")')
    .option('--image <path>', 'a PNG, JPEG, GIF or WebP file to show (image layers)')
    .option('--props <json>', 'any other properties as a JSON object ("-" = stdin, "@file"), e.g. {"opacity":0.5}')

/** How much of a picture file is read to learn its size. */
/** The picture data ordinary image layer ops accept. */
export function imageFile(file: string): string {
  return `data:;base64,${readImageBytes(file).toString('base64')}`
}

/** Refuse an oversized brush file without reading it into memory. */
function readBrushFile(file: string): string {
  const fd = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error('Choose a brush file.')
    if (stat.size > MAX_BRUSH_FILE) throw new Error(BRUSH_FILE_TOO_LARGE)
    const buffer = Buffer.alloc(MAX_BRUSH_FILE + 1)
    let length = 0
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, null)
      if (!read) break
      length += read
    }
    if (length > MAX_BRUSH_FILE) throw new Error(BRUSH_FILE_TOO_LARGE)
    return buffer.toString('utf8', 0, length)
  } finally {
    fs.closeSync(fd)
  }
}

/** The properties the flags give: --props first, then each flag over it. An image's data may be "@file". */
function propsFrom(ctx: Ctx, o: Opts): Record<string, unknown> {
  let props: Record<string, unknown> = {}
  if (o.props !== undefined) {
    let v: unknown
    try {
      v = JSON.parse(ctx.input(String(o.props)))
    } catch (e) {
      throw new Error(`--props must be a JSON object: ${(e as Error).message}`)
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('--props must be a JSON object, like {"opacity":0.5}')
    props = { ...(v as Record<string, unknown>) }
  }
  for (const [flag, prop] of PROP_FLAGS) if (o[flag] !== undefined) props[prop] = o[flag]
  if (o.image !== undefined) props.data = imageFile(String(o.image))
  else if (typeof props.data === 'string' && props.data.startsWith('@')) props.data = imageFile(props.data.slice(1))
  return props
}

/** Content given as an argument, "-" or "@file", or piped on standard input when left out (never waiting on a terminal). */
function given(ctx: Ctx, v: string | undefined, what: string): string {
  if (v === undefined && process.stdin.isTTY) throw new Error(`Give ${what} as an argument, "-" or "@file", or pipe it on standard input`)
  return ctx.input(v)
}

/** JSON given as given() takes it. */
function jsonInput(ctx: Ctx, v: string | undefined, what: string): unknown {
  const raw = given(ctx, v, what.toLowerCase())
  try {
    return JSON.parse(raw)
  } catch (e) {
    throw new Error(`${what} must be JSON: ${(e as Error).message}`)
  }
}

function diagramText(r: DiagramResult): string {
  const w = Math.max(0, ...[...Object.keys(r.nodes), ...Object.keys(r.containers)].map(k => k.length))
  const rows = [`Diagram group ${r.id}`]
  for (const [id, layer] of Object.entries(r.nodes)) rows.push(`  node ${id.padEnd(w)}  ${layer}`)
  for (const [id, layer] of Object.entries(r.containers)) rows.push(`  box  ${id.padEnd(w)}  ${layer}`)
  r.links.forEach((layer, i) => rows.push(`  link ${String(i + 1).padEnd(w)}  ${layer}`))
  if (r.note) rows.push(r.note)
  return rows.join('\n')
}

/** gdocs design ...: commands for designs (.gdesign). */
type ListedBrush = {
  id: string; name: string; kind: string; builtIn: boolean; unknownKind?: boolean
  source: 'builtin' | 'design' | 'library'; pack?: PackLabel; bristle?: BristleSettings
  load?: { ridges: number; grooves: number }
}
/** A bristle-curve brush's settings for the brush list, after two spaces; nothing for other kinds. */
const bristleText = (b: ListedBrush): string => b.bristle
  ? `  density ${b.bristle.density}, length ${b.bristle.length}, coverage ${b.bristle.coverage}, edge ${b.bristle.edge}`
  : ''
/** A loaded brush's load for the brush list, after two spaces; nothing for a brush without one. */
const loadText = (b: ListedBrush): string => b.load ? `  loaded (ridges ${b.load.ridges}, grooves ${b.load.grooves})` : ''

export function registerDesignCommands(program: Command, ctx: Ctx) {
  const d = program
    .command('design')
    .description(
      'design commands (.gdesign): read, add, set, delete, move, group, ungroup, boolean, to-path, mask, unmask, align, distribute, flip, text-path, copy-style, duplicate, guide, grid, reference, ' +
        'animate, timeline, artboard, style, kit, component, apply, stream, sample, compact, svg, diagram, icons, export. Name layers with --layer <id|name|Group/Child path>'
    )

  registerDesignStream(d, ctx)

  liveOptions(
    onArtboard(
      d
        .command('read <file>')
        .description('list the artboards, then each layer: id, name, type, x,y wxh, its text and flags')
        .option('--all-artboards', 'the layers on every artboard')
    )
  ).action(async (file: string, o) => {
    const op: AgentOp = { op: 'read', artboard: o.artboard, allArtboards: o.allArtboards ? true : undefined }
    // --json gives the layer lines as a list, with the artboards, styles and components beside them
    if (ctx.json() && !o.allArtboards) return ctx.out(await ctx.run(design(file), op, o), () => '')
    const r = (await ctx.run(design(file), { ...op, format: 'text' }, o)) as { content: string; notes?: string[] }
    ctx.out(r, () => [r.content, ...(r.notes ?? [])].join('\n'))
  })

  liveOptions(
    propOptions(
      onArtboard(
        d
          .command('add <file>')
          .description('add a layer and print its id. For a freehand path, use --type path and give points and optional smoothing in --props')
          .requiredOption('--type <type>', 'rect | ellipse | line | path | polygon | star | text | image | group | instance | connector')
          .option('--parent <group>', 'a group to put it in (default: the top of the artboard)')
      )
    )
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'add', type: o.type, props: propsFrom(ctx, o), parent: o.parent, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => said(r, `Added ${idsOf(r)}.`))
  })

  liveOptions(
    propOptions(
      onArtboard(
        d
          .command('set <file>')
          .description("change layer properties. To put a layer in a group, use move --to group --parent <group>")
          .option('--layer <ref>', layerHelp)
          .option('--brush <id>', 'path brush id, or none to clear it')
          .option('--layer-ids <ids>', 'comma separated layer ids on one artboard for opacity, blend, visible and locked')
          .option('--part <inner>', "a layer inside an instance's component: sets its text, fill, stroke or visible for this instance only")
          .option('--all-artboards', 'the layer of that name on every artboard that has one')
      )
    )
  ).action(async (file: string, o: Opts) => {
    if (o.layer === undefined && o.layerIds === undefined) throw new Error('Give --layer or --layer-ids.')
    const layerIds = typeof o.layerIds === 'string' ? o.layerIds.split(',').map(id => id.trim()) : undefined
    const op: AgentOp = {
      op: 'set', layer: o.layer, layerIds, props: propsFrom(ctx, o), part: o.part,
      allArtboards: o.allArtboards ? true : undefined, artboard: o.artboard
    }
    const r = (await ctx.run(design(file), op, o)) as Ids
    ctx.out(r, () => said(r, `Changed ${idsOf(r)}.`))
  })

  liveOptions(
    layerOption(onArtboard(d.command('delete <file>').description('delete a layer (and connectors left joining nothing)').option('--all-artboards', 'on every artboard that has it')))
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'delete', layer: o.layer, allArtboards: o.allArtboards ? true : undefined, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Deleted ${idsOf(r)}.`)
  })

  liveOptions(
    onArtboard(
      d
        .command('move <file>')
        .description('move layers in front of or behind others, or one layer into a group')
        .option('--layer <ref>', layerHelp)
        .option('--layer-ids <ids>', 'comma separated layer ids to reorder on one artboard')
        .requiredOption('--to <where>', 'front | back | forward | backward | group')
        .option('--parent <group>', 'with --to group: the group (leave it out for the top of the artboard)')
        .option('--index <n>', 'with --to group: its place there, 0 at the back (default: the front)')
        .option('--all-artboards', 'on every artboard that has it')
    )
  ).action(async (file: string, o: Opts) => {
    if (o.layer === undefined && o.layerIds === undefined) throw new Error('Give --layer or --layer-ids.')
    if (o.to !== 'group' && !isArrangeDirection(o.to)) throw new Error('--to must be front, back, forward, backward or group')
    if (o.to !== 'group' && (o.parent !== undefined || o.index !== undefined)) throw new Error('--parent and --index go with --to group')
    const layerIds = typeof o.layerIds === 'string' ? o.layerIds.split(',').map(id => id.trim()) : undefined
    const to = o.to === 'group' ? { parent: o.parent ?? '', index: o.index } : o.to
    const op: AgentOp = { op: 'move', layer: o.layer, layerIds, to, allArtboards: o.allArtboards ? true : undefined, artboard: o.artboard }
    const r = (await ctx.run(design(file), op, o)) as Ids
    ctx.out(r, () => r.ids?.length ? `Moved ${idsOf(r)}.` : 'Layer order is unchanged.')
  })

  const layersOption = (c: Command) => c.requiredOption('--layers <refs>', 'layers separated by commas: ids, names or paths')

  liveOptions(layersOption(onArtboard(d.command('group <file>').description('put layers in a new group').option('--name <name>', 'group name')))).action(
    async (file: string, o) => {
      const r = (await ctx.run(design(file), { op: 'group', layers: o.layers, name: o.name, artboard: o.artboard }, o)) as Ids
      ctx.out(r, () => `Grouped them as ${r.id}.`)
    }
  )

  liveOptions(layerOption(onArtboard(d.command('ungroup <file>').description('take the layers out of a group and remove it')))).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'ungroup', layer: o.layer, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => said(r, `Ungrouped ${idsOf(r)}.`))
  })

  liveOptions(
    layersOption(
      onArtboard(
        d
          .command('boolean <file>')
          .description(
            'combine two or more rectangles, ellipses, paths or text into one path, where the bottom one was. subtract ' +
              'takes the ones on top away from the bottom one'
          )
          .requiredOption('--op <operation>', 'union | subtract | intersect | exclude')
          .option('--name <name>', "the result's name (default: the bottom one's)")
      )
    )
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'boolean', layers: o.layers, operation: o.op, name: o.name, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Combined them as ${r.id}.`)
  })

  liveOptions(
    layersOption(onArtboard(d.command('to-path <file>').description('convert rectangles, ellipses, lines, polygons and stars to editable paths in place')))
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'toPath', layers: o.layers, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => r.ids?.length ? said(r, `Converted ${idsOf(r)} to paths.`) : r.note ?? '')
  })

  liveOptions(
    layersOption(onArtboard(d.command('mask <file>').description('group layers so the bottom one masks the rest')
      .option('--name <name>', 'group name').option('--mode <mode>', 'clip, luminance or alpha').option('--invert', 'invert a brightness or transparency mask')))
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'mask', layers: o.layers, name: o.name, mode: o.mode, invert: o.invert, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Masked them as group ${r.id}.`)
  })

  liveOptions(layerOption(onArtboard(d.command('unmask <file>').description('release a group mask')))).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'unmask', layer: o.layer, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Released the mask on ${r.id}.`)
  })

  liveOptions(
    layersOption(
      onArtboard(
        d
          .command('align <file>')
          .description('line layers up along one edge or their middles')
          .requiredOption('--edge <edge>', 'left | center | right | top | middle | bottom')
          .option('--to <target>', 'selection (to each other) or artboard (default: to each other, or the artboard for one layer)')
          .option('--to-artboard', 'same as --to artboard')
          .option('--together', 'with --to artboard, move the layers as one block, keeping how they sit to each other')
      )
    )
  ).action(async (file: string, o) => {
    if (o.to !== undefined && o.to !== 'selection' && o.to !== 'artboard') throw new Error('--to must be selection or artboard')
    const to = o.toArtboard ? 'artboard' : o.to
    const r = (await ctx.run(design(file), { op: 'align', layers: o.layers, edge: o.edge, to, together: o.together ? true : undefined, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Aligned ${idsOf(r)}.`)
  })

  liveOptions(
    layersOption(onArtboard(d.command('distribute <file>').description('space 3 or more layers evenly').requiredOption('--axis <axis>', 'x (across) or y (down)')))
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'distribute', layers: o.layers, axis: o.axis, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Spaced ${idsOf(r)} evenly.`)
  })

  liveOptions(
    layersOption(
      onArtboard(
        d
          .command('flip <file>')
          .description('mirror layers in place: x flips them horizontally, y vertically. Flipping again puts them back')
          .requiredOption('--axis <axis>', 'x (horizontal) or y (vertical)')
      )
    )
  ).action(async (file: string, o) => {
    if (o.axis !== 'x' && o.axis !== 'y') throw new Error('--axis must be x or y')
    const r = (await ctx.run(design(file), { op: 'flip', layers: o.layers, axis: o.axis, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => said(r, `Flipped ${idsOf(r)}.`))
  })

  liveOptions(
    layerOption(
      onArtboard(
        d
          .command('text-path <file>')
          .description(
            'put text along the outline of a rectangle, ellipse or path. It stays text you can edit, and the shape goes ' +
              'unless --keep. Change it later with set --props \'{"onPath":{...}}\''
          )
          .option('--text <text>', 'the text (default: Text along a path)')
          .option('--keep', 'keep the shape under the text')
      )
    )
  ).action(async (file: string, o) => {
    const op: AgentOp = { op: 'textPath', layer: o.layer, text: o.text, keep: o.keep ? true : undefined, artboard: o.artboard }
    const r = (await ctx.run(design(file), op, o)) as Ids
    ctx.out(r, () => `Put the text along a path as ${r.id}.`)
  })

  liveOptions(
    layersOption(
      onArtboard(
        d
          .command('copy-style <file>')
          .description(
            "give layers the look of another: its fill, stroke, opacity, blend, shadows, blur and radius, and for text its font, " +
              'size, weight, color, underline, strikethrough and all caps. Each layer takes what its kind has'
          )
          .option('--from <layer>', 'the layer whose style to copy')
          .option('--style <json>', 'the style as JSON properties instead, like {"fill":"#ff0000","opacity":0.5} ("-" or "@file" read it)')
      )
    )
  ).action(async (file: string, o) => {
    if ((o.from === undefined) === (o.style === undefined)) throw new Error('Give either --from (a layer) or --style (its properties)')
    let style: unknown
    if (o.style !== undefined) {
      try {
        style = JSON.parse(ctx.input(String(o.style)))
      } catch (e) {
        throw new Error(`--style must be a JSON object: ${(e as Error).message}`)
      }
    }
    const r = (await ctx.run(design(file), { op: 'pasteStyle', layers: o.layers, from: o.from, style, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Pasted the style onto ${idsOf(r)}.`)
  })

  liveOptions(
    layerOption(
      onArtboard(
        d
          .command('duplicate <file>')
          .description('copy a layer (and what it holds) just in front of it')
          .option('--dx <px>', 'move the copy across by this much')
          .option('--dy <px>', 'move the copy down by this much')
      )
    )
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'duplicate', layer: o.layer, dx: o.dx, dy: o.dy, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Made copy ${idsOf(r)}.`)
  })

  liveOptions(onArtboard(
    d.command('reference <file>')
      .description('set a locked editor-only reference image on an artboard')
      .option('--image <path>', 'a PNG, JPEG, GIF or WebP reference')
      .option('--placement <position>', 'beside the artboard (default) or beneath its layers: beside | beneath')
      .option('--opacity <number>', 'reference opacity from 0 to 1')
      .option('--remove', 'remove the reference image')
  )).action(async (file: string, o) => {
    if (!o.image && o.placement === undefined && o.opacity === undefined && !o.remove) throw new Error('Use --image, --placement, --opacity or --remove.')
    if (o.remove && (o.image || o.placement !== undefined || o.opacity !== undefined)) throw new Error('Use --remove on its own.')
    const op: AgentOp = { op: 'reference', artboard: o.artboard, placement: o.placement, opacity: o.opacity }
    if (o.remove) op.remove = true
    if (o.image) op.imagePath = path.resolve(o.image)
    const r = await ctx.run(design(file), op, o)
    ctx.out(r, () => o.remove ? 'Removed the reference image.' : 'Set the reference image.')
  })

  // ---------- guides and the layout grid (editor aids: they show on the canvas, never in an export) ----------
  liveOptions(
    onArtboard(
      d
        .command('guide <file>')
        .description('add, move or remove ruler guides on an artboard. read --json lists them, numbered from 0. Guides show only in the editor')
        .option('--add <axis:px>', 'a guide: x:<px> is a vertical line that far from the left, y:<px> a horizontal one that far down')
        .option('--move <index:px>', 'move a guide, like 0:120')
        .option('--remove <index>', 'remove a guide')
        .option('--clear', 'remove every guide')
    )
  ).action(async (file: string, o) => {
    const given = ['add', 'move', 'remove', 'clear'].filter(k => o[k] !== undefined)
    if (given.length !== 1) throw new Error('Give one of --add, --move, --remove or --clear')
    let op: AgentOp
    if (o.add !== undefined) {
      const m = /^\s*([xy])\s*:\s*(-?[\d.]+)\s*$/i.exec(String(o.add))
      if (!m || !Number.isFinite(Number(m[2]))) throw new Error('--add takes x:<px> or y:<px>, like x:100')
      op = { op: 'guide', action: 'add', axis: m[1].toLowerCase(), at: Number(m[2]) }
    } else if (o.move !== undefined) {
      const m = /^\s*(\d+)\s*:\s*(-?[\d.]+)\s*$/.exec(String(o.move))
      if (!m || !Number.isFinite(Number(m[2]))) throw new Error('--move takes <index>:<px>, like 0:120')
      op = { op: 'guide', action: 'move', index: Number(m[1]), at: Number(m[2]) }
    } else if (o.remove !== undefined) op = { op: 'guide', action: 'remove', index: o.remove }
    else op = { op: 'guide', action: 'clear' }
    const r = (await ctx.run(design(file), { ...op, artboard: o.artboard }, o)) as { index?: number }
    const index = op.index ?? r.index
    const done = { add: `Added guide ${index}.`, move: `Moved guide ${index}.`, remove: `Removed guide ${index}.`, clear: 'Cleared the guides.' }
    ctx.out(r, () => done[op.action as keyof typeof done])
  })

  /** Columns or rows as "count,gutter,margin" (gutter and margin may be left off). */
  const track = (flag: string, v: unknown): { count: number; gutter: number; margin: number } => {
    const parts = String(v).split(',').map(s => s.trim())
    const nums = parts.map(Number)
    if (parts.length > 3 || parts.some(s => s === '') || !nums.every(Number.isFinite)) throw new Error(`${flag} takes <count>,<gutter>,<margin>, like 12,20,40`)
    return { count: nums[0], gutter: nums[1] ?? 0, margin: nums[2] ?? 0 }
  }
  liveOptions(
    onArtboard(
      d
        .command('grid <file>')
        .description("set an artboard's layout grid. What you leave out stays as it was. The grid shows only in the editor")
        .option('--size <px>', 'square grid lines this far apart, 1 to 1000')
        .option('--columns <count,gutter,margin>', 'columns, like 12,20,40: how many, the gap between them and the space at each side')
        .option('--rows <count,gutter,margin>', 'rows, as columns')
        .option('--color <hex>', 'the tint, like #ff00001a (the default)')
        .option('--none', 'remove the layout grid')
    )
  ).action(async (file: string, o) => {
    const op: AgentOp = { op: 'grid', artboard: o.artboard }
    if (o.none) op.none = true
    else {
      if (o.size !== undefined) op.size = o.size
      if (o.columns !== undefined) op.columns = track('--columns', o.columns)
      if (o.rows !== undefined) op.rows = track('--rows', o.rows)
      if (o.color !== undefined) op.color = o.color
      if (Object.keys(op).length === 2) throw new Error('Give --size, --columns, --rows, --color or --none')
    }
    const r = await ctx.run(design(file), op, o)
    ctx.out(r, () => (o.none ? 'Removed the layout grid.' : 'Set the layout grid.'))
  })

  liveOptions(
    layerOption(onArtboard(
      d.command('animate <file>')
        .description('edit timing, keyframes and effects on a layer')
        .option('--start <s>', 'start time in seconds, or none')
        .option('--end <s>', 'end time in seconds, or none')
        .option('--in <effect>', 'entrance: fade, rise, drop, slide-left, slide-right, pop or none')
        .option('--out <effect>', 'exit: fade, rise, drop, slide-left, slide-right, pop or none')
        .option('--in-length <s>', 'entrance length in seconds')
        .option('--out-length <s>', 'exit length in seconds')
        .option('--at <s>', 'time of a keyframe to add or replace')
        .option('--prop <property>', 'x, y, scale, rotation, opacity or fill')
        .option('--value <value>', 'the keyframe value, a number or a hex color for fill')
        .option('--ease <ease>', 'linear, in, out, in-out or step')
        .option('--remove-key <s>', 'time of a keyframe to remove')
        .option('--effect <effect>', 'text effect: typewriter, fade, rise, pop, word-swap or none')
        .option('--by <unit>', 'reveal by word, letter or line (default: word)')
        .option('--stagger <s>', 'seconds between text units')
        .option('--length <s>', 'length of the effect on each text unit')
        .option('--hold <s>', 'seconds to show each word in word swap')
        .option('--clear', 'clear the existing animation on the layer first')
    ))
  ).action(async (file: string, o) => {
    const op: AgentOp = { op: 'animate', layers: [o.layer], artboard: o.artboard, in: o.in, out: o.out, clear: o.clear }
    for (const side of ['start', 'end'] as const) {
      if (o[side] !== undefined) op[side] = o[side] === 'none' ? null : number(`--${side}`, o[side])
    }
    if (o.inLength !== undefined) op.inLength = number('--in-length', o.inLength)
    if (o.outLength !== undefined) op.outLength = number('--out-length', o.outLength)
    const prop = o.prop === undefined ? undefined : oneOf('--prop', o.prop, TRACK_PROPS)
    if (o.at !== undefined) {
      if (!prop || o.value === undefined) throw new Error('--at needs --prop and --value')
      op.keys = [{
        prop, at: number('--at', o.at), value: prop === 'fill' ? o.value : number('--value', o.value), ease: o.ease
      }]
    } else if (o.value !== undefined || o.ease !== undefined) throw new Error('--value and --ease need --at')
    if (o.removeKey !== undefined) {
      if (!prop) throw new Error('--remove-key needs --prop')
      op.removeKeys = [{ prop, at: number('--remove-key', o.removeKey) }]
    } else if (prop && o.at === undefined) throw new Error('--prop needs --at or --remove-key')
    const textOptions = ['by', 'stagger', 'length', 'hold'] as const
    if (o.effect === undefined || o.effect === 'none') {
      if (textOptions.some(key => o[key] !== undefined)) throw new Error('Give a text effect to set --by, --stagger, --length or --hold')
      op.text = o.effect
    } else {
      const effect: Record<string, unknown> = { effect: o.effect, by: o.by ?? 'word' }
      for (const key of ['stagger', 'length', 'hold'] as const) {
        if (o[key] !== undefined) effect[key] = number(`--${key}`, o[key])
      }
      op.text = effect
    }
    const r = (await ctx.run(design(file), op, o)) as Ids
    ctx.out(r, () => `Animated ${idsOf(r)}.`)
  })

  liveOptions(
    onArtboard(
      d.command('timeline <file>')
        .description("set the artboard's animation duration, frame rate and looping")
        .option('--duration <s>', 'duration in seconds, 0.1 to 600')
        .option('--fps <n>', 'frames per second, a whole number from 1 to 60')
        .option('--loop <on|off>', 'whether playback loops')
        .option('--none', 'turn off animation and keep the layers\' timing')
    )
  ).action(async (file: string, o) => {
    const op: AgentOp = { op: 'timeline', artboard: o.artboard, none: o.none, duration: o.duration, fps: o.fps }
    if (o.loop !== undefined) op.loop = oneOf('--loop', o.loop, ['on', 'off']) === 'on'
    const r = await ctx.run(design(file), op, o)
    ctx.out(r, () => o.none ? 'Turned off animation.' : 'Set the timeline.')
  })

  // ---------- the design's settings ----------
  liveOptions(
    d
      .command('settings <file>')
      .description('change a design setting. Text as outlines makes SVG exports draw text as shapes (on for logos). Inserts into documents always do, and a PDF embeds its fonts either way')
      .option('--text-as-outlines <on|off>', 'on or off')
  ).action(async (file: string, o) => {
    const v = o.textAsOutlines === undefined ? undefined : String(o.textAsOutlines).toLowerCase()
    if (v === undefined) throw new Error('Give --text-as-outlines on or off')
    if (v !== 'on' && v !== 'off') throw new Error('--text-as-outlines must be on or off')
    const r = await ctx.run(design(file), { op: 'settings', textAsOutlines: v === 'on' }, o)
    ctx.out(r, () => `Text as outlines is ${v}.`)
  })

  // ---------- artboards ----------
  const ab = d.command('artboard').description('add, resize, rename or delete artboards, or set their background')
  const SIZE = 'a preset (gdocs sizes --for design: instagram, story, a4, letter, hd ...) or <w>x<h> in px, or with a unit (6x9in, 210x297mm)'
  liveOptions(
    ab.command('add <file>').description('add an artboard at the end').option('--name <name>', 'its name').option('--size <size>', `${SIZE} (default: the first artboard's)`)
      .option('--orientation <orientation>', 'portrait or landscape')
  ).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'artboard', action: 'add', name: o.name, size: o.size, orientation: o.orientation }, o)) as Ids
    ctx.out(r, () => `Added artboard ${r.id}.`)
  })
  liveOptions(onArtboard(ab.command('background <file> <paint>').description('set an artboard\'s background: #rrggbb, style:<name>, a gradient as JSON, or none for transparent')))
    .action(async (file: string, paint: string, o) => {
      const r = (await ctx.run(design(file), { op: 'artboard', action: 'background', background: paint, artboard: o.artboard }, o)) as Ids
      ctx.out(r, () => `Set the background of artboard ${r.id}.`)
    })
  liveOptions(onArtboard(ab.command('resize <file>').description('change an artboard\'s size, or turn it with --orientation alone').option('--size <size>', SIZE)
    .option('--orientation <orientation>', 'portrait or landscape'))).action(async (file: string, o) => {
    if (o.size === undefined && o.orientation === undefined) throw new Error('Give --size, --orientation or both')
    const r = (await ctx.run(design(file), { op: 'artboard', action: 'resize', size: o.size, orientation: o.orientation, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Resized artboard ${r.id}.`)
  })
  liveOptions(onArtboard(ab.command('rename <file>').description('rename an artboard').requiredOption('--name <name>', 'its new name'))).action(async (file: string, o) => {
    const r = (await ctx.run(design(file), { op: 'artboard', action: 'rename', name: o.name, artboard: o.artboard }, o)) as Ids
    ctx.out(r, () => `Renamed artboard ${r.id}.`)
  })
  liveOptions(ab.command('delete <file>').description('delete an artboard and its layers').requiredOption('--artboard <ref>', 'the artboard, by id or name')).action(
    async (file: string, o) => {
      const r = (await ctx.run(design(file), { op: 'artboard', action: 'delete', artboard: o.artboard }, o)) as Ids
      ctx.out(r, () => `Deleted artboard ${r.id}.`)
    }
  )

  // ---------- styles ----------
  liveOptions(
    d
      .command('style <file>')
      .description('add, change or remove named styles. Layers paint with a color style as style:<name>')
      .option('--color <name=#hex>', 'a color style, e.g. Brand=#1a73e8')
      .option('--text <name>', 'a text style, with --font, --size and --weight')
      .option('--font <family>', 'with --text: font family')
      .option('--size <px>', 'with --text: font size')
      .option('--weight <n>', 'with --text: font weight, like 400 or 700')
      .option('--remove <name>', 'remove a style no layer uses')
      .option('--rename <old=new>', 'rename a style; the layers that use it follow')
  ).action(async (file: string, o) => {
    let rename: { from: string; to: string } | undefined
    if (o.rename !== undefined) {
      const eq = String(o.rename).indexOf('=')
      if (eq < 1) throw new Error('--rename takes the old and new names: --rename "Old=New"')
      rename = { from: String(o.rename).slice(0, eq).trim(), to: String(o.rename).slice(eq + 1).trim() }
    }
    if (o.text === undefined && (o.font !== undefined || o.size !== undefined || o.weight !== undefined)) throw new Error('--font, --size and --weight go with --text <name>')
    const font = o.weight !== undefined ? { family: o.font ?? DEFAULT_FONT.family, weight: o.weight } : o.font
    const text = o.text === undefined ? undefined : { name: o.text, run: { font, size: o.size } }
    const r = (await ctx.run(design(file), { op: 'style', color: o.color, text, remove: o.remove, rename }, o)) as { colors: string[]; text: string[] }
    ctx.out(r, () => `Color styles: ${r.colors.join(', ') || '(none)'}\nText styles: ${r.text.join(', ') || '(none)'}`)
  })

  d.command('kit <file>')
    .description("mark this design as its project's brand kit")
    .option('--off', 'unmark this design as the project kit')
    .option('--list', "list the project's brand kit items from any design")
    .action(async (file: string, o) => {
      const p = path.resolve(design(file))
      if (o.off && o.list) throw new Error('Use --off or --list, one at a time.')
      if (o.list) {
        const r = await ctx.run(p, { op: 'kit', action: 'list' }, o) as {
          found: boolean; colors: { name: string }[]; text: { name: string }[]; components: { name: string }[]
        }
        ctx.out(r, () => r.found ? [
          `Colors: ${r.colors.map(c => c.name).join(', ') || '(none)'}`,
          `Text styles: ${r.text.map(s => s.name).join(', ') || '(none)'}`,
          `Components: ${r.components.map(c => c.name).join(', ') || '(none)'}`
        ].join('\n') : 'Brand kit not found')
        return
      }
      const marked = await call('designKit', { path: p, on: !o.off, agent: { name: ctx.agent() } }) as {
        marked: boolean; project?: string; id?: string
      } | null
      let result = marked
      if (!result) {
        const saved = await setProjectKit(p, !o.off, async () => {
          await ctx.run(p, { op: 'style', ids: true }, o)
        })
        if (!o.off && !saved) throw new Error(`Cannot read the design id from ${path.basename(p)}.`)
        result = { marked: !!saved, ...saved }
      }
      ctx.out(result, () => result.marked ? `Marked ${path.basename(p)} as the brand kit for ${result.project}.`
        : `Cleared the brand kit mark for ${path.basename(p)}.`)
    })

  liveOptions(
    d.command('brush <file>')
      .description('list, import, rename or remove brushes in one design (to keep a brush for every design, see gdocs brushes). A path can also take a bristle-curve or loaded brush inline in design add --props (a definition needs an id and a name), e.g. {"brush":{"id":"my-bristle","name":"My bristle","kind":"bristle-curve","bristle":{"density":0.8},"load":{"ridges":0.4,"grooves":0.3},"pressure":true}}')
      .option('--list', 'list built-in, saved and library brushes')
      .option('--add <brushFile>', 'import an SVG or .gbrush file')
      .option('--pattern', 'import an SVG as a pattern brush')
      .option('--remove <id>', 'remove an unused brush')
      .option('--rename <id>', 'rename a saved brush')
      .option('--name <name>', 'new name for a brush')
  ).action(async (file: string, o) => {
    design(file)
    if ([o.list, o.add, o.remove, o.rename].filter(v => v !== undefined).length !== 1) {
      throw new Error('Give one of --list, --add, --remove or --rename.')
    }
    if (o.pattern && (typeof o.add !== 'string' || !/\.svg$/i.test(o.add))) throw new Error('--pattern goes with --add <file.svg>.')
    if ((o.name !== undefined) !== (o.rename !== undefined)) throw new Error('--rename needs --name <name>.')
    if (o.list) {
      const r = await ctx.run(file, { op: 'brush', action: 'list' }, o) as { brushes: Omit<ListedBrush, 'source' | 'pack'>[] }
      // the brush library follows the design's own: a stroke can name any of these ids, and the design gets a copy
      const taken = new Set(r.brushes.map(b => b.id))
      const brushes: ListedBrush[] = r.brushes.map(b => ({ ...b, source: b.builtIn ? 'builtin' : 'design' }))
      for (const { def, pack } of await listLibraryEntries()) {
        if (taken.has(def.id)) continue
        brushes.push({
          id: def.id, name: def.name, kind: def.kind, builtIn: false, source: 'library', ...(pack ? { pack } : {}),
          ...(def.kind === 'bristle-curve' ? { bristle: bristleSettings(def) } : {}),
          ...(brushLoad(def) ? { load: brushLoad(def) } : {})
        })
      }
      ctx.out({ ...r, brushes }, () => ['Brushes:', ...brushes.map(b => b.unknownKind
        ? `  ${b.id}  ${b.name}  needs a newer gauzzaDocs`
        : b.source === 'library'
          ? `  ${b.id}  ${b.name} (library${b.pack ? `, ${b.pack.name} ${b.pack.version}` : ''})${bristleText(b)}${loadText(b)}`
          : `  ${b.id}  ${b.name}  ${b.kind}${b.builtIn ? ' (built-in)' : ''}${bristleText(b)}${loadText(b)}`)].join('\n'))
    } else if (typeof o.add === 'string') {
      const { brushes, notes } = await parseBrushFile(o.add, readBrushFile(o.add), { pattern: o.pattern === true })
      if (!brushes.length) throw new Error(notes.join('\n') || 'The file has no brushes.')
      const batch: AgentOp[] = brushes.map(def => ({ op: 'brush', action: 'add', def }))
      const { results } = await ctx.run(file, { op: 'apply', ops: batch }, o) as { results: { id: string }[] }
      const ids = results.map(r => r.id)
      ctx.out({ ids, notes }, () => [`Added brushes: ${list(ids)}.`, ...notes].join('\n'))
    } else {
      const action = o.rename !== undefined ? 'rename' : 'remove'
      const r = await ctx.run(file, { op: 'brush', action, id: o.rename ?? o.remove, name: o.name }, o) as { id: string }
      ctx.out(r, () => `${action === 'rename' ? 'Renamed' : 'Removed'} brush ${r.id}.`)
    }
  })

  // ---------- components ----------
  // One command (like diagram), so the options mean the same before and after the action word.
  liveOptions(
    onArtboard(
      d
        .command('component <file> [designFile]')
        .usage(
          '[options] <file>\n       gdocs design component detach <file> --layer <ref>\n       gdocs design component rename <file> --component <ref> --name <name>\n' +
            '       gdocs design component delete <file> --component <ref>'
        )
        .description(
          'make a component from layers (--layers, --name) and put an instance in their place. "component detach" turns an ' +
            'instance into a plain group, "component rename" and "component delete" (not while instances use it) change the library'
        )
        .option('--layers <refs>', 'layers separated by commas: ids, names or paths')
        .option('--layer <ref>', 'with detach: the instance')
        .option('--component <ref>', 'with rename or delete: the component, by id or name')
        .option('--name <name>', 'the component\'s name (with rename: the new name)')
    )
  ).action(async (first: string, second: string | undefined, o) => {
    const named = ['create', 'detach', 'rename', 'delete'].includes(first) && second !== undefined
    const action = named ? first : 'create'
    const file = design(named ? (second as string) : first)
    const need = (key: string, flag: string): void => {
      if (o[key] === undefined) throw new Error(`${action === 'create' ? 'Making a component' : `component ${action}`} needs ${flag}`)
    }
    if (action === 'create') need('layers', '--layers <refs>')
    if (action === 'detach') need('layer', '--layer <ref>')
    if (action === 'rename') {
      need('component', '--component <ref>')
      need('name', '--name <name>')
    }
    if (action === 'delete') need('component', '--component <ref>')
    const r = (await ctx.run(
      file,
      { op: 'component', action, layers: o.layers, layer: o.layer, component: o.component, name: o.name, artboard: o.artboard },
      o
    )) as { component?: string; id?: string }
    ctx.out(r, () =>
      action === 'create' ? `Made component ${r.component} and put instance ${r.id} in place.`
      : action === 'detach' ? `Detached it as group ${r.id}.`
      : action === 'rename' ? `Renamed component ${r.component}.`
      : `Deleted component ${r.component}.`
    )
  })

  // ---------- batches ----------
  liveOptions(
    onArtboard(
      d
        .command('apply <file> [ops]')
        .description('run a JSON array of ops as one step, all or nothing ("-" = stdin, "@file"; default: stdin). See gdocs ops')
    )
  ).action(async (file: string, ops: string | undefined, o) => {
    design(file)
    const batch = jsonInput(ctx, ops, 'The ops')
    if (!Array.isArray(batch)) throw new Error('The ops must be a JSON array, like [{"op":"add","type":"rect"}]')
    const r = (await ctx.run(file, { op: 'apply', ops: batch, artboard: o.artboard }, o)) as { results: Ids[] }
    ctx.out(r, () => {
      const rows = r.results.map((res, i) => {
        const name = String((batch[i] as AgentOp)?.op ?? '')
        const ids = res && typeof res === 'object' ? idsOf(res) : ''
        return `  ${String(i + 1).padStart(3)}  ${name.padEnd(10)} ${ids || 'done'}`
      })
      return [`Applied ${r.results.length} op${r.results.length === 1 ? '' : 's'} as one step.`, ...rows].join('\n')
    })
  })

  // ---------- SVG ----------
  liveOptions(
    onArtboard(
      d
        .command('svg <file> [svg]')
        .description('import SVG as layers, cleaned first ("-" = stdin, "@logo.svg"; default: stdin), or print a layer as SVG with --get')
        .option('--name <name>', 'name of the group it comes in as (or of the layer, with --as-one)')
        .option('--as-one', 'place all of it as one SVG layer instead of turning it into layers (for SVG too big to convert)')
        .option('--x <px>', 'left edge')
        .option('--y <px>', 'top edge')
        .option('--parent <group>', 'a group to put it in')
        .option('--get [layer]', 'print this layer as SVG (with no layer, the whole artboard)')
    )
  ).action(async (file: string, svg: string | undefined, o) => {
    if (o.get !== undefined) {
      const r = (await ctx.run(design(file), { op: 'svg', get: o.get, artboard: o.artboard }, o)) as { svg: string }
      return ctx.out(r, () => r.svg)
    }
    design(file)
    const op: AgentOp = { op: 'svg', svg: given(ctx, svg, 'the SVG'), name: o.name, asOne: o.asOne, x: o.x, y: o.y, parent: o.parent, artboard: o.artboard }
    const r = (await ctx.run(file, op, o)) as { id: string; removed: string[]; kept: string[] }
    ctx.out(r, () => {
      const rows = [`Imported ${o.name ?? 'the SVG'} as ${o.asOne ? 'one SVG layer' : 'group'} ${r.id}.`]
      if (r.removed.length) rows.push(`Cleaning removed ${list(r.removed)}.`)
      if (r.kept.length) rows.push('Notes:', ...r.kept.slice(0, 10).map(k => `  ${k}`), ...(r.kept.length > 10 ? [`  and ${r.kept.length - 10} more`] : []))
      return rows.join('\n')
    })
  })

  // ---------- diagrams ----------
  // One command, so --name means the same before and after "tidy" (a subcommand would lose it to its parent).
  liveOptions(
    onArtboard(
      d
        .command('diagram <file> [spec]')
        .usage('[options] <file> [spec]\n       gdocs design diagram tidy <file> --name <name> [--unpin]')
        .description(
          'draw a diagram, laid out for you, from lines or JSON ("-" = stdin, "@file"; default: stdin). Lines: ' +
            '"node <id>: <label> [in <box>] [icon <name>]", "box <id>: <label>", "<from> -> <to> [: <label>]" and "direction down". ' +
            'The same name again redraws it. "diagram tidy <file>" lays it out again around nodes moved by hand'
        )
        .option('--name <name>', 'the diagram\'s name (or a "diagram <name>" line)')
        .option('--unpin', 'with tidy: lay out the nodes moved by hand too')
    )
  ).action(async (file: string, spec: string | undefined, o) => {
    if (file === 'tidy') {
      if (!spec) throw new Error('Name the design: gdocs design diagram tidy <file> --name <name>')
      const r = (await ctx.run(design(spec), { op: 'tidy', diagram: o.name, unpin: o.unpin ? true : undefined, artboard: o.artboard }, o)) as DiagramResult
      return ctx.out(r, () => diagramText(r))
    }
    if (o.unpin) throw new Error('--unpin goes with diagram tidy')
    design(file)
    const raw = given(ctx, spec, 'the diagram')
    const op: AgentOp = { op: 'diagram', name: o.name, artboard: o.artboard }
    if (raw.trimStart().startsWith('{')) op.spec = raw
    else op.text = raw
    const r = (await ctx.run(file, op, o)) as DiagramResult
    ctx.out(r, () => diagramText(r))
  })

  // The icons a diagram node can show: the same list as the icons op, which needs no design to read it.
  d.command('icons')
    .description('list the icons a diagram node can show ("node <id>: <label> icon <name>"), one per line')
    .action(() => {
      const icons = Object.keys(ICONS)
      ctx.out({ icons }, () => icons.join('\n'))
    })

  onArtboard(d.command('sample <file>')
    .description('read a composited artboard pixel (#RRGGBBAA), or row-major RGBA bytes for a region (base64); needs the running app')
    .requiredOption('--x <px>', 'left pixel, measured from the artboard origin')
    .requiredOption('--y <px>', 'top pixel, measured from the artboard origin')
    .option('--width <px>', 'region width in pixels', '1')
    .option('--height <px>', 'region height in pixels', '1')
    .option('--references', 'include the beneath-artwork reference image'))
    .action(async (file: string, o) => {
      const r = await call('designSample', {
        path: path.resolve(design(file)), artboard: o.artboard, x: o.x, y: o.y,
        width: o.width, height: o.height, references: !!o.references, agent: { name: ctx.agent() }
      }) as { hex?: string; data?: string } | null
      if (!r) throw new Error(RENDER_NEEDS_APP)
      ctx.out(r, () => r.hex ?? r.data!)
    })

  // Compact: the app's hidden window finds the layers nothing shows of and checks nothing visible changes, then they
  // go as one undo step (in the open editor, else on disk). It can take minutes on a large painting, past fetch's wait.
  onArtboard(d.command('compact <file>')
    .description('delete layers nobody can see, still or at any moment of an animation, as one undo step, after checking no pixel changes by more than 2 of 255 levels; needs the running app')
    .option('--layer <group>', 'only layers inside this group (its id, name or Group/Child path); layers above it still count as cover')
    .option('--dry-run', 'report what it would remove and save, changing nothing'))
    .action(async (file: string, o) => {
      const p = path.resolve(design(file))
      if (!fs.existsSync(p)) throw new Error(`No such file: ${p}`)
      const r = await callLong('designCompact', {
        path: p, artboard: o.artboard, layer: o.layer, dryRun: !!o.dryRun, agent: { name: ctx.agent() }
      }) as CompactReport | null
      if (!r) throw new Error(RENDER_NEEDS_APP)
      ctx.out(r, () => compactLine(r))
    })

  // ---------- export ----------
  liveOptions(
    onArtboard(
      d
        .command('export <file>')
        .description(
          'save each artboard (or the one --artboard names) as SVG, which works without the app, or PNG, which needs it, ' +
            'or all of them as one PDF with a page each, which needs it too. Fonts are not embedded in SVG; a PDF embeds ' +
            'them when their license allows. SVG text is outlines when the design says so (logos do; see design settings), ' +
            'live text otherwise. GIF and MP4 save each animated artboard and need the app'
        )
        .option('--format <format>', 'svg, png, pdf, gif or mp4', 'svg')
        .option('--fps <n>', 'gif: 1 to 50 frames per second (default 25); mp4 uses the timeline rate')
        .option('--matte <#hex>', 'gif: blend partially transparent pixels over this color (default #ffffff)')
        .option('--scale <n>', 'png: 1 or 2, times the size')
        .option('--width <px>', 'width, keeping the shape (svg: the size it opens at; png: the pixels before --scale)')
        .option('--outlines', 'svg and pdf: draw text as outlines, so it looks the same without its fonts')
        .option('--live-text', 'svg: keep text as text, even in a logo')
        .option(
          '--out <path>',
          'a file, a folder (one ending in / is made) or "-" to print the SVG (default: beside the design as <name>.<ext>, ' +
            'or <name> <artboard>.<ext> for each of several artboards or with --artboard; a PDF is <name>.pdf)'
        )
    )
  ).action(async (file: string, o) => {
    const format = String(o.format).toLowerCase()
    if (format !== 'svg' && format !== 'png' && format !== 'pdf' && format !== 'gif' && format !== 'mp4')
      throw new Error('--format must be svg, png, pdf, gif or mp4')
    if (o.outlines && o.liveText) throw new Error('Use --outlines or --live-text, not both.')
    const p = path.resolve(design(file))
    if (!fs.existsSync(p)) throw new Error(`No such file: ${p}`)
    // an --out ending in a path separator is a folder (made if it isn't there): resolving would drop the separator
    const out = o.out === undefined || o.out === '-' ? o.out : path.resolve(o.out) + (/[\\/]$/.test(o.out) ? path.sep : '')
    const outlines = o.outlines ? true : o.liveText ? false : undefined
    const opts: ExportOptions = {
      format, artboard: o.artboard, width: o.width, out, fps: o.fps, matte: o.matte, outlines
    }
    let r: ExportResult
    if (format === 'svg') r = await exportDesign(p, opts, { run: op => ctx.run(p, op, o) })
    else {
      // only the app's window can draw a design to pixels or print it: it draws and writes the PNG or PDF files
      if (o.scale !== undefined && !['1', '2'].includes(String(o.scale))) throw new Error('--scale must be 1 or 2')
      if (o.offline) await refuseOpenDesign(p)
      const params = { path: p, ...opts, scale: o.scale, live: !!o.live, focus: o.focus !== false, agent: { name: ctx.agent() } }
      const got = (await (format === 'gif' || format === 'mp4'
        ? callVideoExport(params) : call('designExport', params))) as ExportResult | null
      if (!got) throw new Error(RENDER_NEEDS_APP)
      r = got
    }
    // stdout is the files alone (or the SVG); what the format can't hold and what the drawing left out go to stderr
    if (!ctx.json()) {
      for (const s of r.downgrades) process.stderr.write(`${s}\n`)
      if (r.leftOut.length) {
        const where = new Set(r.leftOut.map(l => l.artboard)).size > 1
        const what = r.leftOut.map(l => `${l.name || l.layer}${where ? ` on ${l.artboard}` : ''} (${l.reason})`)
        process.stderr.write(`Left out ${upTo(what, 10)}.\n`)
      }
    }
    if (r.content !== undefined) return ctx.out(r, () => r.content!)
    ctx.out(r, () => r.files.join('\n'))
  })
}
