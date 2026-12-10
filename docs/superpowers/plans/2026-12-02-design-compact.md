# Compact (remove hidden strokes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Compact command, from the CLI and the design editor, that deletes layers nothing shows of, as one undo step, only after
checking the drawing stays pixel-identical, and reports layers removed, file size and memory before and after.

**Architecture:** Pure rules and the scan live in `src/shared/design/compact.ts` (testable in Node with injected ink). The
hidden look window draws each candidate's and coverer's ink at 2x with the shared renderer (`designToSvg` with `only`), runs the
scan, and checks the whole drawing before and after, in raster and export mode, at 2x. Main snapshots the design (live or on
disk), asks the look window, measures, and applies a new `compact` op through the usual agent path, so the open editor
gets one undoable change.

**Tech Stack:** TypeScript, Electron (main, hidden look window), shared renderer `src/shared/design/render.ts`, commander CLI,
`node:test` via `node scripts/test.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-01-fast-canvas-and-brush-upgrades-design.md`, section "Compact: remove hidden
strokes", "Agents and the skill", and the Done-when line on Compact.

## Global Constraints

- "A **Compact** command on a group, an artboard or a selection deletes layers nothing shows of, as one undo step.
  Everything still visible stays exactly as it was, and editable."
- "The drawing must stay pixel-identical. Before committing, compare the drawing before and after, at the editor's 2x scale
  and in vector export. If anything differs, keep the layers it would have removed."
- "Only plain layers qualify for removal: no animation timing, not part of a component, not a mask or clip, not a connector
  end. Covering counts only opaque ink above, at full opacity with normal blending."
- "It reports what it saved: layers removed, file size before and after, and memory before and after, as measured."
- CLI: `gdocs design compact <file> [--layer <group>]`, with `--dry-run` to report without changing anything. The skill tells
  agents to run it when a painting is finished, and before handing over a large drawing.
- Flattening a group into one picture is not part of this.
- Brush rendering stays in the shared renderer; nothing rasterizes a stroke into the saved file.
- Anti-goal: plain designs never change unless Compact is run on them.
- Commands: tests `node scripts/test.mjs [fragment]`, typecheck `npx tsc --noEmit`, build `npm run build`. Never run two
  suites at once in the same worktree.

## Rulings made in this plan (Matt to check)

1. **Exact-check failure:** the removal set is narrowed by halving until what's left compares identical. Layers in a half
   that fails, or past 32 checks, are kept. The spec's "keep the layers it would have removed" applies to the layers that
   change the drawing, not to every layer.
2. **Never removed even when covered:** hidden (`visible: false`) and locked layers, since the person set them on purpose.
3. **Memory "as measured":** the bytes the editor holds for the artboard. That is the design model as JSON (UTF-16, so
   length × 2) plus the raster-mode SVG markup the canvas draws (length × 2), each measured by producing it before and
   after. File size is the `.gdesign` bytes `designZipBytes` writes before and after.
4. **Groups:** a group left empty by Compact goes too, when it is itself plain (rule list in Task 1).
5. **Needs the app running**, like `design sample` and PNG export. Without it the CLI prints `RENDER_NEEDS_APP`.

## Review Focus

1. The person or an agent edits the artboard between the scan and the delete. Compact must refuse with nothing changed,
   not delete layers that are now visible. Pinned in Task 1 (stale fingerprint).
2. A covered stroke whose antialiased edge peeks out at partial alpha must be kept. Pinned in Task 2.
3. Layers under a translucent, multiply-blended, blurred or animated layer are never counted as covered. Pinned in Tasks 1
   and 2.
4. An exact-check failure on one layer must not keep the rest from being removed, and must never let a pixel change. Pinned
   in Task 2 (`safeSubset`).
5. Compact on a group must not delete layers outside it, but layers above the group still count as cover. Pinned in Task 1.

---

### Task 1: Compact rules and the `compact` op

**Files:**
- Create: `src/shared/design/compact.ts`
- Modify: `src/shared/ops/design.ts` (the op name list at :262, the `runOp` switch at :273-315; reuse `deleteOp`'s
  `locate`, `dropDangling`, `refitDue` and `refitSoon` the way it does at :938-954)
- Test: `test/design-compact.test.ts`

