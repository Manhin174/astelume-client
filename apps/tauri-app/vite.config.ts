import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { earlyAppearance } from '../../scripts/earlyAppearance'
import { documentNotices } from '../../scripts/documentNotices'
import { workbenchChunks } from '../../scripts/workbenchChunks'
import tailwindcss from '@tailwindcss/vite'

const host = process.env.TAURI_DEV_HOST
export default defineConfig({
  clearScreen: false,
  plugins: [earlyAppearance(), react(), documentNotices(), tailwindcss()],
  server: {
    host: host ?? 'localhost',
    port: 1420,
    strictPort: true,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { main: 'index.html', quick: 'quick.html' },
      output: {
        manualChunks: workbenchChunks,
      },
    },
  },
})
