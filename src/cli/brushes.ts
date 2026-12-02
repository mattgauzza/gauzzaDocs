import fs from 'node:fs'
import path from 'node:path'
import type { Command } from 'commander'
import { brushPackLibrary, installBrushPack, installPackFolder, removeBrushPack, writeBrushPack } from '../core/brushPacks'
import { importBrushFile, importBrushText, listLibraryEntries, removeLibraryBrush, type BrushAdd } from '../core/design/brushLibrary'
import { BRUSH_FILE_TOO_LARGE, MAX_BRUSH_FILE, parseBrushFile } from '../shared/design/brushes'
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

  group.command('pack <folder>')
    .description('make a brush pack in a folder (pack.json, <id>.gbrush, preview.svg), ready to install or to submit (see plugins/brush-packs/README.md)')
    .requiredOption('--id <id>', 'the pack id: letters, digits, - and _; it must be the name of the folder')
    .requiredOption('--name <name>', 'the pack name people see')
    .requiredOption('--version <x.y.z>', 'the pack version, like 1.0.0')
    .requiredOption('--description <text>', 'one line about the pack')
    .requiredOption('--author <name>', 'who made the pack')
    .option('--brushes <ids>', 'library brush ids to put in the pack, separated by commas')
    .option('--from <file>', 'a .gbrush file to make the pack from')
    .option('--tags <words>', 'words people can search for, separated by commas')
    .option('--min-app <x.y.z>', 'the oldest gauzzaDocs that can use the pack')
    .action(async (folder: string, o: { id: string; name: string; version: string; description: string; author: string; brushes?: string; from?: string; tags?: string; minApp?: string }) => {
      if (!o.brushes === !o.from) throw new Error('Give the brushes with either --brushes <ids> or --from <file.gbrush>.')
      let brushes
      if (o.from) {
        const file = path.resolve(o.from)
        if (path.extname(file).toLowerCase() !== '.gbrush') throw new Error('--from needs a .gbrush file.')
        if (fs.statSync(file).size > MAX_BRUSH_FILE) throw new Error(BRUSH_FILE_TOO_LARGE)
        // Strict, like brushes add: a brush with a mistake refuses the whole file and nothing is written.
        const parsed = await parseBrushFile(file, fs.readFileSync(file, 'utf8'), {})
        if (parsed.notes.length) throw new Error(parsed.notes.join('\n'))
        brushes = parsed.brushes
      } else {
        const have = new Map((await listLibraryEntries()).map(e => [e.def.id, e.def]))
        brushes = [...new Set(o.brushes!.split(',').map(id => id.trim()).filter(Boolean))].map(id => {
          const def = have.get(id)
          if (!def) throw new Error(`No brush "${id}" in your library. See gdocs brushes list.`)
          return def
        })
      }
      const tags = (o.tags ?? '').split(',').map(t => t.trim()).filter(Boolean)
      const r = await writeBrushPack(folder, { id: o.id, name: o.name, version: o.version, description: o.description, author: o.author, tags, ...(o.minApp ? { minApp: o.minApp } : {}) }, brushes)
      if (r.errors.length) throw new Error(`The pack was written to ${r.folder}, but it has problems:\n- ${r.errors.join('\n- ')}`)
      out({ id: o.id, path: r.folder, files: r.files, brushes: brushes.map(b => b.id) }, () =>
        `wrote the ${o.id} pack (${brushes.length} brush${brushes.length === 1 ? '' : 'es'}) to ${r.folder}\n` +
        `install it with: gdocs brushes get ${folder}\nsubmit it: see plugins/brush-packs/README.md`)
    })

  // A folder is anything with a path separator, starting with a dot, or an existing folder; the rest are marketplace ids.
  const isFolder = (arg: string) => /[\\/]/.test(arg) || arg.startsWith('.') || (fs.existsSync(arg) && fs.statSync(arg).isDirectory())
  group.command('get <packs...>').description('install brush packs from the marketplace by id, or update them (checksums verified); a folder installs the pack in it (checked first, no download)').action(async (ids: string[]) => {
    const done: (Awaited<ReturnType<typeof installBrushPack>> & { pack: string })[] = []
    for (const id of ids) {
      done.push(isFolder(id) ? await installPackFolder(path.resolve(id)) : { pack: id, ...(await installBrushPack(id, fallbackDir)) })
    }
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