**Interfaces:**
- Produces, in `compact.ts`:
  - `interface CompactEntry { id: string; candidate: boolean; coverer: boolean }`
  - `compactEntries(design: Design, boardId: string, scope?: { layer?: string; ids?: string[] }): CompactEntry[]`. Every
    leaf (non-group) layer on the artboard, in paint order, bottom first. `candidate` is only true inside the scope: the
    named group's descendants, the listed ids and their descendants, or the whole artboard when there's no scope.
    `coverer` is judged on the whole artboard.
  - `boardFingerprint(board: Artboard): string`, the sha256 (shared `sha256.ts`) of `JSON.stringify(board.layers)`.
  - `const COMPACT_SUMMARY = (n: number) => \`Compacted: removed ${n} hidden layer${n === 1 ? '' : 's'}\``
- **Candidate** (may be removed): a leaf that is visible and not locked, with no `timing`. It isn't an `instance` or a
  `connector`. It isn't the first child of a group with `clip` or `maskMode`. It isn't any connector's `from.layer` or
  `to.layer` on the artboard, and isn't named by any diagram's `nodes`, `links` or `containers` `layer`. No ancestor group
  has `timing`, `blur`, `shadow` or `shadows`.
- **Coverer** (counts as cover): a leaf that is visible, with `opacity` 1, blend `normal` (or unset), no `timing` and no
  `blur`. Every ancestor group has opacity 1 and normal blend, and no `clip`, `maskMode`, `timing`, `blur`, `shadow` or
  `shadows`. Instances and connectors may cover.
- Produces the op `compact { artboard?, ids: string[], fingerprint: string }` → `{ removed: string[], groups: string[],
  skipped: string[] }`:
  1. Refuses with `OpError('The design changed while it was being compacted. Run Compact again.')` when `fingerprint` isn't
     `boardFingerprint` of the artboard.
  2. Skips any id that is missing or no longer a candidate, and lists it in `skipped`.
  3. Deletes the rest in one op.
  4. Deletes groups that this op left empty, when the group has no `timing`, `clip` or `maskMode` and no diagram names it.
  5. Pushes one change, `COMPACT_SUMMARY(removed.length)`, so it is one undo step.

- [ ] **Step 1: Write the failing tests** in `test/design-compact.test.ts`. Build designs with the existing test helpers
  (see `test/design-ops.test.ts` for making a design and running `applyDesignOp`).

```ts
test('every leaf is listed bottom first, and only layers in the scope are candidates', ...)
  // group G [a, b], top-level c above G; scope {layer:'G'} -> a,b candidate; c coverer but not candidate
test('hidden, locked, timed, instance, connector, mask and connector-end layers are never candidates', ...)
test('translucent, multiply, blurred, timed layers, and layers in a clipped or translucent group, never cover', ...)
test('a layer a diagram names is never a candidate', ...)
test('compact deletes the listed candidates as one change and removes groups it emptied', ...)
  // result.removed, result.groups; describe() summary equals COMPACT_SUMMARY(n); a timed or clip group it emptied stays
test('compact skips ids that are no longer candidates', ...)  // an id made locked before the op -> skipped, kept
test('compact refuses a stale fingerprint and changes nothing', ...)  // Review Focus 1
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-compact`. Expected: FAIL (module
  missing).
- [ ] **Step 3: Implement** `compact.ts` and the op. Add `'compact'` to the design op list. It is a write op, so don't add
  it to `READS` in `readOps.ts`.
- [ ] **Step 4: Run the tests, then the whole suite and `npx tsc --noEmit`.** Expected: all pass.
- [ ] **Step 5: Commit:** "Add the compact op and the rules for what Compact may remove"

### Task 2: The coverage scan and the safe subset

**Files:**
- Modify: `src/shared/design/compact.ts`
- Test: `test/design-compact.test.ts`

