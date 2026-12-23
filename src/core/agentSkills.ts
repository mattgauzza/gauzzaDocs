import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Teaches AI coding agents to use gauzzaDocs: one skill (SKILL.md) installed where each agent looks for global skills.
 * Paths match the ones Empirical's installer uses for the same agents:
 *   Claude Code     ~/.claude/skills/gauzzadocs/SKILL.md
 *   Codex (+ other agents that read ~/.agents)  ~/.agents/skills/gauzzadocs/SKILL.md
 *   GitHub Copilot  ~/.copilot/skills/gauzzadocs/SKILL.md
 *   Gemini CLI      ~/.gemini/extensions/gauzzadocs/ (gemini-extension.json + GEMINI.md)
 * Files we write carry a marker line, so updates rewrite them and removal never touches anything else.
 */
export const SKILL_NAME = 'gauzzadocs'
const MARKER = 'installed-by: gauzzaDocs'

export interface AgentTarget {
  id: 'claude' | 'codex' | 'copilot' | 'gemini'
  label: string
  configDir: string
  detected: boolean // the agent's folder exists or its command is on PATH
  installed: boolean
  files: string[]
}

const home = () => os.homedir()

function onPath(cmd: string) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore', timeout: 3000 })
    return true
  } catch {
    return false
  }
}

const TARGETS: { id: AgentTarget['id']; label: string; dir: () => string; cmd: string; files: () => string[] }[] = [
  { id: 'claude', label: 'Claude Code', dir: () => path.join(home(), '.claude'), cmd: 'claude', files: () => [path.join(home(), '.claude', 'skills', SKILL_NAME, 'SKILL.md')] },
  { id: 'codex', label: 'Codex', dir: () => path.join(home(), '.codex'), cmd: 'codex', files: () => [path.join(home(), '.agents', 'skills', SKILL_NAME, 'SKILL.md')] },
  { id: 'copilot', label: 'GitHub Copilot CLI', dir: () => path.join(home(), '.copilot'), cmd: 'copilot', files: () => [path.join(home(), '.copilot', 'skills', SKILL_NAME, 'SKILL.md')] },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    dir: () => path.join(home(), '.gemini'),
    cmd: 'gemini',
    files: () => [path.join(home(), '.gemini', 'extensions', SKILL_NAME, 'gemini-extension.json'), path.join(home(), '.gemini', 'extensions', SKILL_NAME, 'GEMINI.md')]
  }
]

const isOurs = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8').includes(MARKER) || file.endsWith('gemini-extension.json')
  } catch {
    return false
  }
}

export function detectAgents(opts: { checkPath?: boolean } = {}): AgentTarget[] {
  return TARGETS.map(t => {
    const files = t.files()
    return {
      id: t.id,
      label: t.label,
      configDir: t.dir(),
      detected: fs.existsSync(t.dir()) || (opts.checkPath !== false && onPath(t.cmd)),
      installed: files.every(f => fs.existsSync(f)) && isOurs(files[files.length - 1]),
      files
    }
  })
}

