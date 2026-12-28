import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('./site/', import.meta.url)),
  base: './',
  publicDir: false,
  build: {
    outDir: '../dist-pages',
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        landing: fileURLToPath(new URL('./site/index.html', import.meta.url)),
        host: fileURLToPath(new URL('./site/host/index.html', import.meta.url)),
        connection: fileURLToPath(new URL('./site/connect/index.html', import.meta.url)),
        legacyLanding: fileURLToPath(new URL('./site/landing/index.html', import.meta.url)),
      },
    },
  },
})
