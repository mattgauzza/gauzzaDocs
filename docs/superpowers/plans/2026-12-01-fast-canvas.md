# Fast Canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a design edit cost about the same at 10,000 layers as at 100, and ship the fallback reader that later
brush features rely on.

**Architecture:** Edits keep unchanged layers as the same objects. The renderer reuses each unchanged layer's markup in
editor mode, with each layer's definitions kept inside its own group. The canvas patches only changed layer elements in
the DOM and skips layers outside the view. Exports keep today's renderer path and stay byte-identical.

**Tech Stack:** TypeScript, React 19, Electron, node:test (via `node scripts/test.mjs`), esbuild.

**Spec:** `docs/superpowers/specs/2026-12-01-fast-canvas-and-brush-upgrades-design.md` (Part 1 and the compatibility
constraint).

This is plan 1 of 4. The others, each written after the one before ships, are: 2 brush packs and the Oil pack, 3 brush
engine upgrades (curve-following Bristle, along-stroke color, loaded tones), and 4 Compact.

## Global Constraints

- Exports (SVG, PNG, PDF, GIF, MP4), `gdocs look` and `design sample` draw every layer and produce byte-identical
  output to today for every existing fixture. Reuse and culling are editor-only (`mode: 'raster'` with `reuse` set).
- Target: `scripts/bench-design-paint.mjs` at 10,000 strokes in batches of 20, for `plain`, `bristle` and an art brush.
  The last batch's acknowledgement time is within 1.5x of the first batch's, and under 150 ms on Matt's machine.
- Moving one layer on a 10,000-stroke artboard previews at screen frame rate.
- Reuse works at every depth, including inside clipped and masked groups.
- Saved files from before this change open, render and export identically.
- The fallback reader must ship in a release before any plan that adds a paint type or brush kind.
- Run the whole suite with `node scripts/test.mjs`, typecheck with `npx tsc --noEmit`, and build with `npm run build`.

## Review Focus

1. **A style, brush definition, component or font change** must redraw every layer that uses it, even though those
   layers' objects are unchanged. Pinned in Task 2.
2. **A connector** must follow a moved end layer when only the end layer changed. Pinned in Task 2.
3. **Undo and redo** swap in older design objects. Reused markup must match what that object draws. Pinned in Task 3.
4. **Zoom or scroll after culling:** layers that come into view must appear within a frame, with nothing missing at
   the edges. Pinned in Task 4.
5. **Animation scrubbing:** timed layers redraw for each frame, untimed ones are reused. Pinned in Task 2.

---

### Task 1: Keep unchanged layers as the same objects after an edit

**Files:**
- Create: `src/shared/ops/keepUnchanged.ts`
- Modify: `src/shared/ops/design.ts:127-170` (`applyDesignOp`, after `runOp` and the limit checks)
- Test: `test/design-keep-unchanged.test.ts`

**Interfaces:**
- Produces: `keepUnchanged(before: Design, after: Design): Design`. It returns `after` with every artboard, layer
  (at any depth), component root, brushes array and styles object replaced by its `before` counterpart wherever the two
  are deep-equal. A group whose children all came back identical, and whose own fields are equal, is itself the
  `before` group.

- [ ] **Step 1: Write the failing tests**

