# Design editor release 2: handoff

For the agent picking this up. Read this, then the plan, then go.

## Final review checkpoint

All 48 planned tasks are implemented. All four hands-on passes passed in both themes. Task 47's Instagram workflow passed in both themes and ran again in dark on the final fix commit. The final code commit is 3d47251. All 1,308 serial tests, TypeScript, and the production build passed. The original nine review examples passed scoped re-review. The branch remains local.

The scoped re-review found three important residuals and one minor brush mismatch. Hold the merge pending disposition.

- When a valid kit with 10,000 links gains a dependency, automatic refresh can block offline read, detach, Look and video. Preserve saved copies and allow corrective edits.
- An explicit kit color or component name can resolve to a legacy local item with the same prefixed name. Resolve the explicit source while keeping the original local artwork intact.
- Replacing the project kit can prevent placement of a component already linked to its previous kit. Resolve the saved copy on a kit ID mismatch.
- A source path with a missing brush definition should retain its plain-stroke appearance when placed, even if the destination has a matching brush ID.

The isolated test reports and screenshots are in final-acceptance/report.md and task-47-e2e/report.md under the ignored plan workspace. The branch started at d947c36 (v0.3.0).

## Codex checkpoint after manual pass D

The Library, style picker, File menu and project badge are at 2de8fc5. Open designs follow the kit at 92cc099. Open kit marking explicitly saves the current edits and permanent style IDs before publishing the project marker at d377eff. Failure to save leaves the project unmarked. Both Windows themes passed the autosave-off checks.

Manual pass D passed 8 of 8 scenarios in each theme at d377eff. Live color refresh kept the open design's undo history and saved bytes intact. Rename recovery, project removal, detach and local editing all passed. The SVG export and the PNG embedded in the saved Word document showed the expected resolved colors. The report is in manual-d/report.md in the ignored plan workspace. Task 47 and the whole-branch review follow this checkpoint.

## Codex checkpoint after manual pass C

Tasks 1 through 43, including 35a, passed review on the local design-editor-2 branch. Tasks 44 and 45 are in progress. The timeline panel is at 0fdcdfe, layer bars at e9f97f2, keyframes at da14bdf, and animation properties at b9b4230. Optional installed FFmpeg export is at 4410993 and 6b63de1. Brand kit linking and refresh are at b994829 and 93956bb.

Manual pass C passed 20 of 20 scenarios in each Windows Electron theme after correcting sibling keys that prevented a second animation edit. Both runs verified six CLI preview frames, animated GIF playback, and landscape and portrait MP4 playback. Reports, screenshots and output logs are in the ignored plan workspace. Check its progress ledger for later work.

## Codex checkpoint after manual pass B

Tasks 1 through 23 passed independent review through 8fb70e9. The Pencil tool, brush library, shape outlines,
CLI import and style paste are implemented. The serial suite passed 1,142 of 1,142, TypeScript and the production
build passed, and manual pass B passed all eight scenarios in each theme. Canvas right-click worked with Pencil
on an object, a selected member and empty canvas. All eight brush outlines appeared in Insert > Design and the
exported PDF. No physical pen tablet was detected. Variable simulated pressure passed. See manual-b/report.md
in the ignored plan workspace for screenshots and the temporary preview-frame timing issue in the driver.

Tasks 15 through 23 ended at c7ad1d3, 7d90ca5, 540c0c8, 3c9dc2e, 1f6fd87, 6c423e1, f59f58b, 58f5ebb
and 8fb70e9 respectively. Task 24 starts the animation work. The branch is local. See the ledger for later progress.

## Codex checkpoint after manual pass A

Tasks 1 through 14 are implemented and reviewed on design-editor-2. Manual pass A ran at 8aab2ed in both themes.
Right-click works on the drawing canvas as well as on layer rows, including while a drawing tool is active.
The one failure was immediate Undo while the Blend dropdown retained focus. It was fixed and reviewed in cdb3031.
The independent retest passed for Blend, Mask Mode and native text Undo in both themes. All 1,036 tests passed
with one worker. TypeScript and the production build passed. The branch is local.

Task 15 is next at this checkpoint. For any later progress, check the per-plan ledger before dispatching.
The per-task reports, manual-a/report.md and screenshots are in .superpowers/sdd/2026-11-29-design-editor-2/.
Codex used Sol for implementation and independent review. Matt asked the coordinator to inspect any Luna work.
The Claude weekly usage limit in the original handoff applied to the earlier Claude run.

| Task | Last reviewed commit |
| --- | --- |
| 4, canvas point editing | dea95ae |
| 5, convert to path | a511e5a |
| 6, Layers visibility, locking, opacity and blend | 0e2ec7c, cdb3031 |
| 7, layers toolbar and new layer | ef164b6 |
| 8, arrange commands | 41463c0 |
| 9, row and canvas right-click menus | 76cdc77 |
| 10, mask rows | 4f68aa3 |
| 11, render soft masks | f6c6410 |
| 12, soft mask controls, CLI and PDF | 6b9ef62 |
| 13, canvas multi-selection | 9fe51fa |
| 14, multi-selection panel and group navigation | 8aab2ed |

## Original Claude handoff after Task 3

## Where things are

- Repo: M:\Projects\GauzzaLLC\apps\gauzzaDocs. Work happens in the worktree at
  `M:\Projects\GauzzaLLC\apps\gauzzaDocs\.claude\worktrees\design-editor`, branch `design-editor-2` (not pushed; it
  was cut from main d947c36, the 0.3.0 release). If you work from another checkout, `git fetch` won't see it until
  it's pushed; either work in that worktree or push the branch first (ask Matt before pushing).
