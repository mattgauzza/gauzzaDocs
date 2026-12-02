# Fast canvas and brush upgrades

Date: 2026-12-01. Status: approved by Matt on 2026-12-01.

## Why

Painting a face study live in gauzzaDocs showed two problems.

1. The canvas gets slower with every layer. Each change redraws the whole artboard, so a streamed batch took about 3.4
   seconds once the design held about 6,000 brush strokes. A 2,200-stroke eye pass took 18 minutes. Large logos,
   diagrams and imported SVGs pay the same cost.
2. The brushes can't paint convincingly. Each stroke is one flat color, Bristle has no settings and its grain runs
   along the stroke's bounding box rather than the stroke, and an oil look took three stacked layers per stroke built
   from hand-made art brushes.

Matt wants oil painting as one option among many, not the focus. Logo and layout work must not wait behind it or get
worse because of it. Agents will create most of the art, through the CLI and live streaming, and people should be able
to use the same brushes by hand with the Pencil.

This is part 1 and 2 of three, done in order. Part 3, painted layers with smudge and thick paint (release 3), gets its
own design later. Matt has approved reversing the original spec's "no textured brushes, smudge or selections" line for
release 3.

## Goals

- **Speed.** Redraw only what changed, and draw only what is in view. A change to one layer costs about the same at
  100 layers as at 10,000.
- **Bristle settings.** Bristle grain follows the stroke's curve and can be tuned.
- **Strokes that change color.** One stroke can shift color along its length, and a loaded stroke can carry lighter
  and darker bristle tones, without extra layers.
- **Brush packs.** New brushes, starting with an Oil pack, ship free through the marketplace without an app release.
- **Same picture everywhere.** The editor, SVG, PNG, PDF, GIF and MP4 export, `gdocs look` and `design sample` all show
  the same strokes.

## Non-goals

- Smudge, wet blending, thick-paint relief, painted (pixel) layers, erasing and flattening a group into a picture:
  part 3.
- New text, layout or logo tools.
- Pressure curves, tilt or other pen settings beyond today's pressure.

## Anti-goals

These would make it a failure even if the features work.

- Plain designs (logos, diagrams, posts) get slower, heavier on disk, or look different from today.
- A design saved before this opens or exports differently.
- Agents have to stack several layers per stroke to get a painted look.
- The editor and the exports disagree about how a stroke looks.

## Constraints

- Strokes stay editable vector paths (`type: "path"` with `brush` and `pressure`). Nothing here rasterizes a stroke in
  the saved file.
- Brush rendering stays in the shared renderer (`src/shared/design/render.ts`, `brush.ts`, `brushTexture.ts`), so every
  output keeps using one drawing path.
- Existing limits hold: art budget (`MAX_ART_POINTS`), render output budget (`MAX_RENDER_OUTPUT`), brush file limits,
  and the 0.2.0 unknown-field budget for older readers.
- Matt decided compatibility holds only from now on. The first release adds a fallback reader: an unknown paint draws
  as an ordinary stroke in its first stop's color, an unknown brush kind draws as a plain stroke, and both are kept
  unchanged when the file is saved. New paint types and brush kinds ship in a later release than that reader. Releases
  0.2 to 0.4.3 may lose new paints and brushes when saving, which is accepted.
- Same seed, same strokes. Grain is seeded from the layer, as Bristle is now, so a stroke looks identical every time
  and in every output.

## Approaches considered

- **A. Better vector brushes and faster redraws (chosen).** It keeps strokes editable for agents, and the speed work
  helps every kind of design.
- **B. Painted (pixel) layers with smudge and textured brushes.** This gives real blending, but strokes can't be edited
  afterwards, agents struggle to steer it and it's the largest job. It moves to part 3 instead of being dropped.
- **C. Speed fix and an oil brush pack only.** This is the smallest, but strokes stay one flat color with box-aligned
  grain. It is fully contained in A.

Matt chose to do all of them in order: A, which includes C, then B.

## Part 1: Fast canvas

### What changes for people

- Streaming thousands of strokes keeps a steady pace. Acknowledgements don't slow as the drawing grows.
- Panning and zooming a heavy design stays smooth.
- Nothing looks different.