```ts
test('adding one path keeps every other layer object', async () => {
  const file = fileWith3Layers() // helper in the test: a rect, a group holding two paths, a text
  const r = await applyDesignOp(file, { op: 'add', type: 'path', parent: 'G', props: { name: 'New', points: [[0,0],[9,9]], stroke: '#000', fill: 'none' } })
  const [rect0, g0, text0] = file.design.artboards[0].layers
  const [rect1, g1, text1] = r.file!.design.artboards[0].layers
  assert.equal(rect1, rect0); assert.equal(text1, text0)
  assert.notEqual(g1, g0)                                   // the group changed
  assert.equal((g1 as GroupLayer).children[0], (g0 as GroupLayer).children[0]) // its old children kept
  assert.equal(r.file!.design.brushes, file.design.brushes)
})
test('a set on one layer replaces only that layer and its ancestors', ...)  // assert identity on siblings, not on ancestors
test('a style change replaces styles but keeps layers', ...)
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `node scripts/test.mjs design-keep-unchanged`
Expected: FAIL. `rect1 !== rect0`, because `structuredClone` copies everything.

- [ ] **Step 3: Implement `keepUnchanged` and call it in `applyDesignOp`**

Walk both designs together. Match layers by `id` within the same parent, and artboards by `id`. Compare leaf layers
with a structural equality that exits at the first difference, and handles `Uint8Array` and plain objects. Return
`before` objects where equal, and build new parent arrays only where something changed. Apply it to `draft.design`
after `fitConnectors` and `keepFonts`, before the result is returned.

- [ ] **Step 4: Run the tests and the whole suite**

Run: `node scripts/test.mjs design-keep-unchanged` then `node scripts/test.mjs`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/shared/ops/keepUnchanged.ts src/shared/ops/design.ts test/design-keep-unchanged.test.ts
git commit -m "Keep unchanged layers as the same objects after a design edit"
```

### Task 2: Reuse each unchanged layer's markup in the editor renderer

**Files:**
- Create: `src/shared/design/reuse.ts`
- Modify: `src/shared/design/render.ts` (`RenderOptions`, `renderLayer`, `nextId`/`addDef` use in reuse mode,
  `designToSvg`)
- Test: `test/design-reuse.test.ts`

**Interfaces:**
- Consumes: Task 1's identity guarantee.
- Produces:
  - `class LayerReuse { constructor(); stats: { hits: number; misses: number }; clear(): void }` in `reuse.ts`.
  - `RenderOptions.reuse?: LayerReuse`, which is honored only when `mode === 'raster'`.
  - `designToParts(design: Design, artboardId: string, opts: RenderOptions): BoardParts`, where
    `BoardParts = { open: string; background: string; layers: LayerPart[]; close: string }` and
    `LayerPart = { key: string; html: string; children?: LayerPart[]; box: Box | null }`. Joining
    `open + background + layers.map(html) + close` gives a complete SVG. `children` is set for groups. `box` is the
    layer's drawn bounds in artboard coordinates, or null when unknown.

**Rules the implementation must follow:**
- In reuse mode, each layer writes its definitions (gradients, filters, markers, clip paths) in a `<defs>` inside its
  own `<g>`. Gradients aren't shared across layers, so ids depend only on the layer key and never on drawing order.
- A cache entry is keyed by the layer object, plus a signature made from `scope.prefix`, the identities of the
  override chain, `design.styles`, `design.brushes`, `design.components`, `opts.fonts` and `opts.assets`, and the
  drawing options that change output (`mode`, `idPrefix`, `editorReference`). The signature also includes `seconds`
  when the layer or any descendant has timing.
- Never cache connectors, or groups and instances that hold a connector at any depth. A connector's drawing depends on
  other layers.
- A cached entry also restores what the layer spent from the budget, its downgrades and its draw counts, so budgets
  and downgrades come out the same as without reuse.

- [ ] **Step 1: Write the failing tests**