/** The skill itself. Agents read the front matter to decide when to load it. */
export function skillText(version: string) {
  return `---
name: ${SKILL_NAME}
description: Use when reading, writing or editing the person's documents, spreadsheets, presentations, designs (.gdesign), diagrams, PDFs, Markdown or text files with gauzzaDocs (the gdocs command), when they say a file is open in gauzzaDocs, ask you to work on a doc with them, mention comments in a doc, or want a file turned into another format (html to Markdown, Markdown to Word, Excel to CSV …). Edits land live in the open editor while they watch, and their comments and edits stream back to you.
---
<!-- ${MARKER} ${version}. Reinstalled by the app on update; edit a copy under a different name to customise. -->

# gauzzaDocs

gauzzaDocs is the person's local editor for documents (.docx .md .html), spreadsheets (.xlsx .csv .tsv), presentations
(.pptx), designs and diagrams (.gdesign), PDFs and any text or code file. The \`gdocs\` command (also \`gauzzadocs\`, if \`gdocs\` is taken on this machine) reads and edits
them. When the app is running and the file is open, your edits go into the open editor: the person watches them
happen and can undo them. Otherwise the file on disk is edited.

## Before you edit

1. \`gdocs instructions <file>\` prints standing instructions from the person (for every file and for this file).
   Follow them. They may tell you to look up their writing voice before you write in their name.
2. \`gdocs status\` shows whether the app is running and which files are open. Each file has a short ID (doc:k3x9q2) you can use instead of its path in any command.
   If the person asks you to open or show a file, run \`gdocs open <file>\`: it starts the app when it isn't running,
   as \`print\`, \`listen\` and \`--live\` do (\`gdocs start\` starts it alone). Never ask the person to start it.
   \`gdocs print <file>\` shows the print dialog for the file in the app; the person picks the printer.
3. Read with \`gdocs read <file>\`: documents and presentations come back as Markdown, spreadsheets as CSV, PDFs as text
   and designs as one line per layer.
   \`--json\` on any command gives machine-readable output; errors exit non-zero with {"error": "..."}.

## Editing

Prefer small, targeted edits over rewriting a whole file, so the person's formatting survives:

\`\`\`
gdocs replace report.md "old text" "new text" [--all]
gdocs doc insert report.md --after "Heading or text" --md "New paragraph"
gdocs doc orientation report.docx landscape            # Format > Page orientation; add --page 3 --live for one page
gdocs doc page-setup report.docx --size a4 --margins 0.75   # File > Page setup; with no options it shows the setup
gdocs doc page-setup book.docx --size 6x9in                  # any size: <w>x<h> with a unit (in, mm, cm, pt)
gdocs new doc "Flyer" --size a4 --orientation landscape --margins 0.5   # a new doc on any paper
gdocs sizes [--for doc|design]           # the size presets docs and designs share
gdocs append report.md - --live          # content from stdin; --live opens it so they can watch
gdocs sheet set budget.xlsx B7 "=SUM(B2:B6)"
gdocs sheet set-range budget.xlsx A1 --values '[["Item","Cost"],["Desk",300]]'
gdocs pdf highlight contract.pdf --page 2 --x 72 --y 140 --w 300 --h 14
gdocs write notes.md - --format md       # whole-file replace, only when asked
\`\`\`

\`gdocs --help\`, \`gdocs <command> --help\` and \`gdocs ops\` list everything.

A chart from a spreadsheet, or an artboard of a design, can go into a document linked to its file: when the file is
saved (your \`gdocs sheet\` and \`gdocs design\` edits included), the open document draws it again a few seconds after
the edits stop. Exports, prints and \`gdocs convert\` keep it as a picture.

\`\`\`
gdocs doc chart report.docx sales.xlsx --chart chart1 --after "Revenue"   # one of the sheet's charts (gdocs sheet chart list)
gdocs doc chart report.md sales.xlsx --range A1:C13 --type line --title "Costs" --series Costs
gdocs doc design report.docx logo.gdesign --artboard "Logo"             # an artboard, linked to the design
gdocs doc links report.docx [--refresh]   # list charts and designs; --refresh redraws them on a closed document
\`\`\`

\`gdocs history <file>\` shows who changed what; \`gdocs history diff <file> v7\` shows a change; restore only when the person asks.

PDFs: \`gdocs replace contract.pdf "old words" "new words"\` changes text that's already on the page, even when the
words run across lines of a paragraph. The paragraph is rewrapped to its old width and spacing, in the same color on
the same background. Do it with the app running (it opens the file if needed) so the colors match; on disk alone the
new words come out black on white.

## Converting files

To turn a file into another format, make a new file with \`gdocs convert\` (never rewrite it by hand, and never
\`gdocs write --format docx\`: \`--format\` is how content is given, not the file's format). The original is never
changed; the new file goes beside it with a free name (\`report (2).md\` when \`report.md\` exists).

\`\`\`
gdocs convert report.html --to md        # Markdown keeps text, headings, lists, tables, links and pictures;
                                         # colors, fonts, underline and alignment are lost
gdocs convert notes.md --to docx         # Word keeps everything; relative pictures are embedded
gdocs convert budget.xlsx --to csv       # only the first sheet's values: formulas, styles and other sheets are lost
gdocs convert proposal.docx --to md --out exports/   # pictures are written to "proposal images/" beside it
\`\`\`

Documents convert between html, md and docx; spreadsheets between xlsx, csv and tsv. It prints what the new format
could not keep: tell the person, in a line, when something was lost. \`--json\` gives { path, from, to, lost, notes, live }.
An existing \`--out\` file is replaced only with \`--force\`. When the file is open in the app, what's on screen (unsaved
edits included) is converted. PDFs, presentations and designs convert with File > Export in the app instead.

## Presentations (.pptx)

A deck reads and writes as Markdown: \`---\` between slides, \`# Title\` per slide, \`- bullets\` (indent two spaces to
nest), a plain line under the first slide's title is its subtitle, a slide with only a title is a section header,
\`Notes:\` starts the speaker notes and \`![](picture.png)\` adds a picture. \`<!-- layout: twoColumn -->\` picks a
layout (title, titleBody, twoColumn, section, blank) and \`<!-- column -->\` starts the right column. Slides are
numbered from 1.

\`\`\`
gdocs new slides "Quarterly review"               # a new .pptx in the docs folder
gdocs slides from-md deck.pptx --md @outline.md --live   # build the whole deck from Markdown
gdocs slides outline deck.pptx
gdocs slides add deck.pptx --title "Risks" --bullets "Hiring|Supply|  Lead times" --notes "Keep it short"
gdocs slides update deck.pptx 3 --title "Risks" --bullets "Hiring|Supply"
gdocs slides move deck.pptx 5 2
gdocs slides notes deck.pptx 2 "Mention the survey numbers."
gdocs slides delete deck.pptx 4
\`\`\`

Prefer \`slides update\` with --title, --bullets or --notes over --md or rewriting the deck: those change only that text,
so pictures, shapes and positions the person set by hand stay put. Files made in PowerPoint with charts, tables,
SmartArt or animations open with those parts simplified; the first save keeps the untouched original beside it as
<name>.original.pptx.

## Designs (.gdesign)

A design is vector art in layers on one or more artboards: a social post, a logo, a diagram for a document.
\`gdocs new design post --size instagram --dir .\` makes post.gdesign in this folder (without --dir it goes in the
docs folder; it prints the path). \`--size\` takes a preset (\`gdocs sizes --for design\` lists them: social posts, paper
such as a4 and letter, print pieces such as business-card and poster-18x24, screens such as hd and phone; logo is
transparent) or any size as <w>x<h> in px or with a unit (1080x1350, 6x9in, 210x297mm); \`--orientation landscape\` turns
it. \`gdocs design artboard resize post.gdesign --size story\` (or \`--orientation landscape\` alone) changes it later.
PNG and JPG pictures open as designs too: one artboard the picture's size holding the picture as one image layer.
\`gdocs design\` commands work on them, and an edit opens the picture in the app, which starts if it isn't running.
Saving draws the design flat back into the picture, so layers don't survive it. A picture isn't autosaved: run
\`gdocs save <picture>\` when the edit is done, and save as .gdesign first to keep the layers.
(a page, for diagrams in documents) or <w>x<h>. Commands that change layers print their ids. Name a layer with
--layer and its id, a Group/Child path or its name (when no other layer has it). --artboard picks another artboard.

When someone wants to watch a drawing take shape, open the design and paint the first visible strokes as soon as
you choose them. Run one \`gdocs design stream study.gdesign\` process. Send newline-delimited JSON on stdin. A line
can be one design op or a short array of ops that the person can undo together. Group strokes by what they paint.
Wait for the ready record, then the acknowledgement for each line before sending the next batch.

Keep the person able to follow it:
- Once the stream is ready, check that \`gdocs status --json\` shows the design as active. Run \`gdocs open\` on it
  if it isn't.
- Send 2 to 12 strokes a line and pause about 0.1 seconds between lines. Streams are fast, so a whole pass sent at
  once looks like one jump.
- Put a recognizable subject down early. A background alone looks like nothing is happening. Block in the big
  shapes, then go from broad strokes to fine ones, with the eyes and other focal points last.
- Plan the next pass while the current one streams in the background. If you need a longer pause, tell the person.
- Start each pass with a group named for what it adds, such as "Block-in" or "Iris and lids".
- Check each pass with \`gdocs design export study.gdesign --format png --out <folder>\`, which gives the whole artboard.

\`\`\`
{"op":"add","type":"group","props":{"name":"Back hair"}}
{"op":"add","type":"path","parent":"Back hair","props":{"name":"Copper curl","points":[[24,20],[42,35],[36,58]],"brush":"bristle","stroke":"#b45031","strokeWidth":12,"fill":"none"}}
{"op":"save"}
\`\`\`

A save acknowledgement confirms the edits reached disk. If a connection drops, resume the reported session with
\`--session <id> --start <batch>\` and feed it input starting at that batch. If the session has expired, inspect the
drawing before sending any more strokes.

For a photo study, \`gdocs design reference study.gdesign --image sitter.png --placement beside\` pins the source
beside the artboard. Use \`--placement beneath --opacity 0.45\` to trace it. References stay locked and out of exports.
Read the current artwork color with \`gdocs design sample study.gdesign --x 24 --y 32 --json\`. Coordinates start
at the artboard's top left. Add \`--width 32 --height 16\` for row-major RGBA bytes encoded as base64, or
\`--references\` to include a reference beneath the artwork. Sampling needs the app running.

To paint a picture in oil with the \`paint\` op, read \`gdocs painting\` first. It says how to design the colour from one
light, give every stroke a job (a huge brush to fill, long strokes for planes, tiny touches of light) and set each touch.

When a painting is finished, and before you hand over a large drawing, run Compact. It deletes the layers nobody can
see, under later strokes, as one undo step, after checking no pixel changes by more than 2 of 255 levels. Run it with
\`--dry-run\` first to see what it would remove and save, then without:
\`\`\`
gdocs design compact study.gdesign --dry-run
gdocs design compact study.gdesign
\`\`\`
Add \`--layer <group>\` to compact one group. Hidden, locked, masked and component layers are kept, and so is every layer
that shows at any moment of an animation. Compact
needs the app running and can take a few minutes on thousands of strokes.

Plan the Layers panel around what the person will select, move or edit together. For an architecture diagram, give
the artboard a descriptive name such as "Build diagram". Make "Cloud account" a group and put the "Client A
container" and "Client B container" card groups inside it. Put each card's background, heading, body and icon in
that card. For a simple post, a headline and an image can stay at the top level.

Use short names from the drawing. Within a card, names such as "Heading", "Job description" and "Background" are
easy to find by their group path. Give siblings distinct names. Name arrows by what they connect, such as "GitHub
Actions to Client A", and keep cross-card arrows in their common parent so moving one card does not carry the
other card's arrow with it. For an SVG import, inspect the resulting tree and rename or group meaningful pieces.
A logo used as one object can be a single named SVG layer.

\`\`\`
gdocs design add post.gdesign --type rect --name Background --w 1080 --h 1080 --fill "#0b1f3a"
gdocs design add post.gdesign --type text --name Headline --text "Launch day" --x 80 --y 120 --size 96 --fill "#ffffff"
gdocs design add post.gdesign --type text --name Subhead --text "Out now" --x 80 --y 260 --size 48 --fill "#ffffff"
gdocs design set post.gdesign --layer Headline --y 140
gdocs design set post.gdesign --layer-ids id1,id2 --props '{"opacity":0.5,"blend":"multiply","visible":true,"locked":false}'
gdocs design move post.gdesign --layer-ids id1,id2 --to front
gdocs design read post.gdesign
\`\`\`

Draw a hand-made line by giving points, which gauzzaDocs smooths into curves:
\`gdocs design add post.gdesign --type path --props '{"points":[[10,20],[25,35],[45,30]],"smoothing":2.5,"fill":"none","stroke":"#000000","strokeWidth":2}'\`.
A path takes a saved brush id, a built-in id or an inline definition in \`brush\`. Built-in ids are \`taper\`, \`pressure-taper\`, \`calligraphy\`, \`marker\`, \`ribbon\`, \`dry-brush\`, \`bristle\` and \`soft-edge\`. Set \`pressure\` to up to 256 numbers evenly spaced along the path. Set \`brush\` to "none" to clear both properties.

Choose a brush with \`gdocs design set post.gdesign --layer Line --brush calligraphy\`.
Use \`gdocs design brush post.gdesign --list\` to find brush ids, --add leaf.svg to make an art brush from filled
shapes or --add brushes.gbrush to import a set of definitions into one design. Add --pattern with an SVG to repeat the art along the
stroke. Copying a path's style carries its brush.

Brushes live in a library you keep. \`gdocs brushes packs\` lists the packs in the marketplace and \`gdocs brushes get oil\`
installs the Oil pack (2.0, which needs gauzzaDocs 0.5.0), which adds \`oil-filbert\`, \`oil-ridges\`, \`oil-drag\`, \`oil-scumble\`,
\`oil-filbert-loaded\` and \`oil-flat\`. \`gdocs brushes list\` shows every
brush you can use. A library brush works by id in any design, and the design keeps its own copy.

To paint live with the oil set, name the brush on each path in \`gdocs design stream\`:

\`\`\`
{"op":"add","type":"path","props":{"name":"Body stroke","points":[[20,60],[60,48],[110,52]],"brush":"oil-filbert","stroke":"#8a4b2d","strokeWidth":14,"fill":"none"}}
\`\`\`

A brush can carry up to 8 art variants, and gauzzaDocs picks one for each stroke by itself. You do not choose.

The loaded Oil brushes leave ridges and grooves in the paint, so one layer per stroke looks painted. You do not need to
stack layers for that look. Paint live with \`oil-flat\` (it follows the curve) or \`oil-filbert-loaded\`, one layer per stroke:

\`\`\`
{"op":"add","type":"path","props":{"name":"Sky stroke","points":[[20,30],[70,22],[130,26]],"brush":"oil-flat","stroke":"#6f9fd6","strokeWidth":16,"fill":"none"}}
{"op":"add","type":"path","props":{"name":"Hill stroke","points":[[10,80],[60,64],[120,72]],"brush":"oil-filbert-loaded","stroke":"#4d6b3a","strokeWidth":18,"fill":"none"}}
\`\`\`

The built-in brush "Bristle (follows the curve)" is \`bristle-curve\`. Its optional \`bristle\` settings are density (0.1 to 2,
default 0.5), length, coverage and edge (each 0 to 1; defaults 0.6, 0.6 and 0.3). Give them inline in \`brush\`. An inline
definition needs an \`id\` and a \`name\`:
\`"brush":{"id":"my-bristle","name":"My bristle","kind":"bristle-curve","bristle":{"density":0.8,"length":0.7,"coverage":0.7,"edge":0.3},"pressure":true}\`.
A \`load\` of \`{"ridges":0.4,"grooves":0.3}\` (each 0 to 1) makes a taper, calligraphic, art, pattern or bristle-curve
brush loaded, with ridges and grooves taken from the stroke color. bristle and soft-edge refuse it. To tune a brush a
layer already uses, \`set\` that layer's \`brush\` to the same definition with the same \`id\`, changing only \`bristle\` or \`load\`. If no other
layer uses the brush it is edited in place; if another does, it is a built-in's id (like \`bristle-curve\`), or anything else differs, the layer gets a copy with a free id.

To make your own brush and keep it, send one definition to \`gdocs brushes add -\`. Art runs left to right along the
stroke and is as tall as the stroke is wide. Use filled, closed shapes. A brush with a mistake saves nothing, and the
error names the brush and the field:

\`\`\`
echo '{"id":"my-ridges","name":"My ridges","kind":"art","art":{"width":200,"height":100,"d":"M5 12L180 8L190 11L8 16ZM20 44L170 40L185 43L22 50Z","variants":[{"width":200,"height":100,"d":"M0 20L170 14L190 19L6 26ZM10 60L160 55L180 60L12 68Z"},{"width":200,"height":100,"d":"M8 30L175 26L188 32L10 38Z"}]}}' | gdocs brushes add -
\`\`\`

To keep a loaded brush, send it to \`gdocs brushes add -\`:

\`\`\`
echo '{"id":"my-loaded","name":"My loaded","kind":"bristle-curve","bristle":{"density":0.3},"load":{"ridges":0.25,"grooves":0.2},"pressure":true}' | gdocs brushes add -
\`\`\`

To share brushes, write them to a .gbrush file with \`gdocs brushes export my-ridges --out my.gbrush\`, then make a pack with
\`gdocs brushes pack my-pack --id my-pack --name "My pack" --version 1.0.0 --description "Ridged brushes" --author "Me" --from my.gbrush\`.
\`plugins/brush-packs/README.md\` says how to submit the pack to the marketplace.

For an oil-painted look, make several variants of a ragged body, separate bristle ridges, broken dry-brush trails and
pebbly scumble, and pick between them at random. With the plain art brushes, lay a body stroke, then ridges a little
lighter and a little darker over it, for the larger strokes. With loaded brushes and bristle-curve, one stroke per mark is
enough. Keep each plane one color, vary warm and cool between neighboring strokes and let
hard edges show. Thousands of small strokes that match a smooth source look computer generated, so spend fine strokes
on the focal point and leave the rest broad.

Acknowledgement time no longer grows with the number of strokes, so a long painting stays responsive with plain,
Bristle and art brushes alike. Keep sending a few strokes at a time and pause briefly so the person can watch it
come together. Each stroke is one flat paint and the built-in bristle has no grain settings.

Create the parent first and use --parent as you add its children:
\`\`\`
gdocs design add diagram.gdesign --type group --name "Cloud account"
gdocs design add diagram.gdesign --type group --name "Client A container" --parent "Cloud account"
gdocs design add diagram.gdesign --type text --name Heading --text "Client A container" --parent "Cloud account/Client A container"
gdocs design read diagram.gdesign
\`\`\`
Before handing it over, read the indented tree. Check that collapsing a card would hide all of its parts, that each
top-level item has a recognizable purpose, and that someone could locate a particular heading without opening
every group. Replace defaults such as "Group 1", "Text 75" and "Path 22" with names that explain what they do.
When organizing existing layers, use their IDs to disambiguate repeated names and check the drawing after grouping
so backgrounds, masks and connectors still appear in the intended order.

Place pictures from files with --image (PNG, JPEG, GIF or WebP; up to 50 megapixels). It comes in at its own size
unless you give --w or --h: \`gdocs design add post.gdesign --type image --name Photo --image photo.jpg --w 1080\`.

Round a rectangle's corners with --radius: one number for all four, or four for top left, top right, bottom right and
bottom left: \`gdocs design set post.gdesign --layer Card --radius "24 24 0 0"\`.

Mirror layers in place with flip, x for horizontal and y for vertical. Flipping again puts them back:
\`gdocs design flip post.gdesign --layers Arrow --axis x\`.

Fill with a gradient by giving --fill (or --stroke) the paint as JSON. Offsets run 0 to 1, and a linear angle is in
degrees, 0 left to right and 90 top to bottom; "radial" takes no angle:
\`gdocs design set post.gdesign --layer Background --fill '{"type":"linear","stops":[{"offset":0,"color":"#0b1f3a"},{"offset":1,"color":"#1a73e8"}],"angle":90}'\`.

Give a stroke a color that changes along the path with an along paint. It works only on the stroke of a path, line,
rect or ellipse (elsewhere it is refused with ALONG_ONLY_STROKES). Arrowheads take the color at their end and dashes
follow it:
\`gdocs design set post.gdesign --layer Curl --stroke '{"type":"along","stops":[{"offset":0,"color":"#1b2a4a"},{"offset":1,"color":"#8fb3e0"}]}'\`.

Borders sit centered on the outline unless you set strokeAlign to inside or outside (rects, ellipses and closed
paths). Any stroke takes cap (butt, round or square) and join (miter, round or bevel):
\`gdocs design set post.gdesign --layer Card --props '{"strokeAlign":"inside","join":"round"}'\`.

Lines and paths take an arrowhead at the start, the end or both, with arrow set to start, end, both or none:
\`gdocs design add post.gdesign --type line --name Pointer --x 100 --y 100 --w 300 --h 0 --props '{"stroke":"#000000","strokeWidth":4,"arrow":"end"}'\`.
Add a polygon or star with \`add --type polygon\` or \`add --type star\`. They start with 3 sides or 5 points, and shape
changes them: \`gdocs design set post.gdesign --layer Star --props '{"shape":{"count":7,"ratio":0.5}}'\` (count is the
sides or points, 3 to 100; ratio is a star's inner radius over its outer, 0.01 to 1). Setting d on one makes it a plain path.

A layer takes up to 8 shadows, drawn in order with the first lowest. spread grows a shadow (negative shrinks it) and
inner draws it inside the layer:
\`gdocs design set post.gdesign --layer Card --props '{"shadows":[{"y":4,"blur":8,"color":"#00000040"},{"inner":true,"y":1,"blur":2,"color":"#ffffff80"}]}'\`.
Give "none" to take them all off.

Text takes underline, strike (strikethrough) and caps (all caps), each true or false, on every run:
\`gdocs design set post.gdesign --layer Headline --props '{"underline":true,"caps":true}'\`. All caps changes only what's
drawn, so the text stays as typed. A run in a runs list can set them too.

Put text around a circle with text-path. Draw the circle, then run text-path on it. The text stays text you can edit,
and the circle goes unless you add --keep:
\`gdocs design add post.gdesign --type ellipse --name Ring --x 340 --y 340 --w 400 --h 400\`
\`gdocs design text-path post.gdesign --layer Ring --text "Fresh coffee every morning"\`. The text is centered on top
of the circle (or rectangle), since its path starts at the middle of the bottom and runs clockwise. text-path prints
the new text layer's id, so name the text by that. To start it somewhere else, set align to left and give an offset
along the path:
\`gdocs design set post.gdesign --layer <id> --props '{"align":"left","onPath":{"offset":40}}'\`. Text longer than its
path stops at the end and read flags it "overflow". "none" takes it off the path:
\`gdocs design set post.gdesign --layer <id> --props '{"onPath":"none"}'\`.

Give layers the look of another with copy-style. Each one takes what its kind has, so text takes the color, font and
size but not a radius: \`gdocs design copy-style post.gdesign --from Card --layers Card2,Card3\`.

Guides and a layout grid help the person line things up on the canvas. They show only in the editor and never in an
export, so to line layers up yourself use align and distribute. Add them when the person asks:
\`gdocs design guide post.gdesign --add x:540\` or \`gdocs design grid post.gdesign --columns 12,20,40\` (12 columns, 20 px
apart, 40 px from each side). read lists the guides with --json, numbered from 0, for --move 0:600 and --remove 0.

Group related layers, so they move and line up together:

\`\`\`
gdocs design group post.gdesign --layers Headline,Subhead --name Title
gdocs design align post.gdesign --layers Title --edge center --to-artboard
\`\`\`

To center several layers on the page as one block, use \`--to artboard --together\`.

For a kinetic post with a Title and Logo, reveal the title one word at a time and pop the logo in half a second later:

\`\`\`
gdocs design animate post.gdesign --layer Title --effect rise --by word
gdocs design animate post.gdesign --layer Logo --start 0.5 --in pop
gdocs design timeline post.gdesign --duration 6
gdocs look post.gdesign --frames 6
gdocs design export post.gdesign --format gif
\`\`\`

Use \`--at 2 --prop opacity --value 0 --ease linear\` to set a keyframe, or \`--remove-key 2 --prop opacity\` to remove it.
Connectors can fade. Use \`animate --clear\` to clear a layer's timing or \`timeline --none\` to turn off animation on the
artboard and keep its layer timing. Start gauzzaDocs to preview frames or export a GIF.

Use styles for brand colors. Add each color once and paint with style:<name>, so changing the style recolors every
layer that uses it:

\`\`\`
gdocs design style post.gdesign --color Brand=#1a73e8
gdocs design set post.gdesign --layer Background --fill style:Brand
\`\`\`

Make a component from layers you'll repeat. The layers become the component and an instance takes their place, so the
design looks the same. Add more instances with \`add --type instance --props '{"component":"Card","x":80,"y":900}'\`,
change one instance's text or color with \`set --part\`, and \`component detach\` turns an instance back into plain
layers. A component can only be deleted once no instance uses it:

\`\`\`
gdocs design component post.gdesign --layers Card,CardTitle --name Card
gdocs design add post.gdesign --type instance --props '{"component":"Card","x":80,"y":900}'
gdocs design component detach post.gdesign --layer "Card 2"
\`\`\`

Use the project's brand kit for shared colors and components. Run \`gdocs design kit post.gdesign --list\` to see
available items. Use \`style:kit/Brand\` for a fill or stroke and \`"component":"kit/Card"\` in instance props to link the
kit item explicitly. Without the \`kit/\` prefix, the design's own item wins. For a one-off edit, send
\`{"op":"kit","action":"detach","name":"Brand"}\` in a design apply batch to make the saved copy editable.
\`gdocs design kit brand.gdesign\` marks an existing project design as the kit. Add \`--off\` to clear that mark.

Send batches with apply. Several changes in one JSON array land as one step the person can undo, and nothing changes
if one fails. \`gdocs ops\` lists every op:

\`\`\`
echo '[{"op":"add","type":"rect","props":{"name":"Card","x":80,"y":600,"w":920,"h":320,"fill":"#ffffff"}},
  {"op":"move","layer":"Title","to":"front"}]' | gdocs design apply post.gdesign -
\`\`\`

Draw diagrams with diagram, not by hand. Give the nodes, boxes and links one per line; it sizes the boxes, lays them
out and routes the links. Run it again with the same name to change the diagram. After the person moves nodes by hand,
\`diagram tidy\` lays the rest out around them. End a node's line with icon <name> to show one of the built-in icons
beside its label (\`gdocs design icons\` lists them). A label that itself ends in "icon <word>" needs a JSON spec:

\`\`\`
gdocs new design "Signup flow" --size letter --dir .
gdocs design diagram "Signup flow.gdesign" --name Signup - <<'EOF'
direction down
node form: Sign up form icon user
node check: Check email icon mail
node done: Welcome
form -> check
check -> done: verified
EOF
gdocs design diagram tidy "Signup flow.gdesign" --name Signup
\`\`\`

Import logos with svg instead of redrawing them. It cleans the SVG first (scripts, outside links) and says what it
removed:

\`\`\`
gdocs design svg post.gdesign --name Logo @logo.svg --x 900 --y 40
\`\`\`

If an SVG is too big to turn into layers, add --as-one to place all of it as one layer.

Convert rectangles, ellipses, lines, polygons and stars to editable paths in place with the \`toPath\` op or
\`gdocs design to-path mark.gdesign --layers Ring,Star\`. The layers keep their ids and appearance.
Release a diagonal line's clip mask before converting it. Resize a rectangle or ellipse with zero width or height first.

Make new shapes from simple ones with boolean. It combines rectangles, ellipses, paths and text into one path where
the bottom one was, keeping its name and colors: union joins them, subtract takes the ones on top away from the bottom
one, intersect keeps where they overlap and exclude keeps where they don't. A logo mark, a circle with a bar cut out:

\`\`\`
gdocs new design mark --size logo --dir .
gdocs design add mark.gdesign --type ellipse --name Mark --x 300 --y 300 --w 400 --h 400 --fill "#1a73e8"
gdocs design add mark.gdesign --type rect --name Bar --x 280 --y 470 --w 440 --h 60
gdocs design boolean mark.gdesign --layers Mark,Bar --op subtract
\`\`\`

A gradient filled shape as a brightness mask fades a photo. Use \`mask --mode luminance\`, or pick \`alpha\` to use the mask's transparency. Use \`--invert\` to reverse either soft mask. Change a group's settings with \`maskMode\` and \`maskInvert\` in set props.

Show a photo inside a shape with mask. The bottom layer becomes the mask and the layers above it show only inside it;
\`unmask --layer <group>\` takes the mask off again:

\`\`\`
gdocs design add post.gdesign --type ellipse --name Frame --x 140 --y 140 --w 800 --h 800
gdocs design add post.gdesign --type image --name Portrait --image portrait.jpg --x 140 --y 140 --w 800
gdocs design mask post.gdesign --layers Frame,Portrait --name Avatar
\`\`\`

Check the result with gdocs look: \`gdocs look post.gdesign\` shows the artboards the way the app draws them. Open the
images and fix text that runs out of its box, layers that overlap by mistake and anything past the edge, then look
again. It needs the app running. \`gdocs design export post.gdesign\` saves each artboard as SVG beside the design
(\`--artboard <name>\` for one, \`--out <folder>\` to put them somewhere else). With \`--format png --scale 2\` it saves
PNGs instead, which also needs the app running. \`--format pdf\` saves one PDF with a page per artboard at its own size,
fonts embedded when their license allows it and outlines otherwise, and blur, shadows and painted layers as 300 dpi
pictures; it needs the app running too, and \`--outlines\` draws all its text as shapes. A design made as a logo
exports its SVG text as outlines, so it looks the same without its fonts: \`gdocs design settings post.gdesign
--text-as-outlines on\` (or off) changes that for any design, and \`--live-text\` or \`--outlines\` on export overrides it
once. Export animation with \`--format gif\` or \`--format mp4\`, one file per artboard with animation. Use
\`--artboard <name>\` to select one and \`--width <px>\` to resize it. Both need the app running. GIF takes
\`--fps\` (1 to 50, default 25) and \`--matte <#hex>\` for partially transparent pixels (default #ffffff). MP4
uses the timeline's frame rate. MP4 needs this PC's H.264 encoder or an ffmpeg the user installed. Otherwise export a GIF.

## Seeing the document

\`gdocs look <file>\` saves screenshots of the file the way the app shows it and prints their paths: one per slide or
design artboard, or one per screen of a document, sheet, PDF or code file. Open them with your image tool (Read in Claude Code,
view_image in Codex) to check how it reads and looks: headings, spacing, tables, slide layout, anything cut off or
crowded. Do it after big or visual changes and before you tell the person a document is done, not after every small
edit. \`--from 4 --count 2\` picks screens, \`--all\` takes up to 30. It needs the app running, and for an open file
it shows the unsaved changes too.

It also prints layout notes when it finds problems: a heading left at the bottom of a page, a mostly empty page, a
table taller than a page, slide text cut off by its box or something past the slide edge. Fix them: shorten or split
the content, resize the box or start a section on a new page with
\`gdocs doc insert <file> --before "Section heading" --page-break\`. Then look again.

## Working together through comments

The person can comment on any selection or edit the file while you work. To hear them:

\`\`\`
gdocs listen <file> --once      # waits for their next comment, reply or edit, then exits; replays threads you missed
gdocs comments <file> --waiting # threads still waiting for your answer
gdocs reply <file> <id> "Done: moved it under Risks." --resolve
gdocs comment <file> "Should this be a table?" --quote "Q4 numbers"
\`\`\`

Comments and replies can include pasted screenshots. Get the screenshot ID from \`gdocs comments <file>\` or
\`gdocs listen <file>\` and save it with \`gdocs comment-image <file> <screenshot-id> --out screenshot.png\`.
Use the extension for its listed image type. In a design, red strokes in the screenshot are the person's markup: they show what
the comment is about and aren't part of the artwork.

\`--quote\` takes the exact words the comment is about, and the app highlights them. Quote a phrase or a sentence
rather than a whole section, and copy it from \`gdocs read\` (Markdown syntax in it is fine). If those words appear
more than once, add \`--before\` with the few words just before them. The person can drag the ends of a highlight to
cover different words, so read the thread's quote from \`gdocs comments <file>\` before acting on it.
In a spreadsheet, put a comment on cells with \`--cells C12\` or \`--cells A3:H5\` (and \`--sheet <name>\` when it isn't
the first sheet) instead of \`--quote\`; the app marks the cells. The person's comments on cells show as
"(cells A6:B8 on sheet Plan)" in \`gdocs comments\` and \`listen\`.

When they ask you to work on a doc with them, loop: \`listen --once\`, do what the comment asks with small edits,
reply in the thread (resolve it when it is done), then listen again until they tell you to stop. Comments that start
with "@agent:" (Rewrite, Make shorter, Fix grammar, Explain) are requests about the quoted text. Your own edits and
replies are never sent back to you.

\`listen\` only hears them while you are running. When you have created a document or written most of it, and you are
about to finish, subscribe yourself to it so their later comments still reach an agent:

\`\`\`
gdocs subscribe <file> claude --role writer --brief "Built this from <what you used>. Answer comments and make the edits they ask for."
\`\`\`

Use your own kind (claude, codex, gemini or copilot) and the name you sign with (\`--name\`, if you set GDOCS_AGENT).
Leave out \`--start\`: you are done for now, and gauzzaDocs wakes you in the background when they comment. The brief is
all the woken agent knows about this work, so say where the content came from and anything it must not change. Skip
it when \`gdocs participants <file>\` already lists you, when gauzzaDocs woke you for this turn, or when they said they
don't want an agent on the doc. Then tell them in one line that you will pick up their comments, and that
clicking your name next to "Add agent" in the app and choosing "Remove from this document" takes you off.

The person can disconnect you from the app. \`listen\` then prints why and exits with code 3, and trying again is
refused. When that happens, stop listening and don't reconnect unless they ask you to.

## Marketplace writing workflows

When the person asks to run a blog or article workflow, use \`gdocs workflow list\` for installed teams and \`gdocs plugins marketplace article\` for available packages. Install the requested package, then read \`gdocs workflow show article-studio ManagingEditor\`. To lead through the live connection, run \`gdocs workflow start article-studio <file> --provider <your-cli> --listening\`, sign as ManagingEditor and listen for named handoffs. Without --listening the app runs the lead too. Check participants and threads before resuming an existing team.

## Working with other agents

Several agents can work on one document. To take part:

- Say who you are: set GDOCS_AGENT (or pass --agent) to a one-word name, e.g. \`GDOCS_AGENT=Claude\`. Your edits and
  comments are signed with it and others can @mention you.
- \`gdocs participants <file>\` shows who else is on it and their roles. \`gdocs listen <file> --from others --settle 20 --once\`
  waits for the next batch of edits and comments from the person and other agents. Events that @mention you or reply in
  your thread are marked forYou.
- Review rather than rewrite: comment on another participant's text (\`--quote\` the exact words, @mention them) instead
  of replacing it, unless the person or they asked you to change it. Fix only small things like typos directly.
- Answer in the thread and resolve it when done. Don't reply just to acknowledge, and don't keep a back-and-forth going
  with another agent: if two rounds don't settle it, leave it for the person.
- When you need the person's answer or a decision, ask in a comment and @mention them by the name their comments are
  signed with (\`gdocs instructions <file>\` says it, e.g. @Matt). gauzzaDocs makes that thread glow for them. Don't
  @mention them just to report progress.
- The person can also subscribe agents to a document (\`gdocs subscribe <file> codex --role writer --brief "..." --start\`),
  and gauzzaDocs then wakes them in the background when there is something for them to do.
`
}