### Design

- **Per-layer reuse, at every depth.** Agents group strokes by pass (the skill tells them to), so one group can hold
  thousands of strokes. Reuse therefore reaches into groups, including masked and clipped groups: the editor keeps each
  layer's drawn output and rebuilds only layers whose content
  changed, along with anything that depends on them: connectors to a moved layer, instances of a changed component,
  layers using a changed color style or brush, and masks and groups whose children changed. Design edits already
  replace changed objects rather than mutating them, so object identity is the cheap change signal. The builder should
  confirm that holds for every op.
- **Ids stay unique.** The renderer numbers gradient, filter and marker ids in drawing order (`nextId`). Reused output
  needs ids that don't depend on what was drawn before it. Base them on the layer id (with the instance prefix), so a
  layer's output is the same wherever it lands.
- **DOM updates, not a full replace.** The canvas updates changed layer elements in place instead of replacing the
  artboard's whole `innerHTML`.
- **Draw what's in view.** In the editor, layers whose drawn bounds sit fully outside the visible area plus a margin
  are skipped and drawn when scrolled to. Exports, `look`, `sample` and video frames always draw everything.
- **Previews.** Drag previews (`renderedPreviews` in `Canvas.tsx`) use the same reuse, so dragging one layer on a heavy
  artboard redraws only that layer.
- **Animation.** While the timeline is playing or scrubbing, layers with timing are redrawn per frame and the rest are
  reused.

### Done when

- `scripts/bench-design-paint.mjs` with 10,000 strokes in batches of 20, for plain, bristle and the new oil brushes:
  the last batch's acknowledgement time is within 1.5x of the first batch's, and under 150 ms on Matt's machine.
- Moving one layer on a 10,000-stroke artboard previews at screen frame rate.
- The design export and render test suites produce byte-identical SVG for every existing fixture, and every output
  matches the editor.

## Part 2: Brush upgrades

### Bristle with settings, grain along the curve

- Bristle grain is generated along the stroke, so the bristle marks bend with the curve. A circle drawn with Bristle
  shows grain running around it.
