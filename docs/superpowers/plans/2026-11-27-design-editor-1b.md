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

### Task 12: The full properties panel, align and distribute

**Files:**
- Modify: `src/renderer/src/design/Props.tsx`, `src/renderer/src/design/design.css`
- Test: manual; the props it sends are the ops' existing props, covered by design-ops.

**Interfaces:**
- Consumes: `set`, `align`, `distribute` ops; `writeProps` keys (designLayers.ts `COMMON`, `TEXT_PROPS`).
- Produces, in the right panel (sentence case headings):
  - Every layer: rotation (Task 6), and under Effects: shadow on or off with x, y, blur and color, and blur.
  - Shapes: dash (a text field of numbers, "4 2").
  - Text: weight (a select of 100 to 900 in steps of 100), italic, align (left, center, right, justify), vertical align
    (top, middle, bottom), letter spacing, line height, and box or point.
  - Two or more layers: Align (left, center, right, top, middle, bottom; to the selection, or to the artboard when one
    layer is selected) and, for three or more, Distribute across and down; opacity and fill set on all of them as one
    apply.

- [ ] **Step 1: Run `npm test`, `npx tsc --noEmit`, `npm run build`** after the change. Expected: PASS.
- [ ] **Step 2: Manual check:** each new field on a rect, a text and a group; align three layers, distribute them;
  each change is one undo step; screenshots in light and dark.
- [ ] **Step 3: Commit** `feat(design): effects, text details, align and distribute in the properties panel`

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
