# Design editor 1b: drawing by hand, logo tools and PDF (Implementation Plan)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish release 1 of the design editor: drawing tools, rotate, snapping, text editing and the pen on the
canvas, boolean ops and masks, the full properties panel with styles and components, File > Import SVG, PDF export,
icons on diagram nodes, and the fixes the 1a final review deferred.

**Architecture:** Nothing new draws a design: every preview and export still comes from `designToSvg`, which gains a few
options (Task 15). Every gesture on the canvas becomes ops through `applyDesignOp`, previewed with the op's own code
(`writeProps`, as `Canvas.edited` does today) and committed as one undo step. The canvas math (rotate, snap, tools,
caret, pen) lives in pure modules under `src/renderer/src/design/` with node tests, like `selection.ts`. Boolean ops
use paper.js; PDF goes through the app's existing `htmlToPdf` (Chromium) with one named `@page` per artboard.

**Tech Stack:** TypeScript, React 19, Electron 45, `paper` 0.12.18 (new, `paper/dist/paper-core.js`, loaded on first
use), `lucide-static` 1.82.0 (new dev dependency, icon source only), JSZip, `@pdf-lib/fontkit`, elkjs, node:test.

**Spec:** docs/superpowers/specs/2026-11-25-design-editor-design.md. Binding decisions from part 1a:
docs/superpowers/plans/2026-11-25-design-editor-1a-rulings.md (not reopened here). This plan is release 1 part b.

**Starts from:** the 0.2.0 release commit (326d851), the same as main.

**Left out on purpose:**
- Brand kit, the timeline, GIF and MP4 (spec: release 2). Brush, eraser and painted layers (release 3). The PDF rules
  for painted layers still apply once release 3 makes them.
- Comments pinned to a bare point on the canvas. Anchors already hold `x` and `y`; the spec asks for nothing more.
- The 1a parked item "sum per layer estimates before composing" (import of ~25,000 pattern shapes takes about 1 s
  before refusing). It's bounded, and no person has hit it.

**Rulings made while writing this plan** (spec silent or two readings possible):
- R1. Boolean ops are destructive, as in Illustrator's Pathfinder: the result is one `path` layer that takes the bottom
  layer's name, style and place. Undo brings the originals back. Live boolean groups aren't in the spec.
- R2. paper.js 0.12.18 does the boolean math. Checked while planning: `paper-core.js` runs in node with no DOM, keeps
  curves (a rect united with a circle gives `h`, `v` and `c` segments) and has no `eval` or `new Function`, so it runs
  under the window's CSP.
- R3. The pen draws new paths and edits the anchors and handles of `path` layers. Rectangles and ellipses aren't
  turned into paths by double-clicking (a boolean or `--type path` makes paths).
- R4. The eyedropper copies the fill of the layer under the pointer onto the selection. It doesn't sample pixels.
- R5. Text is edited through a hidden textarea, with the caret and selection drawn from `layoutText`, so what's typed
  shows exactly as it will render. One editing session is one undo step. Escape and clicking away both keep the text.
- R6. Holding Ctrl while dragging turns snapping off. View > Snap to layers turns it off for the session.
- R7. A stale thumbnail is redrawn when its design opens and kept in `GAUZZADOCS_HOME/thumbs`, not written into the
  file: opening a design never writes it or adds a version. The next real save writes the thumbnail into the file, as now.
- R8. Version history stores a design split at the byte level: every stored (uncompressed) asset of 64 KB or more is its
  own object, so a font or photo shared by versions is kept once. Rejoining gives the exact bytes. Images benefit too.
- R9. Diagram icons are names from a set of about 40 Lucide icons (ISC license) built into the app. Arbitrary SVG icons
  aren't taken: an agent that needs one can import SVG next to the node.
- R10. A PDF embeds a font when its fsType allows embedding (installable, editable or print and preview), which is wider
  than packing a font into a design (installable or editable only). Chromium subsets what it embeds.
- R11. File > Download into a folder asks before replacing files that are there. `gdocs design export` keeps
  replacing, as before (an agent re-exporting expects that).
- R12. "Font not installed" means some run's font is neither packed in the design nor installed on this PC, live and
  offline alike. Offline checks installed family names (fast, no font file is parsed), never the full face scan.
- R13. `--image` and the picture tool refuse files over 100 MB before reading them.
- R14. Undo keeps at most 100 steps and at most 256 MB of designs, always at least one step.

## Global Constraints

- One renderer: `designToSvg` draws every artboard everywhere, canvas previews and PDF pages included. New render
  options (Task 15) extend it; nothing else turns a design into SVG.
- Everything the person does on the canvas goes through `applyDesignOp` as ops, one gesture per undo step: a drag, a
  rotation, a drawn shape, a text editing session, a pen path, a node drag, a boolean. Previews use the op's own code
  (`writeProps`), as `Canvas.edited` does, and a cancelled gesture (Escape, pointercancel, lost focus) changes nothing.
- Hit tests and new geometry respect the rotation and scale of a layer and of every group holding it (`Placed.outer`,
  `Placed.matrix`, `deltaIn`).
- Snapping: "Snapping to edges, centers and other layers, with guides". Targets are the artboard's edges and center and
  every other visible layer's bounds edges and centers. Tolerance 6 screen px.
- Boolean operations are union, subtract, intersect and exclude. A clipping mask is a group with `clip: true` whose first
  child (the bottom one) masks the rest.
- SVG export never embeds fonts: text stays live with the family named, or becomes outlines when chosen. "Text as
  outlines" is the default for designs made from the logo preset (`design.textAsOutlines`).
- PDF: vector, one page per artboard at its own size; blur, shadow and painted layers become 300 dpi images; fonts are
  embedded as subsets when fsType allows, outlines otherwise.
- PNG, PDF, `gdocs look` and thumbnails need the app. Without it they fail with "Start gauzzaDocs to render designs.
  Editing and SVG export work without it." (`RENDER_NEEDS_APP`).
- A font file is packed into a design only when its OS/2 fsType is 0 or 8, registered as `gd-<first 12 hex of the asset
  hash>` (unchanged from 1a).
- The window's CSP has no `unsafe-eval`: libraries the window runs (paper) must not eval, and ELK never loads there.
- New libraries load only when used (`paper` on the first boolean, `elkjs` on the first layout).
- Format additions are optional fields only (`Design.textAsOutlines`, `Override.d`). `validateDesign` checks them, older
  files open unchanged, and the shared limits check covers them.
- Copy in UI, CLI, skill text and README: plain, sentence case, ASCII only, contractions, no em dashes, no dashes as
  punctuation, no Oxford commas, no invented facts. The README speaks in the first person.
- Tests: node:test, run with `npm test -- <name>` (scripts/test.mjs). The runner gives every run a temp
  `GAUZZADOCS_HOME`; tests that touch history, thumbnails or settings use it and never the real home folder. CI runs on
  ubuntu: tests that need Windows fonts skip when the font file is missing.
- Manual checks run an isolated instance (temp `GAUZZADOCS_HOME`, its own `--user-data-dir` and
  `--remote-debugging-port`) and stop only that instance, by its PID. Never kill every electron.exe, and never touch
  the installed app.

## Review Focus

- A layer inside a rotated or scaled group, rotated, resized, snapped, or drawn into while the group is entered: it
  lands where the pointer shows, and the guides line up with what's drawn. Tests in Tasks 6, 7 and 8.
- Text edited on the canvas across two runs (a bold word), with a line wrapping in a box, then undone: the bold word
  stays bold, the caret sits where the next letter appears, and one Ctrl+Z undoes the whole session. Tests in Task 9.
- A boolean on rotated shapes, a shape with a hole, shapes that only touch, and shapes that don't overlap: the result
  draws where the shapes were, holes stay holes, and an empty result is refused in plain words instead of leaving an
  empty layer. Tests in Task 11.
- PDF export of text in a font whose license forbids embedding, and of text whose font is missing: both still show (as
  shapes) and the reply says which. Tests in Task 15.
- Version history of a design whose packed font is shared by many versions: every version restores byte for byte, and
  cleanup or forgetting one version never deletes a part another still uses. Tests in Task 3.

---

## Amendment 1 (2026-11-28): Matt asked for per-corner radius and ten more tools. Tasks 12 to 12h run after Task 13 and before Task 14.

## New Global Constraints (add to the plan's list)

- An older build keeps new data. Every format addition is a new optional key on a kind of object that already exists:
  never a new layer type, never a new type for an existing key. 0.2.0's `validateDesign` keeps unknown keys and writes
  them back, so a file made here and saved by 0.2.0 loses nothing. A design without the new keys reads, draws and saves
  exactly as before.
- New lists are bounded in the shared limits check (`pastLimit`) and by reading: 8 shadows per layer, 1,000 guides per
  artboard, 1,000 columns or rows in a layout grid, 3 to 100 points on a polygon or star. Reading cuts past them with a
  note; ops refuse in reading's words.
- Editor aids (rulers, guides, the layout grid, spacing labels, snap guides) draw only in the canvas overlay.
  `designToSvg` never draws them, so no export, thumbnail, print or `gdocs look` shows them.
- New shortcuts are checked free in DesignEditor.tsx and App.tsx before they're assigned, matched by `e.code`, and
  handled only after `typing()` and `here` (Ctrl+Alt is AltGr on some layouts). Edit, Insert and Object items go through
  `ending` (Ruling 8). View toggles change no design, so they stay outside it, as Snap to layers does.
- Every new property and op reaches agents: `set`/`add` props or an op, a CLI surface (`--props` counts for a
  property), a line in src/shared/ops.md, the skill text in src/core/agentSkills.ts, and a phrase in
  src/shared/history/describe.ts for each new op.

## New Review Focus (add to the plan's list)

- A 1a design (one `shadow`, a uniform `radius`, none of the new keys) opens, draws and saves its design.json unchanged,
  and every new key is one 0.2.0 doesn't know, so it survives an older build. Tests in Tasks 12 (the key guard, which
  later tasks extend), 12c (legacy shadow output byte for byte).
- Corner radii bigger than the box, per corner, with an inside or outside border, rotated and flipped: the drawing, the
  boolean outline and the border's clip agree. Tests in Tasks 12 and 12b.
- Flip of a rotated layer, of several layers at once, and of a layer inside a rotated group: it mirrors in place, and
  flipping twice gives back the exact layer. Tests in Task 12.
- Several shadows, an inner shadow, negative spread and an outside border survive SVG export's `cleanSvg`, and nothing
  is cut off by the filter region. Tests in Tasks 12b and 12c.
- Text along a path longer than the path, on a closed ellipse, in all caps, edited on the canvas: glyphs stop at the end
  with overflow reported, the caret follows the path, and outlines (boolean, Text as outlines, stored glyphs) match
  what's drawn. Tests in Tasks 12e and 12h.

## Rulings made while writing this amendment

- R15. Format additions follow the first new Global Constraint. That's why per-corner radius is a second key, a single
  shadow keeps its old key, and polygon and star are `path` layers rather than new layer types (0.2.0 refuses to open a
  file with a layer type it doesn't know).
- R16. Per-corner radius: `radius` in an op or CLI takes a number, four numbers `[tl, tr, br, bl]` or the text
  `"8 8 0 0"`. Four equal values are stored as `radius: n`; otherwise as `radii: [tl, tr, br, bl]` with `radius`
  removed. `radii`, when present, wins over `radius`. Radii bigger than the box shrink together as CSS border-radius
  does (one factor, the smallest side over the sum of its two corners). A uniform radius still draws `<rect rx ry>`;
  per-corner draws a `<path>`. One helper (`cornerRadii`) serves the renderer, `outlineOf` and the border clip.
- R17. Shadows: `Shadow` gains `inner?: boolean` and `spread?: number` (px, negative shrinks). A layer's list is
  `shadows?: Shadow[]`, at most 8, in paint order (the first is drawn lowest). One plain drop shadow (not inner, no
  spread) is stored as `shadow`, as today; anything else as `shadows`, and never both. `shadowsOf(l)` reads either;
  a file holding both keeps `shadows` and drops `shadow` with a note. Drop shadows draw under the layer and inner
  shadows over it, clipped to it. `set { shadow }` still works and means a list of one.
- R18. Border alignment: `strokeAlign?: 'center' | 'inside' | 'outside'` on rect, ellipse and path (polygon and star
  included). Text, lines and connectors draw centered. Inside draws the stroke at twice its width clipped to the
  shape; outside, at twice its width clipped to everything but the shape (an even-odd clip of the stroke's reach and
  the shape, so a ring's hole counts as outside, and a path that overlaps itself counts its overlaps as outside).
  Clip paths, never masks, so PDF keeps it vector. The filter region already grows by the full stroke width, which
  covers outside.
- R19. Booleans combine filled areas only. Border width, alignment, caps and joins never change the result; the result
  takes the bottom layer's stroke, width, dash, alignment, caps and joins along with the fill it already takes.
- R20. Caps and joins: `cap?: 'butt' | 'round' | 'square'` and `join?: 'miter' | 'round' | 'bevel'` on every layer type
  that strokes (added to `COMMON` beside `stroke`). Left out means SVG's defaults (butt, miter), so nothing is written.
  SVG import maps `stroke-linecap` and `stroke-linejoin` onto them instead of noting "drawn plain".
- R21. Arrowheads: `line` and `path` layers take `arrow?: 'none' | 'start' | 'end' | 'both'`, drawn with the
  connector's filled triangle (4 stroke widths, in the stroke's color, a gradient's first stop). On a path they sit at
  the start of the first subpath and the end of the last. The panel offers them for lines and open paths. Connectors
  keep `end | both | none`.
- R22. Polygon and star are `path` layers with `shape?: { kind: 'polygon' | 'star'; count: number; ratio?: number }`:
  `count` sides or points (3 to 100, whole), `ratio` the star's inner radius over its outer (0.01 to 1, default 0.382).
  `d` is made to fill the box, the first point at the top middle, scaled so the points touch all four sides (a triangle
  in 100x100 is (50,0), (100,100), (0,100)). `set { shape }` makes `d` again; `set { d }` (a pen edit) drops `shape`;
  a resize scales `d` as for any path, so `shape` stays true. `add` takes `type: 'polygon' | 'star'` as a shorthand for
  a path with that shape (defaults: 3 sides, 5 points). Tools Polygon (Y) and Star (S).
- R23. Flip: op `flip { layers, axis: 'x' | 'y' }` mirrors the layers in place, in their parent's space (a layer in a
  rotated group flips along the group's axes), about the center of their combined boxes: each layer's `scaleX` (or
  `scaleY`) and `rotation` are negated and its box moves to its mirrored place. Connectors are skipped with a note
  (they follow their ends); only connectors is refused. Flipping twice gives the exact layer back. A diagram node
  flipped is pinned, as `set` pins it. Shift+H and Shift+V, and Object > Flip horizontal and Flip vertical.
- R24. Copy and paste style: `styleProps` reads a layer's look (the `STYLE_KEYS`: fill, stroke, width, dash, alignment,
  caps, joins, opacity, blend, shadows, blur, radius; for text the first run's font, size, weight, italic, spacing and
  line height, and its color as `fill`; Tasks 12d and 12e add arrows and decorations). Pasting writes only what each
  target's type takes. Op `pasteStyle { layers, from?, style? }`. Edit > Copy style (Ctrl+Alt+C) and Paste style
  (Ctrl+Alt+V) hold the style in memory for the app session, across design tabs, not on the system clipboard. A color
  style reference pasted into a design that lacks that style becomes its color.
- R25. Rulers, guides and the layout grid: rulers (View > Rulers, Shift+R) count px from the top left of the artboard in
  view. Guides are design data, `Artboard.guides?: { axis: 'x' | 'y'; at: number }[]` in artboard coordinates, made by
  dragging from a ruler, moved by dragging, removed by dragging off the artboard or back onto a ruler; each is one op
  and one undo step. `Artboard.grid?` holds a square grid size and column and row tracks. View > Guides and View >
  Layout grid (Ctrl+Shift+4) show or hide them for the session. Shown guides and grid lines are snap targets at the
  same 6 px; View > Snap to layers off (or Ctrl held) turns all snapping off. `gdocs read` names them on the artboard
  line.
- R26. Spacing labels: while layers are moved, the gap from the moving selection's bounds to the nearest layer on each
  side whose bounds overlap it on the other axis is drawn as a measure line with "<n> px" (rounded to 0.01, as the
  panel rounds). No neighbour on a side, no label. Not while resizing, and no equal-spacing hints (not asked for).
- R27. Underline, strikethrough and all caps are per run (`underline?`, `strike?`, `caps?`); layer-wide props set every
  run, as weight does. All caps changes only what's drawn and measured: each grapheme is uppercased on its own (so ß
  becomes SS), the text stays as typed, and caret stops stay at the typed graphemes. Underline and strikethrough are
  drawn by gauzzaDocs as filled rectangles in the run's color, from the font's own metrics (post underline position and
  thickness, OS/2 strikeout position and size; 0.1 em below, 0.3 em above and 0.05 em thick when missing), in every
  mode, live SVG text included, so they look the same everywhere. They're part of the text's outlines (booleans, Text
  as outlines, stored glyphs).
