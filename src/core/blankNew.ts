import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Files the person made with New this run, and what they held when made. Closing one that still holds exactly that
 * (nobody typed, saved or let an agent write in it) sends it to the trash, so untouched "Untitled document (12)" files
 * don't pile up in the docs folder. Renaming one moves it off the path remembered here, so a renamed file is kept.
 */
export class BlankNewFiles {
  private made = new Map<string, string>()
  private key = (file: string) => (process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file))
  private hash = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex')

  /** Call right after the file is made. A file that can't be read isn't remembered. */
  remember(file: string) {
    try {
      this.made.set(this.key(file), this.hash(fs.readFileSync(file)))
    } catch {
      /* nothing to remember */
    }
  }

  /** True when the file was made with New this run and still holds what it was made with. Asking forgets it. */
  takeUntouched(file: string): boolean {
    const k = this.key(file)
    const was = this.made.get(k)
    if (was === undefined) return false
    this.made.delete(k)
    try {
      return this.hash(fs.readFileSync(file)) === was
    } catch {
      return false // gone already, or can't be read: leave it alone
    }
  }
}
