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
