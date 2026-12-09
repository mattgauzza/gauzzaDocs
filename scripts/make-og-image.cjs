// Draws site/media/og-image.png, the 1200x630 link preview card, from scripts/og-image.html.
// Run: npm run og-image (needs internet for the Figtree font)
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

app.commandLine.appendSwitch('force-device-scale-factor', '1')

app.whenReady().then(async () => {
  const w = new BrowserWindow({
    show: false,
    width: 1200,
    height: 630,
    useContentSize: true,
    webPreferences: { offscreen: true }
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
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 1200, height: 630 })
  const size = img.getSize()
  if (size.width !== 1200 || size.height !== 630) {
    console.error(`Expected 1200x630, got ${size.width}x${size.height}.`)
    app.exit(1)
    return
  }
  const out = path.join(__dirname, '../site/media/og-image.png')
  fs.writeFileSync(out, img.toPNG())
  console.log(`Wrote ${out}`)
  app.quit()
})
