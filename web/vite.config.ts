import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  build: {
    // web/embed.go embeds web/dist; dist/.gitkeep keeps it compiling unbuilt.
    outDir: 'dist/app',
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
})