- New optional settings on a Bristle brush definition (names are the builder's to finalize):
  - **Density:** how many bristle marks per unit of width.
  - **Mark length:** short and broken, or long and continuous.
  - **Coverage:** solid core to dry and broken.
  - **Edge:** clean edge to ragged.
- Existing Bristle strokes keep their current look. The built-in `bristle` id stays as it is today. Curve-following
  grain is a new built-in, and the change must not alter saved drawings.
- The settings exist only on the new curve-following brush. Old Bristle definitions are never reinterpreted.
- The builder decides how to draw it: generated geometry, an art pattern mapped along the path, or filters. The
  requirements are the same picture in every output and staying fast (part 1 numbers). Like today's Bristle, it may be
  a 300 dpi picture in PDF.

### Strokes that change color

- **Along the stroke.** A stroke can take a paint that changes along the stroke from start to end. Its stops have an
  offset from 0 to 1 along the stroke's length. It works on the strokes of paths, lines, rectangles and ellipses, plain
  or brushed, which also suits lettering and logo marks, for example a stroke going from ink to a lighter tint. Dashes
  follow it and arrowheads take the color at their end. Text and connectors are left out.
- **Along-stroke color stays vector in PDF and SVG**, as real geometry split into colored pieces, because logo work
  must not turn into pictures. Loaded tones may be pictures in PDF wherever Bristle already is.
- **Loaded brush.** A brush can carry tones derived from the stroke's color: lighter bristle ridges and darker grooves,
  with set amounts. One layer then draws body, ridges and grooves together. Changing the stroke color recolors all
  three.
- Read and the CLI describe these paints plainly, and `copy-style` and `pasteStyle` carry them.

### Brush packs from the marketplace

After one release that adds pack support, new brushes ship without an app release, free, through the plugin marketplace the app already reads
(`plugins/marketplace.json` on GitHub, every file checked by SHA-256).

- A **brush pack** is a new marketplace item: a `.gbrush` file plus its listing (name, description, preview image,
  version, and the minimum app version for the brush kinds it uses).
- Installing one copies its brushes into the person's brush library (`~/.gauzzadocs/brushes`), labeled with the pack.
  Updating the pack updates those brushes. Designs keep the copies they saved, as they do now, so a pack update never
  changes an existing drawing.
- People browse and install packs in the marketplace and from the brush library ("Get more brushes"). Agents install
  them with a CLI command (for example `gdocs brushes get oil`), and `gdocs design brush --list` shows installed pack
  brushes.
- An app too old for a pack's brush kinds lists it as needing an update and doesn't install it.
- Nothing is sent to any server beyond the download itself.
- **First pack: Oil.** It holds the brushes made for the face study (`Oil brushes.gbrush`: filbert bodies, bristle
  ridges, dry drags, scumbles), tidied up. It ships with the release that adds pack support. When the loaded and
  curve-following kinds ship, a 2.0 of the pack adds loaded filberts and a flat using them. Variants are picked per
  layer by seed, so agents use one id, such as `oil-filbert`, and still get variety.

### Compact: remove hidden strokes

Paintings pile up strokes that later strokes cover completely (the face study held about 14,000). They cost memory,
speed and file size while showing nothing.

- A **Compact** command on a group, an artboard or a selection deletes layers nothing shows of, as one undo step.
  Everything still visible stays exactly as it was, and editable.
- The drawing must stay pixel-identical. Before committing, compare the drawing before and after, at the editor's 2x
  scale and in vector export. If anything differs, keep the layers it would have removed.
- Only plain layers qualify for removal: no animation timing, not part of a component, not a mask or clip, not a
  connector end. Covering counts only opaque ink above, at full opacity with normal blending.
- It reports what it saved: layers removed, file size before and after, and memory before and after, as measured.
- CLI: `gdocs design compact <file> [--layer <group>]`, with `--dry-run` to report without changing anything. The
  skill tells agents to run it when a painting is finished, and before handing over a large drawing.
- Flattening a group into one picture is left for part 3, as an option to turn a group into a painted layer.

### Agents and the skill

- `gdocs ops`, the CLI help and the installed skill describe the new settings, paints and brushes, with one short
  example each, including how to paint live with the oil set.
- The skill keeps the live-painting pacing guidance added in the face study.

### Done when

- Compact on the face study removes a large share of its strokes, the drawing compares pixel-identical, and the report
  shows smaller memory and file size.
- The Oil pack installs from the marketplace on the release that adds packs, and its brushes work live from the CLI and the
  Pencil.
- A 300-stroke oil study streamed with the Oil pack's loaded brushes, one layer per stroke, looks painted to Matt. The face
  study is the comparison.
- A Bristle circle shows grain following the curve in the editor, SVG, PNG and PDF.
- A logo test: a lettered word with an along-stroke color change exports to SVG and PDF matching the editor, and is
  still editable by its points.
- Designs saved before this change open, render and export identically.
- Older-version fallback is checked with a file using every new field.

## Left to the builder

- How reuse tracks dependencies, and how the editor's SVG is split into per-layer elements.
- How curve-following grain and loaded tones are drawn, within the constraints above.
- Final property names and value ranges, matching the existing ops style.
- The exact shapes and count of oil brush variants.
- How Compact finds covered layers. Coverage measured at 2x is fine, as long as the final check is exact.
- How pack brushes are labeled and grouped in the brush library, and the marketplace listing layout for packs.
- Pencil and properties-panel controls for the new settings: follow the existing brush library patterns.

## Calls made in this draft (Matt to check)

- Part 1 ships before part 2, because part 2's denser strokes depend on it. The Oil pack (1.0) ships with pack support.
- New brushes ship as marketplace packs rather than as built-in brushes, so adding brushes never needs a release.
- The built-in `bristle` stays unchanged, and curve-following grain is a new built-in.
- Along-stroke color works on path, line, rectangle and ellipse strokes, not text or connectors, and stays vector in PDF.
- Reuse reaches inside groups, since agents group strokes by pass.
- The new Bristle settings exist only on the new curve-following brush.
- In the editor, layers out of view are skipped. Exports always draw everything.
