# Brush Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one stroke paint convincingly: a Bristle whose grain follows the curve and can be tuned, strokes whose color
changes along their length, and loaded brushes that carry lighter ridges and darker grooves of the stroke's own color,
all on one layer, the same in every output; then ship them in the Oil pack 2.0.

**Architecture:**
- **Along-stroke color.** A new paint type, `along`, has stops offset 0 to 1 along the stroke's length. It draws by
  writing the stroke's ink once into `<defs>` in `currentColor`, then placing it once per colored piece with `<use>`,
  each piece clipped to the slab of the stroke between two lengths. Clip paths keep it vector in SVG and PDF.
- **Curve-following Bristle.** A new built-in brush kind, `bristle-curve`, draws as generated vector geometry: bristle
  marks offset from the centerline. It has four optional settings.
- **Loaded brushes.** Any brush except the old filtered kinds may carry `load`. That draws the brush's body plus
  bristle marks in lighter and darker tones of the stroke color, clipped to the body. The tones are white and black
  overlays on `currentColor`, so changing the stroke color recolors all three, and the along pieces get the tones of
  their own color.

**Tech Stack:** TypeScript, React 19, Electron, node:test (via `node scripts/test.mjs`), esbuild.

**Spec:** `docs/superpowers/specs/2026-12-01-fast-canvas-and-brush-upgrades-design.md`. This plan covers these sections:
- Part 2, "Bristle with settings, grain along the curve";
- "Strokes that change color";
- the Oil pack 2.0 paragraph in "Brush packs from the marketplace";
- "Agents and the skill", as it applies.

This is plan 3 of 4. Plan 4 is Compact.

Branch: `design-brush-engine`, from `main` at 9afac4f (plans 1 and 2 merged).

## Global Constraints

- Strokes stay editable vector paths (`type: "path"` with `brush` and `pressure`). Nothing rasterizes a stroke in the
  saved file.
- Brush rendering stays in the shared renderer (`src/shared/design/render.ts`, `brush.ts`, `brushTexture.ts` and new
  files beside them), so every output keeps using one drawing path. Editor, SVG, PNG, PDF, GIF and MP4 export,
  `gdocs look` and `design sample` show the same strokes.
- Existing limits hold: `MAX_ART_POINTS`, `MAX_RENDER_OUTPUT`, the brush file limits, and the 0.2.0 unknown-field budget
  for older readers.
- The built-in `bristle` brush and every existing brush kind draw exactly as today. Existing export fixtures stay
  byte-identical (`test/design-render.test.ts`, `test/design-pdf.test.ts`, `test/fixtures`). Old Bristle definitions
  are never reinterpreted, and the new settings exist only on `bristle-curve`.
- Same seed, same strokes. Every random choice is seeded from the drawn key, `drawnKey(prefix, layer)` in `render.ts`
  (`seedOf` in `brushTexture.ts`), as Bristle and art variants are now.
- Along-stroke color works on the strokes of paths, lines, rectangles and ellipses, plain or brushed. Text and connectors
  are left out. Dashes follow it, and arrowheads take the color at their end. It stays vector in PDF and SVG.
- Changing the stroke color recolors a loaded brush's body, ridges and grooves together.
- Compatibility: the fallback reader from plan 1 (Task 6, b73887c) must ship in a release before this plan's paint and
  brush kind. Releases 0.2 to 0.4.3 may lose them on save, which is accepted. This plan's work releases as **0.5.0**.
  Task 6 bumps `package.json` to 0.5.0. The reader ships first as 0.4.4 from `main` before this branch merges.
- Plain designs don't get slower, heavier on disk, or look different. Part 1's bench numbers hold: with
  `scripts/bench-design-paint.mjs`, the last batch's acknowledgement is within 1.5x of the first and under 150 ms.
- Run the whole suite with `node scripts/test.mjs`, typecheck with `npx tsc --noEmit`, build with `npm run build`, and
  check the marketplace with `npm run marketplace:check`. Tests that touch the brush library set their own
  `GAUZZADOCS_HOME`. Never run two suites in the same worktree at once.

## Review Focus

1. **An along stroke too short to split, or of zero length:**
   - Examples: one point, two identical points, or a 0 px line.
   - It draws as one piece in the first stop's color, with no NaN in the SVG and never more than 64 pieces.
   - Pinned in Task 2.
