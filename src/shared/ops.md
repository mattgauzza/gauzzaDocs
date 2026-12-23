# Agent operations

Every op is `{ "op": name, ...params }`. They run live in the open editor when the file is open in the app,
or on the file on disk when it is not (same results either way). All kinds support `read`, `write`, `info`.

Changing a file's format is not an op: `gdocs convert <file> --to <format>` writes a new file (html, md, docx for
documents; xlsx, csv, tsv for spreadsheets) and leaves the original alone. `format` in `read`/`write` is how content
is given, never the file's format. See `gdocs convert --help`.

## text (code and plain text)
See src/shared/ops/text.ts.

## doc
- `read { format?: "md" | "html" | "text" }` (default md) -> `{ content }`
- `write { content, format?: "md" | "html" | "text" }` replaces the whole document
- `append` / `prepend { content, format? }`
- `insert { after?: string, before?: string, content, format? }` inserts new blocks after/before the first block whose text contains the string
- `replace { find, with, all?, regex?, ignoreCase? }` text replace, keeps formatting around the match -> `{ count }`
- `find { query, ignoreCase? }` -> `{ matches: [{ block, text }] }`
- `outline` -> `{ headings: [{ level, text }] }`
- `info` -> `{ words, chars, blocks, headings }`
- `pageSetup { orientation?: "portrait" | "landscape", size?, margins?, color?, page? }` -> `{ document: { size,
  orientation, margins, width, height, color }, sections: [{ block, size, orientation, margins, width, height }], pages? }`:
  the page setup (File > Page setup, Format > Page orientation). With nothing to set it only reports. `size` is a paper preset (`gdocs sizes --for doc`: letter, legal,
  tabloid, statement, executive, folio, a3, a4, a5, a6, b4, b5, trade, envelope10) or any size as `"<w>x<h>"` with a unit
  (`"6x9in"`, `"210x297mm"`; inches when none), 1in to 22in a side; a hand size wider than tall is landscape unless
  `orientation` says otherwise, and one that is a preset's becomes that preset. `margins` is inches, one number for all four
  sides or `{ top?, right?, bottom?, left? }`; they must leave 1in for text. `color` is the page color (hex), always the
  whole document's. Without `page` the change goes over the whole document, every section included. `page: n` changes
  only that page: it becomes a section of its own (a page break that carries a setup starts one; `sections` lists them
  by the block they start at). That needs the open document, which knows where its pages fall (`pages` says how many),
  so on a closed file it is refused. A custom page is stored as `data-size="custom" data-width data-height` (inches, portrait).
  In the file the document's setup is `<div data-page-setup data-size
  data-orientation data-margins="top,right,bottom,left" data-color>` at the end, and a section starts at
  `<div class="page-break" data-size data-orientation data-margins>`. Markdown and HTML keep both; Word files keep them
  as Word sections. `gdocs doc page-setup <file> [--orientation --size --margins --top --bottom --left --right --color
  --page]`, `gdocs doc orientation <file> [portrait|landscape] [--page n]`
- `charts` -> `{ charts: [{ n, sheet, tab?, chart? | range?, type?, title?, alt }] }`: the charts linked to spreadsheets
  (`gdocs doc chart` puts one in). In the file each is a picture with its link in `data-sheet-chart`; the open document
  draws them again when their sheets change, and exports, prints and convert keep them as pictures.
- `refreshCharts` -> `{ charts, changed, missing }` draws them again from their sheets on disk (the open document does
  this by itself); a chart whose sheet or chart is gone keeps its last picture
- `links` -> `{ charts, designs: [{ n, design, artboard?, format?, alt }] }`: the charts and the design artboards linked
  to their files (`gdocs doc design` puts one in, as does Insert > Design with "Keep it linked"; stored in
  `data-linked-design`). `refreshLinks` -> `{ charts, designs, changed, missing }` redraws both on disk; a PNG design
  picture needs the app to redraw, so on disk it keeps its last picture

## sheet
Addresses are A1 style; `sheet` picks a sheet by name or 0-based index (default: active / first).
- `read { range?, sheet?, format?: "json" | "csv" | "values" | "formulas" }` -> `{ range, values }` (2D) or `{ content }` for csv
- `get { range, sheet? }` -> `{ cells: { A1: { v, f?, s? } } }`
- `set { cells: { "A1": value | "=FORMULA" | { v, f, s } }, sheet? }`
- `setRange { start: "A1", values: any[][], sheet? }` (strings starting with "=" are formulas)
- `write { content, format?: "csv" | "json" }` replaces the sheet's cells
- `append { values: any[][] }` adds rows under the last used row
- `clear { range, sheet? }`, `format { range, style: CellStyle }`
- `insertRows { at, count? }`, `deleteRows { at, count? }`, `insertCols`, `deleteCols` (1-based row numbers / column letters or 1-based numbers)
- `sheets` -> names, `addSheet { name }`, `renameSheet { sheet, name }`, `deleteSheet { sheet }`
- `info` -> `{ sheets: [{ name, rows, cols }] }`
- `merge { range, mode?: "all" | "horizontal" | "vertical" }`, `unmerge { range }`, `merges`
- `rules`, `addRule { range, rule }`, `updateRule { index, rule }`, `deleteRule { index }` conditional formatting
  (greater/less/between/equal/contains/empty/custom formula with style, or a two-color scale)
- `charts`, `addChart { range, type: "column" | "bar" | "line" | "pie" | "scatter", title? }`, `updateChart { id, ... }`, `deleteChart { id }`
- `drawChart { id } | { range, type?, title?, series? }` -> `{ sheet, chart, svg, still, hash, alt }`: a chart drawn for a
  document (read only; `gdocs doc chart` uses it)

## design (.gdesign)
Every op takes `artboard`: an id or a name only one artboard has (default: the first). Layers are named by `layer` (or
`layers`, a list or names separated by commas): an id, a Group/Child path or a name only one layer on the artboard has.
For agent-authored drawings, group the parts that move together and give siblings distinct, descriptive names. For example, put a card heading at `Cloud account/Client A container/Heading` and name a connector for its endpoints. Use `read` to check the indented layer tree before handing over the drawing.
A name that matches nothing fails and lists the artboard's layers. Coordinates are px from the artboard's top left.
Paints are `"#rrggbb"`, `"style:<name>"` (a color style), `"none"` or a paint object (`{ type: "color", color }`, or
`{ type: "linear" | "radial", stops: [{ offset, color }], angle? }`; offsets 0 to 1, at least two stops, `angle` in
degrees with 0 left to right and 90 top to bottom). A paint object can also be given as JSON text, so `--fill
'{"type":"linear","stops":[{"offset":0,"color":"#fff"},{"offset":1,"color":"#000"}]}'` works on a command line. Each
edit, or a whole `apply` batch, is one undo step.
- `read { format?: "text", allArtboards? }` -> `{ artboard, artboards, layers, styles, components }` with one line per
  layer (`id  name  type  x,y wxh  "text"  flags`, indented by depth), or `{ content }` as plain lines with format "text"
- `info` -> `{ artboards, layers }`
- `export { format?: "svg" | "png" | "pdf" | "gif" | "mp4", width?, scale?, outlines?, title?, plan? }` -> `{ svg, artboard, width, height, drawn, leftOut? }`:
  the artboard as an SVG file, fonts not embedded; `width` sizes the root and keeps the view box. `outlines: true` draws
  text as outlines and `false` keeps it live; left out, SVG follows the design's `textAsOutlines` (see `settings`).
  With "png" it's drawn
  as the editor draws it, sized to the PNG's pixels (`width` or the artboard's, times `scale` 1 or 2, at most 16,384 px
  a side), for the app to turn into a PNG (`gdocs design export --format png` does that). With "pdf" it gives
  `{ html, pictures, notes, leftOut? }` for every artboard (or the one named): the page the app prints, titled `title`
  (the PDF's title; up to 200 characters), one page per artboard at its own size, with fonts embedded whenever their
  license allows (whatever the design's setting) and outlines otherwise, everything outlined only with `outlines:
  true`; the layers with a shadow or blur and painted layers are 300 dpi pictures the app draws first, and `notes` says
  what was drawn as shapes or pictures and why (`gdocs design export --format pdf` does all of that). With `plan: true` nothing is
  drawn: `{ artboards: [{ id, name, width, height }] }` gives every artboard (or the one named) at its export size.
  The video formats use this plan to check for animation. `gdocs design export --format gif|mp4` draws and encodes an
  animated artboard in the app. Use `--artboard` to pick one and `--width <px>` to resize while keeping its shape.
  GIF takes `--fps` (1 to 50, default 25) and `--matte <#hex>` (default #ffffff). MP4 uses the artboard's fps.
  MP4 needs this PC's H.264 encoder or an ffmpeg the user installed. Otherwise export a GIF.
  `gdocs design export --json` replies `{ files, downgrades, leftOut }` (and `content` with `--out -`)