```ts
test('second render reuses every layer', () => {
  const reuse = new LayerReuse(); const d = designWith(200 /* paths in a group */)
  designToSvg(d, board, { ...opts, mode: 'raster', reuse }); reuse.stats.hits = 0; reuse.stats.misses = 0
  designToSvg(d, board, { ...opts, mode: 'raster', reuse })
  assert.equal(reuse.stats.misses, 0); assert.ok(reuse.stats.hits >= 1)
})
test('changing one path in a group redraws only it and its group', ...)       // misses === 2 after keepUnchanged edit
test('a color style change redraws layers that paint with it', ...)          // the style-painted layer's html changes
test('a brush definition change redraws brushed paths', ...)
test('a moved end layer redraws its connector', ...)                         // connector html changes
test('timed layers redraw per second, untimed ones are reused', ...)
test('raster drawing with and without reuse rasterizes the same', ...)        // compare cleaned SVG semantics: same layer order, same paints per layer
test('export mode ignores reuse and stays byte-identical', ...)              // designToSvg(...export, reuse) === designToSvg(...export)
test('budget and downgrades match with and without reuse', ...)
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `node scripts/test.mjs design-reuse`
Expected: FAIL. `LayerReuse` is not defined.

- [ ] **Step 3: Implement `LayerReuse`, `designToParts`, and the reuse path in `renderLayer`**

`designToSvg` keeps its behavior. In raster mode with `reuse`, it joins `designToParts`. `designToParts` builds
`LayerPart` trees by recording, inside `renderLayer`, the html each layer returns and its children's parts. Use
`rasterBox` logic, or the extent already tracked, for `box`.

- [ ] **Step 4: Run the tests and the whole suite**

Run: `node scripts/test.mjs design-reuse` then `node scripts/test.mjs`
Expected: all pass, and `design-export` fixtures are unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/shared/design/reuse.ts src/shared/design/render.ts test/design-reuse.test.ts
git commit -m "Reuse unchanged layers' markup when drawing in the editor"
```

### Task 3: Patch only changed layer elements in the canvas

**Files:**
- Create: `src/renderer/src/design/boardPatch.ts` (pure patch planning), `src/renderer/src/design/BoardSvg.tsx`
- Modify: `src/renderer/src/design/DesignEditor.tsx:1169-1185` (`drawn`), `src/renderer/src/design/Canvas.tsx:1880-1890`
  (the `de-board` div) and `:305-322` (`renderedPreviews`)
- Test: `test/design-board-patch.test.ts`

**Interfaces:**
- Consumes: `designToParts`, `LayerPart`, `LayerReuse` (Task 2).
- Produces:
  - `planPatch(prev: LayerPart[] | null, next: LayerPart[]): PatchStep[]`, where
    `PatchStep = { kind: 'keep' | 'replace' | 'insert' | 'remove' | 'descend'; key: string; index: number; html?: string; steps?: PatchStep[] }`.
    `descend` means that the group's own markup is unchanged apart from its children (same opening tag), and `steps`
    patches those children.
  - `<BoardSvg parts={BoardParts} className={string} />` keeps one `<svg>` element per artboard and applies
    `planPatch` steps to the live DOM. It parses replaced html with a `<template>` in the SVG namespace, and finds
    elements by their `id="l-<key>"`. When `open` or `background` changes, it rebuilds the whole artboard.
- Each editor keeps one `LayerReuse` per open design, and clears it when the design closes.

- [ ] **Step 1: Write the failing tests** (pure, no DOM)

```ts
test('identical parts plan only keeps', () => assert.deepEqual(planPatch(parts, parts).map(s => s.kind), ['keep','keep','keep']))
test('one changed child inside a group plans descend then replace', ...)  // [keep, descend{steps:[keep, replace, keep]}, keep]
test('an added top-level layer plans insert at its index', ...)
test('a removed layer plans remove', ...)
test('a reorder plans remove and insert, never a wrong keep', ...)
test('undo to an older design plans replaces that restore its markup', ...) // prev from design B, next from design A
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `node scripts/test.mjs design-board-patch`
Expected: FAIL. `planPatch` is not defined.

- [ ] **Step 3: Implement `planPatch` and `BoardSvg`, and use them in `DesignEditor` and `Canvas`**

`drawn` in `DesignEditor` calls `designToParts` with the editor's `LayerReuse`. The `de-board` div renders
`<BoardSvg>` instead of `dangerouslySetInnerHTML`. Drag previews in `renderedPreviews` use the same `LayerReuse`, so
a drag redraws only the moving layer.

- [ ] **Step 4: Run the tests, typecheck and build**

Run: `node scripts/test.mjs` then `npx tsc --noEmit` then `npm run build`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/design/boardPatch.ts src/renderer/src/design/BoardSvg.tsx src/renderer/src/design/DesignEditor.tsx src/renderer/src/design/Canvas.tsx test/design-board-patch.test.ts
git commit -m "Patch only changed layers on the design canvas"
```