2. **A curve-following or loaded stroke that is huge:**
   - Examples: 20,000 px long, 400 px wide, or pressure on all 256 samples.
   - Output stays within the geometry budget: it falls back to the plain body stroke, never hangs, and never passes
     `MAX_RENDER_OUTPUT`.
   - Pinned in Task 3 and Task 4.
3. **Paints and brushes where they don't belong:**
   - The cases: `along` on a fill, on text or on a connector, whether from an op, `copy-style`/`pasteStyle`, or a
     hand-written file; and `load` on the old `bristle` or `soft-edge`.
   - An op refuses with a message naming the field.
   - A file read keeps the paint and draws it as its first stop's color, like any color.
   - Pinned in Task 1 and Task 4.
4. **The same stroke in an instance, a flipped group or a rotated layer:**
   - Marks and pieces follow the transformed curve.
   - Each instance copy is seeded from its drawn key, so editor and export agree.
   - Pinned in Task 3.
5. **Pressure that drops to zero partway, or all zero:**
   - A zero-pressure stroke draws nothing.
   - Marks thin out where pressure is low and never cross the body's edge.
   - Pinned in Task 3 and Task 4.

---

### Task 1: The `along` paint

**Files:**
- Modify: `src/shared/design/types.ts` (`Paint`), `src/shared/design/validate.ts` (`paint` :1204, `newerPaint`),
  `src/shared/ops/designLayers.ts` (`paintOf` :400), `src/shared/ops/design.ts` (`layerLine` :707, `pasteStyleOp`
  :1339), `src/shared/design/render.ts` (`solid` :509, as a stopgap until Task 2)
- Test: `test/design-along.test.ts`

**Interfaces:**
- Produces:
  - `Paint` gains `| { type: 'along'; stops: { offset: number; color: string }[] }`. There are 2 to `MAX_STOPS` stops,
    each `#rrggbb` or `#rrggbbaa`, and offsets run 0..1 from start to end.
  - `ALONG_ONLY_STROKES = 'Along-stroke color works on the strokes of paths, lines, rectangles and ellipses.'` is
    exported from `designLayers.ts`.
  - `isAlongTarget(layer: Layer, key: 'fill' | 'stroke'): boolean` is true only for `stroke` on path, line, rect and
    ellipse.

- [ ] **Step 1: Write the failing tests**

```ts
test('an along paint reads, saves and round-trips unchanged', ...)          // stops kept, offsets clamped 0..1, extra keys kept
test('an along paint with fewer than two good stops reads as a color', ...)  // like a gradient: first stop's color
test('ops take an along stroke as an object or JSON text', ...)              // set --stroke '{"type":"along","stops":[...]}'; offsets default evenly
test('ops refuse along on a fill, on text and on a connector', ...)          // error === ALONG_ONLY_STROKES
test('pasteStyle carries an along stroke to a path and skips it on text with a note', ...)
test('read describes an along stroke plainly', ...)                          // flag: 'stroke #112233 to #ddeeff along it' (3+ stops: 'stroke #112233 to #ddeeff along it, 3 colors')
test('a hand-written along fill reads and draws as its first stop color', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-along`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In the reader, `along` is a known paint like `linear` and keeps unknown fields within the existing budget. It is
    no longer a newer paint.
  - Until Task 2, `solid()` treats `along` as its first stop, so it already draws.
  - `pasteStyle` with an along stroke onto text or a connector keeps that layer's own stroke. It reports
    "<name> can't take an along-stroke color, so its stroke was left as it was."
- [ ] **Step 4: Run the whole suite and typecheck.** Expected: all pass.
- [ ] **Step 5: Commit:** "Add the along-stroke paint"

### Task 2: Draw along-stroke color, vector in every output

**Files:**
- Create: `src/shared/design/along.ts`
- Modify: `src/shared/design/render.ts` (`shapeEl` :1301 and its brushed branch, `strokeAttr` :568, `markerAttrs`
  :1715, the aligned-border branch)
- Test: `test/design-along.test.ts`, `test/design-render.test.ts` (fixtures unchanged), `test/design-pdf.test.ts`

**Interfaces:**
- Consumes: `Paint` `along` (Task 1); `measureSubpath`, `parsePath` (`path.ts`); `drawnKey`, `nextId`, `addDef`
  (`render.ts`).