**Interfaces:**
- Consumes: `CompactEntry` (Task 1).
- Produces:
  - `interface PixelRect { x: number; y: number; w: number; h: number }`, in 2x artboard pixels.
  - `pixelRect(box: Box, boardW: number, boardH: number, scale = 2): PixelRect`: floor the start, ceil the end, clamp to
    the artboard at `scale`. It may be empty (w or h 0).
  - `scanHidden(entries: CompactEntry[], rects: Map<string, PixelRect>, size: { w: number; h: number }, ink: (id: string,
    rect: PixelRect) => Promise<Uint8Array>, onProgress?: (done: number, total: number) => void): Promise<string[]>`.
    `ink` gives the layer's alpha, one byte per pixel of `rect`, row-major.
    - Walk entries top first, keeping a covered mask of `size` (1 byte per pixel).
    - A candidate is hidden when every pixel of its ink with alpha > 0 is covered. One with an empty rect is hidden.
    - A coverer that isn't hidden marks its pixels with alpha 255 as covered.
    - A layer that is neither a candidate nor a coverer is never drawn.
    - Returns the hidden ids in paint order.
  - `safeSubset(ids: string[], same: (remove: string[]) => Promise<boolean>, maxChecks = 32): Promise<string[]>`.
    - Gives the largest set it finds by halving for which `same` holds. It calls `same` at most `maxChecks` times.
    - It returns only a set that `same` returned true for. Every id outside that set is kept.

- [ ] **Step 1: Write the failing tests.** Make synthetic ink from rectangles, at alpha 255 inside and 128 on a one-pixel
  rim when a test asks for an antialiased edge.

```ts
test('a layer wholly under an opaque layer above is hidden; one above it is not', ...)
test('a covered layer whose antialiased edge peeks out is kept', ...)            // Review Focus 2
test('a non-coverer above covers nothing, and its own pixels are never drawn when it is not a candidate', ...)
  // ink spy: never called for an entry with candidate=false, coverer=false
test('a layer two coverers cover together is hidden', ...)
test('a layer with an empty rect (all off the artboard) is hidden', ...)
test('pixelRect rounds outward and clamps to the artboard', ...)
test('safeSubset keeps only the layers that change the drawing', ...)            // Review Focus 4
  // same() false whenever the removal includes 'x' -> result has every id but 'x'; call count <= maxChecks
test('safeSubset never returns a set same() did not approve', ...)               // with maxChecks 3 on 40 ids
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-compact`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `safeSubset` first tries all ids. When that fails it splits them in halves, recurses on each
  half, and checks the union once more. When the union fails it keeps the larger approved half. It keeps nothing it ran
  out of checks for.
- [ ] **Step 4: Run the tests, the suite and the typecheck.** Expected: all pass.
- [ ] **Step 5: Commit:** "Find layers nothing shows of, and narrow a removal to what keeps the drawing identical"

### Task 3: Compact in the look window, from main, CLI and editor

**Files:**
- Create: `src/renderer/src/look/compactRun.ts`
- Modify:
  - `src/renderer/src/look/Look.tsx` (serve a `design-compact` channel next to `design-raster` at :195)
  - `src/preload/index.ts:8`, `src/renderer/src/env.d.ts:5` (channel union)
  - `src/main/look.ts` (a queued `compactInLook` like `rasterize` at :181, with a 15-minute timeout)
  - `src/main/index.ts` (a `designCompact` request case beside `designSample` at :321, and an `api.designCompact` method)
  - `src/cli/design.ts` (a `compact` command beside `sample` at :827)
  - `src/renderer/src/design/DesignEditor.tsx` (a **Compact** item beside "Convert to path" at :1488)
  - `src/renderer/src/design/layerRows.ts` (`layerMenu` at :189: Compact on a group)
- Test: `test/design-cli.test.ts` (the command without the app)

**Interfaces:**
- Consumes: `compactEntries`, `boardFingerprint`, `pixelRect`, `scanHidden`, `safeSubset`, the `compact` op (Tasks 1-2);
  `rasterBox`, `designToSvg` (`only`, `viewBox`, `size`, `mode`) from `render.ts`; `rasterize` from
  `renderer/src/design/raster.ts`; `videoFonts` from `renderer/src/design/video`; `videoSnapshot` and the agent op path
  (`askWindow('agent', …)` when open, `work('runOffline', …)` when closed) in main; `designZipBytes` from
  `core/formats/design.ts`.
