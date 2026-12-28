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
        connection: fileURLToPath(new URL('./site/index.html', import.meta.url)),
        landing: fileURLToPath(new URL('./site/landing/index.html', import.meta.url)),
      },
    },
  },
})
