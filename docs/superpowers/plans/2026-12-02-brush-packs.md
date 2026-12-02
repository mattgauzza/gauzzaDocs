# Brush Packs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship free brush packs through the existing plugin marketplace, starting with an Oil pack, so new brushes reach
people and agents without an app release.

**Architecture:** `plugins/marketplace.json` gains a `brushPacks` list beside `plugins`, built and SHA-256 checked by
the existing marketplace script. Installing a pack verifies its files, then copies its brushes into the person's brush
library labeled with the pack. Art brushes gain optional `variants`, picked per layer from the layer id, so one id
(`oil-filbert`) gives varied strokes. Ops that name a library brush by id copy its definition into the design, so the
CLI, live streaming and the Pencil can all use pack brushes.

**Tech Stack:** TypeScript, React 19, Electron, node:test (via `node scripts/test.mjs`), esbuild.

**Spec:** `docs/superpowers/specs/2026-12-01-fast-canvas-and-brush-upgrades-design.md` (Part 2: "Brush packs from the
marketplace", the Oil pack 1.0, "Agents and the skill" as it applies to packs). This is plan 2 of 4. Plan 3 is the
brush engine (curve-following Bristle, along-stroke color, loaded brushes); plan 4 is Compact.

Branch: `design-brush-packs`, stacked on `design-paint-tools` (plan 1, unmerged).

## Global Constraints

- New brushes ship without an app release, free, through the plugin marketplace the app already reads
  (`plugins/marketplace.json` on GitHub, every file checked by SHA-256).
- Installing a pack copies its brushes into the person's brush library (`~/.gauzzadocs/brushes`), labeled with the pack.
  Updating the pack updates those brushes. Designs keep the copies they saved, so a pack update never changes an
  existing drawing.
- An app too old for a pack's brush kinds lists it as needing an update and doesn't install it.
- Nothing is sent to any server beyond the download itself.
- Variants are picked per layer by seed, so agents use one id, such as `oil-filbert`, and still get variety.
- Same picture everywhere: the editor, SVG, PNG, PDF, GIF and MP4 export, `gdocs look` and `design sample` show the
  same strokes. Existing limits hold (brush file limits in `src/shared/design/brushes.ts`, `MAX_ART_POINTS`,
  `MAX_RENDER_OUTPUT`).
- Plain designs don't get slower, heavier on disk, or look different. Designs saved before this open and export
  identically (existing export fixtures stay byte-identical).
- Older apps (0.4.3 and before) ignore `brushPacks` and keep reading `plugins` unchanged; `schema` stays `1`.
- Run the whole suite with `node scripts/test.mjs`, typecheck with `npx tsc --noEmit`, build with `npm run build`, and
  check the marketplace with `npm run marketplace:check`.

## Review Focus

1. **A pack brush id clashes with the person's own brush** (they made `oil-filbert` themselves): their brush is never
   overwritten or removed; the pack's copy takes a free id and the install reports it. Pinned in Task 2.
2. **A downloaded file doesn't match its SHA-256, or the download stops halfway:** nothing in the library changes and
   the error says which file. Pinned in Task 3.
3. **Offline, or the registry setting points somewhere unreachable:** packs list and install from the bundled
   marketplace, as plugins do, and the listing says it's offline. Pinned in Task 3.
4. **A pack update drops or changes a brush a design already uses:** the design keeps drawing exactly as before (it has
   its own copy); only new strokes use the new definition. Pinned in Task 2 and Task 4.
5. **The same stroke picks a different variant in the editor than in an export, or after undo:** the variant comes
   only from the layer id, so every output agrees. Pinned in Task 1.

---

### Task 0: Let drag pictures wait for the tiles they cover

Final-review residual from plan 1. After a drag ends, `bitmapTiles.ts` drops the drag pictures after at most 1 s
(`RELEASE_MS`), which on a heavy board shows the moved layer back at its old place until the redraw lands. The `upTo`
snapshot already keeps a stream of later edits from holding the pictures up.

**Files:**
- Modify: `src/renderer/src/design/bitmapTiles.ts` (`RELEASE_MS` at :24, its use at :315 and :419; the failure path
  at :655)
- Test: `test/design-bitmap-tiles.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
test('drag pictures stay until the tiles dirty at release are drawn, however long that takes', ...) // fake painter answers after 3,000 ms; sheets still up at 2,000 ms, gone after the answer
test('a painter failure keeps the tile waiting for its redraw', ...) // first paint of a release-dirty tile fails, retry succeeds; sheets stay up until the retry lands
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-bitmap-tiles`. Expected: FAIL
  on both.
- [ ] **Step 3: Implement.** Remove the time cap so the release waits only on the `upTo` tiles (the existing
  `MAX_FAILURES` path still ends the wait when the painter is gone), and on a failed tile job restore the tile's
  previous `since` instead of giving it a new one.
- [ ] **Step 4: Run the bitmap tests, then the whole suite.** Expected: all pass, including the existing streaming
  test.
- [ ] **Step 5: Commit:** "Keep drag pictures until the tiles under them are drawn"

### Task 1: Art brush variants, picked per layer

**Files:**
- Modify: `src/shared/design/types.ts` (`BrushDef` :54), `src/shared/design/brushes.ts` (`checkBrush` :36,
  `sameBrush` :74), `src/shared/design/brush.ts` (`pathBrushOutline` :325), `src/shared/design/render.ts`
  (`brushInk` :676), `src/shared/design/brushTexture.ts` (export the seed hash)
- Test: `test/design-brush-variants.test.ts`

**Interfaces:**
- Produces:
  - `BrushDef.art.variants?: { d: string; width: number; height: number }[]`, at most `MAX_ART_VARIANTS = 8`. The
    base `art` shape counts as variant 0; the summed path length of `d` and all variants stays within
    `MAX_BRUSH_PATH`.
  - `seedOf(key: string): number` exported from `brushTexture.ts` (the existing hash: start 17,
    `seed = Math.imul(seed, 31) + charCode`, kept bit-identical so existing Bristle filters don't change).
  - `artVariant(def: BrushDef, layerId: string): { d: string; width: number; height: number }` in `brush.ts`: returns
    `def.art` when there are no variants, otherwise entry `seedOf(layerId) % (variants.length + 1)` of
    `[def.art, ...variants]` (use the unsigned value).

- [ ] **Step 1: Write the failing tests**

```ts
test('an art brush without variants draws exactly as before', ...)           // existing art fixture: same SVG bytes
test('variants are picked from the layer id, the same every time', ...)    // same layer id → same d in two renders and after a JSON round trip
test('different layers spread across the variants', ...)                    // 200 layer ids over 4 shapes: each shape used at least 20 times
test('editor reuse and export pick the same variant', ...)                  // raster+reuse render vs designToSvg: same outline for each layer
test('more than 8 variants or too much path is refused with a note', ...)   // checkBrush rejects; parseBrushFile skips with a note naming the brush
test('sameBrush tells brushes apart by their variants', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-brush-variants`. Expected: FAIL.
- [ ] **Step 3: Implement** the type, the check, `seedOf`, `artVariant`, and use `artVariant(def, l.id)` wherever an art
  brush's shape is read for drawing (`pathBrushOutline` and its callers, including pressure sampling in `addOp` if it
  reads the art). Instances draw with the prefixed id the renderer already uses for that layer.
- [ ] **Step 4: Run the whole suite, typecheck and build.** Expected: all pass; existing export fixtures unchanged.
- [ ] **Step 5: Commit:** "Let an art brush carry variants, picked per layer"

### Task 2: Pack-labeled brushes in the library

**Files:**
- Modify: `src/core/design/brushLibrary.ts`
- Test: `test/design-brushlib.test.ts`

**Interfaces:**
- Produces (all in `brushLibrary.ts`):
  - `type PackLabel = { id: string; name: string; version: string }`
  - A library file may carry `pack: PackLabel` beside `format` and `brushes`; `listLibraryBrushes()` is unchanged.
  - `listLibraryEntries(): Promise<{ def: BrushDef; pack?: PackLabel }[]>`
  - `installPackBrushes(pack: PackLabel, defs: BrushDef[]): Promise<{ added: string[]; updated: string[]; removed: string[]; renamed: { from: string; to: string }[] }>`
    — writes each brush labeled with the pack. A library brush with the same id and the same pack id is replaced. A
    brush with the same id that isn't from this pack is left alone, and the pack's brush takes `brushWithFreeId`.
    Brushes labeled with this pack that the new version no longer has are removed.
  - `removePackBrushes(packId: string): Promise<string[]>` — removes only brushes labeled with that pack.
  - `installedPacks(): Promise<PackLabel[]>` — derived from the labels in the library.

- [ ] **Step 1: Write the failing tests**

```ts
test('installing a pack labels its brushes and lists them with the pack', ...)
test('a pack never overwrites the person\'s own brush with the same id', ...) // own 'oil-filbert' kept byte-for-byte; pack's copy gets 'oil-filbert-2' and is reported in renamed
test('updating a pack replaces its brushes and removes ones the new version dropped', ...)
test('removing a pack removes only its brushes', ...)
test('a design that used a pack brush draws the same after the pack updates', ...) // design copy unchanged; render bytes equal before/after
test('library files without a pack label still read as before', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-brushlib`. Expected: FAIL on the
  new tests.
- [ ] **Step 3: Implement**, keeping the existing temp-file-and-rename writes and the `mutate()` queue.
- [ ] **Step 4: Run the brush library tests and the whole suite.** Expected: all pass.
- [ ] **Step 5: Commit:** "Label library brushes with the pack they came from"

### Task 3: Brush packs in the marketplace

**Files:**
- Create: `src/core/brushPacks.ts`, `src/core/appVersion.ts`
- Modify: `scripts/build-marketplace.mjs`, `src/core/plugins.ts` (export the download-and-verify step from `install`
  :147 so packs reuse it; `Market` type :112), `src/main/worker.ts` (:88-93), `src/main/index.ts` (:920-925),
  `src/renderer/src/lib.ts` (:16-20, :118-122)
- Test: `test/brush-packs.test.ts`, `test/plugins.test.ts` (marketplace is current)

**Interfaces:**
- Consumes: `installPackBrushes`, `removePackBrushes`, `installedPacks` (Task 2); `parseBrushFile` and `checkBrush`
  (`src/shared/design/brushes.ts`); `compareVersions` (`plugins.ts:46`).
- Produces:
  - Repo layout: `plugins/brush-packs/<id>/pack.json` with `{ id, name, version, description, author, tags, icon,
    minApp?, brushes: "<file>.gbrush", preview: "preview.svg" }`. `build-marketplace.mjs` reads these, hashes
    `pack.json`, the `.gbrush` and the preview the same way it hashes plugin files, and writes them to a top-level
    `brushPacks: BrushPackEntry[]` in `marketplace.json` (sorted by id, same `files[{path, sha256, size}]`, `path`,
    `size`), plus a "Brush packs" section in `MARKETPLACE.md`. `--check` covers both. The plugin walk skips the
    `brush-packs` folder.
  - `APP_VERSION: string` from `src/core/appVersion.ts` (read from `package.json`).
  - In `brushPacks.ts`: `type BrushPackEntry` (the listing fields plus `installed?: string; update?: boolean;
    compatible: boolean`); `brushPackLibrary(fallbackDir?): Promise<{ packs: BrushPackEntry[]; offline: boolean }>`
    (`compatible` is `!minApp || compareVersions(minApp, APP_VERSION) <= 0`); `installBrushPack(id, fallbackDir?)`
    (refuses incompatible packs with "<name> needs a newer gauzzaDocs.", downloads to a temp folder, verifies every
    SHA-256, parses the `.gbrush`, refuses with the same message if parsing skipped any brush, then calls
    `installPackBrushes` and returns its report); `removeBrushPack(id)`.
  - The `Market` result gains `brushPacks`; the worker/main/renderer API gains `brushPacksLibrary`,
    `brushPacksInstall`, `brushPacksRemove`.

- [ ] **Step 1: Write the failing tests** (with a local fallback folder holding a test pack, as `plugins.test.ts` does)

```ts
test('the marketplace lists brush packs beside plugins and an old reader still sees only plugins', ...) // parse marketplace.json as 0.4.3 code does: plugins unchanged
test('a pack installs from the marketplace with verified files', ...)
test('a file whose SHA-256 differs is refused and the library is unchanged', ...) // error names the file
test('offline, packs list and install from the bundled marketplace', ...)         // registry unreachable → offline: true
test('a pack that needs a newer app is listed but not installed', ...)            // minApp '99.0.0' → compatible false; install throws "<name> needs a newer gauzzaDocs."
test('an installed pack shows its version and whether an update is waiting', ...)
test('nothing is requested beyond the marketplace and the pack files', ...)       // record fetch URLs
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs brush-packs`. Expected: FAIL.
- [ ] **Step 3: Implement** the build-script, core and wiring changes.
- [ ] **Step 4: Run `npm run marketplace`, then `npm run marketplace:check`, the whole suite, typecheck and build.**
  Expected: all pass.
- [ ] **Step 5: Commit:** "Offer brush packs in the marketplace"

### Task 4: Use library brushes by id in ops, the CLI and the Pencil

**Files:**
- Modify: `src/shared/ops/designLayers.ts` (`brushIdFor` :1074), the op services type (`OpServices`), the CLI's
  apply/stream path and `gdocs design brush --list` in `src/cli/design.ts` (:629-663), the editor's op services in
  `DesignEditor.tsx`
- Test: `test/design-library-brush-ops.test.ts`, `test/design-cli.test.ts`

**Interfaces:**
- Consumes: `listLibraryEntries` (Task 2).
- Produces: `OpServices.libraryBrush?: (id: string) => BrushDef | undefined`. When an `add` or `set` names a brush id
  that is neither built in nor in `design.brushes`, `brushIdFor` asks `libraryBrush` and copies the definition into the
  design (a plain object, never a draft). An unknown id still fails with the current message.
  `gdocs design brush <file> --list` adds library brushes after the design's own, shown as `oil-filbert  Oil filbert
  (library, Oil pack 1.0.0)`; with `--json` each entry carries `source: "builtin" | "design" | "library"` and `pack`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a stroke naming a library brush copies it into the design', ...)            // apply op with brush 'oil-filbert' → design.brushes has it; render matches
test('a design brush with the same id wins over the library', ...)
test('streamed strokes can use a pack brush by id', ...)                          // design stream with brush 'oil-filbert'
test('design brush --list shows library and pack brushes', ...)
test('an id that is nowhere still fails with the current message', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs design-library-brush-ops`. Expected:
  FAIL.
- [ ] **Step 3: Implement.** The CLI and stream load the library once per process; the editor passes its loaded
  library (the Pencil already copies brushes through `brushForDesign`, so check it uses the same definition).
- [ ] **Step 4: Run the whole suite, typecheck and build.** Expected: all pass.
- [ ] **Step 5: Commit:** "Let strokes use library and pack brushes by id"

### Task 5: `gdocs brushes` commands

**Files:**
- Modify: `src/cli/index.ts` (beside the `plugins` commands at :357-417)
- Test: `test/brush-packs-cli.test.ts`

**Interfaces:**
- Consumes: `brushPackLibrary`, `installBrushPack`, `removeBrushPack` (Task 3); `listLibraryEntries` (Task 2).
- Produces:
  - `gdocs brushes list` — the library, one line per brush with its pack.
  - `gdocs brushes packs [query]` — marketplace packs with version, installed version and "needs a newer
    gauzzaDocs" where it applies.
  - `gdocs brushes get <pack...>` — installs or updates; prints added, updated, removed and renamed brushes.
  - `gdocs brushes remove <pack>` — removes a pack's brushes from the library and says designs keep their copies.
  - All take `--json`; errors exit non-zero with `{"error": "..."}`.

- [ ] **Step 1: Write the failing tests** for each command's text and `--json` output against the test pack.
- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs brush-packs-cli`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the whole suite, typecheck and build.** Expected: all pass.
- [ ] **Step 5: Commit:** "Add gdocs brushes commands"

### Task 6: Brush packs in the marketplace window and the brush library

**Files:**
- Modify: `src/renderer/src/shell/Dialogs.tsx` (`PluginsDialog` :69-170), `src/renderer/src/design/Library.tsx`
  (brush library :291-330), `src/renderer/src/design/layerRows.ts` (`brushLibraryRows` :25),
  `src/renderer/src/design/DesignEditor.tsx` (:330-362), `src/renderer/src/App.tsx` (:1080)
- Test: `test/design-layers.test.ts` (row labels)

**Interfaces:**
- Consumes: `brushPacksLibrary`, `brushPacksInstall`, `brushPacksRemove` (Task 3); `listLibraryEntries` (Task 2).
- Produces: the marketplace window gets a "Brush packs" view listing each pack with its preview (shown as an `<img>`
  from the verified SVG), Install, `Update to <version>`, Remove, and "Needs a newer gauzzaDocs" in place of Install
  when incompatible. The brush library shows each pack brush with "· <pack name>" and has a "Get more brushes" button
  that opens the marketplace on the Brush packs view. Removing a pack brush from the library is done by removing the
  pack (its rows have no single Delete).

- [ ] **Step 1: Write the failing test** for `brushLibraryRows` labeling pack brushes and leaving them non-removable.
- [ ] **Step 2: Run it to make sure it fails.**
- [ ] **Step 3: Implement the UI.**
- [ ] **Step 4: Run the suite, typecheck and build, then check it in the running app** (the `run` skill or the bench's
  launch pattern): install the test pack from the Brush packs view, see it in the brush library, paint with it using
  the Pencil, update and remove it. Note what you checked in the report.
- [ ] **Step 5: Commit:** "Show brush packs in the marketplace and the brush library"

### Task 7: The Oil pack 1.0

**Files:**
- Create: `plugins/brush-packs/oil/pack.json`, `plugins/brush-packs/oil/oil.gbrush`,
  `plugins/brush-packs/oil/preview.svg`, `scripts/build-brush-preview.mjs`
- Modify: `plugins/marketplace.json`, `plugins/MARKETPLACE.md` (regenerated)
- Test: `test/brush-pack-oil.test.ts`

The source brushes are the face study's `Oil brushes.gbrush` (17 art brushes: `oil-filbert-1..5`, `oil-ridges-1..5`,
`oil-drag-1..3`, `oil-scumble-1..4`). The controller copies it into the worktree at
`plugins/brush-packs/oil/source.gbrush` before dispatching this task; it is not shipped.

**Interfaces:**
- Produces: pack `oil`, name "Oil", version `1.0.0`, no `minApp` (art brushes with variants only), four brushes, each
  using its source shapes as `art` plus `variants`:
  - `oil-filbert` "Oil filbert" (5 shapes), `oil-ridges` "Oil ridges" (5), `oil-drag` "Oil drag" (3),
    `oil-scumble` "Oil scumble" (4).
  - `preview.svg` drawn by `scripts/build-brush-preview.mjs` with the shared renderer: one sample stroke per brush on a
    light ground, labeled with its name; deterministic, so rebuilding gives the same bytes.

- [ ] **Step 1: Write the failing tests**

```ts
test('the Oil pack holds four brushes with their variants', ...)          // ids, names, variant counts 5/5/3/4
test('the Oil pack fits the brush file limits', ...)                      // parseBrushFile with no notes; size ≤ MAX_BRUSH_FILE
test('the Oil preview is current', ...)                                   // build-brush-preview output equals the committed file
test('the Oil pack is in the marketplace with matching hashes', ...)
```

- [ ] **Step 2: Run them to make sure they fail.** Run: `node scripts/test.mjs brush-pack-oil`. Expected: FAIL.
- [ ] **Step 3: Build the pack.** Tidy only what the limits or the pack format need; keep the shapes as they are.
  Remove `source.gbrush` before committing.
- [ ] **Step 4: Run `npm run marketplace`, the suite, typecheck and build; install the pack with
  `gdocs brushes get oil` against the bundled marketplace (offline) in a throwaway `GAUZZADOCS_HOME`, and stream 300
  strokes using `oil-filbert`, `oil-ridges`, `oil-drag` and `oil-scumble` into a new design; check `gdocs look`.**
  Expected: installs, streams, variants visible.
- [ ] **Step 5: Commit:** "Add the Oil brush pack"

### Task 8: Ops, help and the skill

**Files:**
- Modify: `src/core/agentSkills.ts`, the `gdocs ops` text and CLI help for `brushes` and `design brush`, `README.md`
  (design section)
- Test: `node scripts/test.mjs agents`

- [ ] **Step 1: Add one short example each** to the skill and help: getting a pack (`gdocs brushes get oil`), listing
  brushes, and painting live with the oil set in `gdocs design stream` (a path with `"brush":"oil-filbert"`), saying
  variants are picked per stroke automatically. Keep the live-painting pacing guidance as it is.
- [ ] **Step 2: Add one README line** on brush packs and the Oil pack.
- [ ] **Step 3: Run `node scripts/test.mjs agents` and `npx tsc --noEmit`.** Expected: pass.
- [ ] **Step 4: Commit:** "Describe brush packs in the skill, help and README"