### Task 4: Skip layers outside the view in the editor

**Files:**
- Create: `src/renderer/src/design/cull.ts`
- Modify: `src/renderer/src/design/BoardSvg.tsx`, and `DesignEditor.tsx` to pass the visible rectangle
- Test: `test/design-cull.test.ts`

**Interfaces:**
- Consumes: `LayerPart.box`.
- Produces: `cullParts(parts: LayerPart[], view: Box, margin: number): LayerPart[]`. A part whose `box` lies
  completely outside `view` grown by `margin` becomes `{ key, html: '<g id="l-<key>" data-offscreen=""></g>', box }`,
  and keeps its place. Parts with `box === null` are never culled. Groups are culled whole, or descended into when
  they straddle the edge.
- `BoardSvg` takes `view?: Box` in artboard coordinates, with a margin of half the view's larger side. It re-plans when
  scrolling or zooming moves the view by more than a quarter of the margin.

- [ ] **Step 1: Write the failing tests**

```ts
test('parts fully outside the grown view become placeholders', ...)    // html includes data-offscreen, key and index kept
test('parts touching the margin stay', ...)
test('unknown boxes are never culled', ...)
test('a straddling group keeps its visible children and placeholders the rest', ...)
test('moving the view back restores the original html', ...)          // cullParts(parts, viewA) then viewB, then planPatch replaces placeholders
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `node scripts/test.mjs design-cull`
Expected: FAIL.

- [ ] **Step 3: Implement `cullParts` and wire the view from the canvas scroller into `BoardSvg`**

- [ ] **Step 4: Run the tests and the whole suite**

Run: `node scripts/test.mjs`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/src/design/cull.ts src/renderer/src/design/BoardSvg.tsx src/renderer/src/design/DesignEditor.tsx test/design-cull.test.ts
git commit -m "Skip layers outside the view on the design canvas"
```

### Task 5: Prove the speed target with the benchmark

**Files:**
- Modify: `scripts/bench-design-paint.mjs`

**Interfaces:**
- Consumes: the built app (`npm run build`).
- Produces: `node scripts/bench-design-paint.mjs <count> <batch> <plain|bristle|soft-edge|art>`. It prints the first
  and last batch acknowledgement times, their ratio, and `PASS` or `FAIL` against the target (last ≤ 1.5 × first and
  last < 150 ms). It also measures a one-layer drag preview on the finished artboard as frames per second, using CDP
  `Runtime.evaluate` over requestAnimationFrame for 2 seconds.
- `art` uses a built-in-free inline art brush with about 60 points, like the face study's filbert.

- [ ] **Step 1: Add the `art` mode, the ratio and PASS/FAIL output, and the drag-preview measurement**

- [ ] **Step 2: Run on the code before Task 1 to record the baseline**

Run: `git worktree add ../bench-baseline <commit before Task 1>`, copy in the updated benchmark, then run
`npm install && npm run build && node scripts/bench-design-paint.mjs 10000 20 art` there. Remove the worktree after.
Expected: FAIL, with last-batch time growing with layer count. Record the numbers in the commit message.

- [ ] **Step 3: Run on this branch for `plain`, `bristle` and `art`**

Run: `npm run build && node scripts/bench-design-paint.mjs 10000 20 plain` (then `bristle`, then `art`)
Expected: PASS for all three, and the drag preview at 55 fps or more.

- [ ] **Step 4: Commit**

