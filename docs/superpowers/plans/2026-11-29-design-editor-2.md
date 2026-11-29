# Design editor 2: drawing and layer controls, animation and the brand kit (Implementation Plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Release 2 of the design editor: Matt's drawing and layer controls (pen nib icon, align to the artboard, point
editing he can find, a freehand pencil with vector brushes, a layers toolbar and menu, soft masks, easier multiple
selection), then the animation timeline with GIF and MP4 export, then the project brand kit.

**Architecture:** Nothing new draws a design: brushed strokes, soft masks, animation frames, GIFs and MP4s all come
from `designToSvg`, which gains a time (`RenderOptions.seconds`, already there) that it now honours with motion and text
effects. Every format addition is an optional key on an object kind 0.2.0 already has. Every gesture is one
`applyDesignOp` op. Pure math lives in small shared modules with node tests (`brush.ts`, `fit.ts`, `animate.ts`,
`kit.ts`, `gif.ts`, `mp4.ts`). Video is rendered and encoded in the hidden look window, frame by frame, from a snapshot
of the design (the same payload `gdocs look` uses). The brand kit is kept as copies inside each design (colors and
components named `kit/<name>`), refreshed from the live kit, so the renderer and older builds need no kit code.

**Tech Stack:** TypeScript, React 19, Electron 45 (Chromium WebCodecs `VideoEncoder`), electron-vite, `gifenc` 1.0.3
(new, MIT, pure JS, no eval: checked), `mp4-muxer` 5.2.2 (new, MIT, no eval: checked; deprecated in favour of
Mediabunny, but small, stable and enough for one H.264 track), JSZip, `@pdf-lib/fontkit`, paper 0.12.18, node:test.

**Spec:** docs/superpowers/specs/2026-11-25-design-editor-design.md. Binding decisions: the 1a plan and rulings
(docs/superpowers/plans/2026-11-25-design-editor-1a.md, -1a-rulings.md), the 1b plan with Amendment 1 and R1 to R28
(docs/superpowers/plans/2026-11-27-design-editor-1b.md) and the 1b rulings 1 to 29 (-1b-rulings.md). Not reopened here
except where a ruling below says so.

**Starts from:** main at d947c36 (0.3.0), on branch design-editor-2.

**Left out on purpose:**
- Painting (brush and eraser on painted layers): release 3. The pencil here makes vector paths, not painted layers.
- A "record keyframes" mode where moving a layer on the canvas at the playhead writes a keyframe. Keyframe values are
  set in the panel and by agents; canvas drags always change the layer itself. It's one more gesture mode with its
  own undo rules, and nothing in the spec asks for it.
- SVG, PNG and PDF exports at a chosen time, and animated SVG. Static exports draw the layers at rest. `gdocs look --at`
  covers checking a moment.
- An audio track (spec non-goal). MP4 has no loop flag; social apps loop video themselves.
- Raster textured brushes and multi-color art brushes: every brush stays one vector outline in one paint.
- Making a brush from the selection in the app. Brushes come built in, imported from a file, or from an agent.
- Kit text styles as live links: they apply by copy, as a design's own text styles do (R67; confirmed by Matt).
- Bundling ffmpeg. An ffmpeg the user installed is an optional MP4 fallback (R68, Task 35a); none ships with the app.
- Alt-drag duplicate. Alt-drag stays unassigned for it (R45); building it is for a later release.
- The 1b "Left for later" list stays left, except what Tasks 13 and 14 cover (entering groups gets a breadcrumb).

## Rulings made while writing this plan

Spec silent, two readings possible, or Matt's late additions needing a decision. Numbered after 1b's R28.

**Drawing and layer controls**
- R29. The pen tool's icon becomes Lucide's `pen-tool` nib (its markup is already in `src/shared/design/icons.ts` as
  `ICONS['pen-tool']`). The pencil glyph the pen used moves to the new pencil tool.
- R30. Align to: the panel's Align row gets a two-way switch, Selection or Artboard. With one layer it shows Artboard
  and can't change (aligning one layer to itself does nothing). With several it starts at Selection and is kept for the
  session. Artboard with several layers moves them together as one block (their combined bounds are aligned, their
  arrangement kept), which is how you center several layers on the page (confirmed by Matt: they move as one block and their combined box
  is centered); the op gains `together: true` for this and
  agents keep today's per-layer behaviour without it. Alt+H centers horizontally (edge `center`) and Alt+V centers
  vertically (edge `middle`), following the switch. Both checked free: DesignEditor's plain-key branch skips every key
  with Alt, its Ctrl+Alt branch needs Ctrl, App.tsx handles only Ctrl combinations, and the window has a hidden title
  bar with no native menu to take Alt.
- R31. Point editing: a click on a segment (within 6 screen px, not on an anchor or handle) adds an anchor there by
  splitting the curve exactly (de Casteljau), so the shape doesn't change. A double-click or Alt-click on an anchor
  switches it between corner (no handles) and smooth (handles along the line from its previous to its next anchor, each
  a third of the distance to that neighbour). While editing, a hint bar reads: "Drag points and handles. Click a line to
  add a point. Double-click a point to make it smooth or a corner. Delete removes a point. Esc when done."
- R32. Convert to path partly reverses 1b R3: Object > Convert to path (and a panel button) turns rects (radii baked
  in), ellipses, polygons and stars (the `shape` key dropped) and lines (a two-point path, `arrow` kept) into `path`
  layers in place: same id, name, box, rotation, scale, style and timing; `radius`, `radii` and `shape` removed. Text,
  groups, instances, images, connectors and svg layers are refused. A double-click on a rect still doesn't convert;
  the panel's "Edit points" on a convertible shape converts it (one undo step) and starts editing.