- Produces:
  - `alongPieces(stops: {offset:number;color:string}[], length: number): { from: number; to: number; color: string }[]`
    in `along.ts`.
    - Pieces target 4 px of length, with at most `MAX_ALONG_PIECES = 64` and at least 1.
    - Every stop offset is a piece boundary.
    - Each piece's color is the stops interpolated in sRGB, alpha included, at the piece's middle.
  - `alongSlab(d: string, from: number, to: number, reach: number): string` in `along.ts`. It returns a closed path,
    nonzero fill, covering everything within `reach` of the centerline between lengths `from` and `to`.
    - The first piece extends `reach` before the start and the last extends `reach` past the end, so caps and seated
      arrows are covered.
    - Adjacent slabs share their cut edge exactly.
    - Length runs across all subpaths in order, the way pressure does.
  - `alongCenterline(layer)`: the centerline the length is measured on.
    - A path or line is its own path.
    - A rect or ellipse is its outline, starting at the middle of the bottom edge and running clockwise. This is the
      same start text-path uses (Ruling 23, `src/shared/ops/design.ts:93`).
  - **Drawing:**
    1. The stroke's ink (plain stroke, aligned border or brush outline) goes once into `<defs>` as
       `<g id="ai-<key>-<n>">`, painted `currentColor`.
    2. The ink is placed once per piece: `<use href="#ai-..." color="<hex>" clip-path="url(#<slab>)"/>`, with
       `opacity` when the color has alpha.
    3. Arrowheads are drawn by an unpainted copy of the path carrying only `marker-start`, in the color at 0, and one
       carrying only `marker-end`, in the color at 1.
  - Ids come from `nextId(ctx, …, key)` as today, so reuse (part 1) keeps working.

- [ ] **Step 1: Write the failing tests**

```ts
test('pieces break at every stop and interpolate color at their middle', ...)   // stops 0 #000000, 1 #ffffff, length 40 → 10 pieces; piece 0 color #0d0d0d
test('a long stroke uses at most 64 pieces; a zero-length one uses one', ...)   // Review Focus 1: no 'NaN' in the SVG
test('adjacent slabs meet on the same cut edge', ...)                            // slab(0,s).end edge points === slab(s,L).start edge points
test('an along path, line, rect and ellipse draw one use per piece', ...)        // count <use, colors match alongPieces
test('a dashed along stroke keeps its dasharray in the shared ink', ...)
test('arrowheads take the color at their end', ...)                              // start marker fill = stop 0, end = last stop
test('an along stroke with inside alignment stays inside the shape', ...)
test('a brushed along stroke places the brush outline per piece', ...)           // taper and art brush
test('along strokes stay vector in the PDF plan', ...)                           // pdfPlan(...).raster excludes the layer
test('designs without along paint render byte-identical', ...)                   // existing fixtures
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-along`. Expected: FAIL.
- [ ] **Step 3: Implement** `along.ts`. Use `along.ts` from `shapeEl` whenever `l.stroke?.type === 'along'` and the
  layer is an along target. Build slabs by sweeping quads between centerline samples, the way `closedOutline` in
  `brush.ts` unions cells. Sample at most every 1 px with at most 2,000 samples per slab, and set `reach` to half the
  ink's widest extent plus the arrow length when there are arrows. Other paints take the code paths they take today.
- [ ] **Step 4: Run the whole suite, typecheck and build.** Then check it in the running app:
  1. Draw a lettered word with an along stroke from ink to a lighter tint, plus a dashed along line with an end arrow.
  2. Compare `gdocs look`, a PNG export, an SVG export and a PDF export opened in a viewer.
  3. Check the PDF's along strokes are vector: they still look sharp when zoomed in on the PDF.
  4. Sample the start and end of the stroke with `gdocs design sample`.

  Note what you checked in the report. Expected: all outputs match.
- [ ] **Step 5: Commit:** "Draw along-stroke color as vector pieces in every output"

### Task 3: Curve-following Bristle with settings

**Files:**
- Create: `src/shared/design/bristleMarks.ts`
- Modify: `src/shared/design/types.ts` (`BrushDef`), `src/shared/design/brushes.ts` (`checkBrush`, `BUILTIN_BRUSHES`),
  `src/shared/design/validate.ts` (`BRUSH_KINDS` :1768, known brush fields), `src/shared/design/render.ts` (`brushInk`
  :680, `shapeEl`), `src/shared/ops/design.ts` (`brushOp` list), `src/cli/design.ts` (brush list output),
  `scripts/bench-design-paint.mjs` (a `bristle-curve` choice)
- Test: `test/design-bristle-curve.test.ts`

