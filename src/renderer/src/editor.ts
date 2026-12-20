import type { AgentInfo, AgentOp, CommentAnchor, FilePayload, Settings } from '../../shared/types'
import type { DesignChange } from './design/change'

/**
 * Contract between the app shell (tabs, title bar, menus, autosave, agent routing, plugins) and the four editors
 * (doc/DocEditor, sheet/SheetEditor, pdf/PdfEditor, text/TextEditor). Each editor is a React component taking
 * EditorProps; it renders its own toolbar and canvas, and hands the shell an EditorHandle through setHandle().
 */
export interface MenuItem {
  label: string
  shortcut?: string
  run?: () => void
  checked?: boolean
  disabled?: boolean
  title?: string
  submenu?: MenuItem[]
  sep?: boolean // a divider; label ignored
  /** A size grid instead of a list (Insert > Table): hover to pick rows x columns, click to choose. */
  grid?: { rows: number; cols: number; pick(rows: number, cols: number): void }
}
export type MenuName = 'File' | 'Edit' | 'View' | 'Insert' | 'Format' | 'Object' | 'Select' | 'Tools'

/** What a comment points at. The id is there when the person can drag its ends (an open thread). */
export interface ShownQuote {
  id?: string
  quote: string
  before?: string
  color?: string // the commenting agent's; none for the person's own
}

export interface EditorHandle {
  /** Current content, for Save / autosave / export. */
  getPayload(): FilePayload | Promise<FilePayload>
  /** The same content without the side effects of saving (a PDF folds its pending edits into the page on save). */
  peekPayload?(): FilePayload | Promise<FilePayload>
  /**
   * A payload getPayload returned is now on disk (called after the save succeeded). A design's save sends only the
   * assets the file doesn't hold yet, so it needs to know which saves landed. `mtime`: the file's modification time now.
   */
  saved?(payload: FilePayload, mtime?: number): void
  /**
   * An agent op on the live editor (routed here from the CLI when the file is open). Implement 'read', 'write',
   * 'info' and the kind's ops (src/shared/ops.md). Edits must go through the editor so they are undoable and visible,
   * and must call props.onChange(). Throw an Error with a helpful message for bad input. The shell handles 'save'.
   */
  agent(op: AgentOp, agent: AgentInfo): Promise<unknown>
  /** A design only: a change to one of its artboards made in another design linked to it (design/boardLinks.ts). */
  linked?(op: AgentOp): Promise<unknown>
  /**
   * Finishes what the person has under way (a design's text editing session) and waits for it and every change already
   * queued to be in, so a save, a close or quitting sees it. The shell calls it before an explicit save and before it
   * decides whether a closing tab has unsaved changes. Editors with nothing like that leave it out.
   */
  flush?(): Promise<void>
  /**
   * File > Export when the editor converts the file itself (a PDF to a document, text or page pictures): what to save
   * for a format from its Export list. `images` is one picture per page, saved as numbered files.
   */
  exportTo?(format: string): Promise<FilePayload | { kind: 'images'; images: Uint8Array[] }>
  /** HTML for Print and export to PDF (doc and sheet). A design's waits for its fonts, and throws when it can't print. */
  getPrintHtml?(): string | Promise<string>
  /** A design's Text as outlines setting for SVG exports (on for logos); command('textAsOutlines') turns it over. */
  textAsOutlines?(): boolean
  hasAnimation?(): boolean
  /** Plain-text access, used by plugin formatters, previews and commands. */
  getText?(): string
  setText?(text: string): void // one undoable change
  getSelection?(): string
  replaceSelection?(text: string): void
  /**
   * Where a new comment points and the words its quote shows, when the editor's selection isn't text (a design's
   * selected layer and its name). null when nothing is selected: the comment is on the whole file.
   */
  commentAnchor?(): { anchor: CommentAnchor; quote: string; picture?: Promise<File> } | null
  /** Shows what a comment points at: clicking a design comment selects its layer. */
  showAnchor?(anchor: CommentAnchor): void
  /**
   * Brings the text a comment quotes into view and makes it stand out (clicking a comment in the panel). Returns
   * false when that text is no longer in the file.
   */
  showQuote?(q: ShownQuote): boolean
  /** Language id for plugins (text editor: from the extension; doc: 'html'; sheet: 'csv'). */
  language?: string
  /** Shared commands: 'undo' | 'redo' | 'find' | 'replace' | 'selectAll' | 'cut' | 'copy' | 'paste'. */
  command?(id: string): void
  /** Extra menu items the editor adds to the shell's menu bar. */
  menus?(): Partial<Record<MenuName, MenuItem[]>>
  focus?(): void
  /** Ctrl+scroll (and trackpad pinch) over the editor: one zoom step in (1) or out (-1). */
  zoomBy?(dir: 1 | -1): void
  /**
   * Live facts for the status bar at the bottom of the window (Ln/Col, words, pages, ...). The shell calls this
   * several times a second while the tab is in focus, so return values cached on change, never computed here.
   */
  status?(): StatusItem[]
}

export interface StatusItem {
  text: string
  title?: string // tooltip with more detail
  run?: () => void // clicking it does this (e.g. go to line)
}

export interface EditorProps {
  path: string
  payload: FilePayload
  settings: Settings
  active: boolean
  /** Call on every content change (user or agent). Marks the tab dirty and schedules autosave. */
  onChange(change?: DesignChange): void
  setHandle(h: EditorHandle | null): void
  /** Asks the person in the shell's own dialog: true when they pick `yes`, false on Cancel or closing it. */
  ask?(title: string, text: string, yes: string): Promise<boolean>
  /** Starts a comment on what the editor has selected (the shell's Insert > Comment), for the editor's own menus. */
  comment?(): void
}

/** Text editor helpers for agents to see where a change landed: flash a region for a moment. */
export const AGENT_COLOR = '#8e44ef'
