# File converter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert a document (html/md/docx) or sheet (xlsx/csv/tsv) to another format of its kind from `gdocs convert` and File > Convert to…, never touching the source, and saying what is lost.

**Architecture:** Pure format facts in `src/shared/convertFormats.ts` (window + CLI); the conversion in `src/core/convert.ts` on top of the existing readers/writers (`loadDoc`, `loadSheet`, `saveFile`). The CLI runs it in-process, or through the app (`convert` RPC → the tab's payload) when the file is open there; the app runs it on the file worker.

**Tech Stack:** TypeScript, Electron, commander, mammoth / html-to-docx / exceljs (unchanged), node:test via scripts/test.mjs.

**Spec:** docs/superpowers/specs/2026-12-10-file-converter-design.md

## Global Constraints

- Source is only read: no write, rename, backup or lock.
- Same kind only: doc = html, md, docx (htm, markdown accepted as input names); sheet = xlsx, csv, tsv.
- Error codes: `not_found`, `unreadable`, `empty`, `wrong_kind`, `same_format`, `same_file`, `exists`, `too_large`, `write_failed`; exit 1.
- `--json` result: `{ path, from, to, lost: string[], notes: string[], live: boolean }`.
- Size limit 256 MB, overridable by `GAUZZADOCS_CONVERT_MAX_MB` (tests).
- Output through `saveFile` (atomic, versioned); pictures folder `<stem> images/` staged then renamed.

## Review Focus

- Target path equal to source in another case or through `..` → `same_file`, even with --force.
- docx → md of a document with several pictures → every picture lands in the folder and links resolve from the .md.
- md with a picture path containing spaces (`![x](<a b/x.png>)`) → embedded in docx.
- Unsaved edits in an open tab → CLI converts the on-screen content (live: true).
- A failed write (target folder read-only / target locked) → no partial output and no pictures folder.

---

### Task 1: Format facts (shared)

**Files:** Create `src/shared/convertFormats.ts`; Test `test/convert.test.ts`

**Produces:**
- `normalizeFormat(ext: string): string` (htm→html, markdown→md, strips a leading dot, lowercases)
- `convertTargets(file: string): string[]` — the other formats of its kind; `[]` for other kinds
- `FORMAT_LABEL: Record<string, string>` (e.g. md → 'Markdown (.md)')
- `lossHint(from: string, to: string): string` — one line for the menu (e.g. xlsx→csv 'Keeps the first sheet\'s values only')
- `kindFormatsText(file): string` — "a document converts to html, md or docx"

- [ ] Tests: `convertTargets('a.md')` = ['html','docx']; `convertTargets('a.xlsx')` = ['csv','tsv']; `convertTargets('a.pdf')` = []; normalizeFormat('.HTM') = 'html'.
- [ ] Implement, run `node scripts/test.mjs convert`.

### Task 2: Core converter

**Files:** Create `src/core/convert.ts`; Modify `src/core/formats/doc.ts` (export `docFromText(file, text)`), `src/core/formats/sheet.ts` (export `sheetFromText(file, text)`); Test `test/convert.test.ts`

**Produces:**
- `class ConvertError extends Error { code: string }`
- `type ConvertResult = { path: string; from: string; to: string; lost: string[]; notes: string[]; live: boolean }`
- `convertTarget(source: string, to: string, o: { out?: string; force?: boolean }): string` — validates (wrong_kind, same_format, same_file, exists) and returns the absolute target (freeName when no --out or --out is a folder; creates folders)
- `readSource(source: string): Promise<{ payload: FilePayload; notes: string[] }>` — not_found / unreadable / empty / too_large; UTF-8 with fallback to windows-1252 (note); BOM dropped
- `convertPayload(source: string, payload: FilePayload, target: string, ctx?: WriteContext): Promise<ConvertResult>` — pictures (embed for docx, extract for md from data URLs, rebase relative paths for md/html), loss list, saveFile, cleanup on failure
- `convertFile(source: string, o: { to: string; out?: string; force?: boolean; ctx?: WriteContext }): Promise<ConvertResult>`

Tests (each on temp folders):
- [ ] round trips: html→md→html, md→docx→md, html→docx→html, xlsx→csv→xlsx, xlsx→tsv, csv→tsv→csv keep their text/values
- [ ] free name: existing `a.md` → `a (2).md`; source bytes and mtime unchanged after every conversion
- [ ] pictures: md with `sub/dot.png` → docx holds one `word/media/*`; docx → md writes `a images/image1.png` linked; md → html with --out another folder rebases `sub/dot.png`; missing picture → note naming it
- [ ] loss: html with color/underline/merged cell → md lost list names them; xlsx with 2 sheets + formula → csv lost names "Sheet2" and formulas; md→docx lost = []
- [ ] errors: missing, folder, 0-byte docx (`empty`), garbage docx (`unreadable`), md→xlsx (`wrong_kind`, message lists html, md, docx), md→md (`same_format`), out = source path in upper case (`same_file`, with force too), out existing without force (`exists`), out into missing folder works, GAUZZADOCS_CONVERT_MAX_MB=0.000001 → `too_large`
- [ ] encodings: Latin-1 html keeps "café" + note; BOM + CRLF md converts without BOM or \r in html
- [ ] failure cleanup: target folder path occupied by a file → `write_failed`, no `images` folder left

### Task 3: CLI

**Files:** Modify `src/cli/index.ts`; Test `test/convert-cli.test.ts` (builds dist/cli.mjs like history-cli.test.ts)

- `gdocs convert <file> [to]` with `--to <format>`, `--out <path>`, `--force`; legacy second argument = --out. If the app is running and the file is open → `call('convert', {path, to, out, force})`, else `convertFile`. Errors: ConvertError code goes in `--json` stderr `{error, code}`; exit 1.
- `read`/`write`/`append`/`prepend`: `--format` that is a file format not valid for that command → error naming valid formats and, when `convertTargets` has it, `gdocs convert <file> --to <fmt>`.
- [ ] Tests: `--to md --json` shape; exit 1 + code for wrong_kind; legacy form; `write x.md --format docx` stderr matches /gdocs convert/.

### Task 4: App

**Files:** Modify `src/main/worker.ts` (fns `convertFile`, `convertPayload`), `src/main/index.ts` (rpc `convert`; window api `convertOpen(file, payload, to)`), `src/renderer/src/lib.ts`, `src/renderer/src/App.tsx` (serve `payload`; File > Convert to submenu with `title: lossHint`, opens result, toast with losses)

- [ ] Verify in an isolated instance (GAUZZADOCS_HOME temp, --remote-debugging-port, second monitor): convert an open md with unsaved text to docx; new tab opens; toast shows.

### Task 5: Agent hints

**Files:** `src/core/agentSkills.ts` (description + "Converting files" section), `src/shared/ops.md`, `src/cli/index.ts` help text; Test `test/agents.test.ts`

- [ ] Test: skillText mentions `gdocs convert report.html --to md`, `--to docx`, `--to csv` and a loss line.

### Task 6: Verify and commit

- [ ] `npx tsc --noEmit`, `node scripts/test.mjs` (full), commit on `file-converter`.
