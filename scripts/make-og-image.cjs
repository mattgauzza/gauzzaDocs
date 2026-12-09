// Draws site/media/og-image.png, the link preview card, from scripts/og-image.html.
// The page is laid out at 1200x630 and drawn at 2x (2400x1260) so it stays sharp on high-DPI screens.
// Run: npm run og-image (needs internet for the Figtree font)
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const SCALE = 2
app.commandLine.appendSwitch('force-device-scale-factor', '1')

app.whenReady().then(async () => {
  const w = new BrowserWindow({
    show: false,
    width: 1200 * SCALE,
    height: 630 * SCALE,
    useContentSize: true,
    webPreferences: { offscreen: true, zoomFactor: SCALE }
  })
  await w.loadFile(path.join(__dirname, 'og-image.html'))
  const ok = await w.webContents.executeJavaScript(`(async () => {
    await document.fonts.load('700 60px Figtree')
    await document.fonts.load('400 26px Figtree')
    await document.fonts.ready
    return document.fonts.check('700 60px Figtree')
  })()`)
  if (!ok) {
    console.error('Figtree did not load, so the image was not drawn.')
    app.exit(1)
    return
  }
  await new Promise((r) => setTimeout(r, 300))
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 1200 * SCALE, height: 630 * SCALE })
  const size = img.getSize()
  if (size.width !== 1200 * SCALE || size.height !== 630 * SCALE) {
    console.error(`Expected ${1200 * SCALE}x${630 * SCALE}, got ${size.width}x${size.height}.`)
    app.exit(1)
    return
  }
  const out = path.join(__dirname, '../site/media/og-image.png')
  fs.writeFileSync(out, img.toPNG())
  console.log(`Wrote ${out}`)
  app.quit()
})