**Interfaces:**
- Consumes: `measureSubpath`, `seedOf`, `drawnKey`; Task 2's `currentColor` ink, so along works with it.
- Produces:
  - `BrushDef.kind` gains `'bristle-curve'`.
  - `BrushDef.bristle?: { density?: number; length?: number; coverage?: number; edge?: number }`. It is only allowed
    on `bristle-curve`; elsewhere `checkBrush` refuses it with "Bristle settings work only on a bristle-curve brush."
    The settings are:
    - `density`: marks per px of stroke width, 0.1 to 2, default 0.5. The mark count is `round(width × density)`,
      clamped to 3..48.
    - `length`: 0 to 1, default 0.6. At 0 marks are short and broken, about half the stroke width long; at 1 they run
      the whole stroke.
    - `coverage`: 0 to 1, default 0.6. At 1 a solid core spans 90% of the width under the marks; at 0 there is no core
      and marks break often.
    - `edge`: 0 to 1, default 0.3. At 0 the edges are clean; at 1 the outer marks wander and end early.
  - `BUILTIN_BRUSHES` gains `{ id: 'bristle-curve', name: 'Bristle (follows the curve)', kind: 'bristle-curve',
    pressure: true }`. The `bristle` entry is unchanged.
  - `bristleMarks(d: string, def: BrushDef, size: number, pressure: number[] | undefined, seedKey: string): BristleInk | null`
    in `bristleMarks.ts`. `BristleInk` is `{ core?: string; marks: { d: string; tone: 'body' | 'ridge' | 'groove' }[]; markWidth: number }`.
    - `core` is an outline for nonzero fill.
    - `marks` are open polylines, drawn as strokes `markWidth` wide with round caps.
    - The marks share one centerline sampling (step at least 1.5 px, at most 400 samples). Each mark is simplified to
      a 0.3 px tolerance.
    - Pressure scales each mark's offset and ends marks where it falls below their offset.
    - It returns `null` past `MAX_MARK_POINTS = 60_000`, and the renderer then draws the plain round stroke.
    - Every tone is `body` until Task 4.

- [ ] **Step 1: Write the failing tests**

```ts
test('a bristle-curve circle draws marks that run along the circle', ...)   // each mark segment within 20° of the circle tangent at its point
test('the built-in bristle draws exactly as before', ...)                    // byte-identical to the current output
test('the same layer id draws the same marks in every output and after undo', ...)
test('each setting changes what it says', ...)                               // density → mark count; length → mean run length; coverage → core width; edge → outer mark offsets vary more
test('bristle settings out of range or on another kind are refused, naming the field', ...)
test('a 300 px stroke 24 px wide stays under 20 KB of SVG', ...)
test('a huge stroke falls back to a plain stroke without hanging', ...)     // Review Focus 2
test('pressure thins the marks and zero pressure draws nothing', ...)        // Review Focus 5
test('an instance copy and a flipped group draw marks along the transformed curve', ...) // Review Focus 4
test('brush list shows bristle-curve and its settings', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-bristle-curve`. Expected: FAIL.
- [ ] **Step 3: Implement.** The kind is vector geometry, so it is not a `brushTexture` and stays vector in PDF. The
  ink is the core filled with `currentColor` plus one compound `<path>` per tone, stroked with `currentColor`.
- [ ] **Step 4: Run the whole suite, typecheck and build.** Then run `node scripts/bench-design-paint.mjs` with
  `bristle-curve` at 10,000 strokes. Expected: the last batch is within 1.5x of the first and under 150 ms. Check a
  Bristle circle in the editor, an SVG, a PNG and a PDF, and record the numbers and what you saw in the report.
- [ ] **Step 5: Commit:** "Add a Bristle whose grain follows the curve, with settings"

### Task 4: Loaded brushes

**Files:**
- Modify: `src/shared/design/types.ts`, `src/shared/design/brushes.ts` (`checkBrush`), `src/shared/design/validate.ts`,
  `src/shared/design/bristleMarks.ts`, `src/shared/design/render.ts`, `src/shared/ops/design.ts` (brush list)
- Test: `test/design-loaded-brush.test.ts`

