import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Built app only. Plugins load from the gdplugin: scheme, which main serves from ~/.gauzzadocs/plugins.
const CSP =
  "default-src 'self'; script-src 'self' gdplugin:; style-src 'self' 'unsafe-inline' gdplugin:; img-src * data: blob:; " +
  "font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' gdplugin: gdfile: blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'"

export default defineConfig({
  // worker.ts runs file work off the main thread (src/main/work.ts).
  // Libraries are bundled in, except package.json's "dependencies" (see scripts/build-cli.mjs, which does the same for the
  // CLI) and the optional ones paper and html-to-docx look for, which we never install.
  main: {
    build: {
      externalizeDeps: true,
      rollupOptions: {
        input: { index: 'src/main/index.ts', worker: 'src/main/worker.ts' },
        external: [/^jsdom(\/|$)/, 'canvas', 'sharp']
      }
    }
  },
  preload: {},
  renderer: {
    plugins: [
      react(),
      {
        name: 'gauzzadocs-csp',
        apply: 'build',
        transformIndexHtml: html =>
          html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
      }
    ]
  }
})
