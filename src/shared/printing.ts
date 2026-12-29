// The app's own Print dialog: which pages to print, and whether a printer can take a job right now.
// Pure, so the dialog, the main process and the tests share it.

/** A printer as the Print dialog lists it. `problem` says why it can't print now (null when it looks ready). */
export interface PrinterInfo {
  name: string
  isDefault: boolean
  /** A network printer's address (its WSD or IPP location), checked by connecting to it. */
  location?: string
  problem: string | null
  /** Whether it prints in color, and on both sides; left out where the system doesn't say (offered then). */
  color?: boolean
  duplex?: boolean
}

/** Color and two-sided printing from Windows' CapabilityDescriptions ("Copies", "Color", "Duplex", ...). */
export function windowsCaps(caps: string[] | null | undefined): { color?: boolean; duplex?: boolean } {
  if (!Array.isArray(caps) || !caps.length) return {}
  const has = (c: string) => caps.some(x => x.toLowerCase() === c)
  return { color: has('color'), duplex: has('duplex') }
}

/** Pages to print, 0-based and inclusive, the way Electron's print takes them. */
export type PageRange = { from: number; to: number }

/**
 * "1-3, 5, 8-" read against a document of `count` pages. Empty means every page. Throws a short message for the
 * dialog to show when a part can't be read or names a page the document doesn't have.
 */
export function parsePages(text: string, count: number): PageRange[] {
  const t = text.trim()
  if (!t) return [{ from: 0, to: Math.max(0, count - 1) }]
  const out: PageRange[] = []
  for (const raw of t.split(/[,;]/)) {
    const part = raw.trim()
    if (!part) continue
    const m = /^(\d+)?\s*(?:(-|–)\s*(\d+)?)?$/.exec(part)
    if (!m || (!m[1] && !m[3])) throw new Error(`Can't read "${part}". Use page numbers like 1-3, 5.`)
    const a = m[1] ? +m[1] : 1
    const b = m[2] ? (m[3] ? +m[3] : count) : a
    if (a < 1 || b < 1) throw new Error('Pages start at 1.')
    if (a > count || b > count) throw new Error(count === 1 ? 'There is only 1 page.' : `There are only ${count} pages.`)
    out.push({ from: Math.min(a, b) - 1, to: Math.max(a, b) - 1 })
  }
  if (!out.length) return [{ from: 0, to: Math.max(0, count - 1) }]
  // sorted and merged, so a page asked for twice prints once
  out.sort((x, y) => x.from - y.from)
  const merged: PageRange[] = [out[0]]
  for (const r of out.slice(1)) {
    const last = merged[merged.length - 1]
    if (r.from <= last.to + 1) last.to = Math.max(last.to, r.to)
    else merged.push({ ...r })
  }
  return merged
}

/** How many pages the ranges cover. */
export const pagesIn = (ranges: PageRange[]) => ranges.reduce((n, r) => n + r.to - r.from + 1, 0)

/** Whether 0-based page `i` is in the ranges. */
export const inRanges = (ranges: PageRange[], i: number) => ranges.some(r => i >= r.from && i <= r.to)

/** What Windows says about a printer (Win32_Printer), the fields that tell whether it can print. */
export interface WindowsPrinterState {
  WorkOffline?: boolean
  PrinterStatus?: number
  ExtendedPrinterStatus?: number
  DetectedErrorState?: number
}

const ERROR_STATE: Record<number, string> = {
  4: 'is out of paper',
  6: 'is out of toner or ink',
  7: 'has a door open',
  8: 'has a paper jam',
  9: 'is offline',
  10: 'needs service',
  11: 'has a full output tray'
}

/** Why a printer can't print now, from what Windows reports, or null when nothing says it can't. */
export function windowsProblem(s: WindowsPrinterState): string | null {
  if (s.WorkOffline) return 'is set to "Use printer offline"'
  const err = s.DetectedErrorState != null ? ERROR_STATE[s.DetectedErrorState] : undefined
  if (err) return err
  if (s.ExtendedPrinterStatus === 7 || s.PrinterStatus === 7) return 'is offline'
  if (s.ExtendedPrinterStatus === 8) return 'is paused'
  if (s.ExtendedPrinterStatus === 9) return 'has an error'
  if (s.ExtendedPrinterStatus === 11) return "isn't available"
  return null
}

/** A TCP/IP printer port, as Windows lists it (Win32_TCPIPPrinterPort). */
export interface TcpPort { Name: string; HostAddress?: string | null; PortNumber?: number | null }

/**
 * The network address a printer's jobs are sent to, or null when its port isn't one. A printer's location is not used:
 * it's a note from when the printer was added. Windows finds a WSD printer by its device ID, so the address in the note
 * goes stale when the printer gets another one, and a printer that works would look switched off.
 */
export function portHost(portName: string | undefined, ports: TcpPort[]): { host: string; port: number } | null {
  if (!portName) return null
  const tcp = ports.find(p => p.Name === portName)
  if (tcp) return tcp.HostAddress ? { host: tcp.HostAddress, port: tcp.PortNumber || 9100 } : null
  try {
    const u = new URL(portName) // an internet printing port is named by its address
    const port = u.port ? +u.port : u.protocol === 'https:' || u.protocol === 'ipps:' ? 443 : u.protocol === 'ipp:' ? 631 : u.protocol === 'http:' ? 80 : 0
    if (!u.hostname || !port) return null
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port }
  } catch {
    return null
  }
}