**Interfaces:**
- Consumes: `bristleMarks` (Task 3), `currentColor` ink and along pieces (Task 2).
- Produces:
  - `BrushDef.load?: { ridges: number; grooves: number }`. Each amount runs 0 to 1. It is allowed on `taper`,
    `calligraphic`, `art`, `pattern` and `bristle-curve`. On `bristle` or `soft-edge`, `checkBrush` refuses it with
    "A loaded brush can't be bristle or soft-edge. Use bristle-curve."
  - **How a loaded brush draws:**
    - The body is the brush's own ink in `currentColor`: its outline, or for `bristle-curve` its core and body marks.
    - On top go bristle marks from `bristleMarks`, using the brush's `bristle` settings or their defaults. Each mark's
      tone is picked by seed: half are ridges and half are grooves.
    - Ridge marks are drawn twice, in `currentColor` and then in `#ffffff` at opacity `ridges × 0.6`.
    - Groove marks are drawn in `#000000` at opacity `grooves × 0.6`.
    - Marks are clipped to the body outline. A `bristle-curve` body has no separate outline, so its marks stay inside
      its width.
    - The whole thing is one ink group, so Task 2's along pieces and a stroke color change recolor everything.
  - The brush list shows `loaded (ridges 0.4, grooves 0.3)`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a loaded art brush draws body, ridges and grooves on one layer', ...)   // one layer element; white and black overlays at the set opacities