```bash
git add scripts/bench-design-paint.mjs
git commit -m "Benchmark design painting with art brushes and drag previews"
```

### Task 5a: Make an edit cost what it changes

Added after Task 5's profile (plain, 10k strokes in one group, last batch 320 ms). The costs were: `refit` →
`boundsOfLayers` over every child on every add (47%), `structuredClone` + `takenIds` + `keepUnchanged` per batch (17%),
`hits` and `nextName` whole-board walks per add (9%), and React commit work (`placeAll`, `trimUndo`/`designWeight`)
per batch (8%).

**Files:**
- Modify: `src/shared/ops/designLayers.ts` (`refit` :200-206, `hits` :42-58, `nextName` :108), `src/shared/ops/design.ts`
  (`applyDesignOp`, `addOp` :671, `insert` :358), `src/shared/ops/keepUnchanged.ts`, and the per-render O(N) work in
  `src/renderer/src/design/DesignEditor.tsx` and `Canvas.tsx` (`placeAll` memo, `trimUndo`/`designWeight`).
- Test: `test/design-edit-cost.test.ts`

**Interfaces:**
- No public op or file-format change. `applyDesignOp(file, op, services)` keeps its signature and results.
- Unchanged objects still come back identical (Task 1's tests keep passing).

**Requirements:**
- Adding a layer to a group grows the group's box by the new child's bounds instead of re-measuring every child. Ops
  that can shrink a group (delete, move out, set geometry) refit that group once per op or batch, not per child.
- Parent lookup by id, name or path, and next-name generation, use indexes built at most once per `applyDesignOp`
  call and updated as the op adds layers. No whole-board walk per added layer.
- Replace the whole-design `structuredClone` + `takenIds` + `keepUnchanged` with copy-on-write: copy only the
  artboards, groups and layers the op touches, so untouched objects are shared without being compared. The
  implementer picks the mechanism (explicit clone-on-touch helpers, or a proxy draft). Limit checks (`pastLimit`,
  `pastZipLimit`) and validation must stay exactly as strict, using incremental totals where they currently re-walk the
  design.
- Per-batch editor work (`placeAll`, undo trimming, design weight) is computed per changed artboard or layer, reusing
  results for unchanged identities.

- [ ] **Step 1: Write the failing tests**

```ts
test('adding to a 10,000-child group does not re-measure its children', ...)  // instrument boundsOf calls (export a counter for tests): an add calls it O(1) times
test('a 20-add apply batch on 10,000 layers is within 3x of the same batch on 100 layers', ...) // time applyDesignOp on both, median of 5
test('a group box after add equals a full refit', ...)                       // compare with boundsOfLayers over all children
test('delete, move out and set geometry still refit exactly', ...)
test('next names and parent lookup match the old behavior', ...)              // names "Path 2", "Path 3"... and parent by name/path
test('limit refusals are unchanged', ...)                                     // the existing over-limit fixtures still refuse with the same messages
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-edit-cost`. Expected: FAIL on the
  O(1) and 3x tests.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the whole suite, typecheck and build.** Run: `node scripts/test.mjs`, `npx tsc --noEmit`,
  `npm run build`. Expected: all pass, including Task 1's identity tests.
- [ ] **Step 5: Commit:** "Make a design edit cost what it changes"

### Task 5b: Keep the board still while dragging, and keep saves cheap

Added after Task 5's drag profile. Each preview frame re-rasterizes the whole SVG board (plain 27 fps, art 41 fps,
bristle 0.4 fps at 10k). At 10k Bristle strokes an edit took 4.9 s and a save 38.7 s, both dominated by rasterizing
per-stroke filters, mostly for the autosave thumbnail.

**Files:**
- Modify: `src/renderer/src/design/Canvas.tsx` (drag previews), `BoardSvg.tsx`, the thumbnail and save path
  (`DesignEditor.tsx` around the `rasterize` call at :1310 and its autosave caller)
