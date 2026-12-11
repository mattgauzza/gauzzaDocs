import path from 'node:path'
import type { Command } from 'commander'
import { kindOf } from '../shared/kinds'
import { type ChartLink, type LinkedDrawing, altOf, chartImgHtml, linkSheetPath } from '../shared/sheet/docChart'
import { type Ctx, liveOptions, readStdin } from './common'

/** Content from --md / --html / --text (each may be "-" for stdin or "@file"), else standard input as markdown. */
function content(ctx: Ctx, o: { md?: string; html?: string; text?: string }) {
  if (o.html !== undefined) return { content: ctx.input(o.html), format: 'html' }
  if (o.text !== undefined) return { content: ctx.input(o.text), format: 'text' }
  if (o.md !== undefined) return { content: ctx.input(o.md), format: 'md' }
  if (process.stdin.isTTY) throw new Error('Give the content with --md, --html or --text, or pipe markdown on standard input')
  return { content: readStdin(), format: 'md' }
}

/** gdocs doc ...: commands that only make sense for documents (.html .md .docx). */
export function registerDocCommands(program: Command, ctx: Ctx) {
  const doc = program.command('doc').description('document commands (.html .md .docx): outline, insert, find')

  liveOptions(
    doc.command('outline <file>').description('list the headings of a document')
  ).action(async (file: string, o) => {
    const r = (await ctx.run(file, { op: 'outline' }, o)) as { headings: { level: number; text: string }[] }
    ctx.out(r, () => (r.headings.length ? r.headings.map(h => `${'  '.repeat(h.level - 1)}${h.text}`).join('\n') : '(no headings)'))
  })

  liveOptions(
    doc
      .command('insert <file>')
      .description('insert content after or before the first block (paragraph, heading, ...) containing some text')
      .option('--after <text>', 'insert after the block containing this text')
      .option('--before <text>', 'insert before the block containing this text')
      .option('--md <markdown>', 'content as markdown ("-" = stdin, "@file" = file)')
      .option('--html <html>', 'content as HTML')
      .option('--text <text>', 'content as plain text')
      .option('--page-break', 'a page break (start what follows on a new page)')
  ).action(async (file: string, o) => {
    if (!o.after && !o.before) throw new Error('Use --after <text> or --before <text>')
    if (o.pageBreak) o.html = '<div class="page-break" style="page-break-after: always"></div>'
    const r = await ctx.run(file, { op: 'insert', after: o.after, before: o.before, ...content(ctx, o) }, o)
    ctx.out(r, () => 'Inserted.')
  })

  liveOptions(
    doc
      .command('chart <file> <sheet>')
      .description('insert a chart from a spreadsheet that stays linked to it: the open document redraws it when the sheet changes; exports keep it as a picture')
      .option('--chart <id>', 'one of the sheet\'s charts (see gdocs sheet chart list): the document follows it as the sheet changes it')
      .option('--range <range>', 'or chart a range of the sheet, e.g. A1:C13 (first column labels, first row names)')
      .option('--type <type>', 'with --range: column, bar, line, pie or scatter', 'column')
      .option('--series <columns>', 'with --range: only these columns, by letter or header, e.g. "D" or "Total, Costs"')
      .option('--title <title>', 'the chart\'s title (default: the sheet chart\'s own)')
      .option('-s, --sheet <tab>', 'the sheet tab, by name (default: the first)')
      .option('--after <text>', 'insert after the block containing this text (default: at the end)')
      .option('--before <text>', 'insert before the block containing this text')
  ).action(async (file: string, sheet: string, o) => {
    if (!o.chart && !o.range) throw new Error('Use --chart <id> (see gdocs sheet chart list) or --range <A1:C10>')
    const sheetPath = path.resolve(sheet)
    if (kindOf(sheetPath) !== 'sheet') throw new Error(`${path.basename(sheetPath)} isn't a spreadsheet (.xlsx, .csv or .tsv).`)
    // Drawn by the sheet's own op: from its open editor when it's open (unsaved changes and all), else from disk.
    const drawn = (await ctx.run(sheetPath, {
      op: 'drawChart', sheet: o.sheet, id: o.chart, range: o.chart ? undefined : o.range, type: o.type, title: o.title, series: o.series
    }, {})) as LinkedDrawing & { sheet: string }
    const link: ChartLink = { sheet: linkSheetPath(path.resolve(file), sheetPath), tab: o.sheet ? drawn.sheet : undefined }
    if (o.chart) Object.assign(link, { chart: o.chart, title: o.title })
    else Object.assign(link, { range: drawn.chart.range, type: drawn.chart.type, title: drawn.chart.title, series: drawn.chart.series })
    // the sheet's op doesn't know the file's name: the picture's words say where it comes from
    drawn.alt = altOf(drawn.chart, link)
    const html = chartImgHtml(link, drawn)
    const op = o.after || o.before ? { op: 'insert', after: o.after, before: o.before, content: html, format: 'html' } : { op: 'append', content: html, format: 'html' }
    const r = await ctx.run(file, op, o)
    ctx.out({ ...(r as object), link }, () => `Inserted ${drawn.alt.replace(/^Chart: /, 'the chart ')}, linked to ${path.basename(sheetPath)}.`)
  })

  liveOptions(
    doc
      .command('charts <file>')
      .description('list the charts in a document that are linked to spreadsheets')
      .option('--refresh', 'draw them again from their sheets on disk now (an open document does this by itself)')
  ).action(async (file: string, o) => {
    if (o.refresh) {
      const r = (await ctx.run(file, { op: 'refreshCharts' }, o)) as { charts: number; changed: number; missing: number; live?: boolean }
      return ctx.out(r, () => r.live ? `${r.charts} linked chart${r.charts === 1 ? '' : 's'}; the open document redraws them as their sheets change.`
        : `${r.changed} of ${r.charts} chart${r.charts === 1 ? '' : 's'} redrawn${r.missing ? `; ${r.missing} couldn't be (sheet or chart missing), so they show their last picture` : ''}.`)
    }
    const r = (await ctx.run(file, { op: 'charts' }, o)) as { charts: (ChartLink & { n: number; alt: string })[] }
    ctx.out(r, () => r.charts.length
      ? r.charts.map(c => `${String(c.n).padStart(3)}  ${c.sheet}${c.tab ? ` [${c.tab}]` : ''}  ${c.chart ? `chart ${c.chart}` : `${c.type || 'column'} ${c.range}`}  ${c.alt}`).join('\n')
      : '(no linked charts)')
  })

  liveOptions(
    doc
      .command('find <file> <query>')
      .description('list the blocks that contain some text')
      .option('-i, --ignore-case', 'ignore case')
  ).action(async (file: string, query: string, o) => {
    const r = (await ctx.run(file, { op: 'find', query, ignoreCase: !!o.ignoreCase }, o)) as { matches: { block: number; text: string }[] }
    ctx.out(r, () => (r.matches.length ? r.matches.map(m => `${String(m.block).padStart(4)}  ${m.text.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n') : 'No matches.'))
  })
}
