import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export default defineConfig(({ mode }) => {
  const directory = fileURLToPath(new URL('.', import.meta.url))
  const env = loadEnv(mode, directory, '')
  const proxy = `http://127.0.0.1:${env.PORT || 3001}`
  return {
    root: fileURLToPath(new URL('./client', import.meta.url)),
    envDir: directory,
    plugins: [vue(), tailwindcss()],
    server: {
      strictPort: true,
      proxy: { '/socket.io': { target: proxy, ws: true }, '/api': proxy },
    },
    build: { outDir: '../dist/client', emptyOutDir: true },
  }
})