test('changing the stroke color recolors body, ridges and grooves', ...)       // only currentColor's value changes in the SVG
test('a loaded brush with an along stroke tones each piece from its own color', ...)
test('ridges 0 and grooves 0 draw the plain brush', ...)                       // same ink as without load, plus no overlays
test('load on bristle or soft-edge is refused, and out-of-range amounts name the field', ...)
test('a huge loaded stroke stays within budget', ...)                          // Review Focus 2
test('loaded strokes stay vector in the PDF plan', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-loaded-brush`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the whole suite, typecheck and build.** Then run the bench with an inline loaded art brush (add a
  `loaded` choice: the bench's art brush plus `load: {ridges: 0.4, grooves: 0.3}`). Expected: within part 1's numbers.
  Record the result in the report.
- [ ] **Step 5: Commit:** "Add loaded brushes with ridges and grooves from the stroke color"

### Task 5: Along color and brush settings in the editor

**Files:**
- Modify: `src/renderer/src/design/Props.tsx` (`PaintRow` :142, `PAINT_TYPES` :134, `BrushPick` :778, `PencilProps`
  :788, `LayerProps` :810), `src/renderer/src/design/gradient.ts` (stop editing, if shared)
- Create: `src/renderer/src/design/BrushSettings.tsx`
- Test: `test/design-props.test.ts` (or the existing props/rows test file; pure helpers only)

**Interfaces:**
- Consumes: Tasks 1, 3 and 4.
- Produces:
  - **The Stroke paint row:**
    - It offers "Along" beside Color, Linear and Radial on path, line, rect and ellipse layers. The Fill row and text
      never offer it.
    - Along edits its stops like a gradient's, with no angle.
    - Switching to Along from a color makes stops at 0 (the color) and 1 (the color lightened 40%).
  - **`BrushSettings`** shows sliders for a `bristle-curve` brush's four settings and for a loaded brush's Ridges and
    Grooves:
    - In `PencilProps`, a change edits the Pencil's own copy of the brush, and new strokes use it.
    - In `LayerProps`, a change sets the layer's brush to an edited copy (the op gives it a free id), so other layers
      keep theirs.
    - Changes are undoable, and a slider drag commits once on release.
  - `editedBrush(def: BrushDef, change: Partial<Pick<BrushDef, 'bristle' | 'load'>>): BrushDef` is a pure helper. It
    keeps the id and name, and the op layer frees the id.

- [ ] **Step 1: Write the failing tests** for `editedBrush`, and for the paint-type choices offered per layer type and
  per row.
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement the UI.**
- [ ] **Step 4: Run the suite, typecheck and build, then check it in the running app** with a throwaway
  `GAUZZADOCS_HOME`:
  1. Paint with the Pencil using `bristle-curve`, change its settings and paint again.
  2. Give a stroke an Along color and edit its stops.
  3. Load a brush and change Ridges.
  4. Undo each change.

  Check free RAM first and run one instance. Note what you checked in the report.
- [ ] **Step 5: Commit:** "Edit along color and brush settings in the editor"

### Task 6: The Oil pack 2.0, and packs that say which app they need

**Files:**
- Modify: `src/core/brushPacks.ts` (`checkPackFolder`, `writeBrushPack`), `src/shared/design/brushes.ts`,
  `package.json` (version 0.5.0), `plugins/brush-packs/oil/*`, `plugins/marketplace.json`, `plugins/MARKETPLACE.md`
  (regenerated)
- Test: `test/brush-pack-make.test.ts`, `test/brush-pack-oil.test.ts`

**Interfaces:**
- Consumes: `checkPackFolder`, `gdocs brushes pack --from` (plan 2), Tasks 3 and 4.
- Produces:
  - `BRUSH_ENGINE_VERSION = '0.5.0'`, exported from `brushes.ts`.
  - `brushNeedsApp(def: BrushDef): string | undefined` returns `BRUSH_ENGINE_VERSION` for a `bristle-curve` brush or
    one with `load`, and `undefined` otherwise.
  - `checkPackFolder` adds an error when a brush needs a newer app than the pack's `minApp`:
    "<brush name> needs minApp <x.y.z> or later."
  - `gdocs brushes pack` fills `minApp` from the brushes when it isn't given, and keeps a given `minApp` that is
    higher.
  - **Oil 2.0.0** has `minApp` `0.5.0` and six brushes:
    - It keeps the four 1.0 brushes unchanged.
    - It adds `oil-filbert-loaded` "Oil filbert, loaded": the filbert art and variants with
      `load: {ridges: 0.45, grooves: 0.35}`.
    - It adds `oil-flat` "Oil flat": `bristle-curve` with `bristle: {density: 0.7, length: 0.8, coverage: 0.75,
      edge: 0.35}`, `load: {ridges: 0.4, grooves: 0.3}` and `pressure: true`.
    - It is built with `gdocs brushes pack plugins/brush-packs/oil --from <file> --version 2.0.0 ...`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a pack using bristle-curve or load needs minApp 0.5.0', ...)        // check error names the brush; pack fills minApp
test('the Oil pack 2.0 keeps the 1.0 brushes and adds the loaded filbert and flat', ...)
test('the Oil pack 2.0 passes the pack check and its preview is current', ...)
test('an app older than minApp lists Oil 2.0 as needing a newer gauzzaDocs', ...)  // compatible() with APP_VERSION 0.4.4
```

- [ ] **Step 2: Run them to make sure they fail.** Expected: FAIL.
- [ ] **Step 3: Implement.** Bump `package.json` to `0.5.0`, then build the pack and run `npm run marketplace`.
- [ ] **Step 4: Run the suite, typecheck, build and `npm run marketplace:check`.** Then check it in the running app:
  1. Install Oil 2.0 offline in a throwaway home.
  2. Stream a 300-stroke oil study, one layer per stroke, using `oil-filbert-loaded`, `oil-flat` and the 1.0 brushes.
  3. Export a PNG at 2x and view it next to the face study.

  Note the PNG's path in the report so Matt can judge whether it looks painted.
- [ ] **Step 5: Commit:** "Add the Oil pack 2.0 with loaded brushes, and packs that name the app they need"

### Task 7: Ops, help, the skill, and the older-version check

**Files:**
- Modify: `src/core/agentSkills.ts`, the `gdocs ops` text (`src/shared/ops/design.ts` header), CLI help for
  `design set --stroke` and `design brush`, `README.md` (design section)
- Test: `node scripts/test.mjs agents`

- [ ] **Step 1: Add one short example each** to the skill, `gdocs ops` and the help:
  - an along stroke: `--stroke '{"type":"along","stops":[{"offset":0,"color":"#1b2a4a"},{"offset":1,"color":"#8fb3e0"}]}'`;
  - a `bristle-curve` path with `bristle` settings, given inline in `brush`;
  - a loaded brush added with `gdocs brushes add -`;
  - painting live with Oil 2.0 (`oil-flat`, `oil-filbert-loaded`), one layer per stroke.

  Keep the live-painting pacing guidance as it is, and say that agents no longer need to stack layers for a painted
  look.
- [ ] **Step 2: Add one README line** on along color, the curve-following Bristle and loaded brushes.
- [ ] **Step 3: Check the older-version fallback** with a file using every new field:
  - The fields: along on a path, line, rect and ellipse; `bristle-curve` with settings; `load`.
  - Build `main` at 9afac4f in a scratch worktree (link `node_modules` from this worktree). With that build's CLI,
    `read` and `export --format svg` the file, then save it with a `design set` on another layer.
  - Expected: it reads with no errors, along strokes draw in their first stop's color, the new brushes draw as plain
    strokes, and the saved JSON keeps every new field unchanged.
  - Record the commands and results in the report.
- [ ] **Step 4: Run `node scripts/test.mjs agents`, the whole suite, and `npx tsc --noEmit`.** Expected: pass.
- [ ] **Step 5: Commit:** "Describe along color, curve-following Bristle and loaded brushes in the skill, help and
  README"