- R33. Pencil: tool key N (confirmed by Matt; checked free: no plain n in DesignEditor or App; App's Ctrl+N needs Ctrl). The stroke's
  points (coalesced pointer events) are fitted with cubic curves (Schneider's method) within a tolerance set by the
  Smoothing choice: Low 1, Medium 2.5 (default), High 5 screen px. A stroke shorter than 3 screen px adds nothing. Pen
  pressure is kept only when `pointerType` is `pen` and the brush uses pressure; a mouse never writes `pressure`.
- R34. Brushes live on `path` layers only: `brush?: string` (the id of one of the design's brushes) and `pressure?:
  number[]` (0 to 1, evenly spaced along the path's length, at most 256). The definitions are `Design.brushes?:
  BrushDef[]`; a built-in brush is copied into the design the first time it's used, under its own id, so a file draws
  the same everywhere and later builds can't change it. A brushed path is drawn as one filled outline in its stroke's
  paint, `strokeWidth` wide at its widest; `dash`, `cap`, `join`, `strokeAlign` and `arrow` don't apply to it (the panel
  greys them). An older build draws it as its plain stroke and keeps both keys.
- R35. Brush kinds: `taper` (narrows toward the ends), `calligraphic` (a flat nib at an angle), `art` (a vector shape
  stretched once along the path) and `pattern` (a vector tile repeated along it; this is the "textured" brush). The
  plain smooth line is no brush. Built-ins: Taper, Pressure taper, Calligraphy, Marker (calligraphic, round), Ribbon
  (art) and Dry brush (pattern).
- R36. Brushes from outside: two formats, SVG plus `.gbrush` (confirmed by Matt). An SVG file is an art brush (cleaned with `importSvg`'s rules; every filled
  shape becomes one compound path; drawn in the stroke's one color); `--pattern` makes it a pattern brush. A `.gbrush`
  file is gauzzaDocs' own JSON (`{ "format": 1, "brushes": BrushDef[] }`), for sharing sets. Illustrator brushes aren't
  realistic: they live in `.ai` files as private Illustrator data with no published format. Photoshop `.abr`, Procreate
  `.brushset` and Krita `.kpp` are raster stamps, which would break "every brush stays vector". SVG is what people can
  download or draw in any vector tool.
- R37. The app's own brush library is `<GAUZZADOCS_HOME>/brushes/<id>.gbrush`, one brush per file. An older build sharing
  the home folder never lists it.
- R38. A brushed path in a boolean counts as its brush outline; the result is filled with the brush's paint and has no
  stroke. A PDF keeps brushed paths vector. Copy and paste style carries `brush` and its definition across designs.
- R39. A new layer is an empty group named by `nextName` from "Layer" (Layer 1, Layer 2), added in front, and entered
  (the selection's scope), so what's drawn next goes in it. Drawing with exactly one plain group selected (not an
  instance, not masked) adds the shape into that group, in front. Ctrl+Shift+N makes a new layer and Ctrl+J duplicates
  in place: the copy sits exactly on top of the original (Matt's ruling, as in Photoshop), directly above it in the
  stack, selected. Ctrl+D keeps its offset (`COPY_OFFSET`). Both run the one `duplicate` op, which already gives no
  offset when `dx` and `dy` are left out. Checked free: App.tsx takes Ctrl+N only without Shift, nothing takes Ctrl+J or Ctrl+Shift+N, and
  Electron's default menu has neither.
- R40. Arrange: Ctrl+] bring forward, Ctrl+[ send backward, Ctrl+Shift+] bring to front, Ctrl+Shift+[ send to back,
  matched by `e.code` BracketRight and BracketLeft (Shift makes them braces on most layouts). Checked free in the design
  editor (DocEditor's Ctrl+[ and Ctrl+] only run in a document tab). They use the existing `move` op (`to: forward |
  backward | front | back`), so no new op is needed. Object menu gets the four items.
- R41. A row's right-click menu uses the shell's `ContextMenu` (src/renderer/src/shell/Projects.tsx). Right-clicking a
  row that isn't selected selects it first.
- R42. The Layers panel's opacity and blend controls at its top act on every selected layer as one `apply`.
- R43. Masks in the Layers panel: a masked group's row shows a mask icon; expanded, its mask (the bottom child) is shown
  first with a clip icon and the clipped layers after it, indented one step further. Only the display order changes.
  Rows can't be dropped below the mask (that would change which layer masks); Use as mask changes it.
- R44. Soft masks: `maskMode?: 'luminance' | 'alpha'` and `maskInvert?: boolean` on a group with `clip: true`. Left out
  is today's clip. Drawn with an SVG `<mask>` in luminance mode only; alpha mode turns the mask's colors white through a
  filter first, and invert goes through a filter too, so every SVG reader that knows `<mask>` draws the same (no
  `mask-type`). Ids come from `nextId` (so `idPrefix` applies). An older build draws a hard clip and keeps both keys.
  Invert applies to soft masks only. A PDF draws a soft-masked group as a 300 dpi picture, like effects. Booleans and
  outlines ignore masks of every kind, as they do today. `unmask` removes both keys.
- R45. Multiple selection: a drag that starts on a layer with Ctrl and Shift both held draws a marquee instead of
  moving it (Matt's ruling; not Alt, so Alt-drag stays free for duplicate, as in Figma and Illustrator), and a drag
  that starts on a locked layer always draws a marquee (locked layers never move). How Ctrl+Shift at the press is read:
  the select tool's press handler reads the modifiers once, at the press (Meta counts as Ctrl, as it does there
  today). Today Ctrl or Shift alone on a layer means toggle it in the selection and never starts a move, so a move
  drag always starts with neither held; Ctrl's "skip snapping" (read on each pointer move of a move drag) and Shift's
  "constrain" (resize, rotate and shape drawing) aren't read at a press, and the marquee reads no modifier after it
  starts. So both held on a layer at the press is a combination nothing else uses. Ctrl+Shift on a layer starts a
  marquee session that turns into a marquee after the 3 px every drag waits for; released before that it's a click and
  toggles the layer, as Ctrl-click and Shift-click do now, so nothing is lost. On empty canvas Ctrl, Shift or both
  start a marquee as today. Keys pressed after the press change nothing. Checked: no binding in Canvas.tsx,
  DesignEditor.tsx or App.tsx reads Ctrl and Shift together on a pointer press (the Ctrl+Shift shortcuts are keyboard
  only: N, G, A and the brackets), and Alt is read by no press (the point drag reads it for the handle mirror). Each
  selected layer gets a 1 px outline in the selection color through its own matrix, and the combined frame keeps its
  handles. Entering a group shows a breadcrumb above the canvas ("Artboard > Group > Inner group", each part a button
  that leaves to there); Escape already leaves one level (`escape` in DesignEditor). A Select menu holds Select all
  (Ctrl+A), Deselect (Ctrl+Shift+A, checked free; confirmed by Matt), Select same fill and Select same stroke.

**Animation**
- R46. Format (all optional keys on `timing`, a kind 0.2.0 has): `in` and `out` stay effect names as text (0.2.0 checks
  that type). New keys: `inLength` and `outLength` (seconds, default 0.5), `tracks` (a list, as 0.2.0 checks) of
  `{ prop, keys: [{ at, value, ease? }] }`, and `text` (a text effect object). Reading keeps an effect name it doesn't
  know (drawn as no effect), so a later release can add effects.
- R47. Keyframes are offsets from the layer as it stands, so moving or grouping a layer keeps its motion: `x` and `y`
  add px, `scale` multiplies (about the box center), `rotation` adds degrees, `opacity` multiplies the layer's own
  (0 to 1), `fill` is a color that replaces the fill (a text layer's runs too, as a fill override does). Key times are
  seconds on the artboard's timeline. Before the first key the first value holds; after the last, the last.
  `ease` is how a key moves to the next: `linear`, `in`, `out`, `in-out` (cubic, the default) or `step`.
- R48. Entrance and exit effects: `fade`, `rise`, `drop`, `slide-left`, `slide-right`, `pop`. Rise, drop and slides move
  8% of the artboard's shorter side; pop scales from 0.6 with a small overshoot (back-out). An entrance runs from the
  layer's start (0 if none) for `inLength`; an exit ends at its end (the artboard's duration if none) after `outLength`.
- R49. Text effects: `{ by: 'word' | 'letter' | 'line', effect: 'typewriter' | 'fade' | 'rise' | 'pop' | 'word-swap',
  stagger?, length?, hold? }`. Unit i starts at the layer's start plus i times `stagger` (defaults: letter 0.05, word
  0.12, line 0.25 s) and takes `length` (default 0.4 s; typewriter shows each unit at once). Word swap shows one word at
  a time in place, scaled to fit the box and centered in it, each held `hold` seconds (default 0.8); the last word
  stays. Text effects draw only in raster mode with a time (frames, `look --at`, the timeline); live SVG text never
  splits.
- R50. An artboard is animated when it has `animation`. The first `animate` op on an artboard without one adds
  `{ duration: max(3, the latest end or key), fps: 30, loop: true }`. Duration is at most 600 s (reading cuts past it
  with a note, `timeline` refuses), so a video is at most 36,000 frames.
- R51. Static drawing (canvas at rest, thumbnails, SVG, PNG, PDF, insert) passes no time and shows every layer at rest:
  no effect, no keyframe. The editor's timeline holds a time or none (at rest); only a time set by the playhead draws
  motion. Hit tests and handles always use the layer at rest.
- R52. Connectors take only opacity motion (tracks other than opacity and in/out effects other than fade are refused on
  a connector) and don't follow ends that move in time. Keeps connector routing a static computation.
- R53. Video is rendered and encoded in the hidden look window: the design (the open tab's snapshot, unsaved changes
  and all, or the file) goes there once, as for `gdocs look`, and each frame is drawn by `designToSvg` (raster mode, its
  time), put on a canvas and handed to the encoder before the next is drawn. Not main (no WebCodecs, and it must stay
  responsive), not the worker (it runs file jobs, and has no canvas), and no ffmpeg bundled (size and licensing; an ffmpeg the user
  installed is the optional fallback of R68).
  Both libraries load with a dynamic `import()` on first use and don't eval, so the window's CSP is untouched.
- R54. GIF: one global palette of up to 255 colors (plus one transparent index when the artboard has no background),
  built from up to 8 frames spread over the animation, then every frame dithered to it (Floyd-Steinberg, serpentine).
  Without a background, a pixel under 50% alpha is transparent and the rest are composited over the matte (default
  `#ffffff`, `--matte`). Frame rate 25 by default, at most 50 (`--fps`); frame delays are whole hundredths of a second
  with the rounding carried, so 30 fps alternates 3 and 4. Loops forever when the artboard loops, else plays once. At
  most 4096 px a side.
- R55. MP4: H.264 through WebCodecs, codec strings tried in order `avc1.640033`, `avc1.4d0033`, `avc1.42e033`; none
  supported (and no ffmpeg, R68) fails with `NO_MP4`, exactly "This PC can't make MP4 video. Export a GIF instead, or
  add ffmpeg to make MP4 here.", followed in the CLI and in the app's error by "How to add ffmpeg:" and
  `FFMPEG_HELP_URL`. The artboard's fps; size even (rounded
  down) with the long side at most 3840 px (scaled down, with a note); bitrate width x height x fps x 0.1 bps, within
  1 to 50 Mbps; a keyframe every 2 s; flattened onto the background, or white (spec).
- R56. Timeline drags (a layer's bar, a keyframe) are sessions: they preview through the op's own code (`applyAnimate`)
  and commit one `animate` op on release, cancel on Escape or pointercancel, and end through the editor's flush (1b
  Ruling 8) by hanging on `texts.onEnd` as the guide and point drags do.

- R68. Optional ffmpeg for MP4 (Matt's ruling), kept small. Nothing is bundled. The app looks for an ffmpeg the user
  installed: the path set in Settings (`ffmpegPath`, empty by default) when it exists, else `ffmpeg` on PATH. It's used
  only when WebCodecs can't do H.264 (`pickCodec` is null); a PC that can do H.264 never runs it. Running ffmpeg
  happens in main (`execFile`, no shell, an argument list, a timeout), never in the renderer and never in the look
  window. The look window still draws each frame, as R53 says, and hands each one to main as PNG bytes, one at a time;
  main writes them to a temp folder (`frame-000001.png`, ...), runs ffmpeg on the folder, reads the .mp4, and deletes
  the folder whether it worked or not (memory stays one frame, R53). No ffmpeg found, or it fails: the MP4 export
  fails with `NO_MP4` (R55), which suggests GIF and links to the short instructions in the README ("Optional ffmpeg
  for MP4": install it, restart gauzzaDocs, or set its path in Settings). GIF export never looks for it.

**Brand kit**
- R57. The kit is marked per project: `Project.kit?: { id: string; path: string }` in projects.json (the design id and
  its last path). Older builds keep the key: their `write` spreads each project object as read. Nothing is written into
  the project folder.
- R58. Copies live in the design as ordinary items named `kit/<name>`: a color style in `styles.colors` and a component
  in `components`. Layers refer to them as they do to any style or component (`{ type: 'style', ref: 'kit/Brand' }`,
  `component: <local id>`). So `designToSvg` and older builds draw kit items from the copies with no kit code. This is
  the spec's "copy of the item as last seen"; the reserved `kit.items[].copy` isn't used (kept if a file has it).
- R59. `design.kit` is the list of links: `{ kitId, items: KitItem[] }` with `KitItem = { itemId, name, kind: 'color' |
  'component', local?: string, ids?: Record<string, string> }`: `name` is the kit name the copy carries after `kit/`,
  `local` a component copy's id in this design, `ids` the inner layer ids that had to be renamed because the design
  already used them (kit id to local id).
- R60. Color and text styles gain `id?: string`, a permanent id: the `style` op gives every new style one, and marking a
  kit runs `style { ids: true }` on it (one undo step, "gave styles ids"), so kit colors can be renamed without losing
  their links. A color without an id is linked by its name.
- R61. Linking a component brings everything it uses: color styles it names become `kit/` links, components its
  instances use are linked too (their ids remapped to the local copies), and the assets it needs (pictures, packed
  fonts) are copied into the design.
- R62. "Draws from the live kit" is done by refreshing the copies from it: when a design opens in the app, when the kit
  is saved in the app (main tells the window), when a design tab comes back to the front and the kit file's mtime has
  moved, and before every offline op. A refresh isn't an undo step and doesn't mark the tab changed; it's saved with
  the next save, and opening a design never writes it or adds a version (as 1b R7). After undo and redo the editor
  refreshes again from the kit it holds, so undo never brings back an old copy.
- R63. A kit item renamed in the kit renames its copy and every reference to it on refresh (through the existing
  style rename code). An item gone from the kit keeps its copy and is noted. With no kit found: "Brand kit not found:
  using saved copies" (spec copy).
- R64. Own wins: when an agent or the panel names a color or component without `kit/`, the design's own item of that
  name is used; only when there's none is the kit's item of that name linked and used. `kit/<name>` always means the
  kit's.
- R65. Kit copies are read only to the `style` and `component` ops ("kit/Brand comes from the brand kit. Detach it to
  change it here."). Detach turns the copy into an own item named `<name>` (or `<name> 2` when taken), rewrites the
  references and drops the link: one undo step.
- R66. Finding the kit: the stored path if the file there has the kit's id, else a breadth-first scan of the project
  folder (skipping `IGNORED` and dot folders, at most 20,000 folders and 2,000 designs) reading only each design.json's
  id; the first match is used and becomes the stored path.
- R67. Kit text styles are listed in the panel when the kit is found and apply by copy (font, size, weight), as a
  design's own text styles do; they're never linked (confirmed by Matt).

## Global Constraints

- One renderer: `designToSvg(design, artboardId, opts)` draws everything: canvas, timeline previews, `gdocs look`,
  thumbnails, SVG, PNG, PDF, every GIF and MP4 frame, brushed strokes and soft masks. New behaviour extends it; nothing
  else turns a design into SVG or pixels.
- Format additions are optional keys only (R15), on object kinds 0.2.0 already has, never a new layer type or a new type
  for an existing key. Reading never repairs something ops can write; every rule reading enforces is also enforced by
  `writeProps` (or the op that writes the key). New list bounds go in `pastLimit` and are cut by reading with a note,
  ops refusing in reading's words. Every new key joins `NEW_KEYS` in test/design-format.test.ts, never the 0.2.0
  fixture. A design without the new keys reads, draws and saves exactly as before.
- Every gesture goes through `applyDesignOp`, one undo step each. Previews use the op's own code. A cancel (Escape,
  pointercancel, lost focus) changes nothing. Any session under way (a timeline drag, a keyframe drag, a pencil stroke,
  a point drag) ends through the editor handle's `flush()` (1b Ruling 8).
- Older builds share `GAUZZADOCS_HOME`: release 2 doesn't change the version history store or its parts folder (1b
  Ruling 3); kit refreshes save through the normal save; projects.json and the brushes folder must survive an older
  build's writes.
- The window's CSP has no `unsafe-eval`. `gifenc` and `mp4-muxer` load lazily with `import()` in the look window only,
  and don't eval. WebCodecs is the MP4 encoder (R53, R55).
- Agents: every new property and op gets an op (or `set`/`add` props), a CLI surface (`--props` counts for a property),
  a line in src/shared/ops.md, text in src/core/agentSkills.ts and a phrase in src/shared/history/describe.ts for each
  new op.
- A UI for every per-item format feature: whatever an op can set on one layer, run or artboard, the app can set too.
- New shortcuts are checked free in DesignEditor.tsx and App.tsx before they're assigned, matched by `e.code` where a
  layout or Shift changes the character, and handled only after `typing()` and `here`. Edit, Insert, Object and Select
  menu items go through `ending` (Ruling 8).
- PNG, PDF, GIF, MP4, `gdocs look` and thumbnails need the app: without it they fail with `RENDER_NEEDS_APP` ("Start
  gauzzaDocs to render designs. Editing and SVG export work without it.").
- Memory: video renders one frame at a time; nothing holds every frame. Artboards stay at most 8192 px a side.
- Copy in UI, CLI, skill text and README: plain sentence case, ASCII only, contractions, no em dashes, no dashes as
  punctuation, no Oxford commas, no invented facts. The README speaks in the first person.
- Tests: node:test, `node scripts/test.mjs <names>`. The runner gives every run a temp `GAUZZADOCS_HOME`. CI runs on
  ubuntu: tests needing Windows fonts or WebCodecs skip when missing. Test font: Liberation Sans from
  `node_modules/pdfjs-dist/standard_fonts/`.
- Manual checks run an isolated instance (temp `GAUZZADOCS_HOME`, its own `--user-data-dir` and
  `--remote-debugging-port`) and stop only that instance by its PID. Never kill every electron.exe or touch the
  installed app. Implementers often skip manual checks, so dedicated manual passes run after Tasks 14, 23, 39 and 46.

## Review Focus

- A design made by this release opened and saved by 0.3.0, then opened here again: brushes, pressure, soft masks,
  timing tracks and text effects, brushes list, kit links and style ids all come back unchanged. Tests in Tasks 11, 17,
  24 and 41 (each extends the key guard and adds a round trip through the 0.2.0 fixture's keys).
- An entrance fade on a text with a word-by-word rise, inside a rotated group with its own keyframes, at a time halfway
  through: each word sits where the group's turn puts it, nothing is drawn before the layer's start, and at rest (no
  time) the design draws byte for byte as before. Tests in Tasks 25, 26 and 28.
- A pencil stroke with pen pressure on a calligraphic brush that doubles back on itself, then edited by its points and
  converted to SVG and PDF: the outline has no gaps or spikes at the turn, stays one filled path, and moves with the
  edit. Tests in Tasks 18 and 20.
- The brand kit missing (project removed, kit renamed outside the project, kit deleted) while a design uses its colors
  and a component: the design draws the same from its copies, says "Brand kit not found: using saved copies", and
  nothing is unlinked. Tests in Tasks 43 and 44.
- A soft-masked group with a gradient mask exported to SVG and PDF, and drawn with `idPrefix` in two tabs: the mask
  survives `cleanSvg`, ids never collide, and the PDF holds it as a picture with the note. Tests in Tasks 11 and 12.

---

## Part A: drawing and layer controls (Matt's additions)

### Task 1: The pen gets a nib icon

**Files:**
- Modify: `src/renderer/src/design/ToolStrip.tsx`
- Test: `test/design-tools.test.ts`

**Interfaces:**
- Produces, in ToolStrip.tsx: `PEN_ICON` (the string below) and `PENCIL` (the old pen glyph). The `pen` entry renders `ICONS['pen-tool']` from `src/shared/design/icons.ts` (static markup from our
  own generated file) inside the 24x24 svg via `dangerouslySetInnerHTML`. The old pencil path stays in the file as
  `PENCIL` for Task 16.

- [ ] **Step 1: Write the failing test** `the pen tool draws the pen-tool nib`: import `ICONS` and assert
  `ICONS['pen-tool']` is a non-empty string containing `<path`; render-free check that ToolStrip exports
  `PEN_ICON === ICONS['pen-tool']`.
- [ ] **Step 2: Run `node scripts/test.mjs design-tools`.** Expected: FAIL (`PEN_ICON` missing).
- [ ] **Step 3: Implement** `export const PEN_ICON = ICONS['pen-tool']` and `export const PENCIL = <path d="M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z M14 6.5l3.5 3.5" />` in ToolStrip.tsx; the pen button uses PEN_ICON.
- [ ] **Step 4: Run `node scripts/test.mjs design-tools`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): the pen tool shows a pen nib`

### Task 2: Align to the selection or the artboard, and center shortcuts

**Files:**
- Modify: `src/shared/ops/design.ts` (`alignOp`, header comment), `src/cli/design.ts` (`align --together`),
  `src/renderer/src/design/Props.tsx` (Align row), `src/renderer/src/design/DesignEditor.tsx` (keys, `align` handle),
  `src/shared/ops.md`, `src/core/agentSkills.ts`
- Test: `test/design-ops.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Produces:
  - Op `align { layers, edge, to?, together?: boolean }` (R30): with `to: 'artboard'` and `together`, every layer moves
    by the one shift that aligns their combined bounds (`boundsOfLayers`). `together` without `to: 'artboard'` is
    ignored. Diagram nodes moved are pinned as today.
  - CLI `gdocs design align <file> --layers a,b --edge center --to artboard --together`.
  - Props: `onAlign(edge: AlignEdge, to: 'selection' | 'artboard')`; the switch is a two-button segmented control
    labelled "Align to" with "Selection" and "Artboard", left of the six buttons. The heading stays "Align".
  - DesignEditor: Alt+H calls align `center`, Alt+V `middle`, to the switch's current value (the editor keeps it in a
    ref so keys and panel agree); one selected layer always aligns to the artboard.

- [ ] **Step 1: Write the failing tests:**
  - design-ops: rects A (0,0 100x100) and B (200,0 100x100) on a 1000x1000 artboard, `align { edge: 'center', to:
    'artboard', together: true }`: A at x 350, B at x 550 (arrangement kept, block centered); without `together`, both
    at x 450 (today's behaviour, unchanged).
  - design-cli: `design align <file> --layers A,B --edge middle --to artboard --together` moves both by the same dy.
- [ ] **Step 2: Run `node scripts/test.mjs design-ops design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement** the op flag, CLI flag, the switch and the keys (a new branch `!mod && e.altKey &&
  !e.shiftKey && here` for `e.code` KeyH and KeyV). Skill: one line ("to center several layers on the page, use
  `--to artboard --together`"). ops.md: the flag.
- [ ] **Step 4: Run `node scripts/test.mjs design-ops design-cli`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): align to the selection or the artboard, and center shortcuts`

### Task 3: Point editing math: add a point on a line, corner or smooth

**Files:**
- Modify: `src/renderer/src/design/pen.ts`
- Test: `test/design-pen.test.ts`

**Interfaces:**
- Consumes: `Anchor`, `Sub`, `pathSegs`, `isSmooth` (pen.ts).
- Produces, in pen.ts:
  - `nearestSegment(subs: Sub[], pt: Point, tolerance: number): { sub: number; seg: number; t: number; dist: number } |
    null`: `seg` i runs from anchor i to i+1 (the closing segment of a closed sub is the last index); the nearest point
    found by sampling each segment at 64 steps then refining t by 8 bisection steps; null past `tolerance`.
  - `insertAnchor(sub: Sub, seg: number, t: number): Sub`: splits that cubic (a straight segment is a cubic with handles
    on its ends) at t with de Casteljau; the new anchor's handles and its neighbours' facing handles are set from the
    split, so the drawn curve is unchanged.
  - `toggleSmooth(sub: Sub, i: number): Sub` (R31): smooth or a lone handle becomes corner (both handles removed);
    corner becomes smooth, handles along prev to next (an end anchor of an open sub uses its one neighbour), lengths a
    third of the distance to each neighbour.

- [ ] **Step 1: Write the failing tests:**
  - `nearestSegment` of `M0 0L100 0` subs at (50, 4) with tolerance 6 gives seg 0, t 0.5 within 0.01, dist 4; at (50,
    10) gives null.
  - `insertAnchor` on the cubic `M0 0C0 50 100 50 100 0` at t 0.5: 3 anchors, the middle at (50, 37.5) within 0.01, and
    points sampled on the old and new curves at 20 places agree within 0.01.
  - `insertAnchor` on a straight closing segment of a closed triangle keeps it closed with 4 anchors on the same lines.
  - `toggleSmooth` of the corner middle of (0,0), (50,50), (100,0): handles (33.33, 50) and (66.67, 50) within 0.01,
    `isSmooth` true; toggled again: no handles.
- [ ] **Step 2: Run `node scripts/test.mjs design-pen`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-pen`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): add a point on a line, and switch a point between corner and smooth`

### Task 4: Point editing you can find

**Files:**
- Modify: `src/renderer/src/design/Canvas.tsx` (node editing), `src/renderer/src/design/Props.tsx` (Edit points
  button), `src/renderer/src/design/DesignEditor.tsx` (`editPoints` handle), `src/renderer/src/design/design.css`
  (hint bar)
- Test: `test/design-pen.test.ts`

**Interfaces:**
- Consumes: `nearestSegment`, `insertAnchor`, `toggleSmooth` (Task 3); the `toPath` op (Task 5) for convertible shapes;
  `anchorsOf`, `layerPathOf` (pen.ts).
- Produces:
  - `EDIT_POINTS_HINT = "Drag points and handles. Click a line to add a point. Double-click a point to make it smooth or a corner. Delete removes a point. Esc when done."` exported from pen.ts.
  - `pointPress(hitAnchor: boolean, hitHandle: boolean, onSegment: boolean, alt: boolean, double: boolean): 'drag' |
    'toggle' | 'insert' | 'none'` in pen.ts (pure): anchor with alt or double is `toggle`; anchor or handle is `drag`;
    on a segment is `insert`; else `none`.
  - Canvas: while editing points, the hint shows in a bar at the top of the canvas; `insert` commits one `set { d }`
    (with the new box) and selects the new anchor; `toggle` commits one `set { d }`. Each is one undo step.
  - Props: a path layer shows an "Edit points" button (enters node editing as Enter does). A rect, ellipse, line, or a
    path with `shape` shows "Edit points" too, which runs `toPath` then enters editing (R32). Until Task 5 lands, this
    task wires only paths; Task 5 adds the convert branch.

- [ ] **Step 1: Write the failing test** for `pointPress`: (true,false,false,true,false) is `toggle`;
  (true,false,false,false,true) is `toggle`; (true,false,false,false,false) `drag`; (false,true,false,false,false)
  `drag`; (false,false,true,false,false) `insert`; all false `none`; and `EDIT_POINTS_HINT` has no em dash.
- [ ] **Step 2: Run `node scripts/test.mjs design-pen`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Tolerance for `nearestSegment` is `6 / zoom` in the layer's own space (map the pointer
  through the inverse of the layer's matrix first, as node drags do).
- [ ] **Step 4: Run `node scripts/test.mjs design-pen`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): point editing from the panel, with a hint, adding points and corner or smooth`

### Task 5: Convert to path

**Files:**
- Modify: `src/shared/ops/design.ts` (op `toPath`, header comment, `OPS`), `src/cli/design.ts` (`to-path`),
  `src/renderer/src/design/DesignEditor.tsx` (Object > Convert to path), `src/renderer/src/design/Props.tsx` (Edit
  points convert branch), `src/shared/ops.md`, `src/core/agentSkills.ts`, `src/shared/history/describe.ts`
- Test: `test/design-ops.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `shapeSegs` (shapes.ts), `pathToString`, `cornerRadii`.
- Produces: op `toPath { layers }` -> `{ ids }` (R32): each rect, ellipse, line or path with `shape` becomes a path in
  place; refused types throw `OpError('<name> can't become a path: only rectangles, ellipses, lines, polygons and stars can.')`;
  a plain path is skipped with a note "<name> is already a path." Summary "made <names> into paths";
  `describeOps(['toPath'], 'design')` is "Converted to paths". CLI `gdocs design to-path <file> --layers a,b`.

- [ ] **Step 1: Write the failing tests:**
  - design-ops: a 100x50 rect at (10,10) with `radii [10, 0, 0, 0]`, rotation 30, a fill and a shadow becomes a path
    with the same id, box, rotation, fill and shadow, no `radius`, `radii` or `shape`, and its raster `designToSvg`
    output's path data draws the same outline (`outlineOf` before and after, bounds equal within 0.01); an ellipse and
    a star do the same; a line from (0,0) to (100,40) with `arrow: 'end'` gives `d` `M0 0L100 40` and keeps `arrow`; a
    text throws the message; a connector attached to the rect still finds it by id; one undo step with "Converted to
    paths".
  - design-cli: `design to-path <file> --layers Box` then `read` shows Box as `path`.
- [ ] **Step 2: Run `node scripts/test.mjs design-ops design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill and ops.md: `toPath`.
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): convert shapes to paths`

### Task 6: Layers panel: eye and lock you can see, opacity and blend at the top

**Files:**
- Modify: `src/renderer/src/design/Layers.tsx`, `src/renderer/src/design/DesignEditor.tsx` (passes `onSetMany`),
  `src/renderer/src/design/design.css`
- Test: `test/design-layers.test.ts` (new)

**Interfaces:**
- Produces, in a new pure module `src/renderer/src/design/layerRows.ts`:
  - `rowFlags(l: Layer): { eye: 'shown' | 'hover'; lock: 'shown' | 'hover' }`: a hidden layer's eye and a locked
    layer's lock are always shown; otherwise they show on hover.
  - `sharedValue<T>(layers: Layer[], read: (l: Layer) => T): T | 'mixed' | null` (null for no layers).
- Layers panel: a header strip with Opacity (a number field, 0 to 100 %, "Mixed" placeholder when they differ) and a
  Blend select (the 16 modes in sentence case, "Mixed" when they differ), both disabled with nothing selected; each
  change is one `apply` of `set` ops (R42).

- [ ] **Step 1: Write the failing tests:** `rowFlags` of a hidden layer gives eye `shown`, lock `hover`; of a locked one
  lock `shown`; `sharedValue` of two layers at opacity 0.5 gives 0.5, at 0.5 and 1 gives `mixed`, of none null.
- [ ] **Step 2: Run `node scripts/test.mjs design-layers`.** Expected: FAIL.
- [ ] **Step 3: Implement.** The always-shown icons use the same buttons with a class that keeps them visible.
- [ ] **Step 4: Run `node scripts/test.mjs design-layers`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): layers panel shows hidden and locked layers, and sets opacity and blend`

### Task 7: New layer, the layers toolbar and drawing into a layer

**Files:**
- Modify: `src/renderer/src/design/Layers.tsx` (toolbar), `src/renderer/src/design/layerRows.ts`,
  `src/renderer/src/design/DesignEditor.tsx` (keys, `newLayer`, draw target), `src/renderer/src/design/Canvas.tsx`
  (where drawn shapes go), `src/renderer/src/design/design.css`, `src/core/agentSkills.ts`
- Test: `test/design-layers.test.ts`, `test/design-ops.test.ts`

**Interfaces:**
- Consumes: ops `add` (`type: 'group'` makes an empty group, design.ts `addOp`), `group`, `ungroup`, `duplicate`,
  `delete`, `move`.
- Produces:
  - `drawTarget(board: Artboard, sel: { ids: string[]; scope: string | null }): string | null` in layerRows.ts (R39):
    the entered group (`scope`), else the one selected layer when it's a group without `clip`, else null (the artboard).
  - `newLayer()` handle: `add { type: 'group', props: { name: nextName('Layer') } }` in front of the artboard (or the
    entered group), then selects it with `scope` set to it.
  - Toolbar at the panel's bottom, icon buttons with tooltips: "New layer (Ctrl+Shift+N)", "Group (Ctrl+G)", "Ungroup
    (Ctrl+Shift+G)", "Duplicate in place (Ctrl+J)", "Delete", "Move up", "Move down", and "Add mask" (wired in Task 10). Disabled
    when they can't apply (Group needs two siblings, Ungroup a group, the rest a selection).
  - Keys: Ctrl+Shift+N `newLayer`, Ctrl+J `duplicate(true)` (in DesignEditor's `mod && !e.altKey` branch, `key ===
    'j' && !e.shiftKey`, after `here`); Ctrl+D stays `duplicate()` with its offset. The Edit menu gets "Duplicate in
    place" (Ctrl+J) through `ending`, beside "Duplicate" (Ctrl+D).
  - `duplicateOps(ids: string[], inPlace: boolean, offset: number): AgentOp[]` in layerRows.ts (R39): one `duplicate`
    per id, with `dx` and `dy` equal to `offset` (Ctrl+D) or both left out (Ctrl+J). The editor's `duplicate(inPlace?:
    boolean)` handle sends these as one `userOps` call, so one undo step.
  - Drawing tools (shapes, pen, pencil, text) add into `drawTarget(...)` with index at its front.

- [ ] **Step 1: Write the failing tests:**
  - design-ops: `add { type: 'group', props: { name: 'Layer 1' } }` gives an empty group named "Layer 1" that saves and
    reads back unchanged (`designZipBytes` then `readDesignZip`), draws nothing, and a rect added with that `parent`
    lands inside it with the group's box refitted to the rect; `duplicate { layer }` with no `dx` or `dy` gives a
    copy whose box equals the original's exactly (x, y, width, height), directly after it in the same list.
  - design-layers: `duplicateOps(['a', 'b'], true, 10)` is two ops with no `dx` or `dy`; with `false` both carry 10;
    the same ids both times.
  - design-layers: `drawTarget` with scope G gives G; with one plain group selected gives it; with a masked group or an
    instance selected gives null; with two layers selected gives null.
- [ ] **Step 2: Run `node scripts/test.mjs design-layers design-ops`.** Expected: FAIL (if the empty group already
  round trips, only `drawTarget` fails: note it).
- [ ] **Step 3: Implement.** Skill: "a layer is a group; make one with `add --type group --props '{"name":"Layer 1"}'`
  and add into it with `--parent`".
- [ ] **Step 4: Run `node scripts/test.mjs design-layers design-ops`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): new layer, the layers toolbar, and drawing into the chosen layer`

### Task 8: Arrange shortcuts and menu items

**Files:**
- Modify: `src/renderer/src/design/DesignEditor.tsx` (keys, Object menu, `arrange` handle)
- Test: `test/design-layers.test.ts`

**Interfaces:**
- Consumes: op `move { layer, to: 'front' | 'back' | 'forward' | 'backward' }` (exists).
- Produces: `ARRANGE_KEYS: { code: 'BracketRight' | 'BracketLeft'; shift: boolean; to: 'forward' | 'backward' | 'front' |
  'back' }[]` exported from layerRows.ts (R40); `arrange(to)` handle moves every selected layer as one `apply` (front to
  back order kept); Object menu items "Bring forward" (Ctrl+]), "Send backward" (Ctrl+[), "Bring to front"
  (Ctrl+Shift+]), "Send to back" (Ctrl+Shift+[), through `ending`.

- [ ] **Step 1: Write the failing test:** `ARRANGE_KEYS` maps BracketRight without Shift to `forward`, with Shift to
  `front`, BracketLeft to `backward` and `back`; and in design-ops, an `apply` of `move forward` for two adjacent
  layers B, C under D (order A B C D) gives A D B C.
- [ ] **Step 2: Run `node scripts/test.mjs design-layers`.** Expected: FAIL.
- [ ] **Step 3: Implement.** The `apply` order: for forward and front, move the frontmost selected first; for backward
  and back, the backmost first.
- [ ] **Step 4: Run `node scripts/test.mjs design-layers design-ops`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): bring forward and send backward from keys and the Object menu`

### Task 9: A right-click menu on layer rows

**Files:**
- Modify: `src/renderer/src/design/Layers.tsx`, `src/renderer/src/design/layerRows.ts`,
  `src/renderer/src/design/DesignEditor.tsx` (passes the handles)
- Test: `test/design-layers.test.ts`

**Interfaces:**
- Consumes: `ContextMenu` (src/renderer/src/shell/Projects.tsx), `MenuItem` (shell); handles `rename` (starts the row's
  rename), `duplicate`, `remove`, `group`, `ungroup`, `arrange`, `createComponent`, `mask`, `unmask`, and `set` for
  visible and locked.
- Produces: `layerMenu(sel: Layer[], siblings: boolean): { label: string; id: string; enabled: boolean }[]` in
  layerRows.ts, in this order: Rename, Duplicate, Delete, separator, Group, Ungroup, separator, Hide (or Show when
  every selected layer is hidden), Lock (or Unlock), separator, Bring forward, Send backward, separator, Create
  component, Use as mask, Release mask. Rename needs one layer; Group needs two siblings; Ungroup a group; Use as mask
  two siblings; Release mask a masked group. Layers.tsx maps ids to handles (R41).

- [ ] **Step 1: Write the failing test:** `layerMenu([hiddenRect])` has "Show" enabled and "Rename" enabled; with two
  sibling rects, "Group" and "Use as mask" enabled and "Rename" disabled; with a masked group, "Release mask" enabled
  and "Ungroup" enabled; separators are entries with `id: '-'`.
- [ ] **Step 2: Run `node scripts/test.mjs design-layers`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Right-click on an unselected row selects it first.
- [ ] **Step 4: Run `node scripts/test.mjs design-layers`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): right-click menu on layer rows`

**Canvas menu (Matt's follow-up while Task 6 was under way).** Include the drawing canvas in Task 9.
Right-clicking an object opens its layer actions at the pointer. Keep a multi-selection when right-clicking a member;
select the clicked object first when it is outside the selection. Reuse the row menu actions, eligibility and shell
menu. On empty canvas, offer applicable canvas commands such as Select all and Paste through the editor's existing
handlers. Opening or dismissing the menu must not draw, move a layer or add an undo step. Preserve text editing's
native context menu and normal middle-button pan. Check in an isolated running app on an object, a selected member
and empty canvas, including with a drawing tool active. Repeat with Pencil in manual pass B.

### Task 10: Masks in the Layers panel

**Files:**
- Modify: `src/renderer/src/design/layerRows.ts`, `src/renderer/src/design/Layers.tsx` (rows, drop zones, Add mask),
  `src/renderer/src/design/design.css`
- Test: `test/design-layers.test.ts`

**Interfaces:**
- Produces: `layerRows(board: Artboard, open: Set<string>): { layer: Layer; depth: number; role: 'layer' | 'masked' |
  'mask' | 'clipped'; parent: string | null }[]` (R43): front to back as the panel shows; a group with `clip` is
  `masked`; expanded, its first child comes first as `mask` (depth + 1), then its other children front to back as
  `clipped` (depth + 2). `canDropBelow(row): boolean` is false for a `mask` row and for the `before` zone of a row right
  above a mask. The toolbar's "Add mask" runs the `mask` op on the selection (two siblings or more, the bottom one masks).
  The mask row and masked row show a clip icon (`Glyph name="clip"`).

- [ ] **Step 1: Write the failing test:** a board with group G (`clip: true`, children [M, A, B]) and rect R, G expanded:
  rows are R (layer, 0), G (masked, 0), M (mask, 1), B (clipped, 2), A (clipped, 2); collapsed: R, G; `canDropBelow` of
  the M row is false.
- [ ] **Step 2: Run `node scripts/test.mjs design-layers`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-layers`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): masks show in the layers panel, with Add mask`

### Task 11: Soft masks: format and drawing

**Files:**
- Modify: `src/shared/design/types.ts` (group `maskMode`, `maskInvert`), `src/shared/design/validate.ts` (KNOWN group,
  reading), `src/shared/design/render.ts` (masked group), `src/shared/design/svgClean.ts` (only if `<mask>` or the
  filter primitives below aren't already kept)
- Test: `test/design-mask.test.ts` (new), `test/design-format.test.ts`

**Interfaces:**
- Produces:
  - Group layers: `maskMode?: 'luminance' | 'alpha'; maskInvert?: boolean` (R44). Reading drops either on a group
    without `clip: true`, and `maskInvert` without `maskMode`, each with a note ("a mask mode on a group that doesn't
    mask (dropped)").
  - Render, for a group with `clip` and `maskMode`: `<mask id="<nextId(ctx, 'm', key)>" maskUnits="userSpaceOnUse"
    x y width height>` (the region: the union of the group's children's drawn extents, grown by their effect reach)
    holding the mask child drawn with its paint. Alpha mode wraps the mask child in a filter `<feColorMatrix
    type="matrix" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0"/>`. Invert wraps the result in a group holding a
    rect over the region (black, under the mask child) and a filter `<feColorMatrix type="matrix" values="-1 0 0 0 1 0
    -1 0 0 1 0 0 -1 0 1 0 0 0 1 0"/>`. The other children are drawn in a `<g mask="url(#...)">`. Without `maskMode`,
    output is byte for byte today's clip.

- [ ] **Step 1: Write the failing tests:**
  - design-mask: a group (clip, maskMode luminance) of an ellipse with a linear gradient white to black and a red rect
    exports one `<mask` whose id appears in `mask="url(#`, and `cleanSvg` keeps both; alpha mode adds the white
    `feColorMatrix`; invert adds the `-1 0 0 0 1` matrix and the region rect; two drawings with `idPrefix` `a-` and
    `b-` share no ids; the same group without `maskMode` exports exactly what the parent commit exports (string
    captured in the test); a raster drawing has the `<mask` too.
  - design-format: `NEW_KEYS` gains `['group', 'maskMode']` and `['group', 'maskInvert']`; `maskMode: 'blur'` is dropped
    with a note; `maskMode` on a group without `clip` is dropped with a note; a design with both keys saved through
    `validateDesign` with 0.2.0's KNOWN lists (the fixture) keeps them as unknown keys.
- [ ] **Step 2: Run `node scripts/test.mjs design-mask design-format`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): soft masks by brightness or transparency`

### Task 12: Soft masks: ops, PDF and the panel

**Files:**
- Modify: `src/shared/ops/designLayers.ts` (`BY_TYPE.group`, `writeProps`), `src/shared/ops/design.ts` (`mask` takes
  `mode` and `invert`; `unmask` clears both), `src/shared/design/pdf.ts` (`pdfPlan.raster`, `RASTER_NOTE`),
  `src/cli/design.ts` (`mask --mode --invert`), `src/renderer/src/design/Props.tsx` (Mask section),
  `src/shared/ops.md`, `src/core/agentSkills.ts`
- Test: `test/design-mask.test.ts`, `test/design-pdf.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: Task 11's keys.
- Produces:
  - `writeProps` on a group: `maskMode: 'clip' | 'luminance' | 'alpha'` (`clip` deletes the key), `maskInvert: boolean`
    (false deletes); on a group without `clip`: "maskMode needs a group that masks: use mask first"; invert on a clip
    mask: "Invert works on brightness and transparency masks."
  - `mask { layers, name?, mode?, invert? }`; `unmask` deletes `maskMode` and `maskInvert`.
  - `pdfPlan.raster` lists a group with `maskMode`; `RASTER_NOTE` becomes "Blur, shadows, soft masks and painted layers
    are pictures at 300 dpi in the PDF."
  - CLI `gdocs design mask <file> --layers a,b [--mode clip|luminance|alpha] [--invert]`; `set --props
    '{"maskMode":"alpha"}'`.
  - Props, for a masked group: a Mask section with "Mode" (Clip, Brightness, Transparency), an "Invert" toggle
    (disabled for Clip), "Edit mask" (selects the mask child, entering the group) and "Release mask".

- [ ] **Step 1: Write the failing tests:**
  - design-mask: `set { maskMode: 'luminance' }` on a masked group stores it; on a plain group throws the message;
    `maskInvert: true` with clip mode throws; `mask { mode: 'alpha', invert: true }` stores both; `unmask` removes both.
  - design-pdf: `pdfPlan` on a design with a soft-masked group lists it in `raster` and its notes hold the new
    `RASTER_NOTE`; a clip mask isn't listed.
  - design-cli: `design mask <file> --layers Photo,Fade --mode luminance` stores `maskMode`.
- [ ] **Step 2: Run `node scripts/test.mjs design-mask design-pdf design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: "a gradient filled shape as a brightness mask fades a photo". ops.md: the keys and
  flags.
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): soft mask controls, flags and PDF pictures`

### Task 13: Selecting several layers: marquee from a layer, outlines on each

**Files:**
- Modify: `src/renderer/src/design/selection.ts` (press decision), `src/renderer/src/design/Canvas.tsx` (marquee start,
  outlines), `src/renderer/src/design/design.css`
- Test: `test/design-selection.test.ts`

**Interfaces:**
- Consumes: `marquee`, `hitTest`, `placeAll`, `corners` (selection.ts).
- Produces, in selection.ts:
  - `pressAction(hit: Placed | null, mods: { ctrl: boolean; shift: boolean }): 'marquee' | 'move' | 'toggle'` (R45;
    the caller passes `ctrl: e.ctrlKey || e.metaKey`; Alt isn't read): no hit, a locked hit, or Ctrl and Shift both
    held on an unlocked hit is `marquee`; Ctrl or Shift alone on an unlocked hit is `toggle`; else `move`.
  - `startMarquee` gains an optional `clickHit` (the layer under a Ctrl+Shift press): released before the 3 px
    threshold, it toggles that layer exactly as the `toggle` branch does, so Ctrl+Shift-click still toggles.
  - Canvas: each selected layer draws a 1 px outline of its four `corners` in the overlay (screen space, the selection
    color); the combined frame and handles as today.

- [ ] **Step 1: Write the failing test:** `pressAction(null, none)` is `marquee`; an unlocked hit with Ctrl and Shift
  is `marquee`; a locked hit with nothing is `marquee`; a locked hit with Ctrl is `marquee`; an unlocked hit with Shift
  alone is `toggle`, and with Ctrl alone is `toggle`; with nothing, `move`. A call that still passes `alt: true` gets
  the same results, so Alt stays free for duplicate.
- [ ] **Step 2: Run `node scripts/test.mjs design-selection`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Replace the press handler's `if (e.shiftKey || e.ctrlKey || e.metaKey)` branch by a
  switch on `pressAction`. A marquee that starts on a layer behaves as one started on empty canvas (Shift adds to the
  selection). Nothing reads `e.altKey` at the press.
- [ ] **Step 4: Run `node scripts/test.mjs design-selection`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): marquee from a layer or a locked background, and an outline on each selected layer`

### Task 14: Several layers in the panel, the group breadcrumb and a Select menu

**Files:**
- Modify: `src/renderer/src/design/Props.tsx` (multi header), `src/renderer/src/design/DesignEditor.tsx` (Select menu,
  Ctrl+Shift+A, breadcrumb), `src/renderer/src/design/selection.ts` (`sameStyle`), `src/renderer/src/design/design.css`
- Test: `test/design-selection.test.ts`

**Interfaces:**
- Produces:
  - `sameStyle(board: Artboard, like: Layer, key: 'fill' | 'stroke', scope: string | null): string[]` in selection.ts:
    ids of visible, unlocked layers in the same scope whose paint (JSON of the stored value; a style reference matches
    the same reference only) equals `like`'s; none when `like` has no such paint.
  - `crumbs(board: Artboard, scope: string | null): { id: string | null; name: string }[]`: the artboard (id null)
    then each entered group outward in.
  - Props with two or more layers: a header "<n> layers selected" and buttons Group, Align (the Task 2 row),
    Distribute across and down (three or more), Combine (the four booleans, when every layer can be combined) and Use
    as mask (siblings).
  - Breadcrumb above the canvas while a group is entered; each crumb a button leaving to that level.
  - Select menu: Select all (Ctrl+A), Deselect (Ctrl+Shift+A, confirmed by Matt), separator, Select same fill, Select same stroke (needs
    one selected layer with that paint).

- [ ] **Step 1: Write the failing tests:** `sameStyle` with three red rects and a blue one, like the first red, gives
  the three red ids; a locked red rect is left out; `crumbs` inside G then H gives Artboard, G, H with ids null, G, H.
- [ ] **Step 2: Run `node scripts/test.mjs design-selection`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-selection`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): a panel for several layers, the group breadcrumb and a Select menu`

### Manual pass A (after Task 14)

A fresh agent in an isolated instance, light and dark, screenshots of each: the pen nib icon; align three layers to
the artboard as a block and with Alt+H and Alt+V; Edit points on a path and on a rect (converts), add a point on a
line, make a point smooth and back, the hint shows; Convert to path from the Object menu; new layer with Ctrl+Shift+N,
draw into it, the toolbar's buttons, Ctrl+] and Ctrl+Shift+[, the row menu; a hidden row shows its eye without hover;
opacity and blend at the top on two layers; a mask shown indented with its clip icon, Add mask, a gradient brightness
mask, invert, Edit mask; Ctrl+Shift-drag a marquee starting on a layer (and a Ctrl+Shift-click still toggling it), a plain drag over a locked
background, Alt-drag doing nothing special; outlines on each selected layer; the breadcrumb
and Escape; Select same fill. Every change is one Ctrl+Z. Report what failed; fixes go to the owning task's implementer.

### Task 15: Smoothing a hand-drawn stroke into curves

**Files:**
- Create: `src/shared/design/fit.ts`
- Test: `test/design-pencil.test.ts` (new)

**Interfaces:**
- Produces, in fit.ts:
  - `interface StrokePoint { x: number; y: number; p?: number }`
  - `simplifyPoints(pts: StrokePoint[], minGap: number): StrokePoint[]`: drops points closer than `minGap` to the last
    kept one (keeps the last point).
  - `fitStroke(pts: StrokePoint[], tolerance: number): { d: string; length: number } | null` (R33): Schneider's
    algorithm (chord-length parameters, least-squares cubics, split at the worst point when the error passes
    `tolerance`, Newton reparameterisation 4 times, corners where the turn passes 120 degrees), absolute path data
    rounded to 0.01; null for fewer than 2 points or a total length under `tolerance`.
  - `pressureAlong(pts: StrokePoint[], samples: number): number[] | null`: pressures resampled evenly along the points'
    length (linear), rounded to 0.01; null when no point has `p`.

- [ ] **Step 1: Write the failing tests:** 50 points on a semicircle of radius 100 fit with tolerance 1 into at most 4
  cubics, and 100 points sampled on the fitted path lie within 1.5 of the circle; a straight run of 20 points fits as one
  segment whose ends are the first and last points; a V (two straight runs meeting at 90 degrees) keeps a corner at the
  tip (an anchor within 1 px of it); one point gives null; `pressureAlong` of 3 points with p 0, 1, 0 evenly spaced
  at 5 samples gives [0, 0.5, 1, 0.5, 0]; `simplifyPoints` drops a point 0.5 away with minGap 1.
- [ ] **Step 2: Run `node scripts/test.mjs design-pencil`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-pencil`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): fit hand-drawn strokes with curves`

### Task 16: The pencil tool

**Files:**
- Modify: `src/renderer/src/design/tools.ts` (`Tool`, `TOOLS`, `TOOL_KEYS`, `TOOL_LABELS`), `src/renderer/src/design/ToolStrip.tsx`
  (pencil icon `PENCIL`, `READY`), `src/renderer/src/design/Canvas.tsx` (stroke capture), `src/renderer/src/design/DesignEditor.tsx`
  (pencil settings state), `src/shared/ops/design.ts` (`add` path takes `points`), `src/shared/ops/designLayers.ts`,
  `src/cli/design.ts` (`--type path --props` help), `src/shared/ops.md`, `src/core/agentSkills.ts`
- Test: `test/design-tools.test.ts`, `test/design-pencil.test.ts`, `test/design-ops.test.ts`

**Interfaces:**
- Consumes: `fitStroke`, `simplifyPoints`, `pressureAlong` (Task 15); `drawTarget` (Task 7).
- Produces:
  - `Tool` gains `'pencil'` after `'pen'`; `TOOL_KEYS.n = 'pencil'` (N confirmed by Matt); `TOOL_LABELS.pencil = 'Pencil (N)'`.
  - `PENCIL_SMOOTHING = { low: 1, medium: 2.5, high: 5 }` (screen px) in tools.ts.
  - `add { type: 'path', props: { points: [x, y, p?][], smoothing?: number, ...style } }`: the op fits the points with
    `fitStroke(points, smoothing ?? 2.5)` and sets the box and `d` as `pathBox` does; `pressure` from `pressureAlong(...,
    64)` when the props' `brush` uses pressure (Task 17 adds brushes; until then `pressure` is never written). At most
    10,000 points ("A stroke can have at most 10,000 points."). Points and `d` together throw "Give either d or points.".
  - Canvas: press with the pencil starts a stroke (pointer captured, `getCoalescedEvents()` points in artboard space,
    mapped into the target's space at the end); a live polyline draws in the overlay; release commits one `add` with
    `stroke` `#000000`, `strokeWidth` 2 (or the pencil's size), `fill: 'none'`, the pencil's brush; Escape or
    pointercancel drops it. The stroke is a session that `flush()` ends (it commits what's drawn).

- [ ] **Step 1: Write the failing tests:**
  - design-tools: `TOOL_KEYS.n === 'pencil'`, `TOOL_LABELS.pencil === 'Pencil (N)'`, and no other tool uses `n`.
  - design-ops: `add { type: 'path', props: { points: 20 points on a line from (0,0) to (100,0) } }` gives a path whose
    `d` starts `M0 0` and whose box is 100 wide; `points` and `d` together throw; 10,001 points throw the message.
- [ ] **Step 2: Run `node scripts/test.mjs design-tools design-ops`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: "draw a hand-made line by giving `points`, which gauzzaDocs smooths into curves".
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): the pencil, smoothing what's drawn into an editable path`

### Task 17: Brushes in the format

**Files:**
- Create: `src/shared/design/brushes.ts` (built-ins and the definition checks)
- Modify: `src/shared/design/types.ts` (`BrushDef`, `Design.brushes`, path `brush`, `pressure`),
  `src/shared/design/validate.ts` (KNOWN, reading, `pastLimit`), `src/shared/ops/designLayers.ts` (`BY_TYPE.path`,
  `writeProps`)
- Test: `test/design-brush.test.ts` (new), `test/design-format.test.ts`, `test/design-ops.test.ts`

**Interfaces:**
- Produces:
  - types.ts:
    ```ts
    export interface BrushDef {
      id: string; name: string; kind: 'taper' | 'calligraphic' | 'art' | 'pattern'
      taper?: { start: number; end: number; min: number }   // fractions of the length 0..0.5, min width 0..1
      nib?: { angle: number; roundness: number }            // degrees, 0.05..1
      art?: { d: string; width: number; height: number }    // the shape in its own box; height is across the stroke
      pressure?: boolean                                    // width follows pen pressure
    }
    ```
    `Design.brushes?: BrushDef[]`; path layers `brush?: string; pressure?: number[]` (R34).
  - brushes.ts: `BUILTIN_BRUSHES: BrushDef[]` (R35) with ids `taper`, `pressure-taper`, `calligraphy`, `marker`,
    `ribbon`, `dry-brush`: Taper `{ start: 0.2, end: 0.2, min: 0.1 }`; Pressure taper the same with `pressure: true`;
    Calligraphy `{ angle: 45, roundness: 0.15 }` with `pressure: true`; Marker `{ angle: 0, roundness: 1 }`; Ribbon an
    art shape (a lens: `M0 50C30 0 70 0 100 50C70 100 30 100 0 50Z` in 100x100); Dry brush a pattern tile of three
    streaks in 60x20. `checkBrush(v: unknown): BrushDef | string` (a reason when not well formed). Bounds:
    `MAX_BRUSHES = 1000` per design, art `d` at most 100,000 characters and valid path data, `MAX_PRESSURE = 256`.
    `TOO_LONG.brushes = 'A design can have at most 1,000 brushes.'`, `TOO_LONG.pressure = 'A stroke can have at most 256 pressure samples.'`.
  - `writeProps` on a path: `brush` takes a design brush id, a built-in id (its definition copied into
    `design.brushes` first), a `BrushDef` object (added, id kept unless a different definition holds it, then a new
    id) or `'none'` (deletes `brush` and `pressure`); unknown: `No brush "<id>". Brushes: <ids>`. `pressure` takes up
    to 256 numbers, each clamped 0 to 1. `brush` on another type throws the unknown property message.

- [ ] **Step 1: Write the failing tests:**
  - design-brush: every built-in passes `checkBrush`; `checkBrush({ kind: 'art', art: { d: 'nope', width: 10, height:
    10 } })` gives a reason; roundness 0 is a reason.
  - design-format: `NEW_KEYS` gains `['design', 'brushes']`, `['path', 'brush']`, `['path', 'pressure']`; reading keeps a
    design with the built-in taper and a path using it deep equal; a path naming a brush the design lacks keeps the key
    and draws plain (no note: an older build may have dropped the list); 300 pressure samples read as 256 with a note;
    `pastLimit` refuses 1,001 brushes with the message.
  - design-ops: `set { brush: 'taper' }` on a path adds the taper definition to `design.brushes` once (twice still one)
    and stores `brush: 'taper'`; `brush: 'none'` deletes `brush` and `pressure`; `set { brush: 'taper' }` on a rect
    throws; `pressure: [0, 2]` stores [0, 1].
- [ ] **Step 2: Run `node scripts/test.mjs design-brush design-format design-ops`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brushes in the design format`

### Task 18: Taper and calligraphic outlines

**Files:**
- Create: `src/shared/design/brush.ts`
- Test: `test/design-brush.test.ts`

**Interfaces:**
- Consumes: `pathMeasure` (path.ts), `BrushDef`.
- Produces, in brush.ts:
  - `brushWidth(def: BrushDef, size: number, s: number, length: number, tangent: number, pressure: number | null):
    number`: taper `size * mix(min, 1, min(1, s / (start * length), (length - s) / (end * length)))`; calligraphic
    `size * (roundness + (1 - roundness) * |sin(tangent - angle)|)`; times the pressure (linear between samples) when
    `def.pressure` and pressure is given. Angles in degrees.
  - `strokeOutline(d: string, def: BrushDef, size: number, pressure?: number[]): string`: samples every subpath every
    `max(0.5, length / 2000)` px, offsets each side by half the width along the normal, joins the sides with round caps
    (a half circle of 8 segments at each end, skipped where the width is under 0.01), and returns closed absolute path
    data (one subpath per input subpath, nonzero, rounded to 0.01). Sharp turns (over 150 degrees between samples) get
    a round join of 4 segments so the outline never spikes. A closed subpath joins its ends without caps.

- [ ] **Step 1: Write the failing tests:**
  - taper on `M0 0L100 0` at size 10: the outline's bounds are 100 wide (plus the caps) and at most 10 tall; at x 50
    the outline spans y -5 to 5 within 0.1; at x 2 it spans at most 2 total.
  - calligraphic angle 0, roundness 0.1, size 10: a horizontal line's outline is 1 thick, a vertical line's 10.
  - pressure [0, 1] on Pressure taper: the outline at 25% along is narrower than at 75%.
  - a path that doubles back (`M0 0L100 0L0 1`) gives an outline with no point farther than 6 from the path (no
    spike).
  - a two-subpath input gives two subpaths; the output parses with `parsePath` and every number is finite.
- [ ] **Step 2: Run `node scripts/test.mjs design-brush`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-brush`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): taper and calligraphic brush outlines`

### Task 19: Art and pattern outlines

**Files:**
- Modify: `src/shared/design/brush.ts`
- Test: `test/design-brush.test.ts`

**Interfaces:**
- Consumes: `strokeOutline`'s sampler (Task 18), `parsePath`, `withoutArcs`.
- Produces: `strokeOutline` handles `art` and `pattern`: the art `d` is flattened to polylines (0.25 px in its own box,
  curves split), then each point (u, v) maps to the path at `s = u / width * length` (art) or, for a pattern, tiles of
  `width * (size / height)` along the length (the last tile squeezed to fit, at least one tile), across it at `(v /
  height - 0.5) * size` along the normal. Pressure scales across. Output is the mapped polylines as closed subpaths.

- [ ] **Step 1: Write the failing tests:** Ribbon on `M0 0L200 0` at size 20 gives bounds 200 x 20 within 0.5; on an arc
  (`M0 100A100 100 0 0 1 200 100`) every output point is within 10.5 of the arc; Dry brush on a 300 px line holds a
  whole number of tiles (subpath count is a multiple of the tile's own), each within 300 px; an art brush on a path of
  length 0 gives ''.
- [ ] **Step 2: Run `node scripts/test.mjs design-brush`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-brush`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): art and pattern brushes along a path`

### Task 20: Brushed paths drawn, combined and printed

**Files:**
- Modify: `src/shared/design/render.ts` (`shapeEl` for a brushed path, `extentOf`), `src/shared/design/boolean.ts`
  (`outlineOf`), `src/shared/ops/design.ts` (boolean result paint for a brushed bottom layer)
- Test: `test/design-brush.test.ts`, `test/design-boolean.test.ts`, `test/design-pdf.test.ts`

**Interfaces:**
- Consumes: `strokeOutline` (Tasks 18, 19); `design.brushes`.
- Produces:
  - Render: a path whose `brush` names a design brush draws its fill (if any) as today, then `<path d="<strokeOutline>"
    fill=<the stroke's paint> fill-rule="nonzero"/>` with no stroke attributes; a brush the design lacks draws the
    plain stroke. Raster and export modes alike. `extentOf` grows by half the stroke width (art and pattern by half the
    size).
  - `outlineOf` of a brushed path: the brush outline (R38), its fill ignored. The `boolean` op gives the result
    `fill` = the bottom layer's stroke paint and no stroke when the bottom layer is brushed.
  - PDF: nothing new; a test pins that brushed paths stay vector.

