import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  root: fileURLToPath(new URL('./site/', import.meta.url)),
  base: './',
  publicDir: false,
  build: {
    outDir: '../dist-pages',
    emptyOutDir: true,
  },
})
