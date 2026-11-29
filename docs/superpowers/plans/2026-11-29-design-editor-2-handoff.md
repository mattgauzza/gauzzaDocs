# Design editor release 2: handoff

For the agent picking this up. Read this, then the plan, then go.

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