- R28. Text along a path: a text layer gains `onPath?: { d: string; offset?: number }`, `d` in the layer box's
  coordinates as a path layer keeps it, and the box is the path's. It's point text only, one line (a line break draws
  as a space), along the first subpath. Glyphs sit on the path by their advance centers, each turned to the path's
  direction there; align left starts at `offset` px, center centers on the path's middle, right ends at its end, and
  justify reads as left. Glyphs past the end aren't drawn and the layer reports overflow. Underline and strikethrough
  aren't drawn along a path (the panel greys them out); all caps is. The window and outlines use the placed glyph
  outlines; live SVG export writes `<text><textPath xlink:href>` with the path in `<defs>`, so Inkscape and
  Illustrator keep it as text on a path (glyph advances there come from the reader's fonts, as with all live text).
  Made from a rect, ellipse or path by op `textPath` (the shape goes unless `keep`), or by `set { onPath }`; edited on
  the canvas with the same session (R5), the caret drawn along the path.

---

---

### Task 1: Small fixes from the 1a review

**Files:**
- Modify: `src/core/design/lock.ts`, `src/renderer/src/lib.ts:139-144`, `src/renderer/src/App.tsx:880-890`,
  `src/core/design/export.ts`, `src/shared/ops/design.ts` (`exportOp`), `src/main/index.ts` (`designDownload`),
  `src/cli/design.ts` (`imageFile`), `src/shared/design/svgClean.ts` (constant)
- Test: `test/design-lock.test.ts`, `test/design-export.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Produces:
  - `sweepLeftovers(lock: string): Promise<void>` in `lock.ts`: removes `<lock>.*.probe` and `<lock>.*.stale` files in
    the lock's folder older than `LOCK_STALE_MS`. `withDesignLock` calls it after taking the lock. `folderTakesFiles`
    retries removing its probe for up to 1 s on EPERM or EBUSY.
  - The `export` op takes `idPrefix?: string` (letters, digits, `_` and `-`), passed to `designToSvg`.
    `designImage` passes `i<6 random hex>-`.
  - `ExportOptions.overwrite?: boolean` (default true). With false, `exportDesign` refuses before writing anything with
    `<file name> is already there.`
  - `exportTargets(file: string, o: ExportOptions, deps: ExportDeps): Promise<string[]>`: the paths `exportDesign` would
    write, from the `plan` op, nothing drawn.
  - `MAX_IMAGE_FILE = 100 * 1024 * 1024` in `svgClean.ts` beside `MAX_IMAGE_PIXELS`; `IMAGE_FILE_TOO_LARGE = "Pictures
    over 100 MB can't be placed."`.

- [ ] **Step 1: Write the failing tests**
  - design-lock: a probe whose removal fails twice with EPERM (through `lockIo.rm`) is still gone afterwards; a
    `.probe` and a `.stale` file dated 2 minutes back are gone after the next `withDesignLock`, and a fresh one stays.
  - design-export: two `designImage` calls on one design with a gradient give SVGs whose `id="..."` sets don't
    intersect; `exportDesign` with `overwrite: false` and an existing `<stem>.svg` throws `Post.svg is already there.`
    and leaves the old file's bytes; `exportTargets` for a two-artboard design into a folder lists
    `<stem> <artboard>.svg` twice.
  - design-cli (`imageFile` is exported from `src/cli/design.ts` for this): with `fs.readFileSync` replaced by a
    function that throws, `imageFile` on a sparse 101 MB file fails with the `IMAGE_FILE_TOO_LARGE` text, and on a
    file holding a PNG header that says 9000x9000 followed by 2 MB of zeros fails with "Images over 50 megapixels
    can't be placed." (both decided from at most the first 1 MB, read with `fs.openSync` and `fs.readSync`).
- [ ] **Step 2: Run `npm test -- design-lock design-export design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** `imageFile` stats first, reads the first 1 MB, checks `imageInfo` there, then reads the
  whole file (with `fs.readFileSync`) only when both checks pass. Move the doc comment at `lib.ts:139` down to `designImage`. The Download toast reads `Saved <name>` with no
  period after a file name, then `; ` and the notes: `Saved Post.svg; 1 layer was left out. Blend modes may be ...`.
  `designDownload` in main, for a folder: `exportTargets`, and when any exist, `dialog.showMessageBox` with message
  `Replace these files?`, detail `<n> of them are already in <folder name>: <names, first 5, "and N more">.`, buttons
  `Replace` and `Cancel`; Replace calls `exportDesign` as now, Cancel returns null.
- [ ] **Step 4: Run `npm test -- design-lock design-export design-cli`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(design): lock leftovers, insert ids, picture size first, ask before replacing downloads`

### Task 2: "Font not installed" says the same live and offline

**Files:**
- Modify: `src/core/systemFonts.ts`, `src/shared/design/keepFonts.ts` (`textFlags`), `src/shared/ops/design.ts`
  (`layerLine`), `src/shared/ops/types.ts` (`OpServices`), `src/core/ops/index.ts` (`applyOffline` read)
- Test: `test/design-pack.test.ts`

**Interfaces:**
- Produces:
  - `installedFamilies(): Promise<Set<string>>` in `systemFonts.ts`: `fontKey` of every installed family name, from the
    registry value names on Windows (`Arial Bold (TrueType)` gives `arial bold` and `arial`: the name with the type in
    brackets removed, and again without trailing style words Bold, Italic, Light, Medium, Semibold, Black, Regular,
    Condensed, Narrow) and from font file names elsewhere. Cached. It never parses a font file.
  - `OpServices.installed?: Set<string>` (fontKey'd families). `applyOffline` passes it for `read`.
  - `textFlags(layer, fonts, partial?: { installed: Set<string> })`: missing when some run is neither packed nor
    loaded (live) or neither packed nor in `installed` (partial). Outlined layers follow the same rule (R12).

- [ ] **Step 1: Write the failing test** `an outlined layer reports "font not installed" the same live and offline`:
  build a design whose text run names family "Gauzza Test" with stored `glyphs`. Live (`fontsFor` with a fetch that
  returns null) and offline (`partial` with an empty `installed`) both give `missingFont: true`. With the family
  installed (live fetch returns Liberation Sans bytes; offline `installed` holds `fontKey('Gauzza Test')`) both give
  false. A packed run gives false in both.
- [ ] **Step 2: Run `npm test -- design-pack`.** Expected: FAIL (offline gives false for the outlined layer).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-pack design-ops design-kind`.** Expected: PASS, and a test asserting
  `fontListing.calls` stays 0 for an offline read still passes.
- [ ] **Step 5: Commit** `fix(design): one rule for "font not installed", live and offline`

### Task 3: Version history keeps a shared font once

**Files:**
- Create: `src/core/history/split.ts`
- Modify: `src/shared/types.ts` (`HistoryVersion`), `src/core/history/store.ts`, `src/core/history/record.ts`,
  `src/core/history/manage.ts`, `src/core/history/cleanup.ts`
- Test: `test/history-split.test.ts`

**Interfaces:**
- Produces:
  - `HistoryVersion.split?: { thin: string; cuts: { at: number; hash: string; size: number }[] }`. `hash` stays the
    SHA-256 of the whole file, so every "same content" check is unchanged. When `split` is set there's no object named
    `hash`: the file is `thin` with each cut's bytes put back at `at` (offsets in the whole file, ascending).
  - In `split.ts`: `splitZip(bytes: Uint8Array): { thin: Uint8Array; cuts: { at: number; size: number; bytes:
    Uint8Array; ext: string }[] } | null`. It reads the central directory (reuse the walk in `scanZipEntries`), and cuts
    the data of every entry under `assets/` stored with method 0 and at least 64 KB. Null when nothing qualifies or the
    zip can't be read. `joinZip(thin: Uint8Array, cuts: { at: number; bytes: Uint8Array }[]): Uint8Array`.
  - In `store.ts`: `objectsOf(v: HistoryVersion): string[]` (`[hash]`, or `[thin, ...cut hashes]`) and
    `mainObject(v): string` (`split.thin ?? hash`); `storeVersion(bytes, ext): Promise<{ hash; split?; stored: { hash;
    created; stamp? } }>` (splits `.gdesign` only, stores cuts with `storeObject(bytes, ext)` so fonts are gzipped and
    pictures stored as they are); `versionBytes(v): Promise<Uint8Array | null>` (joins and checks the SHA-256 against
    `hash`, null on mismatch).
  - Every reader and every reference count goes through these: `showVersion` and `restoreVersion` (manage.ts) use
    `versionBytes`; `forgetHistory`, `hashesUsedElsewhere`, cleanup's `refs`, `usage` and `bakOnly` use `objectsOf`;
    `recordVersion` stores with `storeVersion`; `dropReplaced` judges `mainObject(latest)` and checks every earlier
    version's `objectsOf` (cuts are never dropped there: cleanup's 24 hour rule covers them).

- [ ] **Step 1: Write the failing tests** (the runner's temp `GAUZZADOCS_HOME`):
  - `splitZip` then `joinZip` gives the exact bytes of a .gdesign holding a 1 MB packed font and a 200 KB PNG; a 10 KB
    asset isn't cut; a non-zip gives null.
  - Five versions of a design that differ only in one layer's x and share a 1 MB font: the objects folder grows by
    under 1.3 MB in all, and `showVersion` returns each version's exact bytes.
  - `restoreVersion` of version 1 writes the exact bytes.
  - Cleanup that drops versions 1 to 4 keeps the font object (version 5 uses it); `forgetHistory` then removes it when
    no other history uses it, and keeps it when another design's history does.
  - An index written before this change (no `split`) still shows and restores.
- [ ] **Step 2: Run `npm test -- history-split`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- history`.** Expected: every history test passes.
- [ ] **Step 5: Commit** `fix(history): keep a design's big assets once across versions`

### Task 4: .docx keeps picture alt text and width

**Files:**
- Modify: `src/core/formats/doc.ts`
- Test: `test/doc-docx.test.ts`

**Interfaces:**
- Produces, in `doc.ts`: `imageFacts(documentXml: string): { alt: string; width: number }[]` (each drawing's
  `wp:docPr descr` and `wp:extent cx` / 9525, in document order) and `withImageFacts(html: string, facts):
  string`, which sets `alt` and `width` on the nth `<img>` that lacks them.

- [ ] **Step 1: Write the failing test** `a picture keeps its alt text and width through .docx`: `docBytes('a.docx',
  '<p><img src="data:image/png;base64,..." alt="Signup flow" width="320"></p>')`, write it, `loadFile` it: the html has
  `alt="Signup flow"` and `width="320"`. Do it twice (save the loaded html again) and it still holds.
- [ ] **Step 2: Run `npm test -- doc-docx`.** Expected: FAIL. Note which half loses each (html-to-docx writing, or
  mammoth reading) in the report.
- [ ] **Step 3: Implement.** Reading: `withImageFacts` on mammoth's html. Writing: when html-to-docx leaves `descr`
  empty or the extent wrong, set them in its `word/document.xml` in image order before returning the bytes.
- [ ] **Step 4: Run `npm test -- doc`.** Expected: PASS.
- [ ] **Step 5: Commit** `fix(doc): pictures keep alt text and width through .docx`

### Task 5: Undo within a memory budget, and stale thumbnails redrawn on open

**Files:**
- Create: `src/renderer/src/design/undo.ts`
- Modify: `src/renderer/src/design/DesignEditor.tsx` (`commit`, open), `src/core/files.ts` (`designThumbnail`),
  `src/main/index.ts` and `src/main/worker.ts` (job `designThumbCache`), `src/renderer/src/lib.ts`
- Test: `test/design-undo.test.ts`

**Interfaces:**
- Produces:
  - `designWeight(d: Design): number` in `undo.ts`: about how many bytes a design's objects take (2 per string
    character, 8 per number, 48 per object or array), one walk with a stack, memoized per design object in a WeakMap.
    Assets aren't counted (steps share them).
  - `trimUndo<T extends { file: DesignFile }>(steps: T[], most = 100, budget = 256 * 1024 * 1024): T[]`: drops the
    oldest until both fit, keeping at least the newest. `commit` uses it in place of the `MAX_UNDO` shift.
  - `designThumbCache(file: string, png: Uint8Array)` (worker job, `api.designThumbCache`): writes
    `<GAUZZADOCS_HOME>/thumbs/<sha256 of the canonical path>.png` and a `.json` beside it with the file's size and
    mtime. `designThumbnail(file)` returns the cached PNG when the file's thumbnail is stale or missing and the size
    and mtime still match.
  - On open, when `thumbnailStale` is set or there's no thumbnail, the editor draws the first artboard at
    `THUMBNAIL_SIDE` with `rasterize` once its fonts load and sends it to `designThumbCache` (R7).

- [ ] **Step 1: Write the failing tests:**
  - `designWeight` of a design holding a 1,000,000 character text is between 2 MB and 3 MB; asking twice walks once
    (memo).
  - `trimUndo` with 150 small steps keeps 100; with steps of 100 MB each keeps 2; with one 300 MB step keeps it.
  - `designThumbnail` on a stale design gives null, then the cached PNG after `designThumbCache`, then null again once
    the file's mtime moves.
- [ ] **Step 2: Run `npm test -- design-undo`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-undo design-kind`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Manual check** in an isolated instance: `gdocs design add --offline` on a closed design, open it, go
  back Home: its card shows the new thumbnail and the file's mtime didn't change.
- [ ] **Step 6: Commit** `fix(design): undo within 256 MB, stale thumbnails redrawn when a design opens`

### Task 6: Rotate handle

**Files:**
- Modify: `src/renderer/src/design/selection.ts`, `src/renderer/src/design/Canvas.tsx`,
  `src/renderer/src/design/Props.tsx` (a Rotation field, degrees), `src/renderer/src/design/design.css`
- Test: `test/design-selection.test.ts`

**Interfaces:**
- Produces, in `selection.ts`:
  - `rotateHandle(p: Placed, zoom: number): Point`: 24 screen px past the middle of the top edge, along the layer's up
    direction as drawn.
  - `rotationFor(p: Placed, from: Point, to: Point, snap: boolean): number`: the layer's new `rotation` when the pointer
    moves from `from` to `to` (artboard points) around its drawn center, net of its groups' turn, in (-180, 180], rounded
    to 0.01; `snap` (Shift) rounds to 15 degrees.
- Canvas: one selected, unlocked, non-connector layer shows the handle (a circle, cursor `grab`, a short line to the
  top edge). The drag previews `set { rotation }` and commits it on release (one undo step); Escape cancels.

- [ ] **Step 1: Write the failing tests:**
  - A 100x100 rect at 0 dragged from its top middle to its right middle gives 90; Shift at 47 degrees gives 45.
  - The same rect inside a group rotated 30: dragging the pointer to 90 degrees on the artboard gives 60.
  - With rotation 170, a drag of +20 gives -170.
  - `rotateHandle` of a rect rotated 90 sits to its right.
- [ ] **Step 2: Run `npm test -- design-selection`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-selection`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Manual check:** rotate a layer and a group; undo each with one Ctrl+Z; screenshot.
- [ ] **Step 6: Commit** `feat(design): rotate handle`

### Task 7: Snapping and guides

**Files:**
- Create: `src/renderer/src/design/snap.ts`
- Modify: `src/renderer/src/design/Canvas.tsx` (move, resize), `src/renderer/src/design/DesignEditor.tsx` (View > Snap
  to layers, checked by default, kept for the session), `src/renderer/src/design/design.css` (guide color)
- Test: `test/design-snap.test.ts`

**Interfaces:**
- Produces, in `snap.ts` (artboard coordinates throughout):
  - `interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number }`
  - `interface Targets { xs: number[]; ys: number[]; boxes: Box[] }`
  - `snapTargets(board: Artboard, skip: Set<string>): Targets`: the artboard's left, center and right (xs) and top,
    middle and bottom (ys), and each visible layer's bounds (`transformedBounds` through its groups) edges and centers,
    except layers in `skip` and their children and ancestors.
  - `snapBox(box: Box, t: Targets, tolerance: number): { dx: number; dy: number; guides: Guide[] }`: the nearest target
    within tolerance for each axis, trying the box's left, center and right (top, middle, bottom); a guide spans the
    snapped box and every box sharing that line.
  - `snapPoint(pt: Point, t: Targets, tolerance: number): { pt: Point; guides: Guide[] }`.
- Canvas: a move snaps the moving selection's artboard bounds and converts the shift with `deltaIn`; a resize snaps the
  dragged handle's point; tolerance `6 / zoom`; Ctrl held skips snapping; guides draw in the overlay while dragging.

- [ ] **Step 1: Write the failing tests:**
  - A 100x100 box at x 497 on a 1000 wide artboard snaps its center to 500 (dx 3) with an x guide at 500.
  - A box 8 px from another layer's left edge with tolerance 6 doesn't snap; at 5 px it does.
  - A layer inside a group rotated 45 is a target by its rotated bounds.
  - `skip` leaves out the moving layer and its children.
  - A box snaps on both axes at once and reports two guides.
- [ ] **Step 2: Run `npm test -- design-snap`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-snap design-selection`, `npx tsc --noEmit`.** Expected: PASS.
- [ ] **Step 5: Manual check:** drag a layer to the artboard center and to another layer's edge (guides show), hold
  Ctrl (no snap), turn View > Snap to layers off; screenshot with guides showing.
- [ ] **Step 6: Commit** `feat(design): snapping to the artboard and other layers, with guides`

### Task 8: Drawing tools

**Files:**
- Create: `src/renderer/src/design/tools.ts`, `src/renderer/src/design/Tools.tsx` (the tool strip)
- Modify: `src/renderer/src/design/Canvas.tsx`, `src/renderer/src/design/DesignEditor.tsx` (keys, Insert menu),
  `src/renderer/src/design/design.css`
- Test: `test/design-tools.test.ts`

**Interfaces:**
- Consumes: `snapPoint`, `snapTargets` (Task 7); `deltaIn`, `hitTest`, `placeAll` (selection.ts).
- Produces, in `tools.ts`:
  - `type Tool = 'select' | 'rect' | 'ellipse' | 'line' | 'pen' | 'text' | 'image' | 'connector' | 'eyedropper' | 'hand'`
  - `TOOL_KEYS: Record<string, Tool>`: `v` select, `r` rect, `o` ellipse, `l` line, `p` pen, `t` text, `x` connector,
    `i` eyedropper, `h` hand. The picture tool is Ctrl+Shift+K. Keys work only when focus isn't in a field.
  - `TOOL_LABELS: Record<Tool, string>`: "Move (V)", "Rectangle (R)", "Ellipse (O)", "Line (L)", "Pen (P)", "Text (T)",
    "Picture (Ctrl+Shift+K)", "Connector (X)", "Eyedropper (I)", "Hand (H)".
  - `shapeFromDrag(tool: 'rect' | 'ellipse' | 'line', from: Point, to: Point, mods: { shift: boolean; alt: boolean },
    toParent: (p: Point) => Point): { type: string; props: Record<string, unknown> }`: points are artboard points mapped
    by `toParent` (the inverse of the entered group's `outer`). Shift keeps a square (or a 45 degree line), Alt draws
    from the center. A click with no drag (under 3 screen px) makes a 100x100 shape centered on the click (a line 100 px
    long to the right). Props: rect and ellipse `fill: '#d9d9d9'`; line `stroke: '#000000'`, `strokeWidth: 2`.
    Coordinates rounded to 0.01.
- Canvas behaviour:
  - Shapes, line: drag previews, release commits one `add` with `parent` set to the entered group (if any), then selects
    the new layer and returns to `select`. Snapping uses `snapPoint` on both ends.
  - Picture: a hidden `<input type="file" accept="image/png,image/jpeg,image/gif,image/webp">`. A file over
    `MAX_IMAGE_FILE` is refused with `IMAGE_FILE_TOO_LARGE` before reading; otherwise one `add --type image` with the
    data URL, centered on the artboard in view.
  - Connector: press on a layer, release on another: one `add --type connector` with `from`, `to`, `route:
    'orthogonal'`, `arrow: 'end'`. Released on nothing: "Drop on another layer to connect them."
  - Eyedropper (R4): with layers selected, a click sets their `fill` to the fill of the topmost layer under the pointer
    (one op). With nothing selected: "Select a layer first, then pick its color from another."
  - Hand: dragging pans, as Space-drag does.
  - Text and pen are wired in Tasks 9 and 10; until then their buttons show and do nothing.

- [ ] **Step 1: Write the failing tests** for `shapeFromDrag`: a drag from (10,10) to (110,60) gives a 100x50 rect at
  10,10; Shift makes it 100x100; Alt from (100,100) to (150,120) gives a 100x40 rect at 50,80; a click at (200,200)
  gives a 100x100 ellipse at 150,150; a line drag from (0,0) to (100,40) with Shift ends at 45 degrees; inside a group
  rotated 90 (`toParent` from its `outer`), the props' box is in the group's space; `TOOL_KEYS.r === 'rect'`.
- [ ] **Step 2: Run `npm test -- design-tools`.** Expected: FAIL.
- [ ] **Step 3: Implement** `tools.ts`, then the strip (above the canvas, icon buttons with `TOOL_LABELS` tooltips, the
  current tool pressed) and the canvas modes.
- [ ] **Step 4: Run `npm test -- design-tools`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** draw each shape, a line, a picture, a connector between two shapes; drag one end shape
  and see the connector follow; use the eyedropper; each is one Ctrl+Z; screenshots in light and dark.
- [ ] **Step 6: Commit** `feat(design): drawing tools, pictures, connectors and the eyedropper`

### Task 9: Editing text on the canvas

**Files:**
- Create: `src/renderer/src/design/textEdit.ts`
- Modify: `src/shared/design/text.ts` (export what caret stops need), `src/renderer/src/design/Canvas.tsx`,
  `src/renderer/src/design/DesignEditor.tsx`, `src/renderer/src/design/design.css`
- Test: `test/design-textedit.test.ts`

**Interfaces:**
- Consumes: `layoutText`, `textRuns` (text.ts); `edited` preview (Canvas); the text tool (Task 8).
- Produces, in `textEdit.ts`:
  - `interface CaretStop { index: number; line: number; x: number; y: number; height: number }` in the layer's box
    coordinates; `index` counts UTF-16 units of the plain text (`runs.map(r => r.text).join('')`).
  - `caretStops(layer: TextLayer, fonts: FontSource): CaretStop[]`: one stop before each grapheme and one at the end of
    every line, from `layoutText`'s spans, measuring prefixes with the same shaping.
  - `caretAt(stops: CaretStop[], pt: Point): number` (nearest line, then nearest x) and `caretMove(stops, index,
    dir: 'up' | 'down'): number` (same x on the next visual line).
  - `spliceRuns(runs: TextRun[], start: number, end: number, insert: string): TextRun[]`: inserted text takes the style
    of the character before `start` (the first run's at 0); runs left empty go, but at least one run stays.
- Canvas behaviour (R5):
  - Double-click a text layer, Enter on a selected one, or a click with the text tool (a drag makes a box) starts a
    session. A hidden textarea holds the plain text and focus; every input previews `set { runs: spliceRuns(...) }`
    (or, for a new layer, `add --type text` with mode point, or box for a drag) through `edited`.
  - The caret and selection are drawn in the overlay from `caretStops` through the layer's matrix. Up and Down use
    `caretMove`; a click inside the layer places the caret with `caretAt`; Shift-click extends.
  - Escape, a click outside or switching tools ends the session: one op if anything changed; a new layer left empty
    adds nothing. Ctrl+Z during a session undoes typing in the textarea, not the design.
  - IME composition shows in the preview as it's typed.

- [ ] **Step 1: Write the failing tests** (Liberation Sans):
  - "Hello world" as point text has 12 stops with rising x on one line; the last stop's x equals the line width.
  - The 300 px box text from design-render's wrap test: the stop at the first character of line 2 has x 0 and line 1.
  - `caretAt` at a point just right of the middle of "o" in "Hello" gives 5.
  - `caretMove` down from index 2 lands on line 2 at the nearest x.
  - `spliceRuns` of [{ "Hello ", regular }, { "world", bold }] inserting "big " at 6 makes it regular; inserting at 7
    makes it bold; deleting 0 to 11 leaves one empty regular run.
- [ ] **Step 2: Run `npm test -- design-textedit`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-textedit design-render`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** type into a new point text and a new box text, edit a word in the middle of a bold run,
  type with the Windows emoji panel, undo the session with one Ctrl+Z; screenshot the caret in a wrapped box.
- [ ] **Step 6: Commit** `feat(design): edit text right on the canvas`

### Task 10: Pen and path editing

**Files:**
- Create: `src/renderer/src/design/pen.ts`
- Modify: `src/renderer/src/design/Canvas.tsx`, `src/renderer/src/design/design.css`
- Test: `test/design-pen.test.ts`

**Interfaces:**
- Consumes: `parsePath`, `withoutArcs`, `pathBounds`, `pathToString` (path.ts); `snapPoint` (Task 7).
- Produces, in `pen.ts`:
  - `interface Anchor { x: number; y: number; in?: Point; out?: Point }` (handles as absolute points)
  - `toLayerPath(anchors: Anchor[], closed: boolean): { x: number; y: number; width: number; height: number; d: string }`:
    the box is the path's bounds (curve extremes included) and `d` is in the box's coordinates, as `path` layers keep it.
  - `anchorsOf(d: string, box: Box): { anchors: Anchor[]; closed: boolean }[] | null`: one entry per subpath; quadratic
    segments become cubic; null for data it can't edit (arcs are converted first with `withoutArcs`).
  - `moveAnchor(a: Anchor[], i: number, to: Point): Anchor[]` (handles move with it), `moveHandle(a, i, which: 'in' |
    'out', to: Point, mirror: boolean): Anchor[]` (mirror keeps the other handle opposite at its own length),
    `deleteAnchor(a, i): Anchor[]`.
- Canvas behaviour (R3):
  - Pen: a click adds a corner anchor; a drag pulls out mirrored handles (Alt breaks the mirror); a click on the first
    anchor closes the path; Enter or Escape finishes it open. Fewer than 2 anchors adds nothing. One `add --type path`
    with `stroke: '#000000'`, `strokeWidth: 2`, `fill: 'none'`, into the entered group, mapped by its inverse `outer`.
  - Double-click a `path` layer (or Enter on one) edits it: anchors and handles drawn through the layer's matrix; a drag
    commits one `set { d }` with the new box (x, y, width, height); Delete removes the chosen anchor; Escape leaves.
    Rotated and scaled paths are edited in their own box space.

- [ ] **Step 1: Write the failing tests:** two corner anchors (0,0) and (100,0) give `d` "M0 0L100 0" with box 100x0;
  a dragged second anchor gives a `C` segment and a box that includes the curve's bulge; `anchorsOf(toLayerPath(x))`
  gives back the same anchors (to 0.01) for an open and a closed path with two subpaths; `moveHandle` with mirror keeps
  the opposite handle on the line through the anchor; deleting the middle of three anchors leaves two.
- [ ] **Step 2: Run `npm test -- design-pen`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-pen`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** draw a closed curved shape, edit one anchor and one handle of it, and of an imported
  logo path; undo each step; screenshot node editing.
- [ ] **Step 6: Commit** `feat(design): the pen, and editing a path's anchors and handles`

### Task 11: Boolean operations and masks

**Files:**
- Create: `src/shared/design/boolean.ts`
- Modify: `package.json` (`"paper": "0.12.18"` in dependencies), `src/shared/ops/design.ts` (ops `boolean`, `mask`,
  `unmask`; the header comment), `src/cli/design.ts`, `src/renderer/src/design/DesignEditor.tsx` (Object menu and
  shortcuts), `src/renderer/src/design/Props.tsx` (four buttons when two or more shapes are selected),
  `src/core/agentSkills.ts`, `src/shared/ops.md`, `src/shared/history/describe.ts`
- Test: `test/design-boolean.test.ts`

**Interfaces:**
- Produces:
  - `type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude'`
  - `booleanPaths(op: BooleanOp, shapes: string[]): Promise<string>` in `boolean.ts`: absolute path data in, absolute
    path data out ('' when nothing is left). It loads `paper/dist/paper-core.js` on first use into one `PaperScope`
    set up at 1x1, never inserts items, and works through the shapes bottom to top (subtract takes every shape above
    away from the bottom one).
  - `outlineOf(design: Design, board: Artboard, l: Layer, fonts: FontSource): string`: a layer's filled area as
    absolute artboard path data, with its own and its groups' rotation and scale baked in: rect (corner radius
    included), ellipse, path (nonzero) and text (glyph outlines). Anything else throws `OpError("<name> can't be
    combined: only rectangles, ellipses, paths and text can.")`.
  - Op `boolean { layers, operation, name? }` -> `{ id }` (R1): two or more layers ("Pick two or more shapes for a
    boolean."), on one artboard; the result goes where the bottom layer was, mapped into its parent's space, with its
    name (or `name`), fill, stroke, opacity and blend; the others are deleted. Empty: intersect and exclude refuse with
    "These shapes don't overlap, so nothing is left."; subtract with "Nothing is left once the shapes on top are taken
    away."
  - Op `mask { layers, name? }` -> `{ id }`: groups siblings as `group` does, with `clip: true`; the bottom one masks
    the rest ("Pick two or more layers: the bottom one becomes the mask."). `unmask { layer }` -> `{ id }` sets `clip`
    false.
  - CLI: `gdocs design boolean <file> --layers a,b --op union|subtract|intersect|exclude [--name]`,
    `gdocs design mask <file> --layers a,b [--name]`, `gdocs design unmask <file> --layer g`.
  - Editor: Object menu items Union, Subtract, Intersect, Exclude, Use as mask (Ctrl+Alt+M) and Release mask.
  - Skill: a logo example combining an ellipse and a rect with `boolean`, and masking a photo with `mask`.

- [ ] **Step 1: Write the failing tests:**
  - Union of a 100x100 rect and a circle of radius 40 at (100,50) gives one path layer whose `d` holds `C` (curves
    kept) and whose box is 140x100.
  - Subtract leaves the circle's bite out: a point at (95,50) is outside the result and (10,10) inside (check with
    paper's `contains` or a scanline in the test).
  - A ring (a path with a hole, nonzero with opposite winding) unioned with a small rect keeps the hole.
  - Two rects rotated 45 inside a group rotated 30: the result's bounds match their drawn union's bounds to 0.5 px.
  - Intersect of two shapes that don't overlap refuses with the plain message, and the design is unchanged.
  - Shapes that touch along an edge union into one contour.
  - A text layer subtracted from a rect leaves letter-shaped holes (the result's `d` has more than one subpath).
  - `mask` of [photo, ellipse] where the ellipse is the bottom: the group has `clip: true` and the ellipse first;
    `unmask` clears it.
  - `describeOps(['boolean'], 'design')` reads "Combined shapes".
- [ ] **Step 2: Run `npm test -- design-boolean`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check** in the built app (the window's CSP): select two shapes, Union from the Object menu, then
  Use as mask on a picture and a circle; screenshot.
- [ ] **Step 6: Commit** `feat(design): boolean operations and clipping masks`

### Task 12: The properties panel, align and distribute, corner radius per corner, and flip

**Files:**
- Create: `src/shared/design/shapes.ts` (shape geometry shared by the renderer, booleans and ops),
  `test/fixtures/known-0.2.0.json`
- Modify: `src/shared/design/types.ts` (`radii`), `src/shared/design/validate.ts`, `src/shared/design/render.ts`
  (`shapeEl`), `src/shared/design/boolean.ts` (`rectSegs` moves to shapes.ts), `src/shared/ops/designLayers.ts`
  (`radius`, `mirrored`), `src/shared/ops/design.ts` (op `flip`, header comment), `src/cli/design.ts` (`--radius`
  takes four, `flip`), `src/renderer/src/design/Props.tsx`, `src/renderer/src/design/DesignEditor.tsx` (keys, Object
  menu), `src/renderer/src/design/design.css`, `src/core/agentSkills.ts`, `src/shared/ops.md`,
  `src/shared/history/describe.ts`
- Test: `test/design-format.test.ts`, `test/design-render.test.ts`, `test/design-boolean.test.ts`,
  `test/design-ops.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `set`, `align`, `distribute` ops; `writeProps` keys (`COMMON`, `TEXT_PROPS`); `StylePick` and the `children`
  slot from Task 13 (keep both); `placeAll`, `corners` (selection.ts) in tests.
- Produces:
  - `Base.radii?: [number, number, number, number]` (types.ts), top left, top right, bottom right, bottom left.
  - In `shapes.ts`: `cornerRadii(l: Layer): [number, number, number, number]` (R16: `radii` else `radius` four times,
    each at least 0, shrunk to fit the box) and `rectSegs(l: Layer): Seg[]` (moved from boolean.ts, now per corner).
  - `writeProps` `radius`: number, four numbers or `"a b c d"` (R16); anything else throws `OpError('radius must be a
    number or four numbers: top left, top right, bottom right, bottom left')`.
  - `mirrored(l: Layer, axis: 'x' | 'y', about: number): void` in designLayers.ts: negates `scaleX` (or `scaleY`) and
    `rotation` and moves the box so its center lands at `2 * about - center` (groups move their children with
    `shift`).
  - Op `flip { layers, axis }` -> `{ ids, note? }` (R23), summary "flipped <names>". `describeOps(['flip'], 'design')`
    reads "Flipped layers". CLI `gdocs design flip <file> --layers a,b --axis x|y`.
  - Editor: Shift+H and Shift+V (checked free: the plain-key branch only takes `TOOL_KEYS` without Shift; App.tsx has
    neither), Object > Flip horizontal, Flip vertical (through `ending`).
  - Panel (sentence case headings), every field one `set` (one undo step):
    - Shapes: dash (a text field of numbers, "4 2"); rect: Corner radius as one field plus a "Corners" toggle that shows
      four fields (top left, top right, bottom right, bottom left).
    - Text: weight (a select of 100 to 900 in steps of 100), italic, align (left, center, right, justify), vertical
      align (top, middle, bottom), letter spacing, line height, and box or point.
    - Every layer: Flip buttons (horizontal, vertical) beside Rotation.
    - Two or more layers: Align (left, center, right, top, middle, bottom; to the selection, or to the artboard when one
      layer is selected) and, for three or more, Distribute across and down; opacity and fill set on all of them as
      one `apply`.
    - Effects move to Task 12c.
  - `test/fixtures/known-0.2.0.json`: 0.2.0's `KNOWN` key lists (`git show 326d851:src/shared/design/validate.ts`),
    and in design-format a test `new keys are ones 0.2.0 keeps` with a list `NEW_KEYS: [kind, key][]` that each later
    task of this amendment extends.

- [ ] **Step 1: Write the failing tests:**
  - design-format: `NEW_KEYS` starts as `[['rect', 'radii']]`, and none is in the fixture's list for its kind;
    `validateDesign` keeps `radii: [4, 4, 0, 0]`, repairs `['4', 4, 0, 0]` to numbers with a note, drops `[1, 2, 3]`
    with a note and keeps `radius`; a 1a design with `radius: 8` comes back deep equal.
  - shapes: `cornerRadii` of a 100x50 rect with `radii [10, 20, 30, 40]` is `[10, 20, 30, 40]`; with `[60, 60, 0, 0]`
    it's `[50, 50, 0, 0]`; with `radius 80` it's `[25, 25, 25, 25]`; a negative entry reads as 0.
  - design-ops: `set { radius: [8, 8, 8, 8] }` stores `radius: 8` and no `radii`; `[8, 8, 0, 0]` and `"8 8 0 0"` store
    `radii [8, 8, 0, 0]` and no `radius`; then `radius: 4` stores `radius: 4` and deletes `radii`; `[1, 2, 3]` throws
    the radius message.
  - design-render: a rect with `radius 8` still exports `rx="8" ry="8"`; with `radii [8, 8, 0, 0]` it exports a
    `<path` and no `rx`, and `cleanSvg` keeps it.
  - design-boolean: `outlineOf` a 100x100 rect at 0,0 with `radii [50, 0, 0, 0]`: (5,5) is outside, (95,5) and (5,95)
    inside (the test's scanline helper).
  - design-ops, flip: rects A (0,0 100x50) and B (200,0 100x50), `flip { layers: [A, B], axis: 'x' }`: A at x 200 and B
    at x 0, both `scaleX -1`; flipping again gives designs deep equal to the start. A rect rotated 30 flipped on x has
    rotation -30, `scaleX -1`, the same box, and its four drawn corners (`corners(placeAll(...))`) are the mirror of
    the old ones across the vertical line through its center, to 0.01. A rect in a group rotated 45 flipped alone keeps
    its box and gets `scaleX -1`. A connector in the layers is left alone and the reply's note reads "Connectors follow
    the layers they join, so they weren't flipped."; only a connector throws "Pick a layer to flip. Connectors follow
    the layers they join.". A diagram node flipped is pinned. `describeOps(['flip'], 'design')` is "Flipped layers".
  - design-cli: `design flip <file> --layers a,b --axis y` sets `scaleY -1` on both; `--axis z` fails with "--axis must
    be x or y"; `design set --radius "8 8 0 0"` stores `radii`.
- [ ] **Step 2: Run `npm test -- design-format design-render design-boolean design-ops design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement** shapes.ts, `radii` (types, validate, writeProps, render, boolean), `mirrored` and `flip`,
  the CLI, then the panel, keys and menu. Skill: one line on per-corner radius and one on flip. ops.md: `flip`.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check** (isolated instance): each new field on a rect, a text and a group; per-corner radius on
  a rect; flip a rotated layer and two layers with Shift+H; align three layers, distribute them; each change one undo
  step; screenshots in light and dark.
- [ ] **Step 6: Commit** `feat(design): text details, align and distribute, corners and flip in the properties panel`

### Task 12b: Gradient editing, border alignment, caps and joins

**Files:**
- Create: `src/renderer/src/design/gradient.ts`
- Modify: `src/shared/design/types.ts` (`strokeAlign`, `cap`, `join`), `src/shared/design/validate.ts`,
  `src/shared/design/render.ts` (`strokeAttr`, `shapeEl`), `src/shared/design/shapes.ts` (`shapeSegs`),
  `src/shared/ops/designLayers.ts` (`COMMON`, `BY_TYPE`, `paintOf` reads JSON text), `src/shared/ops/design.ts`
  (boolean copies the stroke look), `src/shared/design/svgImport.ts` (caps and joins), `src/cli/design.ts` (`--fill`
  and `--stroke` help), `src/renderer/src/design/Props.tsx`, `src/renderer/src/design/design.css`,
  `src/core/agentSkills.ts`, `src/shared/ops.md`
- Test: `test/design-gradient.test.ts`, `test/design-render.test.ts`, `test/design-ops.test.ts`,
  `test/design-boolean.test.ts`, `test/design-svg.test.ts`, `test/design-format.test.ts`

**Interfaces:**
- Consumes: `cornerRadii`, `rectSegs` (Task 12); `Paint` (types.ts); `paintOf` (designLayers.ts).
- Produces:
  - `Base.strokeAlign?: 'center' | 'inside' | 'outside'`, `Base.cap?: 'butt' | 'round' | 'square'`,
    `Base.join?: 'miter' | 'round' | 'bevel'`. `cap` and `join` join `COMMON`; `strokeAlign` is in `BY_TYPE` for rect,
    ellipse and path. Errors from `oneOf` ("strokeAlign must be center, inside or outside").
  - `shapeSegs(l: Layer): Seg[] | null` in shapes.ts: a rect's, ellipse's or path's own outline in its own coordinates
    (before its transform), null for other types. `outlineOf` and the border clip both use it.
  - Render (R18): `inside` and `outside` add a `<clipPath>` (id from `nextId(ctx, 'c', key)`) and draw the fill and
    the stroke as two elements, the stroke at twice the width with `clip-path`. Outside's clip is one path: the
    shape's box grown by twice the stroke width, then the shape, `clip-rule="evenodd"`. `cap` and `join` write
    `stroke-linecap` and `stroke-linejoin` when set and not the default.
  - `paintOf` reads a string starting with `{` as JSON, so `--fill '{"type":"linear","stops":[...]}'` works.
  - The boolean result takes the bottom layer's `stroke`, `strokeWidth`, `dash`, `strokeAlign`, `cap` and `join` (R19).
  - In `gradient.ts` (pure): `paintAs(p: Paint | null, type: 'color' | 'linear' | 'radial', fallback: string): Paint`
    (a color c becomes stops c at 0 and c with alpha 00 at 1, linear angle 90; a gradient becomes its first stop's
    color; a style resolves first, through a `colorOf` argument); `addStop(p, offset: number): { paint; index }` (the
    color between its neighbours, interpolated per channel, alpha included, rounded); `moveStop(p, i, offset): {
    paint; index }` (kept in offset order; returns where it went); `removeStop(p, i): Paint | null` (null below two);
    `setStopColor(p, i, color): Paint`; `setAngle(p, deg): Paint` (linear only, normalized to [0, 360)).
  - Panel: Fill, Stroke and Text color rows get a type select (Color, Linear, Radial); a gradient shows a bar with its
    stops (click the bar adds one, drag moves one, a chosen stop takes a color input and a Remove button, disabled at
    two), and linear an Angle field. Dragging a stop previews with `live` and commits as one undo step. Stroke gets
    Align (rect, ellipse and closed paths), Caps (lines and open paths) and Joins selects.
  - svgImport: a stroked shape keeps `cap` and `join` from `stroke-linecap` and `stroke-linejoin`; the "drawn plain"
    note goes.

- [ ] **Step 1: Write the failing tests:**
  - design-gradient: `paintAs({ type: 'color', color: '#ff0000' }, 'linear', '#000000')` is `{ type: 'linear', stops:
    [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#ff000000' }], angle: 90 }`; linear to radial keeps the
    stops and drops the angle; a gradient to color gives its first stop's color; `addStop` at 0.5 between `#000000` and
    `#ffffff` gives `#808080` at index 1; `moveStop(p, 0, 0.7)` with stops at 0 and 0.5 gives offsets `[0.5, 0.7]` and
    index 1; `removeStop` of a two-stop gradient is null; `setAngle(p, -90)` gives 270.
  - design-render: a 100x100 rect with stroke 10 and `strokeAlign: 'inside'` exports one `<clipPath`, a stroke element
    with `stroke-width="20"` and `clip-path="url(#`; `outside` adds `clip-rule="evenodd"`; the same rect with no
    `strokeAlign` exports byte for byte what it did before this task (string captured in the test); a rect with
    `radii [20, 0, 0, 0]` and `outside` puts the rounded corner in its clip path's data; both survive `cleanSvg`.
    A line with `cap: 'round'` exports `stroke-linecap="round"`; a rect with `join: 'bevel'` exports
    `stroke-linejoin="bevel"`; `cap: 'butt'` writes nothing.
  - design-ops: `set { strokeAlign: 'inside' }` on a rect works; on a text throws the unknown property message listing
    what text takes; `'middle'` throws "strokeAlign must be center, inside or outside"; `set { fill: '{"type":"radial",
    "stops":[{"offset":0,"color":"#fff"},{"offset":1,"color":"#000"}]}' }` stores a radial paint.
  - design-boolean: the union of two rects with stroke 10, `strokeAlign: 'outside'`, `cap: 'round'` has the same box as
    without strokes (140x100 in the Task 11 case) and keeps `strokeAlign`, `cap` and `strokeWidth` from the bottom one.
  - design-svg: `<path d="M0 0L10 10" stroke="#000" stroke-linecap="round" stroke-linejoin="bevel"/>` imports with
    `cap: 'round'`, `join: 'bevel'` and no note about caps.
  - design-format: `NEW_KEYS` gains `strokeAlign`, `cap` and `join` on rect, ellipse, line and path; `validateDesign`
    drops `cap: 'roundish'` with a note and keeps `strokeAlign: 'outside'`.
- [ ] **Step 2: Run `npm test -- design-gradient design-render design-ops design-boolean design-svg design-format`.**
  Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: a gradient fill example through `--props` or `--fill` JSON, and one line on border
  alignment, caps and joins. ops.md: the three props and gradient JSON in `--fill`.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** make a linear gradient from a fill, add and drag a stop, change the angle, switch to
  radial and back to color; an inside and an outside border on a rounded rect; round caps on a dashed line; each one
  undo step; screenshots in light and dark.
- [ ] **Step 6: Commit** `feat(design): gradient editing, border alignment, caps and joins`

### Task 12c: Several shadows, inner shadow and spread; copy and paste style

**Files:**
- Create: `src/shared/design/effects.ts`, `src/renderer/src/design/styleClipboard.ts`
- Modify: `src/shared/design/types.ts` (`Shadow`, `shadows`), `src/shared/design/validate.ts` (and the limits check),
  `src/shared/design/render.ts` (`filterFor`), `src/shared/ops/designLayers.ts` (`shadows`, `STYLE_KEYS`,
  `styleProps`), `src/shared/ops/design.ts` (op `pasteStyle`), `src/cli/design.ts` (`copy-style`),
  `src/renderer/src/design/Props.tsx` (Effects), `src/renderer/src/design/DesignEditor.tsx` (Edit menu, keys),
  `src/renderer/src/design/design.css`, `src/core/agentSkills.ts`, `src/shared/ops.md`, `src/shared/history/describe.ts`
- Test: `test/design-render.test.ts`, `test/design-ops.test.ts`, `test/design-format.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `paintOf`, `propsOf`, `writeProps`, `BY_TYPE` (designLayers.ts).
- Produces:
  - `Shadow` gains `inner?: boolean; spread?: number`; `Base.shadows?: Shadow[]`. `MAX_SHADOWS = 8` and
    `TOO_LONG.shadows = 'A layer can have at most 8 shadows.'` in validate.ts, counted by `pastLimit`.
  - In `effects.ts`: `shadowsOf(l: Layer): Shadow[]`, `storeShadows(l: Layer, list: Shadow[]): void` (R17: one plain
    one as `shadow`, else `shadows`, empty deletes both) and `effectReach(l: Layer): number` (how far shadows and blur
    reach past what the layer draws: for each shadow |x| + |y| + 3 x blur + max(0, spread), plus 3 x blur, plus 2).
    `filterFor` uses `effectReach`; Task 15's `rasterBox` must too.
  - `writeProps` takes `shadows` (a list, or none) and `shadow` (one, or none), both through `storeShadows`. Each
    shadow: x, y (coordinates), blur (0 to 1e5), spread (-1e5 to 1e5), color (hex, default `#00000040`), inner (bool).
  - Render: drop shadows merge under `SourceGraphic` in list order; spread uses `feMorphology` (`dilate` for a positive
    spread, `erode` for a negative one, radius |spread|) on `SourceAlpha` before the blur; inner shadows are built from
    the inverted alpha, offset and blurred, composited `in` the source, and merged over it; then the layer blur. A
    layer with only the old `shadow` gets exactly today's filter.
  - In designLayers.ts: `STYLE_KEYS: string[]` (R24) and `styleProps(design: Design, l: Layer, opts: { resolve:
    boolean }): Record<string, unknown>` (props `set` takes; `shadows` as the full list; with `resolve`, `style:<name>`
    paints become their colors).
  - Op `pasteStyle { layers, from?: string, style?: Record<string, unknown> }` -> `{ ids }`: exactly one of `from` (a
    layer on this artboard) or `style`; each target gets the keys its type takes, through `writeProps`; refuses "Pick
    layers to paste the style onto." and "Give either from (a layer) or style (its properties).". Summary "pasted a
    style onto <names>". `describeOps(['pasteStyle'], 'design')` is "Pasted a style".
  - CLI `gdocs design copy-style <file> --from <ref> --layers a,b` (or `--style <json>` in place of `--from`).
  - `styleClipboard.ts`: `copyStyle(design: Design, l: Layer): void` keeps `{ designId, props, resolved }`;
    `styleToPaste(design: Design): Record<string, unknown> | null` (props for the same design id, resolved for another).
  - Editor: Edit > Copy style (Ctrl+Alt+C) and Paste style (Ctrl+Alt+V), through `ending`, keys by `e.code` KeyC and
    KeyV (checked free: DesignEditor's Ctrl+Alt branch has Digit7, KeyK and KeyB; App.tsx's handler has no c or v with
    Alt). Paste with nothing copied says "Copy a layer's style first (Ctrl+Alt+C)."; with nothing selected, "Select
    layers to paste the style onto."
  - Panel Effects section: a list of shadows (each: Drop or Inner, x, y, blur, spread, color, a remove button), an "Add
    shadow" button (a drop shadow 0, 4, 8, 0, `#00000040`; disabled at 8), and Blur.

- [ ] **Step 1: Write the failing tests:**
  - design-ops: `set { shadows: [{ x: 0, y: 4, blur: 8, color: '#00000040' }, { inner: true, x: 0, y: 2, blur: 4,
    spread: 1, color: '#ffffff80' }] }` stores `shadows` with two entries and no `shadow`; `set { shadows: [{ x: 1, y:
    1, blur: 2, color: '#000000' }] }` stores `shadow` and no `shadows`; `set { shadows: 'none' }` removes both; nine
    shadows throw `TOO_LONG.shadows`.
  - design-render: a rect with the old `shadow { x: 2, y: 3, blur: 4, color: '#00000080' }` exports the exact filter
    string this commit's parent exports (captured in the test); two drop shadows give two `feOffset`; spread 4 gives
    `feMorphology` with `operator="dilate"` and `radius="4"`, spread -2 `operator="erode"`; an inner shadow's filter
    draws after `SourceGraphic` in its `feMerge`; a shadow x 10, blur 0, spread 5 makes the filter region start at
    least 15 px left of the box; every case keeps its filter after `cleanSvg`.
  - design-format: `NEW_KEYS` gains `shadows` on every layer kind and `inner`, `spread` on `shadow`; ten shadows read as
    eight with a note; `spread: '2'` is repaired to 2; a layer with both `shadow` and `shadows` keeps `shadows` and
    drops `shadow` with a note.
  - design-ops, paste style: a red rect with `radius 8` and a shadow pasted onto an ellipse gives it the fill and
    shadow and no radius; onto a text, its `fill` is red and its runs have no `color`; a bold 32 px text pasted onto a
    text gives weight 700 and size 32; `styleProps` with `resolve: true` of a layer filled `style:Brand` (Brand
    `#1a73e8`) gives `fill: '#1a73e8'`, and with false `style:Brand`; `pasteStyle { style: { fill: 'style:Missing' } }`
    throws the existing no-such-style message; both `from` and `style` throw the "either" message;
    `describeOps(['pasteStyle'], 'design')` is "Pasted a style".
  - design-cli: `design copy-style <file> --from Red --layers Blue` gives Blue Red's fill.
- [ ] **Step 2: Run `npm test -- design-render design-ops design-format design-cli`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: shadows as a list with an inner one, and `copy-style`. ops.md: `shadows`,
  `pasteStyle`.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** two drop shadows and an inner shadow on a card, a negative spread, export SVG and open
  it in the app's Insert > Design preview; copy a style with Ctrl+Alt+C and paste it onto a layer in another design
  tab; screenshots in light and dark.
- [ ] **Step 6: Commit** `feat(design): several shadows, inner shadows and spread, and copy and paste style`

### Task 12d: Arrowheads on lines and paths, and polygon and star tools

**Files:**
- Modify: `src/shared/design/types.ts` (`arrow` on line and path, `shape`), `src/shared/design/validate.ts`,
  `src/shared/design/shapes.ts` (`shapePath`), `src/shared/design/render.ts` (markers on lines and paths, `extentOf`),
  `src/shared/ops/designLayers.ts` (`BY_TYPE`, `STYLE_KEYS` gains `arrow`), `src/shared/ops/design.ts` (`add` takes
  polygon and star), `src/renderer/src/design/tools.ts`, `src/renderer/src/design/ToolStrip.tsx`,
  `src/renderer/src/design/Canvas.tsx`, `src/renderer/src/design/DesignEditor.tsx` (Insert menu),
  `src/renderer/src/design/Props.tsx`, `src/cli/design.ts` (`--type` help), `src/core/agentSkills.ts`,
  `src/shared/ops.md`
- Test: `test/design-render.test.ts`, `test/design-ops.test.ts`, `test/design-tools.test.ts`,
  `test/design-format.test.ts`

**Interfaces:**
- Consumes: `marker(ctx, key, hex, start)` and `solid` (render.ts); `shapeFromDrag`, `TOOL_KEYS`, `TOOL_LABELS`
  (tools.ts); `STYLE_KEYS` (Task 12c).
- Produces:
  - `arrow?: 'none' | 'start' | 'end' | 'both'` on line and path layers (R21); `shape?: ShapeSpec` on path layers, with
    `interface ShapeSpec { kind: 'polygon' | 'star'; count: number; ratio?: number }` in types.ts.
  - `shapePath(s: ShapeSpec, w: number, h: number): string` in shapes.ts (R22), coordinates rounded to 0.01.
  - `writeProps`: `arrow` per type (`oneOf` lists start for line and path only); `shape` (merged over the old one,
    then `d` made with `shapePath` at the layer's size; "shape count must be a whole number from 3 to 100", "shape ratio
    must be from 0.01 to 1"); `d` deletes `shape`.
  - Op `add { type: 'polygon' | 'star', props }`: a path with `shape { kind, count: 3 or 5, ratio for a star }`, name
    "Polygon" or "Star", fill `#d9d9d9`; `props.shape` may set count and ratio.
  - `extentOf` grows a line or path with arrows by 4 stroke widths, as for connectors.
  - tools.ts: `Tool` gains `'polygon' | 'star'`; `TOOL_KEYS` gains `y: 'polygon'`, `s: 'star'` (checked free: no
    plain y or s in DesignEditor or App); `TOOL_LABELS` "Polygon (Y)", "Star (S)"; `shapeFromDrag` takes them and
    returns `{ type: 'polygon' | 'star', props: { x, y, width, height, fill } }` with the rect rules (Shift square,
    Alt from the center, a click 100x100).
  - Panel: Arrows select (None, Start, End, Both) for lines and open paths; Sides (polygon), Points and Inner radius %
    (star).

- [ ] **Step 1: Write the failing tests:**
  - design-render: a line with `arrow: 'end'` exports one `marker-end="url(#` and its marker path `M0 0L10 5L0 10Z`;
    `start` exports `marker-start` with `M10 0L0 5L10 10Z`; `both` both; a path `M0 0C50 0 50 100 100 100` with
    `arrow: 'both'` has both on its `<path`; markers survive `cleanSvg`; a blurred line with an end arrow and stroke 2
    has a filter region reaching 8 px past the line's end.
  - design-ops: `set { arrow: 'start' }` on a connector throws "arrow must be end, both or none"; `add { type: 'polygon'
    }` gives a path named by `nextName` from "Polygon", with `shape { kind: 'polygon', count: 3 }` and `d`
    `M50 0L100 100L0 100Z` at 100x100; `add { type: 'star', props: { width: 200, height: 200 } }` has 10
    vertices, the first at (100, 0); `set { shape: { count: 6 } }` keeps the kind and makes 6 vertices; `set { width:
    400 }` scales `d` and keeps `shape`; `set { d: 'M0 0L10 0L5 10Z' }` drops `shape`; `count: 2` and `ratio: 0` throw
    their messages.
  - shapes: `shapePath({ kind: 'polygon', count: 4 }, 100, 100)` touches all four sides; every vertex of a 7 point star
    in 120x80 lies within the box.
  - design-tools: `TOOL_KEYS.y === 'polygon'`, `TOOL_KEYS.s === 'star'`; a star drag from (10,10) to (110,60) gives
    type `star` with box 10,10 100x50; a click gives 100x100.
  - design-format: `NEW_KEYS` gains `arrow` on line and path and `shape` on path; `shape { kind: 'hexagon' }` is dropped
    with a note and the path keeps its `d`; `count: 500` reads as 100.
  - `STYLE_KEYS` includes `arrow`: pasting a line's style with `arrow: 'end'` onto a line gives it the arrow, and onto
    a rect leaves no `arrow`.
- [ ] **Step 2: Run `npm test -- design-render design-ops design-tools design-format`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: an arrow on a line, a star with `add --type star`. ops.md: `arrow` on lines and
  paths, `shape`, the two add types.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** draw a polygon and a star (Y, S), change sides, points and inner radius, resize one;
  an arrow on a line and on an open pen path; screenshots in light and dark.
- [ ] **Step 6: Commit** `feat(design): arrowheads on lines and paths, and polygon and star tools`

### Task 12e: Underline, strikethrough and all caps

**Files:**
- Modify: `src/shared/design/types.ts` (`TextRun`), `src/shared/design/validate.ts`, `src/shared/design/text.ts`,
  `src/shared/design/render.ts` (`textSvg`), `src/shared/ops/designLayers.ts` (`TEXT_PROPS`, `runsOf`, `STYLE_KEYS`),
  `src/renderer/src/design/textEdit.ts`, `src/renderer/src/design/Props.tsx`, `src/core/agentSkills.ts`,
  `src/shared/ops.md`
- Test: `test/design-render.test.ts`, `test/design-textedit.test.ts`, `test/design-ops.test.ts`,
  `test/design-boolean.test.ts`, `test/design-format.test.ts`

**Interfaces:**
- Consumes: `layoutText`, `textPaths`, `glyphPath`, `graphemes` (text.ts); `caretStops`, `spliceRuns` (textEdit.ts).
- Produces:
  - `TextRun.underline?: boolean; strike?: boolean; caps?: boolean` (R27). `TEXT_PROPS` gains the three (true sets
    every run, false deletes the key); `runsOf` reads them.
  - In text.ts: `shownText(run: TextRun, text: string): string` (caps: each grapheme uppercased on its own) used by
    shaping, layout and drawing; `decorations(layer: TextLayer, fonts: FontSource, overrideText?: string): { run:
    number; box: Box }[]` (box coordinates, from the layout's spans and each font's metrics, R27). `textPaths` (and so
    `textOutlines`, `outlineOf` and stored glyphs) includes each decoration as a closed rectangle subpath.
  - Render: live text writes the shown text in each `<tspan>` (never CSS `text-transform` or `text-decoration`), then
    one `<rect>` per decoration filled with the run's paint after the `<text>`.
  - `caretStops` keeps one stop per typed grapheme while measuring shown text (a grapheme that grows, like ß, still
    gives one stop).
  - Panel: Underline, Strikethrough and All caps toggles in the Text section.

- [ ] **Step 1: Write the failing tests** (Liberation Sans, 40 px):
  - text: `shownText({ caps: true, ... }, 'straße')` is `STRASSE`; the layout width of "straße" in caps equals that of
    "STRASSE"; `decorations` of an underlined "Hello" gives one box as wide as the span, its top between the baseline
    and 0.2 em below it, its height the font's underline thickness in px; strikethrough's box sits between 0.2 and 0.4
    em above the baseline; a run without either gives none.
  - design-render: caps exports `STRASSE` in the tspan; underline exports a `<rect` with the run's fill after
    `</text>`; neither writes `text-decoration` or `text-transform`; raster output of underlined text has the rect.
  - design-textedit: caps "straße" has 7 stops and the last stop's x equals the line width; `spliceRuns` inserting into
    an underlined run keeps `underline: true` on the inserted text.
  - design-boolean: `outlineOf` an underlined "a" is wider than the glyph's own outline (the rule spans the advance).
  - design-ops: `set { underline: true }` sets it on every run and `false` removes the key; `runs: [{ text: 'x', caps:
    'yes' }]` throws "run 1 caps must be true or false".
  - design-format: `NEW_KEYS` gains `underline`, `strike`, `caps` on `run`; `underline: 'true'` is repaired, `caps: 1`
    dropped with a note.
  - `STYLE_KEYS` includes the three: pasting an underlined text's style onto a text underlines it.
- [ ] **Step 2: Run `npm test -- design-render design-textedit design-ops design-boolean design-format`.** Expected:
  FAIL.
- [ ] **Step 3: Implement.** Skill and ops.md: the three props.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** underline, strike and caps on a box text with a wrapped line; edit it on the canvas
  (the caret stays on the letters); export SVG with live text and as outlines; screenshots.
- [ ] **Step 6: Commit** `feat(design): underline, strikethrough and all caps`

### Task 12f: Rulers, guides and a layout grid

**Files:**
- Create: `src/renderer/src/design/rulers.ts`, `src/renderer/src/design/Rulers.tsx`, `src/renderer/src/design/grid.ts`
- Modify: `src/shared/design/types.ts` (`Artboard.guides`, `Artboard.grid`), `src/shared/design/validate.ts` (and
  limits), `src/shared/ops/design.ts` (ops `guide`, `grid`; `read` artboard line), `src/cli/design.ts` (`guide`,
  `grid`), `src/renderer/src/design/snap.ts` (`snapTargets` options), `src/renderer/src/design/Canvas.tsx` (overlay,
  guide drags), `src/renderer/src/design/DesignEditor.tsx` (View menu, keys), `src/renderer/src/design/design.css`,
  `src/core/agentSkills.ts`, `src/shared/ops.md`, `src/shared/history/describe.ts`
- Test: `test/design-guides.test.ts`, `test/design-snap.test.ts`, `test/design-ops.test.ts`,
  `test/design-format.test.ts`, `test/design-render.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `snapTargets`, `snapPoint`, `Targets` (snap.ts); `boardInView` (tools.ts); `writeProps`-style clamps
  (`coord`, `MAX_SIZE`).
- Produces:
  - types.ts: `interface RulerGuide { axis: 'x' | 'y'; at: number }`, `interface GridTrack { count: number; gutter:
    number; margin: number }`, `interface LayoutGrid { size?: number; columns?: GridTrack; rows?: GridTrack; color?:
    string }`; `Artboard.guides?: RulerGuide[]`, `Artboard.grid?: LayoutGrid`. `MAX_GUIDES = 1000`, `MAX_TRACKS =
    1000`, their `TOO_LONG` lines ("An artboard can have at most 1,000 guides.", "A layout grid can have at most 1,000
    columns or rows."), counted by `pastLimit`.
  - Op `guide { action: 'add', axis, at } -> { index }`, `{ action: 'move', index, at }`, `{ action: 'remove', index
    }`, `{ action: 'clear' }`; `at` clamped like a coordinate and rounded to 0.01. Op `grid { size?, columns?, rows?,
    color?, none? }`: size 1 to 1,000; count 1 to 1,000; gutter and margin 0 to 1e5; color hex, default `#ff00001a`;
    `none: true` removes it. `describeOps` "Changed guides" and "Changed the layout grid".
  - `read`'s artboard line ends with `, 3 guides` and `, grid 12 columns` (or `8 px grid`) when set.
  - CLI: `gdocs design guide <file> --add x:100 | --move 0:120 | --remove 0 | --clear`; `gdocs design grid <file>
    [--size <px>] [--columns <count,gutter,margin>] [--rows <count,gutter,margin>] [--color <hex>] [--none]`.
  - `gridLines(board: Artboard): { xs: number[]; ys: number[]; bands: Box[] }` in grid.ts: square grid lines, column
    and row edges, and the filled bands the overlay tints.
  - `snapTargets(board, skip, opts?: { guides?: boolean; grid?: boolean })`: shown guides and `gridLines` join `xs` and
    `ys`.
  - `rulerTicks(zoom: number, origin: number, from: number, to: number): { at: number; value: number; major: boolean
    }[]` in rulers.ts: screen positions from `from` to `to`; the major step is the smallest of 1, 2 or 5 times a power
    of ten whose screen length is at least 50 px, with 5 minor ticks between majors when they're at least 8 px apart.
  - Canvas: rulers 20 px wide on the top and left, in the artboard in view's px; dragging from a ruler shows a guide
    and releasing on that artboard runs `guide add` (snapped to layer edges by `snapPoint`); a guide under the pointer
    takes cursor `col-resize` or `row-resize` and drags with `guide move`; released off the artboard or over a ruler,
    `guide remove`. The grid draws its bands and lines under the selection chrome. Nothing goes through `designToSvg`.
  - View menu: Rulers (Shift+R), Guides, Layout grid (Ctrl+Shift+4, `e.code` Digit4), each checked, for the session;
    Rulers off by default, Guides and Layout grid on. Checked free: DesignEditor's plain branch takes no Shift+R; its
    Ctrl branch has no Digit4; App.tsx has neither.

- [ ] **Step 1: Write the failing tests:**
  - design-guides: `gridLines` with columns `{ count: 12, gutter: 20, margin: 40 }` on a 1080 wide artboard gives
    columns 65 wide, `xs` starting 40, 105, 125 and ending 1040; a square grid of 100 on 1000x1000 gives 11 xs and 11 ys
    from 0 to 1000; `rulerTicks(1, 0, 0, 500)` has majors every 50 labeled 0, 50, 100; at zoom 0.25 every 200; at zoom
    4 every 20.
  - design-snap: a box at x 98 snaps to a guide at 100 (dx 2) when `guides: true` and not when false; a box edge 3 px
    from a grid column edge snaps to it.
  - design-ops: `guide add x 100` then `guide move 0 to 120` then `guide remove 0` leaves no guides, each one undo step
    with "Changed guides"; a 1,001st guide throws the limit message; `grid { columns: { count: 12, gutter: 20, margin:
    40 } }` stores it; `grid { none: true }` removes it; `read` shows `, 1 guide` (singular) and `, grid 12 columns`.
  - design-render: an artboard with guides and a grid exports byte for byte what it exports without them.
  - design-format: `NEW_KEYS` gains `guides` and `grid` on `artboard`; a guide `{ axis: 'z' }` is dropped with a note;
    1,200 guides read as 1,000; a grid count of 0 is dropped with a note.
  - design-cli: `design guide <file> --add y:50` adds a y guide at 50; `--add q:1` fails with "--add takes x:<px> or
    y:<px>"; `design grid <file> --columns 4,10,0` stores 4 columns.
- [ ] **Step 2: Run `npm test -- design-guides design-snap design-ops design-format design-render design-cli`.**
  Expected: FAIL.
- [ ] **Step 3: Implement.** Skill: one paragraph (guides and a grid help people, agents align with `align` and
  `distribute`). ops.md: `guide`, `grid`.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** turn rulers on, zoom in and out (ticks stay readable), drag two guides out, move one,
  drag one back to the ruler, snap a layer to a guide, set a 12 column grid from the CLI with the design open, toggle
  it with Ctrl+Shift+4; export SVG and check no guide is in it; screenshots in light and dark.
- [ ] **Step 6: Commit** `feat(design): rulers, guides and a layout grid`

### Task 12g: Spacing labels while dragging

**Files:**
- Modify: `src/renderer/src/design/snap.ts`, `src/renderer/src/design/Canvas.tsx` (move overlay),
  `src/renderer/src/design/design.css`
- Test: `test/design-snap.test.ts`

**Interfaces:**
- Consumes: `Targets.boxes` from `snapTargets` (the same layers snapping sees, through their groups' turns).
- Produces, in snap.ts:
  - `interface Gap { axis: 'x' | 'y'; from: number; to: number; at: number; px: number }` (artboard coordinates;
    `from` and `to` along `axis`, `at` the middle of the overlap on the other axis).
  - `spacingGaps(moving: Box, others: Box[]): Gap[]` (R26): at most one per side, the nearest box whose span overlaps
    the moving box's on the other axis and that doesn't overlap it.
  - `gapLabel(px: number): string`: `"<n> px"`, rounded to 0.01 with trailing zeros dropped.
- Canvas: during a move, after snapping, each gap draws as a thin line with end ticks and its label on a small
  backing, in the guide color, at a fixed screen size. Cleared when the move ends or is cancelled.

- [ ] **Step 1: Write the failing tests:** moving box x 100 to 200, y 0 to 100, with a box at x 224 to 300, y 50 to
  150: one gap `{ axis: 'x', from: 200, to: 224, at: 75, px: 24 }`; two boxes on the right give the nearer one; a box
  above that doesn't overlap on x gives nothing; an overlapping box gives nothing; boxes on all four sides give four
  gaps; `gapLabel(24)` is "24 px" and `gapLabel(12.345)` "12.35 px".
- [ ] **Step 2: Run `npm test -- design-snap`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-snap`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** drag a layer between two others (labels on both sides), inside a rotated group, with
  Ctrl held; screenshot.
- [ ] **Step 6: Commit** `feat(design): spacing labels while dragging`

### Task 12h: Text along a path

**Files:**
- Modify: `src/shared/design/types.ts` (`onPath`), `src/shared/design/validate.ts`, `src/shared/design/path.ts`
  (`pathMeasure`), `src/shared/design/text.ts` (`pathGlyphs`, `textPaths`, `textReport`), `src/shared/design/render.ts`
  (`textSvg`, `textExtent`), `src/shared/design/shapes.ts` (outline for a new text path), `src/shared/ops/designLayers.ts`
  (`onPath`, `resize`, `fitText`), `src/shared/ops/design.ts` (op `textPath`), `src/cli/design.ts` (`text-path`),
  `src/renderer/src/design/textEdit.ts` (`CaretStop.angle`), `src/renderer/src/design/Canvas.tsx` (caret along the
  path), `src/renderer/src/design/DesignEditor.tsx` (Object menu), `src/renderer/src/design/Props.tsx`,
  `src/core/agentSkills.ts`, `src/shared/ops.md`, `src/shared/history/describe.ts`
- Test: `test/design-textpath.test.ts`, `test/design-textedit.test.ts`, `test/design-boolean.test.ts`,
  `test/design-format.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `shapeSegs` (Task 12b), `shownText` (Task 12e), `layoutText`, `glyphPath`, `textPaths` (text.ts),
  `caretStops`, text sessions (Task 9, R5), `resize` (designLayers.ts, as it scales a path's `d`).
- Produces:
  - `TextLayer.onPath?: { d: string; offset?: number }` (R28).
  - `pathMeasure(d: string): { length: number; at(s: number): { x: number; y: number; angle: number } } | null` in
    path.ts: the first subpath, arcs converted, curves flattened to within 0.1 px; `angle` in degrees; `s` clamped to
    the length; null for data with no length.
  - `pathGlyphs(layer: TextLayer, fonts: FontSource, overrideText?: string): { glyphs: { run: number; text: string;
    index: number; x: number; y: number; angle: number }[]; overflow: boolean }` in text.ts: each grapheme's baseline
    origin and turn in box coordinates; `index` in typed UTF-16 units. `textPaths`, `textReport` and `textExtent` use
    it when `onPath` is set, so outlines, stored glyphs, booleans, layout notes and filter regions follow the path.
  - Render, live export: `<text>` holding `<textPath xlink:href="#<prefix>t-<key>-<n>" startOffset="<offset>">` (center:
    `startOffset="50%"` and `text-anchor="middle"`; right: `100%` and `end`), one `<tspan>` per run, and the path in
    `<defs>` translated to the box. Raster and outlines: placed glyph outlines.
  - `writeProps` `onPath`: `{ d, offset? }` sets `mode: 'point'` and the box's size from `d` (as `pathBox` does),
    "onPath d must be SVG path data"; `'none'` removes it and fits the layer as point text; `mode: 'box'` while on a
    path throws "Text along a path is point text, so it can't be box text."; a resize scales `onPath.d`; `fitText`
    leaves a path text's box alone.
  - Op `textPath { layer, text?, keep? }` -> `{ id }`: a rect, ellipse or path (else "Text goes along a rectangle, an
    ellipse or a path."); a new text layer above it in the same parent with its box, rotation and scale, `onPath.d`
    the shape's outline in its box (`shapeSegs`, first subpath), text (default "Text along a path"), `DEFAULT_FONT` at
    24 px, black; the shape is deleted unless `keep`. Summary "put text along <name>"; `describeOps(['textPath'],
    'design')` is "Put text on a path".
  - CLI `gdocs design text-path <file> --layer <shape> [--text <text>] [--keep]`; `--props '{"onPath":{...}}'` on add
    and set.
  - `CaretStop.angle?: number` (degrees); `caretStops` of path text maps each stop along the path with its angle, and
    `caretAt` and `caretMove` keep working (up and down go to the start and end).
  - Editor: Object > Put text on path (one rect, ellipse or path selected; through `ending`) runs `textPath` and starts
    a text session on the new layer with its text selected. Panel: an "Along a path" line with Offset and a "Take it off
    the path" button (`onPath: 'none'`); Underline and Strikethrough disabled with the title "Not drawn on text along a
    path".

- [ ] **Step 1: Write the failing tests** (Liberation Sans, 20 px):
  - design-textpath, `pathMeasure`: `M0 0L100 0` has length 100 and `at(50)` (50, 0, angle 0); `M0 50A50 50 0 1 1 100
    50` has length 157.08 within 0.5 and its middle is (50, 0) within 0.5 with angle 0 within 0.5; `M5 5` is null.
  - `pathGlyphs`: "Hello" on `M0 0L200 0`, left: the first glyph at (0, 0) angle 0 and the "o" at the width of "Hell";
    center: the first glyph at (200 minus the width) / 2; on `M0 0L0 200` every angle is 90; "Hello world, again and
    again" on `M0 0L60 0` has overflow true and no glyph whose x passes 60; "a\nb" places 3 glyphs; caps places
    `STRASSE` glyphs for "straße" with indexes from the typed text.
  - Render: raster output of path text has no `<text`; export has `<textPath`, an `xlink:href` naming a `<path id=` in
    the same SVG, and keeps both after `cleanSvg`; export with `outlines: true` has no `<text`; an underlined path
    text draws no decoration `<rect`.
  - `textPath` op on a 200x200 ellipse at (100, 100): a text layer at the same box whose `onPath.d` starts `M0 100`, the
    ellipse gone; with `keep` it stays; on a group it throws the message; `describeOps(['textPath'], 'design')` is "Put
    text on a path"; `set { mode: 'box' }` on it throws the point text message; `set { width: 400 }` doubles
    `onPath.d`'s x values; `set { onPath: 'none' }` leaves point text sized to its line.
  - design-textedit: "Hi" on `M0 0L0 100` has 3 stops at x 0 with rising y and angle 90; `caretAt` a point beside the
    "i" gives 1 or 2 by the nearer stop.
  - design-boolean: `outlineOf` "Hello" on `M0 0L0 200` has bounds taller than wide.
  - design-format: `NEW_KEYS` gains `onPath` on `text`; `onPath: { d: 5 }` is dropped with a note and the layer stays
    point text.
  - design-cli: `design text-path <file> --layer Circle --text "Round we go"` makes the layer and the read line shows
    the text.
- [ ] **Step 2: Run `npm test -- design-textpath design-textedit design-boolean design-format design-cli`.** Expected:
  FAIL.
- [ ] **Step 3: Implement.** Skill: text on a circle with `text-path`, and that it stays editable text. ops.md:
  `onPath`, `textPath`.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** put text on an ellipse from the Object menu, type over it, center it, add so much text
  it overflows (the read line flags it), resize the ellipse text, union it with a rect, export SVG live and as outlines
  and open the live one in Inkscape if installed (else note it); screenshots.
- [ ] **Step 6: Commit** `feat(design): text along a path`

---

### Task 13: Styles and components in the panel

**Files:**
- Create: `src/renderer/src/design/Library.tsx` (Styles and Components sections, below the layer properties)
- Modify: `src/shared/ops/design.ts` (op `component`), `src/cli/design.ts`, `src/renderer/src/design/Props.tsx` (a
  style picker beside each color), `src/renderer/src/design/DesignEditor.tsx` (Object menu), `src/core/agentSkills.ts`,
  `src/shared/ops.md`, `src/shared/history/describe.ts`
- Test: `test/design-ops.test.ts`

**Interfaces:**
- Produces:
  - Op `component { action: 'create', layers, name? }` -> `{ component, id }`: the layers (siblings) become a component
    whose root is a group at their place, and an instance of it takes their place, so the artboard looks the same.
    `{ action: 'detach', layer }` -> `{ id }`: an instance becomes a plain group of copies (new ids) with its overrides
    applied. `{ action: 'rename', component, name }` and `{ action: 'delete', component }` (refused while instances use
    it, listing up to 20 of their ids).
  - CLI: `gdocs design component <file> --layers a,b --name Card`, `component detach --layer <ref>`,
    `component rename --component <ref> --name <n>`, `component delete --component <ref>`.
  - Library panel: Styles lists color styles (swatch, name; click sets the selection's fill to `style:<name>`;
    "Add the fill as a color style" makes one from the selected layer's fill, named "Color 1", "Color 2" and so on;
    double-click renames; a delete button uses `style --remove`) and text styles (click applies the run's font, size and
    weight to the selected text layers). Components lists each with how many instances use it, "Place" (an instance at
    the center of the artboard in view), rename and delete.
  - Object menu: Create component (Ctrl+Alt+K), Detach instance (Ctrl+Alt+B).

- [ ] **Step 1: Write the failing tests:** `component create` on two rects makes one component and one instance with the
  same rendered SVG as before (compare `designToSvg` raster output with ids stripped); `detach` gives a group of two
  rects with an override's fill applied and new ids; `delete` with an instance refuses and lists its id; `describeOps
  (['component'], 'design')` reads "Changed components".
- [ ] **Step 2: Run `npm test -- design-ops`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** make a color style from a fill and apply it to two layers, change it (both change), make
  a component, place two instances, override one's text, detach the other; screenshot the panel.
- [ ] **Step 6: Commit** `feat(design): styles and components in the panel`

### Task 14: File > Import SVG

**Files:**
- Modify: `src/renderer/src/design/DesignEditor.tsx` (File menu item through `menus`), `src/shared/ops/design.ts`
  (`svg` takes `asOne`), `src/shared/design/svgImport.ts`, `src/cli/design.ts` (`svg --as-one`), `src/shared/ops.md`,
  `src/core/agentSkills.ts`
- Test: `test/design-svg.test.ts`

**Interfaces:**
- Produces:
  - File > Import SVG... picks an `.svg` (an `<input type="file" accept=".svg,image/svg+xml">`), reads its text and runs
    `svg { svg, name: <file stem>, x, y }` centered on the artboard in view; the reply's `removed` and `kept` show as a
    message. When the op refuses with "This SVG is too large to convert.", a confirm asks "This SVG is too big to turn
    into layers. Place it as one layer instead?" (buttons "Place as one layer" and "Cancel").
  - `svg { ..., asOne: true }`: one cleaned `svg` layer (the 1a raw layer, within its 5 MB and 50,000 element limits),
    named by `name`, sized to the SVG's view box.
  - `importSvg` drops a clip path that covers all the content it clips (its bounds contain the content's bounds), so a
    page-sized clip no longer makes every path a clipped group (1a parked follow-up).

- [ ] **Step 1: Write the failing tests:** three paths under a page-sized `clipPath` import as a plain group of three
  paths; a clip smaller than its content still clips; `svg` with `asOne` gives one layer of type `svg` with the cleaned
  markup and no `<script`.
- [ ] **Step 2: Run `npm test -- design-svg`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design-svg design-ops`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check:** import a logo SVG through the menu; screenshot the layers panel.
- [ ] **Step 6: Commit** `feat(design): File > Import SVG, and big SVGs as one layer`

### Task 15: Text as outlines, and PDF export

**Files:**
- Create: `src/shared/design/pdf.ts`
- Modify: `src/shared/design/types.ts` (`Design.textAsOutlines?: boolean`), `src/shared/design/model.ts` (`newDesign`),
  `src/shared/design/validate.ts`, `src/shared/design/render.ts` (options below), `src/shared/design/fonts.ts`
  (`canEmbedInPdf`), `src/shared/ops/design.ts` (`exportOp`: `outlines`, `format: 'pdf'`), `src/core/design/export.ts`,
  `src/main/index.ts` (`designExport` rpc, `designDownload`, a `designPdf` helper beside `htmlToPdf`),
  `src/renderer/src/App.tsx` (`exportsFor.design` gains `['PDF (.pdf)', 'pdf']` and a checked "Text as outlines" item),
  `src/cli/design.ts` (`--format pdf`, `--outlines`, `--live-text`), `src/core/agentSkills.ts`, `src/shared/ops.md`
- Test: `test/design-pdf.test.ts`, `test/design-export.test.ts`

**Interfaces:**
- Produces:
  - `newDesign('logo')` sets `textAsOutlines: true`. SVG export draws text as outlines when the op's `outlines` is true,
    or when it's left out and `design.textAsOutlines` is true. `--outlines` and `--live-text` override. `designImage`
    (Insert > Design) always asks for outlines, so inserted SVG never depends on fonts the reader lacks.
  - `RenderOptions` gains:
    - `fontFamily?: (font: FontRef) => string | undefined`: export mode writes this family for a run when given.
    - `outlineLayers?: Set<string>`: text layers drawn as outlines in export mode.
    - `asImage?: Map<string, { href: string; box: Box }>`: those layers are drawn as `<image>` at `box` (artboard
      coordinates) in their place, inside their groups' transforms undone.
    - `only?: string` and `viewBox?: Box`: draw only that layer (with its groups' transforms) in that view box.
  - `rasterBox(design: Design, board: Artboard, layer: Layer, fonts: FontSource): Box`: the layer's drawn area with its
    shadow and blur, in artboard coordinates (the same extent its filter region uses).
  - `canEmbedInPdf(bytes: Uint8Array): boolean`: false when the OS/2 fsType's low four bits are 2 (restricted) or bit
    9 (bitmap only) is set (R10).
  - In `pdf.ts`:
    - `pdfPlan(design: Design, artboards: string[], fonts: FontSource, faceBytes: (ref: FontRef) => Uint8Array | null):
      { faces: { key: string; family: string; weight: number; style: string; bytes: Uint8Array }[]; outlined:
      Set<string>; raster: string[]; notes: string[] }`. Faces are named `gdpdf-1`, `gdpdf-2` and so on. A text layer
      is outlined when any of its fonts is missing or can't be embedded. `raster` lists layers with a shadow or blur,
      and paint layers. `notes` holds "Blur, shadows and painted layers are pictures at 300 dpi in the PDF." when
      `raster` isn't empty, and `Text in <family> is drawn as shapes, since its license doesn't allow embedding it.`
      once per such family.
    - `designPdfHtml(design: Design, artboards: string[], opts: { fonts; assets; plan; images: Map<string, { href:
      string; box: Box }> }): string`: one `<div class="page p<n>">` per artboard holding its export-mode SVG, an
      `@page p<n> { size: <w>px <h>px; margin: 0 }` for each, and an `@font-face` per face from a data URL.
  - `exportDesign` with `format: 'pdf'` writes one file, `<stem>.pdf` (or `<stem> <artboard>.pdf` with `artboard`),
    one page per artboard. It renders each `raster` layer with `only` and `viewBox: rasterBox(...)` and draws it with
    `deps.rasterize` at 300 / 96 times its size (a layer past the PNG limits stays vector, with a note), then calls
    `deps.pdf(html)`. Without `deps.pdf` it refuses with `RENDER_NEEDS_APP`.
  - `ExportDeps.pdf?(html: string): Promise<Uint8Array>`: in main, `htmlToPdf` with `preferCSSPageSize: true` (the page
    already passes through `withPrintPolicy`, whose `font-src data:` allows the faces).

- [ ] **Step 1: Write the failing tests:**
  - `newDesign('logo').textAsOutlines === true`; an export of a logo design has no `<text`; with `outlines: false` it
    has one; `designImage` svg has no `<text`.
  - `pdfPlan` on a design with a blurred rect, a Liberation Sans text, a text whose font bytes have fsType patched to 2
    and a text in a missing family: one face, two outlined layers, the rect in `raster`, both notes.
  - `canEmbedInPdf` is true for fsType 0, 4 and 8, false for 2 and for 0x0200.
  - `designPdfHtml` for two artboards (1080x1080 and 1200x627) has `@page p1 { size: 1080px 1080px` and `@page p2 {
    size: 1200px 627px`, one `@font-face` for `gdpdf-1`, and the blurred rect as `<image`.
  - `exportDesign` pdf with fake `rasterize` and `pdf` deps writes `Post.pdf` once and asks `rasterize` for a
    3.125x image of the blurred rect; without `pdf` it throws the `RENDER_NEEDS_APP` text.
  - `validateDesign` keeps `textAsOutlines: true` and repairs `"true"` to true.
- [ ] **Step 2: Run `npm test -- design-pdf design-export`.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check** in an isolated instance: `gdocs design export --format pdf` of a two-artboard design
  with a shadow and text; `gdocs info` on the PDF shows two pages of 810 x 810 and 900 x 470.25 points; the text can be
  selected in a PDF viewer; File > Download > PDF does the same; screenshot both pages.
- [ ] **Step 6: Commit** `feat(design): PDF export, and text as outlines for logos and inserts`

### Task 16: Icons on diagram nodes, and layout off the worker's thread

**Files:**
- Create: `src/shared/design/icons.ts` (generated), `scripts/build-icons.mjs`
- Modify: `package.json` (`"lucide-static": "1.82.0"` in devDependencies), `src/shared/design/types.ts`
  (`Override.d?: string`), `src/shared/design/validate.ts`, `src/shared/design/render.ts` (`withOverride` applies `d`
  to a path layer), `src/shared/ops/designLayers.ts` (`OVERRIDE_PROPS` gains `d`), `src/shared/design/diagram.ts`,
  `src/shared/ops/design.ts` (read op `icons`), `src/shared/ops/readOps.ts` (`icons` is a read),
  `src/core/design/layout.ts`, `src/cli/design.ts` (`gdocs design icons`), `src/core/agentSkills.ts`,
  `src/shared/ops.md`
- Test: `test/design-diagram.test.ts`

**Interfaces:**
- Produces:
  - `scripts/build-icons.mjs` writes `icons.ts` from `node_modules/lucide-static/icons/<name>.svg` for this list (names
    the package lacks are left out, and the script says which): bot, brain, briefcase, building-2, calendar,
    chart-column, check, circle-alert, clock, cloud, code, cpu, credit-card, database, file-text, folder, git-branch,
    globe, hard-drive, house, image, key-round, layers, link, lock, mail, message-square, monitor, package, pen-tool,
    phone, presentation, search, server, settings, shield, shopping-cart, terminal, truck, user, users, workflow, zap.
    `icons.ts` starts with the ISC license text and exports `ICONS: Record<string, string>` (each icon's inner SVG
    markup, 24x24 view box).
  - `iconPath(name: string): string | null`: the icon as one path's data in a 24x24 box, made once with `importSvg` and
    cached.
  - Diagrams (R9): a node's `icon` must be in `ICONS`, else `Unknown icon "<name>". Try: <first 20>, and <n> more.` The
    line format takes `node <id>: <label> [in <box>] [icon <name>]`. Nodes with an icon are instances of a second
    component, "Diagram node with icon": the rect, an `Icon` path layer (24x24, 12 px from the left, centered
    vertically, `fill: 'none'`, stroke the label's color, `strokeWidth: 2`) and the label moved 36 px right. Each node's
    override sets the icon's `d`. Sizes add 36 px of width for the icon.
  - Op `icons` -> `{ icons: string[] }`; `gdocs design icons` prints them one per line.
  - `layoutDiagram` runs ELK in its own `worker_threads` Worker (an eval script that requires the resolved
    `elkjs/lib/elk.bundled.js` path), started on first use and ended after 60 s idle. A layout over 30 s ends the Worker
    and fails with "Laying out this diagram took over 30 seconds, so it was stopped." The worker thread that runs file
    jobs keeps answering while a layout runs.

- [ ] **Step 1: Write the failing tests:**
  - The proposal diagram from 1a's Task 6 with `icon: 'cloud'` on the agent node draws an instance of "Diagram node
    with icon" whose override `d` equals `iconPath('cloud')`, and that node is 36 px wider than its label alone needs.
  - `node db: Database icon database` parses with `icon: 'database'`; `icon rocket` fails listing names.
  - Running the diagram again with the icon removed switches that node back to "Diagram node", keeping its layer id.
  - `validateDesign` keeps an override's `d` and drops a non-string one with a note.
  - While `layoutDiagram` runs a graph of 300 nodes, a `setImmediate` callback in the calling thread runs before the
    layout resolves; a stubbed 30 s limit (exported `layoutTiming.limitMs`, set to 50 in the test with a busy graph)
    rejects with the timeout message, and the next call succeeds.
- [ ] **Step 2: Run `npm test -- design-diagram`.** Expected: FAIL.
- [ ] **Step 3: Implement.** Run `node scripts/build-icons.mjs` and commit the generated file.
- [ ] **Step 4: Run `npm test -- design`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 5: Manual check** in the built app: a diagram with icons from `gdocs design diagram`, then Tidy up from the
  app while a save runs (it doesn't stall); screenshot.
- [ ] **Step 6: Commit** `feat(design): icons on diagram nodes, ELK in a thread of its own`

### Task 17: README and the whole thing end to end

**Files:**
- Modify: `README.md` (the Designs section), `src/core/agentSkills.ts` (a read-through of what Tasks 11 to 16 added)
- Test: manual

**Interfaces:**
- README Designs section, first person, the copy rules, facts only: drawing by hand (shapes, the pen, text right on
  the canvas, rotate and snapping), logo tools (boolean ops and masks), styles and components, Import SVG, PDF export
  alongside SVG and PNG, text as outlines for logos, icons on diagram nodes, and the new commands in the short block.
  Nothing from releases 2 or 3.

- [ ] **Step 1: Write the README section and tighten the skill text.**
- [ ] **Step 2: Run `npm test`, `npx tsc --noEmit`, `npm run build`.** Expected: PASS.
- [ ] **Step 3: Manual check** in an isolated instance, light and dark: make a logo by hand (ellipse, rect, union, a
  word typed on the canvas, a color style), export SVG and PDF, insert it into a .docx and a .md, reopen both; ask an
  agent for the proposal diagram with icons; screenshots of each.
- [ ] **Step 4: Commit** `docs(design): README for drawing, logo tools and PDF`

---

## Amendment 1: changes to later tasks and map

## Changes to later tasks

- **Task 15 (PDF)** must also handle, with a test each in design-pdf:
  - `pdfPlan.raster` lists every layer whose `shadowsOf(l)` isn't empty (inner shadows and spread included) or that has
    a blur; `rasterBox` grows the drawn area by `effectReach(l)` (Task 12c), so a 300 dpi picture never cuts a shadow.
    Test: a rect with only an inner shadow is in `raster`.
  - Border-aligned strokes (clip paths), decorations (rects) and arrowheads (markers) stay vector.
  - Text along a path: live through `<textPath>` with the embedded face; outlined (through `textPaths`, which follows
    the path) when its font is missing or can't be embedded. Test: a path text in a font with fsType 2 has no
    `<textPath` in `designPdfHtml` and draws its glyphs as paths.
  - All caps writes the shown text, so the PDF's text layer copies as capitals.
- **Task 17 (README and end to end):** the README's Designs section names corner radius per corner, gradients, several
  shadows, border alignment, arrowheads, polygon and star, flip, rulers and guides, copy and paste style, and text along
  a path; the end-to-end check adds a star with an inner shadow and text on a circle to the logo it makes.
- **Manual passes (ledger Ruling 4):** run one after Task 12d and one after Task 12h, covering the manual steps not run
  by their implementers.

## Constraint and focus map (new lines; the plan's table stands for the rest)

| Global Constraint or Review Focus line | Built or tested in |
| --- | --- |
| An older build keeps new data: new keys only, no new layer types | 12 (key guard), 12b, 12c, 12d, 12e, 12f, 12h (each extends it) |
| New lists bounded by reading and `pastLimit` | 12c (shadows), 12d (points), 12f (guides, tracks) |
| Editor aids draw only in the overlay, never exported | 12f (export byte test), 12g |
| New shortcuts checked free, `e.code`, behind `typing()` and `here`, `ending` | 12 (Shift+H, Shift+V), 12c (Ctrl+Alt+C, V), 12d (Y, S), 12f (Shift+R, Ctrl+Shift+4), 12h (menu) |
| New props and ops reach agents: op, CLI, ops.md, skill, history phrase | 12, 12b, 12c, 12d, 12e, 12f, 12h; read-through in 17 |
| One renderer (existing line) for every new visual, SVG export kept | 12, 12b, 12c, 12d, 12e, 12h (each has export and `cleanSvg` tests); 15 for PDF |
| Every gesture is ops, one undo step (existing line) | 12 (flip, panel), 12b (stop drags), 12c (paste style), 12f (guide drags), 12h (text session on a path) |
| Focus: a 1a design unchanged; new keys survive an older build | 12, 12c tests |
| Focus: radii past the box, borders, rotation and flip agree | 12, 12b tests |
| Focus: flip in place, twice gives the layer back | 12 tests |
| Focus: shadows and borders survive `cleanSvg`, nothing cut off | 12b, 12c tests |
| Focus: text along a path overflowing, closed, caps, edited, outlined | 12e, 12h tests |

**Type consistency:** `cornerRadii`, `rectSegs`, `shapeSegs`, `shapePath` (shapes.ts: 12, 12b, 12d; used by render,
boolean and 12h); `mirrored`, op `flip` (12); `paintAs`, `addStop`, `moveStop`, `removeStop` (12b); `shadowsOf`,
`storeShadows`, `effectReach` (12c, used by 15); `STYLE_KEYS`, `styleProps`, op `pasteStyle` (12c, extended by 12d and
12e); `ShapeSpec` (12d); `shownText`, `decorations` (12e, used by 12h); `RulerGuide`, `LayoutGrid`, `GridTrack`,
`gridLines`, `rulerTicks`, `snapTargets` opts (12f); `Gap`, `spacingGaps`, `gapLabel` (12g); `pathMeasure`,
`pathGlyphs`, `CaretStop.angle`, op `textPath` (12h).

## Self-review

**Spec coverage (release 1, not built in 1a):** drawing tools rect, ellipse, line, pen, text, image, connector,
eyedropper, hand (Tasks 8 to 10); rotate (6); snap with guides (7); align and distribute in the panel (12); boolean ops
and clipping masks (11); text editing on the canvas (9); properties of the selection with effects (12); components,
styles and overrides (13); File > Import SVG (14); PDF export and text as outlines with the logo default (15); icons on
nodes (16). Spec items in releases 2 and 3 are listed under "Left out on purpose".

**1a leftovers:** lock probe (1), offline and live font flags (2), lib.ts comment (1), toast period (1), insert id
prefix (1), `--image` size first (1), fonts multiplying in history (3), undo clones (5), ELK blocking the worker (16),
inserted SVG with live text (15), stale thumbnails on open (5), Download replacing files (1), .docx alt text and width
(4). The 1a parked follow-ups for 1b: full-cover clips and "keep as one SVG layer" (14).

**Constraint and focus map:**

| Global Constraint or Review Focus line | Built or tested in |
| --- | --- |
| One renderer, new options only | 15 (options), 8 to 10 previews via `edited` |
| Every gesture is ops, one undo step, cancel changes nothing | 6, 7, 8, 9, 10, 11, 12, 13 |
| Hit tests and geometry respect rotation and scale | 6, 7, 8, 10 |
| Snapping targets, guides, 6 px | 7 |
| Boolean ops and clip masks | 11 |
| SVG never embeds fonts; outlines; logo default | 15 |
| PDF pages, 300 dpi rasters, embed or outline | 15 |
| Rendering needs the app, exact message | 15 (PDF), 5 (thumbnails) |
| Packing rule unchanged, gd-<hash> | 2 (flags), 15 (PDF faces stay separate) |
| No eval in the window, ELK never there | 11 (paper checked in the built app), 16 |
| Libraries load on first use | 11, 16 |
| Optional format fields, validated, limits | 15 (`textAsOutlines`), 16 (`Override.d`) |
| Copy rules | 1, 8, 11, 13, 14, 15, 16, 17 |
| Temp GAUZZADOCS_HOME in tests, Linux CI | 3, 5 (and the runner) |
| Isolated manual instance, stop only its PID | 5 to 17 manual steps |
| Focus: rotated groups land where the pointer shows | 6, 7, 8 tests |
| Focus: text across runs, wrap, one undo | 9 tests |
| Focus: boolean holes, rotation, touching, empty | 11 tests |
| Focus: PDF with forbidden or missing fonts | 15 tests |
| Focus: history restores byte for byte, parts kept | 3 tests |

**Type consistency:** `BooleanOp`, `booleanPaths`, `outlineOf` (11); `Anchor`, `toLayerPath`, `anchorsOf` (10);
`CaretStop`, `caretStops`, `spliceRuns` (9); `Tool`, `TOOL_KEYS`, `shapeFromDrag` (8); `snapTargets`, `snapBox`,
`snapPoint` (7, used by 8 and 10); `MAX_IMAGE_FILE`, `IMAGE_FILE_TOO_LARGE` (1, used by 8); `rasterBox`,
`canEmbedInPdf`, `pdfPlan`, `designPdfHtml`, `ExportDeps.pdf` (15); `objectsOf`, `mainObject`, `versionBytes` (3).