- Test: `test/design-drag-layers.test.ts` (pure parts of the split), plus the benchmark

**Requirements:**
- During a drag or pen/pencil preview, the board shows a bitmap snapshot of every layer except the ones being moved,
  taken once when the drag starts. The moving layers draw live in a separate SVG on top, in their stacking position
  (layers above them are drawn into a second snapshot over the overlay, so stacking stays right). When the drag ends,
  the patched board returns. On a design under 500 layers the old path may stay.
- Snapshots are drawn at the screen's device pixel ratio, so nothing looks blurred while dragging.
- The autosave thumbnail is drawn at its final small size, never at full artboard resolution, and does not block
  input: it runs after the save is written or when idle, and a newer save cancels an older thumbnail.
- An edit to one Bristle stroke on a 10k-Bristle design repaints only that stroke's area. If Chromium re-rasterizes
  all filters anyway, mark the strokes so each one's filtered result is cached (for example, by giving each filtered
  layer its own compositing layer with `will-change` or isolation) and measure.

- [ ] **Step 1: Write the failing tests** for the pure part: `splitForDrag(parts: LayerPart[], moving: Set<string>):
  { below: LayerPart[]; moving: LayerPart[]; above: LayerPart[] }`, keeping order at any depth, with moving layers
  inside groups.
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement the split, snapshots, overlay and thumbnail changes.**
- [ ] **Step 4: Run the suite, typecheck and build, then the benchmark** (`node scripts/bench-design-paint.mjs 10000 20
  bristle`). Expected: drag preview at 55 fps or more in all three modes. A Bristle edit under 300 ms, and a save under
  2 s at 10k.
- [ ] **Step 5: Commit:** "Keep the board still while dragging and keep saves cheap"

### Task 5d: Keep the board as a bitmap while editing large designs

Added after Task 5b. At 10,000 Bristle strokes the wall is GPU raster, not script: each stroke's filter
(feTurbulence plus displacement) costs about 3 ms of GPU time, and any change to the board invalidates its tiles, so
re-rasterizing takes 3.5 to 7 s and drag frames stall behind it (drag 6 to 17 fps, edit paint up to 7.6 s). Per-element
`will-change` made about 3,000 compositing layers and ran at 1 fps. Task 5b's drag snapshot is the frozen live board
plus an under-picture, so dragging a low layer lifts every layer above it off the board and re-rasters.

**Files:**
- Modify: `src/renderer/src/design/BoardSvg.tsx`, `Canvas.tsx`, `dragLayers.ts`, and a new bitmap-board module beside
  them; the bench `scripts/bench-design-paint.mjs` (a low-layer drag case and a settle step that waits for GPU raster)
- Test: `test/design-bitmap-board.test.ts` (pure parts: tile/area bookkeeping, which areas an edit dirties)

**Requirements:**
- For a design of 500 layers or more, the editor shows the artboard as device-pixel-ratio bitmap tiles instead of the
  live SVG. The live SVG parts from Tasks 2-4 stay the source of truth; the bitmap is drawn from them.
- An edit re-renders only the tiles its changed layers touch (old and new boxes, including filter and effect margins),
  from the layers in those tiles, off the input path. Until a tile is redrawn, the old tile stays shown, so the board
  never goes blank.
- A drag of any layer, at any depth, shows a below bitmap, the moving layers live, and an above bitmap, taken once at
  drag start. No board re-raster during the drag.
- Zoom changes redraw tiles at the new scale for the visible area first; scrolling draws newly visible tiles within a
  frame of their becoming visible, showing the nearest scale available meanwhile.