- Plan (binding): `docs/superpowers/plans/2026-11-29-design-editor-2.md`. 48 tasks (1 to 47 plus 35a) and four
  manual passes (A after Task 14, B after Task 23, C after Task 39, D after Task 46). Rulings R29 to R68 live in it;
  Matt's answers are marked "confirmed by Matt".
- Spec: `docs/superpowers/specs/2026-11-25-design-editor-design.md`. Release 1 rulings (binding):
  `docs/superpowers/plans/2026-11-25-design-editor-1a-rulings.md` and `...-1b-rulings.md`.

## Done so far (each implemented, task-reviewed, review clean)

- Task 1, the pen nib icon: bb080eb.
- Task 2, Align to Selection or Artboard and Alt+H / Alt+V center shortcuts: 16274cd. CLI `align --to
  selection|artboard`, `--together`; old `--to-artboard` kept.
- Task 3, point editing math (add a point on a segment, corner or smooth): 5588b1b, fix round 6634c9f. Ruling R2-1:
  a smooth handle's length is a third of the previous-to-next distance projected onto the chord (the brief's test
  values win over its prose), floored at a twelfth of the distance so it's never zero.

`npm test` was 960/960 and `npx tsc --noEmit` clean at 6634c9f.

## Next

Task 4 (point editing you can find: the Edit points button, hint, add point on click, corner/smooth on the canvas),
then 5 onward in plan order. Run manual pass A after Task 14.

Carry into Task 4 (Ruling R2-2): `toggleSmooth` on an open path's end point sets only the one handle that draws
there, so `isSmooth` (which needs both handles) reports it as a corner. Task 4's UI must treat an end point with its
one drawn handle as smooth (for example an `isSmoothAt(sub, i)` that knows about ends), or the corner/smooth state
shows wrong after the first press. Also: a neighbour sitting exactly on the point still gives a zero handle, and a
closed one-anchor sub counts one segment in `insertAnchor` but none in `nearestSegment` (minor).

## How this was being run (keep doing it)

- Process: the `subagent-driven-development` skill. One implementer subagent per task, then a task review, then a
  fix loop (resume the implementer with the findings, then a scoped re-review), then the next task. A broad final
  review on Opus at the end, one fix wave, one scoped re-review, then Matt picks push/PR/merge/release.
- Models (Matt's choice, to save weekly usage): Sonnet implements and reviews tasks, Haiku does scoped re-reviews
  and tiny mechanical tasks, Opus only for the final whole-branch review or a task still failing after 3 fix rounds.
- Budget: Matt asked to pause at 88% of the weekly Claude usage (reset Dec 2, 4:59am ET). An agent can't read the
  meter; ask Matt or build a few tasks at a time.
- Give each implementer: its task brief (`bash <skill>/scripts/task-brief <plan> <N>` writes it), the shared rules
  below, and the interfaces earlier tasks made. Reviewers get the brief, the plan's Global Constraints and Review
  Focus, the implementer's report and a review package (`bash <skill>/scripts/review-package <plan> <BASE> <HEAD>`).
- Keep a ledger (the skill's `progress.md` in `.superpowers/sdd/2026-11-29-design-editor-2/`, git-ignored) with each
  task's BASE..HEAD, review outcome, deferred minors and rulings.

## Rules every implementer follows

- Tests: node:test via `npm test -- <filter>` (scripts/test.mjs gives each run a temp GAUZZADOCS_HOME). Never touch
  the real C:/Users/matt/.gauzzadocs. CI is ubuntu: Windows-only fonts and path case must be guarded.
- Before committing: full `npm test`, `npx tsc --noEmit`, and `npm run build` for UI changes.
- New format keys are optional only, go in NEW_KEYS in the format guard test (never `test/fixtures/known-0.2.0.json`),
  are bounded in `pastLimit`, and anything reading repairs must also be refused by ops/writeProps.
- One renderer: `designToSvg`. Every gesture is ops through `applyDesignOp`, one undo step; a cancel changes nothing;
  any in-progress session ends through the editor handle's flush (release 1 Ruling 8).
- Every per-item format feature needs a UI to set it, not just an op (release 1 lesson). Every new property and op
  needs CLI, ops.md, skill text and a describe phrase.
- Manual checks only in an isolated instance (temp GAUZZADOCS_HOME, own --user-data-dir, free
  --remote-debugging-port); stop only your own PID; never kill all electron.exe; stop any logger you start.
  Screenshots stay in the git-ignored workspace (Home lists Matt's real Documents\gauzzaDocs files).
- Copy rules for UI, CLI, skill and README text: plain, sentence case, ASCII, contractions, no em dashes, no dashes
  as punctuation, no Oxford commas, no invented facts. README is Matt's voice (first person).
- Stage files by name; never push, switch branches or use bare `git stash`. The worktree guard refuses compound
  shell commands containing `cd`: use absolute paths and simple commands.
- Record meaningful work and lessons in Empirical (`empirical memory record`, authorType agent for findings,
  user for Matt's decisions).

## Deferred minors so far (for the final review to triage)

- Task 1: the test doesn't check the pen button renders PEN_ICON; an unreachable `pen: null` in ToolStrip ICONS.
- Task 2: the CLI test doesn't read back the `--to-artboard` result or assert the `--to moon` message; `--to
  selection` with `--to-artboard` silently picks the artboard; Alt+H/V aren't discoverable (add title hints); the
  switch isn't saved per tab; manual pass A must check Alt+H doesn't open a native menu mnemonic on Windows.
- Task 3: see the Task 4 carry above.
