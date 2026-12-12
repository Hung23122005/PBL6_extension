import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
  base: './',
  plugins: [react(), tailwindcss(), {
    name: 'extension-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'manifest.json', source: readFileSync('manifest.json', 'utf8') })
      if (env.UPIG_API_KEY?.trim()) this.emitFile({ type: 'asset', fileName: 'local-config.json', source: JSON.stringify({ apiKey: env.UPIG_API_KEY.trim() }) })
    },
  }],
  build: {
    rollupOptions: {
      input: { popup: 'popup.html', offscreen: 'offscreen.html', background: 'src/background/index.ts' },
      output: { entryFileNames: '[name].js', chunkFileNames: 'assets/[name]-[hash].js' },
    },
  },
  worker: { format: 'es', rollupOptions: { output: { entryFileNames: 'assets/scan.worker.js' } } },
}
})
