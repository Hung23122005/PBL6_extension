import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), {
    name: 'extension-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: readFileSync('manifest.json', 'utf8') })
    },
  }],
  build: {
    rollupOptions: {
      input: { popup: 'popup.html', offscreen: 'offscreen.html', background: 'src/background/index.ts' },
      output: { entryFileNames: '[name].js', chunkFileNames: 'assets/[name]-[hash].js' },
    },
  },
  worker: { format: 'es' },
})