- `add { type, props?, parent?, index? }` -> `{ ids }`. Types: rect, ellipse, line, path, polygon, star, text, image,
  group, instance, connector. A polygon or star is a path made from a `shape` (it takes `shape` and no `d`): 3 sides
  or 5 points to begin with, in a 100 x 100 box unless props give another. Props on every layer: name, x, y, width (w), height (h), rotation, scaleX, scaleY, opacity, blend, visible,
  locked, fill, stroke, strokeWidth, dash, cap ("butt", "round" or "square"), join ("miter", "round" or "bevel"), shadows
  (a list of up to 8 `{ x, y, blur, spread?, color, inner? }`, drawn in order with the first lowest, or "none"; `spread`
  in px grows a shadow or shrinks it when negative, `inner: true` draws it inside the layer; one plain drop shadow is
  stored as `shadow`, anything else as `shadows`), shadow (one shadow, the same as a list of one), blur, timing
  `{ start?, end? }`. Then by type: strokeAlign (rect, ellipse and closed path: "center",
  "inside" or "outside", where the border sits on the outline; an open path takes only "center", and text, lines and
  connectors draw it centered); radius
  (rect: a number, or four numbers `[tl, tr, br, bl]` or "8 8 0 0" for corners that differ; four equal ones are
  stored as one radius, others as `radii`); d (path, SVG path data); arrow (line and path: "none", "start", "end" or
  "both", an arrowhead 4 stroke widths long in the stroke's color, at the start of the first subpath and the end of
  the last); shape (path: `{ kind?: "polygon" | "star", count?: 3 to 100, ratio?: 0.01 to 1 }`, the sides or points
  and a star's inner radius over its outer, 0.382 to begin with. It's merged over the path's old shape and `d` is made
  again to fill the box, the first point at the top middle; a path with no shape needs a `kind`, and "none" takes the
  shape away and keeps `d`. Setting `d` also takes the shape away, since the data is no longer what it makes, and a
  new width or height scales `d` and keeps the shape. When `d` and a width or height come in one set and the new `d`
  already reaches that size, it isn't scaled again; give `d` or `shape`, not both); text, runs, font, size, weight, italic, color,
  align, valign, mode (box or point), letterSpacing, lineHeight, underline, strike, caps (text: true or false, set on every run; a run in `runs` takes them too. Caps uppercases each letter as drawn and the text stays as typed; the rules are drawn by gauzzaDocs as rectangles in the run's color, and are part of the text's outlines), onPath (text: `{ d, offset? }` runs the text along path data in its box, as a path layer keeps `d`, and makes it point text on one line whose box is the path's; `offset` (px) is where left text starts. Center centers it on the path's middle and right ends it at the end. Text longer than the path stops at its end and `read` flags it "overflow". Underline and strike aren't drawn along a path. A new width or height scales the path, box mode is refused while it's on one, and "none" takes it off), outlines (text); data (a data URL or base64; the CLI reads a file given as --image <path> or "@file"), asset, fit (image); clip (group); maskMode (a masked group: `clip`, `luminance` for brightness or `alpha` for transparency); maskInvert (a soft mask: true or false);
  component, overrides (instance); from, to, label, route, arrow ("end", "both" or "none"), points (connector). To add a freehand path, give `points` (up to 10,000 `[x, y]` or `[x, y, pressure]` samples) in place
  of `d` and optionally set `smoothing` (default 2.5 px). The samples are fitted to an editable path in its own box.
  A path's `brush` takes a saved id, a built-in id or an inline brush definition. The design saves a definition when
  first used. The id "none" is reserved. Set `brush` to "none" to clear it and its pressure. A path's `pressure` takes up to 256 numbers evenly
  spaced along the path and clamps them to 0 through 1. Saving in 0.2.0 keeps the brush fields within that release's
  cumulative 8 MiB budget for all unknown fields in the design.
  A stroke can be an along paint, a color that changes along the path: `"stroke":{"type":"along","stops":[{"offset":0,"color":"#1b2a4a"},{"offset":1,"color":"#8fb3e0"}]}`.
  It works only on the stroke of a path, line, rect or ellipse; elsewhere it is refused with `ALONG_ONLY_STROKES`.
  Arrowheads take the color at their end and dashes follow it. The built-in brush `bristle-curve` ("Bristle (follows the
  curve)") takes optional `bristle: { density 0.1-2 (0.5), length 0-1 (0.6), coverage 0-1 (0.6), edge 0-1 (0.3) }`, which
  can be given inline (an inline definition needs an `id` and a `name`): `"brush":{"id":"my-bristle","name":"My bristle","kind":"bristle-curve","bristle":{"density":0.8},"pressure":true}`. `load: { ridges 0-1, grooves 0-1 }`
  makes a taper, calligraphic, art, pattern or bristle-curve brush loaded; bristle and soft-edge refuse it.
- `set { layer, props, part?, allArtboards? }` -> `{ ids, note? }`; `part` names a layer inside an instance's component
  and sets its text, fill, stroke, visible or image for that instance only, or `d` (SVG path data) on a path part
- `set { layerIds: string[], props: { opacity?, blend?, visible?, locked? } }` -> `{ ids }`: set those properties on
  layers by exact id on one artboard. Use `gdocs design set --layer-ids id1,id2 --props '{"visible":false}'` with the design file.
- `delete { layer, allArtboards? }` -> `{ ids }` (connectors left joining nothing go too)
- `move { layer, to: "front" | "back" | "forward" | "backward" | { parent, index? }, allArtboards? }` -> `{ ids }`
  (`parent` "" is the top of the artboard; `index` 0 is the back)
- `move { layerIds: string[], to: "front" | "back" | "forward" | "backward" }` -> `{ ids }`: reorder layers by exact id on
  one artboard. The selected layers keep their relative stacking order within each sibling list. A selected group moves with its contents. Use
  `gdocs design move --layer-ids id1,id2 --to front` with the design file.
- `group { layers, name? }` -> `{ id }`, `ungroup { layer }` -> `{ ids, note? }`
- `boolean { layers, operation: "union" | "subtract" | "intersect" | "exclude", name? }` -> `{ id }`: two or more
  rects, ellipses, paths or text (rotated, scaled or in groups) become one path where the bottom one was, with its
  name (or `name`), fill, stroke (with its width, dash, alignment, caps and joins), opacity and blend; the others are
  deleted. Borders never change the shape a boolean makes. They're worked bottom to top: subtract
  takes every layer above away from the bottom one. A result with nothing left is refused
- `mask { layers, name?, mode?, invert? }` -> `{ id }` groups layers so the bottom one masks the rest. The default is
  `clip`. The CLI takes `design mask <file> --layers a,b [--mode clip|luminance|alpha] [--invert]`. Use `set --props`
  to change `maskMode` or `maskInvert`. Choosing Clip clears both soft mask properties.
  `unmask { layer }` -> `{ id }` releases the mask and clears its settings.
- `component { action: "create", layers, name? }` -> `{ component, id }` makes the layers (siblings) a component, whose
  root is a group where they were, and puts an instance of it in their place, so the artboard looks the same. A
  connector joining them to a layer outside is refused. `{ action: "detach", layer }` -> `{ id }` turns an instance into
  a group of copies (new ids) with its overrides applied. `{ action: "rename", component, name }` and
  `{ action: "delete", component }` (refused while instances use it, naming up to 20 of them)
- `reference { artboard?, data?, placement?, opacity?, remove? }` sets or updates a locked editor-only image.
  Supply image data in the same format as an image layer, or let `gdocs design reference FILE --image` read the file.
  Placement is `beside` or `beneath`, opacity is 0 through 1. Set `remove: true` to clear it.
- `gdocs design stream FILE` accepts one op or atomic array per NDJSON line. Its JSON output contains the session
  ID and a numbered acknowledgement for each line. If a result exceeds 64 KiB, the acknowledgement sets
  `resultOmitted: true` and the edit remains applied. Send a separate `{"op":"save"}` for confirmation of a disk save.
- `gdocs design sample FILE --x X --y Y --json` reads one composited RGBA pixel at native artboard resolution.
  Add `--width W --height H` for tightly packed RGBA8 rows (base64), up to 1,048,576 pixels. Pass `--artboard`
  to choose a board or `--references` to include its beneath-artwork reference.
- `brush { action: "list" }` -> `{ brushes: [{ id, name, kind, builtIn }] }` lists the built-in and saved brushes.
  `brush { action: "add", def }` -> `{ id }` saves a checked brush definition. `brush { action: "rename", id, name }`
  renames a saved brush. `brush { action: "remove", id }` removes an unused saved brush. A brush used by paths cannot
  be removed and the error lists up to 20 path ids. Use `gdocs design brush <file> --add <brush.svg|brushes.gbrush>`
  to import brushes and `gdocs design set <file> --layer <ref> --brush <id|none>` to apply or clear one.
  SVG brushes use visible filled paths and shapes. Convert text and SVG artwork with unsupported effects to filled
  paths to include them. Use the returned id if an imported definition needed a different id.
  Brushes you keep for every design live in the library: `gdocs brushes list|add|get|pack` (for example `gdocs brushes get oil`
  installs the Oil pack, and `echo '<brush JSON>' | gdocs brushes add -` saves your own). An art brush can have up to 8 `variants`
  and one is picked per stroke. A loaded brush: `echo '{"id":"my-loaded","name":"My loaded","kind":"bristle-curve","bristle":{"density":0.3},"load":{"ridges":0.25,"grooves":0.2},"pressure":true}' | gdocs brushes add -`.
  To paint live with Oil 2.0 (`gdocs brushes get oil`, needs gauzzaDocs 0.5.0), add one path per stroke with `brush` set to `oil-flat` or
  `oil-filbert-loaded`. Loaded brushes give a painted look without stacking layers. `brush list` also shows each brush's
  `load` and, for bristle-curve, its `bristle` settings.
- `toPath { layers }` -> `{ ids, note? }`: convert rectangles, ellipses, lines, polygons and stars to editable paths
  in place, keeping their ids, box, transforms, style and timing. Plain paths are skipped with a note.
  Release a diagonal line's clip mask before converting it. Resize rectangles and ellipses with zero width or height first.
- `paint { layer, pass?, strokes } | { layer, pass, visible } | { layer, pass, delete: true } | { layer, repaint: true } | { props: { name?, x?, y?, width?, height?, ground? }, pass?, strokes?, parent?, index? }` -> `{ ids, strokes, pixels, passes }`
  paints oil paint on a paint layer, or makes one (its box defaults to the artboard, its toned `ground` to #8a6a4c) and
  paints on it. The paint is simulated: bristles shove wet paint into ridges, lay down what they carry, pick up what
  they touch and drag the wet paint under them along, and colours mix like pigments. Each op is one undo step.
  The layer keeps every stroke, in passes: `pass` names the one strokes go in (made when new, shown in the Layers panel
  under the layer). `pass` with `visible` hides or shows one and `delete: true` takes one away; either, or `repaint`,
  paints the picture again from the strokes that show. Painting into a hidden pass is refused.
  A stroke is `{ points: [[x, y, pressure?, turn?], ...], width, color: "#rrggbb", tool?, side?, streaks?: ["#rrggbb"], streakAmount?, load?, body?, smear?, attack?, release?, blend?, wash?, dip? }`
  in artboard units. `tool` is round (the default, splays as it presses), flat (square, even edges), filbert (rounded
  end) or knife (a palette knife: flat slabs with hard edges, drags the paint under it). `load` is how much paint the
  brush carries (0.3 dry brush, 1 loaded, 2 heavy), `body` how thick the paint is (0.2 thin and smooth, 0.6 normal, 1.5
  impasto that stands up in ridges), `side` a second colour loaded on one side of the brush, `streaks` other colours
  some bristles carry, `smear` (0..1) how hard it drags the wet paint under it, and `attack` and `release` how much of
  the stroke the brush takes to land and to lift (each stroke varies them a little by itself). A point's `turn` is how
  far the brush is turned from square across the stroke, in degrees (-90 to 90): a flat on its edge (80) draws a thin
  line, and changing turn along a stroke makes a ribbon that narrows and widens. The brush is a real one:
  the paint left in it stays for its next stroke (one brush per tool and size), so strokes get dirty from what they
  touched. `wash: true` cleans it first, `dip: false` paints with only what's left in it (no `color` needed), and
  `blend: true` is a clean, dry brush that only drags and smooths what's there. Up to 200 strokes an op; send a few at
  a time in `gdocs design stream` so the painting can be watched. Painting needs the design open in the app (the GPU
  paints it); with it closed the op is refused. Before painting a picture, read `gdocs painting`: how to design the
  colour from one light, choose each stroke for its job, and the settings for each kind of touch.
- `compact { artboard?, ids, fingerprint }` -> `{ removed, groups, skipped }` removes layers nothing shows of, and the
  plain groups that leaves empty, as one undo step. `fingerprint` is the artboard's hash as the scan saw it: a
  different one is refused with nothing changed. An id that's gone, or no longer plain and visible, is skipped and kept.
  Don't build this op by hand: run `gdocs design compact <file> [--layer <group>] [--dry-run]`, which finds the hidden
  layers, checks the drawing stays pixel-identical and reports what it saved. It needs the app running.
- `align { layers, edge: "left" | "center" | "right" | "top" | "middle" | "bottom", to?: "selection" | "artboard", together?: boolean }` -> `{ ids }`
  (with `to: "artboard"` and `together`, the layers move as one block, centered or edged by their combined box;
  otherwise `together` is ignored)
- `distribute { layers, axis: "x" | "y" }` -> `{ ids }` (3 or more layers, equal gaps)
- `flip { layers, axis: "x" | "y" }` -> `{ ids, note? }` mirrors layers in place inside their drawn frame: x
  flips them horizontally, y vertically. Each one's scaleX (or scaleY) and rotation are negated and it moves to its
  mirrored place, so flipping again puts it back. A layer in a rotated group flips along the group's axes. Connectors
  follow their ends, so they're left out (noted); only connectors is refused. `read` flags a layer "flipped
  horizontally" or "flipped vertically"
- `pasteStyle { layers, from?, style? }` -> `{ ids }` gives layers the look of `from` (a layer on the artboard) or of
  `style` (props): fill, stroke, strokeWidth, dash, strokeAlign, cap, join, arrow (a closed path takes only "none",
  which clears one; a connector takes end, both or none, so a line's "none" takes a connector's arrowhead off and a
  line's "start" leaves the connector's as it was; a connector's "end" gives a line an end arrow), brush (paths), opacity, blend, shadows, blur, radius, and
  for text font, size, weight, italic, letterSpacing, lineHeight, underline, strike and caps (a text's color is its fill). Pasting
  a plain path's style clears the target's brush and pressure. A resolved style can carry the brush definition as `brushDef`.
  For text, letterSpacing, underline, strike and caps are always copied (off when it sets none) but lineHeight only when its text sets one, so text without
  one keeps its own. Each layer takes only what its type has, so a radius never reaches an ellipse, and layers that
  take none of it are left out ("None of these layers take that style." when none do). Give one of `from` or
  `style`
- `textPath { layer, text?, keep? }` -> `{ id }` puts text along the outline of a rect, ellipse or path, as a new text
  layer just above it with its box, rotation and scale, in Arial 24 px, centered. A rect's or ellipse's outline starts
  at the middle of its bottom and runs clockwise, so centered text sits on top of it, upright; a path's is its first
  subpath as drawn. Set align to left and give `onPath` an offset to start the text elsewhere. The text is `text`, or
  "Text along a path". It stays text
  you can edit, and `onPath` changes it later. The shape goes unless `keep`. Anything else is refused ("Text goes along
  a rectangle, an ellipse or a path."). `read` flags it "along a path"
- `duplicate { layer, dx?, dy? }` -> `{ ids }`
- `artboard { action: "add" | "resize" | "rename" | "delete", name?, size?, orientation? }` -> `{ id }`; size is a preset
  from the shared size catalog (src/shared/pageSizes.ts, `gdocs sizes --for design`: instagram, portrait, story,
  linkedin, x, facebook, pinterest, youtube, logo, letter, a4 and the other paper, business-card, postcard, flyer,
  poster-18x24, poster-24x36, hd, 4k, desktop, tablet, phone, slide-16x9, slide-4x3), `"<w>x<h>"` in px, `"<w>x<h><unit>"`
  (6x9in, 210x297mm; 96 px per inch) or `{ width, height }` in px, at most 8192 px per side. `orientation`
  ("portrait" | "landscape") turns it; on resize, alone, it turns the artboard.
  `artboard { action: "background", background }` -> `{ id }`: `#rrggbb`, `style:<name>`, a gradient, or `none` for a
  transparent artboard (an exported PNG is see-through there).
  An artboard with a `link` is kept the same as one in another design by the app; edit either with the ordinary ops
- `guide { action: "add", axis: "x" | "y", at }` -> `{ index }`, `{ action: "move", index, at }` -> `{ index }`,
  `{ action: "remove", index }` -> `{ index }`, `{ action: "clear" }`: the artboard's ruler guides, at most 1,000. x is a
  vertical line `at` px from the left, y a horizontal one `at` px down; `at` is rounded to 0.01. They're numbered from
  0 in the order they were added (`read` lists them in `artboards` as `guides`, and the text artboard line ends with
  ", 3 guides"). Guides help the person line things up on the canvas; nothing else draws them, not even an export
- `grid { size?, columns?, rows?, color?, none? }` -> `{ grid }`: the artboard's layout grid, merged over the one it
  has. `size` (1 to 1,000) draws square lines that far apart; `columns` and `rows` are `{ count, gutter?, margin? }` or
  "count,gutter,margin" (count 1 to 1,000, gutter and margin in px), sharing what's left between the margins equally;
  `color` is the tint (`#ff00001a` when left out). null takes one part away. `none: true`, given on its own, takes the
  whole grid away and returns `{}`. A grid that comes out as it was, like a guide moved to where it is, records no
  step. The artboard line ends with ", 8 px grid" or ", grid 12 columns". Like guides, it shows only on the canvas
- `animate { layers, start?, end?, in?, out?, inLength?, outLength?, keys?, removeKeys?, text?, clear? }` -> `{ ids }`.
  `clear: true` clears each layer's timing before the rest of the patch. Times and lengths are in seconds. Use null to
  remove a start or end. Start must be at or before end. Entrance and exit effects are fade, rise, drop, slide-left,
  slide-right or pop. Use "none" to remove one. Lengths default to 0.5 seconds. `keys` contains `{ prop, at, value, ease? }`
  entries for x, y, scale, rotation, opacity or fill. Fill values are hex colors. A key at the same time replaces the
  existing one. Apply `removeKeys: [{ prop, at }]` first, matching a key within 0.001 seconds. Connectors take fade and
  opacity keys. Text layers take `text: { effect, by, stagger?, length?, hold? }`, or `text: "none"`. The effect is
  typewriter, fade, rise, pop or word-swap. Units are word, letter or line. `hold` sets the time per word for word swap.
  The first animate op enables the artboard's timeline.
- `timeline { duration?, fps?, loop?, none? }` -> `{ animation }`. A new timeline starts at 3 seconds or the latest
  layer end or keyframe if later, up to 600 seconds, at 30 fps with looping on. Duration accepts 0.1 to 600 seconds
  and fps accepts whole numbers from 1 to 60. Omitted fields keep their current values. `none: true`, given on its
  own, turns off the timeline, preserves layer timing and returns `{}`. `read` shows timeline settings and layer timing.
- `settings { textAsOutlines: true | false }` -> `{ textAsOutlines }`: whether SVG exports draw text as outlines
  (designs made from the logo preset start with it on). Saved in the design, one undo step; the same value again
  records no step. Inserts into documents always draw text as outlines, and a PDF embeds its fonts either way. `gdocs design settings <file>
  --text-as-outlines on|off`
- `settings { boardRows: [4] | [1, 5] | null }` -> `{ boardRows }`: how many artboards the editor shows in each row, the
  last number repeating; null lets the window decide. Only the view changes. `gdocs op <file>` sends it.
- `style { color?: "Name=#hex" | { name, color }, text?: { name, run: { font, size } }, remove?: name, rename?: { from, to }, ids?: true }` -> `{ colors, text }`.
  A rename updates every reference. New styles get permanent IDs, and `ids: true` fills in older styles' IDs in one undo step.
- `kit { action: 'list' }` -> `{ colors, text, components, found }` lists the project kit's items without changing the design.
  `kit { action: 'link', kind: 'color' | 'component', name }` -> `{ ref }` saves a linked copy. A color's ref is its
  `kit/<name>` style name and a component's ref is its local ID.
  `kit { action: 'place', component: name, x?, y?, artboard? }` -> `{ id }` places an instance.
  `kit { action: 'detach', name, kind? }` -> `{ name }` turns a linked copy into an editable local item. Give `kind`
  when a color and a component share the name.
  `style:<name>` and a component's ordinary name use the design's own item first, then the kit.
  Use `style:kit/<name>` or `component: 'kit/<name>'` to request the kit's item explicitly.
  `gdocs design kit <file>` marks the project's kit, `--list` lists it from any design, and `--off` clears the mark.
- `svg { svg, name?, asOne?, parent?, index?, x?, y? }` -> `{ id, removed, kept }` imports SVG as a group after cleaning
  it (`removed` says what went). A clip path that covers everything it clips is dropped. `asOne: true` places all of it
  as one SVG layer the size of its view box instead, for SVG too big to turn into layers ("This SVG is too large to
  convert."); it keeps the import limits of 5 MB and 50,000 elements. `svg { get: layer | true }` -> `{ svg }`
- `diagram { name?, spec | text }` -> `{ id, nodes, links, containers, note? }` lays a diagram out for you. `text` has one
  item per line: `node <id>: <label> [in <box>] [icon <name>]`, `box <id>: <label> [in <box>]`,
  `<from> -> <to> [: <label>]`, `diagram <name>` and `direction right|down|left|up`. `spec` is `{ name, direction?,
  spacing?, nodes: [{ id, label, in?, icon? }], links: [{ from, to, label? }], containers?: [{ id, label, in? }] }`.
  `nodes` and `containers` map spec ids to layer ids. The same name again redraws that diagram. An icon is one of the
  built-in Lucide icons `icons` lists; any other name fails and lists some. In lines, a node's last two words
  "icon <word>" always name an icon, so a label that ends that way needs `spec`. A node with an icon is 36 px wider and draws
  the "Diagram node with icon" component, its icon set by its override of the Icon path's `d`. A layout that takes over
  30 seconds is stopped ("Laying out this diagram took over 30 seconds, so it was stopped.")
- `icons` -> `{ icons }`: the names of the icons a diagram node can show (`gdocs design icons`)
- `tidy { diagram?, unpin? }` -> the same: lays a diagram out again around nodes moved by hand (`unpin` moves them too)
- `apply { ops }` -> `{ results }`: up to 1,000 ops in order as one step; the first failure stops it with
  "op <n>: <message>" and changes nothing

## comments (any kind; through `gdocs comments | comment | reply | resolve | listen | comment-image`)
Threads are `{ id, author, by: "user" | "agent", text, quote?, before?, resolved?, replies: [...] }`. `quote` is the text the
thread is about and `before` the words just before it, telling it from the same words elsewhere. The person can drag
a comment's ends to cover other words, which changes `quote` without an event: read it from the thread when you act. `gdocs listen <file>` streams
the person's events as JSON lines with `--json`: `comment`, `reply`, `resolved`, `deleted`, and `edit` (`{ line, removed[], added[] }`).
Comments and replies with screenshots include `images: [{ id, type, size }]`. Save a screenshot separately with
`gdocs comment-image <file> <screenshot-id> --out <path>`.
In a design the person can draw on an artboard to show what a comment is about: `anchor.marks` holds the strokes (lists of
[x, y] points in artboard px) and the thread's screenshot shows the artboard with them on it. They aren't in the design.

## pdf
Pages are 1-based. Coordinates in points from the top-left of the page.
- `info` -> `{ pages, sizes: [{ w, h }] }`
- `read { pages?: "1-3", format?: "text" | "json" }` -> `{ content }` page texts
- `annotate { edits: PdfEdit[] }` applies PdfEdits (text, highlight, rect, ink, image)
- `rotate { pages, degrees }`, `deletePages { pages }`, `movePage { page, to }`
- `merge { files: string[] }` appends other PDFs (offline / CLI)
- `write` is not supported for PDFs
