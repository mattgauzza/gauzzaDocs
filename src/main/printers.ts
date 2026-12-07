// The printers the Print dialog offers, and whether each can print now. Electron no longer says a printer is offline,
// so this asks Windows (Win32_Printer) and, for a network printer, tries to reach it: a printer that's switched off
// often still shows as ready in Windows until a job fails.
import { execFile } from 'node:child_process'
import net from 'node:net'
import type { WebContents } from 'electron'
import { type PrinterInfo, type WindowsPrinterState, locationHost, windowsCaps, windowsProblem } from '../shared/printing'

type WinRow = WindowsPrinterState & { Name: string; Default?: boolean; CapabilityDescriptions?: string[] | null }

/** What Windows says about every printer, by name ({} elsewhere, or when it doesn't answer in time). */
function windowsPrinters(): Promise<Map<string, WinRow>> {
  if (process.platform !== 'win32') return Promise.resolve(new Map())
  const script =
    'Get-CimInstance Win32_Printer | Select-Object Name,Default,WorkOffline,PrinterStatus,ExtendedPrinterStatus,DetectedErrorState,CapabilityDescriptions | ConvertTo-Json -Compress'
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true }, (err, out) => {
      if (err) return resolve(new Map())
      try {
        const rows = JSON.parse(out.trim() || '[]') as WinRow | WinRow[]
        resolve(new Map((Array.isArray(rows) ? rows : [rows]).map(r => [r.Name, r])))
      } catch {
        resolve(new Map())
      }
    })
  })
}

/**
 * True when something answers at the address (a refused connection is an answer too: the device is on). Only a
 * silence counts as off.
 */
function answers(host: string, port: number, ms = 1500): Promise<boolean> {
  return new Promise(resolve => {
    const s = net.connect({ host, port })
    const done = (ok: boolean) => (s.destroy(), resolve(ok))
    s.setTimeout(ms, () => done(false))
    s.once('connect', () => done(true))
    s.once('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET'))
  })
}

/** Why a printer can't print now (null when it looks ready): Windows' own state first, then whether it's reachable. */
async function problemOf(win: WinRow | undefined, location: string | undefined): Promise<string | null> {
  const p = win ? windowsProblem(win) : null
  if (p) return p
  const at = locationHost(location)
  if (at && !(await answers(at.host, at.port))) return "isn't answering on the network. It may be off or asleep"
  return null
}

/** Every printer, the default first, each with what stops it printing now. */
export async function listPrinters(wc: WebContents): Promise<PrinterInfo[]> {
  const [list, win] = await Promise.all([wc.getPrintersAsync(), windowsPrinters()])
  const out = await Promise.all(
    list.map(async p => {
      const w = win.get(p.name)
      const location = (p.options as Record<string, string> | undefined)?.['printer-location']
      return { name: p.name, isDefault: !!w?.Default, location, problem: await problemOf(w, location), ...windowsCaps(w?.CapabilityDescriptions) } satisfies PrinterInfo
    })
  )
  return out.sort((a, b) => +b.isDefault - +a.isDefault)
}

/** The same check for one printer, right before (and after) a job goes to it. */
export async function printerProblem(wc: WebContents, name: string): Promise<string | null> {
  const [list, win] = await Promise.all([wc.getPrintersAsync(), windowsPrinters()])
  const p = list.find(x => x.name === name)
  if (!p) return "isn't installed anymore"
  return problemOf(win.get(name), (p.options as Record<string, string> | undefined)?.['printer-location'])
}