- Produces:
  - `runCompact(file: DesignFile, fonts: FontSource, req: { artboard?: string; layer?: string; ids?: string[] }):
    Promise<{ ids: string[]; kept: string[]; fingerprint: string; memory: { before: number; after: number }; layers: { before:
    number; after: number } }>`, in `compactRun.ts`.
    - Ink is drawn with `designToSvg(..., { mode: 'raster', only: id, viewBox: rect / 2, size: rect })` and `rasterize`
      with the full region. Take the alpha channel.
    - Then run `safeSubset`. Its check rasterizes the whole artboard at 2x in raster mode and in export mode, with and
      without the removal (the "after" design comes from applying the `compact` op to a copy), and compares RGBA bytes
      exactly. The "before" pixels are drawn once.
    - `kept` is what the scan found but the check kept.
  - Request `designCompact { path, artboard?, layer?, ids?, dryRun?, agent? }` → `CompactReport`:
    `{ removed: number; kept: number; layers: {before, after}; fileBytes: {before, after}; memoryBytes: {before, after};
    identical: true; dryRun: boolean }`.
    - Unless `dryRun`, and when there's something to remove, apply `{ op: 'compact', artboard, ids, fingerprint }`.
    - `fileBytes.after` is measured on the design the op gives (on the snapshot for a dry run).
    - From the editor, the change is credited to the person (`userName()`), like other person edits.
  - CLI: `gdocs design compact <file> [--layer <group>] [--artboard <name>] [--dry-run] [--json]`, help text "delete
    layers nothing shows of, as one undo step, after checking the drawing stays identical; needs the running app". Text
    output, one line:
    - with removals: `Removed 9,412 of 15,853 layers that nothing showed of. File 1.10 MB -> 0.41 MB. Memory 38.2 MB -> 14.0 MB. The drawing compares identical.`
    - `--dry-run`: the same line starting `Would remove`.
    - nothing to remove: `Nothing to remove: every layer shows.`
    - `, and kept 3 that changed the drawing` goes before the first period when `kept > 0`.
  - Editor: **Object > Compact** works on the selection. A single selected group is the group, and nothing selected is
    the artboard. A group's layer menu gets **Compact**. When it finishes, the result line from above shows in the
    editor's existing notice.

- [ ] **Step 1: Write the failing CLI test:** `design compact` without the app exits non-zero with `RENDER_NEEDS_APP`. With
  `--json`, the error is `{"error": ...}`.
- [ ] **Step 2: Run it to make sure it fails.** Run: `node scripts/test.mjs design-cli`. Expected: FAIL (unknown command).
- [ ] **Step 3: Implement** the look-window runner, channel, main request and api, CLI and editor entries.
- [ ] **Step 4: Run the suite, typecheck and build.** Expected: all pass.
- [ ] **Step 5: Check in the running app** (launch pattern: `<worktree>\node_modules\electron\dist\electron.exe .
  --user-data-dir=<home>\profile` with `GAUZZADOCS_HOME=<home>`, then `node dist/cli.mjs` under the same home).
  1. Make a small design: a rect under an opaque rect, one under a 50% rect, and one peeking out.
  2. Run `--dry-run`: only the first is listed.
  3. Run it for real with the file open in the editor. One layer goes, Ctrl+Z brings it back, and the report shows
     sizes.
  4. Run Object > Compact on a selection.
  Note what you checked in the report.
- [ ] **Step 6: Commit:** "Compact a design from the CLI and the editor"

### Task 4: The skill, ops, help, README, and the face study

**Files:**
- Modify: `src/shared/ops.md` (beside `toPath` at :145), `src/core/agentSkills.ts` (design section), `README.md` (design
  section)
- Test: `node scripts/test.mjs agents`, `node scripts/test.mjs skill-examples`

- [ ] **Step 1: Document** `compact { artboard?, ids, fingerprint }` in `ops.md`, noting that people and agents use
  `gdocs design compact`, which checks the drawing first. Add one skill paragraph with
  `gdocs design compact study.gdesign --dry-run`, then without it. It says to run Compact when a painting is finished and
  before handing over a large drawing, that it needs the app running, and that it's one undo step. Add one README line.
- [ ] **Step 2: Run `node scripts/test.mjs agents`, `node scripts/test.mjs skill-examples` and `npx tsc --noEmit`.**
  Expected: pass.
- [ ] **Step 3: The face study.**
  1. Copy `C:\Users\matt\Documents\gauzzaDocs\Face fragment.gdesign` (15,853 layers, 1080x1350) into a throwaway home.
     Never touch the original.
  2. Run `design compact --dry-run`, then for real, timing both.
  3. Then `design export --format png --scale 2` before and after, and compare the bytes.
  Expected: a large share removed, identical pixels, and smaller file and memory. Put the report line and timings in
  the task report.
- [ ] **Step 4: Commit:** "Describe Compact in the skill, ops, help and README"
