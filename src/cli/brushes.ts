import fs from 'node:fs'
import path from 'node:path'
import type { Command } from 'commander'
import { brushPackLibrary, installBrushPack, removeBrushPack } from '../core/brushPacks'
import { importBrushFile, importBrushText, listLibraryEntries, removeLibraryBrush, type BrushAdd } from '../core/design/brushLibrary'
import { BRUSH_FILE_TOO_LARGE, MAX_BRUSH_FILE } from '../shared/design/brushes'
import type { Ctx } from './common'

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** What `brushes add -` reads: one brush, or a whole .gbrush file's JSON, as the text of a .gbrush file. */
function brushFileText(text: string): string {
  if (Buffer.byteLength(text) > MAX_BRUSH_FILE) throw new Error(BRUSH_FILE_TOO_LARGE)
  let value: unknown
  try { value = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw new Error('The brush on standard input is not valid JSON.') }
  if (object(value) && 'kind' in value) return JSON.stringify({ format: 1, brushes: [value] })
  if (object(value) && value.format === 1 && Array.isArray(value.brushes)) return JSON.stringify(value)
  throw new Error('Standard input needs one brush (an object with a kind) or a file: {"format":1,"brushes":[...]}.')
}

function addedText(r: BrushAdd): string {
  const taken = r.renamed.map(x => `${x.from} was taken, so the new brush is ${x.to}.`)
  return [r.brushes.length ? `added: ${r.brushes.map(b => b.id).join(', ')}` : 'No brushes were added.', ...taken, ...r.notes].join('\n')
}

/** `gdocs brushes`: the brush library, brush packs from the marketplace, and the person's own brushes. */
export function registerBrushCommands(program: Command, ctx: Ctx, fallbackDir: string | undefined): void {
  const { out } = ctx
  const group = program.command('brushes').description(
    'the brush library: your own brushes and brush packs from the marketplace\n' +
    'A brush id works in a design right away (design set --brush <id>). Designs keep their own copy of every brush they use.\n' +
    "delete takes one brush id (a brush of yours); remove takes a pack id (all of that pack's brushes).")

  group.command('list').description('brushes in your library and where each came from (yours, or the pack)').action(async () => {
    const brushes = (await listLibraryEntries()).map(({ def, pack }) => ({ id: def.id, name: def.name, kind: def.kind, source: pack ? pack.name : 'yours', ...(pack ? { pack } : {}) }))
    out({ brushes }, () => brushes.map(b => `${b.id.padEnd(24)} ${b.name.padEnd(24)} ${b.kind.padEnd(11)} ${b.source}`).join('\n') || '(no brushes yet) - add one with gdocs brushes add, or see gdocs brushes packs')
  })

  group.command('add <source>')
    .description('add your own brushes from a .svg or .gbrush file, or "-" for JSON on standard input (one brush, or {"format":1,"brushes":[...]})')
    .option('--pattern', '(.svg files only) an SVG file becomes a pattern brush (repeats along the stroke) instead of a stretched one')
    .option('--name <name>', 'name for the brush (only when adding one brush)')
    .option('--id <id>', 'id for the brush (only when adding one brush)')
    .action(async (source: string, o: { pattern?: boolean; name?: string; id?: string }) => {
      if (source === '-' && o.pattern) throw new Error('--pattern is for .svg files.')
      // Strict: a brush with a mistake, or a file over the limits, refuses the whole input and saves nothing.
      const opts = { pattern: o.pattern, id: o.id, name: o.name, strict: true }
      const r = source === '-'
        ? await importBrushText('standard-input.gbrush', brushFileText(ctx.input('-')), opts)
        : await importBrushFile(path.resolve(source), opts)
      out({ added: r.brushes.map(b => b.id), renamed: r.renamed, notes: r.notes }, () => addedText(r))
    })

  group.command('delete <id>').description("delete one of your own brushes by id (a pack's brush goes with its pack: gdocs brushes remove <pack>)").action(async (id: string) => {
    if (!(await listLibraryEntries()).some(e => e.def.id === id)) throw new Error(`No brush "${id}" in your library. See gdocs brushes list.`)
    await removeLibraryBrush(id)
    out({ deleted: id }, () => `deleted ${id}. Designs keep their copies.`)
  })

  group.command('export <ids...>').description('write library brushes to a .gbrush file you can share')
    .requiredOption('--out <file>', 'the .gbrush file to write')
    .action(async (ids: string[], o: { out: string }) => {
      const file = path.resolve(o.out)
      if (path.extname(file).toLowerCase() !== '.gbrush') throw new Error('The file name must end in .gbrush.')
      const have = new Map((await listLibraryEntries()).map(e => [e.def.id, e.def]))
      const brushes = ids.map(id => {
        const def = have.get(id)
        if (!def) throw new Error(`No brush "${id}" in your library. See gdocs brushes list.`)
        return def
      })
      try { fs.writeFileSync(file, JSON.stringify({ format: 1, brushes }), { flag: 'wx' }) } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`${file} already exists.`)
        throw e
      }
      out({ path: file, brushes: brushes.map(b => b.id) }, () => `wrote ${brushes.length} brush${brushes.length === 1 ? '' : 'es'} to ${file}`)
    })

  group.command('packs [query]').alias('marketplace').description('brush packs in the marketplace (✓ installed, ↑ update available)').action(async (query: string | undefined) => {
    const lib = await brushPackLibrary(fallbackDir)
    const needle = query?.toLowerCase()
    const packs = lib.packs.filter(p => !needle || `${p.id} ${p.name} ${p.description} ${(p.tags || []).join(' ')}`.toLowerCase().includes(needle))
    out({ packs, offline: lib.offline }, () => [
      ...(lib.offline ? ['(the online marketplace could not be reached; showing the copy bundled with the app)'] : []),
      ...packs.map(p => `${p.update ? '↑' : p.installed ? '✓' : ' '} ${p.id.padEnd(24)} ${p.version.padEnd(7)} ${p.description || ''}` +
        (p.installed ? ` (installed ${p.installed})` : '') + (p.compatible ? '' : ' (needs a newer gauzzaDocs)'))
    ].join('\n') || 'No brush packs.')
  })

  group.command('get <packs...>').description('install brush packs from the marketplace by id, or update them (checksums verified)').action(async (ids: string[]) => {
    const done: (Awaited<ReturnType<typeof installBrushPack>> & { pack: string })[] = []
    for (const id of ids) done.push({ pack: id, ...(await installBrushPack(id, fallbackDir)) })
    out(done, () => done.map(d => [
      `${d.pack} ${d.updated.length ? 'updated' : 'installed'}.`,
      ...(['added', 'updated', 'removed'] as const).filter(k => d[k].length).map(k => `  ${k}: ${d[k].join(', ')}`),
      ...(d.renamed.length ? [`  renamed: ${d.renamed.map(r => `${r.from} -> ${r.to}`).join(', ')} (the id was taken)`] : [])
    ].join('\n')).join('\n'))
  })

  group.command('remove <pack>').description('remove a brush pack: all its brushes leave the library').action(async (pack: string) => {
    const removed = await removeBrushPack(pack)
    if (!removed.length) throw new Error(`No brushes from the ${pack} pack are installed.`)
    out({ pack, removed }, () => `removed ${pack}: ${removed.join(', ')}. Designs keep their copies.`)
  })
}
