import { type BrowserWindow, app } from 'electron'
import { autoUpdater } from 'electron-updater'
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from '../core/paths'
import { NO_UPDATE, type UpdateEvent, type UpdateState, nextUpdate } from '../shared/updateState'

/**
 * Installed copies keep themselves current from the project's GitHub releases (like quickMail): check at start and
 * every half hour, download in the background (its progress shows in the tab strip), then offer a restart (the green
 * button there). An update left waiting is installed the next time the app closes. What the updater did, and how much it
 * had to download, is in ~/.gauzzadocs/update.log. GAUZZADOCS_FAKE_UPDATE shows the button for testing.
 */
const fake = process.env.GAUZZADOCS_FAKE_UPDATE
let state: UpdateState = fake ? { phase: 'ready', version: fake, percent: 100 } : NO_UPDATE

export const updateState = () => state

const LOG = path.join(HOME, 'update.log')
const LOG_MAX = 256 * 1024

function log(level: string, message: unknown) {
  const text = message instanceof Error ? message.stack || message.message : String(message)
  // never in the way of an update: a log that can't be written is skipped
  fs.promises.appendFile(LOG, `${new Date().toISOString()} ${level} ${text}\n`).catch(() => {})
}

export function watchForUpdates(win: () => BrowserWindow | null) {
  if (!app.isPackaged) return
  try {
    if (fs.statSync(LOG).size > LOG_MAX) fs.renameSync(LOG, LOG + '.old')
  } catch { /* no log yet */ }
  const on = (e: UpdateEvent) => {
    const next = nextUpdate(state, e)
    if (next === state) return
    state = next
    win()?.webContents.send('update', state)
  }
  autoUpdater.logger = {
    info: m => log('info', m), warn: m => log('warn', m), error: m => log('error', m)
  }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // The Mac app can't install its own updates yet (see the README), so it says nothing about them.
  if (process.platform !== 'darwin') {
    autoUpdater.on('update-available', info => on({ type: 'available', version: info.version }))
    autoUpdater.on('download-progress', p => on({ type: 'progress', percent: p.percent }))
  }
  autoUpdater.on('update-downloaded', info => on({ type: 'downloaded', version: info.version }))
  autoUpdater.on('error', () => on({ type: 'error' })) // the updater logs it; tried again at the next check
  const check = () => void autoUpdater.checkForUpdates().catch(() => {})
  check()
  setInterval(check, 30 * 60_000)
}

/** Help > try the download again, without waiting for the next half-hourly check. */
export async function retryUpdate() {
  if (!app.isPackaged) return 'development'
  try {
    const result = await autoUpdater.checkForUpdates()
    if (!result) return 'unavailable'
    return result.isUpdateAvailable ? 'available' : 'current'
  } catch {
    return 'failed'
  }
}

export function installUpdate() {
  if (state.phase === 'ready' && app.isPackaged) autoUpdater.quitAndInstall()
}
