# Design editor 1b: rulings made while building it

These are the decisions taken while executing docs/superpowers/plans/2026-11-27-design-editor-1b.md (including
Amendment 1, rulings R15 to R28, which live in the plan itself). Each says what was decided, why, and what it costs if
it's wrong. The plan's own R1 to R14 and R15 to R28 stand as written there.

## Rulings

- P1. Task 12 had no new automated test (it wires existing ops). Cost if wrong: a UI regression caught only by hand.
- P2. The plan's start commit 326d851 was read as main's merge 6c08ef7 (same tree). Cost: none.
- 1. Subagent commits keep their own model's Co-Authored-By trailer. Cost: cosmetic trailer edits.
- 2. Download's Replace dialog says "<name> is already in <folder>." for one file. Cost: a copy tweak.
- 3. Split version history parts live in a separate parts folder an older build's cleanup never lists, and reads fall
  back to the whole object. An older build can't read split versions but can't delete them. Cost: one more folder.
- 4. Implementers didn't run the app's manual checks, so a dedicated manual pass ran after batches of UI tasks (after
  Tasks 8, 13, 12d and 12h) plus Task 17's end to end. Cost: one extra agent per batch.
- 5. Rotation inside a non-uniformly scaled group is approximate; only the mirror sign is corrected. Cost: slight handle
  drift in skewed groups.
- 6. Shift on a line snaps to the nearest 45 degree step (the brief's example was wrong). Cost: a test flip.
- 7. Ctrl at the press keeps toggling selection; Ctrl after a drag starts skips snapping. Cost: a gesture tweak.
- 8. The editor handle has flush(): it ends any session (text, pen, node, guide, gradient drag) and awaits queued ops,
  and runs before every shell command, undo and redo (now on the op queue), save, Save As, export, print, history,
  close and quit. A session marks the tab dirty on its first change. Autosave doesn't flush. Cost: a little latency.
- 9. An agent change to the layer being typed in ends the session and commits the person's text as its own step after
  the agent's, with a message; an agent delete ends it with a "wasn't kept" message. Cost: the agent's text edit is
  overwritten, but undoable.
- 10. Ctrl+Alt+M stays Insert > Comment; Use as mask is Ctrl+7 and Release mask Ctrl+Alt+7. Cost: a key remap.
- 11. Exclude's empty result says "These shapes cover each other exactly, so nothing is left." Cost: a copy tweak.
- 12. Task 13 ran before Task 12 while Matt chose the nice-to-haves. Cost: a small Props merge.
- 13. A press on another artboard mid-pen finishes the path and starts a new one there, keeping the pen. Cost: a gesture
  tweak.
- 14. Instance overrides are edited in the panel (text and fill per part, with Reset); double-click on instance text
  focuses that field; no on-canvas editing inside instances yet. Cost: on-canvas override editing later.
- 15b. Flipping several layers mirrors within their combined drawn bounds, rounded so flipping twice is exact. Cost:
  none expected.
- 16b. Outside clips and filter regions for aligned borders grow by 4w with miter joins, 2w otherwise. Cost: none.
- 17. A group's filter region grows to cover its children's shadows. Cost: none (shows more, never less).
- 18. A pasted style keeps a color style reference only if the target design has that style, else the plain color.
  Cost: none.
- 19. Inside and outside borders only on closed shapes (ops refuse, reading drops with a note, render centers). Cost:
  none.
- 20. On arrowed dashed lines the dash pattern shifts by the trimmed start. Cost: a slight dash offset on old designs.
- 21. Arrow trims walk back only across segments in line with the last; across a turn that end isn't trimmed. Cost: a
  slightly blunt tip on short turned ends.
- 22. The font's post underlinePosition is the underline's center (as browsers draw it). Cost: a 0.04 em shift.
- 23. Text put on an ellipse or rect starts at its bottom middle running clockwise and is centered, so it sits on top.
  Cost: a start point change.
- 24. In a text session with a selection, the panel's text styles and Ctrl+B, Ctrl+I, Ctrl+U style just the selection;
  with a caret they set the style typed next. One undo step. Cost: a task's worth of UI.
- 25. SVG import drops a clip only when it's an upright rectangle containing its content. Cost: some harmless clip groups
  stay.
- 26. Home's blank cards show a kind icon (page, table, presentation, paint brush) with a small plus badge (Matt asked).
  Cost: an icon tweak.
- 27. A PDF embeds fonts whenever their license allows, ignoring Text as outlines; all text becomes shapes only with
  --outlines, and the reply says so. Cost: none.
- 28. Text as outlines is a saved design setting (op settings, CLI `gdocs design settings --text-as-outlines on|off`,
  menu "Text as outlines in SVG"), for SVG export; inserts always outline. Cost: one small op.
- 29. A diagram records its icon component and only ever changes or removes components its record names. Cost: one more
  optional key.

## Left for later (final review triage, LEAVE)

The whole-branch review sorted every deferred minor. The ones left are polish, speed or hand-written-file edge cases;
the notable ones for a next release:

- On-canvas override editing inside instances (Ruling 14) and range styling on a brand-new text layer while it's first
  typed.
- No Tidy up button for diagrams in the app (agents can tidy). A feature to add if wanted.
- Shell Edit > Cut, Copy, Paste don't act on designs (the keyboard shortcuts work while typing).
- Text on a flat path: the selection frame sits on the letters (clicking works).
- An inserted design leaves an unused second PNG inside a .docx; an all-icon diagram leaves an unused "Diagram node"
  component; a loop in a top-to-bottom diagram scrambles node order.
- Old 0.2.0 logo designs (no textAsOutlines key) now export SVG with live text.
