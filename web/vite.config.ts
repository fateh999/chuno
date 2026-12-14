import fs from 'node:fs'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vitest/config'

/**
 * `vite build --mode demo`: the browser demo (src/demo), which answers the API
 * from memory. Its own entry replaces main.tsx, so none of it is in the
 * normal build. It is served from DEMO_BASE (GitHub Pages: /chuno/), with
 * 404.html for links straight into the app.
 */
function demo(): Plugin {
  let outDir = ''
  return {
    name: 'chuno-demo',
    configResolved(c) {
      outDir = path.resolve(c.root, c.build.outDir)
    },
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html
          .replace('/src/main.tsx', '/src/demo/main.ts')
          // No favicon request: the demo asks for its own files only.
          .replace('<title>', '<link rel="icon" href="data:," />\n    <title>'),
    },
    closeBundle() {
      const index = path.join(outDir, 'index.html')
      if (fs.existsSync(index)) fs.copyFileSync(index, path.join(outDir, '404.html'))
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === 'demo' ? [demo()] : [])],
  ...(mode === 'demo' && { base: process.env.DEMO_BASE ?? '/chuno/', publicDir: 'demo-public' }),
  build: {
    // web/embed.go embeds web/dist; dist/.gitkeep keeps it compiling unbuilt.
    // The demo goes elsewhere, so it is never embedded.
    outDir: mode === 'demo' ? 'dist-demo' : 'dist/app',
    emptyOutDir: true,
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/healthz': 'http://localhost:8080',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
    // Its published ESM uses extensionless imports that Node can't load.
    server: { deps: { inline: ['@material/material-color-utilities'] } },
  },
}))
