# File converter (CLI, app, agent hints) — design

Status: hardened draft, waiting for Matt's approval. 2026-12-10.

## Intent

Matt wants to turn a file into another format ("from lets say html to md") from the `gdocs` CLI or from the app, and
agents should find and use it without being told ("we need hints / skills for it"). He asked for a hardening pass.

## What exists today

- `gdocs convert <from> <to>` (src/cli/index.ts): `loadFile` then `saveFile` under the new name, same kind only.
  Overwrites the target silently (even the source if given the same path), no free name, no loss report, not in the
  skill text.
- App: File > Export (asks where, does not open the result) and Save as (same kind, opens it).
- Probed 2026-12-10 through the current path:
  - md → docx with `![dot](sub/dot.png)`: the picture is dropped silently (html-to-docx wants data URLs).
  - Latin-1 html: comes out with U+FFFD in place of é.
  - BOM + CRLF markdown: converts cleanly.
  - csv/tsv over 32 MB load as `large` and cannot be saved whole.

## Goals

- One converter in core (`src/core/convert.ts`) used by the CLI and the app, built on the existing readers/writers.
- The source file is never written, renamed, backed up or locked by a conversion.
- Every conversion says what it lost, worked out from the actual content, not a fixed table.
- Agents discover it: skill text, `--help`, `ops.md`, and pointers in errors where they would get stuck.

## Non-goals

- Converting across kinds (doc ↔ sheet ↔ slides ↔ pdf ↔ design). PDF/slides/design conversions stay in File > Export.
- New conversion engines: mammoth, html-to-docx, the markdown converters and exceljs stay as they are.

## Anti-goals

- A conversion that changes or loses the original.
- A half-written output left behind after a failure.
- A conversion that drops content (pictures, sheets, formulas) without saying so.

## Supported pairs

| kind  | formats                          |
|-------|----------------------------------|
| doc   | html (htm), md (markdown), docx  |
| sheet | xlsx, csv, tsv                   |

Anything else is refused with the formats that would work for that file, e.g.
`Can't convert report.md to .xlsx: a document converts to html, md or docx. (PDFs, slides and designs: File > Export in the app.)`
Converting to the format the file already has is refused too ("already .md").

## CLI

```
gdocs convert <file> --to <format> [--out <path>] [--force] [--json]
gdocs convert <from> <to>            # the existing form keeps working: <to> acts as --out
```

- Target: by default next to the source, `<stem>.<format>`, or `<stem> (2).<format>` … when taken (`freeName`).
- `--out <path>`: a file path, or a folder (an existing folder, or a path ending in / or \). Missing folders are
  created. When --out names an existing file the command refuses unless `--force`; `--force` keeps a version of the
  file it replaces (normal saveFile history). The source is refused as a target even with --force (compared after
  path.resolve + realpath, case-insensitively on Windows).
- Output: text `Converted report.html → report.md` plus one line per loss; `--json`:
  `{ "path", "from", "to", "lost": string[], "notes": string[], "live": boolean }`.
- Errors: exit 1, with `--json` printing `{ "error": message, "code": ... }` on stderr. Codes: `not_found`,
  `unreadable`, `empty`, `wrong_kind`, `same_format`, `same_file`, `exists`, `too_large`, `write_failed`.

## What is lost (computed per conversion)

- From docx: the existing `docxLoss` reasons (headers/footers, footnotes, comments, tracked changes, text boxes …).
- To md: inline styles found in the content (colors, fonts, sizes, highlights, alignment), underline, merged table
  cells. Pictures are kept (see below).
- To html/docx from md: nothing beyond front matter for docx/html (kept only in md).
- xlsx → csv/tsv: other sheets (named), formulas (their last values are kept), styles, column widths, frozen panes,
  charts. csv ↔ tsv and → xlsx: nothing.

## Pictures and relative paths

- md/html → docx: relative and `file:` pictures are read from the source folder and embedded; a missing picture is
  named in `notes`, not dropped silently.
- docx → html: pictures stay embedded (data URLs), so the page is self-contained.
- docx → md: pictures are written to `<stem> images/` beside the output and linked relatively (no megabyte base64
  lines in the Markdown).
- md ↔ html into another folder: relative picture and link paths are rewritten so they still point at the same files.

## Encodings and line endings

- A BOM is dropped (already true). CRLF input converts like LF.
- Text input (md, html, csv, tsv) that is not valid UTF-8 is read as Windows-1252 and a note says so.
- Output is UTF-8 with LF line endings (unchanged from today's writers).

## Sizes and odd files

- Missing / a folder / unreadable (permissions, locked for reading): clear `not_found` / `unreadable` errors.
- Empty: an empty md/html/csv converts to an empty document/sheet; a 0-byte or corrupt docx/xlsx is `empty`/`unreadable`
  ("not a valid Word file").
- Large: loaded in full (bypassing the editor's 32 MB "large" mode); above 256 MB refused with `too_large` (my call).

## Writing safely

- Output goes through `saveFile` (temp file then rename, a version kept). Extracted pictures are written into a temp
  folder and renamed into place before the document; on any failure everything this conversion wrote is removed.
- The source is only read. No `.original.docx` backup is made for it (that backup belongs to saving over a docx).

## Open file with unsaved changes

- CLI: when the app is running and the file is open, the app converts what is on screen (a new `convert` RPC that runs
  the same core code with the tab's payload) and `live: true` is reported. If the app is not running, the file on disk
  is converted.
- App: File > Convert to… submenu listing the other formats of the kind, each with a one-line hint of what it loses.
  It converts what's on screen, writes next to the file with a free name (no dialog), opens the new file, and shows
  the losses in the toast. Export and Save as are unchanged.

## Agent hints

- Skill text (src/core/agentSkills.ts): a "Converting files" section with html→md, md→docx, xlsx→csv examples and
  what each loses.
- `gdocs convert --help` with examples; the top-level description mentions it; a paragraph in src/shared/ops.md.
- `gdocs read/write --format <x>` where x is a file format of another kind or docx/xlsx/pdf: error says
  "to change the file's format, use: gdocs convert <file> --to <x>".

## Tests (test/convert.test.ts, test/convert-cli.test.ts)

- Round trip per pair: html↔md, md↔docx, html↔docx, xlsx↔csv, xlsx↔tsv, csv↔tsv, with content checks.
- Pictures: md→docx embeds a relative picture; docx→md writes `<stem> images/`; md→html into another folder rebases.
- Failure cases: missing, folder, empty, corrupt docx, cross kind, same format, target is source (incl. case/realpath),
  --out existing without --force, --out into a missing folder, too large (limit lowered via env in the test),
  Latin-1 / BOM / CRLF input, and a write failure leaves no output and no picture folder.
- CLI: `--json` shape and exit codes, the legacy two-argument form.
- Skill text mentions `gdocs convert`; read/write --format hint.

## Left to the builder

Exact wording of messages and hints; how inline-style loss is detected (regex over the html is fine).