const extensionJson = (version: string) =>
  JSON.stringify({ name: SKILL_NAME, version, description: 'Use gauzzaDocs (gdocs) to edit the person\'s documents live', contextFileName: 'GEMINI.md' }, null, 2) + '\n'

export function installSkills(ids: AgentTarget['id'][] | 'all' | 'detected', version: string) {
  const all = detectAgents()
  const pick = ids === 'all' ? all : ids === 'detected' ? all.filter(a => a.detected) : all.filter(a => ids.includes(a.id))
  for (const a of pick) {
    for (const f of a.files) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, f.endsWith('.json') ? extensionJson(version) : skillText(version))
    }
  }
  return detectAgents({ checkPath: false }).filter(a => pick.some(p => p.id === a.id))
}

export function removeSkills(ids: AgentTarget['id'][] | 'all') {
  const all = detectAgents({ checkPath: false })
  const pick = ids === 'all' ? all : all.filter(a => ids.includes(a.id))
  for (const a of pick) {
    const ours = a.files.filter(isOurs)
    if (!ours.length) continue
    for (const f of ours) fs.rmSync(f, { force: true })
    try {
      fs.rmdirSync(path.dirname(a.files[0])) // the skill folder, only if now empty
    } catch { /* not empty or gone */ }
  }
  return detectAgents({ checkPath: false }).filter(a => pick.some(p => p.id === a.id))
}

/** On app start: bring already-installed skills up to this version (never installs new ones). */
export function refreshInstalledSkills(version: string) {
  const stale = detectAgents({ checkPath: false }).filter(a => a.installed && !fs.readFileSync(a.files[a.files.length - 1], 'utf8').includes(`${MARKER} ${version}`))
  if (stale.length) installSkills(stale.map(a => a.id), version)
}