- [ ] **Step 1: Write the failing tests:**
  - design-brush: a path with `brush: 'taper'` exports one extra `<path` with `fill="#000000"` and no `stroke-width`,
    which `cleanSvg` keeps; the same path without `brush` exports exactly as before (captured string); a missing brush
    id draws the plain stroke.
  - design-boolean: union of a brushed line and a rect gives a filled path whose bounds include the brush's width; its
    fill is the line's stroke color.
  - design-pdf: `pdfPlan` doesn't list a brushed path in `raster`, and `designPdfHtml` holds its outline as a `<path`.
- [ ] **Step 2: Run `node scripts/test.mjs design-brush design-boolean design-pdf`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brushed strokes drawn, combined and kept vector in PDF`

### Task 21: Brushes for agents, brush files and paste style

**Files:**
- Modify: `src/shared/design/brushes.ts` (`parseBrushFile`), `src/shared/ops/design.ts` (op `brush`, `OPS`),
  `src/shared/ops/designLayers.ts` (`STYLE_KEYS`, `styleProps`), `src/renderer/src/design/styleClipboard.ts`,
  `src/cli/design.ts` (`brush`, `set --brush`), `src/shared/ops.md`, `src/core/agentSkills.ts`,
  `src/shared/history/describe.ts`
- Test: `test/design-brush.test.ts`, `test/design-ops.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `importSvg` (svgImport.ts), `booleanPaths` (union of the SVG's shapes), `checkBrush`.
- Produces:
  - `parseBrushFile(name: string, text: string, opts: { pattern?: boolean }): Promise<{ brushes: BrushDef[]; notes:
    string[] }>` (R36): `.gbrush` JSON `{ format: 1, brushes: [...] }` (SVG plus `.gbrush`, confirmed by Matt; at most 100, the file at most 1 MB, each
    through `checkBrush`, bad ones skipped with a note); `.svg` imported, every filled shape's outline united into one
    `d` in the SVG's view box, named after the file, kind `art` (or `pattern`). Anything else: "Brushes come as .svg or
    .gbrush files."
  - Op `brush { action: 'add', def } -> { id }`, `{ action: 'remove', id }` (refused while paths use it, listing up to
    20 ids), `{ action: 'rename', id, name }`, `{ action: 'list' } -> { brushes: [{ id, name, kind, builtIn }] }`
    (built-ins and the design's; `list` is a read op in readOps.ts). `describeOps(['brush'], 'design')` is "Changed
    brushes".
  - `STYLE_KEYS` gains `brush`; `styleProps` with `resolve` adds `brushDef` (the definition) beside `brush`; pasting
    writes `brush: brushDef ?? brush` through `writeProps`, so another design gets the definition.
  - CLI: `gdocs design brush <file> --list | --add <file.svg|file.gbrush> [--pattern] | --remove <id> | --rename
    <id> --name <n>`; `gdocs design set --brush <id|none>`.

- [ ] **Step 1: Write the failing tests:**
  - design-brush: `parseBrushFile('leaf.svg', '<svg viewBox="0 0 100 20"><path d="M0 10L100 0L100 20Z"/><circle cx="10"
    cy="10" r="5"/></svg>', {})` gives one art brush named "leaf" whose `d` holds two subpaths, width 100, height 20; a
    `.gbrush` with one good and one bad brush gives one and a note; a `.abr` name gives the message.
  - design-ops: `brush add` then a path using it, `brush remove` refuses listing the path; `pasteStyle` from a
    calligraphic path in design A onto a path in design B (through `styleProps` resolved) gives B the definition and
    the brush; `describeOps(['brush'], 'design')`.
  - design-cli: `design brush <file> --add leaf.svg` then `design set <file> --layer Line --brush <id>` stores it.
- [ ] **Step 2: Run `node scripts/test.mjs design-brush design-ops design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: brushes paragraph (built-in ids, `--brush`, `points` for a hand-drawn look, SVG art
  brushes). ops.md: `brush`, `brush` and `pressure` props.
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brushes for agents, .svg and .gbrush brush files, and paste style`

### Task 22: The app's brush library

**Files:**
- Create: `src/core/design/brushLibrary.ts`
- Modify: `src/main/worker.ts` and `src/main/index.ts` (jobs), `src/preload/index.ts`, `src/renderer/src/lib.ts`
- Test: `test/design-brushlib.test.ts` (new)

**Interfaces:**
- Consumes: `checkBrush`, `parseBrushFile` (Tasks 17, 21).
- Produces, in brushLibrary.ts (R37): `listLibraryBrushes(): Promise<BrushDef[]>` (every `<GAUZZADOCS_HOME>/brushes/*.gbrush`,
  bad files skipped), `saveLibraryBrush(def: BrushDef): Promise<void>` (atomic temp and rename, `<id>.gbrush` holding
  `{ format: 1, brushes: [def] }`), `removeLibraryBrush(id: string): Promise<void>`, `importBrushFile(path: string,
  opts): Promise<{ brushes: BrushDef[]; notes: string[] }>` (refuses over 1 MB before reading, then saves each).
  Worker jobs and `api.brushes()`, `api.saveBrush(def)`, `api.removeBrush(id)`, `api.importBrush(path, opts)`.

- [ ] **Step 1: Write the failing tests** (the runner's temp home): save then list gives the brush; a corrupt file in the
  folder is skipped; remove deletes the file; `importBrushFile` of a 2 MB file refuses before reading (with
  `fs.readFileSync` replaced by a thrower); ids with characters outside `[A-Za-z0-9_-]` are refused.
- [ ] **Step 2: Run `node scripts/test.mjs design-brushlib`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-brushlib`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): an app-wide brush library`

### Task 23: Brushes in the app

**Files:**
- Modify: `src/renderer/src/design/Library.tsx` (Brushes section), `src/renderer/src/design/Props.tsx` (Brush row on
  paths, Pencil section), `src/renderer/src/design/DesignEditor.tsx` (pencil settings, Import brush), `src/renderer/src/design/design.css`
- Test: `test/design-layers.test.ts` (pure helper)

**Interfaces:**
- Consumes: op `brush`, `set { brush }`, `api.brushes`, `api.importBrush`; `BUILTIN_BRUSHES`; `strokeOutline` for
  previews.
- Produces:
  - `brushChoices(design: Design, library: BrushDef[]): { def: BrushDef; source: 'built-in' | 'library' | 'design' }[]`
    in layerRows.ts: built-ins, then library brushes not in the design, then the design's own; one entry per id (the
    design's wins).
  - Library panel: a Brushes section, each brush a 120 x 24 preview (`strokeOutline` on a gentle S curve) with its
    name; a click sets the brush on the selected paths (one `apply`) and becomes the pencil's brush; "Import brush..."
    (a file input for `.svg,.gbrush`, then `api.importBrush`), a library brush's Delete.
  - Props for a path: a Brush select (None plus the choices) and, when brushed, the stroke's dash, caps, joins,
    alignment and arrows greyed with the title "Brushes draw their own shape".
  - With the pencil in hand and nothing selected, Props shows a Pencil section: Brush, Size (1 to 200 px) and
    Smoothing (Low, Medium, High).

- [ ] **Step 1: Write the failing test:** `brushChoices` with a design holding `taper` (changed) and a library holding
  `leaf` lists six built-ins, `leaf` as library, and `taper` once with source `design`.
- [ ] **Step 2: Run `node scripts/test.mjs design-layers`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-layers`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brush library and pencil settings in the panel`

### Manual pass B (after Task 23)

Isolated instance, screenshots light and dark: draw with the pencil (N) at each smoothing, edit the stroke's points;
each built-in brush on a pencil stroke; a pen tablet if one is attached (else note it) with Pressure taper and
Calligraphy; import an SVG leaf as an art brush and as a pattern; paste a brushed style into another design tab; union
a brushed stroke with a circle; export SVG and PDF of a design holding every brush and check them in the Insert >
Design preview and a PDF viewer; Escape mid-stroke adds nothing; one Ctrl+Z per stroke.

---

## Part B: animation

### Task 24: Timing and animation in the format

**Files:**
- Modify: `src/shared/design/types.ts` (`Timing`, `Track`, `Keyframe`, `TextEffect`, `Ease`), `src/shared/design/validate.ts`
  (KNOWN timing, `timing()`, animation duration bound, `pastLimit` keyframes), `src/shared/ops/designLayers.ts` (`timingOf`
  keeps the new keys it's given)
- Test: `test/design-format.test.ts`, `test/design-animate.test.ts` (new)

**Interfaces:**
- Produces, in types.ts (R46, R47, R49):
  ```ts
  export type Ease = 'linear' | 'in' | 'out' | 'in-out' | 'step'
  export type TrackProp = 'x' | 'y' | 'scale' | 'rotation' | 'opacity' | 'fill'
  export interface Keyframe { at: number; value: number | string; ease?: Ease }
  export interface Track { prop: TrackProp; keys: Keyframe[] }
  export type LayerEffect = 'fade' | 'rise' | 'drop' | 'slide-left' | 'slide-right' | 'pop'
  export interface TextEffect { by: 'word' | 'letter' | 'line'; effect: 'typewriter' | 'fade' | 'rise' | 'pop' | 'word-swap'; stagger?: number; length?: number; hold?: number }
  export interface Timing { start?: number; end?: number; in?: string; out?: string; inLength?: number; outLength?: number; tracks?: Track[]; text?: TextEffect }
  ```
  In validate.ts: `MAX_DURATION = 600`; `MAX_KEYS = 1000` per track; `TOO_LONG.keyframes = 'A track can have at most 1,000 keyframes.'`
  (a usage counter named `keyframes`, not `tracks`, which the grid uses). Reading: `inLength`/`outLength` 0.01 to 60;
  each track an object with a known `prop` (else dropped with a note), at most one track per prop (later ones
  dropped), keys sorted by `at` (0 to 600), values by prop (x, y as coordinates; scale 0 to 100; rotation within
  plus or minus 1e5; opacity 0 to 1; fill a hex color), `ease` one of the five (else dropped); `text` with known `by`
  and `effect` (else the whole text effect is dropped with a note), stagger 0 to 10, length 0 to 60, hold 0.05 to 60;
  unknown `in`/`out` names kept (R46). `animation.duration` cut to 600 with a note.

- [ ] **Step 1: Write the failing tests:**
  - design-format: `NEW_KEYS` gains `['timing', 'inLength']`, `['timing', 'outLength']`, `['timing', 'tracks']`,
    `['timing', 'text']` (none in the fixture's timing list); a layer with every new key reads back deep equal; through
    0.2.0's `KNOWN` handling (the fixture lists) they're kept verbatim; a track with `prop: 'skew'` is dropped with a
    note; keys out of order come back sorted; 1,200 keys read as 1,000 with a note and `pastLimit` gives the message
    at 1,001; `in: 'sparkle'` is kept; `animation.duration: 900` reads as 600 with a note.
  - design-animate: the types compile in a design literal (a typed fixture used by later tasks:
    `test/fixtures/animated.ts` exporting `animatedDesign()` with a text "Hello big world" fading in by word, a rect
    with x and opacity tracks, and an artboard animation of 4 s at 30 fps).
- [ ] **Step 2: Run `node scripts/test.mjs design-format design-animate`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): timing tracks, effect lengths and text effects in the format`

### Task 25: How a layer moves in time

**Files:**
- Create: `src/shared/design/animate.ts`
- Test: `test/design-animate.test.ts`

**Interfaces:**
- Consumes: `Timing`, `Track`, `Ease` (Task 24); `Matrix`, `mul`, `translate` (path.ts).
- Produces, in animate.ts:
  - `ease(kind: Ease, t: number): number` (R47): linear t; in t^3; out 1-(1-t)^3; in-out 4t^3 below 0.5 else
    1-(-2t+2)^3/2; step 0 below 1; `backOut(t)` with overshoot 1.70158 for pop.
  - `sample(track: Track, s: number): number | string`: before the first key its value, after the last its value,
    between keys eased by the earlier key's `ease` (default `in-out`); fill interpolates each channel of
    #rrggbb(aa), rounded.
  - `effectState(effect: string | undefined, phase: number, entering: boolean, short: number): { dx: number; dy: number;
    scale: number; opacity: number }` (R48): phase 0 to 1 through the effect; an unknown name is no change.
  - `interface Motion { matrix: Matrix | null; opacity: number; fill?: string; hidden: boolean }`
  - `layerAt(l: Layer, s: number, board: Artboard): Motion`: hidden outside [start, end); tracks composed as translate
    (x, y) then rotate and scale about the box center; entrance then exit applied on top; `matrix` null when nothing
    moves; opacity the product of track opacity and effects.
  - `animationLength(board: Artboard): number` (the duration, 0 without `animation`) and `frameTimes(duration: number,
    fps: number): number[]` (i / fps for i from 0 while under the duration, at least one frame).

- [ ] **Step 1: Write the failing tests:** `ease('in-out', 0.5)` is 0.5 and `ease('in', 0.5)` 0.125; an x track keys
  (0, 0) and (2, 100) linear gives 50 at 1 and 100 at 3; a fill track #000000 to #ffffff at the middle gives #808080;
  `layerAt` of a rect with start 1 is hidden at 0.5; with `in: 'fade'`, `inLength` 1 and start 0, opacity 0.5 at 0.5
  (in-out at the middle); `rise` on a 1000x500 artboard starts 40 px lower; scale 2 on a 100x100 box at (0,0) maps
  (0,0) to (-50,-50); `frameTimes(1, 4)` is [0, 0.25, 0.5, 0.75].
- [ ] **Step 2: Run `node scripts/test.mjs design-animate`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-animate`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): keyframes, easing and entrance and exit effects`

### Task 26: Layers move in the drawing

**Files:**
- Modify: `src/shared/design/render.ts` (`renderLayer`, `offstage` replaced by `layerAt`)
- Test: `test/design-render.test.ts`, `test/design-animate.test.ts`

**Interfaces:**
- Consumes: `layerAt` (Task 25).
- Produces: in `renderLayer`, when `ctx.opts.seconds` is a number and the layer has `timing`: `layerAt` decides hidden
  (as `offstage` did); its `matrix` is written first in the layer group's `transform` (before the layer's own), its
  opacity multiplies the layer's, and its `fill` replaces the fill (a text layer's runs, as a fill override does).
  Connectors (R52) take only the opacity. With no time, output is byte for byte as before.

- [ ] **Step 1: Write the failing tests:** the `animatedDesign()` fixture drawn with no `seconds` equals the parent
  commit's output (captured string); at 1 s the rect's group carries a `transform="matrix(` before its own and an
  `opacity`; a group with an x track moves its children with it (a child's drawn bounds shift by the track value); a
  connector with an x track keeps its place but takes the opacity; a layer at a time past its end isn't in raster output.
- [ ] **Step 2: Run `node scripts/test.mjs design-render design-animate`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): layers move and fade in the drawing at a time`

### Task 27: Text split into words, letters and lines

**Files:**
- Modify: `src/shared/design/text.ts` (`textUnits`)
- Test: `test/design-textfx.test.ts` (new)

**Interfaces:**
- Consumes: `layoutText`, `textPaths`, `glyphPath`, `graphemes`, `shownText`, `decorations` (text.ts).
- Produces: `textUnits(layer: TextLayer, fonts: FontSource, by: 'word' | 'letter' | 'line', overrideText?: string): {
  index: number; text: string; d: string; box: Box; line: number; run: number }[]`: in reading order; `d` the unit's
  glyph outlines (and its share of underline and strikethrough) in the layer box's coordinates, as `textPaths` places
  them; words split on whitespace (spaces belong to no unit), letters per grapheme (spaces skipped), lines per laid out
  line; `box` the unit's ink bounds; a unit spanning two runs is split into one entry per run (same `index`), so each
  part keeps its run's paint. Text along a path (R28) uses `pathGlyphs` positions.

- [ ] **Step 1: Write the failing tests** (Liberation Sans 40 px): "Hello big world" by word gives 3 units with indexes
  0, 1, 2 and rising box x; by letter gives 13 units; the 300 px wrapped box text from design-render gives as many
  line units as `layoutText` lines; the union of every word unit's `d` bounds equals `textPaths`' bounds within 0.5; a
  bold word inside a regular run splits into run-parts with one index; caps "straße" by letter gives 7 units.
- [ ] **Step 2: Run `node scripts/test.mjs design-textfx`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-textfx design-render`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): text split into words, letters and lines for effects`

### Task 28: Text that reveals itself

**Files:**
- Modify: `src/shared/design/animate.ts` (`unitState`), `src/shared/design/render.ts` (`textSvg` raster branch)
- Test: `test/design-textfx.test.ts`

**Interfaces:**
- Consumes: `textUnits` (Task 27), `ease`, `backOut` (Task 25).
- Produces:
  - `unitState(fx: TextEffect, i: number, s: number, start: number, emSize: number): { dy: number; scale: number;
    opacity: number }` (R49): before its start opacity 0; typewriter jumps to 1; fade eases opacity; rise also moves up
    from 0.5 em; pop scales from 0.6 with `backOut`.
  - Render: in raster mode with a time and `timing.text` (not word-swap), the text draws one `<g transform opacity>` per
    unit, holding a `<path d>` filled with the run's paint (gradients in the layer box's space, so one gradient spans
    the text), scale about the unit's box center. Export mode and no time: unchanged.

- [ ] **Step 1: Write the failing tests:** "Hello big world" fading by word, stagger 0.12, length 0.4, start 0: at 0.06
  unit 0 has opacity between 0 and 1 and units 1 and 2 are absent or opacity 0; at 2 every unit is fully shown; rise
  at its start draws the unit 20 px lower (40 px font); typewriter by letter at 0.12 shows exactly the units whose
  start has passed; export mode at 0.1 still writes one live `<text>`; no time draws as before.
- [ ] **Step 2: Run `node scripts/test.mjs design-textfx`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): words and letters that fade, rise, pop and type in`

### Task 29: Word swap

**Files:**
- Modify: `src/shared/design/animate.ts` (`swapWord`), `src/shared/design/render.ts`
- Test: `test/design-textfx.test.ts`

**Interfaces:**
- Produces: `swapWord(count: number, s: number, start: number, hold: number): number` (the word shown: floor((s -
  start) / hold), at most count - 1, -1 before start) and, in render, word-swap draws only that word unit, mapped from
  its `box` to the layer box by one uniform scale (the smaller of width and height ratios) and centered.

- [ ] **Step 1: Write the failing tests:** `swapWord(3, 1.7, 0, 0.8)` is 2, `swapWord(3, 9, 0, 0.8)` 2, `swapWord(3,
  -1, 0, 0.8)` -1; at 0.9 s "Fast bold copy" in a 400x100 box draws one path whose bounds fit inside the box and touch
  two opposite sides within 0.5.
- [ ] **Step 2: Run `node scripts/test.mjs design-textfx`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-textfx`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): word swap, one word at a time scaled to the box`

### Task 30: animate and timeline for agents

**Files:**
- Create: `src/shared/ops/designAnimate.ts` (the two ops and `applyAnimate`)
- Modify: `src/shared/ops/design.ts` (`OPS`, dispatch, header comment, `layerLine` timing text; export the `Draft` and
  `Change` types), `src/cli/design.ts` (`animate`, `timeline`), `src/shared/ops.md`, `src/core/agentSkills.ts`,
  `src/shared/history/describe.ts`
- Test: `test/design-animate.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: Task 24's types; `layerAt` (to keep values continuous); `resolveLayer`.
- Produces:
  - `AnimatePatch = { start?: number | null; end?: number | null; in?: LayerEffect | 'none'; out?: LayerEffect | 'none';
    inLength?: number; outLength?: number; keys?: { prop: TrackProp; at: number; value: number | string; ease?: Ease }[];
    removeKeys?: { prop: TrackProp; at: number }[]; text?: TextEffect | 'none'; clear?: boolean }`.
  - `applyAnimate(l: Layer, p: AnimatePatch, board: Artboard): void` (pure, mutates the copy; the op and timeline
    previews both use it): `clear` first, then `removeKeys` (a key within 0.001 s), then the rest; a key at the same
    time replaces; an empty track is removed; an empty timing is deleted. Errors in plain words: "start must be at or
    before end", "<x> isn't an effect: fade, rise, drop, slide-left, slide-right, pop", "text effects go on text
    layers", "<prop> can't move a connector: connectors fade only" (R52), "fill keys need a color like #rrggbb".
  - Op `animate { layers, ...AnimatePatch }` -> `{ ids }`; adds the artboard's `animation` when missing (R50). Summary
    "animated <names>". Op `timeline { duration?, fps?, loop?, none? }` -> `{ animation }`: duration 0.1 to 600, fps 1
    to 60 (whole), `none: true` removes `animation` (layers keep their timing). `describeOps`: "Animated layers",
    "Changed the timeline".
  - `read` lines: after the timing range, `in fade 0.5s`, `out rise`, `2 keyframes`, `text rise by word` when set; the
    artboard line ends with `, 4s at 30 fps, loops` when animated.
  - CLI `gdocs design animate <file> --layer <ref> [--start s] [--end s] [--in effect] [--out effect] [--in-length s]
    [--out-length s] [--at s --prop x|y|scale|rotation|opacity|fill --value v [--ease e]] [--remove-key s --prop p]
    [--effect typewriter|fade|rise|pop|word-swap --by word|letter|line [--stagger s] [--length s] [--hold s]]
    [--effect none] [--clear]`; `gdocs design timeline <file> [--duration s] [--fps n] [--loop on|off] [--none]`.

- [ ] **Step 1: Write the failing tests:**
  - design-animate: `animate { in: 'fade', start: 0.5 }` on a rect stores both and adds `animation { duration: 3, fps:
    30, loop: true }`; keys x 0 at 0 and x 100 at 2 then `removeKeys` x at 2 leaves one key; a text effect on a rect
    throws; an x key on a connector throws; `in: 'sparkle'` throws listing the effects; `timeline { duration: 700 }`
    throws "duration must be from 0.1 to 600 seconds"; `timeline { none: true }` removes `animation`; `read` shows `in
    fade 0.5s` and `, 3s at 30 fps, loops`; each op is one undo step with its describe phrase.
  - design-cli: `design animate <file> --layer Title --effect rise --by word` stores the text effect; `design animate
    <file> --layer Box --at 1 --prop opacity --value 0` adds a key; `--prop skew` fails with "--prop must be x, y,
    scale, rotation, opacity or fill".
- [ ] **Step 2: Run `node scripts/test.mjs design-animate design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: a kinetic post example (a title rising by word, a logo popping in, `timeline
  --duration 6`, then `look --frames 6` and `export --format gif`). ops.md: both ops.
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): animate and timeline ops for agents`

### Task 31: Looking at moments, and animation notes

**Files:**
- Modify: `src/main/look.ts` (`LookRequest.at`, `frames`; image labels), `src/main/index.ts` (`look` rpc params),
  `src/renderer/src/look/Look.tsx` (`drawDesign` per time), `src/renderer/src/design/notes.ts` (`animationNotes`),
  `src/cli/index.ts` (the `look` command's `--at` and `--frames`)
- Test: `test/design-animate.test.ts`

**Interfaces:**
- Consumes: `designToSvg` with `seconds`, `frameTimes`, `layerAt`, `textUnits`, `swapWord`.
- Produces:
  - `lookTimes(at: string | undefined, frames: number | undefined, duration: number): number[] | null` in notes.ts:
    `--at 0.5,1.2,3` parsed (each 0 to the duration, at most 30); `--frames n` gives n times spread from 0 to the
    duration's last frame; neither gives null (artboards at rest). Errors: "--at takes seconds like 0.5,1.2".
  - Look: an animated artboard with times gives one image per time, named `<tag>-artboard-<n>-<seconds>s.png`, and
    `LookImage.seconds`; the CLI prints each image's time.
  - `animationNotes(design: Design, fonts: FontSource): string[]` (spec): for each animated artboard, sampled at its fps:
    `"<word>" in <layer name> is on screen for under 0.3 seconds.` (a word unit's visible span, word swap or reveal
    timing) and `<layer name> leaves the artboard at <s>s.` (a text layer's moved bounds past the artboard), each
    once per layer.

- [ ] **Step 1: Write the failing tests:** `lookTimes('0.5,1.2', undefined, 4)` is [0.5, 1.2]; `lookTimes(undefined,
  3, 4)` is [0, 2, 3.9667] within 0.001 at 30 fps; `'x'` throws; `animationNotes` on word swap with hold 0.2 notes the
  first word; a title with an x track moving it 2000 px right notes it leaving at the first sampled time past the edge.
- [ ] **Step 2: Run `node scripts/test.mjs design-animate`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** `gdocs look <animated file> --frames 4` in an isolated instance gives four labelled
  images that differ.
- [ ] **Step 6: Commit** `feat(design): look at moments of an animation, with notes on fast words and text leaving`

### Task 32: The GIF encoder

**Files:**
- Create: `src/shared/design/gif.ts`
- Modify: `src/types/modules.d.ts` (a `declare module 'gifenc'` for the four functions used)
- Modify: `package.json` (`"gifenc": "1.0.3"` in dependencies)
- Test: `test/design-gif.test.ts` (new)

**Interfaces:**
- Produces, in gif.ts (R54), all pure:
  - `frameDelays(fps: number, count: number): number[]` (hundredths: round((i + 1) * 100 / fps) - round(i * 100 / fps)).
  - `flatten(rgba: Uint8ClampedArray, matte: [number, number, number], transparent: boolean): Uint8ClampedArray`: alpha
    under 128 becomes alpha 0 when `transparent`, else everything is composited over the matte and made opaque.
  - `buildPalette(samples: Uint8ClampedArray[], transparent: boolean): Uint8Array` (RGB triples): gifenc's `quantize`
    over the samples' opaque pixels (every 4th pixel when there are over 4 million), 255 colors, plus index 255 black
    reserved for transparency when `transparent`.
  - `dither(rgba: Uint8ClampedArray, width: number, height: number, palette: Uint8Array, transparentIndex: number | null):
    Uint8Array`: Floyd-Steinberg serpentine, nearest color by squared distance with a 32k entry cache of 5-bit keys.
  - `class GifWriter { constructor(width: number, height: number, palette: Uint8Array, loop: boolean, transparentIndex:
    number | null); frame(indexes: Uint8Array, delay: number): void; finish(): Uint8Array }` over gifenc's
    `GIFEncoder`, with the palette written once as the global table.

- [ ] **Step 1: Write the failing tests** (node, gifenc):
  - `frameDelays(30, 3)` is [3, 4, 3]; `frameDelays(25, 2)` is [4, 4]; `frameDelays(50, 1)` is [2].
  - a 4x4 red and blue frame through `buildPalette`, `dither`, `GifWriter` gives bytes starting `GIF89a`, with the
    logical screen descriptor's global table flag set, two image descriptors without a local table flag, and the
    NETSCAPE2.0 loop block when looping and none when not.
  - a half transparent pixel with `transparent` true maps to the transparent index; with false it's the matte blend.
  - a 64x64 gradient dithered to an 8 color palette has a mean error under that of nearest color without dithering
    (measured over 8x8 block averages).
- [ ] **Step 2: Run `node scripts/test.mjs design-gif`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-gif`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): GIF encoding with one dithered palette`

### Task 33: The MP4 encoder

**Files:**
- Create: `src/shared/design/mp4.ts`
- Modify: `package.json` (`"mp4-muxer": "5.2.2"` in dependencies)
- Test: `test/design-mp4.test.ts` (new)

**Interfaces:**
- Produces, in mp4.ts (R55):
  - `videoSize(width: number, height: number): { width: number; height: number; scaled: boolean }` (long side at most
    3840, both even, rounded down, at least 2).
  - `bitrate(width: number, height: number, fps: number): number`.
  - `CODECS = ['avc1.640033', 'avc1.4d0033', 'avc1.42e033']` and `pickCodec(isSupported: (config: { codec: string;
    width: number; height: number; bitrate: number; framerate: number }) => Promise<boolean>, size, fps):
    Promise<string | null>`.
  - `class Mp4Writer { constructor(width: number, height: number, fps: number); chunk(c: { data: Uint8Array; timestamp:
    number; duration: number; key: boolean }, meta?: unknown): void; finish(): Uint8Array }` over `mp4-muxer`'s `Muxer`
    with `ArrayBufferTarget` and `fastStart: 'in-memory'`, video codec `avc`.
  - `NO_MP4 = "This PC can't make MP4 video. Export a GIF instead, or add ffmpeg to make MP4 here."` and
    `FFMPEG_HELP_URL = 'https://github.com/mattgauzza/gauzzaDocs#optional-ffmpeg-for-mp4'` (R55, R68; the README section
    is written in Task 35a)

- [ ] **Step 1: Write the failing tests** (node, mp4-muxer): `videoSize(1081, 1351)` is 1080 x 1350; `videoSize(8000,
  4000)` is 3840 x 1920 scaled; `bitrate(1080, 1080, 30)` is 3,499,200; `pickCodec` with a fake that supports only
  `avc1.42e033` returns it and with one that supports none returns null; `Mp4Writer` fed two fake key chunks (with the
  `decoderConfig` meta of an avcC built in the test) finishes with bytes whose box types include `ftyp`, `moov` and
  `mdat`.
- [ ] **Step 2: Run `node scripts/test.mjs design-mp4`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-mp4`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): MP4 muxing and H.264 settings`

### Task 34: GIF and MP4 export

**Files:**
- Create: `src/renderer/src/design/video.ts` (the frame loop)
- Modify: `src/renderer/src/look/Look.tsx` (channel `design-video`), `src/main/look.ts` (`renderVideo`),
  `src/main/index.ts` (`designExport` gif and mp4), `src/core/design/export.ts` (`ExportOptions` gif and mp4,
  `ExportDeps.video`, file names, notes), `src/cli/design.ts` (`export --format gif|mp4 --fps --matte`), `src/shared/ops.md`,
  `src/core/agentSkills.ts`
- Test: `test/design-export.test.ts`

**Interfaces:**
- Consumes: Tasks 32 and 33; `designToSvg`, `frameTimes`, `fontsFor` (as `drawDesign` in Look.tsx uses them).
- Produces:
  - `renderVideo(job: { file: DesignFile; artboard: string; format: 'gif' | 'mp4'; fps?: number; matte?: string;
    width?: number }): Promise<{ bytes: Uint8Array; notes: string[] }>` in video.ts (R53): fonts loaded once; for a GIF,
    up to 8 sample frames drawn first for the palette; then each time in `frameTimes` is drawn (raster mode, its time,
    at the output size), put on one reused canvas, and encoded (GIF: `getImageData`, `flatten`, `dither`, `frame`; MP4:
    `new VideoFrame(canvas, { timestamp })`, `encoder.encode`, `close()`, waiting when `encodeQueueSize` passes 4)
    before the next frame is drawn. `gifenc` and `mp4-muxer` load with `import()`. Notes: "The GIF uses one palette of
    256 colors, so gradients are dithered.", "Transparency in a GIF is on or off.", "MP4 is drawn over white where the
    artboard has no background.", "The video was made smaller to fit 3840 px." When `pickCodec` gives null the MP4 job
    rejects with code `NO_H264`; main handles it (Task 35a).
  - `ExportDeps.video?(file: string, o: { artboard: string; format; fps?; matte?; width? }): Promise<{ bytes; notes }>`:
    main gets the design as `look` does (the tab's snapshot or `loadFile`), then asks the look window.
  - `exportDesign` with `format: 'gif' | 'mp4'`: one file per animated artboard, named as PNGs are; an artboard
    without `animation` is refused "<artboard> has no animation. Add some with gdocs design animate, or export a PNG.";
    GIF fps 1 to 50 (default 25), MP4 fps from the artboard; without `deps.video`, `RENDER_NEEDS_APP`; to `-` refused
    like PNG.
  - CLI `gdocs design export <file> --format gif|mp4 [--artboard] [--fps n] [--matte #hex] [--width px] [--out]`.

- [ ] **Step 1: Write the failing tests:** `exportDesign` gif with a fake `video` dep writes `Post.gif` atomically and
  passes fps 25 and the artboard id; `--fps 60` refuses "GIF frame rate must be from 1 to 50."; an unanimated artboard
  refuses with the message; without `video` gives `RENDER_NEEDS_APP`; mp4 with a fake writes `Post.mp4` and carries
  the dep's notes into `downgrades`.
- [ ] **Step 2: Run `node scripts/test.mjs design-export`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill and ops.md: the formats and flags.
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check** in an isolated instance: export the fixture as GIF and MP4 from the CLI; open both in a
  browser; the MP4 plays in Windows' Media Player; note the codec `pickCodec` chose.
- [ ] **Step 6: Commit** `feat(design): GIF and MP4 export, drawn frame by frame in the app`

### Task 35: Download as GIF or MP4

**Files:**
- Modify: `src/renderer/src/App.tsx` (`exportsFor.design`), `src/main/index.ts` (`designDownload` gif and mp4)
- Test: `test/design-export.test.ts`

**Interfaces:**
- Produces: `exportsFor.design` gains `['GIF (.gif)', 'gif']` and `['MP4 (.mp4)', 'mp4']`; they're disabled with the
  title "Add an animation first" when no artboard is animated. `designDownload(file, 'gif' | 'mp4')` uses the Replace
  dialog as other formats do; the toast lists the notes.

- [ ] **Step 1: Write the failing test:** `exportTargets` for gif on a two-artboard design where only one is animated
  lists one file named `<stem> <artboard>.gif`.
- [ ] **Step 2: Run `node scripts/test.mjs design-export`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-export`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): File > Download as GIF or MP4`

### Task 35a: Optional ffmpeg for MP4 (R68)

**Files:**
- Create: `src/core/design/ffmpeg.ts`
- Modify: `src/core/paths.ts` and `src/shared/types.ts` (`Settings.ffmpegPath?: string`), `src/main/index.ts` (`designExport`
  and `designDownload` mp4 fall back on `NO_H264`), `src/main/look.ts` (`renderFrames`), `src/renderer/src/design/video.ts`
  (`renderFrames`, PNG frames), `src/renderer/src/look/Look.tsx` (channel `design-frames`), `src/renderer/src/shell/Dialogs.tsx`
  (Settings field), `src/shared/ops.md`, `src/core/agentSkills.ts`, `README.md` (the instructions section)
- Test: `test/design-ffmpeg.test.ts` (new), `test/design-export.test.ts`

**Interfaces:**
- Consumes: `NO_MP4`, `FFMPEG_HELP_URL` and the `NO_H264` code (Tasks 33 and 34); `frameTimes`, `videoSize`.
- Produces, in ffmpeg.ts (R68), pure over injected dependencies so tests need no ffmpeg:
  - `type Run = (file: string, args: string[]) => Promise<{ code: number; stderr: string }>`; the real one is
    `execFile` with `windowsHide`, no shell and a 10 minute timeout.
  - `findFfmpeg(setting: string | undefined, deps: { exists(path: string): boolean; onPath(name: string): string | null
    }): string | null`: the setting when it's non-empty and exists, else `onPath('ffmpeg')`, else null. Used only after
    `pickCodec` gave null.
  - `encodeWithFfmpeg(ffmpeg: string, size: { width: number; height: number }, fps: number, frames: AsyncIterable<
    Uint8Array>, deps: { run: Run; tmp(): Promise<string> }): Promise<Uint8Array>`: writes each PNG to the temp folder
    as `frame-000001.png`, then runs `ffmpeg -y -framerate <fps> -i <dir>/frame-%06d.png -c:v libx264 -pix_fmt yuv420p
    -movflags +faststart <dir>/out.mp4`, reads `out.mp4`, and removes the folder on success or failure. A nonzero code
    throws `FFMPEG_FAILED = "ffmpeg couldn't make the video. Export a GIF instead."`.
  - `renderFrames(job)` in video.ts: the frame loop of `renderVideo`, but each frame goes out as PNG bytes
    (`canvas.toBlob`) over the `design-frames` channel to main one at a time, not encoded in the window.
  - Settings dialog: a "Path to ffmpeg (optional)" field with a Browse button and the line "Only used to make MP4 video
    when this PC can't. Leave it empty if ffmpeg is on your PATH." Saving an empty value removes the key.
  - Main's mp4 flow: `renderVideo`; on `NO_H264`, `findFfmpeg(getSettings().ffmpegPath, ...)`; found, stream
    `renderFrames` into `encodeWithFfmpeg` and add the note "The MP4 was made with ffmpeg."; not found, throw an error
    whose message is `NO_MP4` and whose text in the CLI and app ends with " How to add ffmpeg: " and `FFMPEG_HELP_URL`
    (the app shows it as a link that opens through `openExternal`). A test hook, `GAUZZADOCS_NO_H264=1`, makes the look
    window report `NO_H264` so the fallback can be tried on a PC that has an encoder.
  - README "Optional ffmpeg for MP4" section under Designs (the anchor `FFMPEG_HELP_URL` points to), first person, copy
    rules: my PC's video encoder makes MP4 when it can; when it can't I export a GIF, or install ffmpeg myself and
    gauzzaDocs uses it. gauzzaDocs doesn't ship it. Install: `winget install Gyan.FFmpeg` on Windows, `brew install
    ffmpeg` on a Mac, `sudo apt install ffmpeg` on Debian or Ubuntu; restart gauzzaDocs, or set the path in Settings.

- [ ] **Step 1: Write the failing tests.**
  - design-ffmpeg (fake paths and a fake `run`, no real ffmpeg): `findFfmpeg('C:\\tools\\ffmpeg.exe', { exists: () =>
    true, onPath: () => null })` returns that path; with `exists` false and `onPath` giving `ffmpeg` it returns
    `ffmpeg`; with an empty setting it goes straight to PATH; with neither it's null. `encodeWithFfmpeg('C:\\fake\\
    ffmpeg.exe', { width: 1080, height: 1080 }, 30, three frames, { run, tmp })` calls the fake `run` once with that
    exact file and args containing `-framerate`, `30`, the `frame-%06d.png` pattern, `libx264` and `yuv420p`; the temp
    folder held `frame-000001.png` to `frame-000003.png` when it ran; the bytes returned are what the fake wrote to
    `out.mp4`; the folder is gone afterwards; a fake `run` returning code 1 throws `FFMPEG_FAILED` and the folder is
    still gone.
  - design-ffmpeg copy: `NO_MP4` and `FFMPEG_FAILED` match `/^[\x20-\x7e]+$/` (ASCII), contain no em dash or " - ",
    no ", and " (no Oxford commas), start with a capital and end with a period, and `NO_MP4` equals exactly "This PC
    can't make MP4 video. Export a GIF instead, or add ffmpeg to make MP4 here.".
  - design-export: with a fake `video` dep that rejects `NO_H264` and no ffmpeg found, `exportDesign` mp4 fails with a
    message that starts with `NO_MP4` and ends with `FFMPEG_HELP_URL`; with a fake ffmpeg path found it writes
    `Post.mp4` and carries "The MP4 was made with ffmpeg." into `downgrades`; with a `video` dep that succeeds the fake
    `run` is never called (ffmpeg only when H.264 isn't there); a GIF export never calls `findFfmpeg`.
- [ ] **Step 2: Run `node scripts/test.mjs design-ffmpeg design-export`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill and ops.md: one line each ("MP4 needs this PC's H.264 encoder or an ffmpeg the user
  installed; otherwise export a GIF"). Settings: `ffmpegPath` is an optional key an older build keeps.
- [ ] **Step 4: Run `node scripts/test.mjs design-ffmpeg design-export`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check** in an isolated instance with a real ffmpeg installed: with `GAUZZADOCS_NO_H264=1`, export
  the fixture as MP4 from the CLI (it uses ffmpeg, plays in Windows' Media Player, the note shows); then with ffmpeg off
  the PATH and no setting: the message and its link; then set the path in Settings and try again. List processes
  afterwards: no ffmpeg left running.
- [ ] **Step 6: Commit** `feat(design): optional ffmpeg for MP4 when this PC has no H.264 encoder`

### Task 36: The timeline panel

**Files:**
- Create: `src/renderer/src/design/Timeline.tsx`, `src/renderer/src/design/timeline.ts` (pure)
- Modify: `src/renderer/src/design/DesignEditor.tsx` (time state, View > Timeline, keys), `src/renderer/src/design/Canvas.tsx`
  (draws at the time), `src/renderer/src/design/design.css`
- Test: `test/design-timeline.test.ts` (new)

**Interfaces:**
- Produces:
  - In timeline.ts: `timeScale(duration: number, width: number): { toX(s: number): number; toS(x: number): number;
    ticks: { s: number; major: boolean; label: string }[] }` (major ticks every 1, 2, 5 or 10 s so they're at least 60
    px apart, labels like `1s`, `1.5s`); `snapTime(s: number, fps: number): number` (to the nearest frame);
    `playheadAt(start: number, startClock: number, now: number, duration: number, loop: boolean): { s: number; done:
    boolean }`.
  - Editor state `time: number | null` (R51): null at rest. The canvas passes `seconds: time ?? undefined`.
  - Timeline panel at the bottom, shown when the artboard has `animation` or View > Timeline (a checked menu item, no
    key) is on: Play/Pause button (and K, checked free: no plain k), the time
    (`1.2s / 4s`), a ruler you click or drag to set the time (snapped to frames), "At rest" button (sets null), and
    fields Duration, Frame rate and Loop that send `timeline` ops (one undo step each). With no animation, an "Add
    animation" button runs `timeline { duration: 3 }`.
  - Playing draws with `requestAnimationFrame` at the clock's time (frames may drop), stops at the end unless looping.
  - Scrubbing changes no design and isn't a session.

- [ ] **Step 1: Write the failing tests:** `timeScale(4, 400)` maps 2 s to 200 and has majors at 0 to 4 every 1 s;
  `timeScale(60, 400)` has majors every 10 s; `snapTime(1.01, 30)` is 1; `playheadAt(0, 1000, 5500, 4, true)` is s 0.5
  not done, and with loop false s 4 done.
- [ ] **Step 2: Run `node scripts/test.mjs design-timeline`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-timeline`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): the timeline panel, playing and scrubbing`

### Task 37: Layer bars on the timeline

**Files:**
- Modify: `src/renderer/src/design/Timeline.tsx`, `src/renderer/src/design/timeline.ts`, `src/renderer/src/design/DesignEditor.tsx`
- Test: `test/design-timeline.test.ts`

**Interfaces:**
- Consumes: `applyAnimate` (Task 30), `texts.onEnd` (sessions), `timeScale`, `snapTime`.
- Produces:
  - `timelineRows(board: Artboard, open: Set<string>): { layer: Layer; depth: number }[]`: the artboard's layers front
    to back as the Layers panel lists them (groups expandable).
  - `barDrag(t: Timing | undefined, part: 'start' | 'end' | 'move', ds: number, duration: number): { start: number; end:
    number }`: a missing start reads 0 and a missing end the duration; move keeps the length within [0, duration];
    start never passes end minus one frame.
  - Each row: the layer's name (click selects it), a bar from start to end with the entrance and exit shown as shaded
    ends; dragging an edge or the middle previews with `applyAnimate` and commits one `animate` op on release (R56);
    Escape or pointercancel cancels; the editor's sessions ending cancels a drag under way.

- [ ] **Step 1: Write the failing tests:** `barDrag({ start: 1, end: 3 }, 'move', 2.5, 4)` is 2 to 4 (clamped); `'start'`
  with ds 5 stops one frame (1/30) before the end; `undefined` timing with `'end'` and ds -1 on a 4 s artboard is 0 to
  3; `timelineRows` with a collapsed group lists it once.
- [ ] **Step 2: Run `node scripts/test.mjs design-timeline`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-timeline`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): layer start and end bars on the timeline`

### Task 38: Keyframes on the timeline and in the panel

**Files:**
- Modify: `src/renderer/src/design/Timeline.tsx`, `src/renderer/src/design/timeline.ts`, `src/renderer/src/design/Props.tsx`
  (Keyframes section)
- Test: `test/design-timeline.test.ts`

**Interfaces:**
- Consumes: `applyAnimate`, `sample` (Task 25).
- Produces:
  - `keyMarks(l: Layer): { prop: TrackProp; at: number }[]` (every key, sorted) and `keyHere(l: Layer, prop: TrackProp,
    s: number): Keyframe | null` (within half a frame at 30 fps).
  - Rows show a diamond per key at its time; dragging a diamond previews and commits one `animate { removeKeys,
    keys }` (R56); a click selects it; Delete removes the selected key (one op).
  - Props, for one selected layer while the timeline shows: a Keyframes section, one line per prop (Move x, Move y,
    Scale, Turn, Opacity, Color; Color only where the layer has a fill), each with a diamond button "Add a keyframe at
    <time>" (value: the track's `sample` now, or the rest value: 0, 0, 1, 0, 1, the fill) or, when a key is at the
    playhead, its value field and an Ease select (Linear, Ease in, Ease out, Ease in and out, Step). Each change one
    `animate` op.

- [ ] **Step 1: Write the failing tests:** `keyMarks` of a layer with x keys at 0 and 2 and an opacity key at 1 is
  sorted by time; `keyHere` at 1.01 finds the opacity key and at 1.05 finds none.
- [ ] **Step 2: Run `node scripts/test.mjs design-timeline`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-timeline`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): keyframes on the timeline and in the panel`

### Task 39: The Animation section of the panel

**Files:**
- Modify: `src/renderer/src/design/Props.tsx` (Animation section), `src/renderer/src/design/design.css`
- Test: `test/design-timeline.test.ts`

**Interfaces:**
- Produces: `EFFECT_LABELS: Record<LayerEffect, string>` ("Fade", "Rise", "Drop", "Slide in from the left", "Slide in from
  the right", "Pop") and `TEXT_EFFECT_LABELS` ("Type in", "Fade", "Rise", "Pop", "Word swap") in timeline.ts. For the
  selected layers (one `apply` when several), an Animation section: Start and End (seconds, blank for none), Entrance
  and Exit selects (None plus the effects) each with a Length field, and for text layers a Text effect select with By
  (Word, Letter, Line; hidden for word swap), Stagger, Length and Hold (word swap only). Each change one `animate` op.
  Shown whether or not the timeline is open; the first change adds the artboard's animation (R50) and opens the
  timeline.

- [ ] **Step 1: Write the failing test:** every `LayerEffect` has a label, every text effect has one, and no label has an
  em dash or a hyphen used as punctuation.
- [ ] **Step 2: Run `node scripts/test.mjs design-timeline`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-timeline`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): entrance, exit and text effects in the panel`

### Manual pass C (after Task 39)

Isolated instance, light and dark, screenshots: Add animation, play, pause, scrub, At rest; a title rising by word,
word swap, a logo popping in; drag a bar's middle and edges; add a keyframe for Move x at 0 and 2, drag one, change its
ease, delete one; Escape mid-drag changes nothing; an agent edit while a bar is dragged; undo after each; `gdocs look
--frames 6`; Download GIF and MP4 and play both; a story size (1080x1920) MP4. Report failures to the owning tasks.

---

## Part C: the brand kit

### Task 40: A project's brand kit, and finding it

**Files:**
- Create: `src/core/design/kitStore.ts`
- Modify: `src/core/projects.ts` (`Project.kit`)
- Test: `test/design-kit.test.ts` (new)

**Interfaces:**
- Produces:
  - `Project.kit?: { id: string; path: string }` (R57).
  - In kitStore.ts: `setProjectKit(file: string, on: boolean): Promise<{ project: string; id: string } | null>` (reads the
    design's id; refuses outside a project: "<name> isn't in a project. Add its folder as a project first."; off clears
    `kit` when it names this design); `designIdOf(file: string): Promise<string | null>` (JSZip, design.json only, at
    most 64 MB); `findKit(file: string): Promise<{ path: string; id: string } | null>` (R66; updates the stored path when
    a scan finds the kit elsewhere); `kitOf(file: string): Promise<{ path: string; file: DesignFile } | null>` (loads it
    with `readDesignZip`).

- [ ] **Step 1: Write the failing tests** (temp home and a temp project folder): marking a design stores its id and path;
  renaming the kit file inside the project and calling `findKit` from another design finds it and updates the path; a
  kit moved outside the project gives null; a design outside any project is refused with the message; `kit` survives
  `renameProject`, `touchProject` and `addProject` on the same folder (an older build's writes do the same spread);
  a project with 3,000 designs stops scanning at 2,000.
- [ ] **Step 2: Run `node scripts/test.mjs design-kit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-kit`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): a project can name its brand kit, found again when moved`

### Task 41: Kit links and style ids in the format

**Files:**
- Modify: `src/shared/design/types.ts` (`KitItem`, `Design.kit`, style `id`), `src/shared/design/validate.ts` (kit items,
  style ids), `src/shared/ops/design.ts` (`style` gives ids; `style { ids: true }`)
- Test: `test/design-format.test.ts`, `test/design-kit.test.ts`

**Interfaces:**
- Produces:
  - `interface KitItem { itemId: string; name: string; kind: 'color' | 'component'; local?: string; ids?: Record<string,
    string> }`; `Design.kit?: { kitId: string; items: KitItem[] }` (R59); `Styles.colors[].id?`, `Styles.text[].id?`
    (R60).
  - Reading: items without a string `itemId`, `name` or a known `kind` are dropped with a note; a component item whose
    `local` names no component is dropped with a note; `ids` values must be valid ids; style ids valid ids, a duplicate
    dropped with a note. At most 10,000 items.
  - `style` op: every color or text style it adds gets `newId()`; `style { ids: true }` gives every style without one an
    id (summary "gave styles ids"; nothing to do is no change).

- [ ] **Step 1: Write the failing tests:** design-format: `NEW_KEYS` gains `['colorStyle', 'id']`, `['textStyle', 'id']`,
  `['kit', 'items']`; a design with a kit of a color and a component item reads back deep equal and survives the
  0.2.0 key lists; an item of kind `font` is dropped with a note. design-kit: `style { color: 'Brand=#1a73e8' }` adds
  an id; `style { ids: true }` fills the rest and is one undo step.
- [ ] **Step 2: Run `node scripts/test.mjs design-format design-kit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brand kit links and style ids in the format`

### Task 42: Linking kit items

**Files:**
- Create: `src/shared/design/kit.ts`
- Test: `test/design-kit.test.ts`

**Interfaces:**
- Produces, in kit.ts (pure):
  - `interface KitSource { design: Design; assets: Record<string, Uint8Array> }`
  - `KIT_PREFIX = 'kit/'`, `kitName(name: string): string`.
  - `linkColor(target: DesignFile, kit: KitSource, name: string): { file: DesignFile; ref: string }`: adds the color as
    `styles.colors` `{ name: 'kit/<name>', color }` and a `KitItem` (itemId the kit style's id, else its name), or
    refreshes an existing link; `ref` is `kit/<name>`. "The brand kit has no color named <name>."
  - `linkComponent(target: DesignFile, kit: KitSource, name: string): { file: DesignFile; local: string }` (R61): copies
    the kit component as `kit/<name>` with a new local id; inner layer ids kept unless the target uses them (then new,
    recorded in `ids`); paints naming kit styles become `kit/` refs (those colors linked); instances inside linked
    recursively (cycles stop at a component already linked in this call); every asset the copy needs copied. "The brand
    kit has no component named <name>."

- [ ] **Step 1: Write the failing tests:** a kit with color Brand (id `c1`) and component Card (a rect filled
  `style:Brand`, a text in a packed font, an image) linked into an empty design: one style `kit/Brand`, one component
  `kit/Card` whose rect is filled `kit/Brand`, both items in `design.kit.items`, the font and image assets present;
  linking Card into a design that already uses Card's rect id gives the rect a new id and records it in `ids`; linking
  twice keeps one copy; a component holding an instance of Badge links Badge too; a missing name throws.
- [ ] **Step 2: Run `node scripts/test.mjs design-kit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-kit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): link brand kit colors and components into a design`

### Task 43: Refreshing and detaching

**Files:**
- Modify: `src/shared/design/kit.ts`
- Test: `test/design-kit.test.ts`

**Interfaces:**
- Consumes: `linkColor`, `linkComponent` (Task 42); the style rename helper the `style` op uses (export it from
  designLayers.ts as `renameStyleRefs(design: Design, from: string, to: string): void` if it isn't exported).
- Produces:
  - `KIT_NOT_FOUND = 'Brand kit not found: using saved copies'`.
  - `refreshKit(target: DesignFile, kit: KitSource | null): { file: DesignFile; changed: boolean; notes: string[] }`
    (R62, R63): no kit or a kit with another id: the file unchanged and the note; else each item found by `itemId` (a
    color by id, else by name; a component by id) gets its copy updated (colors' value, components' root through the
    `ids` map with new collisions added), a renamed one renames the copy and its references; an item gone keeps its
    copy with "<name> isn't in the brand kit any more: using its saved copy."; `changed` false when nothing differs (so
    callers skip writing).
  - `detachKitItem(target: DesignFile, name: string): DesignFile` (R65): the copy becomes `<name>` (or `<name> 2`),
    references rewritten, the item removed (and `design.kit` when no items are left).

- [ ] **Step 1: Write the failing tests:** the kit's Brand changed to #ff0000 refreshes the copy and the rendered rect is
  red; Brand renamed Primary in the kit renames the copy to `kit/Primary` and every reference (layers, component roots,
  overrides); refresh with `null` gives the note and leaves the file deep equal; the item removed from the kit keeps
  its copy and notes it; refreshing twice reports `changed` false the second time; `detachKitItem(d, 'Brand')` in a
  design that already has Brand gives `Brand 2` and rewrites references.
- [ ] **Step 2: Run `node scripts/test.mjs design-kit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-kit`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): refresh brand kit copies, and detach an item`

### Task 44: The kit for agents

**Files:**
- Create: `src/shared/ops/designKit.ts` (op `kit`)
- Modify: `src/shared/ops/types.ts` (`OpServices.kit`), `src/shared/ops/designLayers.ts` (`styleRef` and `componentOf`
  follow R64; style and component ops refuse kit copies, R65), `src/shared/ops/design.ts` (dispatch, `read` sources),
  `src/core/ops/index.ts` (offline refresh), `src/cli/design.ts` (`kit`), `src/main/index.ts` (rpc `designKit`),
  `src/shared/ops.md`, `src/core/agentSkills.ts`, `src/shared/history/describe.ts`
- Test: `test/design-kit.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: Tasks 40 to 43.
- Produces:
  - `OpServices.kit?: KitSource | null` (null: looked for and not found).
  - Op `kit { action: 'link', kind: 'color' | 'component', name } -> { ref }`, `{ action: 'place', component: name, x?,
    y? } -> { id }` (links and adds an instance), `{ action: 'detach', name } -> { name }`, `{ action: 'list' } -> {
    colors, text, components, found }` (a read op). `describeOps`: "Linked brand kit items", "Detached a brand kit item".
  - `paintOf` / `styleRef`: `style:<name>` uses the own style, else links the kit's color of that name (R64); `style:kit/<name>`
    links when needed. `add --type instance --props '{"component":"kit/Card"}'` links Card.
  - `read`: the styles and components lines say `(brand kit)` or `(this design)`; with a kit link and no kit found the
    reply's notes hold `KIT_NOT_FOUND`.
  - Offline: `runDesignOffline` calls `kitOf` (Task 40) and `refreshKit` before applying any op that changes the design,
    and passes `services.kit`; read ops refresh in memory only.
  - CLI: `gdocs design kit <file>` marks the file as its project's kit (runs `style { ids: true }` on it first), `--off`
    unmarks, `--list` on any design lists the kit's items; with the app up, marking goes through rpc `designKit` so
    the window hears it.

- [ ] **Step 1: Write the failing tests:**
  - design-kit: `set { fill: 'style:Brand' }` with no own Brand and a kit holding Brand gives `kit/Brand` and the link;
    with an own Brand gives `Brand`; `style { remove: 'kit/Brand' }` throws the read only message; `kit { action:
    'place', component: 'Card' }` adds an instance of the copy; `read` marks `kit/Brand` as `(brand kit)`; an offline op
    on a design whose kit changed saves the refreshed copy (temp project, `runOffline`).
  - design-cli: `design kit <kit file>` marks it (projects.json holds its id) and `design kit <kit file> --off` clears
    it; `design kit <design> --list` lists Brand and Card.
- [ ] **Step 2: Run `node scripts/test.mjs design-kit design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: the brand kit paragraph (refer to kit items as `kit/<name>`, the design's own wins,
  `gdocs design kit --list`, detach for a one-off). ops.md: op `kit` and the references.
- [ ] **Step 4: Run `node scripts/test.mjs design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brand kit ops and commands for agents`

### Task 45: The kit in the editor

**Files:**
- Modify: `src/main/worker.ts` and `src/main/index.ts` (job `designKit`, kit-saved broadcast), `src/preload/index.ts`,
  `src/renderer/src/lib.ts`, `src/renderer/src/design/DesignEditor.tsx` (snapshot, refreshes)
- Create: `src/renderer/src/design/kitRefresh.ts`
- Test: `test/design-kit.test.ts`

**Interfaces:**
- Consumes: `kitOf`, `refreshKit`, `OpServices.kit`.
- Produces:
  - Worker job `designKit(file) -> { path: string; mtime: number; file: DesignFile } | null`, `api.designKit(file)`.
  - Main: after any save of a file that is some project's kit (`findKit` cache keyed by project), sends `kit-changed`
    `{ project }` to the window.
  - Editor (R62): fetches the kit on open (after fonts), refreshes the design in memory (no undo step, tab not marked
    changed), passes `services.kit` to every op, refetches on `kit-changed` for its project and when the tab becomes
    active and the kit's mtime moved, and refreshes after undo and redo from the kit it holds. A note shows once:
    `KIT_NOT_FOUND` or the item notes.
  - `kitRefresh(file: DesignFile, kit: KitSource | null): { file: DesignFile; changed: boolean; notes: string[];
    dirty: false }` in a new pure module `src/renderer/src/design/kitRefresh.ts`: `refreshKit` plus the rule that a
    refresh never marks the tab changed; the editor runs it on open, on `kit-changed`, on reactivation and on the file
    restored by undo or redo.

- [ ] **Step 1: Write the failing test:** with a temp home and project, `loadFile` of a design whose kit color changed
  then `kitRefresh` gives `changed: true` and `dirty: false`, the copy holds the new color, and the file's bytes on disk
  and its history version count are unchanged.
- [ ] **Step 2: Run `node scripts/test.mjs design-kit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-kit`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): open designs follow their brand kit`

### Task 46: The kit in the app

**Files:**
- Modify: `src/renderer/src/design/DesignEditor.tsx` (File menu item), `src/renderer/src/design/Library.tsx` (Brand kit
  section), `src/renderer/src/design/Props.tsx` (kit colors in the style picker), `src/renderer/src/shell/Projects.tsx`
  (kit badge), `src/renderer/src/design/design.css`
- Test: `test/design-kit.test.ts`

**Interfaces:**
- Produces:
  - `kitPanel(design: Design, kit: KitSource | null): { colors: { name: string; color: string; linked: boolean }[];
    text: { name: string }[]; components: { name: string; linked: boolean }[]; note: string | null }` in kit.ts (pure):
    from the live kit when found, else from the copies with `KIT_NOT_FOUND`.
  - File > "Use as this project's brand kit" (checked when it is; again unmarks; disabled with the title "Add this
    folder as a project first" outside a project), through `ending`.
  - Library: a Brand kit section (hidden when the design isn't in a project with a kit): color swatches (click fills
    the selection with `kit/<name>`), text styles (click applies by copy, R67; confirmed by Matt), components (Place), a linked item's
    Detach; the note when the kit isn't found. The style picker beside each color lists kit colors under "Brand kit".
  - Projects home view: the kit design's card shows a "Brand kit" badge.

- [ ] **Step 1: Write the failing test:** `kitPanel` with a kit holding Brand and Card and a design linking Brand gives
  Brand linked, Card not; with a null kit and a linked Brand copy, Brand from the copy and the note.
- [ ] **Step 2: Run `node scripts/test.mjs design-kit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `node scripts/test.mjs design-kit`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(design): brand kit in the File menu, the library panel and Home`

### Manual pass D (after Task 46)

Isolated instance: make a project, mark a kit design from the File menu (badge on Home), use a kit color and place a kit
component in another design, change the kit's color and save: the open design changes at once and its undo history
doesn't gain a step; close and reopen a third design: updated; rename the kit file: still found; remove the project:
the note shows and nothing changes; Detach a color and edit it; export SVG and insert into a .docx (resolved colors).
Screenshots light and dark.

### Task 47: README, skill read-through and the whole thing end to end

**Files:**
- Modify: `README.md` (Designs section), `src/core/agentSkills.ts`
- Test: manual

**Interfaces:**
- README Designs section, first person, copy rules, facts only: the pencil and brushes (built in, from SVG and .gbrush
  files), point editing and convert to path, the layers toolbar and menu, soft masks, align to the artboard, animation
  (effects, text effects, word swap, keyframes, the timeline), GIF and MP4 export, `look --at` and `--frames`, the
  brand kit; the "Optional ffmpeg for MP4" section from Task 35a (read through); multiple selection (Ctrl+Shift-drag to
  marquee from a layer); duplicate in place (Ctrl+J); the new commands in the short block. Nothing from release 3.

- [ ] **Step 1: Write the README section and read the skill text through, cutting repeats.**
- [ ] **Step 2: Run `npm test`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 3: Manual check** in an isolated instance, light and dark: an agent makes a kinetic Instagram post from the
  brand kit (kit colors, a pencil-brushed underline, a title rising by word, a word swap), checks it with `look
  --frames 6`, exports GIF and MP4; I open it, add a soft mask fade to a photo, retime a bar, and export again;
  screenshots of each.
- [ ] **Step 4: Commit** `docs(design): README for brushes, layers, animation and the brand kit`

---

## Constraint and focus map

| Global Constraint or Review Focus line | Built or tested in |
| --- | --- |
| One renderer for everything new | 11 (masks), 20 (brushes), 26, 28, 29 (motion), 31 (look), 34 (video) |
| Optional keys only, `writeProps` rules match reading, `pastLimit`, `NEW_KEYS` | 11, 12, 17, 24, 41 |
| Every gesture an op, one undo step, previews by the op's code, cancel changes nothing, flush ends sessions | 2, 4, 5, 7, 8, 9, 12, 16, 23, 36, 37, 38, 39 |
| Older builds share the home folder | 40 (projects.json), 22 (brushes folder), 45 (no version on open) |
| CSP, lazy encoders, no eval | 32, 33 (libraries checked), 34 (dynamic import in the look window) |
| Agent surface for every property and op | 2, 5, 7, 12, 16, 21, 30, 34, 44; read-through 47 |
| A UI for every per-item feature | 4, 5, 12, 23, 37, 38, 39, 46 |
| Shortcuts checked free, `e.code`, `ending` | 2 (Alt+H, Alt+V), 7 (Ctrl+Shift+N, Ctrl+J in place), 8 (brackets), 13 (Ctrl+Shift drag, read at the press), 14 (Ctrl+Shift+A), 16 (N), 36 (K) |
| Rendering needs the app | 31, 34, 35, 35a |
| One frame at a time | 34, 35a |
| ffmpeg optional, never bundled, run in main only, used only without H.264 | 35a |
| Copy rules | every task with copy; 4 and 39 test labels |
| Manual passes | A after 14, B after 23, C after 39, D after 46, end to end 47 |
| Focus: new keys survive 0.3.0 | 11, 17, 24, 41 tests |
| Focus: text effects in a rotated group, rest unchanged | 25, 26, 28 tests |
| Focus: pressure calligraphy doubling back, SVG and PDF | 18, 20 tests |
| Focus: kit missing | 43, 44 tests |
| Focus: soft mask in SVG, PDF and two tabs | 11, 12 tests |

**Type consistency:** `nearestSegment`, `insertAnchor`, `toggleSmooth`, `pointPress`, `EDIT_POINTS_HINT` (3, 4);
op `toPath` (5); `rowFlags`, `sharedValue`, `drawTarget`, `ARRANGE_KEYS`, `layerMenu`, `layerRows`, `canDropBelow`,
`brushChoices` (layerRows.ts: 6 to 10, 23); `maskMode`, `maskInvert` (11, 12); `pressAction`, `sameStyle`, `crumbs`
(13, 14); `StrokePoint`, `fitStroke`, `simplifyPoints`, `pressureAlong` (15, 16); `BrushDef`, `BUILTIN_BRUSHES`,
`checkBrush`, `parseBrushFile` (17, 21); `brushWidth`, `strokeOutline` (18 to 20, 23); library functions (22); `Ease`,
`TrackProp`, `Keyframe`, `Track`, `LayerEffect`, `TextEffect`, `Timing` (24); `ease`, `sample`, `effectState`, `Motion`,
`layerAt`, `frameTimes`, `unitState`, `swapWord` (25, 28, 29); `textUnits` (27); `AnimatePatch`, `applyAnimate`, ops
`animate`, `timeline` (30, used by 37 to 39); `lookTimes`, `animationNotes` (31); `frameDelays`, `flatten`,
`buildPalette`, `dither`, `GifWriter` (32); `videoSize`, `bitrate`, `pickCodec`, `Mp4Writer`, `NO_MP4` (33, 35a);
`renderVideo`, `ExportDeps.video` (34); `findFfmpeg`, `encodeWithFfmpeg`, `renderFrames`, `FFMPEG_FAILED`, `FFMPEG_HELP_URL`, `Settings.ffmpegPath` (35a); `duplicateOps` (7); `timeScale`, `snapTime`, `playheadAt`, `timelineRows`, `barDrag`, `keyMarks`,
`keyHere`, `EFFECT_LABELS` (36 to 39); `Project.kit`, `setProjectKit`, `findKit`, `kitOf`, `designIdOf` (40); `KitItem`
(41); `KitSource`, `linkColor`, `linkComponent`, `refreshKit`, `detachKitItem`, `KIT_NOT_FOUND`, `kitPanel` (42, 43,
46); `OpServices.kit`, op `kit` (44).

## Self-review

**Spec coverage (release 2):** timeline with play, scrub, start and end bars, keyframes and effect presets (36 to 39);
entrance and exit effects (25, 30, 39); keyframe tracks for position, scale, rotation, opacity and fill with easing
(24, 25); text effects by word, letter or line with typewriter, fade, rise, pop and word swap with hold (27 to 29);
`animation` per artboard with fps at most 60 and loop (24, 30, 36); GIF with one dithered palette, on/off transparency
over a matte, at most 50 fps and 25 by default (32, 34); MP4 flattened onto the background or white, WebCodecs plus a
muxer, and an optional user-installed ffmpeg when there's no H.264 encoder (33, 34, 35a); exports name downgrades (34, 35); `gdocs design animate` with `--at`, `--effect` and `--hold` (30);
`export` gif and mp4 (34); `look --at` and `--frames` with times on images and the four notes (31); frames one at a
time (34); brand kit marked by File menu or `gdocs design kit`, found by id and last path, nothing in the folder (40,
46); links with copies, live or copy with the exact note, never detaching on their own (42 to 45); kit changes reach
open designs at once and the rest on open, refresh not an undo step and saved with the next save (45); exports and
inserts use resolved items (copies are what draws, R58); Detach (43, 44); own wins, `kit/<name>`, `read` shows sources
(44). Matt's additions: pen icon (1), align to (2), point editing (3 to 5), pencil and brushes (15 to 23), layer
controls (6 to 9), masking (10 to 12), multiple selection (13, 14). Matt's answers are folded in: align as one block
confirmed (R30), Ctrl+Shift-drag marquee (R45, 13), optional ffmpeg (R68, 35a), Ctrl+J in place (R39, 7); defaults
confirmed: kit text styles by copy (R67), N (R33), Ctrl+Shift+A (R45), SVG plus `.gbrush` (R36).

**Spec conflicts, with rulings:** the reserved `kit.items[].copy` versus copies kept as `kit/` styles and components
(R58: older builds then draw kit items right, which `copy` alone couldn't give them); "draws from the live kit" done as
refreshing copies (R62, one renderer); spec's release 3 "brush" names painted layers, while the pencil's brushes are
vector strokes (named Brushes here; release 3 should call its tools Paint brush and Eraser); spec names no entrance
effect list (R48 picks six).

**Step scan, types, proportion:** checked; signatures above match the map; the plan is about four times the spec,
like 1b, with code only for the format types the implementers can't choose.
