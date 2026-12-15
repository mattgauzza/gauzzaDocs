// Draws site/media/og-image.png, the link preview card, from scripts/og-image.html.
// The page is laid out at 1200x630 and drawn at 2x (2400x1260) so it stays sharp on high-DPI screens.
// Run: npm run og-image (needs internet for the Figtree font)
// Other cards: electron scripts/make-og-image.cjs <page.html> <out.png> <width> <height>
//   npm run repo-card draws site/media/repo-card.png, the GitHub social preview (1280x640).
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const SCALE = 2
const [page = 'og-image.html', outFile = '../site/media/og-image.png', W = '1200', H = '630'] = process.argv.slice(2).filter(a => !a.startsWith('-') && !a.endsWith('make-og-image.cjs') && a !== '.')
const WIDTH = Number(W)
const HEIGHT = Number(H)
app.commandLine.appendSwitch('force-device-scale-factor', '1')

app.whenReady().then(async () => {
  const w = new BrowserWindow({
    show: false,
    width: WIDTH * SCALE,
    height: HEIGHT * SCALE,
    useContentSize: true,
    webPreferences: { offscreen: true, zoomFactor: SCALE }
  })
  await w.loadFile(path.resolve(__dirname, page))
  const ok = await w.webContents.executeJavaScript(`(async () => {
    await document.fonts.load('700 60px Figtree')
    await document.fonts.load('400 26px Figtree')
    await document.fonts.ready
    await Promise.all([...document.images].map(i => i.complete || new Promise(r => { i.onload = i.onerror = r })))
    return document.fonts.check('700 60px Figtree')
  })()`)
  if (!ok) {
    console.error('Figtree did not load, so the image was not drawn.')
    app.exit(1)
    return
  }
  await new Promise((r) => setTimeout(r, 300))
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: WIDTH * SCALE, height: HEIGHT * SCALE })
  const size = img.getSize()
  if (size.width !== WIDTH * SCALE || size.height !== HEIGHT * SCALE) {
    console.error(`Expected ${WIDTH * SCALE}x${HEIGHT * SCALE}, got ${size.width}x${size.height}.`)
    app.exit(1)
    return
  }
  const out = path.resolve(__dirname, outFile)
  fs.writeFileSync(out, img.toPNG())
  console.log(`Wrote ${out}`)
  app.quit()
})