- Selection, hover, hit testing, text editing and comments work as before (they don't read the bitmap).
- Exports, `gdocs look` and `design sample` are unchanged.

- [ ] **Step 1: Write the failing tests** for the pure tile and dirty-area bookkeeping.
- [ ] **Step 2: Run them to make sure they fail.**
- [ ] **Step 3: Implement the bitmap board, tile redraw and three-layer drag.**
- [ ] **Step 4: Run the suite, typecheck and build, then the benchmark** for `plain`, `art` and `bristle` at 10,000,
  including a low-layer drag. Expected: drag at 55 fps or more in all three, a Bristle edit visible under 300 ms, MATCH
  between the bitmap and a full redraw at the same scale.
- [ ] **Step 5: Commit:** "Keep the board as a bitmap while editing large designs"

### Task 5c: Re-run the benchmark against the target

- [ ] Run `node scripts/bench-design-paint.mjs 10000 20 plain`, then `bristle`, then `art`. Expected: PASS for batch
  time in all three, drag at 55 fps or more, 1 rebuild, MATCH, and the zoom/scroll sweep PASS. Record the table in the
  ledger. If anything fails, profile it (`BENCH_PROFILE`) and fix it within the owning task's scope.

### Task 6: Fallback reader for paints and brushes this version doesn't know

**Files:**
- Modify: `src/shared/design/validate.ts` (`paint()` at :843 and the brush list reader), `src/shared/design/types.ts`
  (`Paint` color variant, `BrushDef`), `src/shared/design/render.ts` (`brushInk`), the design writer in
  `src/core/formats/design.ts`
- Test: `test/design-forward-compat.test.ts`

**Interfaces:**
- Produces:
  - An unknown paint type comes back as `{ type: 'color', color: <first well-formed stop's color, or the object's
    color field, or '#000000'>, unknown: <the original object> }`. Saving writes `unknown` back exactly, while the
    paint is otherwise unchanged. Any op that sets a new paint drops `unknown`.
  - An unknown brush `kind` with a valid `id` and `name` is kept in `design.brushes` as written, with
    `unknownKind: true`. `brushInk` treats it like a missing brush (an ordinary stroke), and saving writes it back
    unchanged. `gdocs design brush --list` shows it as "needs a newer gauzzaDocs".
- Read notes say once per file: "This design uses brushes or paints from a newer gauzzaDocs. They're drawn simply here
  and kept when you save."

- [ ] **Step 1: Write the failing tests**

```ts
test('an unknown paint type draws as its first stop color and round-trips', ...) // stroke {type:'along',stops:[{offset:0,color:'#112233'},...]} → render stroke="#112233"; save → same JSON
test('an unknown brush kind draws as a plain stroke and round-trips', ...)
test('setting a new stroke paint drops the unknown original', ...)
test('known paints and brushes are unaffected', ...)
```

- [ ] **Step 2: Run them to make sure they fail**

Run: `node scripts/test.mjs design-forward-compat`
Expected: FAIL. The unknown paint is dropped.

- [ ] **Step 3: Implement the reader, render and writer changes**

- [ ] **Step 4: Run the tests and the whole suite**

Run: `node scripts/test.mjs` then `npx tsc --noEmit`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/shared/design/validate.ts src/shared/design/types.ts src/shared/design/render.ts src/core/formats/design.ts test/design-forward-compat.test.ts
git commit -m "Keep and simply draw paints and brushes from newer versions"
```

### Task 7: Release notes and the skill

**Files:**
- Modify: `README.md` (design section), `src/core/agentSkills.ts`

- [ ] **Step 1: Add one README line saying large designs and live painting stay fast, and one line on the fallback**
- [ ] **Step 2: In the skill, change the slow-art-brush warning to say that acknowledgement time no longer grows with
  stroke count. Keep the pacing guidance (2 to 12 strokes a line, a short pause) for watchability.**
- [ ] **Step 3: Run `node scripts/test.mjs agents` and `npx tsc --noEmit`. Expected: pass.**
- [ ] **Step 4: Commit**

```bash
git add README.md src/core/agentSkills.ts
git commit -m "Describe the faster canvas in the README and agent skill"
```
